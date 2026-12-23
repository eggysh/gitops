/**
 * Copyright (c) 2026 Eggy
 * @author Muhammad Rendra <https://github.com/mnrendra>
 * @license MIT
 */
import { readFileSync } from "node:fs";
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

function resolveMode(requestedMode, eventName, event) {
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

function resolveUseOidc(rawUseOidc, explicitToken, mode, env = process.env) {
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

function loadEventPayload() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) return {};
  try {
    return JSON.parse(readFileSync(eventPath, "utf8"));
  } catch {
    throw new ActionRuntimeError("Failed to parse GITHUB_EVENT_PATH JSON payload.");
  }
}

async function run() {
  const rawMode = getInput("mode", "auto").toLowerCase();
  if (!VALID_MODES.has(rawMode)) {
    throw new ActionRuntimeError(`Invalid mode '${rawMode}'.`);
  }

  const timeoutMs = parseTimeout(getInput("timeout-ms", "15000"));
  const shouldRevoke = parseBoolean("revoke", getInput("revoke", "true"));
  const trustedApiHost = normalizeTrustedHost(getInput("trusted-api-host", ""));
  const explicitToken = getInput("github-token", "");
  const event = rawMode === "token" ? {} : loadEventPayload();
  const mode = resolveMode(rawMode, process.env.GITHUB_EVENT_NAME || "", event);
  setOutput("mode", mode);

  const rawSshSigningKey = getInput("ssh-signing-key", "");
  if (rawSshSigningKey) {
    maskSecretLines(rawSshSigningKey);
  }
  const tagSigner = resolveTagSignerConfig({
    sshSigningKey: rawSshSigningKey,
    taggerName: getInput("tagger-name", "Eggysh Bot"),
    taggerEmail: getInput("tagger-email", ""),
    env: process.env,
  });

  const brokerUrlInput = getInput("broker-url", DEFAULT_BROKER_URL);
  const audienceInput = getInput("audience", "");
  const rawUseOidcInput = getInput("use-oidc", "auto");
  const shouldUseOidc = resolveUseOidc(rawUseOidcInput, explicitToken, mode);

  let token = explicitToken || process.env.GITHUB_TOKEN || "";
  if (shouldUseOidc) {
    // Validate GITHUB_API_URL before minting so an un-revocable token is never issued for a disallowed host.
    normalizeApiUrl(process.env.GITHUB_API_URL || "https://api.github.com", "GITHUB_API_URL", {
      trustedApiHost,
    });
    try {
      const minted = await mintInstallationTokenViaOidc({
        brokerUrl: brokerUrlInput,
        audience: audienceInput,
        shouldRevoke,
        trustedApiHost,
        timeoutMs,
        env: process.env,
        logWarning,
        sanitizeMessage,
      });
      token = minted.token;
    } catch (err) {
      if (mode !== "token" && explicitToken) {
        logWarning(
          `OIDC token minting unavailable (${err?.message || err}); falling back to explicit github-token.`
        );
        maskSecretLines(explicitToken);
        token = explicitToken;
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
    repository: process.env.GITHUB_REPOSITORY || "",
    apiUrl: process.env.GITHUB_API_URL,
    graphqlUrl: process.env.GITHUB_GRAPHQL_URL,
    serverUrl: process.env.GITHUB_SERVER_URL,
    trustedApiHost,
    timeoutMs,
    tagSigner,
  });

  // Load `.github/eggy.json` as repository single source of truth (with clamped pre-first-release `dev` fallback if 0 tags exist)
  let repoConfig = null;
  if (gh.repository) {
    const readRepoEggyFile = async (refQuery = "") => {
      const res = await gh.rest(`/repos/${gh.repository}/contents/.github/eggy.json${refQuery}`);
      if (!res.ok || !res.data || typeof res.data !== "object" || Array.isArray(res.data)) {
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
        if (tagsRes.ok && Array.isArray(tagsRes.data) && tagsRes.data.length === 0) {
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
      if (err instanceof GitOpsError) throw err;
    }
  }

  if (rawMode === "auto" && repoConfig?.gitopsMode === "app") {
    console.log(
      "Repository '.github/eggy.json' sets gitopsMode='app'; skipping duplicate GitHub Action execution."
    );
    setOutput("skipped", "gitops-mode-app");
    return;
  }

  const rawAllowedTypes = getInput("allowed-types", "");
  const allowedTypes = rawAllowedTypes
    ? parseAllowedTypes(rawAllowedTypes)
    : repoConfig?.allowedTypes || parseAllowedTypes("");
  const rawDevPrefixes = getInput("dev-allowed-prefixes", "");
  const effectiveDevPrefixes =
    !rawDevPrefixes || (rawAllowedTypes && rawDevPrefixes === DEFAULT_DEV_PREFIXES_CSV)
      ? ""
      : rawDevPrefixes;

  const inputMain = getInput("main-branch", "");
  const inputDev = getInput("dev-branch", "");
  const inputRelease = getInput("release-branch", "");
  const inputHotfix = getInput("hotfix-branch", "");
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
    getInput("main-allowed-sources", "") ||
      getInput("main-allowed-prefixes", "") ||
      getInput("dev-allowed-sources", "") ||
      effectiveDevPrefixes ||
      getInput("hotfix-allowed-prefixes", "") ||
      getInput("dev-allowed-bots", "") ||
      getInput("branch-matrix", "")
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
          mainAllowedSources: getInput("main-allowed-sources", ""),
          mainAllowedPrefixes: getInput("main-allowed-prefixes", ""),
          devAllowedSources: getInput("dev-allowed-sources", ""),
          devAllowedPrefixes: effectiveDevPrefixes,
          hotfixAllowedPrefixes: getInput("hotfix-allowed-prefixes", ""),
          devAllowedBots: getInput("dev-allowed-bots", ""),
          branchMatrixJson: getInput("branch-matrix", ""),
          allowedTypes,
        });

  const rawSyncFloating = getInput("sync-floating-tags", "");
  const rawAssoc = getInput("branch-author-associations", "");
  const rawReqChecks = getInput("required-checks", "");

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
  };

  if (mode === "issue") {
    await runIssueMode(gh, event, config);
  } else if (mode === "pr-validate") {
    await runPrValidateMode(gh, event, config);
  } else if (mode === "pr-merge") {
    await runPrMergeMode(gh, event, config);
  } else if (mode === "pr-close") {
    await runPrCloseMode(gh, event, config);
  } else if (mode === "release") {
    const allowOidcTagSign =
      !tagSigner &&
      String(rawUseOidcInput || "auto").trim().toLowerCase() !== "false" &&
      Boolean(process.env.ACTIONS_ID_TOKEN_REQUEST_URL && process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN);
    await runReleaseMode(gh, config, {
      headSha: process.env.GITHUB_SHA || "",
      gitRef: process.env.GITHUB_REF || "",
      event,
      oidcTagSign: allowOidcTagSign
        ? {
            brokerUrl: brokerUrlInput,
            audience: audienceInput,
          }
        : null,
    });
  }
}

run().catch((err) => {
  const known = err instanceof ActionRuntimeError || err instanceof GitOpsError;
  logError(known ? err.message : `Unexpected error: ${err?.message || err}`);
  process.exitCode = 1;
});
