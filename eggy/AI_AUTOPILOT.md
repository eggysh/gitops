# Eggy AI Autopilot Instructions (`@eggysh/gitops`)

> **Core Mission:** Keep `@eggysh/gitops` 100% deterministic, zero-runtime-dependency (Node 24 built-ins only), and fail-closed against workflow command injection and untrusted checkout attacks.

## Mandatory Per-Prompt Base-Branch Sync, Fast Re-Check, & Local Auto-Commit Protocol (`1 Prompt Completed = 1 New Commit`)

1. Record the initial worktree state (`git status --porcelain`) before executing a prompt and compare it after finishing. If this prompt modified zero files (pure Q&A / analysis), skip verification, syncing, and committing — preserving any pre-existing unrelated dirty edits untouched.
2. Whenever this prompt modified, added, or deleted 1 or more files, run `pnpm verify` (`node scripts/verify-production-readiness.mjs`, `pnpm check`, and `node --test`) and ensure **100% pass** across all unit, security, and syntax checks.
3. Always sync/pull from the task branch's base branch first — prioritizing remote `origin/<baseBranch>` (e.g. `origin/dev` for `dev`-based branches, or `origin/release/v*` / `origin/hotfix/v*` for release/hotfix task branches; falling back to local `<baseBranch>` only when offline).
4. If any merge conflicts (`<<<<<<< / ======= / >>>>>>>`) occur, resolve them immediately and semantically (preserving both upstream `origin/<baseBranch>` changes and the task branch's intent).
5. Re-check **only the uncommitted / newly affected changes** (`eggy commit --check` & targeted unit/security checks) so verification stays fast and passes **100%**.
6. Before ending your reply, auto-commit locally on the active work branch via `eggy commit --check` (or `npx --yes @eggysh/cli@^0.1.0 commit --check` if `eggy` is not globally in `PATH`, shipped in lockstep with `v0.1.0`; if running offline before `@eggysh/cli@^0.1.0` is installed, run `pnpm verify` and `git commit` with the same Conventional Commit title) — **1 completed prompt = 1 new local commit**. Never run `eggy push`, `git push`, `eggy release`, or `npm publish` unless explicitly requested by the user.
