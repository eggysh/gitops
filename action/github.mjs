import { appendFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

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

export function isDisallowedNonLoopbackHost(rawHost) {
  const host = String(rawHost || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host.endsWith(".internal") || host.endsWith(".local") || REBIND_WILDCARD_DOMAIN_RE.test(host)) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  if (host.includes(":")) {
    return (
      host === "::" ||
      host === "::1" ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("fe80") ||
      host.startsWith("::ffff:127.") ||
      host.startsWith("::ffff:10.") ||
      host.startsWith("::ffff:169.254.") ||
      host.startsWith("::ffff:192.168.")
    );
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
  return Buffer.concat(chunks, total).toString("utf8");
}

export function validateEndpointUrl(name, rawUrl) {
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
  if (!isLoopback && isDisallowedNonLoopbackHost(url.hostname)) {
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

function isTrustedBotComment(comment, marker) {
  if (comment?.user?.type !== "Bot" || typeof comment?.body !== "string") {
    return false;
  }
  const markers = extractLeadingBotMarkers(comment.body);
  return markers.some((m) => (marker.endsWith("-->") ? m === marker : m.startsWith(marker)));
}

export function createGitHubClient({ token, repository, apiUrl, graphqlUrl, serverUrl, timeoutMs }) {
  if (!token) {
    throw new ActionRuntimeError("Missing github-token (or GITHUB_TOKEN).");
  }
  if (!repository || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new ActionRuntimeError(`Invalid GITHUB_REPOSITORY: '${repository}'.`);
  }

  const baseApi = validateEndpointUrl("GITHUB_API_URL", apiUrl || "https://api.github.com");
  const baseGraphql = validateEndpointUrl("GITHUB_GRAPHQL_URL", graphqlUrl || `${baseApi}/graphql`);
  if (new URL(baseGraphql).hostname.toLowerCase() !== new URL(baseApi).hostname.toLowerCase()) {
    throw new ActionRuntimeError("GITHUB_GRAPHQL_URL host must match GITHUB_API_URL host.");
  }
  const baseServer = validateEndpointUrl("GITHUB_SERVER_URL", serverUrl || "https://github.com");
  const [owner, repo] = repository.split("/");

  async function rest(path, { method = "GET", body } = {}) {
    if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) {
      throw new ActionRuntimeError(`Invalid GitHub API path: '${path}'.`);
    }
    let res;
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
      throw new ActionRuntimeError(`GitHub API request failed (${method} ${path}): ${err?.message || err}`);
    }

    const text = await readBoundedResponseText(res);
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { status: res.status, ok: res.ok, data };
  }

  async function graphql(query, variables = {}) {
    let res;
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
      return { status: 0, ok: false, data: null, errors: [{ message: String(err?.message || err) }] };
    }
    let text;
    try {
      text = await readBoundedResponseText(res);
    } catch (err) {
      return { status: res.status, ok: false, data: null, errors: [{ message: String(err?.message || err) }] };
    }
    let json = {};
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

  async function findCommentWithMarker(issueNumber, marker) {
    for (let page = 1; page <= MAX_COMMENT_PAGES; page += 1) {
      const pageSuffix = page === 1 ? "" : `&page=${page}`;
      const res = await rest(`/repos/${repository}/issues/${issueNumber}/comments?per_page=100${pageSuffix}`);
      if (!res.ok || !Array.isArray(res.data)) return null;
      const found = res.data.find((c) => isTrustedBotComment(c, marker));
      if (found) return found;
      if (res.data.length < 100) break;
    }
    return null;
  }

  async function upsertBotComment(issueNumber, marker, markdownBody) {
    const fullBody = `${marker}\n${markdownBody}`;
    const existing = await findCommentWithMarker(issueNumber, marker);
    if (existing) {
      const patchRes = await rest(`/repos/${repository}/issues/comments/${existing.id}`, {
        method: "PATCH",
        body: { body: fullBody },
      });
      if (!patchRes.ok) {
        logWarning(`Could not update bot comment on #${issueNumber} (HTTP ${patchRes.status}).`);
        return null;
      }
      return patchRes.data;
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

  async function createSignedTagObject(tagName, commitSha, message) {
    const res = await rest(`/repos/${repository}/git/tags`, {
      method: "POST",
      body: {
        tag: tagName,
        message,
        object: commitSha,
        type: "commit",
      },
    });
    if (res.status !== 201 || typeof res.data?.sha !== "string") {
      throw new ActionRuntimeError(
        `Failed to create signed annotated tag object '${tagName}' (HTTP ${res.status}).`
      );
    }
    return {
      tagSha: res.data.sha,
      verified: Boolean(res.data?.verification?.verified),
    };
  }

  async function createSignedReleaseTag(tagName, commitSha, message = `Release ${tagName}`) {
    const { tagSha, verified } = await createSignedTagObject(tagName, commitSha, message);
    const refRes = await rest(`/repos/${repository}/git/refs`, {
      method: "POST",
      body: { ref: `refs/tags/${tagName}`, sha: tagSha },
    });
    if (refRes.status !== 201) {
      throw new ActionRuntimeError(
        `Failed to create tag reference 'refs/tags/${tagName}' (HTTP ${refRes.status}).`
      );
    }
    return { tagSha, verified };
  }

  async function syncFloatingTag(floatingTag, commitSha, releaseTag = floatingTag) {
    const { tagSha } = await createSignedTagObject(
      floatingTag,
      commitSha,
      `Release ${floatingTag} (${releaseTag})`
    );
    const createRes = await rest(`/repos/${repository}/git/refs`, {
      method: "POST",
      body: { ref: `refs/tags/${floatingTag}`, sha: tagSha },
    });
    if (createRes.status === 201) return "created";
    if (createRes.status !== 422) {
      throw new ActionRuntimeError(`Failed to create floating tag '${floatingTag}': HTTP ${createRes.status}.`);
    }
    const updateRes = await rest(`/repos/${repository}/git/refs/tags/${floatingTag}`, {
      method: "PATCH",
      body: { sha: tagSha, force: true },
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
