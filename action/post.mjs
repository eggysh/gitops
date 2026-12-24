/**
 * Copyright (c) 2026 Eggy
 * @author Muhammad Rendra <https://github.com/mnrendra>
 * @license MIT
 */
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { logWarning, parseTimeout, sanitizeMessage } from "./github.mjs";
import { OIDC_USER_AGENT, isValidInstallationToken, normalizeApiUrl } from "./oidc.mjs";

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
  const token = env.STATE_token;
  if (!token) return;

  if (!isValidInstallationToken(token)) {
    logWarning("Skipping token revocation: STATE_token format is invalid.");
    return;
  }

  console.log(`::add-mask::${token}`);

  let baseUrl;
  try {
    baseUrl = normalizeApiUrl(env.GITHUB_API_URL || "https://api.github.com", "GITHUB_API_URL", {
      trustedApiHost: env.STATE_trusted_api_host || "",
    });
  } catch (err) {
    logWarning(`Skipping token revocation: ${sanitizeMessage(err?.message || String(err))}`);
    return;
  }

  const timeoutMs = parseTimeout(env.STATE_timeout_ms, 10000);

  try {
    const res = await fetch(`${baseUrl}/installation/token`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": OIDC_USER_AGENT,
      },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status === 204) {
      console.log("Installation token revoked cleanly.");
    } else if (res.status === 401) {
      console.log("Installation token was already expired or revoked.");
    } else {
      logWarning(`Token revocation returned HTTP ${res.status}; the token stays valid until it expires.`);
    }
  } catch (err) {
    logWarning(`Token revocation failed: ${sanitizeMessage(err?.message || String(err))}`);
  }
}

if (isDirectExecution()) {
  run();
}
