/**
 * Copyright (c) 2026 Eggy
 * @author Muhammad Rendra <https://github.com/mnrendra>
 * @license MIT
 */
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_COMMIT_TYPES,
  GitOpsError,
  buildBranchMatrix,
  clampPreReleaseDevGitopsConfig,
  extractVersionedBranchStem,
  parseAllowedTypes,
  parseAuthorAssociations,
  resolveRepoEggyConfig,
} from "./gitops.mjs";
import { resolveTagSignerConfig } from "./cloud-tag-signer.mjs";
import {
  ActionRuntimeError,
  createGitHubClient,
  getInput,
  inspectRepoBranchProtectionWarning,
  logError,
  logWarning,
  maskSecretLines,
  normalizeTrustedHost,
  parseBoolean,
  parseTimeout,
  sanitizeMessage,
  setOutput,
} from "./github.mjs";
import {
  runIssueMode,
  runPrCloseMode,
  runPrMergeMode,
  runPrValidateMode,
  runReleaseMode,
} from "./handlers.mjs";
import { DEFAULT_BROKER_URL, mintInstallationTokenViaOidc, normalizeApiUrl } from "./oidc.mjs";

const VALID_MODES = new Set([
  "auto",
  "token",
  "issue",
  "pr-validate",
  "pr-merge",
  "pr-close",
  "release",
]);
const DEFAULT_DEV_PREFIXES_CSV = DEFAULT_COMMIT_TYPES.flatMap((t) => [
  `${t}/`,
  `${t}-breaking/`,
]).join(",");

export function resolveMode(requestedMode, eventName, event) {
  if (requestedMode !== "auto") return requestedMode;

  if (eventName === "issues") return "issue";
  if (eventName === "pull_request") {
    return event?.action === "closed" ? "pr-close" : "pr-validate";
  }
  if (eventName === "pull_request_target") {
    return event?.action === "closed" ? "pr-close" : "pr-validate";
  }
  if (eventName === "issue_comment") return "pr-merge";
  if (eventName === "push") return "release";

  throw new ActionRuntimeError(
    `Cannot auto-detect mode for GitHub event '${eventName}'. Set input 'mode' explicitly.`
  );
}

export function resolveUseOidc(rawUseOidc, explicitToken, mode, env = process.env) {
  const normalized = String(rawUseOidc || "auto").trim().toLowerCase();
  if (mode === "token") return true;
  if (["true", "1", "yes"].includes(normalized)) return true;
  if (["false", "0", "no"].includes(normalized)) return false;
  if (normalized !== "auto") {
    throw new ActionRuntimeError("Input 'use-oidc' must be 'auto', 'true', or 'false'.");
  }
  if (explicitToken) return false;
  return Boolean(env.ACTIONS_ID_TOKEN_REQUEST_URL && env.ACTIONS_ID_TOKEN_REQUEST_TOKEN);
}

export function loadEventPayload(env = process.env) {
  const eventPath = env.GITHUB_EVENT_PATH;
  if (!eventPath) return {};
  try {
    return JSON.parse(readFileSync(eventPath, "utf8"));
  } catch {
    throw new ActionRuntimeError("Failed to parse GITHUB_EVENT_PATH JSON payload.");
  }
}

export function isDirectExecution(metaUrl = import.meta.url, argv1 = process.argv[1]) {
  if (!argv1) return false;
  const selfPath = fileURLToPath(metaUrl);
  if (resolve(argv1) === resolve(selfPath)) return true;
  try {
    return realpathSync(argv1) === realpathSync(selfPath);
  } catch {
    return false;
  }
}

export async function run(env = process.env) {
  const rawMode = getInput("mode", "auto", env).toLowerCase();
  if (!VALID_MODES.has(rawMode)) {
    throw new ActionRuntimeError(`Invalid mode '${rawMode}'.`);
  }

  const timeoutMs = parseTimeout(getInput("timeout-ms", "15000", env));
  const shouldRevoke = parseBoolean("revoke", getInput("revoke", "true", env));
  const trustedApiHost = normalizeTrustedHost(getInput("trusted-api-host", "", env));
  const explicitToken = getInput("github-token", "", env);
  const event = rawMode === "token" ? {} : loadEventPayload(env);
  const mode = resolveMode(rawMode, env.GITHUB_EVENT_NAME || "", event);
  setOutput("mode", mode, env);

  const rawSshSigningKey = getInput("ssh-signing-key", "", env);
  if (rawSshSigningKey) {
    maskSecretLines(rawSshSigningKey);
  }
  const tagSigner = resolveTagSignerConfig({
    sshSigningKey: rawSshSigningKey,
    taggerName: getInput("tagger-name", "Eggy Bot", env),
    taggerEmail: getInput("tagger-email", "", env),
    env,
  });

  const brokerUrlInput = getInput("broker-url", DEFAULT_BROKER_URL, env);
  const audienceInput = getInput("audience", "", env);
  const rawUseOidcInput = getInput("use-oidc", "auto", env);
  const isExplicitUseOidc = ["true", "1", "yes"].includes(
    String(rawUseOidcInput || "").trim().toLowerCase()
  );
  const shouldUseOidc = resolveUseOidc(rawUseOidcInput, explicitToken, mode, env);

  let token = explicitToken || env.GITHUB_TOKEN || "";
  let oidcTokenMinted = false;
  if (shouldUseOidc) {
    // Validate GITHUB_API_URL before minting so an un-revocable token is never issued for a disallowed host.
    normalizeApiUrl(env.GITHUB_API_URL || "https://api.github.com", "GITHUB_API_URL", {
      trustedApiHost,
    });
    try {
      const minted = await mintInstallationTokenViaOidc({
        brokerUrl: brokerUrlInput,
        audience: audienceInput,
        shouldRevoke,
        trustedApiHost,
        timeoutMs,
        exportOutputs: mode === "token",
        env,
        logWarning,
        sanitizeMessage,
      });
      token = minted.token;
      oidcTokenMinted = true;
    } catch (err) {
      const fallbackToken = explicitToken || String(env.GITHUB_TOKEN || "").trim();
      if (!isExplicitUseOidc && mode !== "token" && mode !== "pr-merge" && fallbackToken) {
        logWarning(
          `OIDC token minting unavailable (${err?.message || err}); falling back to ${explicitToken ? "explicit github-token" : "runner GITHUB_TOKEN"}.`
        );
        maskSecretLines(fallbackToken);
        token = fallbackToken;
      } else {
        throw err;
      }
    }
  } else if (token) {
    maskSecretLines(token);
  }

  if (mode === "token") {
    return;
  }

  const gh = createGitHubClient({
    token,
    repository: env.GITHUB_REPOSITORY || "",
    apiUrl: env.GITHUB_API_URL,
    graphqlUrl: env.GITHUB_GRAPHQL_URL,
    serverUrl: env.GITHUB_SERVER_URL,
    trustedApiHost,
    timeoutMs,
    tagSigner,
  });

  // Load `.github/eggy.json` as repository single source of truth (with clamped pre-first-release `dev` fallback if 0 tags exist)
  let repoConfig = null;
  if (gh.repository) {
    const readRepoEggyFile = async (refQuery = "") => {
      const res = await gh.rest(`/repos/${gh.repository}/contents/.github/eggy.json${refQuery}`);
      if (res.status === 404) {
        return null;
      }
      if (!res.ok) {
        throw new ActionRuntimeError(
          `Failed to read '.github/eggy.json'${refQuery ? ` (${refQuery})` : ""} (HTTP ${res.status}); failing closed to avoid dropping repository governance rules.`
        );
      }
      if (!res.data || typeof res.data !== "object" || Array.isArray(res.data)) {
        return null;
      }
      if (res.data.type !== "file" || res.data.target !== undefined) return null;
      if (typeof res.data.size === "number" && res.data.size > 16_384) {
        throw new GitOpsError(".github/eggy.json exceeds 16384 bytes limit.");
      }
      if (typeof res.data.content !== "string" || res.data.encoding !== "base64") return null;
      if (res.data.content.length > 24_576) {
        throw new GitOpsError(".github/eggy.json exceeds 16384 bytes limit.");
      }
      return Buffer.from(res.data.content, "base64").toString("utf8");
    };

    try {
      let rawEggyJson = await readRepoEggyFile("");
      let loadedFromPreReleaseDev = false;
      if (rawEggyJson === null) {
        const tagsRes = await gh.rest(`/repos/${gh.repository}/tags?per_page=1`);
        if (!tagsRes.ok) {
          throw new ActionRuntimeError(
            `Failed to inspect repository tags while resolving '.github/eggy.json' (HTTP ${tagsRes.status}).`
          );
        }
        if (Array.isArray(tagsRes.data) && tagsRes.data.length === 0) {
          rawEggyJson = await readRepoEggyFile("?ref=dev");
          if (rawEggyJson === null) {
            rawEggyJson = await readRepoEggyFile("?ref=development");
          }
          if (rawEggyJson !== null) {
            loadedFromPreReleaseDev = true;
          }
        }
      }
      if (rawEggyJson !== null) {
        const resolved = resolveRepoEggyConfig(rawEggyJson);
        repoConfig = loadedFromPreReleaseDev
          ? clampPreReleaseDevGitopsConfig(resolved)
          : resolved;
      }
    } catch (err) {
      if (err instanceof GitOpsError || err instanceof ActionRuntimeError) throw err;
      throw new ActionRuntimeError(
        `Unexpected error reading '.github/eggy.json': ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  if (mode !== "token" && repoConfig?.gitopsMode === "app") {
    console.log(
      `Repository '.github/eggy.json' sets gitopsMode='app'; skipping duplicate GitHub Action execution for mode '${mode}'.`
    );
    setOutput("skipped", "gitops-mode-app", env);
    return;
  }

  const rawAllowedTypes = getInput("allowed-types", "", env);
  const allowedTypes = rawAllowedTypes
    ? parseAllowedTypes(rawAllowedTypes)
    : repoConfig?.allowedTypes || parseAllowedTypes("");
  const rawDevPrefixes = getInput("dev-allowed-prefixes", "", env);
  const effectiveDevPrefixes =
    !rawDevPrefixes || (rawAllowedTypes && rawDevPrefixes === DEFAULT_DEV_PREFIXES_CSV)
      ? ""
      : rawDevPrefixes;

  const inputMain = getInput("main-branch", "", env);
  const inputDev = getInput("dev-branch", "", env);
  const inputRelease = getInput("release-branch", "", env);
  const inputHotfix = getInput("hotfix-branch", "", env);
  const resolvedMain = inputMain || repoConfig?.mainBranch || "main";
  const resolvedDev = inputDev || repoConfig?.devBranch || "dev";
  const resolvedRelease = inputRelease || repoConfig?.releaseBranch || "release/v*";
  const resolvedHotfix = inputHotfix
    ? inputHotfix
    : repoConfig
      ? repoConfig.hotfixBranch ?? "none"
      : "hotfix";
  const resolvedReleaseStem =
    extractVersionedBranchStem(resolvedRelease, "release-branch") || "release";
  const resolvedHotfixStem =
    resolvedHotfix === "none"
      ? null
      : extractVersionedBranchStem(resolvedHotfix, "hotfix-branch");

  const hasCustomMatrixInputs = Boolean(
    getInput("main-allowed-sources", "", env) ||
      getInput("main-allowed-prefixes", "", env) ||
      getInput("dev-allowed-sources", "", env) ||
      effectiveDevPrefixes ||
      getInput("hotfix-allowed-prefixes", "", env) ||
      getInput("dev-allowed-bots", "", env) ||
      getInput("branch-matrix", "", env)
  );

  const branchMatrix =
    repoConfig &&
    !hasCustomMatrixInputs &&
    resolvedMain === repoConfig.mainBranch &&
    resolvedDev === repoConfig.devBranch &&
    resolvedReleaseStem === (repoConfig.releaseBranch || "release") &&
    resolvedHotfixStem === repoConfig.hotfixBranch
      ? repoConfig.branchMatrix
      : buildBranchMatrix({
          mainBranch: resolvedMain,
          devBranch: resolvedDev,
          releaseBranch: resolvedRelease,
          hotfixBranch: resolvedHotfix,
          dependabotPoolBranch:
            repoConfig?.dependabotMode === "branch-pool" ? repoConfig.dependabotPoolBranch ?? null : null,
          mainAllowedSources: getInput("main-allowed-sources", "", env),
          mainAllowedPrefixes: getInput("main-allowed-prefixes", "", env),
          devAllowedSources: getInput("dev-allowed-sources", "", env),
          devAllowedPrefixes: effectiveDevPrefixes,
          hotfixAllowedPrefixes: getInput("hotfix-allowed-prefixes", "", env),
          devAllowedBots: getInput("dev-allowed-bots", "", env),
          branchMatrixJson: getInput("branch-matrix", "", env),
          allowedTypes,
        });

  const rawSyncFloating = getInput("sync-floating-tags", "", env);
  const rawAssoc = getInput("branch-author-associations", "", env);
  const rawReqChecks = getInput("required-checks", "", env);

  const config = {
    mainBranch: branchMatrix.mainBranch,
    devBranch: branchMatrix.devBranch,
    releaseBranch: branchMatrix.releaseBranch,
    hotfixBranch: branchMatrix.hotfixBranch,
    branchMatrix,
    dependabotMode: repoConfig?.dependabotMode || "draft-pool",
    dependabotPoolBranch: branchMatrix.dependabotPoolBranch ?? null,
    ...(repoConfig?.dependabotPromote ? { dependabotPromote: repoConfig.dependabotPromote } : {}),
    ...(repoConfig?.accountType ? { accountType: repoConfig.accountType } : {}),
    ...(repoConfig?.devQueueLock ? { devQueueLock: repoConfig.devQueueLock } : {}),
    allowedTypes,
    syncFloatingTags: rawSyncFloating
      ? parseBoolean("sync-floating-tags", rawSyncFloating)
      : repoConfig
        ? repoConfig.syncFloatingTags
        : true,
    branchAuthorAssociations: rawAssoc
      ? parseAuthorAssociations(rawAssoc)
      : repoConfig?.branchAuthorAssociations ||
        parseAuthorAssociations("OWNER,MEMBER,COLLABORATOR"),
    requiredChecks: rawReqChecks
      ? rawReqChecks
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : repoConfig?.requiredChecks || [],
    timeoutMs,
    env,
  };

  if (mode === "pr-validate" || mode === "pr-merge" || mode === "release") {
    const protection = await inspectRepoBranchProtectionWarning(gh, config, event, env);
    if (protection?.warning) {
      config.protectionWarning = protection.warning;
    }
  }

  if (mode === "issue") {
    await runIssueMode(gh, event, config);
  } else if (mode === "pr-validate") {
    await runPrValidateMode(gh, event, config);
  } else if (mode === "pr-merge") {
    await runPrMergeMode(gh, event, config);
  } else if (mode === "pr-close") {
    await runPrCloseMode(gh, event, config);
  } else if (mode === "release") {
    const allowOidcTagSign = !tagSigner && shouldUseOidc;
    await runReleaseMode(gh, config, {
      headSha: env.GITHUB_SHA || "",
      gitRef: env.GITHUB_REF || "",
      event,
      env,
      oidcTagSign: allowOidcTagSign
        ? {
            brokerUrl: brokerUrlInput,
            audience: audienceInput,
            requireSigned:
              oidcTokenMinted ||
              ["true", "1", "yes"].includes(String(rawUseOidcInput || "").trim().toLowerCase()),
            env,
          }
        : null,
    });
  }
}

if (isDirectExecution()) {
  run().catch((err) => {
    const known = err instanceof ActionRuntimeError || err instanceof GitOpsError;
    logError(known ? err.message : `Unexpected error: ${err?.message || err}`);
    process.exitCode = 1;
  });
}
