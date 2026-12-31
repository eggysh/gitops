# AGENTS.md

Instructions for AI coding agents working in **@eggysh/gitops** (the unified, zero-runtime-dependency Node 24 GitHub Marketplace Action **Eggysh GitOps**).

On-demand specifications (read only the spec relevant to the domain you are editing):
- [eggy/LEGAL_COMPLIANCE.md](./eggy/LEGAL_COMPLIANCE.md) — Mandatory Pre-Execution Legal Confirmation Gate (STOP and ask the user before any change risking legal, IP, privacy, billing, or compliance exposure)
- [eggy/COPYRIGHT_AND_AUTHOR.md](./eggy/COPYRIGHT_AND_AUTHOR.md) — Copyright Eggy & Author Muhammad Rendra header rules
- [eggy/EGGYSH_LATEST_VERSION_POLICY.md](./eggy/EGGYSH_LATEST_VERSION_POLICY.md) — Immediate latest-version policy for `eggysh/*` & `@eggysh/*`
- [eggy/GITFLOW_STRICT.md](./eggy/GITFLOW_STRICT.md) — Strict Eggy GitFlow & standing-branch hygiene
- [eggy/PRODUCTION_READINESS.md](./eggy/PRODUCTION_READINESS.md) — Supply-chain, 40-char Action SHA pinning, & security invariants
- [eggy/SECRET_ENV_POLICY.md](./eggy/SECRET_ENV_POLICY.md) — Fail-closed private/sensitive secret storage matrix
- [eggy/AI_AUTOPILOT.md](./eggy/AI_AUTOPILOT.md) & [eggy/THIRD_PARTY_STACK.md](./eggy/THIRD_PARTY_STACK.md)

## Repository Layout

- `package.json` — Zero-runtime-dependency package metadata (`@eggysh/gitops`), Node 24 engine constraint, and scripts (`check`, `check:sync`, `check:security`, `lint`, `test`, `verify:fast`, `verify`).
- `action.yml` & `action/*.mjs` — GitHub Marketplace Action metadata (`node24` `main` + `post`) and hardened GitHub REST/GraphQL client, OIDC token exchange/revocation, Cloud Ed25519 Smart-HTTP tag signer, SemVer/Conventional Commits validators, and 3-Tier Zero-Sync-Commit handlers.
- `scripts/` — `verify-security.mjs`, `verify-production-readiness.mjs`, and `verify-ssot-sync.mjs` (`@eggy-ssot-synced` parity with `@eggysh/core`).
- `templates/` & `test/` — Copy-pasteable governance/workflow templates and behavioral unit, loopback HTTP integration, & subprocess E2E tests (`node:test`).

## Non-Negotiable Rules

1. **Zero npm runtime dependencies.** Keep `action/*.mjs` strictly on Node 24 built-ins.
2. **Prevent workflow command injection & secret leakage.** Mask tokens via `::add-mask::`, escape `%`, `\r`, `\n` before `::error::`/`::warning::`, never check out untrusted fork code, and enforce `redirect: "error"` + `AbortSignal.timeout(...)` on every `fetch`.
3. **Strict Eggy GitFlow, 5 Smart Engineering & Security Rules, `release/*` & `hotfix/v*` `fix/*`-ONLY Routing, & Per-Prompt Local Auto-Commit (`eggy/GITFLOW_STRICT.md`).**
   - **Branch Discipline:** Never commit on `main`, `dev`, `release/*`, or `hotfix/*`, never run `git checkout -b` / `git switch -c`, and never push, tag, or release unless explicitly requested. `release/*` and `hotfix/v*` accept **ONLY** non-breaking `fix/*` tasks (`eggy task fix "<bug>" --release` / `eggy hotfix "<bug>"`); route any non-`fix` or breaking `!` task to `origin/dev` via `eggy task <type> "<summary>"` (or `--offline` when air-gapped). Newer `dev` commits stay frozen out of active `release/v*` / `hotfix/v*` by default.
   - **5 Smart Rules:** (1) Author real behavioral tests executing runtime logic across `action/*.mjs` (zero fake import-scanner tests); (2) update `README.md` only when public inputs/outputs/modes/contracts change; (3) use Two-Speed Verification (`pnpm verify:fast` locally, full `pnpm verify` before push/release); (4) pass `eslint --max-warnings=0` + `pnpm check`; and (5) pass `pnpm check:security` & `pnpm check:sync`.
   - **Per-Prompt Local Commit (`1 prompt = 1 commit`):** Whenever files changed (`git status --porcelain` non-empty), sync from `origin/<baseBranch>` (using Smart 5-Min Fetch TTL or falling back to local `<baseBranch>` when offline), resolve conflicts semantically, run fast targeted checks, and auto-commit locally via `eggy commit --check` without pushing. After `eggy push`, `eggy production`, or `eggy sync --clean`, prune merged branches/worktrees so an idle clone retains **only `main` and `dev`**.
4. **Unprotected Private Repository Compatibility (`eggy/GITFLOW_STRICT.md` Section 3):** Never hard-block unprotected or private GitHub Free repositories; preserve `inspectRepoBranchProtectionWarning` (`::warning::` + `$GITHUB_STEP_SUMMARY`), `isGitHubDraftPrPlanRestrictionError` non-Draft fallback, `verifyReleaseHeadChecks`, and private-repo `actions/attest` guards.
