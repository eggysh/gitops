# GitHub Copilot Instructions — `@eggysh/gitops`

Thin pointer to [`AGENTS.md`](../AGENTS.md). Load domain specs on demand:
- [`eggy/LEGAL_COMPLIANCE.md`](../eggy/LEGAL_COMPLIANCE.md) — Mandatory 12-Pillar Pre-Execution Legal Gate (STOP & ask first on any legal/IP/privacy/billing boundary).
- [`eggy/COPYRIGHT_AND_AUTHOR.md`](../eggy/COPYRIGHT_AND_AUTHOR.md) — `Copyright (c) 2026 Eggy`, `Author: Muhammad Rendra (https://github.com/mnrendra)`, `@license MIT`, zero exposed emails.
- [`eggy/EGGYSH_LATEST_VERSION_POLICY.md`](../eggy/EGGYSH_LATEST_VERSION_POLICY.md) — Immediate latest-version pin for `eggysh/*` 40-char SHAs & `@eggysh/*` with Dependabot cooldown exemptions.
- [`eggy/GITFLOW_STRICT.md`](../eggy/GITFLOW_STRICT.md) & [`eggy/AI_AUTOPILOT.md`](../eggy/AI_AUTOPILOT.md) — Governed `eggy task` branches (`release/*` & `hotfix/v*` accept `fix/*` only), 5 Smart Engineering & Security Rules (real behavioral tests, public-contract-only `README.md` updates, Two-Speed `pnpm verify:fast` / `pnpm verify`), and per-prompt local `eggy commit --check` without pushing unless requested.
- [`eggy/PRODUCTION_READINESS.md`](../eggy/PRODUCTION_READINESS.md) & [`eggy/SECRET_ENV_POLICY.md`](../eggy/SECRET_ENV_POLICY.md) — Zero runtime dependencies, 40-char Action SHAs, `::add-mask::` secret hygiene, and fail-closed private secret storage.
