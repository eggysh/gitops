# Eggysh GitOps Technical Code Invariants (`.coderabbit/CODE_INVARIANTS.md`)

Copyright (c) 2026 Eggy. Author: [Muhammad Rendra](https://github.com/mnrendra).

1. **Zero Runtime Dependencies (Node 24 Built-Ins Only):** `@eggysh/gitops` declares zero npm runtime `"dependencies"`. Keep `action/*.mjs` strictly on Node 24 built-ins, mask secrets with `::add-mask::`, escape workflow command delimiters (`%`, `\r`, `\n`), and enforce `redirect: "error"` + `AbortSignal.timeout(...)` on every `fetch`.
2. **Fail-Closed Simplicity Over Multi-Step Rollbacks (`Authority(HEAD) <= Authority(merge-base)`):** Never disable repository-wide Branch Rulesets (`enforcement: "disabled"`), never invent sidecar journals or rollback state machines, and always prefer a 5–15 line preflight fail-closed check or a single atomic primitive (`updateRefs(beforeOid)` / CAS `git-receive-pack`).
3. **100% Cloud-Signed Annotated Release Tags (`api.eggy.sh`):** Release tags (`vX.Y.Z`, `vX.Y`, `vX`) are signed via Ed25519 `SSHSIG` (`POST /api/tag-sign` over OIDC or direct Smart-HTTP). Official Eggy OIDC releases fail closed rather than silently degrading to unsigned lightweight tags.
4. **Fail-Closed Dependabot Fast-Track Guard:** Trusted-bot PRs fast-track unparked ONLY when changed files are strictly dependency/workflow manifests and non-lockfile diffs carry complete non-truncated patches with zero lifecycle script modifications (`preinstall`/`install`/`postinstall`/`prepare`) or unpinned GitHub Actions.
5. **Unprotected Private Repository Warn-and-Allow Policy:** GitHub Free private repositories return HTTP `403` on Rulesets and may restrict org Draft PRs; preserve warn-and-allow compatibility alongside software CI/review merge guards and plan-scoped Draft PR fallback.
