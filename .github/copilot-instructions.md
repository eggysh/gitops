# GitHub Copilot Instructions — `@eggysh/gitops`

This repository implements **Eggy GitOps** (`@eggysh/gitops`), the unified zero-runtime-dependency Node 24 GitHub Marketplace Action (`uses: eggysh/gitops@<40-char-sha>`).

Always follow `AGENTS.md`, `eggy/GITFLOW_STRICT.md`, `eggy/PRODUCTION_READINESS.md`, and `eggy/AI_AUTOPILOT.md`. Every single time you finish executing **any** user prompt that changes files (`git status --porcelain` non-empty) and passes 100% of checks (`pnpm verify`), sync from `origin/dev` first, resolve any conflicts semantically, fast re-check uncommitted files, and auto-commit locally before ending your reply via `eggy commit --check` (or `npx --yes @eggysh/cli commit --check` — `1 completed prompt = 1 new local commit`, never push/tag/release unless explicitly requested).
