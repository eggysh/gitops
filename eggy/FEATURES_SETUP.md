# Zero-Cost GitHub Action QA & OIDC Setup — `@eggysh/gitops`

1. **GitHub CLI Authentication (`$0`):**
   - Run `gh auth login` (or export `GH_TOKEN` / `GITHUB_TOKEN` in CI — never pass tokens via CLI arguments).
2. **Eggy OIDC Token Broker (`https://api.eggy.sh`), CodeRabbit (`Free`), & Codecov (`Free`):**
   - Downstream workflows mint short-lived, single-repository GitHub App tokens via `https://api.eggy.sh` (OIDC `id-token: write`) and revoke them automatically in `runs.post` (`action/post.mjs`).
3. **GitHub Marketplace Action Distribution (`github-action` — No Web Deployment Domain):**
   - `@eggysh/gitops` ships exclusively as a zero-dependency Node 24 GitHub Action (`action.yml` + `action/*.mjs`) via GitHub-verified cloud SemVer release tags (`vX.Y.Z`) and floating tags (`vX.Y`, `vX`) in `.github/workflows/release.yml`.
