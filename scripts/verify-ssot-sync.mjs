/**
 * Copyright (c) 2026 Eggy
 * @author Muhammad Rendra <https://github.com/mnrendra>
 * @license MIT
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ACTION_DIR = join(ROOT_DIR, "action");
const CORE_SRC_DIR = resolve(ROOT_DIR, "..", "core", "src");
const SSOT_SYNCED_MODULES = ["cloud-tag-signer.mjs", "github.mjs", "gitops.mjs", "oidc.mjs"];
const REQUIRED_GITOPS_EXPORTS = [
  "DEFAULT_COMMIT_TYPES", "DEFAULT_BRANCH_AUTHOR_ASSOCIATIONS", "DEFAULT_RELEASE_BRANCH_PATTERN",
  "DEFAULT_HOTFIX_BRANCH_PATTERN", "DEFAULT_DEPENDABOT_POOL_BRANCH", "DEFAULT_DEV_ALLOWED_BOTS",
  "DEPENDABOT_PAUSE_AUTOPROMOTE_LABELS", "REVIEWER_PROVIDERS", "GitOpsError", "validateBranchName",
  "validateDependabotPoolBranch", "isDependabotPrSafeMinorOrPatch", "isOfficialEggyFirstPartyDependabotUpdate",
  "evaluateDependabotPromoteSafetyGuard", "resolveRepoEggyConfig", "parseSemver", "compareSemver",
  "parseIssueOrPrTitle", "validatePullRequest", "generateChangelogMarkdown",
];

const errors = [];
for (const modName of SSOT_SYNCED_MODULES) {
  const fullPath = join(ACTION_DIR, modName);
  if (!existsSync(fullPath)) errors.push(`action/${modName}: missing SSoT action module.`);
  else if (!readFileSync(fullPath, "utf8").slice(0, 400).includes("// @eggy-ssot-synced: @eggysh/core")) {
    errors.push(`action/${modName}: missing '// @eggy-ssot-synced: @eggysh/core' header marker.`);
  }
}

const gitopsSrc = readFileSync(join(ACTION_DIR, "gitops.mjs"), "utf8");
const githubSrc = readFileSync(join(ACTION_DIR, "github.mjs"), "utf8");
for (const sym of REQUIRED_GITOPS_EXPORTS) {
  if (!new RegExp(`export\\s+(?:const|function|class)\\s+${sym}\\b`).test(gitopsSrc)) {
    errors.push(`action/gitops.mjs: missing required SSoT export '${sym}'.`);
  }
}
if (!githubSrc.includes("function normalizeBotLogin(") || !githubSrc.includes("if (!actualLogin) return false;")) {
  errors.push("action/github.mjs: isTrustedBotComment must enforce non-empty normalized bot login parity with @eggysh/core.");
}

const extractArray = (src, name) => {
  const m = src.match(new RegExp(`${name}\\s*=\\s*(?:Object\\.freeze\\(\\s*)?\\[([^\\]]+)\\]`));
  return m ? m[1].split(",").map((s) => s.trim().replace(/^['"]|['"]$/g, "")).filter(Boolean) : [];
};
if (existsSync(join(CORE_SRC_DIR, "enums", "gitflow.ts")) && existsSync(join(CORE_SRC_DIR, "enums", "integrations.ts"))) {
  const coreFlow = readFileSync(join(CORE_SRC_DIR, "enums", "gitflow.ts"), "utf8");
  const coreInt = readFileSync(join(CORE_SRC_DIR, "enums", "integrations.ts"), "utf8");
  for (const [label, coreText] of [["DEFAULT_COMMIT_TYPES", coreFlow], ["REVIEWER_PROVIDERS", coreInt]]) {
    const a = extractArray(coreText, label);
    const b = extractArray(gitopsSrc, label);
    if (a.length === 0 || a.join(",") !== b.join(",")) {
      errors.push(`${label} drift between @eggysh/core (${a.join(",")}) and action/gitops.mjs (${b.join(",")}).`);
    }
  }
}

if (errors.length > 0) {
  console.error("SSoT synchronization verification failed for @eggysh/gitops:");
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}
console.log("SSoT synchronization parity verified cleanly for @eggysh/gitops.");
