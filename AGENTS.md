@eggy/GITFLOW_STRICT.md
@eggy/AI_AUTOPILOT.md
@eggy/PRODUCTION_READINESS.md
@eggy/THIRD_PARTY_STACK.md

# AGENTS.md

Instructions for AI coding agents working in **@eggysh/gitops** (the unified, zero-runtime-dependency Node 24 GitHub Marketplace Action **Eggy GitOps**).

Mandatory specifications referenced by this repository:
- `eggy/GITFLOW_STRICT.md`
- `eggy/PRODUCTION_READINESS.md`
- `eggy/AI_AUTOPILOT.md`

## Repository Layout

- `package.json` — Zero-dependency package metadata (`@eggysh/gitops`), Node 24 engine constraint, and scripts (`check`, `check:production`, `test`, `verify`).
- `action.yml` — GitHub Marketplace Action metadata (`name: "Eggy GitOps"`), `.github/eggy.json`-aware inputs, outputs, and `node24` `main` (`action/main.mjs`) + `post` (`action/post.mjs`) entrypoints.
- `action/*.mjs` — Hardened GitHub REST & GraphQL client, OIDC token exchange & post-job revocation, SemVer 2.0 & Conventional Commits validators, and 3-Tier Zero-Sync-Commit mode handlers.
- `templates/` — Copy-pasteable Issue/PR templates and caller workflow examples.
- `test/action.test.mjs` — End-to-end mock GitHub & OIDC broker tests (`node:test`).

## Non-Negotiable Rules

1. **Zero npm runtime dependencies.** Keep `action/*.mjs` strictly on Node 24 built-ins.
2. **Prevent workflow command injection & secret leakage.** Mask tokens via `::add-mask::`, escape `%`, `\r`, `\n` before `::error::`/`::warning::`, and enforce `redirect: "error"` + `AbortSignal.timeout(...)` on every `fetch`.
3. **Never require untrusted code checkout, always fail closed, & follow strict Eggy GitFlow (`1 prompt completed = 1 new commit` via `eggy commit` — `eggy/GITFLOW_STRICT.md`).** Verify `pnpm verify` passes cleanly; never commit directly on protected branches (`main`, `dev`, `release/*`, `hotfix/*`) and never push, tag, or release unless explicitly requested by the user. Every single time you finish executing **any** user prompt that modifies, adds, or deletes any file (compared against pre-prompt `git status --porcelain`; pure read-only Q&A skips committing and preserves unrelated edits) and passes 100% of checks (`pnpm verify`), always sync from the task branch's base branch first (`origin/<baseBranch>`, e.g. `origin/dev` for branches based on `dev`; `origin/release/v*` or `origin/hotfix/v*` for release/hotfix task branches), resolve any conflicts semantically, fast re-check uncommitted files (`eggy commit --check`) until 100% pass, and **before ending your reply**, auto-commit locally via `eggy commit --check` (or `npx --yes @eggysh/cli@^0.1.0 commit --check` if `eggy` is not globally in `PATH`, or `pnpm verify` + `git commit` offline before `@eggysh/cli@^0.1.0` is installed, without pushing).
