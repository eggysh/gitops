# Eggy AI Autopilot Instructions (`@eggysh/gitops`)

> **Core Mission:** Keep `@eggysh/gitops` 100% deterministic, zero-runtime-dependency (Node 24 built-ins only), and fail-closed against workflow command injection and untrusted checkout attacks.

## Mandatory Post-Task Base-Branch Sync, Fast Re-Check, & Local Auto-Commit Protocol

1. Run `pnpm verify` (`node scripts/verify-production-readiness.mjs`, `pnpm check`, and `node --test`) and ensure **100% pass** across all unit, security, and syntax checks.
2. Always sync/pull from the base branch first — prioritizing remote `origin/dev` (falling back to local `dev` only when offline).
3. If any merge conflicts (`<<<<<<< / ======= / >>>>>>>`) occur, resolve them immediately and semantically (preserving both upstream `origin/dev` changes and the task branch's intent).
4. Re-check **only the uncommitted / newly affected changes** (`eggy commit --check` & targeted unit/security checks) so verification stays fast and passes **100%**.
5. Auto-commit locally on the active work branch via `eggy commit` (following the task's scope when applicable or omitting scope when unscoped/unrelated). Never run `eggy push`, `git push`, `eggy release`, or `npm publish` unless explicitly requested by the user.
