# Contributing Guidelines

Thank you for your interest in contributing to **@eggysh/gitops** (**Eggysh GitOps**)! By participating in this project, you agree to abide by our [Code of Conduct](./CODE_OF_CONDUCT.md). Report security vulnerabilities privately via [SECURITY.md](./SECURITY.md).

## Prerequisites

- **Node.js 24+**
- **pnpm**
- **Git**

This GitHub Marketplace Action intentionally uses **zero npm runtime dependencies**.

## GitOps Workflow (Mandatory)

This repository follows Eggy's automated GitFlow branch and release workflow enforced by [`eggysh/gitops`](https://github.com/eggysh/gitops):

1. **Open an Issue** ([.github/ISSUE_TEMPLATE.md](./.github/ISSUE_TEMPLATE.md)):
   - Work issue: `<type>: <summary>` (e.g., `chore: update md files`, `feat: add cloud tag signer`) — automatically creates `<type>/<slug>` from `dev`.
   - Release issue: `release: v<major>.<minor>.<patch>` (strictly greater than the latest existing release, created via `eggy release`).
2. **Enforce Eggy's 5 Strict Quality Gates & Verify Locally (`pnpm verify`)**:
   - **100% Unit Test Coverage + Integration, UI Component, & E2E Tests:** Maintain 100% unit test coverage across all `action/*.mjs` modules (zero untested code) plus cross-module loopback HTTP integration tests, real Node 24 subprocess E2E tests, and UI component tests (for repositories with UI surfaces).
   - **`README.md` Synchronization:** Always update `README.md` whenever changes affect documented behavior, inputs/outputs, verification commands, or repository users/readers.
   - **ESLint (`--max-warnings=0`):** Zero lint errors and zero warnings via `pnpm lint`.
   - **Zero-Risk Security Check (`pnpm check:security`):** Zero hardcoded secrets/private keys, zero Trojan Source BiDi characters (`CVE-2021-42574`), zero tracked sensitive files, zero dynamic code execution (`eval`/`new Function`/`shell: true`), zero npm runtime `"dependencies"`, and full 40-char SHA action pinning.
   ```sh
   pnpm install
   pnpm verify
   # Runs: pnpm check:security && pnpm check && pnpm lint && pnpm test
   # (also available individually: pnpm test:unit, pnpm test:integration, pnpm test:e2e)
   ```
3. **Open a Pull Request** ([.github/PULL_REQUEST_TEMPLATE.md](./.github/PULL_REQUEST_TEMPLATE.md)):
   - **1 Issue = 1 Branch = 1 PR** with identical title (individual commits inside a task branch may use distinct Conventional Commit messages via `eggy commit`; `issues:` and `commits:` are populated automatically by `eggysh/gitops`, and merging closes the linked Issue and deletes the branch).
   - **Work branch → `dev`**: Squash & Merge (`eggy push`). All non-`fix` tasks (`feat`, `docs`, `refactor`, `perf`, `test`, `chore`, `ci`, `build`, `style`, `revert`, or breaking `!`) MUST branch from `dev` via `eggy task <type> "<summary>"` (never manual `git checkout -b`).
   - **Staging (`release/v*`) & Hotfix (`hotfix/v*`) are strictly `fix/*`-ONLY**: Use `eggy task fix "<bug>" --release` (or `eggy hotfix "<bug>"` for production hotfixes); non-`fix` tasks auto-route to `dev`.
   - **`dev` → `release/v<version>` → `main`**: Cut staging branch `release/v<version>` via `eggy release`, verify CI & reviews, and promote via `eggy production` (or `/production`) so Eggy merges as a GitHub-Verified Merge Commit, mints cloud-signed annotated SemVer + floating (`v0`, `v0.1`) tags via `@eggyshbot`, publishes the SLSA-attested GitHub Release archive, and outputs the 1-click Marketplace version-picker link.

## Maintainer

[Muhammad Rendra](https://github.com/mnrendra)
