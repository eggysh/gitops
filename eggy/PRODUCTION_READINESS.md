# GitHub & Production Readiness Specification (Non-Negotiable)

This document defines the **immutable, zero-exception GitHub Supply-Chain, Repository Governance, Security, and Production Readiness specification** for **@eggysh/gitops** (the zero-runtime-dependency Node 24 GitHub Marketplace Action implementing Eggy's 3-Tier Zero-Sync-Commit GitFlow and OIDC token exchange). Every AI coding agent and human contributor **MUST** obey every rule in this specification and pass `node scripts/verify-production-readiness.mjs`.

---

## 1. GitHub Repository & Actions Best Practices

1. **40-Char Commit SHA Pinning (`uses: owner/repo@<40-hex-sha> # vX.Y.Z`):**
   - Every external GitHub Action in `.github/workflows/*.yml` **MUST** be pinned to an immutable 40-character hexadecimal commit SHA (never mutable `@v4`, `@latest`, or `@main` refs).
2. **Least-Privilege `GITHUB_TOKEN`, Timeouts, & Zero Persisted Credentials:**
   - Declare minimal explicit `permissions:` (`contents: read` by default), explicit `timeout-minutes:` on every job, `concurrency:` groups, and `persist-credentials: false` on every `actions/checkout` step.
3. **Zero Workflow Script Injection:**
   - Never interpolate untrusted GitHub event expressions (`github.event.issue.title`, `github.event.issue.body`, `github.event.pull_request.title`, `github.event.pull_request.body`, `github.event.comment.body`, `github.head_ref`) directly inside `run:` shell scripts. Pass values exclusively through `env:` variables or verified Node 24 actions.
4. **Automated SAST (`CodeQL`), Dependency Review, & Dependabot:**
   - Keep `.github/workflows/codeql.yml` (CodeQL static analysis), PR `dependency-review` in `.github/workflows/ci.yml`, and weekly `.github/dependabot.yml` updates active.
5. **Repository Governance & Signed GitOps Discipline:**
   - Protect critical paths (`/eggy/`, `/.github/`, `/.githooks/`, `/scripts/verify-production-readiness.mjs`) via `.github/CODEOWNERS`, maintain private vulnerability reporting instructions in `SECURITY.md`, enforce signed commits + branch/tag rulesets across `dev` and `main`, and run `.githooks/pre-commit` locally (`git config core.hooksPath .githooks`).

---

## 2. Production GitHub Action Security & Reliability Invariants (`@eggysh/gitops`)

1. **Zero Runtime Dependencies & Untrusted Event Isolation:**
   - Keep `action/*.mjs` strictly on Node 24 built-ins with zero `"dependencies"` in `package.json`, forbid `package-lock.json` and `yarn.lock`, never execute untrusted PR code inside `pull_request_target` / `issue_comment` handlers, and sanitize all PR/Issue markdown outputs.
2. **Least-Privilege OIDC Token Lifecycle & Hardened Outbound HTTP:**
   - Exchange GitHub OIDC tokens strictly over HTTPS with `https://api.eggy.sh` (loopback HTTP allowed only in local tests), enforce `redirect: "error"` and `AbortSignal.timeout(...)` on every `fetch`, enforce canonical IPv6/host allowlisting and bounded response reads, mask tokens via `::add-mask::`, and revoke minted tokens in `action/post.mjs`.
3. **Fail-Closed GitFlow & Dependabot Pool Automation (No Web Deployment Domain):**
   - Fail closed on malformed `.github/eggy.json` or queue cycles, preserve promoted major bot PRs and draft-park retry markers, and publish exclusively through governed SemVer GitHub Releases & floating tags (`.github/workflows/release.yml`).
