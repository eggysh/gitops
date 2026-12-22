# Zero-Cost Governance, CI, & Distribution Stack — `@eggysh/gitops`

`@eggysh/gitops` runs with **zero npm runtime dependencies** and **no web hosting domain** (distributed strictly as a GitHub Marketplace Action via GitHub Releases & annotated SemVer tags):

| Layer | Selected Provider | Cost / Free-Tier Allowance | Implementation / Config Location |
| --- | --- | --- | --- |
| **GitOps & OIDC Token Broker** | **Eggy (`https://api.eggy.sh`)** | Free for public & solo | `action/oidc.mjs` + `action/post.mjs` + `.github/eggy.json` |
| **AI Code Review** | **CodeRabbit (`coderabbitai`)** | Free Plan | `.coderabbit.yaml` (auto-reviews Ready PRs) |
| **Test Coverage Reporting** | **Codecov (`codecov`)** | Free Plan (OIDC tokenless, non-blocking) | `codecov.yml` + `.github/workflows/ci.yml` |
| **Static Security (SAST)** | **GitHub CodeQL & Dependency Review** | Free for public repos | `.github/workflows/codeql.yml` & `.github/workflows/ci.yml` |
| **Action Distribution** | **GitHub Marketplace Action (`eggysh/gitops`)** | Free | `action.yml` + `.github/workflows/release.yml` (cloud-signed annotated `vX.Y.Z` + floating `vX.Y`/`vX` tags + SLSA attestation) |
