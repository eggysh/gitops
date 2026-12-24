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

## Mandatory Eggy Task Checklist (Strict Definition of Done)

- [ ] **1. 100% Unit Test Coverage + Integration, UI Component, & E2E Tests:** Add/update unit tests for 100% unit test coverage (zero untested code), plus integration tests, UI component tests (when UI surfaces exist), and E2E tests for this task.
- [ ] **2. `README.md` Synchronized:** Update `README.md` whenever this task relates to documented behavior or affects repository users/readers.
- [ ] **3. All Test Suites Executed (100% Pass):** Run unit, integration, UI component, and E2E test suites at the end of the task with 100% pass.
- [ ] **4. ESLint Code Lint Executed (`--max-warnings=0`):** Run ESLint verification (`eslint --max-warnings=0`, `pnpm lint`) with zero errors and zero warnings.
- [ ] **5. Zero-Risk Security Check Executed (`pnpm check:security`):** Run zero-risk security checks (`pnpm check:security` — secret/Trojan-Source `CVE-2021-42574` scan & production-readiness verifiers) with zero findings.
