# Eggysh GitOps (`@eggysh/gitops`)

Eggy GitHub Action to automate workflows, branch rules, software releases, and repository security.

*Zero-configuration GitHub Action for automated branch governance, Pull Request validation, short-lived Zero-PAT OIDC tokens, Cloud-Signed Verified SemVer releases, and clean `main` to `dev` branch alignment.*

## Quick Start

Add `eggysh/gitops` to your GitHub Actions workflow (pinned to a 40-character commit SHA or release tag) with least-privilege permissions:

```yaml
permissions:
  contents: read
  id-token: write

jobs:
  gitops:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - id: gitops
        uses: eggysh/gitops@587828086e617cb3d7e6e7f704deca8ca405d4ab # v0.3.0
        with:
          mode: "auto"
          use-oidc: "auto"
```

By default, `eggysh/gitops` automatically detects the current GitHub event, reads `.github/eggy.json` when present, and revokes any minted short-lived token automatically when the job finishes.

## What It Automates

- **Issue & Branch Automation**: Validates Conventional Commit Issue titles and automatically creates 1:1 linked working branches (`<type>/<slug>`) from `dev`.
- **Pull Request & Branch Rule Checks**: Enforces target-branch rules (`<type>/*` -> `dev`, `release/v*` and `hotfix/v*` -> `main`), Conventional Commit PR titles, 1:1 Issue-to-PR linkage, and trusted dependency bot rules without checking out untrusted fork code.
- **Zero-PAT Short-Lived OIDC Tokens**: Exchanges GitHub Actions OIDC identity tokens with `https://api.eggy.sh` for single-repository GitHub App installation tokens — eliminating long-lived Personal Access Tokens (PATs) — and revokes them automatically after every job.
- **Verified Releases & Cloud-Signed Tags**: Publishes monotonic SemVer 2.0 GitHub Releases with auto-generated release notes and **100% Cloud-Signed Annotated Tags** (`vX.Y.Z` plus floating `vX.Y` and `vX` tags displaying green `Verified` badges on GitHub with zero local GPG setup).
- **Clean Post-Release Branch Sync**: Automatically aligns `dev` and open Pull Requests after every production release on `main` without polluting commit history with manual sync commits.

## Execution Modes (`mode` Input)

| Mode | When to Use |
| :--- | :--- |
| **`auto`** *(default)* | Automatically detects the GitHub event (`issues`, `pull_request`, `issue_comment`, or `push`) and runs the matching workflow step. |
| **`token`** | Mints a short-lived, masked GitHub App token (`steps.<id>.outputs.token`) for downstream workflow steps and revokes it automatically after the job. |
| **`issue`** | Validates Issue titles and creates the linked working branch from `dev-branch`. |
| **`pr-validate`** | Validates Pull Request branch rules, titles, linked Issues, and bot rules safely. |
| **`pr-merge`** | Verifies required checks, merges approved Pull Requests using the required merge strategy, and aligns branches. |
| **`pr-close`** | Cleans up merged remote branches and updates linked Issues when Pull Requests close. |
| **`release`** | Publishes Cloud-Signed SemVer and floating tags, creates the GitHub Release, and syncs `main` back into `dev`. |

## Common Inputs

All inputs are optional and fall back automatically to `.github/eggy.json` or built-in defaults:

| Input | Default | Description |
| :--- | :--- | :--- |
| **`mode`** | `"auto"` | Execution mode (`auto`, `token`, `issue`, `pr-validate`, `pr-merge`, `pr-close`, or `release`). |
| **`use-oidc`** | `"auto"` | Mint a short-lived Verified GitHub App token via Eggy OIDC (`auto`, `true`, or `false`). |
| **`broker-url`** | `"https://api.eggy.sh"` | Eggy OIDC Token Broker origin (`https://api.eggy.sh`). |
| **`github-token`** | `""` | Explicit token override when not using Eggy OIDC (defaults to `GITHUB_TOKEN`). |
| **`main-branch`** | `"main"` | Production release branch. |
| **`dev-branch`** | `"dev"` | Daily integration branch (`development` is also accepted). |
| **`release-branch`** | `"release/v*"` | Staging release branch pattern. |
| **`hotfix-branch`** | `"hotfix"` | Hotfix branch or pattern (`hotfix/v*`, or `none` to disable). |
| **`required-checks`** | `""` | Comma-separated CI check names required to pass before `/release` merges. |
| **`sync-floating-tags`** | `"true"` | Automatically update floating `v<major>` and `v<major>.<minor>` tags on stable releases. |
| **`trusted-api-host`** | `""` | Exact hostname allowlist for self-hosted GitHub Enterprise Server instances. |

For the complete input and output specification, visit [`docs.eggy.sh/guides/gitops`](https://docs.eggy.sh/guides/gitops).

## Key Outputs

| Output | Description |
| :--- | :--- |
| **`mode`** | Resolved execution mode that ran. |
| **`token`** | Masked, short-lived GitHub App installation token (when OIDC is enabled). |
| **`branch`** | Created topic branch name (in `issue` mode). |
| **`version`** | Published SemVer version without `v` prefix (e.g. `1.2.0`). |
| **`tag`** | Published Git tag name (e.g. `v1.2.0`), plus **`major-tag`** (`v1`) and **`minor-tag`** (`v1.2`). |
| **`release-url`** | URL of the published GitHub Release. |

## Verification & Quality Gates

`@eggysh/gitops` ships with **zero npm runtime dependencies** on Node.js 24+ and enforces strict automated quality and security verification before every commit and Pull Request:

```sh
pnpm install
pnpm verify
```

`pnpm verify` executes every mandatory gate with zero tolerance for warnings or untested modules:

- **`pnpm check:security`**: Runs `scripts/verify-security.mjs` and `scripts/verify-production-readiness.mjs` (zero hardcoded secrets/keys, zero Trojan Source BiDi `CVE-2021-42574`, zero tracked credential files, zero `eval`/`new Function`/`shell: true`, zero runtime `"dependencies"`, and 40-char SHA-pinned GitHub Actions).
- **`pnpm check`**: Node 24 ESM syntax check across all `action/*.mjs`, `scripts/*.mjs`, `test/**/*.mjs`, and `eslint.config.mjs` files.
- **`pnpm lint`**: ESLint v10 static analysis with `--max-warnings=0`.
- **`pnpm test`**: Executes 100% `action/*.mjs` module unit tests (`pnpm test:unit` — asserting zero untested `action/*.mjs` files), cross-module loopback HTTP integration tests (`pnpm test:integration`), real Node 24 subprocess E2E tests (`pnpm test:e2e`), and full GitOps regression scenarios (`test/action.test.mjs`).

## Documentation & Support

- [Eggy GitOps Action Guide (`docs.eggy.sh/guides/gitops`)](https://docs.eggy.sh/guides/gitops)
- [GitFlow & Branch Rules Guide (`docs.eggy.sh/guides/gitflow`)](https://docs.eggy.sh/guides/gitflow)
- [Zero-PAT OIDC & Cloud Tag Signing (`docs.eggy.sh/guides/security-oidc`)](https://docs.eggy.sh/guides/security-oidc)
- [Eggy Studio (`eggy.sh`)](https://eggy.sh) · [Full Documentation (`docs.eggy.sh`)](https://docs.eggy.sh)

## License & Trademarks

Copyright (c) 2026 Eggy. Author: [Muhammad Rendra](https://github.com/mnrendra). Licensed under the [MIT License](./LICENSE). See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

GitHub, GitHub Actions, GitHub Marketplace, npm, and all other third-party product names referenced are trademarks of their respective owners. Eggy is an independent platform and is not affiliated with, sponsored by, or endorsed by GitHub, Inc. or any third-party provider.
