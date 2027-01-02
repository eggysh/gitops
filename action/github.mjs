/**
 * Copyright (c) 2026 Eggy
 * @author Muhammad Rendra <https://github.com/mnrendra>
 * @license MIT
 */
// @eggy-ssot-synced: @eggysh/core
import { appendFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { pushSignedAnnotatedTagViaSmartHttp } from "./cloud-tag-signer.mjs";

export const USER_AGENT = "eggy-app/1";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_MESSAGE_LENGTH = 1500;
const BOT_MARKER_LINE_RE = /^<!-- eggy-(?:gitops|app):[a-z0-9-]+(?::[^\s>]+)? -->$/;
const MAX_TAG_PAGES = 50;
const MAX_COMMENT_PAGES = 10;

export class ActionRuntimeError extends Error {}

export function escapeData(value) {
  return String(value ?? "")
    .replace(/%/g, "%25")
    .replace(/\r/g, "%0D")
    .replace(/\n/g, "%0A");
}

export function sanitizeMessage(value) {
  const text = escapeData(value);
  return text.length > MAX_MESSAGE_LENGTH ? `${text.slice(0, MAX_MESSAGE_LENGTH)}…` : text;
}

export function logError(message) {
  console.error(`::error::${sanitizeMessage(message)}`);
}

export function logWarning(message) {
  console.log(`::warning::${sanitizeMessage(message)}`);
}

export function appendStepSummary(markdown, env = process.env) {
  const filePath = env?.GITHUB_STEP_SUMMARY;
  if (!filePath || !markdown) return;
  try {
    appendFileSync(filePath, `${String(markdown).trimEnd()}\n\n`, "utf8");
  } catch {
    // Non-fatal if runner step summary file is not writable
  }
}

export function isGitHubPlanRestrictionError(status, message) {
  if (status !== 403) return false;
  const text = String(message ?? "");
  return /upgrade to github|make this repository public|rulesets?\b.*not (?:available|supported)|not (?:available|supported).*(?:current )?plan|enable this feature/i.test(
    text
  );
}

export function isGitHubDraftPrPlanRestrictionError(status, message) {
  if (status !== 403 && status !== 422 && status !== 200) return false;
  const text = String(message ?? "");
  return /draft pull requests?\b.*not (?:supported|available)|not supported.*current plan|upgrade to github|make this repository public/i.test(
    text
  );
}

export function formatUnprotectedRepositoryWarning({
  repository,
  mode = "personal",
  mainBranch = "main",
  devBranch = "dev",
  isPrivate = true,
  unprotectedBranches = [],
  planRestricted = false,
}) {
  const owner = String(repository || "").split("/")[0] || String(repository || "");
  const branches = (unprotectedBranches.length > 0 ? unprotectedBranches : [mainBranch, devBranch])
    .filter(Boolean)
    .map((b) => `'${b}'`)
    .join(", ");
  if (isPrivate !== false || planRestricted) {
    const upgradeTarget =
      mode === "organization"
        ? `Upgrade organization '${owner}' to GitHub Team/Enterprise`
        : `Upgrade '${owner}' to GitHub Pro`;
    return `UNPROTECTED PRIVATE REPOSITORY WARNING: '${repository}' is proceeding without GitHub Branch & Tag Rulesets on ${branches} (GitHub Free blocks Rulesets on private repositories). Eggy software GitFlow guards & local .githooks remain active and auto-delete-branch-on-merge is disabled to protect '${devBranch}', but server-side GitHub branch protection is NOT active. ${upgradeTarget} (or make '${repository}' public) and run 'eggy init' (or comment '/eggy setup') to lock zero-bypass protection.`;
  }
  return `UNPROTECTED REPOSITORY WARNING: '${repository}' is proceeding while required branch(es) (${branches}) are unprotected on GitHub. GitHub Branch & Tag Rulesets are 100% free ($0) on public repositories — run 'eggy init' (or comment '/eggy setup') to lock zero-bypass branch & tag protection.`;
}

export async function inspectRepoBranchProtectionWarning(gh, config, event = {}, env = process.env) {
  if (!gh?.repository || typeof gh.rest !== "function") {
    return { unprotectedBranches: [], isPrivate: false, warning: null };
  }
  const mainBranch = config?.mainBranch || "main";
  const devBranch = config?.devBranch || "dev";
  const branchesToCheck = [...new Set([mainBranch, devBranch].filter(Boolean))];
  const unprotectedBranches = [];
  let isPrivate = event?.repository?.private === true;
  let ownerMode =
    config?.accountType ||
    (String(event?.repository?.owner?.type || "").toLowerCase() === "organization"
      ? "organization"
      : "personal");

  try {
    for (const br of branchesToCheck) {
      const encoded = br.split("/").map(encodeURIComponent).join("/");
      try {
        const brRes = await gh.rest(`/repos/${gh.repository}/branches/${encoded}`);
        if (brRes?.ok && brRes.data && typeof brRes.data === "object" && brRes.data.protected === false) {
          unprotectedBranches.push(br);
        }
      } catch {
        // Keep previously confirmed unprotected branches even if a later lookup fails
      }
    }
    if (unprotectedBranches.length === 0) {
      return { unprotectedBranches: [], isPrivate, warning: null };
    }
    if (event?.repository?.private === undefined) {
      try {
        const repoRes = await gh.rest(`/repos/${gh.repository}`);
        if (repoRes?.ok && repoRes.data && typeof repoRes.data === "object") {
          isPrivate = repoRes.data.private === true;
          if (!config?.accountType && String(repoRes.data.owner?.type || "").toLowerCase() === "organization") {
            ownerMode = "organization";
          }
        }
      } catch {
        // Non-fatal metadata lookup failure; proceed with confirmed warning
      }
    }
    const warning = formatUnprotectedRepositoryWarning({
      repository: gh.repository,
      mode: ownerMode,
      mainBranch,
      devBranch,
      isPrivate,
      unprotectedBranches,
    });
    logWarning(warning);
    appendStepSummary(`> [!WARNING]\n> **Unprotected GitHub Repository Warning**\n> ${warning}`, env);
    return { unprotectedBranches, isPrivate, warning };
  } catch {
    return { unprotectedBranches: [], isPrivate, warning: null };
  }
}

export function maskSecretLines(secret, write = console.log) {
  const raw = String(secret ?? "");
  if (!raw) return;
  const seen = new Set();
  const emit = (val) => {
    if (!val || seen.has(val)) return;
    seen.add(val);
    write(`::add-mask::${val}`);
  };
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed) emit(trimmed);
    if (rawLine && rawLine !== trimmed) emit(rawLine);
  }
  if (/[\r\n]/.test(raw)) {
    emit(escapeData(raw));
  }
}

export function getInput(name, fallback = "", env = process.env) {
  const envKey = `INPUT_${name.replace(/ /g, "_").toUpperCase()}`;
  const raw = env[envKey];
  return raw && raw.trim() ? raw.trim() : fallback;
}

export function parseBoolean(name, value) {
  const normalized = String(value).trim().toLowerCase();
  if (["true", "1", "yes"].includes(normalized)) return true;
  if (["false", "0", "no"].includes(normalized)) return false;
  throw new ActionRuntimeError(`Input '${name}' must be 'true' or 'false'.`);
}

export function parseTimeout(value, fallback = 15_000) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(120_000, Math.max(1000, Math.floor(parsed)));
}

export function setFileKeyValue(filePath, key, value) {
  if (!filePath) {
    throw new ActionRuntimeError(`Runner file for '${key}' is not available.`);
  }
  const str = String(value ?? "");
  const delimiter = `ghadelim_${randomBytes(16).toString("hex")}`;
  if (key.includes(delimiter) || str.includes(delimiter)) {
    throw new ActionRuntimeError(`Unexpected delimiter collision while writing '${key}'.`);
  }
  appendFileSync(filePath, `${key}<<${delimiter}\n${str}\n${delimiter}\n`, "utf8");
}

export function setOutput(key, value, env = process.env) {
  const filePath = env.GITHUB_OUTPUT;
  if (!filePath) return;
  setFileKeyValue(filePath, key, value);
}

const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const REBIND_WILDCARD_DOMAIN_RE = /\.(?:nip|sslip|xip|localtest|lvh)\.me$|\.(?:nip|sslip|xip)\.io$/i;

function isDisallowedIpv4(a, b, c = 0) {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function parseIpv4Octets(value) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (!match) return null;
  const octets = match.slice(1).map(Number);
  return octets.every((n) => n <= 255) ? octets : null;
}

// Parses an IPv6 literal (without brackets or zone id) into 8 16-bit groups, or returns null.
export function parseIpv6Groups(value) {
  let text = String(value || "");
  if (!text.includes(":")) return null;
  const lastColon = text.lastIndexOf(":");
  const lastPart = text.slice(lastColon + 1);
  if (lastPart.includes(".")) {
    // Rewrite a trailing dotted IPv4 suffix (e.g. ::ffff:10.0.0.1) as two hex groups.
    const octets = parseIpv4Octets(lastPart);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    text = `${text.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parseHalf = (half) => {
    if (half === "") return [];
    const parts = half.split(":");
    const groups = [];
    for (const part of parts) {
      if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
      groups.push(Number.parseInt(part, 16));
    }
    return groups;
  };
  const head = parseHalf(halves[0]);
  const rest = halves.length === 2 ? parseHalf(halves[1]) : [];
  if (!head || !rest) return null;
  const explicit = head.length + rest.length;
  if (halves.length === 1) {
    return explicit === 8 ? head : null;
  }
  if (explicit > 7) return null;
  return [...head, ...new Array(8 - explicit).fill(0), ...rest];
}

function isDisallowedIpv6(groups) {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  const embeddedV4 = (hi, lo) => isDisallowedIpv4(hi >> 8, hi & 0xff, lo >> 8);
  const firstFourZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0;
  // Unspecified (::), loopback (::1), IPv4-compatible (::/96), IPv4-mapped (::ffff:0:0/96), and SIIT (::ffff:0:0:0/96).
  if (firstFourZero && g4 === 0 && (g5 === 0 || g5 === 0xffff)) {
    return g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1) ? true : embeddedV4(g6, g7);
  }
  if (firstFourZero && g4 === 0xffff && g5 === 0) {
    return embeddedV4(g6, g7);
  }
  // NAT64 well-known (64:ff9b::/96) and local-use (64:ff9b:1::/48).
  if (g0 === 0x64 && g1 === 0xff9b) {
    if (g2 === 1) return true;
    if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return embeddedV4(g6, g7);
  }
  // Teredo (2001:0000::/32 — client IPv4 is XORed with 0xffff in g6:g7) and Documentation (2001:db8::/32).
  if (g0 === 0x2001 && g1 === 0) {
    return embeddedV4(g6 ^ 0xffff, g7 ^ 0xffff);
  }
  if (g0 === 0x2001 && g1 === 0x0db8) {
    return true;
  }
  // 6to4 (2002::/16) embeds an IPv4 address in bits 16-47.
  if (g0 === 0x2002) {
    return embeddedV4(g1, g2);
  }
  return (
    (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) || // Discard-only (100::/64)
    (g0 & 0xfe00) === 0xfc00 || // Unique local (fc00::/7)
    (g0 & 0xffc0) === 0xfe80 || // Link-local (fe80::/10)
    (g0 & 0xffc0) === 0xfec0 || // Deprecated site-local (fec0::/10)
    (g0 & 0xff00) === 0xff00 // Multicast (ff00::/8)
  );
}

export function isDisallowedNonLoopbackHost(rawHost) {
  const host = String(rawHost || "")
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    host.endsWith(".local") ||
    host.endsWith(".localdomain") ||
    REBIND_WILDCARD_DOMAIN_RE.test(host)
  ) {
    return true;
  }
  const ipv4 = parseIpv4Octets(host);
  if (ipv4) {
    return isDisallowedIpv4(ipv4[0], ipv4[1], ipv4[2]);
  }
  if (host.includes(":")) {
    const groups = parseIpv6Groups(host.split("%")[0]);
    // Fail closed on IPv6-looking hosts that cannot be parsed.
    return groups ? isDisallowedIpv6(groups) : true;
  }
  return false;
}

async function readBoundedResponseText(res, maxBytes = MAX_RESPONSE_BYTES) {
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new ActionRuntimeError(`GitHub API response exceeded ${maxBytes} bytes limit.`);
    }
    return text;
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
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new ActionRuntimeError(`GitHub API response exceeded ${maxBytes} bytes limit.`);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder("utf-8").decode(Buffer.concat(chunks, total));
}

export function normalizeTrustedHost(raw) {
  const value = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (!value) return "";
  if (
    value.length > 255 ||
    /[\s/?#@\x00-\x1f\x7f]/.test(value) ||
    value.includes("://") ||
    value.includes("*")
  ) {
    throw new ActionRuntimeError(
      "Input 'trusted-api-host' must be a single exact hostname (without scheme, path, port, or wildcard)."
    );
  }
  if (value.includes(":")) {
    if (!parseIpv6Groups(value)) {
      throw new ActionRuntimeError(
        "Input 'trusted-api-host' must be a single exact hostname (without scheme, path, port, or wildcard)."
      );
    }
    return new URL(`http://[${value}]`).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  }
  return value;
}

export function validateEndpointUrl(name, rawUrl, { trustedApiHost = "" } = {}) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ActionRuntimeError(`${name} is not a valid URL.`);
  }
  if (url.username || url.password) {
    throw new ActionRuntimeError(`${name} must not contain credentials.`);
  }
  if (url.search || url.hash) {
    throw new ActionRuntimeError(`${name} must not contain query or fragment parameters.`);
  }
  const isLoopback = LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback)) {
    throw new ActionRuntimeError(`${name} must use HTTPS.`);
  }
  const normalizedTrustedHost = normalizeTrustedHost(trustedApiHost);
  const normalizedUrlHost = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  const isTrustedHost = Boolean(
    normalizedTrustedHost && normalizedUrlHost === normalizedTrustedHost
  );
  if (!isLoopback && !isTrustedHost && isDisallowedNonLoopbackHost(url.hostname)) {
    throw new ActionRuntimeError(`${name} points to a disallowed private or rebinding host.`);
  }
  return url.toString().replace(/\/+$/, "");
}

export function sanitizeCommentText(value) {
  return String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/[\r\n]+/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]")
    .replace(/`/g, "'")
    .replace(/@/g, "&#64;")
    .trim();
}

export function formatInlineCode(value) {
  const clean = String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/<!--/g, "< !--")
    .replace(/--!?>/g, "-- >")
    .replace(/`/g, "'")
    .trim();
  return `\`${clean}\``;
}

export function extractLeadingBotMarkers(body) {
  if (typeof body !== "string") return [];
  const markers = [];
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!BOT_MARKER_LINE_RE.test(trimmed)) break;
    markers.push(trimmed);
  }
  return markers;
}

function normalizeBotLogin(raw) {
  return typeof raw === "string" ? raw.trim().toLowerCase().replace(/\[bot\]$/, "") : "";
}

function isTrustedBotComment(comment, marker, options = undefined) {
  if (comment?.user?.type !== "Bot" || typeof comment?.body !== "string") {
    return false;
  }
  const markers = extractLeadingBotMarkers(comment.body);
  const hasMarker = markers.some((m) =>
    marker.endsWith("-->") ? m === marker : m.startsWith(marker)
  );
  if (!hasMarker) return false;

  const actualLogin = normalizeBotLogin(comment.user?.login);
  if (!actualLogin) return false;
  if (options?.authorLogin?.trim()) {
    const expectedLogin = normalizeBotLogin(options.authorLogin);
    if (!expectedLogin || actualLogin !== expectedLogin) return false;
  }
  if (options?.authorLoginMustInclude?.trim()) {
    const requiredToken = normalizeBotLogin(options.authorLoginMustInclude);
    if (!requiredToken || !actualLogin.includes(requiredToken)) return false;
  }
  if (options?.excludeAuthorLogins?.length) {
    const excluded = options.excludeAuthorLogins.some(
      (entry) => normalizeBotLogin(entry) === actualLogin
    );
    if (excluded) return false;
  }
  if (options?.bodyMustInclude?.trim()) {
    if (!comment.body.toLowerCase().includes(options.bodyMustInclude.trim().toLowerCase())) {
      return false;
    }
  }
  return true;
}

export function createGitHubClient({
  token,
  repository,
  apiUrl,
  graphqlUrl,
  serverUrl,
  trustedApiHost = "",
  timeoutMs = 15_000,
  tagSigner = null,
}) {
  if (!token) {
    throw new ActionRuntimeError("Missing github-token (or GITHUB_TOKEN).");
  }
  if (!repository || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new ActionRuntimeError(`Invalid GITHUB_REPOSITORY: '${repository}'.`);
  }

  const resolvedTrustedHost = normalizeTrustedHost(trustedApiHost);
  const baseApi = validateEndpointUrl("GITHUB_API_URL", apiUrl || "https://api.github.com", {
    trustedApiHost: resolvedTrustedHost,
  });
  const baseGraphql = validateEndpointUrl("GITHUB_GRAPHQL_URL", graphqlUrl || `${baseApi}/graphql`, {
    trustedApiHost: resolvedTrustedHost,
  });
  if (new URL(baseGraphql).hostname.toLowerCase() !== new URL(baseApi).hostname.toLowerCase()) {
    throw new ActionRuntimeError("GITHUB_GRAPHQL_URL host must match GITHUB_API_URL host.");
  }
  const baseServer = validateEndpointUrl("GITHUB_SERVER_URL", serverUrl || "https://github.com", {
    trustedApiHost: resolvedTrustedHost,
  });
  const [owner, repo] = repository.split("/");

  const MAX_TRANSIENT_RETRIES = 2;
  const retryBaseDelayMs = Math.min(200, Math.max(10, Math.floor((timeoutMs || 15000) / 100)));

  function isRetryableStatus(status, method) {
    if (status === 429 || status === 502 || status === 503 || status === 504) return true;
    const upper = String(method || "GET").toUpperCase();
    return status === 500 && (upper === "GET" || upper === "HEAD");
  }

  function computeRetryDelayMs(res, attempt) {
    const retryAfter = res?.headers?.get?.("retry-after");
    if (retryAfter) {
      const secs = Number.parseInt(retryAfter, 10);
      if (Number.isFinite(secs) && secs >= 0) {
        return Math.min(2000, Math.max(10, secs * 1000));
      }
    }
    return Math.min(2000, retryBaseDelayMs * 2 ** attempt);
  }

  async function rest(path, { method = "GET", body } = {}) {
    if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) {
      throw new ActionRuntimeError(`Invalid GitHub API path: '${path}'.`);
    }
    let res;
    for (let attempt = 0; attempt <= MAX_TRANSIENT_RETRIES; attempt += 1) {
      try {
        res = await fetch(`${baseApi}${path}`, {
          method,
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": USER_AGENT,
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
      } catch (err) {
        if (attempt < MAX_TRANSIENT_RETRIES && (String(method).toUpperCase() === "GET" || String(method).toUpperCase() === "HEAD")) {
          await new Promise((r) => setTimeout(r, computeRetryDelayMs(null, attempt)));
          continue;
        }
        throw new ActionRuntimeError(`GitHub API request failed (${method} ${path}): ${err?.message || err}`);
      }
      if (attempt < MAX_TRANSIENT_RETRIES && isRetryableStatus(res.status, method)) {
        await res.body?.cancel?.().catch(() => undefined);
        await new Promise((r) => setTimeout(r, computeRetryDelayMs(res, attempt)));
        continue;
      }
      break;
    }

    const text = await readBoundedResponseText(res);
    let data;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { status: res.status, ok: res.ok, data };
  }

  async function graphql(query, variables = {}) {
    const isMutation = /^\s*mutation\b/i.test(String(query || ""));
    let res;
    for (let attempt = 0; attempt <= MAX_TRANSIENT_RETRIES; attempt += 1) {
      try {
        res = await fetch(baseGraphql, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
            "Content-Type": "application/json",
            "User-Agent": USER_AGENT,
          },
          body: JSON.stringify({ query, variables }),
        });
      } catch (err) {
        if (!isMutation && attempt < MAX_TRANSIENT_RETRIES) {
          await new Promise((r) => setTimeout(r, computeRetryDelayMs(null, attempt)));
          continue;
        }
        return { status: 0, ok: false, data: null, errors: [{ message: String(err?.message || err) }] };
      }
      if (!isMutation && attempt < MAX_TRANSIENT_RETRIES && isRetryableStatus(res.status, "POST")) {
        await res.body?.cancel?.().catch(() => undefined);
        await new Promise((r) => setTimeout(r, computeRetryDelayMs(res, attempt)));
        continue;
      }
      break;
    }
    let text;
    try {
      text = await readBoundedResponseText(res);
    } catch (err) {
      return { status: res.status, ok: false, data: null, errors: [{ message: String(err?.message || err) }] };
    }
    let json;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = {};
    }
    return { status: res.status, ok: res.ok && !json.errors?.length, data: json.data, errors: json.errors };
  }

  async function listAllTags() {
    const tags = [];
    for (let page = 1; page <= MAX_TAG_PAGES; page += 1) {
      const res = await rest(`/repos/${repository}/tags?per_page=100&page=${page}`);
      if (!res.ok || !Array.isArray(res.data)) {
        throw new ActionRuntimeError(`Failed to list repository tags (HTTP ${res.status}).`);
      }
      if (res.data.length === 0) break;
      for (const item of res.data) {
        if (typeof item?.name === "string" && typeof item?.commit?.sha === "string") {
          tags.push({ name: item.name, sha: item.commit.sha });
        }
      }
      if (res.data.length < 100) break;
      if (page === MAX_TAG_PAGES) {
        throw new ActionRuntimeError(
          `Repository exceeds ${MAX_TAG_PAGES * 100} tags pagination limit; refusing to guess latest SemVer tag.`
        );
      }
    }
    return tags;
  }

  async function findCommentWithMarker(issueNumber, marker, findOptions = undefined) {
    let latestMatch = null;
    for (let page = 1; page <= MAX_COMMENT_PAGES; page += 1) {
      const pageSuffix = page === 1 ? "" : `&page=${page}`;
      const res = await rest(`/repos/${repository}/issues/${issueNumber}/comments?per_page=100${pageSuffix}`);
      if (!res.ok || !Array.isArray(res.data)) return latestMatch;
      for (const c of res.data) {
        if (isTrustedBotComment(c, marker, findOptions)) {
          latestMatch = c;
        }
      }
      if (res.data.length < 100) break;
    }
    return latestMatch;
  }

  async function upsertBotComment(issueNumber, marker, markdownBody) {
    const fullBody = `${marker}\n${markdownBody}`;
    const existing = await findCommentWithMarker(issueNumber, marker);
    if (existing) {
      const patchRes = await rest(`/repos/${repository}/issues/comments/${existing.id}`, {
        method: "PATCH",
        body: { body: fullBody },
      });
      if (patchRes.ok) {
        return patchRes.data;
      }
      if (patchRes.status !== 403) {
        logWarning(`Could not update bot comment on #${issueNumber} (HTTP ${patchRes.status}).`);
        return null;
      }
      // Cross-bot comment ownership (HTTP 403 on PATCH): fall through to POST a fresh bot comment
    }
    const createRes = await rest(`/repos/${repository}/issues/${issueNumber}/comments`, {
      method: "POST",
      body: { body: fullBody },
    });
    if (!createRes.ok) {
      if (createRes.status === 403) {
        logWarning(`Skipping bot comment on #${issueNumber} (read-only token on fork Pull Request).`);
      } else {
        logWarning(`Could not post bot comment on #${issueNumber} (HTTP ${createRes.status}).`);
      }
      return null;
    }
    return createRes.data;
  }

  async function createSignedReleaseTag(tagName, commitSha, message = `Release ${tagName}`) {
    if (tagSigner) {
      const existingRes = await rest(
        `/repos/${repository}/git/ref/tags/${encodeURIComponent(tagName)}`
      );
      if (
        existingRes.status === 200 &&
        existingRes.data?.object?.type === "tag" &&
        typeof existingRes.data.object.sha === "string"
      ) {
        const tagObjRes = await rest(
          `/repos/${repository}/git/tags/${encodeURIComponent(existingRes.data.object.sha)}`
        );
        if (
          tagObjRes.ok &&
          tagObjRes.data?.object?.sha === commitSha &&
          tagObjRes.data?.verification?.verified === true
        ) {
          return { tagSha: existingRes.data.object.sha, verified: true };
        }
      }
      const pushed = await pushSignedAnnotatedTagViaSmartHttp({
        serverUrl: baseServer,
        trustedApiHost: resolvedTrustedHost,
        repository,
        token,
        tagName,
        commitSha,
        message,
        signer: tagSigner,
        force: false,
        timeoutMs,
      });
      let verified = false;
      const verifyRes = await rest(
        `/repos/${repository}/git/tags/${encodeURIComponent(pushed.tagSha)}`
      );
      if (verifyRes.ok && typeof verifyRes.data?.verification?.verified === "boolean") {
        verified = verifyRes.data.verification.verified;
      }
      return { tagSha: pushed.tagSha, verified };
    }

    const commitRes = await rest(`/repos/${repository}/commits/${encodeURIComponent(commitSha)}`);
    const verified = Boolean(commitRes.ok && commitRes.data?.commit?.verification?.verified);
    const refRes = await rest(`/repos/${repository}/git/refs`, {
      method: "POST",
      body: { ref: `refs/tags/${tagName}`, sha: commitSha },
    });
    if (refRes.status !== 201) {
      throw new ActionRuntimeError(
        `Failed to create tag reference 'refs/tags/${tagName}' (HTTP ${refRes.status}).`
      );
    }
    return { tagSha: commitSha, verified };
  }

  async function syncFloatingTag(floatingTag, commitSha, releaseTag = floatingTag) {
    if (tagSigner) {
      const existingRes = await rest(
        `/repos/${repository}/git/ref/tags/${encodeURIComponent(floatingTag)}`
      );
      if (
        existingRes.status === 200 &&
        existingRes.data?.object?.type === "tag" &&
        typeof existingRes.data.object.sha === "string"
      ) {
        const tagObjRes = await rest(
          `/repos/${repository}/git/tags/${encodeURIComponent(existingRes.data.object.sha)}`
        );
        if (
          tagObjRes.ok &&
          tagObjRes.data?.object?.sha === commitSha &&
          tagObjRes.data?.verification?.verified === true
        ) {
          return "updated";
        }
      }
      const pushed = await pushSignedAnnotatedTagViaSmartHttp({
        serverUrl: baseServer,
        trustedApiHost: resolvedTrustedHost,
        repository,
        token,
        tagName: floatingTag,
        commitSha,
        message: `Release ${releaseTag}`,
        signer: tagSigner,
        force: true,
        timeoutMs,
      });
      return pushed.created ? "created" : "updated";
    }

    const existingRes = await rest(
      `/repos/${repository}/git/ref/tags/${encodeURIComponent(floatingTag)}`
    );
    if (
      existingRes.status === 200 &&
      existingRes.data?.object?.type === "tag" &&
      typeof existingRes.data.object.sha === "string"
    ) {
      const tagObjRes = await rest(
        `/repos/${repository}/git/tags/${encodeURIComponent(existingRes.data.object.sha)}`
      );
      if (
        tagObjRes.ok &&
        tagObjRes.data?.object?.sha === commitSha &&
        tagObjRes.data?.verification?.verified === true
      ) {
        return "updated";
      }
    }
    if (
      existingRes.status === 200 &&
      existingRes.data?.object?.type === "commit" &&
      existingRes.data?.object?.sha === commitSha
    ) {
      return "updated";
    }
    if (existingRes.status === 404) {
      const createRes = await rest(`/repos/${repository}/git/refs`, {
        method: "POST",
        body: { ref: `refs/tags/${floatingTag}`, sha: commitSha },
      });
      if (createRes.status === 201) return "created";
      if (createRes.status !== 422) {
        throw new ActionRuntimeError(`Failed to create floating tag '${floatingTag}': HTTP ${createRes.status}.`);
      }
    }
    const updateRes = await rest(`/repos/${repository}/git/refs/tags/${encodeURIComponent(floatingTag)}`, {
      method: "PATCH",
      body: { sha: commitSha, force: true },
    });
    if (!updateRes.ok) {
      throw new ActionRuntimeError(`Failed to update floating tag '${floatingTag}': HTTP ${updateRes.status}.`);
    }
    return "updated";
  }

  return {
    owner,
    repo,
    repository,
    serverUrl: baseServer,
    repoWebUrl: `${baseServer}/${repository}`,
    rest,
    graphql,
    listAllTags,
    findCommentWithMarker,
    upsertBotComment,
    createSignedReleaseTag,
    syncFloatingTag,
  };
}
