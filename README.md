# Eggysh GitOps (`@eggysh/gitops`)

Unified, zero-runtime-dependency **Node 24** GitHub Marketplace Action implementing strict Eggy GitFlow branch governance, **3-Tier Zero-Sync-Commit** monotonic SemVer releases, **100% Cloud-Signed Annotated Tags (`@eggyshbot` Ed25519 `SSHSIG`)**, and **Zero-PAT OIDC Verified GitHub App token minting & post-job revocation** (`uses: eggysh/gitops@<40-char-sha>`).

## Highlights

- **Zero Runtime Dependencies**: Executes directly on Node 24 built-ins (`action/main.mjs`, `action/post.mjs`, `action/cloud-tag-signer.mjs`, `action/github.mjs`, `action/handlers.mjs`, `action/oidc.mjs` — `<100 KB`, zero `node_modules` supply-chain surface).
- **Single-Step Zero-PAT OIDC Token Exchange & Auto-Revocation**: Exchanges GitHub Actions OIDC JWTs via `POST https://api.eggy.sh/api/token` for short-lived, single-repository Verified GitHub App installation tokens and automatically revokes them in `runs.post` (`action/post.mjs`).
- **100% Cloud-Signed Annotated Tags & Automated Marketplace Releases**: Requests cloud-signed annotated SemVer (`vX.Y.Z`) and floating (`vX.Y`, `vX`) tags via OIDC `POST /api/tag-sign` (`@eggyshbot` Ed25519 `SSHSIG` over Git Smart-HTTP `git-receive-pack`) so GitHub displays green `Verified` badges on both `/releases` and `/tags` with zero local GPG keys, and automatically publishes GitHub Releases & Marketplace Action updates with auto-generated release notes.
- **3-Tier Zero-Sync-Commit Back-Sync & Cascade PR Replay**:
  - **Tier 1**: Atomic Fast-Forward (`main -> dev`) when `dev` has zero unshipped commits (`SHA(dev) === SHA(main)`).
  - **Tier 2**: Verified linear tree replay of unique `dev` commits onto `main` + cascade replay of open work PRs with zero synthetic `chore: sync` merge commits.
  - **Tier 3**: Fail-closed conflict resolution PR on true line-level conflicts.
- **Bot-Only Dependabot Pool (`chore/dependabot`) & Security PR Retargeting**: Auto-retargets Dependabot Security PRs onto `chore/dependabot` (when `.github/eggy.json` configures `dependabotMode: "branch-pool"` and the pool branch exists), auto-squashes passing minor/patch bumps, parks major bumps as Drafts, and enforces bot-aware `devQueueLock`.
- **Self-Hosted GHES Support (`trusted-api-host`)**: Rejects private IP literals, `.internal`/`.local` hostnames, and known DNS-rebinding suffixes by default on `GITHUB_API_URL`, `GITHUB_GRAPHQL_URL`, and `GITHUB_SERVER_URL`. For self-hosted GitHub Enterprise Server instances on private hosts, pass the exact hostname or IP literal via `trusted-api-host` (persisted via job state so post-job OIDC revocation works identically).

## Supported Execution Modes (`mode` Input)

| Mode | Trigger / Purpose |
| :--- | :--- |
| **`auto`** *(default)* | Automatically dispatches based on `GITHUB_EVENT_NAME` (`issues`, `pull_request`, `issue_comment`, `push`) |
| **`issue`** | Enforces Conventional Commit Issue titles and provisions 1:1 linked topic branches (`<type>/<slug>`) |
| **`pr`** | Enforces 1:1 Issue-Branch-PR parity, standardized `issues:` / `commits:` PR body, `devQueueLock`, and Dependabot pool rules |
| **`release`** | Handles `/release` / `/production` promotion commands, monotonic SemVer calculation, and verified `release/v*` / `hotfix/v*` -> `main` merge commits |
| **`post-release`** | Publishes cloud-signed annotated `vX.Y.Z` + floating `vX.Y` / `vX` tags, GitHub Release notes, and triggers 3-Tier `main -> dev` alignment |
| **`sync-dev`** | Standalone 3-Tier Zero-Sync-Commit `main -> dev` alignment and open-PR cascade replay |
| **`revoke`** | Explicit revocation of a minted OIDC installation token |

## Minimal Caller Workflow Example

Always pin `eggysh/gitops` to a full 40-character commit SHA with `# vX.Y.Z`:

```yaml
permissions:
  id-token: write
  contents: read

jobs:
  gitops:
    runs-on: ubuntu-latest
    steps:
      - uses: eggysh/gitops@<40-char-commit-sha> # v0.2.0
        with:
          mode: auto
          eggy-api-url: https://api.eggy.sh
```

See reusable templates under [`templates/`](./templates) and the full 24-input / 11-output specification at [`docs.eggy.sh/guides/gitops`](https://docs.eggy.sh/guides/gitops).

## Documentation

- [Eggy Documentation (`docs.eggy.sh`)](https://docs.eggy.sh) — 5-stage 3-pane documentation UI (`docs.eggy.sh`, `docs-stg.eggy.sh`, `docs-hot.eggy.sh`, `docs-dev.eggy.sh`, `http://localhost:3002`).
- [Eggy GitOps Marketplace Action Guide](https://docs.eggy.sh/guides/gitops)
- [3-Tier Zero-Sync-Commit GitFlow](https://docs.eggy.sh/guides/gitflow)
- [Zero-PAT OIDC Security & Cloud Tag Signing](https://docs.eggy.sh/guides/security-oidc)
- [4-Stage Distribution](https://docs.eggy.sh/guides/distribution)

## Verification

```sh
pnpm verify
```

## License

[MIT](./LICENSE)
