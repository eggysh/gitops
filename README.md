# Eggysh GitOps (`@eggysh/gitops`)

Unified, zero-runtime-dependency **Node 24** GitHub Marketplace Action implementing automated GitFlow branch governance, **3-Tier Zero-Sync-Commit** monotonic SemVer releases, and **Zero-PAT OIDC Verified GitHub App token minting & post-job revocation** (`uses: eggysh/gitops@<40-char-sha>`).

## Highlights

- **Zero Runtime Dependencies**: Runs directly on Node 24 built-ins (`action/*.mjs`, `<100 KB` tarball, zero `node_modules` supply-chain risk).
- **Single-Step OIDC Token Exchange & Cloud-Signed Annotated Tags**: Mints short-lived, single-repository Verified GitHub App installation tokens via `https://api.eggy.sh` (revoked automatically in `runs.post`) and requests cloud-signed Ed25519 `SSHSIG` annotated SemVer & floating tags (`@eggyshbot` via `POST /api/tag-sign`, or optional `ssh-signing-key` input) so GitHub renders green `Verified` badges on both `/releases` and `/tags` with zero local user GPG keys.
- **Automated Marketplace Release & SLSA Attestation**: Listed on [GitHub Marketplace](https://github.com/marketplace/actions/eggysh-gitops); `.github/workflows/release.yml` automatically validates `action.yml`, publishes cloud-signed `vX.Y.Z` + floating `vX.Y` / `vX` tags, attaches SLSA-attested release archives, and outputs a 1-click Marketplace version-picker sync link.
- **3-Tier Zero-Sync-Commit & Bot-Only Dependabot Pool**: Keeps `dev` and `main` at zero diff without synthetic merge commits, cascade-replays open work PRs, auto-retargets Dependabot Security PRs onto `chore/dependabot` (only when `.github/eggy.json` sets `dependabotMode: "branch-pool"` and the pool branch exists; otherwise they fall back to `dev`), parks major bumps as Drafts, and enforces bot-aware `devQueueLock`.
- **Self-Hosted GHES Support (`trusted-api-host`)**: Private IP literals, `.internal`/`.local` hostnames, and known DNS-rebinding service suffixes are rejected by default for `GITHUB_API_URL`, `GITHUB_GRAPHQL_URL`, and `GITHUB_SERVER_URL` (checks validate URL hostnames and IP literals directly and do not resolve arbitrary DNS answers). For self-hosted GitHub Enterprise Server deployments on private IP literals or internal hostnames, pass the exact hostname or IP literal via the optional `trusted-api-host` input (e.g. `trusted-api-host: github.internal`); it is persisted via job state so post-job OIDC token revocation works identically.

## Documentation

- [Eggy Documentation (`docs.eggy.sh`)](https://docs.eggy.sh) — Interactive 3-pane documentation UI across all stages (`docs.eggy.sh`, `docs-stg.eggy.sh`, `docs-hot.eggy.sh`, `docs-dev.eggy.sh`).
- [Eggy GitOps Marketplace Action Guide](https://docs.eggy.sh/guides/gitops)
- [3-Tier Zero-Sync-Commit GitFlow](https://docs.eggy.sh/guides/gitflow)
- [Zero-PAT OIDC Security & Cloud Tag Signing](https://docs.eggy.sh/guides/security-oidc)
- [4-Stage Distribution](https://docs.eggy.sh/guides/distribution)

## Verification

```sh
pnpm verify
```
