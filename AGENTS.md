@eggy/GITFLOW_STRICT.md
@eggy/AI_AUTOPILOT.md
@eggy/PRODUCTION_READINESS.md
@eggy/THIRD_PARTY_STACK.md

# AGENTS.md

Instructions for AI coding agents working in **@eggysh/gitops** (the unified, zero-runtime-dependency Node 24 GitHub Marketplace Action **Eggysh GitOps**).

Mandatory specifications referenced by this repository:
- `eggy/GITFLOW_STRICT.md`
- `eggy/PRODUCTION_READINESS.md`
- `eggy/AI_AUTOPILOT.md`

## Repository Layout

- `package.json` — Zero-dependency package metadata (`@eggysh/gitops`), Node 24 engine constraint, and scripts (`check`, `check:production`, `test`, `verify`).
- `action.yml` — GitHub Marketplace Action metadata (`name: "Eggysh GitOps"`), `.github/eggy.json`-aware inputs, outputs, and `node24` `main` (`action/main.mjs`) + `post` (`action/post.mjs`) entrypoints.
- `action/*.mjs` — Hardened GitHub REST & GraphQL client, OIDC token exchange & post-job revocation, SemVer 2.0 & Conventional Commits validators, and 3-Tier Zero-Sync-Commit mode handlers.
- `templates/` — Copy-pasteable Issue/PR templates and caller workflow examples.
- `test/action.test.mjs` — End-to-end mock GitHub & OIDC broker tests (`node:test`).

## Non-Negotiable Rules

1. **Zero npm runtime dependencies.** Keep `action/*.mjs` strictly on Node 24 built-ins.
2. **Prevent workflow command injection & secret leakage.** Mask tokens via `::add-mask::`, escape `%`, `\r`, `\n` before `::error::`/`::warning::`, and enforce `redirect: "error"` + `AbortSignal.timeout(...)` on every `fetch`.
3. **Never require untrusted code checkout, always fail closed, & follow strict Eggy GitFlow (`1 prompt completed = 1 new commit` via `eggy commit` or verified local `git commit` — `eggy/GITFLOW_STRICT.md`).** Verify `pnpm verify` passes cleanly; never commit directly on protected branches (`main`, `dev`, `release/*`, `hotfix/*`) and never push, tag, or release unless explicitly requested by the user. Every single time you finish executing **any** user prompt that modifies, adds, or deletes any file (compared against pre-prompt `git status --porcelain` **and** `git diff` / `git diff --cached` content snapshots so edits to already-dirty files are detected; pure read-only Q&A skips committing and preserves unrelated edits) and passes 100% of checks (`pnpm verify`), always sync from the task branch's base branch first (`origin/<baseBranch>`, e.g. `origin/dev` for branches based on `dev`; `origin/release/v*` or `origin/hotfix/v*` for release/hotfix task branches), resolve any conflicts semantically, fast re-check uncommitted files until 100% pass, and **before ending your reply**, auto-commit locally via `eggy commit --check` when a local `eggy` binary supporting `commit` is installed (`eggy commit --help` succeeds) — or, online and offline whenever `eggy commit` is unavailable, run `pnpm verify`, stage only the prompt's changed paths while preserving unrelated staged work, and run `git commit -m "<title>" -m "<description>"` on the task branch (without pushing).
4. **Zero-Garbage-Branch & Worktree Hygiene.** After any explicit `eggy push`, `eggy production`, or `eggy sync --clean`, ensure all merged/squash-merged local branches, remote merged/orphan garbage branches (with 0 open PRs and 0 open linked Issues), and abandoned linked `git worktree` directories (`git worktree prune`) are cleaned up so an idle local workspace stays on `dev` with **only `main` and `dev`** locally.
