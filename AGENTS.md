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
3. **Never require untrusted code checkout, always fail closed, & follow strict Eggy GitFlow, `release/*` & `hotfix/v*` `fix/*`-ONLY Rule, Default Release Freeze, Mandatory Auto-`dev` Task Creation, & Per-Prompt Local Auto-Commit (`1 prompt completed = 1 new commit` via `eggy commit` — `eggy/GITFLOW_STRICT.md`).** Verify `pnpm verify` passes cleanly; never commit directly on protected branches (`main`, `dev`, `release/*`, `hotfix/*`), never use manual `git checkout -b` / `git switch -c`, and never push, tag, or release unless explicitly requested by the user. **`release/*` and `hotfix/v*` branches strictly accept ONLY non-breaking `fix/*` (`fix: <summary>`) changes** — whenever a user requests ANY non-`fix` task (`feat`, `docs`, `refactor`, `perf`, `test`, `chore`, `ci`, `build`, `style`, `revert`, or breaking `!`), even while checked out on `release/*`, `hotfix/v*`, `main`, `dev`, or an active `fix/*` staging/hotfix branch, immediately run `eggy task <non-fix-type> "<summary>"` (with `--carry` if uncommitted edits exist) to create the 1:1 GitHub Issue and create-or-checkout `<type>/<slug>` from `origin/dev`. **Default Release Freeze:** newer `dev` commits are strictly excluded from active `release/v*` / `hotfix/v*` by default; `eggy release` blocks while any `release/v*` or `hotfix/v*` is active or `dev` is behind `main`; `eggy production` promotes only the frozen release/hotfix (active `hotfix/v*` takes strict priority) and syncs `main -> dev`; `--resume` advances a frozen Draft `release/v*` without pulling `dev`; `--sync-dev` (forbidden on `hotfix/v*`) and `--cherry-pick <fix-sha>` are `[NOT RECOMMENDED]` non-breaking `fix`-only escape hatches. Every single time you finish executing **any** user prompt that modifies, adds, or deletes any file (compared against pre-prompt `git status --porcelain` **and** `git diff` / `git diff --cached` content snapshots so edits to already-dirty files are detected; pure read-only Q&A skips committing and preserves unrelated edits) and passes 100% of checks (`pnpm verify`), always sync from the task branch's base branch first (`origin/<baseBranch>`, e.g. `origin/dev` for branches based on `dev`; `origin/release/v*` or `origin/hotfix/v*` for release/hotfix `fix/*` task branches), resolve any conflicts semantically, fast re-check uncommitted files with non-committing targeted checks until 100% pass, and **before ending your reply**, auto-commit locally via `eggy commit --check` (or `npx --yes @eggysh/cli commit --check` if `eggy` is not globally in `PATH`; if offline and neither `eggy` nor a cached `npx` binary is available, stage only the verified task files and create a local Conventional Commit with `git commit`, without pushing).
4. **Zero-Garbage-Branch & Worktree Hygiene.** After any explicit `eggy push`, `eggy production`, or `eggy sync --clean`, ensure all confirmed merged/squash-merged or abandoned local branches, remote merged/orphan garbage branches (with 0 open PRs and 0 open linked Issues), and abandoned linked `git worktree` directories (`git worktree prune`) are cleaned up — always preserving any unrelated local WIP branch that still has unmerged commits — so an idle local workspace with no active WIP stays on `dev` with **only `main` and `dev`** locally.
