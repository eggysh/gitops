# Eggy GitOps (`@eggysh/gitops`)

Unified, zero-runtime-dependency **Node 24** GitHub Marketplace Action implementing automated GitFlow branch governance, **3-Tier Zero-Sync-Commit** monotonic SemVer releases, and **Zero-PAT OIDC Verified GitHub App token minting & post-job revocation** (`uses: eggysh/gitops@<40-char-sha>`).

## Highlights

- **Zero Runtime Dependencies**: Runs directly on Node 24 built-ins (`action/*.mjs`, `<100 KB` tarball, zero `node_modules` supply-chain risk).
- **Single-Step OIDC Token Exchange**: Mints short-lived, single-repository Verified GitHub App installation tokens via `https://api.eggy.sh` and automatically revokes them in `runs.post`.
- **3-Tier Zero-Sync-Commit & Cascade Replay**: Keeps `dev` and `main` at zero diff after every production release or emergency hotfix without synthetic merge commits, and automatically cascade-replays open work PRs.

## Verification

```sh
pnpm verify
```
