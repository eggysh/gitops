---
name: Issue
about: Create a task (feat, bug fix, chore, etc) or release issue
title: "feat: "
labels: ""
assignees: ""
---

<!--
MANDATORY ISSUE RULES:
1. Title format (REQUIRED):
   - Regular issue: `<type>: <short-summary>` using Conventional Commits
     (`feat`, `fix`, `security`, `perf`, `refactor`, `docs`, `build`, `ci`, `chore`, `test`, `style`, `revert`)
     Examples: `chore: update md files`, `feat: add rate limit check`, `fix: handle timeout error`
   - Release issue: `release: v<major>.<minor>.<patch>` (must be strictly higher than existing latest release)
     Examples: `release: v0.2.0`, `release: v1.0.0`
2. Creating a regular issue automatically creates a dedicated branch checked out from `dev` (every `release/*` and `hotfix/v*` branch strictly accepts ONLY non-breaking `fix: <summary>` -> `fix/*` tasks via `eggy task fix "<bug>" --release` or `eggy hotfix "<bug>"`; all non-`fix` and breaking `!` tasks always branch from `dev`).
3. Security vulnerabilities: DO NOT open a public issue — report privately via SECURITY.md.
-->

## Summary

<!-- Describe what needs to be done or released and why. -->

## Acceptance Criteria

- [ ]

## Mandatory Eggy Task Checklist (5 Smart Engineering & Security Rules)

- [ ] **1. Real Behavioral Automated Tests:** Add/update real behavioral unit tests, integration tests, component tests (when UI surfaces exist), or E2E tests executing runtime logic (zero fake import-scanner tests).
- [ ] **2. Public-Contract-Only `README.md` Update:** Update `README.md` only when public commands, flags, inputs, outputs, env vars, or external contracts change.
- [ ] **3. Two-Speed Verification (`pnpm verify:fast` / `pnpm verify`):** Use `pnpm verify:fast` during local commits and pass full `pnpm verify` (all unit, integration, component, and E2E suites) before push/release.
- [ ] **4. ESLint Code Lint (`--max-warnings=0`):** Run ESLint verification (`eslint --max-warnings=0`, `pnpm lint`) with zero errors and zero warnings.
- [ ] **5. Fail-Closed Security Check (`pnpm check:security`):** Run zero-risk security checks (`pnpm check:security` — secret/Trojan-Source `CVE-2021-42574` scan & production-readiness verifiers) with zero findings.
