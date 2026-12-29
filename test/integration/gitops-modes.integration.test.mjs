/**
 * Copyright (c) 2026 Eggy
 * @author Muhammad Rendra <https://github.com/mnrendra>
 * @license MIT
 */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { resolveTagSignerConfig } from "../../action/cloud-tag-signer.mjs";
import { createGitHubClient } from "../../action/github.mjs";
import { resolveRepoEggyConfig } from "../../action/gitops.mjs";
import {
  runIssueMode,
  runPrCloseMode,
  runPrValidateMode,
  runReleaseMode,
} from "../../action/handlers.mjs";
import { mintInstallationTokenViaOidc } from "../../action/oidc.mjs";

const DEV_SHA = "1".repeat(40);
const FEAT_SHA = "2".repeat(40);
const MAIN_RELEASE_SHA = "3".repeat(40);
const CLOUD_TAG_SHA = "4".repeat(40);
const FAKE_JWT = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJyZXBvOmVnZ3lzaC9naXRvcHMifQ.c2lnbmF0dXJl";
const MINTED_TOKEN = "ghs_integrationToken0123456789abcdef";

function encodePkt(str) {
  const buf = Buffer.from(str, "utf8");
  return Buffer.concat([Buffer.from((buf.length + 4).toString(16).padStart(4, "0"), "ascii"), buf]);
}

async function withIntegrationServer(handler, fn) {
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const rawBuf = Buffer.concat(chunks);
      handler(req, res, rawBuf);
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

describe("Cross-module GitOps modes integration tests (oidc + github + gitops + handlers + cloud-tag-signer)", () => {
  it("integrates OIDC minting, GitHub client, .github/eggy.json resolution, Issue branch provisioning, PR validation, and PR close cleanup", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "eggy-gitops-int-1-"));
    const patchedPrBodies = [];
    const deletedRefs = [];
    let linkedBranchesCreated = 0;

    try {
      await withIntegrationServer(
        (req, res, rawBuf) => {
          const url = req.url || "/";
          const body = rawBuf.length > 0 ? JSON.parse(rawBuf.toString("utf8")) : null;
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
                expires_at: "2026-12-23T15:00:00Z",
                repository: "eggysh/gitops",
              })
            );
            return;
          }
          if (url === "/repos/eggysh/gitops/git/ref/heads/dev") {
            res.writeHead(200);
            res.end(JSON.stringify({ object: { sha: DEV_SHA } }));
            return;
          }
          if (url === "/repos/eggysh/gitops/git/ref/heads/feat/cross-module-sync" && req.method === "GET") {
            res.writeHead(linkedBranchesCreated > 0 ? 200 : 404);
            res.end(
              linkedBranchesCreated > 0
                ? JSON.stringify({ object: { sha: FEAT_SHA } })
                : JSON.stringify({ message: "Not Found" })
            );
            return;
          }
          if (url === "/graphql" && req.method === "POST") {
            linkedBranchesCreated += 1;
            res.writeHead(200);
            res.end(
              JSON.stringify({
                data: {
                  createLinkedBranch: {
                    linkedBranch: { ref: { name: "feat/cross-module-sync" } },
                  },
                },
              })
            );
            return;
          }
          if (url.startsWith("/repos/eggysh/gitops/issues/14/comments")) {
            res.writeHead(req.method === "POST" ? 201 : 200);
            res.end(JSON.stringify(req.method === "POST" ? { id: 101 } : []));
            return;
          }
          if (url === "/repos/eggysh/gitops/issues/14" && req.method === "GET") {
            res.writeHead(200);
            res.end(
              JSON.stringify({
                number: 14,
                title: "feat: cross module sync",
                state: "open",
                author_association: "OWNER",
              })
            );
            return;
          }
          if (url.startsWith("/repos/eggysh/gitops/pulls/21/commits")) {
            res.writeHead(200);
            res.end(
              JSON.stringify([
                { sha: FEAT_SHA, commit: { message: "feat: cross module sync" }, parents: [{}] },
              ])
            );
            return;
          }
          if (url === "/repos/eggysh/gitops/pulls/21" && req.method === "PATCH") {
            patchedPrBodies.push(String(body?.body || ""));
            res.writeHead(200);
            res.end(JSON.stringify({ number: 21 }));
            return;
          }
          if (url.startsWith("/repos/eggysh/gitops/issues/21/comments")) {
            res.writeHead(req.method === "POST" ? 201 : 200);
            res.end(JSON.stringify(req.method === "POST" ? { id: 202 } : []));
            return;
          }
          if (url.startsWith("/repos/eggysh/gitops/pulls?state=open")) {
            res.writeHead(200);
            res.end(JSON.stringify([]));
            return;
          }
          if (
            url === "/repos/eggysh/gitops/git/refs/heads/feat/cross-module-sync" &&
            req.method === "DELETE"
          ) {
            deletedRefs.push(url);
            res.writeHead(204);
            res.end();
            return;
          }
          res.writeHead(200);
          res.end(JSON.stringify({}));
        },
        async (origin) => {
          const outPath = join(tmp, "out.txt");
          const statePath = join(tmp, "state.txt");
          writeFileSync(outPath, "");
          writeFileSync(statePath, "");

          const minted = await mintInstallationTokenViaOidc({
            brokerUrl: origin,
            audience: origin,
            shouldRevoke: true,
            timeoutMs: 5000,
            env: {
              ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc`,
              ACTIONS_ID_TOKEN_REQUEST_TOKEN: "oidc_tok",
              GITHUB_REPOSITORY: "eggysh/gitops",
              GITHUB_OUTPUT: outPath,
              GITHUB_STATE: statePath,
            },
            logWarning: () => {},
            sanitizeMessage: (s) => String(s),
          });
          assert.equal(minted.token, MINTED_TOKEN);

          const config = resolveRepoEggyConfig(
            JSON.stringify({
              gitopsMode: "actions",
              mainBranch: "main",
              devBranch: "dev",
              releaseBranch: "release/v*",
              hotfixBranch: "hotfix/v*",
            })
          );
          const gh = createGitHubClient({
            token: minted.token,
            repository: "eggysh/gitops",
            apiUrl: origin,
            graphqlUrl: `${origin}/graphql`,
            serverUrl: origin,
            timeoutMs: 5000,
          });

          await runIssueMode(
            gh,
            {
              action: "opened",
              repository: { node_id: "R_1" },
              issue: {
                number: 14,
                node_id: "I_14",
                title: "feat: cross module sync",
                author_association: "OWNER",
              },
            },
            config
          );
          assert.equal(linkedBranchesCreated, 1);

          await runPrValidateMode(
            gh,
            {
              action: "opened",
              pull_request: {
                number: 21,
                node_id: "PR_21",
                title: "feat: cross module sync",
                body: "Closes #14",
                state: "open",
                draft: false,
                user: { login: "mnrendra", type: "User" },
                base: { ref: "dev", repo: { full_name: "eggysh/gitops" } },
                head: {
                  ref: "feat/cross-module-sync",
                  sha: FEAT_SHA,
                  repo: { full_name: "eggysh/gitops" },
                },
              },
            },
            config
          );
          assert.equal(patchedPrBodies.length, 1);
          assert.match(patchedPrBodies[0], /issues:\n- feat: cross module sync \(#14\)/);
          assert.match(patchedPrBodies[0], /commits:\n- feat: cross module sync/);

          await runPrCloseMode(
            gh,
            {
              action: "closed",
              pull_request: {
                number: 21,
                merged: true,
                title: "feat: cross module sync",
                body: patchedPrBodies[0],
                user: { login: "mnrendra", type: "User" },
                base: { ref: "dev", repo: { full_name: "eggysh/gitops" } },
                head: {
                  ref: "feat/cross-module-sync",
                  sha: FEAT_SHA,
                  repo: { full_name: "eggysh/gitops", fork: false },
                },
              },
            },
            config
          );
          assert.equal(deletedRefs.length, 1);
        }
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("integrates Ed25519 Smart-HTTP signed tag packfiles AND OIDC /api/tag-sign in runReleaseMode with post-release main -> dev fast-forward", async () => {
    const { privateKey } = generateKeyPairSync("ed25519");
    const pkcs8Pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const tagSigner = resolveTagSignerConfig({
      sshSigningKey: pkcs8Pem,
      taggerName: "Eggysh Bot",
      taggerEmail: "bot@eggy.example",
      env: {},
    });

    const smartHttpPacks = [];
    const publishedReleases = [];
    let devFastForwardedTo = "";

    await withIntegrationServer(
      (req, res, rawBuf) => {
        const url = req.url || "/";
        if (url.includes("/info/refs?service=git-receive-pack")) {
          const adv = Buffer.concat([
            encodePkt("# service=git-receive-pack\n"),
            Buffer.from("0000", "ascii"),
            encodePkt(`${MAIN_RELEASE_SHA} refs/heads/main\0report-status\n`),
            Buffer.from("0000", "ascii"),
          ]);
          res.writeHead(200, { "Content-Type": "application/x-git-receive-pack-advertisement" });
          res.end(adv);
          return;
        }
        if (url.endsWith("/git-receive-pack") && req.method === "POST") {
          const packIdx = rawBuf.indexOf(Buffer.from("PACK", "ascii"));
          assert.ok(packIdx > 0, "Smart-HTTP push must contain a Git PACK payload");
          const cmdHeader = rawBuf.subarray(0, packIdx).toString("utf8");
          const refMatch = /refs\/tags\/([^\0\s]+)/.exec(cmdHeader);
          const pushedRef = refMatch ? `refs/tags/${refMatch[1]}` : "refs/tags/v1.0.0";
          smartHttpPacks.push(pushedRef);
          const reply = Buffer.concat([
            encodePkt("unpack ok\n"),
            encodePkt(`ok ${pushedRef}\n`),
            Buffer.from("0000", "ascii"),
          ]);
          res.writeHead(200, { "Content-Type": "application/x-git-receive-pack-result" });
          res.end(reply);
          return;
        }

        const body = rawBuf.length > 0 ? JSON.parse(rawBuf.toString("utf8")) : null;
        res.setHeader("Content-Type", "application/json");

        if (url === `/repos/eggysh/gitops/commits/${MAIN_RELEASE_SHA}`) {
          res.writeHead(200);
          res.end(
            JSON.stringify({
              parents: [{ sha: DEV_SHA }, { sha: FEAT_SHA }],
              commit: {
                message: "release: v1.0.0 (#25)\n\nBREAKING CHANGE: initial stable release",
                committer: { date: "2026-12-23T10:00:00Z" },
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
        if (url.startsWith(`/repos/eggysh/gitops/commits?sha=${MAIN_RELEASE_SHA}`)) {
          res.writeHead(200);
          res.end(
            JSON.stringify([
              {
                sha: FEAT_SHA,
                commit: { message: "feat!: initial stable release (#14)" },
                parents: [{ sha: DEV_SHA }],
              },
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
          publishedReleases.push(body?.tag_name);
          res.writeHead(201);
          res.end(
            JSON.stringify({
              html_url: `https://github.com/eggysh/gitops/releases/tag/${body?.tag_name}`,
            })
          );
          return;
        }
        if (url === "/repos/eggysh/gitops/git/ref/heads/dev" && req.method === "GET") {
          res.writeHead(200);
          res.end(JSON.stringify({ object: { sha: DEV_SHA } }));
          return;
        }
        if (url === `/repos/eggysh/gitops/compare/dev...${MAIN_RELEASE_SHA}`) {
          res.writeHead(200);
          res.end(JSON.stringify({ ahead_by: 1, behind_by: 0, commits: [] }));
          return;
        }
        if (url === "/repos/eggysh/gitops/git/refs/heads/dev" && req.method === "PATCH") {
          devFastForwardedTo = String(body?.sha || "");
          res.writeHead(200);
          res.end(JSON.stringify({ object: { sha: devFastForwardedTo } }));
          return;
        }
        if (url.startsWith("/repos/eggysh/gitops/pulls?state=open")) {
          res.writeHead(200);
          res.end(JSON.stringify([]));
          return;
        }
        if (url.startsWith("/oidc?")) {
          res.writeHead(200);
          res.end(JSON.stringify({ value: FAKE_JWT }));
          return;
        }
        if (url === "/api/tag-sign" && req.method === "POST") {
          const requestedFloating = Array.isArray(body?.floating_tags) ? body.floating_tags : [];
          res.writeHead(200);
          res.end(
            JSON.stringify({
              tag_sha: CLOUD_TAG_SHA,
              verified: true,
              floating_tags: requestedFloating.map((t, idx) => ({
                tag: t,
                status: idx === 0 ? "updated" : "created",
              })),
            })
          );
          return;
        }
        if (url.startsWith("/repos/eggysh/gitops/git/refs/tags/") && req.method === "PATCH") {
          res.writeHead(500);
          res.end(JSON.stringify({ message: "Unexpected unsigned floating tag PATCH clobber" }));
          return;
        }
        res.writeHead(404);
        res.end(JSON.stringify({}));
      },
      async (origin) => {
        const config = resolveRepoEggyConfig(
          JSON.stringify({
            mainBranch: "main",
            devBranch: "dev",
            releaseBranch: "release/v*",
            hotfixBranch: "hotfix/v*",
            syncFloatingTags: true,
          })
        );

        // 1. Direct Ed25519 Smart-HTTP SSHSIG release flow
        const ghWithSigner = createGitHubClient({
          token: MINTED_TOKEN,
          repository: "eggysh/gitops",
          apiUrl: origin,
          graphqlUrl: `${origin}/graphql`,
          serverUrl: origin,
          timeoutMs: 5000,
          tagSigner,
        });

        await runReleaseMode(ghWithSigner, config, {
          headSha: MAIN_RELEASE_SHA,
          gitRef: "refs/heads/main",
          event: { deleted: false },
        });

        assert.deepEqual(smartHttpPacks, [
          "refs/tags/v1.0.0",
          "refs/tags/v1",
          "refs/tags/v1.0",
        ]);
        assert.deepEqual(publishedReleases, ["v1.0.0"]);
        assert.equal(devFastForwardedTo, MAIN_RELEASE_SHA);

        // 2. Cloud OIDC `/api/tag-sign` broker release flow (zero local SSH key)
        const tmp = mkdtempSync(join(tmpdir(), "eggy-gitops-int-2-"));
        try {
          const outFile = join(tmp, "out.txt");
          writeFileSync(outFile, "");
          const ghCloud = createGitHubClient({
            token: MINTED_TOKEN,
            repository: "eggysh/gitops",
            apiUrl: origin,
            graphqlUrl: `${origin}/graphql`,
            serverUrl: origin,
            timeoutMs: 5000,
          });
          const prevOutput = process.env.GITHUB_OUTPUT;
          process.env.GITHUB_OUTPUT = outFile;
          try {
            await runReleaseMode(ghCloud, config, {
              headSha: MAIN_RELEASE_SHA,
              gitRef: "refs/heads/main",
              event: { deleted: false },
              oidcTagSign: {
                brokerUrl: origin,
                audience: origin,
                env: {
                  ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc`,
                  ACTIONS_ID_TOKEN_REQUEST_TOKEN: "oidc_tok",
                },
              },
            });
          } finally {
            if (prevOutput === undefined) {
              delete process.env.GITHUB_OUTPUT;
            } else {
              process.env.GITHUB_OUTPUT = prevOutput;
            }
          }
          const outputsText = readFileSync(outFile, "utf8");
          assert.match(outputsText, /v1\.0\.0/);
          assert.equal(publishedReleases.length, 2);
        } finally {
          rmSync(tmp, { recursive: true, force: true });
        }
      }
    );
  });
});
