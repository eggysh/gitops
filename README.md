# Eggy GitOps (`@eggysh/gitops`)

Unified, zero-runtime-dependency **Node 24** GitHub Marketplace Action implementing automated GitFlow branch governance, **3-Tier Zero-Sync-Commit** monotonic SemVer releases, and **Zero-PAT OIDC Verified GitHub App token minting & post-job revocation** (`uses: eggysh/gitops@<40-char-sha>`).

## Highlights

- **Zero Runtime Dependencies**: Runs directly on Node 24 built-ins (`action/*.mjs`, `<100 KB` tarball, zero `node_modules` supply-chain risk).
- **Single-Step OIDC Token Exchange**: Mints short-lived, single-repository Verified GitHub App installation tokens via `https://api.eggy.sh` and automatically revokes them in `runs.post`.
- **3-Tier Zero-Sync-Commit & Bot-Only Dependabot Pool**: Keeps `dev` and `main` (and `dev -> chore/dependabot`) at zero diff without synthetic merge commits, cascade-replays open work PRs, auto-retargets Dependabot Security PRs onto `chore/dependabot` (only when `.github/eggy.json` sets `dependabotMode: "branch-pool"` and the pool branch exists; otherwise they fall back to `dev`), parks major bumps as Drafts, and enforces bot-aware `devQueueLock`.

## Verification

```sh
pnpm verify
```
