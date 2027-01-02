/**
 * Copyright (c) 2026 Eggy
 * @author Muhammad Rendra <https://github.com/mnrendra>
 * @license MIT
 */
// @eggy-ssot-synced: @eggysh/core
import {
  ActionRuntimeError,
  isDisallowedNonLoopbackHost,
  normalizeTrustedHost,
  setFileKeyValue,
  validateEndpointUrl,
} from "./github.mjs";

export const DEFAULT_BROKER_URL = "https://api.eggy.sh";
export const OIDC_USER_AGENT = "eggy-app/1";
export const EGGY_DOCS_DOMAINS = Object.freeze({
  production: "docs.eggy.sh",
  staging: "docs-stg.eggy.sh",
  hotfix: "docs-hot.eggy.sh",
  development: "docs-dev.eggy.sh",
});
export const EGGY_LOCAL_DOCS_ORIGIN = "http://localhost:3002";

export function resolveEggyDocsOrigin(brokerUrlOrRef = DEFAULT_BROKER_URL) {
  const raw = String(brokerUrlOrRef ?? "").trim().toLowerCase();
  if (!raw) return `https://${EGGY_DOCS_DOMAINS.production}`;
  if (raw === "local") {
    return EGGY_LOCAL_DOCS_ORIGIN;
  }
  if (raw === "hot" || raw === "hotfix" || raw.startsWith("hotfix/")) {
    return `https://${EGGY_DOCS_DOMAINS.hotfix}`;
  }
  if (raw === "stg" || raw === "staging" || raw.startsWith("release/")) {
    return `https://${EGGY_DOCS_DOMAINS.staging}`;
  }
  if (raw === "dev" || raw === "development") {
    return `https://${EGGY_DOCS_DOMAINS.development}`;
  }
  let host = raw;
  if (raw.startsWith("http://") || raw.startsWith("https://")) {
    try {
      host = new URL(raw).hostname.toLowerCase();
    } catch {
      host = raw;
    }
  }
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost")) {
    return EGGY_LOCAL_DOCS_ORIGIN;
  }
  if (host === "api-hot.eggy.sh" || host === "hot.eggy.sh" || host === EGGY_DOCS_DOMAINS.hotfix || host.includes("-hot.") || host.startsWith("hot.")) {
    return `https://${EGGY_DOCS_DOMAINS.hotfix}`;
  }
  if (host === "api-stg.eggy.sh" || host === "stg.eggy.sh" || host === EGGY_DOCS_DOMAINS.staging || host.includes("-stg.") || host.startsWith("stg.")) {
    return `https://${EGGY_DOCS_DOMAINS.staging}`;
  }
  if (host === "api-dev.eggy.sh" || host === "dev.eggy.sh" || host === EGGY_DOCS_DOMAINS.development || host.includes("-dev.") || host.startsWith("dev.")) {
    return `https://${EGGY_DOCS_DOMAINS.development}`;
  }
  return `https://${EGGY_DOCS_DOMAINS.production}`;
}

export function buildEggyDocsUrl(pathAndHash = "/", brokerUrlOrRef = DEFAULT_BROKER_URL) {
  const origin = resolveEggyDocsOrigin(brokerUrlOrRef);
  const raw = String(pathAndHash ?? "").trim();
  if (!raw || raw === "/") return origin;
  if (raw.startsWith("#")) return `${origin}/${raw}`;
  return `${origin}${raw.startsWith("/") ? raw : `/${raw}`}`;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const TOKEN_REGEX = /^[\x21-\x7e]{20,4096}$/;
const REPO_NAME_REGEX = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function isValidInstallationToken(value) {
  return typeof value === "string" && TOKEN_REGEX.test(value);
}

export function normalizeBrokerUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? "").trim());
  } catch {
    throw new ActionRuntimeError("Invalid broker-url.");
  }

  if (url.username || url.password) {
    throw new ActionRuntimeError("broker-url must not contain credentials.");
  }
  if (url.search || url.hash || (url.pathname && url.pathname !== "/")) {
    throw new ActionRuntimeError("broker-url must be an origin only (no path, query, or fragment).");
  }

  const isLoopback = LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback)) {
    throw new ActionRuntimeError("broker-url must use HTTPS.");
  }
  if (!isLoopback && isDisallowedNonLoopbackHost(url.hostname)) {
    throw new ActionRuntimeError("broker-url points to a disallowed private or rebinding host.");
  }

  return url.origin;
}

export function normalizeApiUrl(raw, label = "GITHUB_API_URL", { trustedApiHost = "" } = {}) {
  let url;
  try {
    url = new URL(String(raw ?? "").trim());
  } catch {
    throw new ActionRuntimeError(`${label} is not a valid URL.`);
  }
  if (url.username || url.password) {
    throw new ActionRuntimeError(`${label} must not contain credentials.`);
  }
  if (url.search || url.hash) {
    throw new ActionRuntimeError(`${label} must not contain query or fragment parameters.`);
  }
  return validateEndpointUrl(label, url.toString(), { trustedApiHost });
}

export function validateAudience(raw) {
  const audience = String(raw ?? "").trim();
  if (!audience || audience.length > 512 || /[\s\x00-\x1f\x7f]/.test(audience)) {
    throw new ActionRuntimeError("Invalid audience input.");
  }
  return audience;
}

export function buildOidcRequestUrl(requestUrl, audience) {
  let url;
  try {
    url = new URL(requestUrl);
  } catch {
    throw new ActionRuntimeError("ACTIONS_ID_TOKEN_REQUEST_URL is not a valid URL.");
  }
  if (url.username || url.password) {
    throw new ActionRuntimeError("ACTIONS_ID_TOKEN_REQUEST_URL must not contain credentials.");
  }
  const isLoopback = LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback)) {
    throw new ActionRuntimeError("ACTIONS_ID_TOKEN_REQUEST_URL must use HTTPS.");
  }
  if (!isLoopback && isDisallowedNonLoopbackHost(url.hostname)) {
    throw new ActionRuntimeError(
      "ACTIONS_ID_TOKEN_REQUEST_URL points to a disallowed private or rebinding host."
    );
  }
  url.searchParams.set("audience", audience);
  return url.toString();
}

export function validateBrokerResponse(data, expectedRepository) {
  if (!data || typeof data !== "object") {
    throw new ActionRuntimeError("Broker returned a malformed response.");
  }
  const expected = String(expectedRepository ?? "").trim();
  if (!REPO_NAME_REGEX.test(expected)) {
    throw new ActionRuntimeError("GITHUB_REPOSITORY is missing or invalid.");
  }

  const { token, expires_at: expiresAt, repository } = data;
  if (!isValidInstallationToken(token)) {
    throw new ActionRuntimeError("Broker returned a malformed token.");
  }
  if (expiresAt !== undefined && expiresAt !== null && typeof expiresAt !== "string") {
    throw new ActionRuntimeError("Broker returned a malformed expires_at.");
  }
  if (typeof repository !== "string" || !REPO_NAME_REGEX.test(repository)) {
    throw new ActionRuntimeError("Broker returned a malformed repository.");
  }
  if (repository.toLowerCase() !== expected.toLowerCase()) {
    throw new ActionRuntimeError(
      `Broker returned a token for '${repository}', expected '${expected}'.`
    );
  }

  return { token, expiresAt: expiresAt || "", repository };
}

const MAX_OIDC_JSON_BYTES = 262_144;

async function readJsonSafe(res) {
  try {
    const declaredLen = Number(res.headers?.get?.("content-length") || "0");
    if (Number.isFinite(declaredLen) && declaredLen > MAX_OIDC_JSON_BYTES) {
      await res.body?.cancel?.().catch(() => undefined);
      throw new ActionRuntimeError(
        `OIDC broker response exceeded ${MAX_OIDC_JSON_BYTES} bytes limit.`
      );
    }
    if (!res.body || typeof res.body.getReader !== "function") {
      const txt = await res.text();
      if (Buffer.byteLength(txt, "utf8") > MAX_OIDC_JSON_BYTES) {
        throw new ActionRuntimeError(
          `OIDC broker response exceeded ${MAX_OIDC_JSON_BYTES} bytes limit.`
        );
      }
      return JSON.parse(txt.replace(/^\uFEFF/, ""));
    }
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > MAX_OIDC_JSON_BYTES) {
            await reader.cancel().catch(() => undefined);
            throw new ActionRuntimeError(
              `OIDC broker response exceeded ${MAX_OIDC_JSON_BYTES} bytes limit.`
            );
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    const merged = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
    return JSON.parse(merged.replace(/^\uFEFF/, ""));
  } catch (err) {
    if (err instanceof ActionRuntimeError) throw err;
    return {};
  }
}

export async function mintInstallationTokenViaOidc({
  brokerUrl,
  audience,
  shouldRevoke,
  trustedApiHost = "",
  timeoutMs,
  exportOutputs = true,
  env = process.env,
  logWarning,
  sanitizeMessage,
}) {
  const brokerOrigin = normalizeBrokerUrl(brokerUrl || DEFAULT_BROKER_URL);
  const resolvedAudience = validateAudience(audience || brokerOrigin);
  const resolvedTrustedHost = normalizeTrustedHost(trustedApiHost);

  const requestUrl = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!requestUrl || !requestToken) {
    throw new ActionRuntimeError(
      "Missing GitHub Actions OIDC environment. Ensure your workflow or job sets `permissions: id-token: write`."
    );
  }

  if (exportOutputs && !env.GITHUB_OUTPUT) {
    throw new ActionRuntimeError(
      "GITHUB_OUTPUT is not available; this action must run on a GitHub Actions runner."
    );
  }

  const expectedRepository = String(env.GITHUB_REPOSITORY ?? "").trim();
  if (!REPO_NAME_REGEX.test(expectedRepository)) {
    throw new ActionRuntimeError("GITHUB_REPOSITORY is missing or invalid.");
  }

  let oidcRes;
  try {
    oidcRes = await fetch(buildOidcRequestUrl(requestUrl, resolvedAudience), {
      headers: { Authorization: `bearer ${requestToken}`, "User-Agent": OIDC_USER_AGENT },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new ActionRuntimeError(`Failed to reach GitHub OIDC endpoint: ${err?.message || err}`);
  }

  if (!oidcRes.ok) {
    throw new ActionRuntimeError(`GitHub OIDC endpoint returned HTTP ${oidcRes.status}.`);
  }

  const oidcData = await readJsonSafe(oidcRes);
  const oidcJwt = typeof oidcData?.value === "string" ? oidcData.value : "";
  if (
    oidcJwt.length > 8192 ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(oidcJwt)
  ) {
    throw new ActionRuntimeError("GitHub OIDC endpoint returned an empty or malformed JWT.");
  }
  console.log(`::add-mask::${oidcJwt}`);

  let brokerRes;
  try {
    brokerRes = await fetch(new URL("/token", brokerOrigin), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${oidcJwt}`,
        Accept: "application/json",
        "User-Agent": OIDC_USER_AGENT,
      },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new ActionRuntimeError(
      `Failed to reach OIDC Token Broker (${brokerOrigin}): ${err?.message || err}`
    );
  }

  const data = await readJsonSafe(brokerRes);
  if (!brokerRes.ok) {
    const reason = typeof data?.error === "string" ? data.error : "Unknown error";
    throw new ActionRuntimeError(
      `Broker rejected token request (HTTP ${brokerRes.status}): ${reason}`
    );
  }

  const minted = validateBrokerResponse(data, expectedRepository);

  console.log(`::add-mask::${minted.token}`);

  if (shouldRevoke) {
    if (env.GITHUB_STATE) {
      setFileKeyValue(env.GITHUB_STATE, "token", minted.token);
      setFileKeyValue(env.GITHUB_STATE, "timeout_ms", String(timeoutMs));
      if (resolvedTrustedHost) {
        setFileKeyValue(env.GITHUB_STATE, "trusted_api_host", resolvedTrustedHost);
      }
    } else {
      logWarning("GITHUB_STATE is not available; the token will not be revoked automatically.");
    }
  }

  if (exportOutputs && env.GITHUB_OUTPUT) {
    setFileKeyValue(env.GITHUB_OUTPUT, "token", minted.token);
    setFileKeyValue(env.GITHUB_OUTPUT, "expires-at", minted.expiresAt);
    setFileKeyValue(env.GITHUB_OUTPUT, "repository", minted.repository);
  }

  console.log(
    `Minted single-repo token for ${sanitizeMessage(minted.repository)} (expires ${sanitizeMessage(minted.expiresAt || "in 1h")}).`
  );

  return minted;
}

export async function requestCloudSignedTagsViaOidc({
  brokerUrl,
  audience,
  tag,
  commitSha,
  message = "",
  floatingTags = [],
  timeoutMs = 20_000,
  requireSigned = false,
  env = process.env,
  logWarning,
}) {
  const brokerOrigin = normalizeBrokerUrl(brokerUrl || DEFAULT_BROKER_URL);
  const resolvedAudience = validateAudience(audience || brokerOrigin);
  const isOfficialEggyBroker = /^https:\/\/api(?:-(?:dev|stg|hot))?\.eggy\.sh$/i.test(
    brokerOrigin
  );
  const mustFailClosed = Boolean(requireSigned) || isOfficialEggyBroker;

  const requestUrl = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!requestUrl || !requestToken) {
    if (mustFailClosed) {
      throw new ActionRuntimeError(
        "Cloud tag signing requires GitHub Actions OIDC ('permissions: id-token: write'); refusing to fall back to an unsigned tag."
      );
    }
    return null;
  }

  let oidcRes;
  try {
    oidcRes = await fetch(buildOidcRequestUrl(requestUrl, resolvedAudience), {
      headers: { Authorization: `bearer ${requestToken}`, "User-Agent": OIDC_USER_AGENT },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const msg = `Cloud tag signing OIDC token request failed (${err?.message || err})`;
    if (mustFailClosed) {
      throw new ActionRuntimeError(`${msg}; refusing to fall back to an unsigned tag.`);
    }
    logWarning?.(`${msg}; falling back.`);
    return null;
  }
  if (!oidcRes.ok) {
    const msg = `Cloud tag signing OIDC endpoint returned HTTP ${oidcRes.status}`;
    if (mustFailClosed) {
      throw new ActionRuntimeError(`${msg}; refusing to fall back to an unsigned tag.`);
    }
    logWarning?.(`${msg}; falling back.`);
    return null;
  }
  const oidcData = await readJsonSafe(oidcRes);
  const oidcJwt = typeof oidcData?.value === "string" ? oidcData.value : "";
  if (
    oidcJwt.length > 8192 ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(oidcJwt)
  ) {
    if (mustFailClosed) {
      throw new ActionRuntimeError(
        "Cloud tag signing OIDC endpoint returned an invalid JWT; refusing to fall back to an unsigned tag."
      );
    }
    return null;
  }
  console.log(`::add-mask::${oidcJwt}`);

  let signRes;
  try {
    signRes = await fetch(new URL("/api/tag-sign", brokerOrigin), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${oidcJwt}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": OIDC_USER_AGENT,
      },
      body: JSON.stringify({
        tag,
        commit_sha: commitSha,
        ...(message ? { message } : {}),
        ...(Array.isArray(floatingTags) && floatingTags.length > 0
          ? { floating_tags: floatingTags }
          : {}),
      }),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const msg = `Cloud tag signing broker unreachable (${err?.message || err})`;
    if (mustFailClosed) {
      throw new ActionRuntimeError(`${msg}; refusing to fall back to an unsigned lightweight tag.`);
    }
    logWarning?.(`${msg}; falling back.`);
    return null;
  }

  const data = await readJsonSafe(signRes);
  if (signRes.status === 404 && !isOfficialEggyBroker) {
    logWarning?.(
      "Cloud tag signing endpoint /api/tag-sign returned HTTP 404 on custom broker; falling back."
    );
    return null;
  }
  const isUnenrolledRepoDecline =
    data?.code === "REPOSITORY_NOT_ENROLLED" ||
    (!data?.code &&
      /not enrolled|not installed/i.test(typeof data?.error === "string" ? data.error : ""));
  if (
    (signRes.status === 401 || signRes.status === 403) &&
    !requireSigned &&
    (!isOfficialEggyBroker || isUnenrolledRepoDecline) &&
    data?.code !== "COMMIT_NOT_ON_GOVERNED_BRANCH"
  ) {
    const reason = typeof data?.error === "string" ? data.error : `HTTP ${signRes.status}`;
    logWarning?.(`Cloud tag signing broker declined unenrolled repository (${reason}); falling back.`);
    return null;
  }
  if (!signRes.ok) {
    const reason = typeof data?.error === "string" ? data.error : `HTTP ${signRes.status}`;
    if (mustFailClosed) {
      throw new ActionRuntimeError(
        `Cloud tag signing broker failed (${reason}); refusing to fall back to an unsigned lightweight tag.`
      );
    }
    logWarning?.(`Cloud tag signing broker declined request (${reason}); falling back.`);
    return null;
  }
  if (
    typeof data?.tag_sha !== "string" ||
    !/^[0-9a-f]{40}$/i.test(data.tag_sha) ||
    !data?.verified
  ) {
    if (mustFailClosed) {
      throw new ActionRuntimeError(
        "Cloud tag signing broker returned an unverified or malformed tag signature response."
      );
    }
    logWarning?.("Cloud tag signing broker returned an unverified or malformed tag response; falling back.");
    return null;
  }
  return {
    tagSha: data.tag_sha,
    verified: true,
    floatingTags: Array.isArray(data.floating_tags) ? data.floating_tags : [],
  };
}
