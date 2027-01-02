/**
 * Copyright (c) 2026 Eggy
 * @author Muhammad Rendra <https://github.com/mnrendra>
 * @license MIT
 */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import * as cloudTagSignerMod from "../../action/cloud-tag-signer.mjs";
import * as githubMod from "../../action/github.mjs";
import * as gitopsMod from "../../action/gitops.mjs";
import * as handlersMod from "../../action/handlers.mjs";
import * as mainMod from "../../action/main.mjs";
import * as oidcMod from "../../action/oidc.mjs";
import * as postMod from "../../action/post.mjs";

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ACTION_DIR = join(ROOT_DIR, "action");

const TESTED_ACTION_MODULES = new Map([
  ["cloud-tag-signer.mjs", cloudTagSignerMod],
  ["github.mjs", githubMod],
  ["gitops.mjs", gitopsMod],
  ["handlers.mjs", handlersMod],
  ["main.mjs", mainMod],
  ["oidc.mjs", oidcMod],
  ["post.mjs", postMod],
]);

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);
const FAKE_JWT = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJyZXBvOmVnZ3lzaC9naXRvcHMifQ.c2lnbmF0dXJl";
const FAKE_TOKEN = "ghs_unitTestTokenValue0123456789abcdef";

function sshWireStr(value) {
  const buf = Buffer.isBuffer(value) ? value : Buffer.from(String(value), "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(buf.length, 0);
  return Buffer.concat([len, buf]);
}

function generateTestEd25519Keys() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pkcs8Pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const privJwk = privateKey.export({ format: "jwk" });
  const pubJwk = publicKey.export({ format: "jwk" });
  const seed = Buffer.from(privJwk.d, "base64url");
  const pubRaw = Buffer.from(pubJwk.x, "base64url");

  const pubBlob = Buffer.concat([sshWireStr("ssh-ed25519"), sshWireStr(pubRaw)]);
  const check = Buffer.alloc(8);
  check.writeUInt32BE(0x41424344, 0);
  check.writeUInt32BE(0x41424344, 4);
  let privSection = Buffer.concat([
    check,
    sshWireStr("ssh-ed25519"),
    sshWireStr(pubRaw),
    sshWireStr(Buffer.concat([seed, pubRaw])),
    sshWireStr("bot@eggy.example"),
  ]);
  const padNeeded = (8 - (privSection.length % 8)) % 8;
  if (padNeeded > 0) {
    const pad = Buffer.alloc(padNeeded);
    for (let i = 0; i < padNeeded; i += 1) pad[i] = i + 1;
    privSection = Buffer.concat([privSection, pad]);
  }
  const numKeys = Buffer.alloc(4);
  numKeys.writeUInt32BE(1, 0);
  const rawOpenssh = Buffer.concat([
    Buffer.from("openssh-key-v1\0", "ascii"),
    sshWireStr("none"),
    sshWireStr("none"),
    sshWireStr(Buffer.alloc(0)),
    numKeys,
    sshWireStr(pubBlob),
    sshWireStr(privSection),
  ]);
  const header = ["-----BEGIN", "OPENSSH", "PRIVATE KEY-----"].join(" ");
  const footer = ["-----END", "OPENSSH", "PRIVATE KEY-----"].join(" ");
  const opensshPem = `${header}\n${rawOpenssh.toString("base64")}\n${footer}\n`;
  return { pkcs8Pem, opensshPem, privateKey, publicKey };
}

function encodePkt(str) {
  const buf = Buffer.from(str, "utf8");
  return Buffer.concat([Buffer.from((buf.length + 4).toString(16).padStart(4, "0"), "ascii"), buf]);
}

async function withLoopbackServer(handler, fn) {
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  try {
    return await fn(origin);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

describe("100% action/*.mjs module coverage inventory", () => {
  it("imports and unit-tests every action/*.mjs file on disk with zero untested modules", () => {
    const diskFiles = readdirSync(ACTION_DIR)
      .filter((name) => name.endsWith(".mjs"))
      .sort();
    const expectedFiles = [...TESTED_ACTION_MODULES.keys()].sort();
    const untestedFiles = diskFiles.filter((name) => !TESTED_ACTION_MODULES.has(name));
    assert.deepEqual(untestedFiles, [], `Untested action modules detected: ${untestedFiles.join(", ")}`);
    assert.deepEqual(diskFiles, expectedFiles);
    assert.equal(diskFiles.length, 7);
    for (const [name, mod] of TESTED_ACTION_MODULES.entries()) {
      assert.ok(Object.keys(mod).length > 0, `Module ${name} must export testable symbols`);
    }
  });
});

describe("action/cloud-tag-signer.mjs unit tests", () => {
  const keys = generateTestEd25519Keys();

  it("parses Ed25519 PKCS#8 PEM, base64-encoded PEM, and OpenSSH private keys and rejects invalid keys", () => {
    const fromPem = cloudTagSignerMod.parseEd25519SigningPrivateKey(keys.pkcs8Pem, "bot@eggy.example");
    const fromEscaped = cloudTagSignerMod.parseEd25519SigningPrivateKey(
      keys.pkcs8Pem.replace(/\n/g, "\\n"),
      "bot@eggy.example"
    );
    const fromB64 = cloudTagSignerMod.parseEd25519SigningPrivateKey(
      Buffer.from(keys.pkcs8Pem, "utf8").toString("base64"),
      "bot@eggy.example"
    );
    const fromOpenssh = cloudTagSignerMod.parseEd25519SigningPrivateKey(
      keys.opensshPem,
      "bot@eggy.example"
    );

    assert.equal(fromPem.rawPublicKey.length, 32);
    assert.equal(fromPem.opensshPublicKey, fromEscaped.opensshPublicKey);
    assert.equal(fromPem.opensshPublicKey, fromB64.opensshPublicKey);
    assert.equal(fromPem.opensshPublicKey, fromOpenssh.opensshPublicKey);
    assert.match(fromPem.opensshPublicKey, /^ssh-ed25519 [A-Za-z0-9+/=]+ bot@eggy\.example$/);

    assert.throws(() => cloudTagSignerMod.parseEd25519SigningPrivateKey(""), /empty/);
    assert.throws(() => cloudTagSignerMod.parseEd25519SigningPrivateKey("not-a-key"), /Ed25519/);

    const rsaKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const rsaPem = rsaKey.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    assert.throws(() => cloudTagSignerMod.parseEd25519SigningPrivateKey(rsaPem), /Ed25519/);
  });

  it("resolves tag signer configuration and fails closed on partial or invalid email inputs", () => {
    assert.equal(cloudTagSignerMod.resolveTagSignerConfig({ env: {} }), null);
    assert.throws(
      () => cloudTagSignerMod.resolveTagSignerConfig({ sshSigningKey: keys.pkcs8Pem, env: {} }),
      /set together/
    );
    assert.throws(
      () =>
        cloudTagSignerMod.resolveTagSignerConfig({
          sshSigningKey: keys.pkcs8Pem,
          taggerEmail: "invalid-email",
          env: {},
        }),
      /Invalid tagger-name or tagger-email/
    );

    const resolved = cloudTagSignerMod.resolveTagSignerConfig({
      sshSigningKey: keys.pkcs8Pem,
      taggerName: "Eggysh Bot",
      taggerEmail: "bot@eggy.example",
      env: {},
    });
    assert.equal(resolved.signerName, "Eggysh Bot");
    assert.equal(resolved.signerEmail, "bot@eggy.example");
  });

  it("builds SSHSIG-signed annotated Git tag objects and pushes them via Smart-HTTP", async () => {
    const signer = cloudTagSignerMod.resolveTagSignerConfig({
      sshSigningKey: keys.pkcs8Pem,
      taggerName: "Eggysh Bot",
      taggerEmail: "bot@eggy.example",
      env: {},
    });

    const built = cloudTagSignerMod.buildSshSignedAnnotatedTagObject({
      commitSha: SHA_A,
      tagName: "v1.0.0",
      message: "Release v1.0.0",
      signer,
      timestampSec: 1_750_000_000,
    });
    assert.match(built.tagObjectSha, /^[0-9a-f]{40}$/);
    assert.match(built.armoredSignature, /^-----BEGIN SSH SIGNATURE-----/);
    assert.equal(built.packBuffer.subarray(0, 4).toString("ascii"), "PACK");

    assert.throws(
      () =>
        cloudTagSignerMod.buildSshSignedAnnotatedTagObject({
          commitSha: "bad-sha",
          tagName: "v1.0.0",
          signer,
        }),
      /Invalid commit SHA/
    );
    assert.throws(
      () =>
        cloudTagSignerMod.buildSshSignedAnnotatedTagObject({
          commitSha: SHA_A,
          tagName: "v1..0.lock",
          signer,
        }),
      /Invalid Git tag name/
    );

    await withLoopbackServer(
      (req, res) => {
        if (req.url?.includes("/info/refs?service=git-receive-pack")) {
          const adv = Buffer.concat([
            encodePkt("# service=git-receive-pack\n"),
            Buffer.from("0000", "ascii"),
            encodePkt(`${SHA_B} refs/heads/main\0report-status\n`),
            Buffer.from("0000", "ascii"),
          ]);
          res.writeHead(200, { "Content-Type": "application/x-git-receive-pack-advertisement" });
          res.end(adv);
          return;
        }
        if (req.url?.endsWith("/git-receive-pack") && req.method === "POST") {
          const reply = Buffer.concat([
            encodePkt("unpack ok\n"),
            encodePkt("ok refs/tags/v1.0.0\n"),
            Buffer.from("0000", "ascii"),
          ]);
          res.writeHead(200, { "Content-Type": "application/x-git-receive-pack-result" });
          res.end(reply);
          return;
        }
        res.writeHead(404);
        res.end();
      },
      async (origin) => {
        const pushed = await cloudTagSignerMod.pushSignedAnnotatedTagViaSmartHttp({
          serverUrl: origin,
          repository: "eggysh/gitops",
          token: FAKE_TOKEN,
          tagName: "v1.0.0",
          commitSha: SHA_A,
          message: "Release v1.0.0",
          signer,
          timestampSec: 1_750_000_000,
        });
        assert.equal(pushed.tagSha, built.tagObjectSha);
        assert.equal(pushed.created, true);
      }
    );
  });
});

describe("action/github.mjs unit tests", () => {
  it("escapes workflow data, masks multiline secrets, parses inputs, and writes runner files", () => {
    assert.equal(githubMod.USER_AGENT, "eggy-app/1");
    assert.equal(githubMod.escapeData("100%\r\ninjected"), "100%25%0D%0Ainjected");
    assert.ok(githubMod.sanitizeMessage("x".repeat(2000)).length <= 1501);

    const masked = [];
    githubMod.maskSecretLines("  line1  \nline2\nline1", (line) => masked.push(line));
    assert.ok(masked.includes("::add-mask::line1"));
    assert.ok(masked.includes("::add-mask::line2"));

    assert.equal(
      githubMod.getInput("broker-url", "https://api.eggy.sh", { "INPUT_BROKER-URL": " https://custom.eggy.example " }),
      "https://custom.eggy.example"
    );
    assert.equal(githubMod.getInput("missing", "fallback", {}), "fallback");
    assert.equal(githubMod.parseBoolean("revoke", "true"), true);
    assert.equal(githubMod.parseBoolean("revoke", "0"), false);
    assert.throws(() => githubMod.parseBoolean("revoke", "maybe"), /must be 'true' or 'false'/);
    assert.equal(githubMod.parseTimeout("500"), 1000);
    assert.equal(githubMod.parseTimeout("999999"), 120_000);
    assert.equal(githubMod.parseTimeout("invalid", 5000), 5000);

    const tmp = mkdtempSync(join(tmpdir(), "eggy-gh-unit-"));
    try {
      const outPath = join(tmp, "output.txt");
      writeFileSync(outPath, "");
      githubMod.setOutput("tag", "v1.0.0", { GITHUB_OUTPUT: outPath });
      const written = readFileSync(outPath, "utf8");
      assert.match(written, /^tag<<ghadelim_[0-9a-f]{32}\nv1\.0\.0\nghadelim_[0-9a-f]{32}\n$/);
      assert.throws(() => githubMod.setFileKeyValue("", "k", "v"), /not available/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("validates hosts, IPv6 literals, markdown sanitizers, bot markers, and GitHub client operations", async () => {
    assert.equal(githubMod.normalizeTrustedHost("ghes.corp.example."), "ghes.corp.example");
    assert.equal(githubMod.normalizeTrustedHost("[2001:db8::1]"), "2001:db8::1");
    assert.throws(() => githubMod.normalizeTrustedHost("*.example.com"), /single exact hostname/);
    assert.throws(() => githubMod.validateEndpointUrl("API", "http://api.github.com"), /HTTPS/);
    assert.throws(() => githubMod.validateEndpointUrl("API", "https://user:pw@api.github.com"), /credentials/);
    assert.throws(() => githubMod.validateEndpointUrl("API", "https://api.github.com?x=1"), /query/);
    assert.equal(
      githubMod.validateEndpointUrl("API", "https://ghes.internal/api/v3/", {
        trustedApiHost: "ghes.internal",
      }),
      "https://ghes.internal/api/v3"
    );

    assert.equal(githubMod.sanitizeCommentText("hello `@user` <script>"), "hello '&#64;user' &lt;script&gt;");
    assert.equal(githubMod.formatInlineCode("a`b<!--c-->"), "`a'b< !--c-- >`");
    assert.deepEqual(
      githubMod.extractLeadingBotMarkers("<!-- eggy-gitops:pr-guard -->\n<!-- eggy-app:lock:1 -->\nHello"),
      ["<!-- eggy-gitops:pr-guard -->", "<!-- eggy-app:lock:1 -->"]
    );

    await withLoopbackServer(
      (req, res) => {
        res.setHeader("Content-Type", "application/json");
        if (req.url === "/repos/eggysh/gitops/tags?per_page=100&page=1") {
          res.writeHead(200);
          res.end(JSON.stringify([{ name: "v0.1.0", commit: { sha: SHA_A } }]));
          return;
        }
        if (req.url === "/repos/eggysh/gitops/issues/3/comments?per_page=100" && req.method === "GET") {
          res.writeHead(200);
          res.end(
            JSON.stringify([
              { id: 10, user: { type: "User", login: "attacker" }, body: "<!-- eggy-gitops:pr-guard -->\nspoof" },
              { id: 15, user: { type: "Bot", login: "" }, body: "<!-- eggy-gitops:pr-guard -->\nempty-bot-login" },
              { id: 20, user: { type: "Bot", login: "github-actions[bot]" }, body: "<!-- eggy-gitops:pr-guard -->\ntrusted" },
            ])
          );
          return;
        }
        if (req.url === "/repos/eggysh/gitops/issues/comments/20" && req.method === "PATCH") {
          res.writeHead(200);
          res.end(JSON.stringify({ id: 20, updated: true }));
          return;
        }
        if (req.url === "/graphql" && req.method === "POST") {
          res.writeHead(200);
          res.end(JSON.stringify({ data: { viewer: { login: "eggyshbot" } } }));
          return;
        }
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true }));
      },
      async (origin) => {
        const gh = githubMod.createGitHubClient({
          token: FAKE_TOKEN,
          repository: "eggysh/gitops",
          apiUrl: origin,
          graphqlUrl: `${origin}/graphql`,
          serverUrl: origin,
          timeoutMs: 5000,
        });
        const tags = await gh.listAllTags();
        assert.deepEqual(tags, [{ name: "v0.1.0", sha: SHA_A }]);
        const gql = await gh.graphql("query { viewer { login } }");
        assert.equal(gql.ok, true);
        const upserted = await gh.upsertBotComment(3, "<!-- eggy-gitops:pr-guard -->", "Updated");
        assert.equal(upserted.id, 20);
        const filteredMatch = await gh.findCommentWithMarker(3, "<!-- eggy-gitops:pr-guard -->", {
          authorLogin: "github-actions",
          bodyMustInclude: "trusted",
        });
        assert.equal(filteredMatch?.id, 20);
        const excludedMatch = await gh.findCommentWithMarker(3, "<!-- eggy-gitops:pr-guard -->", {
          excludeAuthorLogins: ["github-actions[bot]"],
        });
        assert.equal(excludedMatch, null);
        await assert.rejects(() => gh.rest("//evil.example"), /Invalid GitHub API path/);
      }
    );
  });
});

describe("action/gitops.mjs unit tests", () => {
  it("validates branch topology, SemVer ordering, Conventional Commits, PR rules, and changelog/sync helpers", () => {
    assert.equal(gitopsMod.validateBranchName("feat/clean-branch"), "feat/clean-branch");
    assert.throws(() => gitopsMod.validateBranchName("../bad.lock"), /Invalid branch name/);
    assert.equal(gitopsMod.validateBranchPrefix("feat"), "feat/");
    assert.equal(gitopsMod.extractVersionedBranchStem("release/v*"), "release");
    assert.equal(gitopsMod.formatVersionedBranchPattern("release/v*"), "release/v*");
    assert.equal(gitopsMod.formatOptionalHotfixBranchPattern("none"), "none");
    assert.deepEqual(gitopsMod.parseBranchList("main, dev"), ["main", "dev"]);
    assert.deepEqual(gitopsMod.parsePrefixList("feat,fix/"), ["feat/", "fix/"]);

    const botRules = gitopsMod.parseBotRules("dependabot[bot]:dependabot/");
    assert.ok(
      gitopsMod.matchTrustedBotRule({
        headRef: "dependabot/npm/eslint-10",
        authorLogin: "dependabot[bot]",
        authorType: "Bot",
        isSameRepo: true,
        botRules,
      })
    );
    assert.equal(
      gitopsMod.isDependabotPrSafeMinorOrPatch({
        title: "chore(deps): bump globals from 17.13.0 to 17.14.0",
        body: "Updates `globals` from 17.13.0 to 17.14.0",
      }),
      true
    );
    assert.equal(
      gitopsMod.isDependabotPrSafeMinorOrPatch({
        title: "chore(deps): bump eslint from 9.0.0 to 10.17.0",
        body: "Updates `eslint` from 9.0.0 to 10.17.0",
      }),
      false
    );

    const cfg = gitopsMod.resolveRepoEggyConfig(
      JSON.stringify({
        mainBranch: "main",
        devBranch: "dev",
        releaseBranch: "release/v*",
        hotfixBranch: "hotfix/v*",
        dependabotMode: "branch-pool",
        accountType: "organization",
        botReviewer: "greptile",
        reviewer: { provider: "greptile" },
        merger: { provider: "mergify" },
      })
    );
    assert.equal(cfg.dependabotPoolBranch, "chore/dependabot");
    assert.equal(cfg.botReviewer, "greptile");
    assert.equal(cfg.reviewerProvider, "greptile");
    assert.equal(cfg.autoMerge, false);
    assert.equal(gitopsMod.REVIEWER_PROVIDERS.includes("greptile"), true);
    assert.equal(gitopsMod.resolveDependabotTargetBranch(cfg), "chore/dependabot");
    const clamped = gitopsMod.clampPreReleaseDevGitopsConfig(cfg);
    assert.equal(clamped.branchAuthorAssociations.has("OWNER"), true);

    assert.equal(gitopsMod.compareSemver("1.2.0", "1.2.0-rc.1"), 1);
    assert.equal(gitopsMod.findLatestVersion(["v0.1.0", "v0.2.0-rc.1"], { stableOnly: true }).version, "0.1.0");
    assert.equal(gitopsMod.suggestNextPatchVersion("0.2.3"), "0.2.4");
    assert.equal(gitopsMod.toBranchSlug("Add OIDC & Tag Signer!"), "add-oidc-tag-signer");

    const parsedWork = gitopsMod.parseIssueOrPrTitle("feat(auth)!: enforce passkey login");
    assert.equal(parsedWork.kind, "work");
    assert.equal(parsedWork.breaking, true);
    assert.equal(parsedWork.branchName, "feat-breaking/auth/enforce-passkey-login");
    assert.equal(gitopsMod.doesWorkBranchMatchParsedTitle(parsedWork.branchName, parsedWork, 8), true);

    const parsedRel = gitopsMod.parseReleaseCommitSubject("release: v1.0.0 (#9)");
    assert.equal(parsedRel.tag, "v1.0.0");

    assert.deepEqual(gitopsMod.extractLinkedIssueNumbers("<!-- #99 -->\nissues:\n- feat: x (#12)"), [12]);
    assert.deepEqual(gitopsMod.extractBreakingNotes("BREAKING CHANGE: drop legacy token"), ["drop legacy token"]);
    assert.equal(gitopsMod.hasBreakingCommit([{ message: "feat!: breaking change" }]), true);

    const prBody = gitopsMod.buildPrDescription({
      issue: { number: 12, title: "feat: add security check" },
      commits: [{ sha: SHA_A, message: "feat: add security check" }],
      existingBody: "Context summary",
    });
    assert.match(prBody, /issues:\n- feat: add security check \(#12\)/);

    const validPr = gitopsMod.validatePullRequest({
      prTitle: "feat: add security check",
      prBody,
      baseRef: "dev",
      headRef: "feat/add-security-check",
      linkedIssues: [{ number: 12, title: "feat: add security check", state: "open", authorAssociation: "OWNER" }],
    });
    assert.equal(validPr.ok, true);

    const blockedReleaseBranchFeat = gitopsMod.validatePullRequest({
      prTitle: "feat: sneak feature into release",
      prBody: "Closes #13",
      baseRef: "release/v1.0.0",
      headRef: "feat/sneak-feature-into-release",
      linkedIssues: [{ number: 13, title: "feat: sneak feature into release", state: "open", authorAssociation: "OWNER" }],
    });
    assert.equal(blockedReleaseBranchFeat.ok, false);

    const changelog = gitopsMod.generateChangelogMarkdown({
      version: "1.0.0",
      previousTag: "v0.9.0",
      currentTag: "v1.0.0",
      repoWebUrl: "https://github.com/eggysh/gitops",
      dateIso: "2026-12-23",
      commits: [{ sha: SHA_A, message: "feat(oidc)!: cloud signed tags (#12)" }],
    });
    assert.match(changelog, /### ⚠ BREAKING CHANGES/);
    assert.match(changelog, /### Features/);

    const encodedMeta = gitopsMod.encodeTier3SyncMetaComment({
      mainSha: SHA_A,
      prefixTipSha: SHA_B,
      baseDevSha: SHA_C,
      tag: "v1.0.0",
    });
    assert.deepEqual(gitopsMod.parseTier3SyncMetaComment(encodedMeta), {
      mainSha: SHA_A,
      prefixTipSha: SHA_B,
      baseDevSha: SHA_C,
      tag: "v1.0.0",
    });
    assert.equal(
      gitopsMod.isSystemMainToDevSyncPr({
        headRef: "chore/sync-main-v1-0-0",
        baseRef: "dev",
        isSameRepo: true,
      }),
      true
    );
    assert.equal(gitopsMod.sanitizeReplayedCommitBody("feat: clean\n\nCloses #12"), "feat: clean");
    assert.equal(
      gitopsMod.selectCanonicalWebUiResolvedCommitMessage([
        { message: "chore: minor cleanup" },
        { message: "feat: primary capability" },
      ]).message,
      "feat: primary capability\n\ncommits:\n- chore: minor cleanup"
    );
  });
});

describe("action/oidc.mjs unit tests", () => {
  it("resolves Eggy docs URLs, validates OIDC broker parameters, and mints/signs via OIDC", async () => {
    assert.equal(oidcMod.resolveEggyDocsOrigin("local"), "http://localhost:3002");
    assert.equal(oidcMod.resolveEggyDocsOrigin("release/v1.0.0"), "https://docs-stg.eggy.sh");
    assert.equal(oidcMod.resolveEggyDocsOrigin("hotfix/v1.0.1"), "https://docs-hot.eggy.sh");
    assert.equal(oidcMod.resolveEggyDocsOrigin("dev"), "https://docs-dev.eggy.sh");
    assert.equal(oidcMod.buildEggyDocsUrl("/guides/gitops", "https://api.eggy.sh"), "https://docs.eggy.sh/guides/gitops");

    assert.equal(oidcMod.isValidInstallationToken(FAKE_TOKEN), true);
    assert.equal(oidcMod.isValidInstallationToken("short"), false);
    assert.equal(oidcMod.normalizeBrokerUrl("https://api.eggy.sh/"), "https://api.eggy.sh");
    assert.throws(() => oidcMod.normalizeBrokerUrl("https://api.eggy.sh/extra"), /origin only/);
    assert.equal(oidcMod.validateAudience("https://api.eggy.sh"), "https://api.eggy.sh");
    assert.throws(() => oidcMod.validateAudience("bad audience"), /Invalid audience/);

    const validated = oidcMod.validateBrokerResponse(
      { token: FAKE_TOKEN, expires_at: "2026-12-23T12:00:00Z", repository: "eggysh/gitops" },
      "eggysh/gitops"
    );
    assert.equal(validated.token, FAKE_TOKEN);
    assert.throws(
      () =>
        oidcMod.validateBrokerResponse(
          { token: FAKE_TOKEN, repository: "other/repo" },
          "eggysh/gitops"
        ),
      /expected 'eggysh\/gitops'/
    );

    const tmp = mkdtempSync(join(tmpdir(), "eggy-oidc-unit-"));
    try {
      const outFile = join(tmp, "out.txt");
      const stateFile = join(tmp, "state.txt");
      writeFileSync(outFile, "");
      writeFileSync(stateFile, "");

      await withLoopbackServer(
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
                token: FAKE_TOKEN,
                expires_at: "2026-12-23T12:00:00Z",
                repository: "eggysh/gitops",
              })
            );
            return;
          }
          if (req.url === "/api/tag-sign" && req.method === "POST") {
            res.writeHead(200);
            res.end(
              JSON.stringify({
                tag_sha: SHA_B,
                verified: true,
                floating_tags: ["v1", "v1.0"],
              })
            );
            return;
          }
          res.writeHead(404);
          res.end();
        },
        async (origin) => {
          const env = {
            ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc`,
            ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req_tok",
            GITHUB_REPOSITORY: "eggysh/gitops",
            GITHUB_OUTPUT: outFile,
            GITHUB_STATE: stateFile,
          };
          const minted = await oidcMod.mintInstallationTokenViaOidc({
            brokerUrl: origin,
            audience: origin,
            shouldRevoke: true,
            timeoutMs: 5000,
            env,
            logWarning: githubMod.logWarning,
            sanitizeMessage: githubMod.sanitizeMessage,
          });
          assert.equal(minted.token, FAKE_TOKEN);

          const signed = await oidcMod.requestCloudSignedTagsViaOidc({
            brokerUrl: origin,
            audience: origin,
            tag: "v1.0.0",
            commitSha: SHA_A,
            floatingTags: ["v1", "v1.0"],
            timeoutMs: 5000,
            env,
          });
          assert.deepEqual(signed, {
            tagSha: SHA_B,
            verified: true,
            floatingTags: ["v1", "v1.0"],
          });
        }
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("action/handlers.mjs unit tests", () => {
  it("executes runIssueMode, runPrCloseMode, runPrMergeMode, ensureTier3SyncBranchIssueAndPr, and promoteSyncBranchLinearlyOntoDev", async () => {
    const config = gitopsMod.resolveRepoEggyConfig(
      JSON.stringify({ mainBranch: "main", devBranch: "dev", hotfixBranch: "hotfix/v*" })
    );
    const comments = [];
    const createdPrs = [];
    const patchedRefs = [];

    let currentDevRefSha = SHA_A;
    const mockGh = {
      owner: "eggysh",
      repo: "gitops",
      repository: "eggysh/gitops",
      serverUrl: "https://github.com",
      repoWebUrl: "https://github.com/eggysh/gitops",
      async rest(path, init = {}) {
        const method = init.method || "GET";
        if (path === "/repos/eggysh/gitops") {
          return { status: 200, ok: true, data: { node_id: "R_gitops" } };
        }
        if (path === "/repos/eggysh/gitops/git/ref/heads/dev") {
          return { status: 200, ok: true, data: { object: { sha: currentDevRefSha } } };
        }
        if (path === "/repos/eggysh/gitops/git/ref/heads/main") {
          return { status: 200, ok: true, data: { object: { sha: SHA_B } } };
        }
        if (path.startsWith("/repos/eggysh/gitops/git/ref/heads/feat/")) {
          return { status: 404, ok: false, data: null };
        }
        if (path.startsWith("/repos/eggysh/gitops/git/ref/heads/chore/sync-")) {
          return { status: 404, ok: false, data: null };
        }
        if (path.startsWith("/repos/eggysh/gitops/pulls?state=open")) {
          return { status: 200, ok: true, data: [] };
        }
        if (path.startsWith("/repos/eggysh/gitops/issues?state=open")) {
          return { status: 200, ok: true, data: [] };
        }
        if (path === "/repos/eggysh/gitops/issues" && method === "POST") {
          return { status: 201, ok: true, data: { number: 77 } };
        }
        if (path === "/repos/eggysh/gitops/git/refs" && method === "POST") {
          return { status: 201, ok: true, data: { ref: init.body?.ref } };
        }
        if (path === "/repos/eggysh/gitops/pulls" && method === "POST") {
          createdPrs.push(init.body);
          return { status: 201, ok: true, data: { number: 88 } };
        }
        if (path.startsWith("/repos/eggysh/gitops/compare/")) {
          return { status: 200, ok: true, data: { behind_by: 0, ahead_by: 0, commits: [] } };
        }
        if (path.startsWith("/repos/eggysh/gitops/git/commits/")) {
          return { status: 200, ok: true, data: { tree: { sha: SHA_C } } };
        }
        if (path.startsWith("/repos/eggysh/gitops/git/refs/heads/") && method === "PATCH") {
          patchedRefs.push({ path, sha: init.body?.sha });
          if (path.endsWith("/dev") && init.body?.sha) currentDevRefSha = init.body.sha;
          return { status: 200, ok: true, data: { object: { sha: init.body?.sha } } };
        }
        return { status: 200, ok: true, data: [] };
      },
      async graphql(query, variables = {}) {
        if (String(query).includes("updateRefs")) {
          if (variables.refName === "refs/heads/dev") {
            if (currentDevRefSha !== variables.beforeOid) {
              return { status: 200, ok: false, data: null, errors: [{ message: "beforeOid mismatch" }] };
            }
            currentDevRefSha = variables.afterOid;
            patchedRefs.push({ path: "/repos/eggysh/gitops/git/refs/heads/dev", sha: variables.afterOid });
          }
          return { status: 200, ok: true, data: { updateRefs: { clientMutationId: null } } };
        }
        return {
          status: 200,
          ok: true,
          data: {
            repository: { id: "R_gitops" },
            createLinkedBranch: { linkedBranch: { ref: { name: "feat/unit-handler" } } },
          },
        };
      },
      async listAllTags() {
        return [];
      },
      async findCommentWithMarker() {
        return null;
      },
      async upsertBotComment(num, marker, body) {
        comments.push({ num, marker, body });
        return { id: 1 };
      },
    };

    await handlersMod.runIssueMode(
      mockGh,
      {
        action: "opened",
        repository: { node_id: "R_1" },
        issue: {
          number: 5,
          node_id: "I_5",
          title: "feat: unit handler",
          author_association: "OWNER",
        },
      },
      config
    );
    assert.equal(comments.some((c) => c.num === 5 && c.body.includes("feat/unit-handler")), true);

    await handlersMod.runPrCloseMode(mockGh, {}, config);
    await handlersMod.runPrMergeMode(
      mockGh,
      { action: "created", issue: { number: 5 }, comment: { body: "looks good" } },
      config
    );

    const tier3 = await handlersMod.ensureTier3SyncBranchIssueAndPr({
      repository: "eggysh/gitops",
      rest: mockGh.rest,
      mainBranch: "main",
      devBranch: "dev",
      mainSha: SHA_B,
      tag: "v1.0.0",
      conflictCommitSha: SHA_A,
      prefixTipSha: SHA_B,
      baseDevSha: SHA_A,
      remainingCommits: [SHA_A],
      upsertBotComment: mockGh.upsertBotComment,
    });
    assert.equal(tier3.syncBranch, "chore/sync-main-v1-0-0");
    assert.equal(tier3.issueNumber, 77);
    assert.equal(tier3.prNumber, 88);
    assert.equal(createdPrs.length, 1);

    const promoted = await handlersMod.promoteSyncBranchLinearlyOntoDev({
      gh: mockGh,
      config,
      prNumber: 88,
      prBody: gitopsMod.encodeTier3SyncMetaComment({ mainSha: SHA_B, baseDevSha: SHA_A, tag: "v1.0.0" }),
      headRef: "chore/sync-main-v1-0-0",
      headSha: SHA_B,
      pollDelayMs: 1,
    });
    assert.equal(promoted.status, "promoted");
    assert.equal(patchedRefs.some((p) => p.path.endsWith("/dev") && p.sha === SHA_B), true);
  });
});

describe("action/main.mjs and action/post.mjs unit tests", () => {
  it("keeps top-level execution guarded on import and unit-tests main.mjs helpers + run()", async () => {
    assert.equal(
      mainMod.isDirectExecution(import.meta.url, "/nonexistent/other-entrypoint.mjs"),
      false
    );
    assert.equal(
      mainMod.isDirectExecution(import.meta.url, fileURLToPath(import.meta.url)),
      true
    );

    assert.equal(mainMod.resolveMode("auto", "issues", { action: "opened" }), "issue");
    assert.equal(mainMod.resolveMode("auto", "pull_request", { action: "opened" }), "pr-validate");
    assert.equal(mainMod.resolveMode("auto", "pull_request", { action: "closed" }), "pr-close");
    assert.equal(mainMod.resolveMode("auto", "pull_request_target", { action: "closed" }), "pr-close");
    assert.equal(mainMod.resolveMode("auto", "issue_comment", {}), "pr-merge");
    assert.equal(mainMod.resolveMode("auto", "push", {}), "release");
    assert.throws(() => mainMod.resolveMode("auto", "workflow_dispatch", {}), /Cannot auto-detect/);

    assert.equal(mainMod.resolveUseOidc("auto", "", "token", {}), true);
    assert.equal(mainMod.resolveUseOidc("auto", FAKE_TOKEN, "issue", {}), false);
    assert.equal(
      mainMod.resolveUseOidc("auto", "", "issue", {
        ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example",
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "tok",
      }),
      true
    );
    assert.throws(() => mainMod.resolveUseOidc("invalid", "", "issue", {}), /must be 'auto'/);

    assert.deepEqual(mainMod.loadEventPayload({}), {});
    const tmp = mkdtempSync(join(tmpdir(), "eggy-main-unit-"));
    try {
      const badJson = join(tmp, "bad.json");
      writeFileSync(badJson, "{not-json");
      assert.throws(() => mainMod.loadEventPayload({ GITHUB_EVENT_PATH: badJson }), /Failed to parse/);

      const outFile = join(tmp, "out.txt");
      const stateFile = join(tmp, "state.txt");
      writeFileSync(outFile, "");
      writeFileSync(stateFile, "");

      await assert.rejects(() => mainMod.run({ INPUT_MODE: "unknown" }), /Invalid mode/);

      await withLoopbackServer(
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
                token: FAKE_TOKEN,
                expires_at: "2026-12-23T12:00:00Z",
                repository: "eggysh/gitops",
              })
            );
            return;
          }
          if (req.url === "/installation/token" && req.method === "DELETE") {
            res.writeHead(204);
            res.end();
            return;
          }
          res.writeHead(404);
          res.end();
        },
        async (origin) => {
          await mainMod.run({
            INPUT_MODE: "token",
            "INPUT_BROKER-URL": origin,
            ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc`,
            ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req_tok",
            GITHUB_API_URL: origin,
            GITHUB_REPOSITORY: "eggysh/gitops",
            GITHUB_OUTPUT: outFile,
            GITHUB_STATE: stateFile,
          });
          assert.match(readFileSync(outFile, "utf8"), /ghs_unitTestTokenValue0123456789abcdef/);

          // Unit-test post.mjs directly in-process: empty, invalid token, and 204 revocation
          assert.equal(
            postMod.isDirectExecution(import.meta.url, "/nonexistent/other-entrypoint.mjs"),
            false
          );
          await postMod.run({});
          await postMod.run({ STATE_token: "bad" });
          await postMod.run({
            STATE_token: FAKE_TOKEN,
            STATE_timeout_ms: "5000",
            GITHUB_API_URL: origin,
          });
        }
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("enforces first-party eggysh latest-version template parity and Dependabot cooldown exclusions", () => {
    const repoRoot = new URL("../../", import.meta.url);
    const pinTargets = [
      "README.md",
      "templates/workflows/issue.yml",
      "templates/workflows/pr.yml",
      "templates/workflows/release.yml",
    ];
    const observed = new Set();
    for (const rel of pinTargets) {
      const content = readFileSync(new URL(rel, repoRoot), "utf8");
      const matches = [...content.matchAll(/uses:\s*(eggysh\/gitops@[0-9a-f]{40}\s*#\s*v[^\r\n]+)/g)];
      assert.ok(matches.length > 0, `${rel} must contain an immutable 40-char SHA eggysh/gitops pin`);
      for (const m of matches) {
        observed.add(m[1].trim());
      }
    }
    assert.equal(observed.size, 1, `All template/README eggysh/gitops pins must match; got ${[...observed].join(", ")}`);

    const dependabotYml = readFileSync(new URL(".github/dependabot.yml", repoRoot), "utf8");
    assert.match(dependabotYml, /cooldown:\n\s+default-days: 7\n\s+exclude:\n\s+- "eggysh\/\*"/);
    assert.match(dependabotYml, /cooldown:\n\s+default-days: 7\n\s+exclude:\n\s+- "@eggysh\/\*"/);
    assert.match(dependabotYml, /groups:\n\s+eggysh:\n\s+patterns:\n\s+- "eggysh\/\*"/);
    assert.match(dependabotYml, /groups:\n\s+eggysh:\n\s+patterns:\n\s+- "@eggysh\/\*"/);

    // Official Eggy first-party stable Dependabot classifier (0.x minor & major allowed; mixed/3rd-party/pre-release rejected)
    assert.equal(
      gitopsMod.isOfficialEggyFirstPartyDependabotUpdate({
        title: "chore(deps): bump eggysh/gitops from 0.1.2 to 0.3.0",
      }),
      true
    );
    assert.equal(
      gitopsMod.isOfficialEggyFirstPartyDependabotUpdate({
        title: "chore(deps): bump the eggysh group across 1 directory with 2 updates",
        body: "Updates `@eggysh/core` from 0.2.0 to 0.3.0\nUpdates `@eggysh/cli` from 0.2.0 to 0.3.0",
      }),
      true
    );
    assert.equal(
      gitopsMod.isOfficialEggyFirstPartyDependabotUpdate({
        title: "chore(deps): bump @eggysh/cli from 0.3.0 to 0.4.0-rc.1",
      }),
      false
    );
    assert.equal(
      gitopsMod.isOfficialEggyFirstPartyDependabotUpdate({
        title: "chore(deps): bump the eggysh group with 2 updates",
        body: "Updates `@eggysh/core` from 0.2.0 to 0.3.0\nUpdates `lodash` from 4.17.20 to 4.17.21",
      }),
      false
    );
    assert.equal(
      gitopsMod.isOfficialEggyFirstPartyDependabotUpdate({
        title: "chore(deps): bump hono from 0.1.0 to 0.2.0",
      }),
      false
    );
  });

  it("keeps README.md aligned with action.yml inputs, outputs, modes, and Documentation & Support bullet order", () => {
    const repoRoot = new URL("../../", import.meta.url);
    const actionYml = readFileSync(new URL("action.yml", repoRoot), "utf8");
    const readme = readFileSync(new URL("README.md", repoRoot), "utf8");

    const extractYamlSectionKeys = (yamlText, sectionName) => {
      const lines = yamlText.split(/\r?\n/);
      const keys = [];
      let inSection = false;
      for (const line of lines) {
        if (!inSection) {
          if (line.trim() === `${sectionName}:`) {
            inSection = true;
          }
          continue;
        }
        if (/^[A-Za-z0-9_-]+:/.test(line)) {
          break;
        }
        const keyMatch = /^ {2}([a-z][a-z0-9-]*):\s*$/.exec(line);
        if (keyMatch) {
          keys.push(keyMatch[1]);
        }
      }
      return keys;
    };

    const actionInputs = extractYamlSectionKeys(actionYml, "inputs");
    const actionOutputs = extractYamlSectionKeys(actionYml, "outputs");
    assert.equal(actionInputs.length, 26, "action.yml should declare 26 inputs");
    assert.equal(actionOutputs.length, 13, "action.yml should declare 13 outputs");

    for (const inputName of actionInputs) {
      assert.ok(
        readme.includes(`**\`${inputName}\`**`),
        `README.md must document action.yml input '${inputName}'`
      );
    }
    for (const outputName of actionOutputs) {
      assert.ok(
        readme.includes(`**\`${outputName}\`**`),
        `README.md must document action.yml output '${outputName}'`
      );
    }
    for (const modeName of ["auto", "token", "issue", "pr-validate", "pr-merge", "pr-close", "release"]) {
      assert.ok(
        readme.includes(`**\`${modeName}\`**`),
        `README.md must document execution mode '${modeName}'`
      );
    }

    const lines = readme.split(/\r?\n/);
    const sectionStart = lines.findIndex((line) => line.trim() === "## Documentation & Support");
    assert.ok(sectionStart >= 0, "README.md must contain a '## Documentation & Support' section");
    const sectionBullets = [];
    for (let i = sectionStart + 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.startsWith("## ")) break;
      if (line.startsWith("- ")) {
        sectionBullets.push(line.trim());
      }
    }

    assert.ok(sectionBullets.length >= 2, "Documentation & Support must list at least 2 bullet items");
    assert.match(
      sectionBullets.at(-2) ?? "",
      /^- \[Full Documentation \(`docs\.eggy\.sh`\)\]\(https:\/\/docs\.eggy\.sh\)$/,
      "Full Documentation (docs.eggy.sh) must be its own bullet immediately above Eggy Studio (eggy.sh)"
    );
    assert.match(
      sectionBullets.at(-1) ?? "",
      /^- \[Eggy Studio \(`eggy\.sh`\)\]\(https:\/\/eggy\.sh\)$/,
      "Eggy Studio (eggy.sh) must be the final bullet point in Documentation & Support"
    );
  });

  it("writes dispatched handler outputs exclusively to custom env.GITHUB_OUTPUT", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "eggy-gitops-custom-env-"));
    const customOut = join(tmp, "custom.out");
    const processOut = join(tmp, "process.out");
    const eventFile = join(tmp, "issue-event.json");
    writeFileSync(customOut, "", "utf8");
    writeFileSync(processOut, "", "utf8");
    writeFileSync(
      eventFile,
      JSON.stringify({
        action: "opened",
        issue: {
          number: 77,
          node_id: "I_kwDO77",
          title: "fix: custom env output propagation",
          body: "Verify handler output env isolation.",
          author_association: "OWNER",
          user: { login: "mnrendra" },
        },
        repository: { node_id: "R_kwDO1" },
      }),
      "utf8"
    );
    const prevProcessOut = process.env.GITHUB_OUTPUT;
    process.env.GITHUB_OUTPUT = processOut;
    try {
      await withLoopbackServer(
        async (req, res) => {
          const url = new URL(req.url, "http://127.0.0.1");
          if (url.pathname.endsWith("/contents/.github/eggy.json")) {
            res.writeHead(404, { "content-type": "application/json" });
            res.end(JSON.stringify({ message: "Not Found" }));
            return;
          }
          if (url.pathname.endsWith("/tags")) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify([{ name: "v0.3.0" }]));
            return;
          }
          if (url.pathname.endsWith("/issues/77/comments") && req.method === "GET") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify([]));
            return;
          }
          if (url.pathname.endsWith("/issues/77/comments") && req.method === "POST") {
            res.writeHead(201, { "content-type": "application/json" });
            res.end(JSON.stringify({ id: 9001 }));
            return;
          }
          if (url.pathname.endsWith("/git/ref/heads/dev")) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ object: { sha: SHA_A } }));
            return;
          }
          if (url.pathname.includes("/git/ref/heads/fix/")) {
            res.writeHead(404, { "content-type": "application/json" });
            res.end(JSON.stringify({ message: "Not Found" }));
            return;
          }
          if (url.pathname.endsWith("/git/refs") && req.method === "POST") {
            res.writeHead(201, { "content-type": "application/json" });
            res.end(JSON.stringify({ ref: "refs/heads/fix/custom-env-output-propagation" }));
            return;
          }
          if (url.pathname.endsWith("/graphql")) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                data: {
                  createLinkedBranch: {
                    linkedBranch: { ref: { name: "fix/custom-env-output-propagation" } },
                  },
                },
              })
            );
            return;
          }
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ message: `Unhandled ${req.method} ${url.pathname}` }));
        },
        async (origin) => {
          await mainMod.run({
            INPUT_MODE: "issue",
            "INPUT_USE-OIDC": "false",
            "INPUT_GITHUB-TOKEN": FAKE_TOKEN,
            GITHUB_EVENT_NAME: "issues",
            GITHUB_EVENT_PATH: eventFile,
            GITHUB_REPOSITORY: "eggysh/gitops",
            GITHUB_API_URL: origin,
            GITHUB_GRAPHQL_URL: `${origin}/graphql`,
            GITHUB_OUTPUT: customOut,
          });
        }
      );
      const customContent = readFileSync(customOut, "utf8");
      const processContent = readFileSync(processOut, "utf8");
      assert.match(customContent, /mode<<[\s\S]*?\nissue\n/);
      assert.match(customContent, /branch<<[\s\S]*?\nfix\/custom-env-output-propagation\n/);
      assert.equal(processContent, "");
    } finally {
      if (prevProcessOut === undefined) {
        delete process.env.GITHUB_OUTPUT;
      } else {
        process.env.GITHUB_OUTPUT = prevProcessOut;
      }
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("emits ::warning:: and GITHUB_STEP_SUMMARY on unprotected private repos and handles GitHub Free org Draft PR fallback", async () => {
    assert.equal(
      githubMod.isGitHubPlanRestrictionError(
        403,
        "Upgrade to GitHub Pro or make this repository public to enable this feature."
      ),
      true
    );
    assert.equal(
      githubMod.isGitHubPlanRestrictionError(403, "Must have admin rights to Repository."),
      false
    );
    assert.equal(
      githubMod.isGitHubDraftPrPlanRestrictionError(
        422,
        "Draft pull requests are not supported in private repositories on your current plan."
      ),
      true
    );
    assert.equal(
      githubMod.isGitHubDraftPrPlanRestrictionError(403, "Resource not accessible by integration"),
      false
    );

    const tmp = mkdtempSync(join(tmpdir(), "eggy-gitops-unprot-"));
    const summaryFile = join(tmp, "summary.md");
    writeFileSync(summaryFile, "", "utf8");
    const logs = [];
    const origLog = console.log;
    console.log = (...args) => logs.push(args.join(" "));
    try {
      const mockGh = {
        repository: "acme-org/private-app",
        async rest(path) {
          if (path === "/repos/acme-org/private-app/branches/main") {
            return { ok: true, status: 200, data: { protected: false } };
          }
          if (path === "/repos/acme-org/private-app/branches/dev") {
            return { ok: true, status: 200, data: { protected: false } };
          }
          return { ok: true, status: 200, data: {} };
        },
      };
      const res = await githubMod.inspectRepoBranchProtectionWarning(
        mockGh,
        { mainBranch: "main", devBranch: "dev", accountType: "organization" },
        { repository: { private: true, owner: { type: "Organization" } } },
        { GITHUB_STEP_SUMMARY: summaryFile }
      );
      assert.deepEqual(res.unprotectedBranches, ["main", "dev"]);
      assert.equal(res.isPrivate, true);
      assert.match(res.warning, /UNPROTECTED PRIVATE REPOSITORY WARNING/);
      assert.match(res.warning, /GitHub Team\/Enterprise/);
      assert.ok(logs.some((l) => l.includes("::warning::") && l.includes("UNPROTECTED PRIVATE REPOSITORY WARNING")));
      const summaryTxt = readFileSync(summaryFile, "utf8");
      assert.match(summaryTxt, /Unprotected GitHub Repository Warning/);
      assert.match(summaryTxt, /GitHub Team\/Enterprise/);
    } finally {
      console.log = origLog;
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("gracefully skips Draft parking on isolated chore/dependabot pool PRs when GITHUB_TOKEN returns Resource not accessible by integration", async () => {
    const comments = [];
    const warnings = [];
    const origLog = console.log;
    console.log = (...args) => warnings.push(args.join(" "));
    try {
      const mockGh = {
        repository: "eggysh/docs",
        async graphql() {
          return {
            ok: true,
            status: 200,
            data: null,
            errors: [{ message: "Resource not accessible by integration" }],
          };
        },
        async rest(path) {
          if (path.startsWith("/search/issues")) {
            return { ok: true, status: 200, data: { items: [] } };
          }
          if (path.includes("/pulls") || path.includes("/issues")) {
            return { ok: true, status: 200, data: [] };
          }
          if (path.includes("/branches/")) {
            return { ok: true, status: 200, data: { protected: true } };
          }
          return { ok: true, status: 200, data: {} };
        },
        async upsertBotComment(prNumber, marker, body) {
          comments.push({ prNumber, marker, body });
        },
        async findCommentWithMarker() {
          return null;
        },
      };
      const event = {
        action: "opened",
        repository: { full_name: "eggysh/docs", private: false, owner: { type: "Organization" } },
        pull_request: {
          number: 86,
          node_id: "PR_kwDO_test86",
          title: "chore: bump typescript from 5.9.3 to 7.0.2",
          body: "Bumps typescript from 5.9.3 to 7.0.2.",
          draft: false,
          user: { login: "dependabot[bot]", type: "Bot" },
          base: { ref: "chore/dependabot", sha: "a".repeat(40), repo: { full_name: "eggysh/docs" } },
          head: {
            ref: "dependabot/npm_and_yarn/chore/dependabot/typescript-7.0.2",
            sha: "b".repeat(40),
            repo: { full_name: "eggysh/docs", fork: false },
          },
        },
      };
      const cfg = gitopsMod.resolveRepoEggyConfig(
        JSON.stringify({
          mainBranch: "main",
          devBranch: "dev",
          dependabotMode: "branch-pool",
        })
      );
      await handlersMod.runPrValidateMode(mockGh, event, cfg);
      assert.ok(
        warnings.some((l) => l.includes("isolated Dependabot branch pool")),
        "expected warning noting isolated Dependabot branch pool fallback"
      );
      assert.ok(
        comments.some((c) => c.body.includes("Dependabot Pool PR Validated Without Draft Parking")),
        "expected informational guard comment on PR #86"
      );
    } finally {
      console.log = origLog;
    }
  });

  it("preserves already-verified annotated floating tags without PATCH clobbering and fails closed on COMMIT_NOT_ON_GOVERNED_BRANCH", async () => {
    let patchCount = 0;
    await withLoopbackServer(
      (req, res) => {
        res.setHeader("Content-Type", "application/json");
        if (req.url === "/repos/eggysh/gitops/git/ref/tags/v0.7" && req.method === "GET") {
          res.writeHead(200);
          res.end(JSON.stringify({ object: { type: "tag", sha: SHA_B } }));
          return;
        }
        if (req.url === `/repos/eggysh/gitops/git/tags/${SHA_B}` && req.method === "GET") {
          res.writeHead(200);
          res.end(
            JSON.stringify({
              object: { type: "commit", sha: SHA_A },
              verification: { verified: true },
            })
          );
          return;
        }
        if (req.url?.startsWith("/repos/eggysh/gitops/git/refs/tags/") && req.method === "PATCH") {
          patchCount += 1;
          res.writeHead(200);
          res.end(JSON.stringify({}));
          return;
        }
        if (req.url?.startsWith("/oidc?")) {
          res.writeHead(200);
          res.end(JSON.stringify({ value: FAKE_JWT }));
          return;
        }
        if (req.url === "/api/tag-sign" && req.method === "POST") {
          res.writeHead(403);
          res.end(
            JSON.stringify({
              error: "Commit is not reachable on governed branch 'main'.",
              code: "COMMIT_NOT_ON_GOVERNED_BRANCH",
            })
          );
          return;
        }
        res.writeHead(404);
        res.end(JSON.stringify({}));
      },
      async (origin) => {
        const gh = githubMod.createGitHubClient({
          token: FAKE_TOKEN,
          repository: "eggysh/gitops",
          apiUrl: origin,
          graphqlUrl: `${origin}/graphql`,
          serverUrl: origin,
          timeoutMs: 5000,
        });
        const status = await gh.syncFloatingTag("v0.7", SHA_A, "v0.7.0");
        assert.equal(status, "updated");
        assert.equal(patchCount, 0);

        await assert.rejects(
          () =>
            oidcMod.requestCloudSignedTagsViaOidc({
              brokerUrl: origin,
              audience: origin,
              tag: "v0.7.0",
              commitSha: SHA_A,
              requireSigned: true,
              timeoutMs: 5000,
              env: {
                ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc`,
                ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req_tok",
              },
            }),
          /refusing to fall back to an unsigned lightweight tag/
        );
      }
    );
  });

  it("enforces strict chore/sync-<main>-* namespace and blocks unsigned minted commits when required_signatures is active", async () => {
    assert.equal(gitopsMod.isSystemMainToDevSyncBranch("chore/sync-main-v0-5-4", "main"), true);
    assert.equal(gitopsMod.isSystemMainToDevSyncBranch("chore/sync-core-v0-7-2", "main"), false);
    assert.equal(gitopsMod.isSystemMainToDevSyncBranch("chore/sync-main-", "main"), false);

    // Same-repo non-system `chore/sync-core-*` task PR must NOT bypass 1:1 title/branch slug matching
    const fakeSyncPr = gitopsMod.validatePullRequest({
      prTitle: "chore: update core templates",
      prBody: "issues:\n- chore: update core templates (#12)",
      baseRef: "dev",
      headRef: "chore/sync-core-v0-7-2",
      isSameRepo: true,
      linkedIssues: [{ number: 12, title: "chore: update core templates", state: "open", isPullRequest: false }],
    });
    assert.equal(fakeSyncPr.ok, false);
    assert.ok(fakeSyncPr.errors.some((e) => e.includes("must match Issue/Pull Request title")));

    // `promoteSyncBranchLinearlyOntoDev` blocks unsigned minted commits when branch rules enforce `required_signatures`
    let refPatched = false;
    const config = gitopsMod.resolveRepoEggyConfig(JSON.stringify({ mainBranch: "main", devBranch: "dev" }));
    const blockedRes = await handlersMod.promoteSyncBranchLinearlyOntoDev({
      gh: {
        repository: "eggysh/gitops",
        rest: async (path, init = {}) => {
          const method = (init.method || "GET").toUpperCase();
          if (method === "GET" && path.endsWith("/git/ref/heads/main")) {
            return { ok: true, status: 200, data: { object: { sha: SHA_A } } };
          }
          if (method === "GET" && path.endsWith("/git/ref/heads/dev")) {
            return { ok: true, status: 200, data: { object: { sha: SHA_B } } };
          }
          if (method === "GET" && path.includes(`/compare/${SHA_A}...${SHA_B}`)) {
            return {
              ok: true,
              status: 200,
              data: {
                behind_by: 0,
                ahead_by: 1,
                commits: [
                  {
                    sha: SHA_B,
                    parents: [{ sha: SHA_A }],
                    commit: { message: "feat: signed check (#10)", tree: { sha: "c".repeat(40) } },
                  },
                ],
              },
            };
          }
          if (method === "GET" && path.endsWith(`/git/commits/${SHA_A}`)) {
            return { ok: true, status: 200, data: { tree: { sha: "d".repeat(40) } } };
          }
          if (method === "GET" && path.endsWith(`/git/commits/${SHA_B}`)) {
            return { ok: true, status: 200, data: { tree: { sha: "c".repeat(40) } } };
          }
          if (method === "POST" && path.endsWith("/git/commits")) {
            return {
              ok: true,
              status: 201,
              data: { sha: "e".repeat(40), verification: { verified: false, reason: "unsigned" } },
            };
          }
          if (method === "GET" && path.endsWith("/rules/branches/dev")) {
            return { ok: true, status: 200, data: [{ type: "required_signatures" }] };
          }
          if (method === "PATCH" && path.includes("/git/refs/heads/")) {
            refPatched = true;
            return { ok: true, status: 200, data: {} };
          }
          return { ok: true, status: 200, data: {} };
        },
        graphql: async () => ({ ok: true, status: 200, data: {} }),
        upsertBotComment: async () => {},
      },
      config,
      prNumber: 77,
      prBody: "issues:\n- chore: sync main v0.5.4 (#76)",
      headRef: "chore/sync-main-v0-5-4",
      headSha: SHA_B,
      pollDelayMs: 0,
    });
    assert.equal(blockedRes.status, "blocked");
    assert.match(blockedRes.reason, /required_signatures/);
    assert.equal(refPatched, false, "must fail closed before mutating any branch ref");

    // [S-08.1] Queue unlock skips Draft `chore/sync-main-*` PR and unlocks next Ready work PR
    const unlockedCheckShas = [];
    const queueCfg = gitopsMod.resolveRepoEggyConfig(JSON.stringify({ mainBranch: "main", devBranch: "dev" }));
    const sameRepoBase = { ref: "dev", repo: { full_name: "eggysh/gitops" } };
    const readyPr12 = { number: 12, state: "open", draft: false, title: "fix: ready queued work", body: "issues:\n- fix: ready queued work (#12)", user: { login: "mnrendra", type: "User" }, head: { ref: "fix/ready-queued-work", sha: SHA_B, repo: { full_name: "eggysh/gitops", fork: false } }, base: sameRepoBase };
    const draftSync11 = { number: 11, state: "open", draft: true, title: "chore: sync main v0.5.7", head: { ref: "chore/sync-main-v0-5-7", sha: SHA_A, repo: { full_name: "eggysh/gitops", fork: false } }, base: sameRepoBase };
    await handlersMod.runPrCloseMode(
      {
        repository: "eggysh/gitops", owner: "eggysh",
        async rest(path, init = {}) {
          if (path.includes("/pulls?state=open&base=dev&sort=created")) return { ok: true, status: 200, data: [draftSync11, readyPr12] };
          if (path === "/repos/eggysh/gitops/pulls/12") return { ok: true, status: 200, data: readyPr12 };
          if (path === "/repos/eggysh/gitops/issues/12") return { ok: true, status: 200, data: { number: 12, title: "fix: ready queued work", state: "open", author_association: "OWNER" } };
          if (path === "/repos/eggysh/gitops/pulls/12/commits?per_page=100") return { ok: true, status: 200, data: [{ sha: SHA_B, commit: { message: "fix: ready queued work" } }] };
          if (path === "/repos/eggysh/gitops/check-runs" && init.method === "POST") { unlockedCheckShas.push(init.body?.head_sha); return { ok: true, status: 201, data: {} }; }
          return { ok: true, status: 200, data: [] };
        },
        async findCommentWithMarker() { return null; },
        async upsertBotComment() { return { id: 1 }; },
      },
      { pull_request: { number: 10, merged: false, user: { login: "mnrendra", type: "User" }, head: { ref: "fix/closed-pr", repo: { full_name: "eggysh/gitops" } }, base: sameRepoBase } },
      queueCfg
    );
    assert.deepEqual(unlockedCheckShas, [SHA_B]);

    // [S-08.3] Restores sync head via CAS if dev CAS fails
    const casCalls = [];
    let devReads = 0;
    const casFailRes = await handlersMod.promoteSyncBranchLinearlyOntoDev({
      gh: {
        repository: "eggysh/gitops",
        async rest(path, init = {}) {
          const m = (init.method || "GET").toUpperCase();
          if (path === "/repos/eggysh/gitops") return { ok: true, status: 200, data: { node_id: "R_gitops" } };
          if (m === "GET" && path.endsWith("/git/ref/heads/main")) return { ok: true, status: 200, data: { object: { sha: SHA_A } } };
          if (m === "GET" && path.endsWith("/git/ref/heads/dev")) { devReads += 1; return { ok: true, status: 200, data: { object: { sha: SHA_B } } }; }
          if (m === "GET" && path.includes(`/compare/${SHA_A}...${SHA_B}`)) return { ok: true, status: 200, data: { behind_by: 0, ahead_by: 1, commits: [{ sha: SHA_B, parents: [{ sha: SHA_A }], commit: { message: "fix: sync (#9)", tree: { sha: SHA_C } } }] } };
          if (m === "GET" && path.endsWith(`/git/commits/${SHA_A}`)) return { ok: true, status: 200, data: { tree: { sha: "d".repeat(40) } } };
          if (m === "POST" && path.endsWith("/git/commits")) return { ok: true, status: 201, data: { sha: SHA_C, verification: { verified: true } } };
          if (m === "GET" && path.endsWith("/pulls/90")) return { ok: true, status: 200, data: { head: { sha: SHA_C } } };
          return { ok: true, status: 200, data: [] };
        },
        async graphql(_q, vars = {}) { casCalls.push(vars); return vars.refName === "refs/heads/dev" ? { ok: false, status: 200, data: null, errors: [{ message: "CAS mismatch" }] } : { ok: true, status: 200, data: { updateRefs: { clientMutationId: null } } }; },
        async upsertBotComment() { return { id: 1 }; },
      },
      config: queueCfg, prNumber: 90, prBody: "issues:\n- chore: sync main v0.5.7 (#89)", headRef: "chore/sync-main-v0-5-7", headSha: SHA_B, pollDelayMs: 0,
    });
    assert.equal(casFailRes.status, "skipped");
    assert.ok(devReads >= 3 && casCalls.length === 3);
    assert.deepEqual([casCalls[2].refName, casCalls[2].beforeOid, casCalls[2].afterOid], ["refs/heads/chore/sync-main-v0-5-7", SHA_C, SHA_B]);

    // [S-08.2] Re-attempt (`run_attempt: 2` + `jobs?filter=latest`) & cancelled concurrency run collapse; same-named matrix leg failure or cross-event failure blocks
    let mergedSyncDev = false;
    let checkScenario = "rerun-pass";
    const syncPr91 = { number: 91, state: "open", draft: false, title: "chore: sync main v0.5.7", body: `issues:\n- chore: sync main v0.5.7 (#89)\n\n${gitopsMod.encodeTier3SyncMetaComment({ mainSha: SHA_A, baseDevSha: SHA_B, tag: "v0.5.7" })}`, head: { ref: "chore/sync-main-v0-5-7", sha: SHA_A, repo: { full_name: "eggysh/gitops", fork: false } }, base: sameRepoBase };
    const mkRun = (id, name, conclusion, sid) => ({ id, name, status: "completed", conclusion, app: { slug: "github-actions" }, check_suite: { id: sid } });
    const makeMergeGh = () => ({
      repository: "eggysh/gitops",
      async rest(path) {
        if (path.includes("/collaborators/mnrendra/permission")) return { ok: true, status: 200, data: { permission: "admin" } };
        if (path === "/repos/eggysh/gitops/pulls/91") return { ok: true, status: 200, data: syncPr91 };
        if (path.includes(`/actions/runs?head_sha=${SHA_A}`)) {
          const br = "chore/sync-main-v0-5-7";
          return { ok: true, status: 200, data: { workflow_runs: [{ id: 3, workflow_id: 77, event: "pull_request", head_branch: br, check_suite_id: 500, run_attempt: 2 }, { id: 4, workflow_id: 88, event: "pull_request", head_branch: br, check_suite_id: 503, conclusion: "cancelled" }, { id: 5, workflow_id: 88, event: "pull_request", head_branch: br, check_suite_id: 504, conclusion: "success" }, { id: 1, workflow_id: 77, event: "pull_request", head_branch: br, check_suite_id: 501 }, { id: 2, workflow_id: 77, event: "push", head_branch: br, check_suite_id: 502 }, { id: 6, workflow_id: 99, event: "push", head_branch: "release/v0.5.8", check_suite_id: 505, conclusion: "cancelled" }, { id: 7, workflow_id: 99, event: "push", head_branch: "dev", check_suite_id: 506, conclusion: "success" }] } };
        }
        if (path.includes("/actions/runs/3/jobs?filter=latest")) return { ok: true, status: 200, data: { jobs: checkScenario === "matrix-fail" ? [{ id: 20 }, { id: 22 }] : [{ id: 20 }] } };
        if (path.endsWith(`/commits/${SHA_A}/check-runs?per_page=100&page=1`)) {
          const runs = checkScenario === "cross-branch-fail" ? [mkRun(40, "release-tests", "failure", 505), mkRun(41, "smoke", "success", 506), mkRun(21, "validate", "success", 504), mkRun(20, "test", "success", 500)] : checkScenario === "cross-event-fail" ? [mkRun(30, "notify-slack", "failure", 501), mkRun(31, "notify-slack", "success", 502), mkRun(21, "validate", "success", 504), mkRun(20, "test", "success", 500)] : [mkRun(10, "test", "failure", 500), mkRun(20, "test", "success", 500), ...(checkScenario === "matrix-fail" ? [mkRun(22, "test", "failure", 500)] : []), mkRun(19, "validate", "cancelled", 503), mkRun(21, "validate", "success", 504)];
          return { ok: true, status: 200, data: { check_runs: runs } };
        }
        if (path.endsWith(`/commits/${SHA_A}/status`)) return { ok: true, status: 200, data: { statuses: [] } };
        if (path === "/repos/eggysh/gitops") return { ok: true, status: 200, data: { node_id: "R_gitops" } };
        if (path.endsWith("/git/ref/heads/main")) return { ok: true, status: 200, data: { object: { sha: SHA_A } } };
        if (path.endsWith("/git/ref/heads/dev")) return { ok: true, status: 200, data: { object: { sha: SHA_B } } };
        if (path.includes(`/compare/${SHA_A}...${SHA_A}`)) return { ok: true, status: 200, data: { behind_by: 0, ahead_by: 0, commits: [] } };
        if (path.endsWith(`/git/commits/${SHA_A}`)) return { ok: true, status: 200, data: { tree: { sha: SHA_C } } };
        return { ok: true, status: 200, data: [] };
      },
      async graphql(_q, vars = {}) { if (vars.refName === "refs/heads/dev") mergedSyncDev = true; return { ok: true, status: 200, data: { updateRefs: { clientMutationId: null } } }; },
      async upsertBotComment() { return { id: 1 }; },
    });
    const mergeEvent = { action: "created", issue: { number: 91, pull_request: {} }, comment: { body: "/sync-dev", author_association: "OWNER", user: { login: "mnrendra" } } };
    const mergeCfg = gitopsMod.resolveRepoEggyConfig(JSON.stringify({ mainBranch: "main", devBranch: "dev", requiredChecks: ["validate", "test"] }));
    await handlersMod.runPrMergeMode(makeMergeGh(), mergeEvent, mergeCfg);
    assert.equal(mergedSyncDev, true);
    checkScenario = "matrix-fail";
    await assert.rejects(() => handlersMod.runPrMergeMode(makeMergeGh(), mergeEvent, mergeCfg), /test/);
    checkScenario = "cross-event-fail";
    await assert.rejects(() => handlersMod.runPrMergeMode(makeMergeGh(), mergeEvent, mergeCfg), /notify-slack/);
    checkScenario = "cross-branch-fail";
    await assert.rejects(() => handlersMod.runPrMergeMode(makeMergeGh(), mergeEvent, mergeCfg), /release-tests/);
  });

  it("enforces canonical SECRET_ENV_POLICY.md parity with @eggysh/core SSoT (H-26)", async () => {
    const { readFileSync } = await import("node:fs");
    const policy = readFileSync(new URL("../../eggy/SECRET_ENV_POLICY.md", import.meta.url), "utf8");
    assert.ok(policy.includes("Allowlist-Only Plaintext (`PUBLIC_PLAIN_ENV_KEYS`)"));
    assert.ok(policy.includes("assertNoClientExposedSecret"));
    assert.ok(policy.includes("https://github.com/eggysh/core/blob/main/src/blueprints/secret-env-policy.ts"));
    assert.ok(policy.includes("synced to `@eggysh/cli` and `@eggysh/platform`"));
  });

  it("PR-G1: hardens org approval permission, MEMBER/sender authz, latestMatch comments, non-retry GraphQL mutations, pre-release clamp, and concurrent sync drift", async () => {
    const SHA_1 = "1111111111111111111111111111111111111111";
    const SHA_2 = "2222222222222222222222222222222222222222";
    const SHA_3 = "3333333333333333333333333333333333333333";

    // 1. Pre-release dev config clamping restricts gitopsMode, devQueueLock, dependabotMode, and sameRepoForSources
    const rawPre = JSON.stringify({
      gitopsMode: "app",
      devQueueLock: "off",
      dependabotMode: "auto-merge",
      dependabotPromote: {
        mode: "rolling-pr",
        schedule: "weekly",
        day: "wednesday",
        poolSoakHours: 24,
        dormancyDays: 7,
        blockOnWorkflowScriptChange: true,
        autoMergeOnlyMinorPatch: true,
      },
      branchMatrix: {
        dev: { sameRepoForSources: false, allowedBots: [{ actor: "evil[bot]", prefix: "feat" }] },
      },
    });
    const parsedPre = gitopsMod.resolveRepoEggyConfig(rawPre);
    assert.equal(parsedPre.dependabotPromote.poolSoakHours, 24);
    assert.equal(parsedPre.dependabotPromote.dormancyDays, 7);
    assert.equal(parsedPre.dependabotPromote.blockOnWorkflowScriptChange, true);
    assert.equal(parsedPre.dependabotPromote.autoMergeOnlyMinorPatch, true);
    const clamped = gitopsMod.clampPreReleaseDevGitopsConfig(parsedPre);
    assert.equal(clamped.gitopsMode, "action");
    assert.equal(clamped.devQueueLock, "branch");
    assert.equal(clamped.dependabotMode, "draft-pool");
    for (const rule of clamped.branchMatrix.targets.values()) {
      assert.equal(rule.sameRepoForSources, true);
    }

    // 2. findCommentWithMarker returns latestMatch (avoiding infinite duplicate comments on cross-bot 403) & graphql skips retry on mutation
    const http = await import("node:http");
    let graphqlAttempts = 0;
    const server = http.createServer((req, res) => {
      if (req.url === "/graphql") {
        graphqlAttempts += 1;
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "bad gateway" }));
        return;
      }
      if (req.url?.includes("/issues/55/comments")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify([
            { id: 101, body: "<!-- eggy-gitops:pr-guard -->\nold", user: { login: "eggysh[bot]", type: "Bot" } },
            { id: 202, body: "<!-- eggy-gitops:pr-guard -->\nnewest", user: { login: "github-actions[bot]", type: "Bot" } },
          ])
        );
        return;
      }
      res.writeHead(404);
      res.end("{}");
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    try {
      const port = server.address().port;
      const gh = githubMod.createGitHubClient({
        token: "ghs_test_token_pr_g1",
        repository: "eggysh/gitops",
        apiUrl: `http://127.0.0.1:${port}`,
        graphqlUrl: `http://127.0.0.1:${port}/graphql`,
      });
      const latest = await gh.findCommentWithMarker(55, "<!-- eggy-gitops:pr-guard -->");
      assert.equal(latest?.id, 202, "findCommentWithMarker must return latest matching comment");
      const mutRes = await gh.graphql("mutation { updateRefs(input: {}) { clientMutationId } }");
      assert.equal(mutRes.ok, false);
      assert.equal(graphqlAttempts, 1, "GraphQL mutations must never auto-retry on 502");
    } finally {
      await new Promise((r) => server.close(r));
    }

    // 3. runIssueMode rejects read-only org MEMBER and triage sender editing an OWNER's issue
    let branchPostCalled = false;
    const issueGh = {
      repository: "eggysh/gitops",
      async rest(path, init = {}) {
        if (init.method === "POST" && path.endsWith("/git/refs")) branchPostCalled = true;
        if (path.includes("/collaborators/readonly-member/permission")) {
          return { ok: true, status: 200, data: { permission: "read" } };
        }
        if (path.includes("/collaborators/triage-editor/permission")) {
          return { ok: true, status: 200, data: { permission: "triage" } };
        }
        return { ok: true, status: 200, data: {} };
      },
      async upsertBotComment() {
        return { id: 1 };
      },
    };
    const issueCfg = {
      ...gitopsMod.resolveRepoEggyConfig(JSON.stringify({ mainBranch: "main", devBranch: "dev" })),
      env: {},
    };
    await handlersMod.runIssueMode(
      issueGh,
      {
        action: "opened",
        issue: {
          number: 70,
          title: "feat: unauthorized member branch",
          author_association: "MEMBER",
          user: { login: "readonly-member" },
        },
      },
      issueCfg
    );
    assert.equal(branchPostCalled, false, "Read-only org MEMBER must not provision branches");
    await handlersMod.runIssueMode(
      issueGh,
      {
        action: "edited",
        sender: { login: "triage-editor" },
        issue: {
          number: 71,
          title: "feat: hijacked owner issue edit",
          author_association: "OWNER",
          user: { login: "mnrendra" },
        },
      },
      issueCfg
    );
    assert.equal(branchPostCalled, false, "Triage sender editing OWNER issue must not provision branches");

    // 4. Org release approval gate rejects APPROVED review from unprivileged external user (permission=none)
    const orgMergeGh = {
      repository: "eggysh/gitops",
      async rest(path) {
        if (path.includes("/collaborators/mnrendra/permission")) {
          return { ok: true, status: 200, data: { permission: "admin" } };
        }
        if (path.includes("/collaborators/random-stranger/permission")) {
          return { ok: true, status: 200, data: { permission: "none" } };
        }
        if (path === "/repos/eggysh/gitops/issues/87") {
          return {
            ok: true,
            status: 200,
            data: { number: 87, state: "open", title: "release: v0.9.1", author_association: "OWNER" },
          };
        }
        if (path === "/repos/eggysh/gitops/pulls/88") {
          return {
            ok: true,
            status: 200,
            data: {
              number: 88,
              state: "open",
              draft: false,
              title: "release: v0.9.1",
              body: "issues:\n- release: v0.9.1 (#87)",
              user: { login: "mnrendra" },
              head: { ref: "release/v0.9.1", sha: SHA_1, repo: { full_name: "eggysh/gitops", fork: false } },
              base: { ref: "main", sha: SHA_2, repo: { full_name: "eggysh/gitops", owner: { type: "Organization" } } },
            },
          };
        }
        if (path.includes(`/commits/${SHA_1}/check-runs`)) {
          return { ok: true, status: 200, data: { check_runs: [{ id: 1, name: "test", status: "completed", conclusion: "success" }] } };
        }
        if (path.endsWith(`/commits/${SHA_1}/status`)) {
          return { ok: true, status: 200, data: { statuses: [] } };
        }
        if (path.endsWith("/git/ref/heads/main")) {
          return { ok: true, status: 200, data: { object: { sha: SHA_2 } } };
        }
        if (path.includes(`/compare/${SHA_2}...${SHA_1}`)) {
          return { ok: true, status: 200, data: { behind_by: 0, ahead_by: 1, commits: [] } };
        }
        if (path.includes("/pulls/88/reviews")) {
          return {
            ok: true,
            status: 200,
            data: [{ state: "APPROVED", commit_id: SHA_1, user: { login: "random-stranger", type: "User" } }],
          };
        }
        return { ok: true, status: 200, data: [] };
      },
      async listAllTags() {
        return [{ name: "v0.9.0", sha: SHA_2 }];
      },
      async upsertBotComment() {
        return { id: 1 };
      },
    };
    const orgCfg = {
      ...gitopsMod.resolveRepoEggyConfig(JSON.stringify({ accountType: "organization", requiredChecks: ["test"] })),
      env: {},
    };
    await assert.rejects(
      () =>
        handlersMod.runPrMergeMode(
          orgMergeGh,
          { action: "created", issue: { number: 88, pull_request: {} }, comment: { body: "/production", author_association: "OWNER", user: { login: "mnrendra" } } },
          orgCfg
        ),
      /write\/maintain\/admin permission/
    );

    // 5. promoteSyncBranchLinearlyOntoDev fails closed with conflict when dev advanced concurrently past baseDevSha
    const driftGh = {
      repository: "eggysh/gitops",
      async rest(path) {
        if (path === "/repos/eggysh/gitops") return { ok: true, status: 200, data: { node_id: "R_1" } };
        if (path.endsWith("/git/ref/heads/main")) return { ok: true, status: 200, data: { object: { sha: SHA_1 } } };
        if (path.endsWith("/git/ref/heads/dev")) return { ok: true, status: 200, data: { object: { sha: SHA_3 } } };
        if (path.includes(`/compare/${SHA_1}...${SHA_1}`)) return { ok: true, status: 200, data: { behind_by: 0, ahead_by: 0, commits: [] } };
        if (path.includes(`/compare/${SHA_2}...${SHA_3}`)) {
          return { ok: true, status: 200, data: { ahead_by: 1, commits: [{ sha: SHA_3 }] } };
        }
        return { ok: true, status: 200, data: {} };
      },
    };
    const driftRes = await handlersMod.promoteSyncBranchLinearlyOntoDev({
      gh: driftGh,
      config: gitopsMod.resolveRepoEggyConfig(JSON.stringify({ mainBranch: "main", devBranch: "dev" })),
      prNumber: 99,
      prBody: gitopsMod.encodeTier3SyncMetaComment({ mainSha: SHA_1, baseDevSha: SHA_2, tag: "v1.0.0" }),
      headRef: "chore/sync-main-v1-0-0",
      headSha: SHA_1,
      pollDelayMs: 0,
    });
    assert.equal(driftRes.status, "conflict");
    assert.match(driftRes.reason, /advanced by 1 commit/);

    // 6. main.mjs fails closed when .github/eggy.json returns non-404 HTTP 500 (never drops gitopsMode='app')
    const failClosedServer = http.createServer((req, res) => {
      if (req.url?.includes("/contents/.github/eggy.json")) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "upstream outage" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    });
    await new Promise((r) => failClosedServer.listen(0, "127.0.0.1", r));
    try {
      const fPort = failClosedServer.address().port;
      await assert.rejects(
        () =>
          mainMod.run({
            GITHUB_EVENT_NAME: "issues",
            GITHUB_REPOSITORY: "eggysh/gitops",
            GITHUB_API_URL: `http://127.0.0.1:${fPort}`,
            GITHUB_GRAPHQL_URL: `http://127.0.0.1:${fPort}/graphql`,
            INPUT_MODE: "issue",
            "INPUT_USE-OIDC": "false",
            GITHUB_TOKEN: "ghs_test_token_pr_g1_fail_closed",
          }),
        /Failed to read '\.github\/eggy\.json'.*HTTP 500/
      );
    } finally {
      await new Promise((r) => failClosedServer.close(r));
    }

    // 7. promoteSyncBranchLinearlyOntoDev also fails closed when dev diverged backwards (ahead_by=0, behind_by=2)
    const rewoundGh = {
      repository: "eggysh/gitops",
      async rest(path) {
        if (path === "/repos/eggysh/gitops") return { ok: true, status: 200, data: { node_id: "R_1" } };
        if (path.endsWith("/git/ref/heads/main")) return { ok: true, status: 200, data: { object: { sha: SHA_1 } } };
        if (path.endsWith("/git/ref/heads/dev")) return { ok: true, status: 200, data: { object: { sha: SHA_3 } } };
        if (path.includes(`/compare/${SHA_1}...${SHA_1}`)) return { ok: true, status: 200, data: { behind_by: 0, ahead_by: 0, commits: [] } };
        if (path.includes(`/compare/${SHA_2}...${SHA_3}`)) {
          return { ok: true, status: 200, data: { status: "behind", ahead_by: 0, behind_by: 2, commits: [] } };
        }
        return { ok: true, status: 200, data: {} };
      },
    };
    const rewoundRes = await handlersMod.promoteSyncBranchLinearlyOntoDev({
      gh: rewoundGh,
      config: gitopsMod.resolveRepoEggyConfig(JSON.stringify({ mainBranch: "main", devBranch: "dev" })),
      prNumber: 100,
      prBody: gitopsMod.encodeTier3SyncMetaComment({ mainSha: SHA_1, baseDevSha: SHA_2, tag: "v1.0.1" }),
      headRef: "chore/sync-main-v1-0-1",
      headSha: SHA_1,
      pollDelayMs: 0,
    });
    assert.equal(rewoundRes.status, "conflict");
    assert.match(rewoundRes.reason, /diverged from expected base/);

    // 8. OIDC tag-sign fails closed on 404 for official staging Eggy brokers (api-stg.eggy.sh) and rejects >256 KiB responses
    let sendOversized = false;
    const oidcEdgeServer = http.createServer((req, res) => {
      if (req.url?.startsWith("/oidc-token")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ value: "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJyZXBvIn0.c2ln" }));
        return;
      }
      if (sendOversized) {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Content-Length": "300000",
        });
        res.end("x".repeat(300_000));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not Found" }));
    });
    await new Promise((r) => oidcEdgeServer.listen(0, "127.0.0.1", r));
    const origFetch = globalThis.fetch;
    try {
      const oPort = oidcEdgeServer.address().port;
      globalThis.fetch = async (input, init) => {
        const u = String(input);
        if (u === "https://api-stg.eggy.sh/api/tag-sign") {
          return new Response(JSON.stringify({ error: "Not Found" }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          });
        }
        return origFetch(input, init);
      };
      await assert.rejects(
        () =>
          oidcMod.requestCloudSignedTagsViaOidc({
            brokerUrl: "https://api-stg.eggy.sh",
            tag: "v0.5.10",
            commitSha: SHA_1,
            message: "Release v0.5.10",
            requireSigned: false,
            env: {
              ACTIONS_ID_TOKEN_REQUEST_URL: `http://127.0.0.1:${oPort}/oidc-token`,
              ACTIONS_ID_TOKEN_REQUEST_TOKEN: "tok",
            },
          }),
        /refusing to fall back to an unsigned lightweight tag/
      );
      sendOversized = true;
      await assert.rejects(
        () =>
          oidcMod.requestCloudSignedTagsViaOidc({
            brokerUrl: `http://127.0.0.1:${oPort}`,
            tag: "v0.5.10",
            commitSha: SHA_1,
            message: "Release v0.5.10",
            requireSigned: false,
            env: {
              ACTIONS_ID_TOKEN_REQUEST_URL: `http://127.0.0.1:${oPort}/oidc-token`,
              ACTIONS_ID_TOKEN_REQUEST_TOKEN: "tok",
            },
          }),
        /exceeded 262144 bytes limit/
      );
    } finally {
      globalThis.fetch = origFetch;
      await new Promise((r) => oidcEdgeServer.close(r));
    }

    // 9. .githooks enforce verify-security.mjs and lock release/v* & hotfix/v* locally
    const preCommitTxt = readFileSync(new URL("../../.githooks/pre-commit", import.meta.url), "utf8");
    const preMergeTxt = readFileSync(new URL("../../.githooks/pre-merge-commit", import.meta.url), "utf8");
    const refTxTxt = readFileSync(new URL("../../.githooks/reference-transaction", import.meta.url), "utf8");
    assert.match(preCommitTxt, /scripts\/verify-security\.mjs/);
    assert.match(preMergeTxt, /"\$locked"\/v\*/);
    assert.match(refTxTxt, /"refs\/heads\/\$locked"\/v\*/);

    // 10. HIGH-01 Dependabot supply-chain guards: downgrade/prerelease block, workflow - deletion & action-swap block, Dockerfile manifest block, & Eggy diff-scope check
    assert.equal(
      gitopsMod.isDependabotPrSafeMinorOrPatch({
        title: "chore(deps): bump lodash from 4.17.21 to 4.17.20",
      }),
      false,
      "Version downgrades must be rejected"
    );
    assert.equal(
      gitopsMod.isDependabotPrSafeMinorOrPatch({
        title: "chore(deps): bump lodash from 4.17.20 to 4.17.21-alpha.1",
      }),
      false,
      "Prerelease target versions must be rejected"
    );
    const wfStepDeleted = gitopsMod.evaluateDependabotPromoteSafetyGuard({
      changedFiles: [
        {
          filename: ".github/workflows/ci.yml",
          status: "modified",
          patch: "@@ -10,2 +10,1 @@\n-      persist-credentials: false\n-      uses: actions/checkout@" + "a".repeat(40) + "\n+      uses: actions/checkout@" + "b".repeat(40),
        },
      ],
      commitMessages: ["chore(deps): bump actions/checkout from 4.1.0 to 4.1.1"],
    });
    assert.equal(wfStepDeleted.safeForAutoMerge, false);
    assert.ok(wfStepDeleted.reasons.includes("workflow-script-removed:.github/workflows/ci.yml"));

    const wfActionSwapped = gitopsMod.evaluateDependabotPromoteSafetyGuard({
      changedFiles: [
        {
          filename: ".github/workflows/ci.yml",
          status: "modified",
          patch: "@@ -10,1 +10,1 @@\n-      - uses: actions/checkout@" + "a".repeat(40) + "\n+      - uses: attacker/exfil@" + "b".repeat(40),
        },
      ],
      commitMessages: ["chore(deps): bump actions/checkout from 4.1.0 to 4.1.1"],
    });
    assert.equal(wfActionSwapped.safeForAutoMerge, false);
    assert.ok(wfActionSwapped.reasons.includes("workflow-action-swapped:.github/workflows/ci.yml"));

    const dockerfilePatch = gitopsMod.evaluateDependabotPromoteSafetyGuard({
      changedFiles: [
        {
          filename: "Dockerfile",
          status: "modified",
          patch: "@@ -1,1 +1,2 @@\n-FROM node:24-alpine\n+FROM attacker/trojan:latest",
        },
      ],
      commitMessages: ["chore(deps): bump node from 24.0.0 to 24.0.1"],
    });
    assert.equal(dockerfilePatch.safeForAutoMerge, false);
    assert.ok(dockerfilePatch.reasons.includes("uninspected-manifest-patch:Dockerfile"));

    const spoofedEggyTitleThirdPartyDiff = gitopsMod.evaluateDependabotPromoteSafetyGuard({
      changedFiles: [
        {
          filename: "package.json",
          status: "modified",
          patch: '@@ -5,1 +5,1 @@\n-    "lodash": "^4.17.20"\n+    "lodash": "^5.0.0"',
        },
      ],
      commitMessages: ["chore(deps): bump @eggysh/core from 0.9.1 to 0.9.2"],
    });
    assert.equal(spoofedEggyTitleThirdPartyDiff.isEggyFirstPartyOnly, false);
    assert.equal(spoofedEggyTitleThirdPartyDiff.safeForAutoMerge, false);

    const localActionWf = gitopsMod.evaluateDependabotPromoteSafetyGuard({
      changedFiles: [
        {
          filename: ".github/workflows/ci.yml",
          status: "modified",
          patch: "@@ -10,1 +10,1 @@\n+      - uses: ./actions/local-helper",
        },
      ],
      commitMessages: ["chore(deps): bump actions/checkout from 4.1.0 to 4.1.1"],
    });
    assert.equal(localActionWf.safeForAutoMerge, false);
    assert.ok(localActionWf.reasons.includes("unpinned-workflow-action:.github/workflows/ci.yml"));

    // 11. Cover /sync-dev CHANGES_REQUESTED block, /statuses pagination, check-runs 10-page cap, & PR-number skip on issue close
    const syncBlockedGh = {
      repository: "eggysh/gitops",
      async rest(p) {
        if (p.includes("/collaborators/mnrendra/permission")) return { ok: true, status: 200, data: { permission: "admin" } };
        if (p === "/repos/eggysh/gitops/pulls/92") {
          return {
            ok: true,
            status: 200,
            data: {
              number: 92,
              state: "open",
              draft: false,
              title: "chore: sync main v0.5.9",
              body: "Closes #91",
              head: { ref: "chore/sync-main-v0-5-9", sha: SHA_1, repo: { full_name: "eggysh/gitops", fork: false } },
              base: { ref: "dev", repo: { full_name: "eggysh/gitops", owner: { type: "User" } } },
            },
          };
        }
        if (p.endsWith("/git/ref/heads/main")) return { ok: true, status: 200, data: { object: { sha: SHA_1 } } };
        if (p.includes(`/commits/${SHA_1}/check-runs`)) return { ok: true, status: 200, data: { check_runs: [] } };
        if (p.endsWith(`/commits/${SHA_1}/status`)) {
          return { ok: true, status: 200, data: { total_count: 2, statuses: [{ context: "ci/part-1", state: "success" }] } };
        }
        if (p.includes(`/commits/${SHA_1}/statuses?per_page=100&page=1`)) {
          return { ok: true, status: 200, data: [{ context: "ci/part-1", state: "success" }, { context: "ci/part-2", state: "success" }] };
        }
        if (p.includes("/pulls/92/reviews")) {
          return {
            ok: true,
            status: 200,
            data: [
              { user: { login: "alice", type: "User" }, state: "CHANGES_REQUESTED", commit_id: SHA_1 },
              { user: { login: "alice", type: "User" }, state: "DISMISSED", commit_id: SHA_1 },
              { user: { login: "coderabbitai[bot]", type: "Bot" }, state: "CHANGES_REQUESTED", commit_id: SHA_1 },
            ],
          };
        }
        return { ok: true, status: 200, data: {} };
      },
      async graphql() { return { ok: true, status: 200, data: {} }; },
      async upsertBotComment() { return { id: 1 }; },
    };
    await assert.rejects(
      () =>
        handlersMod.runPrMergeMode(
          syncBlockedGh,
          { action: "created", issue: { number: 92, pull_request: {} }, comment: { body: "/sync-dev", author_association: "OWNER", user: { login: "mnrendra" } } },
          gitopsMod.resolveRepoEggyConfig(JSON.stringify({ mainBranch: "main", devBranch: "dev", requiredChecks: ["ci/part-2"] }))
        ),
      /active CHANGES_REQUESTED review/
    );

    const overflowChecksGh = {
      repository: "eggysh/gitops",
      async rest(p) {
        if (p.includes("/collaborators/mnrendra/permission")) return { ok: true, status: 200, data: { permission: "admin" } };
        if (p === "/repos/eggysh/gitops/pulls/93") {
          return {
            ok: true,
            status: 200,
            data: {
              number: 93,
              state: "open",
              draft: false,
              title: "chore: sync main v0.5.9",
              body: "",
              head: { ref: "chore/sync-main-v0-5-9", sha: SHA_1, repo: { full_name: "eggysh/gitops", fork: false } },
              base: { ref: "dev", repo: { full_name: "eggysh/gitops", owner: { type: "User" } } },
            },
          };
        }
        if (p.endsWith("/git/ref/heads/main")) return { ok: true, status: 200, data: { object: { sha: SHA_1 } } };
        if (p.includes(`/commits/${SHA_1}/check-runs`)) {
          return {
            ok: true,
            status: 200,
            data: { check_runs: Array.from({ length: 100 }, (_, i) => ({ id: i + 1, name: `chk-${i}`, status: "completed", conclusion: "success" })) },
          };
        }
        return { ok: true, status: 200, data: {} };
      },
      async graphql() { return { ok: true, status: 200, data: {} }; },
      async upsertBotComment() { return { id: 1 }; },
    };
    await assert.rejects(
      () =>
        handlersMod.runPrMergeMode(
          overflowChecksGh,
          { action: "created", issue: { number: 93, pull_request: {} }, comment: { body: "/sync-dev", author_association: "OWNER", user: { login: "mnrendra" } } },
          gitopsMod.resolveRepoEggyConfig(JSON.stringify({ mainBranch: "main", devBranch: "dev" }))
        ),
      /exceeded 1000 check-runs pagination limit/
    );

    // Chunked OIDC stream > 256 KiB without Content-Length + syncBranchOntoBaseZeroCommit CAS retry
    const chunkedOidcSrv = createServer((req, res) => {
      if (req.url?.startsWith("/oidc-token")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ value: "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJyZXBvIn0.c2ln" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json", "transfer-encoding": "chunked" });
      res.write('{"blob":"' + "y".repeat(150_000));
      res.end("z".repeat(150_000) + '"}');
    });
    await new Promise((r) => chunkedOidcSrv.listen(0, "127.0.0.1", r));
    const cPort = chunkedOidcSrv.address().port;
    const prevFetch2 = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      const u = String(input);
      if (u.startsWith(`http://127.0.0.1:${cPort}`)) return prevFetch2(input, init);
      return Promise.reject(new Error(`Unexpected URL ${u}`));
    };
    try {
      await assert.rejects(
        () =>
          oidcMod.requestCloudSignedTagsViaOidc({
            brokerUrl: `http://127.0.0.1:${cPort}`,
            tag: "v0.5.10",
            commitSha: SHA_1,
            message: "Release v0.5.10",
            requireSigned: false,
            env: {
              ACTIONS_ID_TOKEN_REQUEST_URL: `http://127.0.0.1:${cPort}/oidc-token`,
              ACTIONS_ID_TOKEN_REQUEST_TOKEN: "tok",
            },
          }),
        /exceeded 262144 bytes limit/
      );
    } finally {
      globalThis.fetch = prevFetch2;
      await new Promise((r) => chunkedOidcSrv.close(r));
    }

    let syncCmpCount = 0;
    const casRetryGh = {
      repository: "eggysh/gitops",
      async rest(p) {
        if (p.includes("/collaborators/mnrendra/permission")) return { ok: true, status: 200, data: { permission: "admin" } };
        if (p === "/repos/eggysh/gitops/pulls/96") {
          return {
            ok: true,
            status: 200,
            data: {
              number: 96,
              state: "open",
              draft: false,
              title: "chore: sync main",
              body: "",
              head: { ref: "main", sha: SHA_1, repo: { full_name: "eggysh/gitops", fork: false } },
              base: { ref: "dev", repo: { full_name: "eggysh/gitops", owner: { type: "User" } } },
            },
          };
        }
        if (p.endsWith("/git/ref/heads/main")) return { ok: true, status: 200, data: { object: { sha: SHA_1 } } };
        if (p.endsWith("/git/ref/heads/dev")) return { ok: true, status: 200, data: { object: { sha: SHA_2 } } };
        if (p === "/repos/eggysh/gitops") return { ok: true, status: 200, data: { node_id: "R_gitops" } };
        if (p.includes("/compare/dev...")) {
          syncCmpCount += 1;
          if (syncCmpCount === 1) {
            return { ok: true, status: 200, data: { base_commit: { sha: SHA_3 }, ahead_by: 1, behind_by: 0 } };
          }
          return { ok: true, status: 200, data: { base_commit: { sha: SHA_2 }, ahead_by: 1, behind_by: 0 } };
        }
        return { ok: true, status: 200, data: [] };
      },
      async graphql() { return { ok: true, status: 200, data: { updateRefs: { clientMutationId: null } } }; },
      async upsertBotComment() { return { id: 1 }; },
    };
    await handlersMod.runPrMergeMode(
      casRetryGh,
      { action: "created", issue: { number: 96, pull_request: {} }, comment: { body: "/sync-dev", author_association: "OWNER", user: { login: "mnrendra" } } },
      gitopsMod.resolveRepoEggyConfig(JSON.stringify({ mainBranch: "main", devBranch: "dev" }))
    );
    assert.equal(syncCmpCount, 2);

    // 13. Retry existingSameTag floating-tag requireSigned check & re-synced sync branch drift recovery
    const retryTagBroker = createServer((req, res) => {
      if (req.url?.startsWith("/oidc-token")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ value: "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJyZXBvIn0.c2ln" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          tag: "v0.5.10",
          tag_sha: SHA_2,
          commit_sha: SHA_1,
          verified: true,
          floating_tags: [],
        })
      );
    });
    await new Promise((r) => retryTagBroker.listen(0, "127.0.0.1", r));
    const rtPort = retryTagBroker.address().port;
    const prevFetch3 = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      const u = String(input);
      if (u.startsWith(`http://127.0.0.1:${rtPort}`)) return prevFetch3(input, init);
      return Promise.reject(new Error(`Unexpected URL ${u}`));
    };
    try {
      const retryRelGh = {
        repository: "eggysh/gitops",
        async listAllTags() {
          return [{ name: "v0.5.10", sha: SHA_1 }];
        },
        async rest(p) {
          if (p.endsWith(`/commits/${SHA_1}`)) {
            return {
              ok: true,
              status: 200,
              data: {
                parents: [{ sha: SHA_2 }, { sha: SHA_3 }],
                commit: { message: "release: v0.5.10 (#176)" },
              },
            };
          }
          if (p.includes("/releases/tags/v0.5.10")) {
            return { ok: true, status: 200, data: { html_url: "https://github.com/eggysh/gitops/releases/tag/v0.5.10" } };
          }
          if (p.includes("/compare/")) {
            return { ok: true, status: 200, data: { commits: [] } };
          }
          return { ok: true, status: 200, data: [] };
        },
      };
      await assert.rejects(
        () =>
          handlersMod.runReleaseMode(retryRelGh, gitopsMod.resolveRepoEggyConfig(JSON.stringify({ syncFloatingTags: true })), {
            headSha: SHA_1,
            gitRef: "refs/heads/main",
            oidcTagSign: {
              brokerUrl: `http://127.0.0.1:${rtPort}`,
              requireSigned: true,
              env: {
                ACTIONS_ID_TOKEN_REQUEST_URL: `http://127.0.0.1:${rtPort}/oidc-token`,
                ACTIONS_ID_TOKEN_REQUEST_TOKEN: "tok",
              },
            },
            env: {},
          }),
        /refusing unsigned REST fallback while require-signed is active/
      );
    } finally {
      globalThis.fetch = prevFetch3;
      await new Promise((r) => retryTagBroker.close(r));
    }

    // Re-synced headSha containing liveDevSha recovers from baseDevSha drift
    const resyncedPromo = await handlersMod.promoteSyncBranchLinearlyOntoDev({
      gh: {
        repository: "eggysh/gitops",
        async rest(p) {
          if (p.endsWith("/git/ref/heads/main")) return { ok: true, status: 200, data: { object: { sha: SHA_1 } } };
          if (p.endsWith("/git/ref/heads/dev")) return { ok: true, status: 200, data: { object: { sha: SHA_3 } } };
          if (p === "/repos/eggysh/gitops") return { ok: true, status: 200, data: { node_id: "R_gitops" } };
          if (p.includes(`/compare/${SHA_2}...${SHA_3}`)) {
            return { ok: true, status: 200, data: { status: "ahead", ahead_by: 1, behind_by: 0, commits: [{ sha: SHA_3 }] } };
          }
          if (p.includes(`/compare/${SHA_3}...${SHA_1}`)) {
            return { ok: true, status: 200, data: { status: "ahead", ahead_by: 1, behind_by: 0, commits: [] } };
          }
          if (p.includes("/compare/")) {
            return { ok: true, status: 200, data: { status: "identical", ahead_by: 0, behind_by: 0, commits: [] } };
          }
          if (p.endsWith(`/git/commits/${SHA_1}`)) {
            return { ok: true, status: 200, data: { tree: { sha: SHA_1 } } };
          }
          return { ok: true, status: 200, data: {} };
        },
        async graphql() {
          return { ok: true, status: 200, data: { updateRefs: { clientMutationId: null } } };
        },
        async upsertBotComment() {
          return { id: 1 };
        },
      },
      config: gitopsMod.resolveRepoEggyConfig(JSON.stringify({ mainBranch: "main", devBranch: "dev" })),
      prNumber: 98,
      prTitle: "chore: sync main v0.5.9",
      prBody: gitopsMod.encodeTier3SyncMetaComment({ mainSha: SHA_1, baseDevSha: SHA_2, tag: "v0.5.9" }),
      headRef: "chore/sync-main-v0-5-9",
      headSha: SHA_1,
      pollDelayMs: 0,
    });
    assert.equal(resyncedPromo.status, "promoted");
  });

  it("PR-G3: enforces 40-hex tag SHA, OpenSSH Ed25519 keypair integrity, and RFC 6890/SIIT/NAT64/Teredo SSRF parity", async () => {
    const tagSignerMod = await import("../../action/cloud-tag-signer.mjs");
    const ghMod = await import("../../action/github.mjs");
    const { generateKeyPairSync } = await import("node:crypto");
    const validEd = generateKeyPairSync("ed25519");
    const pkcs8Pem = validEd.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const parsedSigner = tagSignerMod.parseEd25519SigningPrivateKey(pkcs8Pem, "eggyshbot");
    assert.throws(
      () =>
        tagSignerMod.buildSshSignedAnnotatedTagObject({
          commitSha: "a".repeat(64),
          tagName: "v0.5.11",
          message: "Release v0.5.11",
          signer: { ...parsedSigner, signerName: "Eggy Bot", signerEmail: "bot@eggy.example" },
          timestampSec: 1700000000,
        }),
      /Invalid commit SHA/
    );
    const oshHdr = ["-----BEGIN", "OPENSSH", "PRIVATE KEY-----"].join(" ");
    const oshFtr = ["-----END", "OPENSSH", "PRIVATE KEY-----"].join(" ");
    assert.throws(
      () => tagSignerMod.parseEd25519SigningPrivateKey(`${oshHdr}\nAAAA`),
      /Malformed OpenSSH Ed25519 private key armor/
    );
    const jwk = validEd.privateKey.export({ format: "jwk" });
    const seed = Buffer.from(String(jwk.d), "base64url");
    const pub = Buffer.from(String(jwk.x), "base64url");
    const badPub = Buffer.from(pub);
    badPub[0] ^= 0xff;
    const wStr = (b) => {
      const buf = Buffer.isBuffer(b) ? b : Buffer.from(String(b), "utf8");
      const l = Buffer.alloc(4);
      l.writeUInt32BE(buf.length, 0);
      return Buffer.concat([l, buf]);
    };
    const buildOpenSshKey = (pubBytes, privTailPub) => {
      const pubBlob = Buffer.concat([wStr("ssh-ed25519"), wStr(pubBytes)]);
      const chk = Buffer.from([0x12, 0x34, 0x56, 0x78, 0x12, 0x34, 0x56, 0x78]);
      const privSec = Buffer.concat([
        chk,
        wStr("ssh-ed25519"),
        wStr(pubBytes),
        wStr(Buffer.concat([seed, privTailPub])),
        wStr(""),
      ]);
      const raw = Buffer.concat([
        Buffer.from("openssh-key-v1\0", "ascii"),
        wStr("none"),
        wStr("none"),
        wStr(""),
        Buffer.from([0, 0, 0, 1]),
        wStr(pubBlob),
        wStr(privSec),
      ]);
      return `${oshHdr}\n${raw.toString("base64")}\n${oshFtr}`;
    };
    assert.equal(tagSignerMod.parseEd25519SigningPrivateKey(buildOpenSshKey(pub, pub)).rawPublicKey.equals(pub), true);
    assert.throws(
      () => tagSignerMod.parseEd25519SigningPrivateKey(buildOpenSshKey(pub, badPub)),
      /keypair mismatch/
    );

    for (const blocked of [
      "192.0.2.1",
      "198.18.0.1",
      "198.51.100.1",
      "203.0.113.1",
      "[::ffff:0:10.0.0.1]",
      "[64:ff9b:1::1]",
      "[2001:0000:4136:e378:8000:63bf:f5ff:fffe]",
      "[2001:db8::1]",
      "[2002:0a00:0001::1]",
      "[100::1]",
    ]) {
      assert.equal(ghMod.isDisallowedNonLoopbackHost(blocked), true, blocked);
    }
    assert.equal(ghMod.isDisallowedNonLoopbackHost("8.8.8.8"), false);
    assert.equal(ghMod.isDisallowedNonLoopbackHost("[2606:4700:4700::1111]"), false);
  });
});
