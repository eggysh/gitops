<!--
MANDATORY PULL REQUEST RULES (enforced & auto-filled by eggysh/gitops):
1. Allowed Branch Topology:
   - Target `main`: ONLY accepts PRs from `release/v*` or `hotfix/v*` (Create a Merge Commit).
   - Target `hotfix/v*` / `release/v*`: ONLY accepts PRs from `fix/*` branches (`fix: <summary>` — Squash & Merge).
   - Target `dev` / `development`: ONLY accepts PRs from `<type>/*` branches (`feat/*`, `fix/*`, `chore/*`, `docs/*`, etc. — Squash & Merge), plus trusted GitHub App bots.
2. 1 Issue = 1 Branch = 1 Pull Request:
   - Set the PR title to match the linked open Issue title character-for-character (individual commits inside the work branch may have distinct Conventional Commit messages).
   - `issues:` and `commits:` will be populated automatically by eggysh/gitops (and merging closes the linked Issue and deletes the branch).
3. Mandatory 5 Strict Eggy Task Rules (Definition of Done):
   - Add/update unit tests for 100% unit test coverage (zero untested code), plus integration tests, UI component tests (when UI surfaces exist), and E2E tests for every task.
   - Synchronize `README.md` whenever changes relate to documented behavior or affect repository users/readers.
   - Execute all unit, integration, UI component, and E2E test suites at task completion (100% pass).
   - Execute ESLint code lint checks (`eslint --max-warnings=0` / `pnpm lint`, zero errors and zero warnings).
   - Execute zero-risk security checks (`pnpm check:security` — secret/Trojan-Source `CVE-2021-42574` scan & production-readiness verifiers) with zero findings.
4. Release PRs targeting `main` (`release: v<version>`):
   - Version MUST be strictly higher than the latest existing release.
   - Write a concise release note below (`issues:` and `commits:` will be placed below your release note automatically).
   - If `v<version>` increments the MAJOR version number, include `BREAKING CHANGE: <reason>` in both this PR description and the merge commit description.
   - Once checks pass, promote via `eggy production` (or comment `/production` / `/release`) so Eggy merges it as a Verified merge commit, mints cloud-signed annotated tags (`@eggyshbot`), and publishes the GitHub Release & attested artifacts.
-->
