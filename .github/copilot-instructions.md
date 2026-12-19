# GitHub Copilot Instructions — `@eggysh/gitops`

This repository implements **Eggy GitOps** (`@eggysh/gitops`), the unified zero-runtime-dependency Node 24 GitHub Marketplace Action (`uses: eggysh/gitops@<40-char-sha>`).

Always follow `AGENTS.md`, `eggy/GITFLOW_STRICT.md`, `eggy/PRODUCTION_READINESS.md`, and `eggy/AI_AUTOPILOT.md`. After passing 100% of checks (`pnpm verify`), sync from `origin/dev` first, resolve any conflicts semantically, fast re-check uncommitted files (`eggy commit --check`), and auto-commit locally on the task branch via `eggy commit` (never push, tag, or release unless explicitly requested).
