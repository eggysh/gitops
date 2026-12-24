@eggy/COPYRIGHT_AND_AUTHOR.md
@eggy/LEGAL_COMPLIANCE.md
@eggy/EGGYSH_LATEST_VERSION_POLICY.md
@eggy/GITFLOW_STRICT.md
@eggy/AI_AUTOPILOT.md
@eggy/PRODUCTION_READINESS.md
@eggy/THIRD_PARTY_STACK.md

# AGENTS.md

Instructions for AI coding agents working in **@eggysh/gitops** (the unified, zero-runtime-dependency Node 24 GitHub Marketplace Action **Eggysh GitOps**).

Mandatory specifications referenced by this repository:
- `eggy/LEGAL_COMPLIANCE.md` (Mandatory Pre-Execution Legal Confirmation Gate — STOP and ask the user for confirmation before executing any prompt that could violate international legal, IP, privacy, billing, or compliance rules)
- `eggy/EGGYSH_LATEST_VERSION_POLICY.md` (Mandatory Immediate Latest-Version Policy for all `https://github.com/eggysh` `eggysh/*` and `@eggysh/*` sources & zero-cooldown Dependabot `exclude`)
- `eggy/GITFLOW_STRICT.md`
- `eggy/PRODUCTION_READINESS.md`
- `eggy/AI_AUTOPILOT.md`

## Repository Layout

- `package.json` — Zero-runtime-dependency package metadata (`@eggysh/gitops`), Node 24 engine constraint, ESLint v10 dev-only linting config, and verification scripts (`check`, `check:production`, `check:security`, `lint`, `test:unit`, `test:integration`, `test:e2e`, `test`, `verify`).
- `eslint.config.mjs` — Flat ESLint v10 configuration (`@eslint/js` + `globals`, enforced with `--max-warnings=0`).
- `action.yml` — GitHub Marketplace Action metadata (`name: "Eggysh GitOps"`), `.github/eggy.json`-aware inputs, outputs, and `node24` `main` (`action/main.mjs`) + `post` (`action/post.mjs`) entrypoints.
- `action/*.mjs` — Hardened GitHub REST & GraphQL client, OIDC token exchange & post-job revocation, Cloud Ed25519 Smart-HTTP tag signer, SemVer 2.0 & Conventional Commits validators, and 3-Tier Zero-Sync-Commit mode handlers.
- `scripts/` — `verify-security.mjs` (zero-risk secret, Trojan Source BiDi `CVE-2021-42574`, sensitive tracked file, dynamic code execution, and zero-runtime-dependency verifier) and `verify-production-readiness.mjs` (GitHub Actions 40-char SHA pinning, CODEOWNERS, Marketplace, and Eggy copyright/legal governance verifier).
- `templates/` — Copy-pasteable Issue/PR templates and caller workflow examples.
- `test/` — 100% module-coverage unit tests (`test/unit/action-modules.unit.test.mjs`), cross-module loopback HTTP integration tests (`test/integration/gitops-modes.integration.test.mjs`), real Node 24 subprocess E2E tests (`test/e2e/action-subprocess.e2e.test.mjs`), and regression scenarios (`test/action.test.mjs`).

## Non-Negotiable Rules

1. **Zero npm runtime dependencies.** Keep `action/*.mjs` strictly on Node 24 built-ins.
2. **Prevent workflow command injection & secret leakage.** Mask tokens via `::add-mask::`, escape `%`, `\r`, `\n` before `::error::`/`::warning::`, and enforce `redirect: "error"` + `AbortSignal.timeout(...)` on every `fetch`.
3. **Never require untrusted code checkout, always fail closed, enforce Eggy's 5 Strict Mandatory Task Rules, & follow strict Eggy GitFlow (`eggy/GITFLOW_STRICT.md`).** Before completing ANY task started via `eggy task` or Eggy Studio, ALWAYS: (1) achieve **100% unit test coverage (zero untested code across `action/*.mjs`)** and add/update **integration tests**, **E2E tests**, and **UI component tests** (when UI components exist); (2) synchronize `README.md` whenever changes relate to documented behavior or affect repository users/readers; (3) execute all unit, integration, UI component, and E2E test suites at task completion (`pnpm test:unit`, `pnpm test:integration`, `pnpm test:e2e`, `pnpm test` — 100% pass); (4) execute ESLint code lint checks (`pnpm lint` — `eslint --max-warnings=0`, zero errors and zero warnings); and (5) execute zero-risk security checks (`pnpm check:security` — `scripts/verify-security.mjs` + `scripts/verify-production-readiness.mjs` with zero findings). Verify `pnpm verify` passes cleanly; never commit directly on protected branches (`main`, `dev`, `release/*`, `hotfix/*`), never use manual `git checkout -b` / `git switch -c`, and never push, tag, or release unless explicitly requested by the user. **`release/*` and `hotfix/v*` branches strictly accept ONLY non-breaking `fix/*` (`fix: <summary>`) changes** — whenever a user requests ANY non-`fix` task (`feat`, `docs`, `refactor`, `perf`, `test`, `chore`, `ci`, `build`, `style`, `revert`, or breaking `!`), even while checked out on `release/*`, `hotfix/v*`, `main`, `dev`, or an active `fix/*` staging/hotfix branch, immediately run `eggy task <non-fix-type> "<summary>"` (with `--carry` if uncommitted edits exist) to create the 1:1 GitHub Issue and create-or-checkout `<type>/<slug>` from `origin/dev`. **Default Release Freeze:** newer `dev` commits are strictly excluded from active `release/v*` / `hotfix/v*` by default; `eggy release` blocks while any `release/v*` or `hotfix/v*` is active or `dev` is behind `main`; `eggy production` promotes only the frozen release/hotfix (active `hotfix/v*` takes strict priority) and syncs `main -> dev`; `--resume` advances a frozen Draft `release/v*` without pulling `dev`; `--sync-dev` (forbidden on `hotfix/v*`) and `--cherry-pick <fix-sha>` are `[NOT RECOMMENDED]` non-breaking `fix`-only escape hatches. Every single time you finish executing **any** user prompt that modifies, adds, or deletes any file (compared against pre-prompt `git status --porcelain` **and** `git diff` / `git diff --cached` content snapshots so edits to already-dirty files are detected; pure read-only Q&A skips committing and preserves unrelated edits) and passes 100% of checks (`pnpm verify`), always sync from the task branch's base branch first (`origin/<baseBranch>`, e.g. `origin/dev` for branches based on `dev`; `origin/release/v*` or `origin/hotfix/v*` for release/hotfix `fix/*` task branches), resolve any conflicts semantically, fast re-check uncommitted files with non-committing targeted checks until 100% pass, and **before ending your reply**, auto-commit locally via `eggy commit --check` (or `npx --yes @eggysh/cli commit --check` if `eggy` is not globally in `PATH`, without pushing).
4. **Zero-Garbage-Branch & Worktree Hygiene.** After any explicit `eggy push`, `eggy production`, or `eggy sync --clean`, ensure all merged/squash-merged local branches, remote merged/orphan garbage branches (with 0 open PRs, 0 open linked Issues, and 0 commits ahead), and abandoned linked `git worktree` directories (verified empty of work to preserve, removed via `git worktree remove`, then `git worktree prune`) are cleaned up so an idle local workspace stays on `dev` with **only `main` and `dev`** locally (except unrelated local branches that still contain unmerged commits).
5. **Unprotected Private Repository Compatibility (Audit Note — `eggy/GITFLOW_STRICT.md` Section 3):** Never hard-block unprotected or private GitHub Free repositories; preserve `inspectRepoBranchProtectionWarning` (`::warning::` + `$GITHUB_STEP_SUMMARY`), `isGitHubDraftPrPlanRestrictionError` non-Draft fallback (while keeping generic 403s fail-closed), `verifyReleaseHeadChecks`, and private-repo `actions/attest` guards.
