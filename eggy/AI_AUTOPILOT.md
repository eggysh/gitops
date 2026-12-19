# Eggy AI Autopilot Instructions (`@eggysh/gitops`)

> **Core Mission:** Keep `@eggysh/gitops` 100% deterministic, zero-runtime-dependency (Node 24 built-ins only), and fail-closed against workflow command injection and untrusted checkout attacks.

## Mandatory Per-Prompt Base-Branch Sync, Fast Re-Check, & Local Auto-Commit Protocol (`1 Prompt Completed = 1 New Commit`)

1. Every single time you finish executing **any** user prompt, check `git status --porcelain`. If zero files changed (pure Q&A / analysis), no commit is needed.
2. Whenever 1 or more files changed, run `pnpm verify` (`node scripts/verify-production-readiness.mjs`, `pnpm check`, and `node --test`) and ensure **100% pass** across all unit, security, and syntax checks.
3. Always sync/pull from the base branch first — prioritizing remote `origin/dev` (falling back to local `dev` only when offline).
4. If any merge conflicts (`<<<<<<< / ======= / >>>>>>>`) occur, resolve them immediately and semantically (preserving both upstream `origin/dev` changes and the task branch's intent).
5. Re-check **only the uncommitted / newly affected changes** (`eggy commit --check` & targeted unit/security checks) so verification stays fast and passes **100%**.
6. Before ending your reply, auto-commit locally on the active work branch via `eggy commit --check` (or `npx --yes @eggysh/cli commit --check` if `eggy` is not globally in `PATH`) — **1 completed prompt = 1 new local commit**. Never run `eggy push`, `git push`, `eggy release`, or `npm publish` unless explicitly requested by the user.
