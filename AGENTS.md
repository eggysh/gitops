# AGENTS.md

Instructions for AI coding agents working in **@eggysh/gitops** (the unified, zero-runtime-dependency Node 24 GitHub Marketplace Action **Eggy GitOps**).

Mandatory specifications referenced by this repository:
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
3. **Never require untrusted code checkout & always fail closed.** Verify `pnpm verify` passes cleanly; do not commit, tag, or push unless explicitly requested by the user.
