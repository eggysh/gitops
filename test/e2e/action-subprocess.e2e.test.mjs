/**
 * Copyright (c) 2026 Eggy
 * @author Muhammad Rendra <https://github.com/mnrendra>
 * @license MIT
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MAIN_ENTRY = join(ROOT_DIR, "action", "main.mjs");
const POST_ENTRY = join(ROOT_DIR, "action", "post.mjs");

const HEAD_SHA = "5".repeat(40);
const PARENT_A = "6".repeat(40);
const PARENT_B = "7".repeat(40);
const FAKE_JWT = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJyZXBvOmVnZ3lzaC9naXRvcHMifQ.c2lnbmF0dXJl";
const MINTED_TOKEN = "ghs_e2eSubprocessToken0123456789abcdef";

function spawnActionSubprocess(scriptPath, env) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [scriptPath], {
      cwd: ROOT_DIR,
      env: {
        PATH: process.env.PATH,
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", rejectRun);
    child.on("close", (status) => resolveRun({ status, stdout, stderr }));
  });
}

function parseRunnerKeyValues(raw) {
  const out = {};
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const match = /^([^<]+)<<(.+)$/.exec(line);
    if (!match) continue;
    const [, key, delim] = match;
    const values = [];
    for (i += 1; i < lines.length && lines[i] !== delim; i += 1) {
      values.push(lines[i]);
    }
    out[key] = values.join("\n");
  }
  return out;
}

function encodePkt(str) {
  const buf = Buffer.from(str, "utf8");
  return Buffer.concat([Buffer.from((buf.length + 4).toString(16).padStart(4, "0"), "ascii"), buf]);
}

async function withMockHttpServer(handler, fn) {
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      handler(req, res, Buffer.concat(chunks));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  try {
    return await fn(origin);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

describe("Node 24 subprocess E2E tests for action/main.mjs and action/post.mjs", () => {
  it("mints an OIDC token in main.mjs subprocess with ::add-mask:: protection and revokes it cleanly in post.mjs subprocess", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "eggy-e2e-token-"));
    let revokeRequests = 0;

    try {
      await withMockHttpServer(
        (req, res) => {
          res.setHeader("Content-Type", "application/json");
          if (req.url?.startsWith("/oidc?")) {
            res.writeHead(200);
            res.end(JSON.stringify({ value: FAKE_JWT }));
            return;
          }
          if (req.url === "/token" && req.method === "POST") {
            res.writeHead(200);
            res.end(
              JSON.stringify({
                token: MINTED_TOKEN,
                expires_at: "2026-12-23T18:00:00Z",
                repository: "eggysh/gitops",
              })
            );
            return;
          }
          if (req.url === "/installation/token" && req.method === "DELETE") {
            revokeRequests += 1;
            res.writeHead(204);
            res.end();
            return;
          }
          res.writeHead(404);
          res.end(JSON.stringify({ message: "Not Found" }));
        },
        async (origin) => {
          const outFile = join(tmp, "github-output.txt");
          const stateFile = join(tmp, "github-state.txt");
          writeFileSync(outFile, "");
          writeFileSync(stateFile, "");

          const mainRes = await spawnActionSubprocess(MAIN_ENTRY, {
            INPUT_MODE: "token",
            "INPUT_BROKER-URL": origin,
            ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc?run=1`,
            ACTIONS_ID_TOKEN_REQUEST_TOKEN: "oidc_bearer_token",
            GITHUB_API_URL: origin,
            GITHUB_REPOSITORY: "eggysh/gitops",
            GITHUB_OUTPUT: outFile,
            GITHUB_STATE: stateFile,
          });
          assert.equal(mainRes.status, 0, mainRes.stderr);
          assert.ok(mainRes.stdout.includes(`::add-mask::${FAKE_JWT}`));
          assert.ok(mainRes.stdout.includes(`::add-mask::${MINTED_TOKEN}`));

          const outputs = parseRunnerKeyValues(readFileSync(outFile, "utf8"));
          assert.equal(outputs.mode, "token");
          assert.equal(outputs.token, MINTED_TOKEN);
          assert.equal(outputs.repository, "eggysh/gitops");
          assert.equal(outputs["expires-at"], "2026-12-23T18:00:00Z");

          const state = parseRunnerKeyValues(readFileSync(stateFile, "utf8"));
          assert.equal(state.token, MINTED_TOKEN);

          const postRes = await spawnActionSubprocess(POST_ENTRY, {
            STATE_token: state.token,
            STATE_timeout_ms: state.timeout_ms,
            GITHUB_API_URL: origin,
          });
          assert.equal(postRes.status, 0, postRes.stderr);
          assert.ok(postRes.stdout.includes(`::add-mask::${MINTED_TOKEN}`));
          assert.match(postRes.stdout, /Installation token revoked cleanly\./);
          assert.equal(revokeRequests, 1);
        }
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("executes real subprocess E2E release mode with multiline Ed25519 SSH key masking and Smart-HTTP tag signing", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "eggy-e2e-release-"));
    const { privateKey } = generateKeyPairSync("ed25519");
    const pkcs8Pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const pushedTags = [];

    try {
      await withMockHttpServer(
        (req, res, rawBuf) => {
          const url = req.url || "/";
          if (url.includes("/info/refs?service=git-receive-pack")) {
            const adv = Buffer.concat([
              encodePkt("# service=git-receive-pack\n"),
              Buffer.from("0000", "ascii"),
              encodePkt(`${HEAD_SHA} refs/heads/main\0report-status\n`),
              Buffer.from("0000", "ascii"),
            ]);
            res.writeHead(200, { "Content-Type": "application/x-git-receive-pack-advertisement" });
            res.end(adv);
            return;
          }
          if (url.endsWith("/git-receive-pack") && req.method === "POST") {
            const packIdx = rawBuf.indexOf(Buffer.from("PACK", "ascii"));
            const cmd = rawBuf.subarray(0, packIdx).toString("utf8");
            const m = /refs\/tags\/([^\0\s]+)/.exec(cmd);
            const tagRef = m ? `refs/tags/${m[1]}` : "refs/tags/v0.4.0";
            pushedTags.push(tagRef);
            const reply = Buffer.concat([
              encodePkt("unpack ok\n"),
              encodePkt(`ok ${tagRef}\n`),
              Buffer.from("0000", "ascii"),
            ]);
            res.writeHead(200, { "Content-Type": "application/x-git-receive-pack-result" });
            res.end(reply);
            return;
          }

          res.setHeader("Content-Type", "application/json");
          if (url.startsWith("/repos/eggysh/gitops/contents/.github/eggy.json")) {
            res.writeHead(404);
            res.end(JSON.stringify({ message: "Not Found" }));
            return;
          }
          if (url === `/repos/eggysh/gitops/commits/${HEAD_SHA}`) {
            res.writeHead(200);
            res.end(
              JSON.stringify({
                parents: [{ sha: PARENT_A }, { sha: PARENT_B }],
                commit: {
                  message: "release: v0.4.0 (#30)\n\nVerified E2E subprocess release.",
                  committer: { date: "2026-12-23T19:00:00Z" },
                  verification: { verified: true },
                },
              })
            );
            return;
          }
          if (url.startsWith("/repos/eggysh/gitops/tags?")) {
            res.writeHead(200);
            res.end(JSON.stringify([]));
            return;
          }
          if (url.startsWith(`/repos/eggysh/gitops/commits?sha=${HEAD_SHA}`)) {
            res.writeHead(200);
            res.end(
              JSON.stringify([
                { sha: PARENT_B, commit: { message: "feat: add e2e tests (#29)" }, parents: [{}] },
              ])
            );
            return;
          }
          if (url.startsWith("/repos/eggysh/gitops/git/ref/tags/")) {
            res.writeHead(404);
            res.end(JSON.stringify({ message: "Not Found" }));
            return;
          }
          if (url.startsWith("/repos/eggysh/gitops/git/tags/")) {
            res.writeHead(200);
            res.end(JSON.stringify({ verification: { verified: true } }));
            return;
          }
          if (url === "/repos/eggysh/gitops/releases" && req.method === "POST") {
            res.writeHead(201);
            res.end(
              JSON.stringify({
                html_url: "https://github.com/eggysh/gitops/releases/tag/v0.4.0",
              })
            );
            return;
          }
          if (url === "/repos/eggysh/gitops/git/ref/heads/dev") {
            res.writeHead(200);
            res.end(JSON.stringify({ object: { sha: HEAD_SHA } }));
            return;
          }
          if (url.startsWith("/repos/eggysh/gitops/pulls?state=open")) {
            res.writeHead(200);
            res.end(JSON.stringify([]));
            return;
          }
          res.writeHead(404);
          res.end(JSON.stringify({}));
        },
        async (origin) => {
          const outFile = join(tmp, "out.txt");
          const eventFile = join(tmp, "event.json");
          writeFileSync(outFile, "");
          writeFileSync(eventFile, JSON.stringify({ deleted: false }));

          const relRes = await spawnActionSubprocess(MAIN_ENTRY, {
            "INPUT_GITHUB-TOKEN": MINTED_TOKEN,
            "INPUT_USE-OIDC": "false",
            "INPUT_SSH-SIGNING-KEY": pkcs8Pem,
            "INPUT_TAGGER-NAME": "Eggysh Bot",
            "INPUT_TAGGER-EMAIL": "bot@eggy.example",
            GITHUB_EVENT_NAME: "push",
            GITHUB_EVENT_PATH: eventFile,
            GITHUB_REPOSITORY: "eggysh/gitops",
            GITHUB_REF: "refs/heads/main",
            GITHUB_SHA: HEAD_SHA,
            GITHUB_API_URL: origin,
            GITHUB_GRAPHQL_URL: `${origin}/graphql`,
            GITHUB_SERVER_URL: origin,
            GITHUB_OUTPUT: outFile,
          });
          assert.equal(relRes.status, 0, relRes.stderr);
          for (const keyLine of pkcs8Pem.trim().split("\n")) {
            assert.ok(
              relRes.stdout.includes(`::add-mask::${keyLine.trim()}`),
              "Every line of ssh-signing-key must be masked via ::add-mask::"
            );
          }

          const outputs = parseRunnerKeyValues(readFileSync(outFile, "utf8"));
          assert.equal(outputs.mode, "release");
          assert.equal(outputs.version, "0.4.0");
          assert.equal(outputs.tag, "v0.4.0");
          assert.equal(outputs["major-tag"], "v0");
          assert.equal(outputs["minor-tag"], "v0.4");
          assert.equal(outputs["release-url"], "https://github.com/eggysh/gitops/releases/tag/v0.4.0");
          assert.deepEqual(pushedTags, [
            "refs/tags/v0.4.0",
            "refs/tags/v0",
            "refs/tags/v0.4",
          ]);
        }
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("fails closed with exit code 1 and escapes newline workflow command injection in ::error:: output", async () => {
    const res = await spawnActionSubprocess(MAIN_ENTRY, {
      INPUT_MODE: "bad\r\n::warning::injected",
    });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /^::error::Invalid mode 'bad%0D%0A::warning::injected'\./m);
    assert.equal(res.stderr.includes("\n::warning::injected"), false);
  });
});
