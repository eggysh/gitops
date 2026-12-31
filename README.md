# Eggysh GitOps (`eggysh/gitops`)

Automate workflows, branch rules, software releases, and repository security.

*Zero-runtime-dependency Node.js 24 (`runs.using: "node24"`) GitHub Marketplace Action for 3-Tier Zero-Sync-Commit GitFlow, zero-checkout Pull Request & Dependabot pool governance, short-lived Zero-PAT OIDC tokens with automatic post-job revocation, and 100% Cloud-Signed Verified SemVer releases.*

## Quick Start

Pin `eggysh/gitops` to the **immutable 40-character commit SHA** of the latest stable release (never mutable tags or branch refs) with top-level least-privilege `permissions:` and explicit `timeout-minutes:`:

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
        uses: eggysh/gitops@a9af374888f36c26d101409d7e481c197dab7cdc # v0.5.7
        with:
          mode: "auto"
          use-oidc: "auto"
```

By default, `eggysh/gitops` detects the active GitHub event, loads `.github/eggy.json` via the GitHub Contents API (including a clamped pre-first-release `dev`/`development` fallback when 0 tags exist, enforced under a 16 KiB size cap), cleanly skips duplicate execution (`skipped: "gitops-mode-app"`) in `auto` mode when `.github/eggy.json` sets `"gitopsMode": "app"`, and always revokes OIDC-minted tokens in `action/post.mjs` (`post-if: always()`) via `DELETE /installation/token`.

## What It Automates

- **1:1 Issue & Branch Automation (`issue`)**: Validates maintainer `author_association` (`OWNER,MEMBER,COLLABORATOR` by default) and Conventional Commit Issue titles (`12` canonical types: `feat`, `fix`, `security`, `perf`, `refactor`, `docs`, `build`, `ci`, `chore`, `test`, `style`, `revert`, optional scope, and `!` breaking changes mapped to `<type>-breaking/<slug>`). Provisions 1:1 linked working branches from `dev`, and honors `eggy-task-base` on active `release/v*` or `hotfix/v*` branches strictly for non-breaking `fix` Issues only.
- **Zero-Checkout Pull Request & Dependabot Pool Governance (`pr-validate`)**: Enforces the target-branch matrix without checking out untrusted fork code (`<type>/*` and `<type>-breaking/*` -> `dev`; strict non-breaking `fix/*`-only -> `release/v*` and `hotfix/v*`; `release/v*` and `hotfix/v*` -> `main` under Default Release Freeze). Validates Conventional Commit PR titles, 1:1 Issue-to-PR linkage, `devQueueLock` guards, and Dependabot pool policies (`branch-pool` on `chore/dependabot`, `draft-pool`, or `auto-merge`), including zero-cooldown fast-tracking for pure official `eggysh/*` and `@eggysh/*` stable updates.
- **Slash-Command Release & Promotion Merging (`pr-merge`)**: Handles `/release` and `/production` comments from authorized maintainers on same-repository release/hotfix Pull Requests targeting `main-branch` (verifying `required-checks` and merging exclusively via Signed Merge Commit), and handles `/sync-dev` comments on same-repository `main-branch` or `chore/sync-*` back-sync Pull Requests targeting `dev-branch` via 3-Tier Zero-Sync-Commit alignment.
- **Zero-PAT OIDC Token Exchange & Post-Job Revocation (`token` & `use-oidc`)**: Exchanges GitHub Actions OIDC JWTs at `https://api.eggy.sh/token` for single-repository GitHub App installation tokens, masks multi-line secrets/JWTs via `::add-mask::`, enforces SSRF / DNS-rebinding / private-IP guards with `redirect: "error"` and `AbortSignal.timeout(...)`, and revokes minted tokens automatically when the job finishes.
- **100% Cloud-Signed Verified Releases & 3-Tier Zero-Sync-Commit Alignment (`release` & `pr-close`)**: Publishes monotonic SemVer 2.0 GitHub Releases and **Cloud-Signed Annotated Tags** (`vX.Y.Z` plus floating `vX.Y` and `vX` tags) via OIDC `POST /api/tag-sign` (`@eggyshbot` Ed25519 OpenSSH `SSHSIG` over Git Smart-HTTP `git-receive-pack`, or optional `ssh-signing-key` with `tagger-name: "Eggy Bot"`), runs 3-Tier Zero-Sync-Commit `main -> dev` alignment (`dev-sync-status`), and cleans up merged remote branches and linked Issues on PR close (`pr-close`).
- **Private GitHub Free & Unprotected Repository Compatibility (Persistent Upgrade Warnings)**: Allows PR validation, `/release` & `/production` merges, and release tagging to proceed even when GitHub Branch/Tag Rulesets or Draft PRs are blocked on GitHub Free private repositories, while emitting prominent `::warning::` annotations, `$GITHUB_STEP_SUMMARY` callouts, and PR warning notices on every run urging the owner to upgrade to GitHub Pro/Team (or enable `$0` free Rulesets on public repos) — while still enforcing 100% of Eggy's software branch-matrix, 1:1 Issue linkage, and `required-checks` gates.

## Execution Modes (`mode` Input)

| Mode | Trigger / When to Use | Behavior |
| :--- | :--- | :--- |
| **`auto`** *(default)* | Any supported GitHub event | Automatically inspects `GITHUB_EVENT_NAME` and routes `issues` -> `issue`, open/updated `pull_request` / `pull_request_target` -> `pr-validate`, closed `pull_request` / `pull_request_target` -> `pr-close`, `issue_comment` -> `pr-merge`, and `push` -> `release`. |
| **`token`** | Downstream / composite jobs | Mints a masked, single-repository GitHub App installation token (`steps.<id>.outputs.token`) via Eggy OIDC and revokes it automatically in `post`. |
| **`issue`** | `issues` events | Validates Issue author association and Conventional Commit title, then provisions the 1:1 linked working branch from `dev-branch` (or non-breaking `fix/*` on `release/v*` / `hotfix/v*`). |
| **`pr-validate`** | `pull_request` / `pull_request_target` | Enforces branch matrix rules, Conventional Commit PR titles, 1:1 Issue linkage, and trusted bot/Dependabot pool policies without checking out untrusted code. |
| **`pr-merge`** | `/release`, `/production`, or `/sync-dev` comments | Verifies `required-checks`, merges approved Pull Requests via the ruleset-required merge method, updates release metadata, and aligns branches. |
| **`pr-close`** | Closed `pull_request` / `pull_request_target` | Cleans up merged remote branches, closes linked Issues, and refreshes pool status when Pull Requests close. |
| **`release`** | `push` to `main-branch` | Publishes Cloud-Signed SemVer (`vX.Y.Z`) and floating (`vX.Y`, `vX`) tags, creates the GitHub Release, and runs 3-Tier Zero-Sync-Commit `main -> dev` alignment. |

## Complete Action Inputs Reference (26 Inputs)

All inputs are optional and automatically inherit defaults from `.github/eggy.json` or built-in Eggy standards when omitted:

| Input | Default | Description |
| :--- | :--- | :--- |
| **`mode`** | `"auto"` | Execution mode (`auto`, `token`, `issue`, `pr-validate`, `pr-merge`, `pr-close`, or `release`). |
| **`use-oidc`** | `"auto"` | Mint a short-lived single-repo Verified GitHub App token via OIDC Broker (`auto`, `true`, or `false`). |
| **`broker-url`** | `"https://api.eggy.sh"` | Origin of the Eggy OIDC Token Broker (HTTPS origin only — no path, query, or fragment). |
| **`audience`** | `""` *(broker origin)* | OIDC audience requested from GitHub; must equal the broker's `OIDC_AUDIENCE`. |
| **`revoke`** | `"true"` | Automatically revoke any OIDC-minted installation token when the job completes (`true` or `false`). |
| **`github-token`** | `""` | Explicit GitHub token override when OIDC is disabled or unavailable (falls back to `GITHUB_TOKEN`). |
| **`trusted-api-host`** | `""` | Exact hostname allowlist (e.g. `github.internal`) for self-hosted GitHub Enterprise Server API/GraphQL/Server endpoints. |
| **`main-branch`** | `""` *(`.github/eggy.json` or `"main"`)* | Production branch into which release PRs merge via `release: v<version>`. |
| **`dev-branch`** | `""` *(`.github/eggy.json` or `"dev"`)* | Integration branch from which issue branches are created and into which work PRs squash-merge (`development` is also accepted as an alias). |
| **`release-branch`** | `""` *(`.github/eggy.json` or `"release/v*"`)* | Versioned staging release branch pattern. |
| **`hotfix-branch`** | `""` *(`.github/eggy.json` or `"hotfix"`)* | Hotfix target branch or pattern such as `hotfix/v*` (set to `none` to disable). |
| **`main-allowed-sources`** | `""` *(`.github/eggy.json` or `"hotfix"`)* | Comma-separated same-repo exact branches allowed to open Pull Requests into `main-branch`. |
| **`main-allowed-prefixes`** | `""` *(`.github/eggy.json` or `"release/,hotfix/"`)* | Comma-separated same-repo branch prefixes allowed to open Pull Requests into `main-branch`. |
| **`dev-allowed-sources`** | `""` *(`.github/eggy.json` or `"main"`)* | Comma-separated exact same-repo branches allowed to open special-case Pull Requests into `dev-branch` (`none` to disable). |
| **`dev-allowed-prefixes`** | `""` *(`<type>/`, `<type>-breaking/`)* | Comma-separated source branch prefixes allowed to open work Pull Requests into `dev-branch`. |
| **`hotfix-allowed-prefixes`** | `""` *(`.github/eggy.json` or `"fix/"`)* | Comma-separated source branch prefixes allowed to open Pull Requests into `hotfix-branch` (non-breaking `fix/` only). |
| **`dev-allowed-bots`** | `""` *(`dependabot[bot]:dependabot/,renovate[bot]:renovate/,step-security-bot[bot]:stepsecurity/`)* | Comma-separated trusted GitHub Bot rules (`bot-login:branch-prefix/` or `branch-prefix/`) allowed into `dev-branch` (`none` to disable). |
| **`branch-matrix`** | `""` | Optional JSON object overriding or adding custom target-branch rules. |
| **`allowed-types`** | `""` *(12 canonical types)* | Comma-separated Conventional Commit types allowed for work Issues and PRs (`feat,fix,security,perf,refactor,docs,build,ci,chore,test,style,revert`). |
| **`sync-floating-tags`** | `""` *(`.github/eggy.json` or `"true"`)* | Automatically create/update floating `v<major>` and `v<major>.<minor>` tags on stable releases (`true` or `false`). |
| **`branch-author-associations`** | `""` *(`"OWNER,MEMBER,COLLABORATOR"`)* | Comma-separated `author_association` values allowed to auto-create repository branches on Issue creation, or `ALL`. |
| **`required-checks`** | `""` | Comma-separated CI check-run or commit-status names required to succeed before `/release` merges. |
| **`timeout-ms`** | `"15000"` | HTTP request timeout in milliseconds (`1000`–`120000`). |
| **`ssh-signing-key`** | `""` | Optional Ed25519 SSH/PKCS#8 private key (masked line-by-line in logs) for direct cloud-signed annotated Git tags when not using Eggy OIDC `/api/tag-sign`. |
| **`tagger-name`** | `"Eggy Bot"` | Optional Git tagger display name when using `ssh-signing-key`. |
| **`tagger-email`** | `""` | Required when `ssh-signing-key` is supplied (unless `EGGY_TAG_SIGNER_EMAIL` is set in the environment): verified GitHub email matching the SSH signing key account. |

## Complete Action Outputs Reference (13 Outputs)

| Output | Available In | Description |
| :--- | :--- | :--- |
| **`mode`** | All modes | Resolved execution mode that ran. |
| **`token`** | `token` / OIDC enabled | Short-lived GitHub App installation access token when minted via OIDC (masked in logs). |
| **`expires-at`** | `token` / OIDC enabled | ISO 8601 expiration timestamp of the OIDC-minted token. |
| **`repository`** | `token` / OIDC enabled | Repository (`owner/repo`) the OIDC-minted token is scoped to. |
| **`branch`** | `issue` | Branch name provisioned from `dev-branch`. |
| **`version`** | `release`, `pr-merge` | Published SemVer version without the `v` prefix (e.g. `1.2.0`). |
| **`tag`** | `release`, `pr-merge` | Published Git tag name (e.g. `v1.2.0`). |
| **`major-tag`** | `release` | Floating major tag updated on stable releases when `sync-floating-tags` is enabled (e.g. `v1` or `v0`). |
| **`minor-tag`** | `release` | Floating minor tag updated on stable releases when `sync-floating-tags` is enabled (e.g. `v1.2` or `v0.2`). |
| **`release-url`** | `release` | HTML URL of the created GitHub Release. |
| **`merged-sha`** | `pr-merge` | Merge commit SHA created on `main-branch` (for `/release` or `/production`), or the synchronized `dev-branch` SHA (for `/sync-dev`). |
| **`skipped`** | All modes | Set to `"true"` (or `"gitops-mode-app"`) when the event was intentionally skipped without performing mutations. |
| **`dev-sync-status`** | `release`, `pr-merge` | Result status of the 3-Tier Zero-Sync-Commit `main -> dev` synchronization. |

## Templates & Repository Layout

- **`action/`**: 7 zero-dependency Node.js 24 ESM modules (`main.mjs`, `post.mjs`, `handlers.mjs`, `gitops.mjs`, `github.mjs`, `oidc.mjs`, `cloud-tag-signer.mjs`).
- **`templates/workflows/`**: Ready-to-copy pinned caller workflows ([`issue.yml`](./templates/workflows/issue.yml), [`pr.yml`](./templates/workflows/pr.yml), [`release.yml`](./templates/workflows/release.yml)).
- **`templates/`**: Canonical governance configuration and Issue/PR templates ([`eggy.json`](./templates/eggy.json), [`eggy-token-policy.json`](./templates/eggy-token-policy.json), [`ISSUE_TEMPLATE.md`](./templates/ISSUE_TEMPLATE.md), [`PULL_REQUEST_TEMPLATE.md`](./templates/PULL_REQUEST_TEMPLATE.md)).

## Verification & Quality Gates

`@eggysh/gitops` ships with **zero npm runtime dependencies** on Node.js 24+ and enforces strict automated quality and security verification before every commit and Pull Request:

```sh
pnpm install
pnpm verify
```

`pnpm verify` executes every mandatory gate with zero tolerance for warnings or untested modules:

- **`pnpm check:security`**: Runs `scripts/verify-security.mjs` and `scripts/verify-production-readiness.mjs` (zero hardcoded secrets/keys, zero Trojan Source BiDi `CVE-2021-42574`, zero tracked credential files, zero `eval`/`new Function`/`shell: true`, zero runtime `"dependencies"`, and 40-char SHA-pinned GitHub Actions).
- **`pnpm check:sync`**: Runs `scripts/verify-ssot-sync.mjs` to enforce `@eggy-ssot-synced` header markers, shared GitOps exports, `REVIEWER_PROVIDERS`, and trusted bot login parity with `@eggysh/core` (`pnpm verify:fast` runs fast targeted checks locally).
- **`pnpm check`**: Node.js 24 ESM syntax check across all `action/*.mjs`, `scripts/*.mjs`, `test/**/*.mjs`, and `eslint.config.mjs` files.
- **`pnpm lint`**: ESLint v10 static analysis with `--max-warnings=0`.
- **`pnpm test`**: Executes 100% `action/*.mjs` module unit tests (`pnpm test:unit` — asserting zero untested `action/*.mjs` files), cross-module loopback HTTP integration tests (`pnpm test:integration`), real Node.js 24 subprocess E2E tests (`pnpm test:e2e`), and full GitOps regression scenarios (`test/action.test.mjs`).

## Documentation & Support

- [Eggy GitOps Action Guide (`docs.eggy.sh/guides/gitops`)](https://docs.eggy.sh/guides/gitops)
- [GitFlow & Branch Rules Guide (`docs.eggy.sh/guides/gitflow`)](https://docs.eggy.sh/guides/gitflow)
- [Zero-PAT OIDC & Cloud Tag Signing (`docs.eggy.sh/guides/security-oidc`)](https://docs.eggy.sh/guides/security-oidc)
- [Support](./SUPPORT.md) · [Security Policy](./SECURITY.md) · [Contributing](./CONTRIBUTING.md)
- [Full Documentation (`docs.eggy.sh`)](https://docs.eggy.sh)
- [Eggy Studio (`eggy.sh`)](https://eggy.sh)

## License & Trademarks

Copyright (c) 2026 [Eggy](https://eggy.sh).  
Author: [Muhammad Rendra](https://github.com/mnrendra).  
Licensed under the [MIT License](./LICENSE).  
See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

GitHub, GitHub Actions, GitHub Marketplace, npm, and all other third-party product names referenced are trademarks of their respective owners.  
Eggy is an independent platform and is not affiliated with, sponsored by, or endorsed by GitHub, Inc. or any third-party provider.
