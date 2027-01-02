/**
 * Copyright (c) 2026 Eggy
 * @author Muhammad Rendra <https://github.com/mnrendra>
 * @license MIT
 */
// @eggy-ssot-synced: @eggysh/core
/**
 * Pure, zero-dependency GitOps validation, configurable branch topology matrix,
 * trusted GitHub Bot rules, SemVer 2.0, and Conventional Commits changelog generator.
 */

export const DEFAULT_COMMIT_TYPES = [
  "feat",
  "fix",
  "security",
  "perf",
  "refactor",
  "docs",
  "build",
  "ci",
  "chore",
  "test",
  "style",
  "revert",
];

export const DEFAULT_BRANCH_AUTHOR_ASSOCIATIONS = ["OWNER", "MEMBER", "COLLABORATOR"];
export const DEFAULT_DEV_ALIASES = ["dev", "development"];
export const DEFAULT_MAIN_ALLOWED_SOURCES = ["hotfix"];
export const DEFAULT_MAIN_ALLOWED_PREFIXES = ["release/", "hotfix/"];
export const DEFAULT_DEV_ALLOWED_SOURCES = ["main"];
export const DEFAULT_DEV_ALLOWED_PREFIXES = DEFAULT_COMMIT_TYPES.flatMap((t) => [
  `${t}/`,
  `${t}-breaking/`,
]);
export const DEFAULT_HOTFIX_ALLOWED_PREFIXES = ["fix/"];
export const DEFAULT_RELEASE_BRANCH_ALLOWED_PREFIXES = ["fix/"];
export const DEFAULT_RELEASE_BRANCH_PATTERN = "release/v*";
export const DEFAULT_HOTFIX_BRANCH_PATTERN = "hotfix/v*";

/**
 * Recommended, safest official GitHub App bots bound to both their verified
 * GitHub App `[bot]` login (`user.type === "Bot"`) AND branch prefix.
 */
export const DEFAULT_DEV_ALLOWED_BOTS = [
  "dependabot[bot]:dependabot/",
  "renovate[bot]:renovate/",
  "step-security-bot[bot]:stepsecurity/",
];

const TYPE_SECTIONS = [
  ["feat", "Features"],
  ["fix", "Bug Fixes"],
  ["security", "Security"],
  ["perf", "Performance Improvements"],
  ["revert", "Reverts"],
  ["refactor", "Code Refactoring"],
  ["docs", "Documentation"],
  ["build", "Build System"],
  ["ci", "Continuous Integration"],
  ["chore", "Maintenance"],
  ["test", "Tests"],
  ["style", "Styles"],
];

const MAX_TITLE_LENGTH = 256;
const MAX_BODY_LENGTH = 65_536;
const VALID_TYPE_TOKEN_RE = /^[a-z][a-z0-9-]{0,31}$/;
const VALID_BRANCH_NAME_RE = /^[A-Za-z0-9._/-]{1,255}$/;
const VALID_BOT_ACTOR_RE = /^[A-Za-z0-9_.-]+(?:\[bot\])?$/;
const FORBIDDEN_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const SEMVER_PART = "(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(alpha|beta|rc)\\.(0|[1-9]\\d*))?";
const SEMVER_RE = new RegExp(`^v?${SEMVER_PART}$`);
const RELEASE_TITLE_RE = new RegExp(`^release: v(${SEMVER_PART})$`);
const RELEASE_COMMIT_SUBJECT_RE = new RegExp(`^release: v(${SEMVER_PART})(?:\\s*\\(#\\d+\\))?$`);

export class GitOpsError extends Error {}

function isNoneKeyword(raw) {
  const normalized = String(raw ?? "").trim().toLowerCase();
  return normalized === "none" || normalized === "false" || normalized === "-";
}

export function validateBranchName(name, label = "branch") {
  const value = String(name ?? "").trim();
  const segments = value.split("/");
  const hasInvalidSegment = segments.some(
    (seg) =>
      !seg ||
      seg.startsWith(".") ||
      seg.startsWith("-") ||
      seg.endsWith(".") ||
      seg.endsWith(".lock")
  );
  if (
    !VALID_BRANCH_NAME_RE.test(value) ||
    value === "@" ||
    value.includes("..") ||
    value.includes("//") ||
    value.includes("@{") ||
    value.startsWith("/") ||
    value.endsWith("/") ||
    value.startsWith("-") ||
    hasInvalidSegment
  ) {
    throw new GitOpsError(`Invalid ${label} name: '${value}'.`);
  }
  return value;
}

export function validateBranchPrefix(prefix, label = "branch prefix") {
  const raw = String(prefix ?? "").trim();
  const withSlash = raw.endsWith("/") ? raw : `${raw}/`;
  const stem = withSlash.slice(0, -1);
  validateBranchName(stem, label);
  return withSlash;
}

export function extractVersionedBranchStem(raw, label = "branch") {
  if (raw === undefined || raw === null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed || isNoneKeyword(trimmed)) return null;
  const stripped = trimmed
    .replace(/\/v\*$/, "")
    .replace(/\/\*$/, "")
    .replace(/\/+$/, "");
  if (!stripped) {
    throw new GitOpsError(`Invalid ${label} pattern: '${trimmed}'.`);
  }
  return validateBranchName(stripped, label);
}

export function formatVersionedBranchPattern(
  raw,
  fallbackStem = "release",
  label = "branch pattern"
) {
  const stem =
    raw === undefined || raw === null || String(raw).trim() === ""
      ? validateBranchName(fallbackStem, label)
      : extractVersionedBranchStem(raw, label);
  if (!stem) {
    return `${validateBranchName(fallbackStem, label)}/v*`;
  }
  return `${stem}/v*`;
}

export function formatOptionalHotfixBranchPattern(raw, fallbackStem = "hotfix") {
  if (raw !== undefined && (raw === null || isNoneKeyword(raw) || String(raw).trim() === "")) {
    return "none";
  }
  const stem =
    raw === undefined
      ? validateBranchName(fallbackStem, "hotfix-branch")
      : extractVersionedBranchStem(raw, "hotfix-branch");
  return stem ? `${stem}/v*` : "none";
}

export function parseBranchList(raw, fallback = [], label = "branch list") {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return [...fallback];
  }
  if (isNoneKeyword(raw)) return [];
  const list = Array.isArray(raw) ? raw : String(raw).split(",");
  const items = list
    .map((s) => String(s).trim())
    .filter(Boolean)
    .map((s) => validateBranchName(s, label));
  return [...new Set(items)];
}

export function parsePrefixList(raw, fallback = [], label = "prefix list") {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return [...fallback];
  }
  if (isNoneKeyword(raw)) return [];
  const list = Array.isArray(raw) ? raw : String(raw).split(",");
  const items = list
    .map((s) => String(s).trim())
    .filter(Boolean)
    .map((s) => validateBranchPrefix(s, label));
  return [...new Set(items)];
}

/**
 * Parse trusted bot rules (`<bot-login>:<branch-prefix/>` or `<branch-prefix/>`).
 */
export function parseBotRules(raw, fallback = DEFAULT_DEV_ALLOWED_BOTS) {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return parseBotRules(fallback.join(","), []);
  }
  if (isNoneKeyword(raw)) return [];

  const list = Array.isArray(raw) ? raw : String(raw).split(",");
  const rules = [];
  for (const item of list) {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const actor = item.actor ? String(item.actor).trim() : null;
      if (actor && (!VALID_BOT_ACTOR_RE.test(actor) || actor.length > 64)) {
        throw new GitOpsError(`Invalid bot actor in rule: '${actor}'.`);
      }
      const prefix = validateBranchPrefix(item.prefix, "bot branch prefix");
      rules.push({ actor, prefix });
      continue;
    }

    const entry = String(item ?? "").trim();
    if (!entry) continue;
    const colonIdx = entry.indexOf(":");
    if (colonIdx > 0) {
      const actor = entry.slice(0, colonIdx).trim();
      const rawPrefix = entry.slice(colonIdx + 1).trim();
      if (!VALID_BOT_ACTOR_RE.test(actor) || actor.length > 64) {
        throw new GitOpsError(`Invalid bot actor '${actor}' in dev-allowed-bots.`);
      }
      const prefix = validateBranchPrefix(rawPrefix, "bot branch prefix");
      rules.push({ actor, prefix });
    } else {
      const prefix = validateBranchPrefix(entry, "bot branch prefix");
      rules.push({ actor: null, prefix });
    }
  }
  return rules;
}

export function matchTrustedBotRule({
  headRef,
  authorLogin = "",
  authorType = "",
  isSameRepo = true,
  botRules = [],
}) {
  if (!isSameRepo || String(authorType).trim() !== "Bot") return null;
  const branch = String(headRef ?? "").trim();
  const login = String(authorLogin ?? "").trim().toLowerCase();

  for (const rule of botRules || []) {
    if (rule.actor && rule.actor.toLowerCase() !== login) continue
    if (branch.startsWith(rule.prefix) && branch.length > rule.prefix.length) {
      return rule;
    }
  }
  return null;
}

export function isTrustedBotPullRequest({
  headRef,
  authorLogin = "",
  authorType = "",
  isSameRepo = true,
  targetRule,
}) {
  if (!targetRule) return false;
  return Boolean(
    matchTrustedBotRule({
      headRef,
      authorLogin,
      authorType,
      isSameRepo,
      botRules: targetRule.allowedBots,
    })
  );
}

export function isDependabotSecurityPrTargetingMain({
  headRef,
  baseRef,
  authorLogin = "",
  authorType = "",
  isSameRepo = true,
  config,
}) {
  if (!isSameRepo || String(authorType ?? "").trim() !== "Bot") {
    return false;
  }
  if (!baseRef || baseRef !== config.mainBranch || config.devBranch === config.mainBranch) {
    return false;
  }
  const devRule = config.branchMatrix?.targets?.get(config.devBranch);
  if (!devRule) return false;
  return Boolean(
    matchTrustedBotRule({
      headRef,
      authorLogin,
      authorType,
      isSameRepo: true,
      botRules: devRule.allowedBots,
    })
  );
}

export const DEFAULT_DEPENDABOT_POOL_BRANCH = "chore/dependabot";
export const DEFAULT_DEPENDABOT_POOL_ISSUE_TITLE = "chore: dependabot";

function isConflictingRefNamespace(branch, stem) {
  return branch === stem || branch.startsWith(`${stem}/`) || stem.startsWith(`${branch}/`);
}

export function validateDependabotPoolBranch(raw, reserved) {
  const valid = validateBranchName(raw, "dependabot-pool-branch");
  const lower = valid.toLowerCase();
  if (
    lower === "dependabot" ||
    lower.startsWith("dependabot/") ||
    lower === "renovate" ||
    lower.startsWith("renovate/") ||
    lower === "stepsecurity" ||
    lower.startsWith("stepsecurity/")
  ) {
    throw new GitOpsError(
      `Invalid dependabot-pool-branch '${valid}': would collide with bot PR refs (e.g. 'dependabot/*'). Use '${DEFAULT_DEPENDABOT_POOL_BRANCH}'.`
    );
  }
  const releaseStem = reserved.releaseStem || "release";
  if (
    (reserved.mainBranch && isConflictingRefNamespace(valid, reserved.mainBranch)) ||
    (reserved.devBranch && isConflictingRefNamespace(valid, reserved.devBranch)) ||
    (reserved.hotfixBranch && isConflictingRefNamespace(valid, reserved.hotfixBranch)) ||
    isConflictingRefNamespace(valid, releaseStem)
  ) {
    throw new GitOpsError(
      `Invalid dependabot-pool-branch '${valid}': cannot conflict with protected branches.`
    );
  }
  const slashIdx = valid.indexOf("/");
  const typePrefix = slashIdx > 0 ? valid.slice(0, slashIdx) : "";
  const allowed = reserved.allowedTypes || DEFAULT_COMMIT_TYPES;
  if (!typePrefix || !allowed.includes(typePrefix)) {
    throw new GitOpsError(
      `Invalid dependabot-pool-branch '${valid}': must use '<type>/<slug>' (e.g. '${DEFAULT_DEPENDABOT_POOL_BRANCH}').`
    );
  }
  return valid;
}

export function resolveDependabotTargetBranch(config) {
  return config?.dependabotMode === "branch-pool" && config?.dependabotPoolBranch
    ? config.dependabotPoolBranch
    : config?.devBranch || "dev";
}

const MAJOR_BUMP_RANGE_RE =
  /\bfrom[ \t]{1,8}v?([0-9]{1,8})(?:\.[0-9]{1,8}(?:\.[0-9]{1,8})?)?(?:-[0-9A-Za-z.-]{1,40})?[ \t]{1,8}to[ \t]{1,8}v?([0-9]{1,8})(?:\.[0-9]{1,8}(?:\.[0-9]{1,8})?)?(?:-[0-9A-Za-z.-]{1,40})?\b/i;
const MAJOR_BUMP_ARROW_RE =
  /\bv?([0-9]{1,8})(?:\.[0-9]{1,8})?(?:\.[0-9]{1,8})?[ \t]{0,4}(?:->|→)[ \t]{0,4}v?([0-9]{1,8})(?:\.[0-9]{1,8})?(?:\.[0-9]{1,8})?/i;
const STRICT_SEMVER_VERSION_RE =
  /^v?([0-9]{1,8})\.([0-9]{1,8})(?:\.([0-9]{1,8}))?(?:-[0-9A-Za-z.-]{1,40})?$/i;
const CANDIDATE_BUMP_RANGE_RE =
  /\bfrom[ \t]{1,8}([^\s,;()]{1,64})[ \t]{1,8}to[ \t]{1,8}([^\s,;()]{1,64})/gi;
const DEPENDABOT_UPDATE_LINE_RE = /^(?:[-*][ \t]{1,4})?updates[ \t]{1,4}\S/i;
const DEPENDABOT_GROUP_UPDATE_LINE_RE = /^(?:[-*][ \t]{1,4})?updates[ \t]{1,4}the[ \t]{1,4}\S/i;

function trimVersionTokenEdgePunctuation(raw) {
  let start = 0;
  let end = raw.length;
  while (start < end && (raw[start] === "`" || raw[start] === '"' || raw[start] === "'")) {
    start += 1;
  }
  while (
    end > start &&
    (raw[end - 1] === "`" ||
      raw[end - 1] === '"' ||
      raw[end - 1] === "'" ||
      raw[end - 1] === "." ||
      raw[end - 1] === ":" ||
      raw[end - 1] === "!" ||
      raw[end - 1] === "?")
  ) {
    end -= 1;
  }
  return raw.slice(start, end);
}

function hasMajorVersionBumpMessage(message) {
  if (/^[a-z][a-z0-9-]*(?:\([^)]+\))?!:/m.test(message) || /\bBREAKING CHANGE\b/.test(message)) {
    return true;
  }
  for (const re of [MAJOR_BUMP_RANGE_RE, MAJOR_BUMP_ARROW_RE]) {
    const globalRe = new RegExp(re.source, "gi");
    for (const match of message.matchAll(globalRe)) {
      if (match[1] && match[2]) {
        const fromMajor = Number(match[1]);
        const toMajor = Number(match[2]);
        if (Number.isFinite(fromMajor) && Number.isFinite(toMajor) && toMajor > fromMajor) {
          return true;
        }
      }
    }
  }
  return false;
}

export function isDependabotPrSafeMinorOrPatch({ title = "", headRef: _headRef = "", body = "" } = {}) {
  const cleanTitle = String(title ?? "").trim();
  const cleanBody = String(body ?? "").trim();
  if (!cleanTitle) return false;

  const combined = `${cleanTitle}\n${cleanBody}`;
  if (
    /\bbreaking\b/i.test(cleanTitle) ||
    /\bmajor[ \t]{1,8}(?:update|bump|version)\b/i.test(combined) ||
    hasMajorVersionBumpMessage(combined)
  ) {
    return false;
  }

  if (cleanBody) {
    for (const rawLine of cleanBody.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (DEPENDABOT_UPDATE_LINE_RE.test(line) && !DEPENDABOT_GROUP_UPDATE_LINE_RE.test(line)) {
        CANDIDATE_BUMP_RANGE_RE.lastIndex = 0;
        if (!CANDIDATE_BUMP_RANGE_RE.test(line)) {
          return false;
        }
      }
    }
  }

  CANDIDATE_BUMP_RANGE_RE.lastIndex = 0;
  const candidates = [...combined.matchAll(CANDIDATE_BUMP_RANGE_RE)];
  if (candidates.length === 0) {
    return false;
  }

  for (const m of candidates) {
    const rawFrom = trimVersionTokenEdgePunctuation(m[1] ?? "");
    const rawTo = trimVersionTokenEdgePunctuation(m[2] ?? "");
    const parsedFrom = STRICT_SEMVER_VERSION_RE.exec(rawFrom);
    const parsedTo = STABLE_SEMVER_VERSION_RE.exec(rawTo);
    if (!parsedFrom || !parsedTo) {
      return false;
    }
    const oldMajor = Number(parsedFrom[1]);
    const oldMinor = Number(parsedFrom[2]);
    const oldPatch = Number(parsedFrom[3] ?? "0");
    const newMajor = Number(parsedTo[1]);
    const newMinor = Number(parsedTo[2]);
    const newPatch = Number(parsedTo[3] ?? "0");
    if (
      !Number.isSafeInteger(oldMajor) ||
      !Number.isSafeInteger(oldMinor) ||
      !Number.isSafeInteger(oldPatch) ||
      !Number.isSafeInteger(newMajor) ||
      !Number.isSafeInteger(newMinor) ||
      !Number.isSafeInteger(newPatch) ||
      newMajor !== oldMajor
    ) {
      return false;
    }
    if (oldMajor === 0 && newMinor !== oldMinor) {
      return false;
    }
    if (newMinor < oldMinor || (newMinor === oldMinor && newPatch < oldPatch)) {
      return false;
    }
  }

  return true;
}

const STABLE_SEMVER_VERSION_RE =
  /^v?([0-9]{1,8})\.([0-9]{1,8})(?:\.([0-9]{1,8}))?$/i;
const OFFICIAL_EGGY_SINGLE_BUMP_RE =
  /\bbump[ \t]{1,8}`?(eggysh\/[a-z0-9._-]+|@eggysh\/[a-z0-9._-]+)`?[ \t]{1,8}from[ \t]{1,8}([^\s,;()]{1,64})[ \t]{1,8}to[ \t]{1,8}([^\s,;()]{1,64})(?:[ \t]{1,8}in[ \t]{1,8}\/?[A-Za-z0-9_./-]*)?[ \t]*$/i;
const OFFICIAL_EGGY_GROUP_TITLE_RE =
  /\bbump[ \t]{1,8}the[ \t]{1,8}`?eggysh`?[ \t]{1,8}group(?:[ \t]{1,8}(?:across|in|with)\b[A-Za-z0-9_./ \t-]*)?$/i;
const OFFICIAL_EGGY_UPDATES_LINE_RE =
  /^(?:[-*][ \t]{1,4})?updates[ \t]{1,4}`?(eggysh\/[a-z0-9._-]+|@eggysh\/[a-z0-9._-]+)`?[ \t]{1,8}from[ \t]{1,8}([^\s,;()]{1,64})[ \t]{1,8}to[ \t]{1,8}([^\s,;()]{1,64})(?:[ \t]{1,8}in[ \t]{1,8}\/?[A-Za-z0-9_./-]*)?[ \t]*$/i;

export const DEPENDABOT_PAUSE_AUTOPROMOTE_LABELS = [
  "pause-dependabot",
  "hold-dependencies",
  "do-not-merge",
  "wip",
];

const SAFE_DEPENDABOT_FILE_PATTERNS = [
  /(?:^|\/)(?:package\.json|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lock|bun\.lockb|npm-shrinkwrap\.json)$/,
  /^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/,
  /^\.github\/dependabot\.ya?ml$/,
  /(?:^|\/)(?:Dockerfile(?:\.[A-Za-z0-9_.-]+)?|Cargo\.toml|Cargo\.lock|go\.mod|go\.sum|pyproject\.toml|poetry\.lock|uv\.lock|requirements(?:-[A-Za-z0-9_.-]+)?\.txt|Gemfile|Gemfile\.lock|composer\.json|composer\.lock)$/,
];

const PURE_LOCKFILE_PATH_RE =
  /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lock|bun\.lockb|npm-shrinkwrap\.json|Cargo\.lock|go\.sum|poetry\.lock|uv\.lock|Gemfile\.lock|composer\.lock)$/;
const WORKFLOW_FILE_PATH_RE = /^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/;
const PACKAGE_JSON_PATH_RE = /(?:^|\/)package\.json$/;
const LIFECYCLE_SCRIPT_RE =
  /^\+\s*"(?:preinstall|install|postinstall|preuninstall|uninstall|postuninstall|preprepare|prepare|postprepare|prepublish|prepublishOnly|prepack|postpack)"\s*:/;
const ALLOWED_DEPENDABOT_DEP_BLOCK_KEY_RE =
  /^\s*"(?:dependencies|devDependencies|peerDependencies|optionalDependencies|overrides|resolutions)"\s*:\s*\{\s*$/;
const SEMVER_COMPARATOR_TOKEN_RE =
  /^(?:\*|[xX]|(?:\^|~|>=?|<=?|=)?v?\d+(?:\.(?:\d+|[xX*])){0,2}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/;

function isAllowedDependabotPackageJsonValue(key, rawVal) {
  const val = String(rawVal ?? "").trim();
  if (!val || /[\r\n\0]/.test(val) || /(?:^|\s)\.\.?\//.test(val)) return false;
  if (key === "packageManager") {
    return /^(?:npm|pnpm|yarn|bun)@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+sha(?:256|512)\.[0-9a-fA-F]+)?$/.test(
      val
    );
  }
  let rest = val;
  if (/^workspace:/i.test(rest)) {
    rest = rest.slice("workspace:".length).trim();
    if (rest === "*" || rest === "^" || rest === "~") return true;
  } else if (/^catalog:/i.test(rest)) {
    rest = rest.slice("catalog:".length).trim();
    return rest === "" || /^[A-Za-z0-9._-]+$/.test(rest);
  } else if (/^(?:npm|jsr):/i.test(rest)) {
    const protoMatch = rest.match(/^(?:npm|jsr):(@?[a-z0-9._/-]+)@(.+)$/i);
    if (!protoMatch?.[2]) return false;
    rest = protoMatch[2].trim();
  }
  const orBranches = rest.split(/\s*\|\|\s*/);
  if (orBranches.length === 0) return false;
  for (const branch of orBranches) {
    const trimmed = branch.trim();
    if (!trimmed) return false;
    const hyphenParts = trimmed.split(/\s+-\s+/);
    if (hyphenParts.length === 2) {
      if (!hyphenParts.every((p) => SEMVER_COMPARATOR_TOKEN_RE.test(p.trim()))) return false;
      continue;
    }
    const tokens = trimmed.split(/\s+/);
    if (tokens.length > 3 || !tokens.every((tok) => SEMVER_COMPARATOR_TOKEN_RE.test(tok))) {
      return false;
    }
  }
  return true;
}
const SECURITY_ALERT_RE =
  /\b(?:CVE-\d{4}-\d{4,}|GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}|security\s+update|vulnerability)\b/i;

export function isSafeDependabotAutoMergeFilePath(filename) {
  const clean = String(filename ?? "").trim();
  if (!clean || clean.startsWith("/") || clean.includes("..") || /[\x00-\x1f\x7f]/.test(clean)) {
    return false;
  }
  return SAFE_DEPENDABOT_FILE_PATTERNS.some((re) => re.test(clean));
}

function splitCommitTitleAndBody(message) {
  const raw = String(message ?? "");
  const newlineIdx = raw.indexOf("\n");
  return {
    title: newlineIdx === -1 ? raw : raw.slice(0, newlineIdx),
    body: newlineIdx === -1 ? "" : raw.slice(newlineIdx + 1),
  };
}

export function evaluateDependabotPromoteSafetyGuard(input = {}) {
  const changedFiles = Array.isArray(input.changedFiles) ? input.changedFiles : [];
  const commitMessages = Array.isArray(input.commitMessages) ? input.commitMessages : [];
  const hasExplicitCommitAuthors = input.commitAuthors !== undefined;
  const commitAuthors = Array.isArray(input.commitAuthors) ? input.commitAuthors : [];
  const rawAllowedBots = Array.isArray(input.allowedBotLogins)
    ? input.allowedBotLogins
    : DEFAULT_DEV_ALLOWED_BOTS;
  const allowedBotLoginSet = new Set(
    rawAllowedBots
      .map((entry) => {
        if (typeof entry === "object" && entry !== null) {
          const objLogin =
            typeof entry.actor === "string"
              ? entry.actor
              : typeof entry.login === "string"
                ? entry.login
                : "";
          return objLogin.trim().toLowerCase();
        }
        const str = String(entry ?? "").trim().toLowerCase();
        const colonIdx = str.indexOf(":");
        return colonIdx === -1 ? str : str.slice(0, colonIdx).trim();
      })
      .filter((login) => login.length > 0 && !login.endsWith("/"))
  );
  const policy = {
    blockOnWorkflowScriptChange: input.policy?.blockOnWorkflowScriptChange !== false,
    autoMergeOnlyMinorPatch: input.policy?.autoMergeOnlyMinorPatch !== false,
  };
  const reasons = [];
  if (hasExplicitCommitAuthors && commitAuthors.length === 0) {
    reasons.push("no-commit-authors");
  }
  for (const authorEntry of commitAuthors) {
    const isObjectEntry = typeof authorEntry === "object" && authorEntry !== null;
    const login =
      typeof authorEntry === "string"
        ? authorEntry.trim()
        : isObjectEntry && typeof authorEntry.login === "string"
          ? authorEntry.login.trim()
          : "";
    const lowerLogin = login.toLowerCase();
    const explicitType =
      isObjectEntry && typeof authorEntry.type === "string" ? authorEntry.type.trim() : "";
    const hasCommitterField =
      isObjectEntry && ("committerLogin" in authorEntry || "committer" in authorEntry);
    const committerLogin = isObjectEntry
      ? typeof authorEntry.committerLogin === "string"
        ? authorEntry.committerLogin.trim()
        : typeof authorEntry.committer?.login === "string"
          ? authorEntry.committer.login.trim()
          : ""
      : "";
    const committerType = isObjectEntry
      ? typeof authorEntry.committerType === "string"
        ? authorEntry.committerType.trim()
        : typeof authorEntry.committer?.type === "string"
          ? authorEntry.committer.type.trim()
          : ""
      : "";
    const lowerCommitter = committerLogin.toLowerCase();
    if (
      !lowerLogin ||
      !allowedBotLoginSet.has(lowerLogin) ||
      (explicitType && explicitType.toLowerCase() !== "bot")
    ) {
      reasons.push(`untrusted-commit-author:${login || "unknown"}`);
    } else if (isObjectEntry && authorEntry.verified !== true) {
      reasons.push(`unverified-commit-author:${login}`);
    } else if (
      hasCommitterField &&
      lowerCommitter !== "web-flow" &&
      (!lowerCommitter ||
        !allowedBotLoginSet.has(lowerCommitter) ||
        (committerType && committerType.toLowerCase() !== "bot"))
    ) {
      reasons.push(`untrusted-commit-committer:${committerLogin || "unknown"}`);
    }
  }
  const labelsLower = new Set(
    (Array.isArray(input.labels) ? input.labels : [])
      .map((l) => String(l ?? "").trim().toLowerCase())
      .filter(Boolean)
  );

  if (DEPENDABOT_PAUSE_AUTOPROMOTE_LABELS.some((pauseLabel) => labelsLower.has(pauseLabel))) {
    reasons.push("kill-switch-label");
  }

  if (changedFiles.length === 0) {
    reasons.push("no-changed-files");
  } else {
    for (const file of changedFiles) {
      const filename = String(file?.filename ?? "").trim();
      const prevFilename =
        typeof file?.previous_filename === "string" ? file.previous_filename.trim() : "";
      const fileStatus = typeof file?.status === "string" ? file.status.trim().toLowerCase() : "";

      if (!isSafeDependabotAutoMergeFilePath(filename)) {
        reasons.push(`non-dependency-file-changed:${filename}`);
        continue;
      }
      if (prevFilename && !isSafeDependabotAutoMergeFilePath(prevFilename)) {
        reasons.push(`non-dependency-file-changed:${prevFilename}`);
        continue;
      }
      if (fileStatus === "renamed" || fileStatus === "copied" || fileStatus === "removed") {
        reasons.push(`unexpected-file-status:${filename}`);
        continue;
      }

      if (policy.blockOnWorkflowScriptChange) {
        const hasPatch = typeof file?.patch === "string" && file.patch.trim().length > 0;
        if (!hasPatch) {
          if (!PURE_LOCKFILE_PATH_RE.test(filename)) {
            reasons.push(`missing-or-truncated-patch:${filename}`);
          }
          continue;
        }
        const rawLines = file.patch.split(/\r?\n/);
        const addedLines = rawLines.filter(
          (line) => line.startsWith("+") && !line.startsWith("+++")
        );
        const removedLines = rawLines.filter(
          (line) => line.startsWith("-") && !line.startsWith("---")
        );
        if (WORKFLOW_FILE_PATH_RE.test(filename)) {
          const extractActionId = (spec) => {
            const cleaned = String(spec || "").replace(/^['"]|['"]$/g, "");
            if (cleaned.startsWith("docker://")) return cleaned.split(/[@:]/)[0].toLowerCase();
            return cleaned.split("@")[0].toLowerCase();
          };
          const removedActionIds = new Set();
          let hasInvalidRemovedLine = false;
          for (const rLine of removedLines) {
            if (/^-\s*(?:#|$)/.test(rLine)) continue;
            const remUses = rLine.match(/^-\s*(?:-\s*)?uses:\s*([^\s#]+)/);
            if (!remUses) {
              hasInvalidRemovedLine = true;
            } else {
              removedActionIds.add(extractActionId(remUses[1]));
            }
          }
          let addedBlocked = false;
          for (const line of addedLines) {
            if (/^\+\s*(?:#|$)/.test(line)) continue;
            if (
              /\bpull_request_target\b/.test(line) ||
              /^\+\s*(?:permissions\s*:\s*['"]?write-all['"]?|(?:contents|actions|id-token|packages|deployments|security-events|statuses|checks|pull-requests|issues)\s*:\s*['"]?write['"]?)/.test(
                line
              )
            ) {
              reasons.push(`workflow-privilege-escalation:${filename}`);
              addedBlocked = true;
              break;
            }
            const usesMatch = line.match(/^\+\s*(?:-\s*)?uses:\s*([^\s#]+)/);
            if (!usesMatch) {
              reasons.push(`workflow-script-added:${filename}`);
              addedBlocked = true;
              break;
            }
            const refSpec = usesMatch[1]?.replace(/^['"]|['"]$/g, "") || "";
            if (!refSpec || refSpec.startsWith("./")) {
              reasons.push(`unpinned-workflow-action:${filename}`);
              addedBlocked = true;
              break;
            }
            const validPinned = refSpec.startsWith("docker://")
              ? /@sha256:[0-9a-f]{64}$/i.test(refSpec) && !/@sha256:0{64}$/i.test(refSpec)
              : /@[0-9a-f]{40}$/i.test(refSpec) && !/@0{40}$/.test(refSpec);
            if (!validPinned) {
              reasons.push(`unpinned-workflow-action:${filename}`);
              addedBlocked = true;
              break;
            }
            if (removedActionIds.size > 0 && !removedActionIds.has(extractActionId(refSpec))) {
              reasons.push(`workflow-action-swapped:${filename}`);
              addedBlocked = true;
              break;
            }
          }
          if (!addedBlocked && hasInvalidRemovedLine) {
            reasons.push(`workflow-script-removed:${filename}`);
          }
        } else if (PACKAGE_JSON_PATH_RE.test(filename)) {
          if (addedLines.some((line) => LIFECYCLE_SCRIPT_RE.test(line))) {
            reasons.push(`package-lifecycle-script-modified:${filename}`);
          } else {
            let inScriptsOrBinBlock = false;
            let scriptModified = false;
            for (const rawLine of rawLines) {
              if (rawLine.startsWith("@@")) {
                inScriptsOrBinBlock = /"(?:scripts|bin)"\s*:\s*\{/.test(rawLine);
                continue;
              }
              if (rawLine.startsWith("+++") || rawLine.startsWith("---")) continue;
              const contentLine = rawLine.slice(1);
              if (/^\s*"(?:scripts|bin)"\s*:/.test(contentLine)) {
                if (rawLine.startsWith("+")) {
                  scriptModified = true;
                  break;
                }
                inScriptsOrBinBlock = /\{\s*$/.test(contentLine) || !/\}/.test(contentLine);
                continue;
              }
              if (inScriptsOrBinBlock) {
                if (rawLine.startsWith("+") && /\S/.test(contentLine)) {
                  scriptModified = true;
                  break;
                }
                if (/^\s*\}/.test(contentLine)) {
                  inScriptsOrBinBlock = false;
                }
              }
              if (rawLine.startsWith("+") && /\S/.test(contentLine)) {
                if (/^\s*\},?\s*$/.test(contentLine) || ALLOWED_DEPENDABOT_DEP_BLOCK_KEY_RE.test(contentLine)) {
                  continue;
                }
                const kv = contentLine.match(/^\s*"([^"\\]+)"\s*:\s*"((?:\\.|[^"\\])*)"\s*,?\s*$/);
                if (!kv || !isAllowedDependabotPackageJsonValue(kv[1], kv[2])) {
                  scriptModified = true;
                  break;
                }
              }
            }
            if (scriptModified) {
              reasons.push(`package-script-modified:${filename}`);
            }
          }
        } else if (!PURE_LOCKFILE_PATH_RE.test(filename)) {
          reasons.push(`uninspected-manifest-patch:${filename}`);
        }
      }
    }
  }

  const isDiffStrictlyEggyFirstParty =
    changedFiles.length > 0 &&
    changedFiles.every((file) => {
      const filename = String(file?.filename ?? "").trim();
      if (PURE_LOCKFILE_PATH_RE.test(filename)) return true;
      if (typeof file?.patch !== "string" || !file.patch.trim()) return false;
      const added = file.patch
        .split(/\r?\n/)
        .filter((l) => l.startsWith("+") && !l.startsWith("+++") && !/^\+\s*(?:#|\},?|$)/.test(l));
      if (WORKFLOW_FILE_PATH_RE.test(filename)) {
        return added.length > 0 && added.every((l) => /^\+\s*(?:-\s*)?uses:\s*['"]?eggysh\/[a-z0-9._-]+@/i.test(l));
      }
      if (PACKAGE_JSON_PATH_RE.test(filename)) {
        return (
          added.length > 0 &&
          added.every(
            (l) =>
              ALLOWED_DEPENDABOT_DEP_BLOCK_KEY_RE.test(l.slice(1)) ||
              /^\+\s*"@eggysh\/[a-z0-9._-]+"\s*:/.test(l)
          )
        );
      }
      return false;
    });

  const messages = commitMessages.map((msg) => String(msg ?? "").trim()).filter(Boolean);
  const claimsEggyFirstParty =
    messages.length > 0 &&
    messages.every((msg) => isOfficialEggyFirstPartyDependabotUpdate(splitCommitTitleAndBody(msg)));
  if (claimsEggyFirstParty && !isDiffStrictlyEggyFirstParty) {
    reasons.push("eggy-first-party-diff-mismatch");
  }
  const isEggyFirstPartyOnly = claimsEggyFirstParty && isDiffStrictlyEggyFirstParty;

  if (policy.autoMergeOnlyMinorPatch && !isEggyFirstPartyOnly) {
    if (messages.some((msg) => hasMajorVersionBumpMessage(msg))) {
      reasons.push("major-version-bump-detected");
    } else if (
      messages.length === 0 ||
      messages.some((msg) => !isDependabotPrSafeMinorOrPatch(splitCommitTitleAndBody(msg)))
    ) {
      reasons.push("unverified-or-non-minor-patch-version-bump");
    }
  }

  const hasSecurityAlert =
    labelsLower.has("security") ||
    commitMessages.some((msg) => SECURITY_ALERT_RE.test(String(msg ?? "")));

  return {
    safeForAutoMerge: reasons.length === 0,
    hasSecurityAlert,
    isEggyFirstPartyOnly,
    reasons,
  };
}

function isStableNonDowngradeEggySemverPair(rawFrom, rawTo) {
  const cleanFrom = trimVersionTokenEdgePunctuation(rawFrom);
  const cleanTo = trimVersionTokenEdgePunctuation(rawTo);
  const parsedFrom = STRICT_SEMVER_VERSION_RE.exec(cleanFrom);
  const parsedTo = STABLE_SEMVER_VERSION_RE.exec(cleanTo);
  if (!parsedFrom || !parsedTo) return false;
  const fromMajor = Number(parsedFrom[1]);
  const fromMinor = Number(parsedFrom[2]);
  const fromPatch = Number(parsedFrom[3] ?? "0");
  const toMajor = Number(parsedTo[1]);
  const toMinor = Number(parsedTo[2]);
  const toPatch = Number(parsedTo[3] ?? "0");
  if (
    !Number.isSafeInteger(fromMajor) ||
    !Number.isSafeInteger(fromMinor) ||
    !Number.isSafeInteger(fromPatch) ||
    !Number.isSafeInteger(toMajor) ||
    !Number.isSafeInteger(toMinor) ||
    !Number.isSafeInteger(toPatch)
  ) {
    return false;
  }
  if (toMajor !== fromMajor) return toMajor > fromMajor;
  if (toMinor !== fromMinor) return toMinor > fromMinor;
  return toPatch >= fromPatch;
}

export function isOfficialEggyFirstPartyDependabotUpdate({ title = "", headRef: _headRef = "", body = "" } = {}) {
  const cleanTitle = String(title ?? "").trim();
  const cleanBody = String(body ?? "").trim();
  if (!cleanTitle) return false;

  const combined = `${cleanTitle}\n${cleanBody}`;
  if (
    /\bbreaking\b/i.test(cleanTitle) ||
    /^[a-z][a-z0-9-]*(?:\([^)]+\))?!:/m.test(combined) ||
    /\bBREAKING CHANGE\b/.test(combined)
  ) {
    return false;
  }

  const updateLines = [];
  if (cleanBody) {
    for (const rawLine of cleanBody.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (DEPENDABOT_UPDATE_LINE_RE.test(line) && !DEPENDABOT_GROUP_UPDATE_LINE_RE.test(line)) {
        updateLines.push(line);
      }
    }
  }

  const singleMatch = OFFICIAL_EGGY_SINGLE_BUMP_RE.exec(cleanTitle);
  if (singleMatch) {
    if (!isStableNonDowngradeEggySemverPair(singleMatch[2] ?? "", singleMatch[3] ?? "")) {
      return false;
    }
    for (const line of updateLines) {
      const lineMatch = OFFICIAL_EGGY_UPDATES_LINE_RE.exec(line);
      if (!lineMatch || !isStableNonDowngradeEggySemverPair(lineMatch[2] ?? "", lineMatch[3] ?? "")) {
        return false;
      }
    }
    return true;
  }

  if (OFFICIAL_EGGY_GROUP_TITLE_RE.test(cleanTitle)) {
    if (updateLines.length === 0) return false;
    for (const line of updateLines) {
      const lineMatch = OFFICIAL_EGGY_UPDATES_LINE_RE.exec(line);
      if (!lineMatch || !isStableNonDowngradeEggySemverPair(lineMatch[2] ?? "", lineMatch[3] ?? "")) {
        return false;
      }
    }
    return true;
  }

  return false;
}

/**
 * Build the complete target-branch governance matrix from configurable inputs
 * (with sensible defaults) plus optional `branch-matrix` JSON overrides.
 */
export function buildBranchMatrix({
  mainBranch = "main",
  devBranch = "dev",
  releaseBranch = "release/v*",
  hotfixBranch = "hotfix",
  dependabotPoolBranch = null,
  mainAllowedSources,
  mainAllowedPrefixes,
  devAllowedSources,
  devAllowedPrefixes,
  hotfixAllowedPrefixes,
  devAllowedBots,
  branchMatrixJson = "",
  allowedTypes = DEFAULT_COMMIT_TYPES,
} = {}) {
  const validMain = validateBranchName(mainBranch, "main-branch");
  const validDev = validateBranchName(devBranch, "dev-branch");
  if (validDev === validMain) {
    throw new GitOpsError("'dev-branch' and 'main-branch' must be different branches.");
  }

  const validReleaseStem =
    releaseBranch === undefined || releaseBranch === null || String(releaseBranch).trim() === ""
      ? "release"
      : extractVersionedBranchStem(releaseBranch, "release-branch") || "release";
  if (validReleaseStem === validMain || validReleaseStem === validDev) {
    throw new GitOpsError("'release-branch' stem must be different from 'main-branch' and 'dev-branch'.");
  }

  let validHotfix = null;
  if (
    hotfixBranch !== undefined &&
    hotfixBranch !== null &&
    String(hotfixBranch).trim() !== "" &&
    !isNoneKeyword(hotfixBranch)
  ) {
    validHotfix = extractVersionedBranchStem(hotfixBranch, "hotfix-branch");
    if (validHotfix === validMain || validHotfix === validDev) {
      throw new GitOpsError("'hotfix-branch' must be different from 'main-branch' and 'dev-branch'.");
    }
  }

  // "development" is automatically recognized as an optional alias of "dev".
  const devTargetCandidates =
    validDev === "dev"
      ? ["dev", "development"]
      : validDev === "development"
        ? ["development", "dev"]
        : [validDev];

  const defaultMainSources = [...new Set([...(validHotfix ? [validHotfix] : [])])];
  const defaultMainPrefixes = [
    ...new Set([
      `${validReleaseStem}/`,
      ...(validHotfix ? [...DEFAULT_MAIN_ALLOWED_PREFIXES, `${validHotfix}/`] : []),
    ]),
  ];
  const resolvedMainSources = parseBranchList(
    mainAllowedSources,
    defaultMainSources,
    "main-allowed-sources"
  );
  const resolvedMainPrefixes = parsePrefixList(
    mainAllowedPrefixes,
    defaultMainPrefixes,
    "main-allowed-prefixes"
  );

  const resolvedDevSources = parseBranchList(
    devAllowedSources,
    [validMain],
    "dev-allowed-sources"
  );
  const defaultDevPrefixes = allowedTypes.flatMap((t) => [`${t}/`, `${t}-breaking/`]);
  const resolvedDevPrefixes = parsePrefixList(
    devAllowedPrefixes,
    defaultDevPrefixes,
    "dev-allowed-prefixes"
  );
  const resolvedHotfixPrefixes = parsePrefixList(
    hotfixAllowedPrefixes,
    DEFAULT_HOTFIX_ALLOWED_PREFIXES,
    "hotfix-allowed-prefixes"
  );
  // Strict Eggy SOP invariant: `hotfix/*` and `release/*` branches accept ONLY non-breaking `fix/` task branches.
  const clampedHotfixPrefixes = resolvedHotfixPrefixes.filter((p) => p === "fix/");
  const enforcedHotfixPrefixes =
    clampedHotfixPrefixes.length > 0 ? clampedHotfixPrefixes : [...DEFAULT_HOTFIX_ALLOWED_PREFIXES];
  const resolvedDevBots = parseBotRules(devAllowedBots, DEFAULT_DEV_ALLOWED_BOTS);

  const targets = new Map();

  for (const devTarget of devTargetCandidates) {
    targets.set(devTarget, {
      kind: "integration",
      allowedSources: [...resolvedDevSources],
      allowedPrefixes: [...resolvedDevPrefixes],
      allowedBots: [...resolvedDevBots],
      sameRepoForSources: true,
    });
  }

  if (validHotfix) {
    targets.set(validHotfix, {
      kind: "hotfix",
      allowedSources: [],
      allowedPrefixes: [...enforcedHotfixPrefixes],
      allowedBots: [],
      sameRepoForSources: true,
    });
  }

  targets.set(validMain, {
    kind: "release",
    allowedSources: [...resolvedMainSources],
    allowedPrefixes: [...resolvedMainPrefixes],
    allowedBots: [],
    sameRepoForSources: true,
  });

  if (branchMatrixJson && String(branchMatrixJson).trim()) {
    let parsedJson;
    try {
      parsedJson = JSON.parse(String(branchMatrixJson));
    } catch {
      throw new GitOpsError("Invalid JSON in 'branch-matrix' input.");
    }
    if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
      throw new GitOpsError("'branch-matrix' must be a JSON object mapping target branches to rules.");
    }

    for (const [rawTarget, rawRule] of Object.entries(parsedJson)) {
      if (FORBIDDEN_OBJECT_KEYS.has(rawTarget)) {
        throw new GitOpsError(`Forbidden key '${rawTarget}' in 'branch-matrix'.`);
      }
      const targetName = validateBranchName(rawTarget, "branch-matrix target");
      if (rawRule === null || rawRule === false) {
        targets.delete(targetName);
        continue;
      }
      if (typeof rawRule !== "object" || Array.isArray(rawRule)) {
        throw new GitOpsError(`Rule for '${targetName}' in 'branch-matrix' must be an object.`);
      }
      const existing = targets.get(targetName) || {
        kind: "integration",
        allowedSources: [],
        allowedPrefixes: [],
        allowedBots: [],
        sameRepoForSources: true,
      };
      const kind = rawRule.kind ? String(rawRule.kind).trim() : existing.kind;
      if (!["release", "hotfix", "integration"].includes(kind)) {
        throw new GitOpsError(
          `Invalid kind '${kind}' for '${targetName}' in 'branch-matrix' (expected 'release', 'hotfix', or 'integration').`
        );
      }
      const isImmutableFixOnlyTarget =
        kind === "hotfix" ||
        isReleaseStagingBranch(targetName, validReleaseStem) ||
        targetName.startsWith(`${validReleaseStem}/`) ||
        (validHotfix !== null &&
          (targetName === validHotfix ||
            isHotfixStagingBranch(targetName, validHotfix) ||
            targetName.startsWith(`${validHotfix}/`)));
      if (isImmutableFixOnlyTarget) {
        targets.set(targetName, {
          kind: "hotfix",
          allowedSources: [],
          allowedPrefixes: [...DEFAULT_HOTFIX_ALLOWED_PREFIXES],
          allowedBots: [],
          sameRepoForSources: true,
        });
      } else {
        targets.set(targetName, {
          kind,
          allowedSources:
            rawRule.allowedSources !== undefined
              ? Array.isArray(rawRule.allowedSources)
                ? rawRule.allowedSources.map((s) => validateBranchName(s, `${targetName}.allowedSources`))
                : parseBranchList(rawRule.allowedSources, [], `${targetName}.allowedSources`)
              : existing.allowedSources,
          allowedPrefixes:
            rawRule.allowedPrefixes !== undefined
              ? Array.isArray(rawRule.allowedPrefixes)
                ? rawRule.allowedPrefixes.map((p) => validateBranchPrefix(p, `${targetName}.allowedPrefixes`))
                : parsePrefixList(rawRule.allowedPrefixes, [], `${targetName}.allowedPrefixes`)
              : existing.allowedPrefixes,
          allowedBots:
            rawRule.allowedBots !== undefined
              ? parseBotRules(rawRule.allowedBots, [])
              : existing.allowedBots,
          sameRepoForSources:
            rawRule.sameRepoForSources !== undefined
              ? Boolean(rawRule.sameRepoForSources)
              : existing.sameRepoForSources,
        });
      }
    }
  }

  let validPoolBranch = null;
  if (
    dependabotPoolBranch !== undefined &&
    dependabotPoolBranch !== null &&
    String(dependabotPoolBranch).trim() !== "" &&
    !isNoneKeyword(dependabotPoolBranch)
  ) {
    validPoolBranch = validateDependabotPoolBranch(dependabotPoolBranch, {
      mainBranch: validMain,
      devBranch: validDev,
      hotfixBranch: validHotfix,
      releaseStem: validReleaseStem,
      allowedTypes,
    });
    targets.set(validPoolBranch, {
      kind: "integration",
      allowedSources: [],
      allowedPrefixes: [],
      allowedBots: [...resolvedDevBots],
      sameRepoForSources: true,
    });
  }

  return {
    mainBranch: validMain,
    devBranch: validDev,
    releaseBranch: validReleaseStem,
    hotfixBranch: validHotfix,
    dependabotPoolBranch: validPoolBranch,
    devCandidates: devTargetCandidates,
    targets,
  };
}

export function parseAllowedTypes(raw) {
  if (Array.isArray(raw)) {
    return parseAllowedTypes(raw.join(","));
  }
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return [...DEFAULT_COMMIT_TYPES];

  const items = trimmed
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  if (items.length === 0) {
    throw new GitOpsError(`Invalid allowed-types: '${raw}'.`);
  }

  for (const token of items) {
    if (!VALID_TYPE_TOKEN_RE.test(token) || token === "release") {
      throw new GitOpsError(`Invalid commit type '${token}' in allowed-types.`);
    }
  }

  return [...new Set(items)];
}

export function parseAuthorAssociations(raw) {
  if (Array.isArray(raw)) {
    return parseAuthorAssociations(raw.join(","));
  }
  const trimmed = String(raw || "").trim();
  if (!trimmed) return new Set(DEFAULT_BRANCH_AUTHOR_ASSOCIATIONS);
  const items = trimmed
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  if (items.includes("ALL") || items.includes("*")) return new Set(["*"]);
  const valid = items.filter((s) => /^[A-Z_]{2,32}$/.test(s));
  if (valid.length === 0) {
    throw new GitOpsError(`Invalid branch-author-associations: '${raw}'.`);
  }
  return new Set(valid);
}

export const REVIEWER_PROVIDERS = ["coderabbit", "greptile", "cursor", "copilot", "gemini", "claude", "none"];

const MAX_EGGY_CONFIG_BYTES = 16_384;
const UTF8_ENCODER = new TextEncoder();
const TRUSTED_PRE_RELEASE_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const TRUSTED_PRE_RELEASE_BOTS = new Set([
  "eggysh[bot]",
  "eggysh-hot[bot]",
  "eggysh-stg[bot]",
  "eggysh-dev[bot]",
  "eggysh-local[bot]",
  "dependabot[bot]",
  "renovate[bot]",
  "step-security-bot[bot]",
  "coderabbitai[bot]",
  "greptile-apps[bot]",
  "cursor[bot]",
  "copilot-pull-request-reviewer[bot]",
  "gemini-code-assist[bot]",
  "claude[bot]",
  "codecov[bot]",
  "mergify[bot]",
  "github-actions[bot]",
]);

export function clampPreReleaseDevGitopsConfig(resolved) {
  if (!resolved) return resolved;
  const safeAssocs = new Set();
  for (const assoc of resolved.branchAuthorAssociations || []) {
    if (TRUSTED_PRE_RELEASE_ASSOCIATIONS.has(assoc)) {
      safeAssocs.add(assoc);
    }
  }
  if (safeAssocs.size === 0) {
    safeAssocs.add("OWNER");
    safeAssocs.add("MEMBER");
    safeAssocs.add("COLLABORATOR");
  }

  const clampedTargets = new Map(resolved.branchMatrix.targets);
  for (const [targetName, rule] of clampedTargets.entries()) {
    clampedTargets.set(targetName, {
      ...rule,
      sameRepoForSources: true,
      allowedBots: (rule.allowedBots || []).filter(
        (bot) => bot.actor !== null && TRUSTED_PRE_RELEASE_BOTS.has(String(bot.actor).toLowerCase())
      ),
    });
  }

  return {
    ...resolved,
    gitopsMode: "action",
    devQueueLock: resolved.devQueueLock === "off" ? "branch" : resolved.devQueueLock,
    dependabotMode: resolved.dependabotMode === "auto-merge" ? "draft-pool" : resolved.dependabotMode,
    branchAuthorAssociations: safeAssocs,
    branchMatrix: {
      ...resolved.branchMatrix,
      targets: clampedTargets,
    },
  };
}

const VALID_DEPENDABOT_PROMOTE_MODES = new Set(["rolling-pr", "manual", "auto-merge"]);
const VALID_DEPENDABOT_PROMOTE_SCHEDULES = new Set([
  "daily",
  "weekly",
  "biweekly",
  "monthly",
  "manual",
]);
const VALID_DEPENDABOT_PROMOTE_DAYS = new Set([
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
]);

function parseDependabotPromote(raw) {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new GitOpsError("Invalid 'dependabotPromote' in .github/eggy.json: must be an object.");
  }
  const result = {};
  if (raw.mode !== undefined && raw.mode !== null && String(raw.mode).trim() !== "") {
    const mode = String(raw.mode).trim().toLowerCase();
    if (!VALID_DEPENDABOT_PROMOTE_MODES.has(mode)) {
      throw new GitOpsError(
        `Invalid 'dependabotPromote.mode' '${mode}' in .github/eggy.json (expected 'rolling-pr', 'manual', or 'auto-merge').`
      );
    }
    result.mode = mode;
  }
  if (raw.schedule !== undefined && raw.schedule !== null && String(raw.schedule).trim() !== "") {
    const schedule = String(raw.schedule).trim().toLowerCase();
    if (!VALID_DEPENDABOT_PROMOTE_SCHEDULES.has(schedule)) {
      throw new GitOpsError(
        `Invalid 'dependabotPromote.schedule' '${schedule}' in .github/eggy.json (expected 'daily', 'weekly', 'biweekly', 'monthly', or 'manual').`
      );
    }
    result.schedule = schedule;
  }
  if (raw.day !== undefined && raw.day !== null && String(raw.day).trim() !== "") {
    const day = String(raw.day).trim().toLowerCase();
    if (!VALID_DEPENDABOT_PROMOTE_DAYS.has(day)) {
      throw new GitOpsError(
        `Invalid 'dependabotPromote.day' '${day}' in .github/eggy.json (expected a weekday name, e.g. 'wednesday').`
      );
    }
    result.day = day;
  }
  if (raw.poolSoakHours !== undefined && raw.poolSoakHours !== null) {
    const soak = Number(raw.poolSoakHours);
    if (!Number.isFinite(soak) || soak < 0 || soak > 720) {
      throw new GitOpsError("Invalid 'dependabotPromote.poolSoakHours' in .github/eggy.json (expected 0..720).");
    }
    result.poolSoakHours = Math.floor(soak);
  }
  if (raw.dormancyDays !== undefined && raw.dormancyDays !== null) {
    const dormancy = Number(raw.dormancyDays);
    if (!Number.isFinite(dormancy) || dormancy < 0 || dormancy > 365) {
      throw new GitOpsError("Invalid 'dependabotPromote.dormancyDays' in .github/eggy.json (expected 0..365).");
    }
    result.dormancyDays = Math.floor(dormancy);
  }
  if (typeof raw.blockOnWorkflowScriptChange === "boolean") {
    result.blockOnWorkflowScriptChange = raw.blockOnWorkflowScriptChange;
  }
  if (typeof raw.autoMergeOnlyMinorPatch === "boolean") {
    result.autoMergeOnlyMinorPatch = raw.autoMergeOnlyMinorPatch;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

export function resolveRepoEggyConfig(rawJson) {
  if (!rawJson || !String(rawJson).trim()) {
    return null;
  }
  const text = String(rawJson);
  if (UTF8_ENCODER.encode(text).byteLength > MAX_EGGY_CONFIG_BYTES) {
    throw new GitOpsError(`.github/eggy.json exceeds ${MAX_EGGY_CONFIG_BYTES} bytes limit.`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text, (key, value) =>
      key === "__proto__" || key === "constructor" || key === "prototype" ? undefined : value
    );
  } catch {
    throw new GitOpsError("Invalid JSON in .github/eggy.json.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new GitOpsError(".github/eggy.json must be a JSON object.");
  }

  const allowedTypes = parseAllowedTypes(parsed.allowedTypes);
  const dependabotMode =
    parsed.dependabotMode === "auto-merge"
      ? "auto-merge"
      : parsed.dependabotMode === "branch-pool"
        ? "branch-pool"
        : "draft-pool";
  const rawPoolBranch =
    dependabotMode === "branch-pool"
      ? typeof parsed.dependabotPoolBranch === "string" && parsed.dependabotPoolBranch.trim()
        ? parsed.dependabotPoolBranch
        : DEFAULT_DEPENDABOT_POOL_BRANCH
      : null;

  const branchMatrix = buildBranchMatrix({
    mainBranch: typeof parsed.mainBranch === "string" ? parsed.mainBranch : "main",
    devBranch: typeof parsed.devBranch === "string" ? parsed.devBranch : "dev",
    releaseBranch:
      typeof parsed.releaseBranch === "string" ? parsed.releaseBranch : "release/v*",
    hotfixBranch:
      parsed.hotfixBranch === null
        ? "none"
        : typeof parsed.hotfixBranch === "string"
          ? parsed.hotfixBranch
          : "hotfix",
    dependabotPoolBranch: rawPoolBranch,
    mainAllowedSources: parsed.mainAllowedSources,
    mainAllowedPrefixes: parsed.mainAllowedPrefixes,
    devAllowedSources: parsed.devAllowedSources,
    devAllowedPrefixes: parsed.devAllowedPrefixes,
    hotfixAllowedPrefixes: parsed.hotfixAllowedPrefixes,
    devAllowedBots: parsed.devAllowedBots,
    branchMatrixJson: parsed.branchMatrix ? JSON.stringify(parsed.branchMatrix) : "",
    allowedTypes,
  });

  const requiredChecks = Array.isArray(parsed.requiredChecks)
    ? parsed.requiredChecks.map((s) => String(s).trim()).filter(Boolean)
    : typeof parsed.requiredChecks === "string"
      ? parsed.requiredChecks
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

  const botReviewer = typeof parsed.botReviewer === "string" && parsed.botReviewer.trim() ? parsed.botReviewer.trim() : undefined;
  const revRaw = parsed.reviewer && typeof parsed.reviewer === "object" && !Array.isArray(parsed.reviewer) ? parsed.reviewer.provider : undefined;
  const reviewerProvider = typeof revRaw === "string" && REVIEWER_PROVIDERS.includes(revRaw.trim().toLowerCase()) ? revRaw.trim().toLowerCase() : undefined;
  const mergerProv = parsed.merger && typeof parsed.merger === "object" && !Array.isArray(parsed.merger) ? parsed.merger.provider : undefined;
  const autoMerge = typeof parsed.autoMerge === "boolean" ? parsed.autoMerge : mergerProv === "none" || mergerProv === "mergify" ? false : true;
  const accountType =
    parsed.accountType === "organization"
      ? "organization"
      : parsed.accountType === "personal"
        ? "personal"
        : undefined;
  const gitopsMode =
    parsed.gitopsMode === "app" ||
    parsed.gitopsMode === "actions" ||
    parsed.gitopsMode === "unified-action"
      ? parsed.gitopsMode
      : undefined;
  const devQueueLock =
    parsed.devQueueLock === "all" ||
    parsed.devQueueLock === "ready-only" ||
    parsed.devQueueLock === "off"
      ? parsed.devQueueLock
      : accountType === "organization"
        ? "ready-only"
        : undefined;
  const dependabotPromote = parseDependabotPromote(parsed.dependabotPromote);
  return {
    mainBranch: branchMatrix.mainBranch,
    devBranch: branchMatrix.devBranch,
    releaseBranch: branchMatrix.releaseBranch,
    hotfixBranch: branchMatrix.hotfixBranch,
    dependabotPoolBranch: branchMatrix.dependabotPoolBranch ?? null,
    branchMatrix,
    allowedTypes,
    syncFloatingTags: parsed.syncFloatingTags !== false,
    branchAuthorAssociations: parseAuthorAssociations(parsed.branchAuthorAssociations),
    requiredChecks,
    autoMerge,
    dependabotMode,
    ...(botReviewer ? { botReviewer } : {}),
    ...(reviewerProvider ? { reviewerProvider } : {}),
    ...(dependabotPromote ? { dependabotPromote } : {}),
    ...(accountType ? { accountType } : {}),
    ...(gitopsMode ? { gitopsMode } : {}),
    ...(devQueueLock ? { devQueueLock } : {}),
  };
}

function boundedBody(rawBody) {
  const str = String(rawBody ?? "");
  return str.length > MAX_BODY_LENGTH ? str.slice(0, MAX_BODY_LENGTH) : str;
}

export function parseSemver(raw) {
  const text = String(raw ?? "").trim();
  if (text.length > 64) return null;
  const match = text.match(SEMVER_RE);
  if (!match) return null;
  return {
    version: `${match[1]}.${match[2]}.${match[3]}${match[4] ? `-${match[4]}.${match[5]}` : ""}`,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prereleaseChannel: match[4] || null,
    prereleaseNumber: match[5] !== undefined ? Number(match[5]) : null,
  };
}

export function compareSemver(a, b) {
  const pa = typeof a === "string" ? parseSemver(a) : a;
  const pb = typeof b === "string" ? parseSemver(b) : b;
  if (!pa || !pb) {
    throw new GitOpsError(`Invalid SemVer comparison: '${a}' vs '${b}'.`);
  }

  for (const field of ["major", "minor", "patch"]) {
    if (pa[field] !== pb[field]) return pa[field] > pb[field] ? 1 : -1;
  }

  if (!pa.prereleaseChannel && !pb.prereleaseChannel) return 0;
  if (!pa.prereleaseChannel) return 1;
  if (!pb.prereleaseChannel) return -1;

  if (pa.prereleaseChannel !== pb.prereleaseChannel) {
    return pa.prereleaseChannel > pb.prereleaseChannel ? 1 : -1;
  }
  if (pa.prereleaseNumber !== pb.prereleaseNumber) {
    return pa.prereleaseNumber > pb.prereleaseNumber ? 1 : -1;
  }
  return 0;
}

export function findLatestVersion(tagNames, { stableOnly = false } = {}) {
  const parsed = [];
  for (const raw of tagNames || []) {
    const text = String(typeof raw === "string" ? raw : raw?.name ?? "").trim();
    if (!text.startsWith("v")) continue;
    const sv = parseSemver(text.slice(1));
    if (!sv || `v${sv.version}` !== text) continue;
    if (stableOnly && sv.prereleaseChannel) continue;
    parsed.push(sv);
  }
  if (parsed.length === 0) return null;
  parsed.sort((a, b) => compareSemver(b, a));
  return parsed[0];
}

export function suggestNextPatchVersion(latest) {
  const sv = typeof latest === "string" ? parseSemver(latest) : latest;
  if (!sv) return "0.1.0";
  if (sv.prereleaseChannel) {
    return `${sv.major}.${sv.minor}.${sv.patch}-${sv.prereleaseChannel}.${sv.prereleaseNumber + 1}`;
  }
  return `${sv.major}.${sv.minor}.${sv.patch + 1}`;
}

export function toBranchSlug(description) {
  const slug = String(description ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56)
    .replace(/-+$/g, "");
  return slug || "task";
}

export function parseIssueOrPrTitle(rawTitle, allowedTypes = DEFAULT_COMMIT_TYPES) {
  const title = String(rawTitle ?? "").trim();
  if (!title || title.length > MAX_TITLE_LENGTH) {
    throw new GitOpsError(
      `Issue/PR title must be between 1 and ${MAX_TITLE_LENGTH} characters.`
    );
  }

  const safeTypes = (allowedTypes || DEFAULT_COMMIT_TYPES).filter(
    (t) => VALID_TYPE_TOKEN_RE.test(t) && t !== "release"
  );
  const types = safeTypes.length > 0 ? safeTypes : DEFAULT_COMMIT_TYPES;

  const releaseMatch = title.match(RELEASE_TITLE_RE);
  if (releaseMatch) {
    const semver = parseSemver(releaseMatch[1]);
    return {
      kind: "release",
      title,
      version: semver.version,
      tag: `v${semver.version}`,
      semver,
    };
  }

  const workRe = new RegExp(
    `^(${types.join("|")})(?:\\(([a-z0-9._-]{1,32})\\))?(!)?: ([^\\s].*)$`
  );
  const workMatch = title.match(workRe);
  if (workMatch) {
    const [, type, scope, bang, description] = workMatch;
    const cleanDesc = description.trim();
    const typePrefix = bang ? `${type}-breaking` : type;
    return {
      kind: "work",
      title,
      type,
      scope: scope || null,
      breaking: Boolean(bang),
      description: cleanDesc,
      branchName: scope
        ? `${typePrefix}/${toBranchSlug(scope)}/${toBranchSlug(cleanDesc)}`
        : `${typePrefix}/${toBranchSlug(cleanDesc)}`,
    };
  }

  throw new GitOpsError(
    `Invalid title "${title}". Regular titles must start with a Conventional Commit prefix (${types.join(", ")}) — e.g. "chore: update md files" — and release titles must use "release: v<major>.<minor>.<patch>" (e.g. "release: v1.0.0").`
  );
}

export function parseReleaseCommitSubject(rawSubject, mainBranch = "main") {
  const subject = String(rawSubject ?? "").trim();
  if (!subject || subject.length > MAX_TITLE_LENGTH) {
    throw new GitOpsError(`Invalid release commit subject length on '${mainBranch}'.`);
  }
  const match = subject.match(RELEASE_COMMIT_SUBJECT_RE);
  if (!match) {
    throw new GitOpsError(
      `HEAD commit on '${mainBranch}' must follow "release: v<version>" (got "${subject}").`
    );
  }
  const semver = parseSemver(match[1]);
  return { version: semver.version, tag: `v${semver.version}`, semver };
}

export function stripHtmlComments(text) {
  let current = boundedBody(text);
  while (true) {
    const start = current.indexOf("<!--");
    if (start === -1) break;
    const endStd = current.indexOf("-->", start + 4);
    const endBang = current.indexOf("--!>", start + 4);
    let endIdx = -1;
    let endLen = 0;
    if (endStd !== -1 && (endBang === -1 || endStd < endBang)) {
      endIdx = endStd;
      endLen = 3;
    } else if (endBang !== -1) {
      endIdx = endBang;
      endLen = 4;
    }
    if (endIdx === -1) {
      current = current.slice(0, start);
      break;
    }
    current = current.slice(0, start) + current.slice(endIdx + endLen);
  }
  return current;
}

export function extractLinkedIssueNumbers(rawBody) {
  const clean = stripHtmlComments(rawBody);
  const fromIssuesBlock = new Set();

  const lines = clean.split(/\r?\n/);
  let inIssuesBlock = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^issues\s*:/i.test(trimmed)) {
      inIssuesBlock = true;
      for (const m of trimmed.matchAll(/#(\d+)\b/g)) fromIssuesBlock.add(Number(m[1]));
      continue;
    }
    if (inIssuesBlock) {
      if (/^(?:commits?|release\s+notes?|summary|---+|##+\s)/i.test(trimmed)) {
        inIssuesBlock = false;
        continue;
      }
      if (trimmed === "") {
        if (fromIssuesBlock.size > 0) {
          inIssuesBlock = false;
        }
        continue;
      }
      if (!/^[-*]\s/.test(trimmed)) {
        inIssuesBlock = false;
        continue;
      }
      for (const m of trimmed.matchAll(/#(\d+)\b/g)) fromIssuesBlock.add(Number(m[1]));
    }
  }

  if (fromIssuesBlock.size > 0) {
    return [...fromIssuesBlock];
  }

  const fromKeywords = new Set();
  for (const match of clean.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)\b/gi)) {
    fromKeywords.add(Number(match[1]));
  }
  return [...fromKeywords];
}

export function extractReleaseSummary(rawBody, { stripBreakingLines = false } = {}) {
  const clean = stripHtmlComments(rawBody);
  const lines = clean.split(/\r?\n/);
  const kept = [];
  let skippingListBlock = false;
  let sawListItem = false;

  for (const line of lines) {
    const trimmed = line.trim();

    if (/^\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s*(?:#\d+)?\s*$/i.test(trimmed)) {
      continue;
    }
    if (stripBreakingLines && /^BREAKING[ -]CHANGES?\s*:/i.test(trimmed)) {
      continue;
    }
    if (/^(?:issues?|commits?)\s*:/i.test(trimmed)) {
      skippingListBlock = true;
      sawListItem = false;
      continue;
    }
    if (skippingListBlock) {
      if (/^[-*]\s/.test(trimmed)) {
        sawListItem = true;
        continue;
      }
      if (trimmed === "" && !sawListItem) {
        continue;
      }
      skippingListBlock = false;
      sawListItem = false;
      if (trimmed === "") {
        continue;
      }
    }
    if (/^release\s+notes?\s*:\s*$/i.test(trimmed) || /^##+\s*release\s+notes?\s*$/i.test(trimmed)) {
      continue;
    }
    const inlineMatch = trimmed.match(/^release\s+notes?\s*:\s*(.+)$/i);
    if (inlineMatch) {
      kept.push(inlineMatch[1].trim());
      continue;
    }
    kept.push(line);
  }

  return kept.join("\n").trim();
}

export function extractBreakingNotes(text) {
  const clean = stripHtmlComments(text);
  const notes = [];
  for (const line of clean.split(/\r?\n/)) {
    const m = line.trim().match(/^BREAKING[ -]CHANGES?\s*:\s*(.+)$/);
    if (m) notes.push(m[1].trim());
  }
  return notes;
}

export function hasBreakingChangeMarker(text) {
  return extractBreakingNotes(text).length > 0;
}

export function hasBreakingCommit(commits) {
  return (commits || []).some(
    ({ message }) =>
      /^[a-z][a-z0-9-]*(?:\([^)]+\))?!:/m.test(boundedBody(message)) ||
      hasBreakingChangeMarker(message)
  );
}

function singleLine(text) {
  return String(text ?? "")
    .replace(/<!--/g, "< !--")
    .replace(/--!?>/g, "-- >")
    .replace(/[\r\n]+/g, " ")
    .trim();
}

export function parseReleaseBranchVersion(rawBranch, releaseStem = "release") {
  const text = String(rawBranch ?? "").trim();
  const cleanStem = extractVersionedBranchStem(releaseStem, "release-branch") || "release";
  const prefix = `${cleanStem}/v`;
  if (!text.startsWith(prefix)) return null;
  const candidate = text.slice(prefix.length);
  const semver = parseSemver(candidate);
  if (!semver || `${prefix}${semver.version}` !== text) return null;
  return { version: semver.version, tag: `v${semver.version}`, semver };
}

export function isReleaseStagingBranch(rawBranch, releaseStem = "release") {
  return parseReleaseBranchVersion(rawBranch, releaseStem) !== null;
}

export function parseHotfixBranchVersion(rawBranch, hotfixStem = "hotfix") {
  const text = String(rawBranch ?? "").trim();
  const cleanStem = extractVersionedBranchStem(hotfixStem, "hotfix-branch");
  if (!cleanStem) return null;
  const prefix = `${cleanStem}/v`;
  if (!text.startsWith(prefix)) return null;
  const candidate = text.slice(prefix.length);
  const semver = parseSemver(candidate);
  if (!semver || `${prefix}${semver.version}` !== text) return null;
  return { version: semver.version, tag: `v${semver.version}`, semver };
}

export function isHotfixStagingBranch(rawBranch, hotfixStem = "hotfix") {
  return parseHotfixBranchVersion(rawBranch, hotfixStem) !== null;
}

export function resolveTargetBranchRule(matrix, baseRef) {
  const releaseStem = matrix.releaseBranch || "release";
  // Strict Eggy SOP invariant: evaluate `release/*` and `hotfix/*` BEFORE any custom matrix overrides
  // so `branchMatrixJson` can never widen staging or hotfix branches beyond non-breaking `fix/` only,
  // and reject malformed `<stem>/<non-semver>` targets (e.g. `release/foo`, `release/0.2.0`, `hotfix/foo`).
  if (baseRef.startsWith(`${releaseStem}/`)) {
    if (!isReleaseStagingBranch(baseRef, releaseStem)) {
      return undefined;
    }
    return {
      kind: "hotfix",
      allowedSources: [],
      allowedPrefixes: [...DEFAULT_RELEASE_BRANCH_ALLOWED_PREFIXES],
      allowedBots: [],
      sameRepoForSources: true,
    };
  }
  if (matrix.hotfixBranch && baseRef.startsWith(`${matrix.hotfixBranch}/`)) {
    if (!isHotfixStagingBranch(baseRef, matrix.hotfixBranch)) {
      return undefined;
    }
    return {
      kind: "hotfix",
      allowedSources: [],
      allowedPrefixes: [...DEFAULT_HOTFIX_ALLOWED_PREFIXES],
      allowedBots: [],
      sameRepoForSources: true,
    };
  }
  const direct = matrix.targets.get(baseRef);
  if (direct) {
    if (direct.kind === "hotfix") {
      return {
        kind: "hotfix",
        allowedSources: [],
        allowedPrefixes: [...DEFAULT_HOTFIX_ALLOWED_PREFIXES],
        allowedBots: [],
        sameRepoForSources: true,
      };
    }
    return direct;
  }
  return undefined;
}

const PRESERVED_EGGY_HTML_MARKERS_RE =
  /<!--\s*(?:eggy-sync-meta\s*:[^\n>]*?|eggy-tier3-parked-alert)\s*-->/gi;

export function buildPrDescription({ issue, commits = [], existingBody = "" }) {
  const preservedMarkers = [];
  for (const match of boundedBody(existingBody).matchAll(PRESERVED_EGGY_HTML_MARKERS_RE)) {
    const marker = match[0].trim();
    if (marker && !preservedMarkers.includes(marker)) preservedMarkers.push(marker);
  }

  const breakingSet = [];
  for (const note of extractBreakingNotes(existingBody)) {
    const cleanNote = singleLine(note);
    if (cleanNote && !breakingSet.includes(cleanNote)) breakingSet.push(cleanNote);
  }
  if (issue?.title) {
    const bangIdx = issue.title.indexOf("!: ");
    if (bangIdx > 0) {
      const issueBreaking = singleLine(issue.title.slice(bangIdx + 3));
      if (issueBreaking && !breakingSet.includes(issueBreaking)) breakingSet.push(issueBreaking);
    }
  }
  for (const c of commits || []) {
    const rawMsg = boundedBody(c?.message).trim();
    if (!rawMsg) continue;
    const [firstLine = "", ...rest] = rawMsg.split(/\r?\n/);
    const bangMatch = firstLine.trim().match(/^[a-z][a-z0-9-]*(?:\([^)]+\))?!:\s*(.+)$/);
    if (bangMatch?.[1]) {
      const subj = singleLine(bangMatch[1]);
      if (subj && !breakingSet.includes(subj)) breakingSet.push(subj);
    }
    for (const note of extractBreakingNotes(rest.join("\n"))) {
      const cleanNote = singleLine(note);
      if (cleanNote && !breakingSet.includes(cleanNote)) breakingSet.push(cleanNote);
    }
  }

  const topSections = [];
  if (breakingSet.length > 0) {
    topSections.push(breakingSet.map((n) => `BREAKING CHANGE: ${n}`).join("\n"));
  }

  const extraNotes = extractReleaseSummary(existingBody, { stripBreakingLines: true });
  if (extraNotes) {
    topSections.push(extraNotes);
  }

  const metaSections = [];
  if (issue && typeof issue.number === "number" && issue.title) {
    metaSections.push(`issues:\n- ${singleLine(issue.title)} (#${issue.number})`);
  }

  const commitLines = (commits || [])
    .filter((c) => c && typeof c.sha === "string" && c.sha.length >= 7)
    .map((c) => {
      const subject = singleLine(String(c.message || "").split(/\r?\n/)[0]) || "commit";
      return `- ${subject} (${c.sha.slice(0, 7)})`;
    });

  if (commitLines.length > 0) {
    metaSections.push(`commits:\n${commitLines.join("\n")}`);
  }

  return [...topSections, ...metaSections, ...preservedMarkers].filter(Boolean).join("\n\n");
}

function matchesAnyPrefix(branchName, prefixes) {
  const value = String(branchName ?? "").trim();
  return (prefixes || []).some(
    (prefix) => value.startsWith(prefix) && value.length > prefix.length
  );
}

export function doesWorkBranchMatchParsedTitle(headRef, parsedTitle, linkedIssueNumber = null) {
  const cleanHead = String(headRef ?? "").trim();
  if (!cleanHead || !parsedTitle || parsedTitle.kind !== "work") return false;
  if (cleanHead === parsedTitle.branchName) return true;
  if (
    typeof linkedIssueNumber === "number" &&
    Number.isSafeInteger(linkedIssueNumber) &&
    linkedIssueNumber >= 1 &&
    cleanHead === `${parsedTitle.branchName}-${linkedIssueNumber}`
  ) {
    return true;
  }
  return false;
}

/**
 * Validate all PR governance rules against the resolved configurable branch matrix.
 */
export function validatePullRequest({
  prTitle,
  prBody,
  baseRef,
  headRef,
  mainBranch = "main",
  devBranch = "dev",
  releaseBranch = "release/v*",
  hotfixBranch = "hotfix",
  dependabotPoolBranch = null,
  allowedTypes = DEFAULT_COMMIT_TYPES,
  branchMatrix = null,
  isSameRepo = true,
  authorLogin = "",
  authorType = "",
  linkedIssues = [],
  existingTagNames = [],
  allowedIssueAuthorAssociations = null,
}) {
  const errors = [];
  const title = String(prTitle ?? "").trim();
  const matrix =
    branchMatrix ||
    buildBranchMatrix({
      mainBranch,
      devBranch,
      releaseBranch,
      hotfixBranch,
      dependabotPoolBranch,
      allowedTypes,
    });
  const releaseStem =
    matrix.releaseBranch || extractVersionedBranchStem(releaseBranch, "release-branch") || "release";

  const targetRule = resolveTargetBranchRule(matrix, baseRef);
  if (!targetRule) {
    const allowedTargets = [
      ...[...matrix.targets.keys()].map((b) => `'${b}'`),
      ...(matrix.hotfixBranch ? [`'${matrix.hotfixBranch}/v<semver>'`] : []),
      `'${releaseStem}/v<semver>'`,
    ].join(", ");
    errors.push(`Pull Requests may only target ${allowedTargets} (got '${baseRef}').`);
    return { ok: false, errors, parsedTitle: null };
  }

  const matchedBot = matchTrustedBotRule({
    headRef,
    authorLogin,
    authorType,
    isSameRepo,
    botRules: targetRule.allowedBots,
  });
  if (matchedBot) {
    if (!title || title.length > MAX_TITLE_LENGTH) {
      errors.push(`Bot Pull Request title must be between 1 and ${MAX_TITLE_LENGTH} characters.`);
    } else if (RELEASE_TITLE_RE.test(title) && targetRule.kind !== "release") {
      errors.push(`Bot Pull Request targeting '${baseRef}' must not use a 'release: v...' title.`);
    }
    return { ok: errors.length === 0, errors, parsedTitle: null, isTrustedBot: true };
  }

  const isExactAllowedIntegrationSource =
    targetRule.kind === "integration" && targetRule.allowedSources.includes(headRef);
  if (isExactAllowedIntegrationSource) {
    if (targetRule.sameRepoForSources && !isSameRepo) {
      errors.push(
        `Pull Requests from '${headRef}' into '${baseRef}' must originate from the same repository, not a fork.`
      );
      return { ok: false, errors, parsedTitle: null };
    }
    if (linkedIssues.length > 1) {
      errors.push(
        `1 Pull Request may link at most 1 Issue (found ${linkedIssues.length}: ${linkedIssues.map((i) => `#${i.number}`).join(", ")}).`
      );
    } else if (linkedIssues.length === 1) {
      const issue = linkedIssues[0];
      if (issue.isPullRequest) {
        errors.push(`#${issue.number} is a Pull Request, not an Issue.`);
      } else if (String(issue.title).trim() !== title) {
        errors.push(
          `Pull Request title "${title}" must match Issue #${issue.number} title "${String(issue.title).trim()}" (1 PR = 1 Issue).`
        );
      }
    }
    if (!title || title.length > MAX_TITLE_LENGTH) {
      errors.push(`Pull Request title must be between 1 and ${MAX_TITLE_LENGTH} characters.`);
    }
    return {
      ok: errors.length === 0,
      errors,
      parsedTitle: null,
      ...(String(authorType).trim() === "Bot" ? { isTrustedBot: true } : {}),
    };
  }

  const isPoolPromotionTarget =
    Boolean(matrix.dependabotPoolBranch) &&
    headRef === matrix.dependabotPoolBranch &&
    matrix.devCandidates.includes(baseRef);
  if (isPoolPromotionTarget && !isSameRepo) {
    errors.push(
      `Pull Requests from '${headRef}' into '${baseRef}' must originate from the same repository, not a fork.`
    );
    return { ok: false, errors, parsedTitle: null };
  }
  const isValidDependabotPoolPromotion =
    isPoolPromotionTarget && isSameRepo && title === DEFAULT_DEPENDABOT_POOL_ISSUE_TITLE;

  const isTrustedSystemSyncBot =
    isSystemMainToDevSyncPr({
      headRef,
      baseRef,
      isSameRepo: Boolean(isSameRepo),
      mainBranch: matrix.mainBranch,
      devCandidates: matrix.devCandidates,
    }) && SYSTEM_SYNC_TRUSTED_BOT_LOGINS.has(String(authorLogin ?? "").trim().toLowerCase());

  if (String(authorType).trim() === "Bot" && !matchedBot && !isTrustedSystemSyncBot) {
    errors.push(
      `Bot '${authorLogin}' from branch '${headRef}' is not permitted to target '${baseRef}'.`
    );
    return { ok: false, errors, parsedTitle: null };
  }

  let parsedTitle = null;
  try {
    parsedTitle = parseIssueOrPrTitle(title, allowedTypes);
  } catch (err) {
    errors.push(err.message);
  }

  if (linkedIssues.length === 0) {
    errors.push(
      'Every Pull Request must link to 1 relevant Issue (e.g. `Closes #12` or `issues:\\n- <issue-title> (#12)`).'
    );
  } else if (linkedIssues.length > 1) {
    errors.push(
      `1 Pull Request must link to exactly 1 Issue (found ${linkedIssues.length}: ${linkedIssues.map((i) => `#${i.number}`).join(", ")}).`
    );
  } else {
    const issue = linkedIssues[0];
    if (issue.isPullRequest) {
      errors.push(`#${issue.number} is a Pull Request, not an Issue. Link the relevant Issue instead.`);
    } else {
      if (issue.state && String(issue.state).trim().toLowerCase() !== "open") {
        errors.push(
          `Issue #${issue.number} is already ${issue.state}. Open a new Issue or reopen #${issue.number} to satisfy 1 Issue = 1 PR.`
        );
      }
      if (String(issue.title).trim() !== title) {
        errors.push(
          `Pull Request title "${title}" must match Issue #${issue.number} title "${String(issue.title).trim()}" (1 PR = 1 Issue).`
        );
      }
    }
  }

  const sourceMatched =
    (targetRule.allowedSources.includes(headRef) || isValidDependabotPoolPromotion) &&
    (!targetRule.sameRepoForSources || isSameRepo);
  const prefixMatched =
    matchesAnyPrefix(headRef, targetRule.allowedPrefixes) &&
    (!targetRule.sameRepoForSources ||
      (targetRule.kind !== "release" && targetRule.kind !== "hotfix") ||
      isSameRepo);

  if (!sourceMatched && !prefixMatched) {
    const allowedDesc = [
      ...targetRule.allowedSources.map((s) => `'${s}'`),
      ...targetRule.allowedPrefixes.map((p) => `'${p}*'`),
      ...targetRule.allowedBots.map((b) => (b.actor ? `${b.actor} ('${b.prefix}*')` : `'${b.prefix}*'`)),
    ].join(", ");
    errors.push(
      `Branch '${baseRef}' only accepts Pull Requests from ${allowedDesc || "configured sources"} (got '${headRef}'${!isSameRepo ? " from fork" : ""}).`
    );
  }

  if (targetRule.kind === "release") {
    if (parsedTitle && parsedTitle.kind !== "release") {
      errors.push(
        `Pull Requests targeting '${baseRef}' must be named "release: v<version>" (e.g. "release: v1.0.0").`
      );
    }

    if (headRef.startsWith(`${releaseStem}/`)) {
      const branchRel = parseReleaseBranchVersion(headRef, releaseStem);
      if (!branchRel) {
        errors.push(
          `Release branch '${headRef}' must follow "${releaseStem}/v<major>.<minor>.<patch>" (e.g. "${releaseStem}/v0.1.0").`
        );
      } else if (parsedTitle && parsedTitle.kind === "release" && branchRel.tag !== parsedTitle.tag) {
        errors.push(
          `Release branch '${headRef}' must match Pull Request version '${parsedTitle.tag}' (expected branch '${releaseStem}/${parsedTitle.tag}').`
        );
      }
    } else if (matrix.hotfixBranch && headRef.startsWith(`${matrix.hotfixBranch}/`)) {
      const branchHf = parseHotfixBranchVersion(headRef, matrix.hotfixBranch);
      if (!branchHf) {
        errors.push(
          `Hotfix branch '${headRef}' must follow "${matrix.hotfixBranch}/v<major>.<minor>.<patch>" (e.g. "${matrix.hotfixBranch}/v0.1.1").`
        );
      } else if (parsedTitle && parsedTitle.kind === "release" && branchHf.tag !== parsedTitle.tag) {
        errors.push(
          `Hotfix branch '${headRef}' must match Pull Request version '${parsedTitle.tag}' (expected branch '${matrix.hotfixBranch}/${parsedTitle.tag}').`
        );
      }
    }

    if (
      linkedIssues.length === 1 &&
      !linkedIssues[0].isPullRequest &&
      allowedIssueAuthorAssociations &&
      !allowedIssueAuthorAssociations.has("*") &&
      linkedIssues[0].authorAssociation &&
      !allowedIssueAuthorAssociations.has(String(linkedIssues[0].authorAssociation).trim().toUpperCase())
    ) {
      errors.push(
        `Release Pull Request cannot link Issue #${linkedIssues[0].number} opened by untrusted author association '${linkedIssues[0].authorAssociation}'.`
      );
    }

    if (parsedTitle && parsedTitle.kind === "release") {
      const latest = findLatestVersion(existingTagNames);
      if (latest && compareSemver(parsedTitle.semver, latest) <= 0) {
        const nextSuggested = suggestNextPatchVersion(latest);
        errors.push(
          `Release version v${parsedTitle.version} must be strictly higher than existing release v${latest.version}. Please rename this Pull Request (and its linked Issue) to a higher version such as "release: v${nextSuggested}".`
        );
      }

      if (latest && parsedTitle.semver.major > latest.major && !hasBreakingChangeMarker(prBody)) {
        errors.push(
          `Release v${parsedTitle.version} increments the MAJOR version from v${latest.version}; you must include "BREAKING CHANGE: <explanation>" at the top of the Pull Request description.`
        );
      }
    }
  } else if (targetRule.kind === "hotfix") {
    const hotfixCommitTypes = targetRule.allowedPrefixes
      .map((p) => p.slice(0, -1))
      .filter((t) => allowedTypes.includes(t));
    if (parsedTitle && parsedTitle.kind !== "work") {
      errors.push(`Pull Requests targeting '${baseRef}' must use a 'fix: ...' commit title, not "${title}".`);
    } else if (parsedTitle && parsedTitle.kind === "work") {
      if (parsedTitle.breaking && !targetRule.allowedPrefixes.includes(`${parsedTitle.type}-breaking/`)) {
        errors.push(
          `Pull Requests targeting '${baseRef}' must not introduce breaking changes ("${title}"). Ship breaking changes via '${devBranch}' and a new major release instead.`
        );
      } else if (hotfixCommitTypes.length > 0 && !hotfixCommitTypes.includes(parsedTitle.type)) {
        errors.push(
          `Pull Requests targeting '${baseRef}' must use ${hotfixCommitTypes.map((t) => `'${t}: ...'`).join(" or ")} (got "${title}").`
        );
      } else if (
        !sourceMatched &&
        prefixMatched &&
        !(
          headRef.startsWith(`${parsedTitle.type}/`) ||
          (parsedTitle.breaking && headRef.startsWith(`${parsedTitle.type}-breaking/`))
        )
      ) {
        const expectedHotfixPrefix = parsedTitle.breaking
          ? `${parsedTitle.type}-breaking/`
          : `${parsedTitle.type}/`;
        errors.push(
          `Branch '${headRef}' must match commit type '${parsedTitle.type}${parsedTitle.breaking ? "!" : ""}:' (expected prefix '${expectedHotfixPrefix}').`
        );
      } else if (!sourceMatched && prefixMatched) {
        const linkedIssueNum =
          linkedIssues.length === 1 && !linkedIssues[0].isPullRequest
            ? linkedIssues[0].number
            : null;
        if (!doesWorkBranchMatchParsedTitle(headRef, parsedTitle, linkedIssueNum)) {
          errors.push(
            `Branch '${headRef}' must match Issue/Pull Request title "${title}" 1:1 (expected branch '${parsedTitle.branchName}').`
          );
        }
      }
    }
  } else if (targetRule.kind === "integration") {
    if (parsedTitle && parsedTitle.kind === "release") {
      errors.push(
        `Pull Requests targeting '${baseRef}' must use a Conventional Commit title (e.g. "feat: ..."), not "${title}".`
      );
    } else if (parsedTitle && parsedTitle.kind === "work" && !sourceMatched && prefixMatched) {
      const typedPrefixes = targetRule.allowedPrefixes.filter((p) =>
        allowedTypes.includes(p.slice(0, -1))
      );
      if (typedPrefixes.length > 0) {
        const expectedPrefix = `${parsedTitle.type}/`;
        const breakingPrefix = `${parsedTitle.type}-breaking/`;
        const isSystemSyncBranch =
          Boolean(isSameRepo) &&
          (baseRef === matrix.devBranch ||
            (Array.isArray(matrix.devCandidates) && matrix.devCandidates.includes(baseRef))) &&
          isSystemMainToDevSyncBranch(headRef, matrix.mainBranch) &&
          parsedTitle.type === "chore";
        if (!targetRule.allowedPrefixes.includes(expectedPrefix)) {
          errors.push(
            `Pull Requests targeting '${baseRef}' must use ${typedPrefixes.map((p) => `'${p.slice(0, -1)}: ...'`).join(", ")} (got "${title}").`
          );
        } else if (
          !(
            headRef.startsWith(expectedPrefix) ||
            (parsedTitle.breaking && headRef.startsWith(breakingPrefix))
          )
        ) {
          errors.push(
            `Branch '${headRef}' must match commit type '${parsedTitle.type}${parsedTitle.breaking ? "!" : ""}:' (expected prefix '${parsedTitle.breaking ? breakingPrefix : expectedPrefix}').`
          );
        } else if (!isSystemSyncBranch) {
          const linkedIssueNum =
            linkedIssues.length === 1 && !linkedIssues[0].isPullRequest
              ? linkedIssues[0].number
              : null;
          if (!doesWorkBranchMatchParsedTitle(headRef, parsedTitle, linkedIssueNum)) {
            errors.push(
              `Branch '${headRef}' must match Issue/Pull Request title "${title}" 1:1 (expected branch '${parsedTitle.branchName}').`
            );
          }
        }
      }
    }
  }

  return { ok: errors.length === 0, errors, parsedTitle };
}

function linkifySubject(subject, repoWebUrl) {
  return subject.replace(/#(\d+)\b/g, `[#$1](${repoWebUrl}/issues/$1)`);
}

export function generateChangelogMarkdown({
  version,
  previousTag = null,
  currentTag,
  repoWebUrl,
  dateIso = new Date().toISOString().slice(0, 10),
  commits = [],
  headBody = "",
}) {
  const datePart = String(dateIso).slice(0, 10);
  const headingTitle = previousTag
    ? `[${version}](${repoWebUrl}/compare/${previousTag}...${currentTag})`
    : version;
  const sections = new Map(TYPE_SECTIONS.map(([type]) => [type, []]));
  const otherSection = [];
  const breakingItems = [...extractBreakingNotes(headBody)];

  for (const item of commits) {
    const hash = String(item.hash || item.sha || "").trim();
    const shortHash = hash.slice(0, 7);
    const fullMessage = boundedBody(item.message).trim();
    if (!fullMessage) continue;

    const [firstLine, ...restLines] = fullMessage.split(/\r?\n/);
    const bodyText = restLines.join("\n");
    for (const note of extractBreakingNotes(bodyText)) {
      if (!breakingItems.includes(note)) breakingItems.push(note);
    }

    const m = firstLine.trim().match(/^([a-z][a-z0-9-]*)(?:\(([^)]+)\))?(!)?:\s*(.+)$/);
    if (!m) continue;
    const [, type, scope, bang, rawSubject] = m;
    if (type === "release" || type === "merge") continue;

    const subject = linkifySubject(rawSubject.trim(), repoWebUrl);
    if (bang && !breakingItems.includes(rawSubject.trim())) {
      breakingItems.push(rawSubject.trim());
    }

    const scopePrefix = scope ? `**${scope}:** ` : "";
    const commitLink = /^[0-9a-f]{7,64}$/i.test(hash)
      ? ` ([${shortHash}](${repoWebUrl}/commit/${hash}))`
      : "";
    const bullet = `* ${scopePrefix}${subject}${commitLink}`;

    if (sections.has(type)) {
      sections.get(type).push(bullet);
    } else {
      otherSection.push(bullet);
    }
  }

  const out = [`## ${headingTitle} (${datePart})`];

  if (breakingItems.length > 0) {
    out.push("", "### ⚠ BREAKING CHANGES", "", ...breakingItems.map((n) => `* ${linkifySubject(n, repoWebUrl)}`));
  }

  for (const [type, sectionTitle] of TYPE_SECTIONS) {
    const items = sections.get(type);
    if (items && items.length > 0) {
      out.push("", `### ${sectionTitle}`, "", ...items);
    }
  }

  if (otherSection.length > 0) {
    out.push("", "### Other Changes", "", ...otherSection);
  }

  return out.join("\n");
}

export const SYSTEM_SYNC_TRUSTED_BOT_LOGINS = new Set([
  "eggysh[bot]",
  "eggysh-hot[bot]",
  "eggysh-stg[bot]",
  "eggysh-dev[bot]",
  "eggysh-local[bot]",
  "github-actions[bot]",
]);

export function isSystemMainToDevSyncBranch(branchName, mainBranch = "main") {
  const clean = String(branchName ?? "").trim();
  const main = String(mainBranch || "main").trim() || "main";
  const prefix = `chore/sync-${main}-`;
  return clean.startsWith(prefix) && clean.length > prefix.length;
}

export function isSystemMainToDevSyncPr({
  headRef,
  baseRef,
  isSameRepo,
  mainBranch = "main",
  devCandidates = ["dev"],
}) {
  const base = String(baseRef ?? "").trim();
  return (
    Boolean(isSameRepo) &&
    Array.isArray(devCandidates) &&
    devCandidates.includes(base) &&
    isSystemMainToDevSyncBranch(headRef, mainBranch)
  );
}

const VALID_HEX_SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

export function encodeTier3SyncMetaComment(meta) {
  const mainSha = String(meta?.mainSha ?? "").trim();
  if (!VALID_HEX_SHA_RE.test(mainSha)) return "";
  const clean = { mainSha };
  if (typeof meta?.prefixTipSha === "string" && VALID_HEX_SHA_RE.test(meta.prefixTipSha.trim())) {
    clean.prefixTipSha = meta.prefixTipSha.trim();
  }
  if (typeof meta?.baseDevSha === "string" && VALID_HEX_SHA_RE.test(meta.baseDevSha.trim())) {
    clean.baseDevSha = meta.baseDevSha.trim();
  }
  if (
    typeof meta?.conflictCommitSha === "string" &&
    VALID_HEX_SHA_RE.test(meta.conflictCommitSha.trim())
  ) {
    clean.conflictCommitSha = meta.conflictCommitSha.trim();
  }
  if (typeof meta?.tag === "string" && meta.tag.trim()) {
    const cleanTag = meta.tag.replace(/[\r\n<>]+|--!?>/g, "").trim().slice(0, 64);
    if (cleanTag) clean.tag = cleanTag;
  }
  if (Array.isArray(meta?.remainingCommits) && meta.remainingCommits.length > 0) {
    const shas = meta.remainingCommits
      .map((s) => String(s ?? "").trim())
      .filter((s) => VALID_HEX_SHA_RE.test(s))
      .slice(0, 200);
    if (shas.length > 0) clean.remainingCommits = shas;
  }
  const serialized = JSON.stringify(clean).replace(/--/g, "\\u002d\\u002d");
  return `<!-- eggy-sync-meta: ${serialized} -->`;
}

export function parseTier3SyncMetaComment(rawBody) {
  const text = boundedBody(rawBody);
  const match = /<!--\s*eggy-sync-meta:\s*(\{[\s\S]*?\})\s*-->/.exec(text);
  if (!match?.[1]) return null;
  try {
    const parsed = JSON.parse(match[1]);
    if (!parsed || typeof parsed !== "object") return null;
    const mainSha = typeof parsed.mainSha === "string" ? parsed.mainSha.trim() : "";
    if (!VALID_HEX_SHA_RE.test(mainSha)) return null;
    const out = { mainSha };
    if (
      typeof parsed.prefixTipSha === "string" &&
      VALID_HEX_SHA_RE.test(parsed.prefixTipSha.trim())
    ) {
      out.prefixTipSha = parsed.prefixTipSha.trim();
    }
    if (typeof parsed.baseDevSha === "string" && VALID_HEX_SHA_RE.test(parsed.baseDevSha.trim())) {
      out.baseDevSha = parsed.baseDevSha.trim();
    }
    if (
      typeof parsed.conflictCommitSha === "string" &&
      VALID_HEX_SHA_RE.test(parsed.conflictCommitSha.trim())
    ) {
      out.conflictCommitSha = parsed.conflictCommitSha.trim();
    }
    if (typeof parsed.tag === "string" && parsed.tag.trim()) {
      out.tag = parsed.tag.replace(/[\r\n<>]+/g, "").trim().slice(0, 64);
    }
    if (Array.isArray(parsed.remainingCommits)) {
      const shas = parsed.remainingCommits
        .map((s) => (typeof s === "string" ? s.trim() : ""))
        .filter((s) => VALID_HEX_SHA_RE.test(s))
        .slice(0, 200);
      if (shas.length > 0) out.remainingCommits = shas;
    }
    return out;
  } catch {
    return null;
  }
}

export function sanitizeReplayedCommitBody(rawMessage) {
  const clean = boundedBody(rawMessage).replace(/\r\n/g, "\n").trim();
  if (!clean) return "chore: replay commit";
  const lines = clean.split("\n");
  const subject = lines[0].trim() || "chore: replay commit";
  if (lines.length === 1) return subject;

  const keptBody = [];
  let inIssuesBlock = false;
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (/^issues\s*:\s*(?:#\d+)?\s*$/i.test(trimmed)) {
      inIssuesBlock = true;
      continue;
    }
    if (inIssuesBlock) {
      if (/^[-*]\s/.test(trimmed)) continue;
      if (trimmed === "") {
        inIssuesBlock = false;
        continue;
      }
      inIssuesBlock = false;
    }
    if (/^(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#\d+(?:\s*,\s*#\d+)*\s*$/i.test(trimmed)) {
      continue;
    }
    keptBody.push(line);
  }
  const collapsed = keptBody
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return collapsed ? `${subject}\n\n${collapsed}` : subject;
}

const WEB_UI_COMMIT_TYPE_PRECEDENCE = {
  feat: 50,
  security: 40,
  fix: 40,
  perf: 35,
  refactor: 30,
  revert: 25,
  docs: 20,
  build: 15,
  ci: 15,
  test: 15,
  style: 10,
  chore: 5,
};

export function selectCanonicalWebUiResolvedCommitMessage(commits) {
  const candidates = (Array.isArray(commits) ? commits : []).filter((c) => {
    const subj = String(c?.message ?? "").split(/\r?\n/)[0]?.trim() ?? "";
    if (!subj) return false;
    if (/^chore:\s*sync\s+/i.test(subj)) return false;
    if (/^merge\s+(?:branch|pull request|remote-tracking branch)\b/i.test(subj)) return false;
    return true;
  });
  if (candidates.length === 0) {
    return { message: "fix: reconcile branch changes", author: null };
  }
  if (candidates.length === 1) {
    return {
      message: sanitizeReplayedCommitBody(candidates[0].message),
      author: candidates[0].author ?? null,
    };
  }
  let best = candidates[0];
  let bestScore = -1;
  const breakingNotes = [];
  const coAuthors = new Set();
  const otherSubjects = [];
  for (const c of candidates) {
    const msg = sanitizeReplayedCommitBody(c.message);
    const firstLine = msg.split("\n")[0].trim();
    const m = firstLine.match(/^([a-z][a-z0-9-]*)(?:\([^)]+\))?(!)?:\s*(.+)$/);
    const cType = m?.[1]?.toLowerCase() ?? "";
    const isBreaking = Boolean(m?.[2]) || hasBreakingChangeMarker(msg);
    const score = (isBreaking ? 1000 : 0) + (WEB_UI_COMMIT_TYPE_PRECEDENCE[cType] ?? 1);
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
    for (const note of extractBreakingNotes(msg)) {
      if (!breakingNotes.includes(note)) breakingNotes.push(note);
    }
    for (const line of msg.split("\n")) {
      if (/^co-authored-by:/i.test(line.trim())) coAuthors.add(line.trim());
    }
    const rawName =
      typeof c.author?.name === "string" ? c.author.name.replace(/[\r\n<>]+/g, " ").trim() : "";
    const rawEmail =
      typeof c.author?.email === "string" ? c.author.email.replace(/[\r\n\s<>]+/g, "").trim() : "";
    if (
      rawName &&
      rawEmail &&
      rawEmail.includes("@") &&
      !/^noreply@github\.com$/i.test(rawEmail) &&
      !/\[bot\]/i.test(rawName)
    ) {
      coAuthors.add(`Co-authored-by: ${rawName} <${rawEmail}>`);
    }
  }
  const bestSanitized = sanitizeReplayedCommitBody(best.message);
  const bestSubject = bestSanitized.split("\n")[0].trim();
  for (const c of candidates) {
    if (c === best) continue;
    const subj = sanitizeReplayedCommitBody(c.message).split("\n")[0].trim();
    if (subj && subj !== bestSubject && !otherSubjects.includes(subj)) otherSubjects.push(subj);
  }
  const sections = [bestSubject];
  if (otherSubjects.length > 0) {
    sections.push(`commits:\n${otherSubjects.map((s) => `- ${s}`).join("\n")}`);
  }
  const existingBreaking = new Set(extractBreakingNotes(bestSanitized));
  const extraBreaking = breakingNotes.filter((n) => !existingBreaking.has(n));
  if (extraBreaking.length > 0) {
    sections.push(extraBreaking.map((n) => `BREAKING CHANGE: ${n}`).join("\n"));
  } else if (existingBreaking.size > 0) {
    sections.push([...existingBreaking].map((n) => `BREAKING CHANGE: ${n}`).join("\n"));
  }
  if (coAuthors.size > 0) sections.push([...coAuthors].join("\n"));
  return { message: sections.join("\n\n"), author: best.author ?? null };
}
