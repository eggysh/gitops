# Zero-Cost GitHub Action QA & OIDC Setup — `@eggysh/gitops`

1. **GitHub CLI Authentication (`$0`):**
   - Run `gh auth login` (or export `GH_TOKEN` / `GITHUB_TOKEN` in CI — never pass tokens via CLI arguments).
2. **Eggy OIDC Token Broker (`https://api.eggy.sh`), CodeRabbit (`Free`), & Codecov (`Free`):**
   - Downstream workflows mint short-lived, single-repository GitHub App tokens via `https://api.eggy.sh` (OIDC `id-token: write`) and revoke them automatically in `runs.post` (`action/post.mjs`).
3. **GitHub Marketplace Action Distribution (`github-action` — No Web Deployment Domain):**
   - `@eggysh/gitops` ships exclusively as a zero-dependency Node 24 GitHub Marketplace Action (`https://github.com/marketplace/actions/eggysh-gitops`, `action.yml` + `action/*.mjs`).
   - `.github/workflows/release.yml` automatically validates `action.yml`, requests cloud-signed annotated SemVer tags (`vX.Y.Z`) and floating tags (`vX.Y`, `vX`) via `api.eggy.sh` (`@eggyshbot` Ed25519 `SSHSIG`, zero local user GPG), publishes the GitHub Release + SLSA-attested archive (`actions/attest`), and emits the 1-click Marketplace version-picker sync link in `$GITHUB_STEP_SUMMARY` (GitHub's web UI checkbox is required only if updating the Marketplace catalog dropdown because GitHub has no public API for that checkbox; floating tags `v0` / `v0.1` and SHA pins update 100% automatically).
