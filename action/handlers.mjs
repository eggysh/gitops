/**
 * Copyright (c) 2026 Eggy
 * @author Muhammad Rendra <https://github.com/mnrendra>
 * @license MIT
 */
import {
  buildBranchMatrix,
  buildPrDescription,
  compareSemver,
  DEFAULT_DEPENDABOT_POOL_BRANCH,
  DEFAULT_DEPENDABOT_POOL_ISSUE_TITLE,
  doesWorkBranchMatchParsedTitle,
  encodeTier3SyncMetaComment,
  evaluateDependabotPromoteSafetyGuard,
  extractBreakingNotes,
  extractLinkedIssueNumbers,
  extractReleaseSummary,
  extractVersionedBranchStem,
  findLatestVersion,
  generateChangelogMarkdown,
  hasBreakingChangeMarker,
  hasBreakingCommit,
  isDependabotPrSafeMinorOrPatch,
  isOfficialEggyFirstPartyDependabotUpdate,
  isDependabotSecurityPrTargetingMain,
  isHotfixStagingBranch,
  isReleaseStagingBranch,
  isSystemMainToDevSyncBranch,
  isTrustedBotPullRequest,
  parseIssueOrPrTitle,
  parseReleaseBranchVersion,
  parseReleaseCommitSubject,
  parseSemver,
  parseTier3SyncMetaComment,
  resolveDependabotTargetBranch,
  resolveTargetBranchRule,
  sanitizeReplayedCommitBody,
  selectCanonicalWebUiResolvedCommitMessage,
  suggestNextPatchVersion,
  validateBranchName,
  validatePullRequest,
} from "./gitops.mjs";
import {
  ActionRuntimeError,
  extractLeadingBotMarkers,
  formatInlineCode,
  isGitHubDraftPrPlanRestrictionError,
  logWarning,
  sanitizeCommentText,
  setOutput,
} from "./github.mjs";
import { requestCloudSignedTagsViaOidc } from "./oidc.mjs";

const ISSUE_GUARD_MARKER = "<!-- eggy-gitops:issue-guard -->";
const ISSUE_BRANCH_MARKER_PREFIX = "<!-- eggy-gitops:issue-branch:";
const ISSUE_BRANCH_MARKER_LINE_RE = /^<!-- eggy-(?:gitops|app):issue-branch:([^\s>]+) -->$/;
const PR_GUARD_MARKER = "<!-- eggy-gitops:pr-guard -->";

const encodeRef = (ref) => String(ref).split("/").map(encodeURIComponent).join("/");

async function branchRequiresCommitSignatures(rest, repoBase, branchName) {
  if (!branchName) return false;
  const res = await rest(`${repoBase}/rules/branches/${encodeRef(branchName)}`);
  return Boolean(
    res.ok && Array.isArray(res.data) && res.data.some((rule) => rule?.type === "required_signatures")
  );
}

function getReleaseStem(config) {
  return (
    extractVersionedBranchStem(
      config?.releaseBranch || config?.branchMatrix?.releaseBranch || "release",
      "release-branch"
    ) || "release"
  );
}

function randomShortNonce() {
  const bytes = new Uint8Array(4);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function buildReplayedCommitMessage(rawMessage, author) {
  const cleanMsg = sanitizeReplayedCommitBody(rawMessage);
  const rawName = typeof author?.name === "string" ? author.name.replace(/[\r\n<>]+/g, " ").trim() : "";
  const rawEmail =
    typeof author?.email === "string" ? author.email.replace(/[\r\n\s<>]+/g, "").trim() : "";
  if (
    !rawName ||
    !rawEmail ||
    !rawEmail.includes("@") ||
    /^noreply@github\.com$/i.test(rawEmail) ||
    /\[bot\]/i.test(rawName)
  ) {
    return cleanMsg;
  }
  const trailer = `Co-authored-by: ${rawName} <${rawEmail}>`;
  if (cleanMsg.toLowerCase().includes(rawEmail.toLowerCase())) {
    return cleanMsg;
  }
  return `${cleanMsg}\n\n${trailer}`;
}

const UPDATE_REF_CAS_MUTATION = `
  mutation UpdateBranchRefCas(
    $repositoryId: ID!
    $refName: GitRefname!
    $afterOid: GitObjectID!
    $beforeOid: GitObjectID!
    $force: Boolean!
  ) {
    updateRefs(
      input: {
        repositoryId: $repositoryId
        refUpdates: [{ name: $refName, afterOid: $afterOid, beforeOid: $beforeOid, force: $force }]
      }
    ) {
      clientMutationId
    }
  }
`;

const REPOSITORY_ID_QUERY = `
  query ResolveRepositoryNodeId($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) {
      id
    }
  }
`;

async function patchBranchRefDirect({
  repoBase,
  owner = "",
  repo = "",
  rest,
  graphql = null,
  targetBranch,
  nextSha,
  expectedOldSha = "",
  force,
}) {
  // Never disable repository-wide Branch Rulesets (`enforcement: "disabled"`), and never issue an
  // unanchored forced REST ref overwrite that could discard concurrent pushes.
  if (force) {
    const cleanExpectedOld = String(expectedOldSha || "").trim();
    if (!cleanExpectedOld) return false;
    if (cleanExpectedOld === nextSha) {
      const sameRes = await rest(`${repoBase}/git/ref/heads/${encodeRef(targetBranch)}`);
      const sameSha =
        sameRes.ok && typeof sameRes.data?.object?.sha === "string"
          ? sameRes.data.object.sha.trim()
          : "";
      return sameSha === nextSha;
    }
    if (typeof graphql !== "function") return false;

    const repoRes = await rest(repoBase);
    let repositoryId =
      repoRes.ok && typeof repoRes.data?.node_id === "string" ? repoRes.data.node_id.trim() : "";
    if (!repositoryId && owner && repo) {
      const idRes = await graphql(REPOSITORY_ID_QUERY, { owner, name: repo });
      repositoryId =
        idRes?.ok && typeof idRes?.data?.repository?.id === "string"
          ? idRes.data.repository.id.trim()
          : "";
    }
    if (!repositoryId) return false;

    const casRes = await graphql(UPDATE_REF_CAS_MUTATION, {
      repositoryId,
      refName: `refs/heads/${targetBranch}`,
      afterOid: nextSha,
      beforeOid: cleanExpectedOld,
      force: true,
    });
    return Boolean(casRes?.ok && casRes?.data?.updateRefs);
  }

  const direct = await rest(`${repoBase}/git/refs/heads/${encodeRef(targetBranch)}`, {
    method: "PATCH",
    body: { sha: nextSha, force: false },
  });
  if (direct.ok) return true;

  const recheckRes = await rest(`${repoBase}/git/ref/heads/${encodeRef(targetBranch)}`);
  const recheck =
    recheckRes.ok && typeof recheckRes.data?.object?.sha === "string"
      ? recheckRes.data.object.sha.trim()
      : "";
  return recheck === nextSha;
}

async function syncBranchOntoBaseZeroCommit({
  repository,
  rest,
  graphql = null,
  baseBranch,
  baseSha = "",
  targetBranch,
}) {
  if (!repository || !baseBranch || !targetBranch || baseBranch === targetBranch) {
    return { status: "skipped" };
  }
  const [rawOwner = "", rawRepo = ""] = String(repository).split("/");
  if (!rawOwner || !rawRepo) return { status: "skipped" };
  const repoBase = `/repos/${encodeURIComponent(rawOwner)}/${encodeURIComponent(rawRepo)}`;

  let resolvedBaseSha = String(baseSha || "").trim();
  if (!resolvedBaseSha) {
    const baseRefRes = await rest(`${repoBase}/git/ref/heads/${encodeRef(baseBranch)}`);
    resolvedBaseSha =
      baseRefRes.ok && typeof baseRefRes.data?.object?.sha === "string"
        ? baseRefRes.data.object.sha.trim()
        : "";
  }
  if (!resolvedBaseSha) return { status: "skipped" };

  const readTargetSha = async () => {
    const refRes = await rest(`${repoBase}/git/ref/heads/${encodeRef(targetBranch)}`);
    return refRes.ok && typeof refRes.data?.object?.sha === "string"
      ? refRes.data.object.sha.trim()
      : "";
  };

  const patchTargetRef = async (nextSha, force, expectedOldSha = "") =>
    patchBranchRefDirect({
      repoBase,
      owner: rawOwner,
      repo: rawRepo,
      rest,
      graphql,
      targetBranch,
      nextSha,
      expectedOldSha,
      force,
    });

  for (let casAttempt = 0; casAttempt < 2; casAttempt += 1) {
    const initialTargetSha = await readTargetSha();
    if (!initialTargetSha) return { status: "skipped" };
    if (initialTargetSha === resolvedBaseSha) {
      return { status: "already-synced", sha: resolvedBaseSha, replayedCount: 0 };
    }

    const cmp = await rest(
      `${repoBase}/compare/${encodeRef(targetBranch)}...${encodeURIComponent(resolvedBaseSha)}`
    );
    if (!cmp.ok) return { status: "skipped" };
    if (
      typeof cmp.data?.base_commit?.sha === "string" &&
      cmp.data.base_commit.sha.trim() &&
      cmp.data.base_commit.sha.trim() !== initialTargetSha
    ) {
      continue;
    }

    const targetAheadOfBase = Number(cmp.data?.behind_by ?? 0);
    const baseAheadOfTarget = Number(cmp.data?.ahead_by ?? 0);
    if (baseAheadOfTarget <= 0) {
      return { status: "already-synced", sha: initialTargetSha, replayedCount: 0 };
    }

    if (targetAheadOfBase === 0) {
      const ok = await patchTargetRef(resolvedBaseSha, false);
      return ok
        ? { status: "fast-forwarded", sha: resolvedBaseSha, replayedCount: 0 }
        : { status: "skipped" };
    }

    if (targetAheadOfBase > 1000) {
      return { status: "skipped" };
    }

    const revCmp = await rest(
      `${repoBase}/compare/${encodeURIComponent(resolvedBaseSha)}...${encodeURIComponent(initialTargetSha)}`
    );
    if (!revCmp.ok) return { status: "skipped" };

    let rawDivergedCommits = Array.isArray(revCmp.data?.commits) ? revCmp.data.commits : [];
    if (targetAheadOfBase > 250) {
      const stopSha =
        typeof revCmp.data?.merge_base_commit?.sha === "string" &&
        revCmp.data.merge_base_commit.sha.trim().length >= 7
          ? revCmp.data.merge_base_commit.sha.trim()
          : resolvedBaseSha;
      const collectedNewestFirst = [];
      let reachedStop = false;
      const maxPages = Math.min(12, Math.ceil(targetAheadOfBase / 100) + 1);
      for (let page = 1; page <= maxPages; page += 1) {
        const pageRes = await rest(
          `${repoBase}/commits?sha=${encodeURIComponent(initialTargetSha)}&per_page=100&page=${page}`
        );
        if (!pageRes.ok || !Array.isArray(pageRes.data) || pageRes.data.length === 0) break;
        for (const item of pageRes.data) {
          const itemSha = typeof item?.sha === "string" ? item.sha.trim() : "";
          if (!itemSha) continue;
          if (itemSha === stopSha || itemSha === resolvedBaseSha) {
            reachedStop = true;
            break;
          }
          collectedNewestFirst.push(item);
          if (collectedNewestFirst.length >= targetAheadOfBase) {
            const parents = Array.isArray(item.parents) ? item.parents : [];
            if (
              parents.some(
                (p) =>
                  typeof p?.sha === "string" &&
                  (p.sha.trim() === stopSha || p.sha.trim() === resolvedBaseSha)
              )
            ) {
              reachedStop = true;
              break;
            }
          }
        }
        if (reachedStop || pageRes.data.length < 100) break;
      }
      if (!reachedStop) return { status: "skipped" };
      rawDivergedCommits = collectedNewestFirst.reverse();
    } else if (!Array.isArray(revCmp.data?.commits)) {
      return { status: "skipped" };
    }

    const commitsToReplay = rawDivergedCommits.filter((c) => {
      if (typeof c?.sha !== "string" || c.sha.trim().length < 7) return false;
      const parentCount = Array.isArray(c.parents) ? c.parents.length : 1;
      const firstLine = String(c.commit?.message ?? "")
        .split(/\r?\n/)[0]
        .trim();
      if (parentCount > 1 && /^chore:\s*sync\s+/i.test(firstLine)) {
        return false;
      }
      return true;
    });

    if (commitsToReplay.length === 0) {
      const ok = await patchTargetRef(resolvedBaseSha, true, initialTargetSha);
      return ok
        ? { status: "fast-forwarded", sha: resolvedBaseSha, replayedCount: 0 }
        : { status: "skipped" };
    }

    const scratchBranch = `__eggy-sync-tmp-${Date.now().toString(36)}-${randomShortNonce()}`;
    const createScratch = await rest(`${repoBase}/git/refs`, {
      method: "POST",
      body: { ref: `refs/heads/${scratchBranch}`, sha: resolvedBaseSha },
    });
    if (!createScratch.ok) return { status: "skipped" };

    let currentTip = resolvedBaseSha;
    let currentTipTreeSha = "";
    const baseGitCommitLookup = await rest(
      `${repoBase}/git/commits/${encodeURIComponent(resolvedBaseSha)}`
    );
    if (baseGitCommitLookup.ok) {
      if (typeof baseGitCommitLookup.data?.tree?.sha === "string") {
        currentTipTreeSha = baseGitCommitLookup.data.tree.sha.trim();
      } else if (typeof baseGitCommitLookup.data?.commit?.tree?.sha === "string") {
        currentTipTreeSha = baseGitCommitLookup.data.commit.tree.sha.trim();
      }
    }

    let replayedCount = 0;
    let replayFailed = false;
    try {
      for (let idx = 0; idx < commitsToReplay.length; idx += 1) {
        const entry = commitsToReplay[idx];
        const commitSha = String(entry.sha).trim();
        const mergeStep = await rest(`${repoBase}/merges`, {
          method: "POST",
          body: {
            base: scratchBranch,
            head: commitSha,
            commit_message: "eggy: compute 3-way merged tree",
          },
        });
        if (mergeStep.status === 204) continue;
        if (mergeStep.status === 409) {
          return {
            status: "conflict",
            conflictCommitSha: commitSha,
            prefixTipSha: currentTip,
            baseTargetSha: initialTargetSha,
            remainingCommitShas: commitsToReplay
              .slice(idx)
              .map((c) => String(c?.sha ?? "").trim())
              .filter(Boolean),
          };
        }
        if (!mergeStep.ok) {
          replayFailed = true;
          break;
        }

        let mergedTreeSha =
          typeof mergeStep.data?.commit?.tree?.sha === "string"
            ? mergeStep.data.commit.tree.sha.trim()
            : typeof mergeStep.data?.tree?.sha === "string"
              ? mergeStep.data.tree.sha.trim()
              : "";
        if (!mergedTreeSha && typeof mergeStep.data?.sha === "string" && mergeStep.data.sha) {
          const gitCommitLookup = await rest(
            `${repoBase}/git/commits/${encodeURIComponent(mergeStep.data.sha)}`
          );
          if (gitCommitLookup.ok && typeof gitCommitLookup.data?.tree?.sha === "string") {
            mergedTreeSha = gitCommitLookup.data.tree.sha.trim();
          }
        }
        if (!mergedTreeSha) {
          replayFailed = true;
          break;
        }
        if (currentTipTreeSha && mergedTreeSha === currentTipTreeSha) {
          continue;
        }

        const preservedMessage = buildReplayedCommitMessage(
          entry.commit?.message,
          entry.commit?.author
        );
        const linearCommitRes = await rest(`${repoBase}/git/commits`, {
          method: "POST",
          body: {
            message: preservedMessage,
            tree: mergedTreeSha,
            parents: [currentTip],
          },
        });
        if (!linearCommitRes.ok || typeof linearCommitRes.data?.sha !== "string") {
          replayFailed = true;
          break;
        }
        if (
          linearCommitRes.data?.verification?.verified === false &&
          ((await branchRequiresCommitSignatures(rest, repoBase, targetBranch)) ||
            (await branchRequiresCommitSignatures(rest, repoBase, baseBranch)))
        ) {
          replayFailed = true;
          break;
        }
        currentTip = linearCommitRes.data.sha.trim();
        currentTipTreeSha = mergedTreeSha;
        replayedCount += 1;
      }
    } finally {
      await rest(`${repoBase}/git/refs/heads/${encodeRef(scratchBranch)}`, {
        method: "DELETE",
      }).catch(() => undefined);
    }

    if (replayFailed) return { status: "skipped" };

    const latestTargetShaNow = await readTargetSha();
    if (latestTargetShaNow && latestTargetShaNow !== initialTargetSha) {
      if (casAttempt === 0) continue;
      return { status: "skipped" };
    }

    const updated = await patchTargetRef(currentTip, true, initialTargetSha);
    if (!updated) return { status: "skipped" };
    return {
      status: replayedCount === 0 ? "fast-forwarded" : "linear-replayed",
      sha: currentTip,
      replayedCount,
    };
  }

  return { status: "skipped" };
}

async function cascadeReplayOpenWorkBranchesOntoBase({
  repository,
  rest,
  graphql = null,
  devBranch,
  newDevSha,
  protectedMainBranch = "main",
  releaseStem = "release",
  hotfixStem = null,
}) {
  const [rawOwner = "", rawRepo = ""] = String(repository).split("/");
  if (!rawOwner || !rawRepo || !devBranch || !newDevSha) return [];
  const repoBase = `/repos/${encodeURIComponent(rawOwner)}/${encodeURIComponent(rawRepo)}`;

  const items = [];
  for (let page = 1; page <= 5; page += 1) {
    const pagePath =
      page === 1
        ? `${repoBase}/pulls?state=open&base=${encodeURIComponent(devBranch)}&per_page=100`
        : `${repoBase}/pulls?state=open&base=${encodeURIComponent(devBranch)}&per_page=100&page=${page}`;
    const openPrs = await rest(pagePath);
    if (!openPrs.ok || !Array.isArray(openPrs.data) || openPrs.data.length === 0) break;
    items.push(...openPrs.data);
    if (openPrs.data.length < 100) break;
  }
  if (items.length === 0) return [];

  const relPrefix = `${releaseStem || "release"}/`;
  const hfPrefix = hotfixStem ? `${hotfixStem}/` : "hotfix/";
  const protectedHeads = new Set([
    protectedMainBranch,
    devBranch,
    "main",
    "dev",
    "hotfix",
    "release",
    ...(hotfixStem ? [hotfixStem] : []),
  ]);
  const seenHeads = new Set();
  const cascaded = [];
  for (const pr of items) {
    if (!pr?.head?.repo || pr.head.repo.fork === true || !isOpenPrItemSameRepo(pr, repository)) continue;
    const headRef = typeof pr?.head?.ref === "string" ? pr.head.ref.trim() : "";
    if (
      !headRef ||
      seenHeads.has(headRef) ||
      protectedHeads.has(headRef) ||
      headRef.startsWith("release/") ||
      headRef.startsWith("hotfix/") ||
      headRef.startsWith(relPrefix) ||
      headRef.startsWith(hfPrefix) ||
      isSystemMainToDevSyncBranch(headRef, protectedMainBranch) ||
      headRef === "chore/dependabot" ||
      headRef.startsWith("__eggy-")
    ) {
      continue;
    }
    seenHeads.add(headRef);
    const outcome = await syncBranchOntoBaseZeroCommit({
      repository,
      rest,
      graphql,
      baseBranch: devBranch,
      baseSha: newDevSha,
      targetBranch: headRef,
    }).catch(() => ({ status: "skipped" }));
    if (outcome.status === "fast-forwarded" || outcome.status === "linear-replayed") {
      cascaded.push(headRef);
    }
  }
  return cascaded;
}

async function cascadeSyncActiveReleaseBranchesOntoMain({
  repository,
  rest,
  graphql = null,
  mainBranch,
  mainSha,
  publishedTag,
  releaseStem = "release",
  hotfixStem = null,
  excludePrNumber = null,
  excludeBranch = null,
  mainParentShas = [],
  upsertBotComment = null,
}) {
  const summary = {
    syncedReleaseBranches: [],
    cascadedChildBranches: [],
    versionCollisionPrs: [],
    conflictReleaseBranches: [],
  };
  const [rawOwner = "", rawRepo = ""] = String(repository || "").split("/");
  if (!rawOwner || !rawRepo || !mainBranch || !mainSha) return summary;
  const repoBase = `/repos/${encodeURIComponent(rawOwner)}/${encodeURIComponent(rawRepo)}`;
  const cleanReleaseStem = extractVersionedBranchStem(releaseStem, "release-branch") || "release";
  const publishedSemver = parseSemver(publishedTag);
  const parentSet = new Set((mainParentShas || []).filter(Boolean));

  const openMainPrs = [];
  for (let page = 1; page <= 5; page += 1) {
    const pagePath =
      page === 1
        ? `${repoBase}/pulls?state=open&base=${encodeURIComponent(mainBranch)}&per_page=100`
        : `${repoBase}/pulls?state=open&base=${encodeURIComponent(mainBranch)}&per_page=100&page=${page}`;
    const res = await rest(pagePath);
    if (!res.ok || !Array.isArray(res.data) || res.data.length === 0) break;
    openMainPrs.push(...res.data);
    if (res.data.length < 100) break;
  }
  if (openMainPrs.length === 0) return summary;

  const seenBranches = new Set();
  for (const pr of openMainPrs) {
    const prNum = typeof pr?.number === "number" ? pr.number : null;
    if (excludePrNumber !== null && prNum === excludePrNumber) continue;
    if (typeof pr?.base?.ref === "string" && pr.base.ref !== mainBranch) continue;
    if (!pr?.head?.repo || pr.head.repo.fork === true || !isOpenPrItemSameRepo(pr, repository)) continue;

    const headRef = typeof pr?.head?.ref === "string" ? pr.head.ref.trim() : "";
    const headSha = typeof pr?.head?.sha === "string" ? pr.head.sha.trim() : "";
    if (!headRef || seenBranches.has(headRef) || headRef === excludeBranch) continue;
    if (headSha && (headSha === mainSha || parentSet.has(headSha))) continue;

    const relVer = parseReleaseBranchVersion(headRef, cleanReleaseStem);
    if (!relVer) continue;
    seenBranches.add(headRef);

    if (publishedSemver && compareSemver(relVer.semver, publishedSemver) <= 0) {
      if (prNum !== null) {
        summary.versionCollisionPrs.push(prNum);
        if (typeof upsertBotComment === "function") {
          const suggested = `v${suggestNextPatchVersion(publishedSemver)}`;
          await upsertBotComment(
            prNum,
            PR_GUARD_MARKER,
            [
              `⚠️ **Staged Release Version Collision (${formatInlineCode(headRef)} vs ${formatInlineCode(publishedTag)})**`,
              "",
              `- Release ${formatInlineCode(publishedTag)} (${formatInlineCode(mainSha.slice(0, 7))}) was just published on ${formatInlineCode(mainBranch)}, which is greater than or equal to this staged candidate (${formatInlineCode(relVer.tag)}).`,
              `- Re-stage this candidate under a strictly higher SemVer version (e.g. ${formatInlineCode(suggested)}) before merging into ${formatInlineCode(mainBranch)}.`,
            ].join("\n")
          ).catch(() => undefined);
        }
      }
      continue;
    }

    const syncOutcome = await syncBranchOntoBaseZeroCommit({
      repository,
      rest,
      graphql,
      baseBranch: mainBranch,
      baseSha: mainSha,
      targetBranch: headRef,
    }).catch(() => ({ status: "skipped" }));

    if (syncOutcome.status === "fast-forwarded" || syncOutcome.status === "linear-replayed") {
      summary.syncedReleaseBranches.push(headRef);
      if (syncOutcome.status === "linear-replayed" && syncOutcome.sha) {
        const childCascaded = await cascadeReplayOpenWorkBranchesOntoBase({
          repository,
          rest,
          graphql,
          devBranch: headRef,
          newDevSha: syncOutcome.sha,
          protectedMainBranch: mainBranch,
          releaseStem: cleanReleaseStem,
          hotfixStem,
        }).catch(() => []);
        summary.cascadedChildBranches.push(...childCascaded);
      }
    } else if (syncOutcome.status === "conflict") {
      summary.conflictReleaseBranches.push(headRef);
      if (prNum !== null && typeof upsertBotComment === "function") {
        await upsertBotComment(
          prNum,
          PR_GUARD_MARKER,
          [
            `⚠️ **Hotfix Sync Conflict on Staged Release (${formatInlineCode(publishedTag)} → ${formatInlineCode(headRef)})**`,
            "",
            `- Release ${formatInlineCode(publishedTag)} (${formatInlineCode(mainSha.slice(0, 7))}) modified lines that overlap with staged changes on ${formatInlineCode(headRef)}.`,
            `- Resolve the overlapping lines via a \`fix/*\` Pull Request targeting ${formatInlineCode(headRef)} before promoting to ${formatInlineCode(mainBranch)}.`,
          ].join("\n")
        ).catch(() => undefined);
      }
    }
  }

  return summary;
}

function extractLinearCommentMarkerValue(rawText, markerName, caseInsensitive = true) {
  const text = typeof rawText === "string" ? rawText.slice(0, 65_536) : "";
  const needle = caseInsensitive ? markerName.toLowerCase() : markerName;
  let pos = 0;
  while (pos < text.length) {
    const start = text.indexOf("<!--", pos);
    if (start === -1) return null;
    const end = text.indexOf("-->", start + 4);
    if (end === -1) return null;
    const inner = text.slice(start + 4, end).trim();
    const colonIdx = inner.indexOf(":");
    if (colonIdx > 0) {
      const key = inner.slice(0, colonIdx).trim();
      if ((caseInsensitive ? key.toLowerCase() : key) === needle) {
        const val = inner.slice(colonIdx + 1).trim();
        if (val && !/\s|>/.test(val)) return val;
      }
    }
    pos = end + 3;
  }
  return null;
}

function extractValidatedTaskBaseFromIssueBody(
  rawBody,
  config,
  commitType = "fix",
  breaking = false
) {
  const rawCandidate = extractLinearCommentMarkerValue(rawBody, "eggy-task-base", true);
  if (!rawCandidate) return null;
  let candidate;
  try {
    candidate = validateBranchName(rawCandidate, "eggy-task-base");
  } catch {
    return null;
  }
  const candidatePrefix = breaking ? `${commitType}-breaking/` : `${commitType}/`;
  if (candidatePrefix !== "fix/") return null;
  const releaseStem = getReleaseStem(config);
  const hotfixStem = config.hotfixBranch || config.branchMatrix?.hotfixBranch || null;
  const isAllowedStagingOrHotfix =
    isReleaseStagingBranch(candidate, releaseStem) ||
    Boolean(hotfixStem && (candidate === hotfixStem || isHotfixStagingBranch(candidate, hotfixStem)));
  if (!isAllowedStagingOrHotfix) return null;
  if (config.branchMatrix) {
    const rule = resolveTargetBranchRule(config.branchMatrix, candidate);
    if (
      !rule ||
      rule.allowedPrefixes.length === 0 ||
      !rule.allowedPrefixes.includes(candidatePrefix)
    ) {
      return null;
    }
  }
  return candidate;
}

function isTrustedAuthorAssociation(association, allowedSet) {
  if (allowedSet.has("*")) return true;
  return allowedSet.has(String(association || "NONE").trim().toUpperCase());
}

async function resolveEffectiveAuthorAssociation(gh, rawAssociation, authorLogin, allowedSet) {
  const norm = String(rawAssociation || "NONE").trim().toUpperCase();
  if (!allowedSet || allowedSet.has("*")) {
    return norm;
  }
  // GitHub reports COLLABORATOR for Read-only/Triage outside collaborators AND MEMBER
  // for Read-only/Triage org members; always verify live write/maintain/admin permission.
  if (allowedSet.has(norm) && norm !== "COLLABORATOR" && norm !== "MEMBER") {
    return norm;
  }
  const cleanLogin = typeof authorLogin === "string" ? authorLogin.trim() : "";
  if (!cleanLogin) return norm === "COLLABORATOR" || norm === "MEMBER" ? "NONE" : norm;
  try {
    const permRes = await gh.rest(
      `/repos/${gh.repository}/collaborators/${encodeURIComponent(cleanLogin)}/permission`
    );
    if (permRes.ok && typeof permRes.data?.permission === "string") {
      const level = permRes.data.permission.trim().toLowerCase();
      if (level === "admin" || level === "maintain" || level === "write") {
        return norm === "MEMBER" ? "MEMBER" : "COLLABORATOR";
      }
      return "NONE";
    }
  } catch {
    // Fall back fail-closed when permission lookup fails
  }
  return norm === "COLLABORATOR" || norm === "MEMBER" ? "NONE" : norm;
}

function renderIssueBranchComment({ branchName, devBranch, issueTitle }) {
  return [
    `${ISSUE_BRANCH_MARKER_PREFIX}${branchName} -->`,
    `✅ **Branch ${formatInlineCode(branchName)} ready (from ${formatInlineCode(devBranch)})**`,
    "",
    "```sh",
    "git fetch origin",
    `git checkout ${branchName}`,
    "```",
    "",
    `When ready, open a Pull Request from ${formatInlineCode(branchName)} → ${formatInlineCode(devBranch)} with the exact title **${formatInlineCode(issueTitle)}** (Squash & Merge) — \`issues:\` and \`commits:\` in the PR description will be filled automatically.`,
  ].join("\n");
}

function extractValidatedBranchFromComment(commentBody) {
  for (const marker of extractLeadingBotMarkers(commentBody)) {
    const match = marker.match(ISSUE_BRANCH_MARKER_LINE_RE);
    if (!match?.[1]) continue;
    try {
      return validateBranchName(match[1], "existing issue branch");
    } catch {
      return null;
    }
  }
  return null;
}

async function resolveDevBranchRef(gh, config) {
  const candidates = config.branchMatrix?.devCandidates || [config.devBranch, "development"];
  for (const candidate of candidates) {
    const res = await gh.rest(`/repos/${gh.repository}/git/ref/heads/${encodeRef(candidate)}`);
    if (res.ok && typeof res.data?.object?.sha === "string") {
      return { resolvedDev: candidate, sha: res.data.object.sha };
    }
  }
  throw new ActionRuntimeError(
    `Required dev branch (${candidates.map((c) => `'${c}'`).join(" or ")}) does not exist in ${gh.repository}.`
  );
}

async function hasOpenPullRequestForHead(gh, branchName, ownIssueCtx = null) {
  const owner = gh.owner || gh.repository.split("/")[0] || "";
  const openPrsRes = await gh.rest(
    `/repos/${gh.repository}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branchName}`)}&per_page=5`
  );
  if (!openPrsRes.ok || !Array.isArray(openPrsRes.data)) return true;
  if (openPrsRes.data.length === 0) return false;
  if (ownIssueCtx && ownIssueCtx.issueNumber) {
    const issueNum = ownIssueCtx.issueNumber;
    const issueRefRe = new RegExp(`(?:^|[^\\w#])#${issueNum}(?:$|\\D)`, "i");
    const otherPrs = openPrsRes.data.filter((item) => {
      const prHeadRepo = String(item?.head?.repo?.full_name || "").trim();
      if (!prHeadRepo || prHeadRepo.toLowerCase() !== gh.repository.toLowerCase()) return true;
      const prBody = String(item?.body || "");
      if (issueRefRe.test(prBody)) return false;
      const prTitle = String(item?.title || "").trim();
      const prAuthor = String(item?.user?.login || "").trim().toLowerCase();
      if (
        ownIssueCtx.expectedTitle &&
        ownIssueCtx.issueAuthor &&
        prTitle === ownIssueCtx.expectedTitle &&
        prAuthor === ownIssueCtx.issueAuthor.toLowerCase()
      ) {
        return false;
      }
      return true;
    });
    return otherPrs.length > 0;
  }
  return true;
}

async function createBranchFromDev(
  gh,
  {
    config,
    issueNodeId,
    repositoryNodeId,
    issueNumber,
    desiredBranch,
    allowNumericSuffix = true,
    reuseExistingBranch = false,
    alwaysReuseExisting = false,
    expectedTitle = "",
    issueAuthor = "",
    explicitBaseBranch = null,
  }
) {
  let resolvedDev;
  let baseSha;
  if (explicitBaseBranch) {
    const explicitRes = await gh.rest(
      `/repos/${gh.repository}/git/ref/heads/${encodeRef(explicitBaseBranch)}`
    );
    if (explicitRes.ok && typeof explicitRes.data?.object?.sha === "string") {
      resolvedDev = explicitBaseBranch;
      baseSha = explicitRes.data.object.sha;
    }
  }
  if (!resolvedDev || !baseSha) {
    const devResolved = await resolveDevBranchRef(gh, config);
    resolvedDev = devResolved.resolvedDev;
    baseSha = devResolved.sha;
  }

  let branchName = desiredBranch;
  const checkExisting = await gh.rest(`/repos/${gh.repository}/git/ref/heads/${encodeRef(branchName)}`);
  if (checkExisting.ok) {
    if (issueNodeId) {
      const linkedCheck = await gh.graphql(
        `query($id: ID!) {
          node(id: $id) {
            ... on Issue {
              linkedBranches(first: 10) {
                nodes { ref { name } }
              }
            }
          }
        }`,
        { id: issueNodeId }
      );
      const alreadyLinked = (linkedCheck.data?.node?.linkedBranches?.nodes || []).some(
        (n) => n?.ref?.name === branchName
      );
      if (alreadyLinked) {
        return { branchName, resolvedDev };
      }
    }
    if (alwaysReuseExisting) {
      return { branchName, resolvedDev };
    }
    if (!allowNumericSuffix) {
      if (await hasOpenPullRequestForHead(gh, branchName, { issueNumber, expectedTitle, issueAuthor })) {
        throw new ActionRuntimeError(
          `Branch '${branchName}' already exists and is in use by an open Pull Request.`
        );
      }
      return { branchName, resolvedDev };
    }
    if (
      reuseExistingBranch &&
      !(await hasOpenPullRequestForHead(gh, branchName, { issueNumber, expectedTitle, issueAuthor }))
    ) {
      return { branchName, resolvedDev };
    }
    branchName = `${desiredBranch}-${issueNumber}`;
    const checkSuffixed = await gh.rest(
      `/repos/${gh.repository}/git/ref/heads/${encodeRef(branchName)}`
    );
    if (
      checkSuffixed.ok &&
      (await hasOpenPullRequestForHead(gh, branchName, { issueNumber, expectedTitle, issueAuthor }))
    ) {
      throw new ActionRuntimeError(
        `Branch '${branchName}' already exists and is in use by an open Pull Request.`
      );
    }
  }

  if (issueNodeId) {
    let repositoryId = repositoryNodeId || "";
    if (!repositoryId) {
      const repoQuery = await gh.graphql(
        `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { id } }`,
        { owner: gh.owner, name: gh.repo }
      );
      repositoryId = repoQuery.data?.repository?.id || "";
    }
    if (repositoryId) {
      const linked = await gh.graphql(
        `mutation($input: CreateLinkedBranchInput!) {
          createLinkedBranch(input: $input) {
            linkedBranch { ref { name } }
          }
        }`,
        {
          input: {
            repositoryId,
            issueId: issueNodeId,
            oid: baseSha,
            name: branchName,
          },
        }
      );
      const linkedName = linked.data?.createLinkedBranch?.linkedBranch?.ref?.name;
      if (linked.ok && linkedName) {
        return { branchName: validateBranchName(linkedName, "linked branch"), resolvedDev };
      }
    }
  }

  let created = await gh.rest(`/repos/${gh.repository}/git/refs`, {
    method: "POST",
    body: { ref: `refs/heads/${branchName}`, sha: baseSha },
  });

  const fallbackBranch = `${desiredBranch}-${issueNumber}`;
  if (allowNumericSuffix && created.status === 422 && branchName !== fallbackBranch) {
    branchName = fallbackBranch;
    created = await gh.rest(`/repos/${gh.repository}/git/refs`, {
      method: "POST",
      body: { ref: `refs/heads/${branchName}`, sha: baseSha },
    });
  }

  if (created.status !== 201) {
    if (created.status === 422) {
      const verifyExisting = await gh.rest(
        `/repos/${gh.repository}/git/ref/heads/${encodeRef(branchName)}`
      );
      if (verifyExisting.ok && typeof verifyExisting.data?.object?.sha === "string") {
        if (alwaysReuseExisting) {
          return { branchName, resolvedDev };
        }
        if (await hasOpenPullRequestForHead(gh, branchName, { issueNumber, expectedTitle, issueAuthor })) {
          throw new ActionRuntimeError(
            `Branch '${branchName}' already exists and is in use by an open Pull Request.`
          );
        }
        return { branchName, resolvedDev };
      }
    }
    throw new ActionRuntimeError(
      `Failed to create branch '${branchName}' from '${resolvedDev}' (HTTP ${created.status}).`
    );
  }
  return { branchName, resolvedDev };
}

export async function runIssueMode(gh, event, config) {
  const outputEnv = config?.env || process.env;
  if (event?.action && !["opened", "edited", "reopened"].includes(event.action)) {
    console.log(`Skipping issues action '${event.action}'.`);
    return;
  }

  const issue = event?.issue;
  if (!issue || typeof issue.number !== "number") {
    throw new ActionRuntimeError("Issue mode requires an 'issues' webhook event payload.");
  }

  const issueNumber = issue.number;
  const issueTitle = issue.title || "";
  const issueNodeId = issue.node_id || "";
  const repositoryNodeId = event?.repository?.node_id || "";
  const effectiveIssueAssoc = await resolveEffectiveAuthorAssociation(
    gh,
    issue.author_association,
    issue.user?.login,
    config.branchAuthorAssociations
  );
  let canProvisionBranch = isTrustedAuthorAssociation(
    effectiveIssueAssoc,
    config.branchAuthorAssociations
  );
  if (canProvisionBranch && (event?.action === "edited" || event?.action === "reopened")) {
    const senderLogin = typeof event?.sender?.login === "string" ? event.sender.login.trim() : "";
    const senderType = typeof event?.sender?.type === "string" ? event.sender.type.trim().toLowerCase() : "";
    const issueAuthorLogin = typeof issue.user?.login === "string" ? issue.user.login.trim() : "";
    if (senderType === "bot") {
      canProvisionBranch = false;
    } else if (senderLogin && senderLogin.toLowerCase() !== issueAuthorLogin.toLowerCase()) {
      const ownerOnly =
        config.branchAuthorAssociations &&
        !config.branchAuthorAssociations.has("*") &&
        config.branchAuthorAssociations.has("OWNER") &&
        !config.branchAuthorAssociations.has("MEMBER") &&
        !config.branchAuthorAssociations.has("COLLABORATOR");
      try {
        const permRes = await gh.rest(
          `/repos/${gh.repository}/collaborators/${encodeURIComponent(senderLogin)}/permission`
        );
        const level =
          permRes.ok && typeof permRes.data?.permission === "string"
            ? permRes.data.permission.trim().toLowerCase()
            : "";
        canProvisionBranch = ownerOnly
          ? level === "admin"
          : level === "admin" || level === "maintain" || level === "write";
      } catch {
        canProvisionBranch = false;
      }
    } else if (!senderLogin && event?.sender !== undefined) {
      canProvisionBranch = false;
    }
  }

  let parsed;
  try {
    parsed = parseIssueOrPrTitle(issueTitle, config.allowedTypes);
  } catch (err) {
    await gh.upsertBotComment(
      issueNumber,
      ISSUE_GUARD_MARKER,
      [
        "⛔ **Invalid Issue Title**",
        "",
        sanitizeCommentText(err.message),
        "",
        "**Required formats:**",
        "- Regular task: `<type>: <description>` (e.g. `chore: update md files`, `feat: add rate limit check`)",
        "- Release task: `release: v<major>.<minor>.<patch>` (e.g. `release: v1.0.0`)",
        "",
        `_Rename this issue title to re-run validation${canProvisionBranch ? ` and create its branch from ${formatInlineCode(config.devBranch)} automatically` : ""}._`,
      ].join("\n")
    );
    throw new ActionRuntimeError(err.message);
  }

  if (parsed.kind === "release") {
    if (!canProvisionBranch) {
      const msg = "Only repository maintainers/collaborators may open 'release: v<version>' issues.";
      await gh.upsertBotComment(issueNumber, ISSUE_GUARD_MARKER, `⛔ **Release Issue Blocked**\n\n${msg}`);
      const closeRes = await gh.rest(`/repos/${gh.repository}/issues/${issueNumber}`, {
        method: "PATCH",
        body: { state: "closed", state_reason: "not_planned" },
      });
      if (!closeRes.ok) {
        logWarning(`Could not auto-close unauthorized release Issue #${issueNumber} (HTTP ${closeRes.status}).`);
      }
      throw new ActionRuntimeError(msg);
    }

    const tags = await gh.listAllTags();
    const latest = findLatestVersion(tags);
    if (latest && compareSemver(parsed.semver, latest) <= 0) {
      const suggested = suggestNextPatchVersion(latest);
      const msg = `Release version v${parsed.version} must be strictly higher than existing release v${latest.version}. Rename this issue to e.g. "release: v${suggested}".`;
      await gh.upsertBotComment(issueNumber, ISSUE_GUARD_MARKER, `⛔ **Release Issue Blocked**\n\n${msg}`);
      throw new ActionRuntimeError(msg);
    }

    const rawIssueBody = typeof issue.body === "string" ? issue.body : "";
    const isHotfixReleaseIssue =
      /<!--\s*eggy-release-source:\s*hotfix\b/i.test(rawIssueBody) ||
      /\bhotfix\s*->\s*main\b/i.test(rawIssueBody);

    if (isHotfixReleaseIssue) {
      setOutput("branch", config.hotfixBranch || "hotfix", outputEnv);
      await gh.upsertBotComment(
        issueNumber,
        ISSUE_GUARD_MARKER,
        [
          `✅ **Hotfix Release Issue Validated (\`${parsed.title}\`)**`,
          "",
          `- Hotfix branches are cut strictly from \`${config.mainBranch}\` (never \`${config.devBranch}\`) and merge into \`${config.mainBranch}\` via **Signed Merge Commit**.`,
          `- Run \`eggy production\` (or comment \`/production\` / \`/release\` on the Pull Request) once CI & CodeRabbit checks pass.`,
        ].join("\n")
      );
      return;
    }

    const releaseStem = getReleaseStem(config);
    const desiredReleaseBranch = `${releaseStem}/${parsed.tag}`;
    const { branchName: releaseBranchName, resolvedDev: releaseSourceDev } =
      await createBranchFromDev(gh, {
        config,
        issueNodeId,
        repositoryNodeId,
        issueNumber,
        desiredBranch: desiredReleaseBranch,
        allowNumericSuffix: false,
      });
    setOutput("branch", releaseBranchName, outputEnv);
    const compareUrl = `${gh.repoWebUrl}/compare/${encodeURIComponent(config.mainBranch)}...${encodeURIComponent(releaseBranchName)}?expand=1&title=${encodeURIComponent(parsed.title)}`;
    await gh.upsertBotComment(
      issueNumber,
      ISSUE_GUARD_MARKER,
      [
        `✅ **Release Issue Validated & Branch \`${releaseBranchName}\` Ready (from \`${releaseSourceDev}\`)**`,
        "",
        `- Open the release Pull Request from \`${releaseBranchName}\` → \`${config.mainBranch}\` named **\`${parsed.title}\`**: [Create Release PR](${compareUrl})`,
        `- \`issues:\` and \`commits:\` will be populated automatically; deploy \`${releaseStem}/v*\` to UAT/staging if needed (use \`eggy task fix "<title>" --release\` for UAT fixes), then run \`eggy production\` or comment \`/production\` (or \`/release\`) on the Pull Request once checks pass so the release bot merges it as a Verified merge commit.`,
        ...(latest && parsed.semver.major > latest.major
          ? [`- ⚠️ Major version bump (\`v${latest.version}\` → \`${parsed.tag}\`): include \`BREAKING CHANGE: ...\` at the top of the PR description.`]
          : []),
      ].join("\n")
    );
    return;
  }

  const requestedTaskBase = extractValidatedTaskBaseFromIssueBody(
    issue.body,
    config,
    parsed.type,
    parsed.breaking
  );

  if (!canProvisionBranch) {
    await gh.upsertBotComment(
      issueNumber,
      ISSUE_GUARD_MARKER,
      [
        "✅ **Issue Title Validated**",
        "",
        `Automatic in-repository branch creation from ${formatInlineCode(config.devBranch)} is restricted to repository collaborators. External contributors may fork ${formatInlineCode(config.devBranch)} into ${formatInlineCode(parsed.branchName)} and open a Pull Request targeting ${formatInlineCode(config.devBranch)} titled **${formatInlineCode(parsed.title)}** with \`Closes #${issueNumber}\`.`,
      ].join("\n")
    );
    console.log(
      `Validated Issue #${issueNumber}; skipped in-repo branch creation for author_association='${issue.author_association || "NONE"}'.`
    );
    return;
  }

  const effectivePoolBranch =
    config.dependabotPoolBranch?.trim() || DEFAULT_DEPENDABOT_POOL_BRANCH;
  const isDependabotPoolIssue =
    parsed.title === DEFAULT_DEPENDABOT_POOL_ISSUE_TITLE ||
    parsed.branchName === effectivePoolBranch;

  const existingBranchComment = await gh.findCommentWithMarker(issueNumber, ISSUE_BRANCH_MARKER_PREFIX);
  const existingBranch = existingBranchComment
    ? extractValidatedBranchFromComment(existingBranchComment.body)
    : null;
  let incompatibleExistingBranch = null;
  if (existingBranch) {
    if (isDependabotPoolIssue || doesWorkBranchMatchParsedTitle(existingBranch, parsed, issueNumber)) {
      setOutput("branch", existingBranch, outputEnv);
      await gh.upsertBotComment(
        issueNumber,
        ISSUE_GUARD_MARKER,
        renderIssueBranchComment({
          branchName: existingBranch,
          devBranch: requestedTaskBase || config.devBranch,
          issueTitle: parsed.title,
        })
      );
      console.log(
        `Issue #${issueNumber} already has branch '${existingBranch}'; updated instructions for current title.`
      );
      return;
    }
    incompatibleExistingBranch = existingBranch;
  }

  const extractValidatedExistingBranchFromIssueBody = async (issueBody) => {
    const rawCandidate = extractLinearCommentMarkerValue(
      String(issueBody ?? ""),
      "eggy-existing-branch",
      false
    );
    if (!rawCandidate) return { matched: null, incompatible: null };
    let candidate;
    try {
      candidate = validateBranchName(rawCandidate, "eggy-existing-branch");
    } catch {
      return { matched: null, incompatible: null };
    }
    const relStem = getReleaseStem(config);
    const hfStem = config.hotfixBranch ? String(config.hotfixBranch).trim() : null;
    if (
      candidate === config.mainBranch ||
      candidate === config.devBranch ||
      candidate === relStem ||
      candidate.startsWith(`${relStem}/`) ||
      (hfStem && (candidate === hfStem || candidate.startsWith(`${hfStem}/`)))
    ) {
      return { matched: null, incompatible: null };
    }
    if (!isDependabotPoolIssue && !doesWorkBranchMatchParsedTitle(candidate, parsed, issueNumber)) {
      return { matched: null, incompatible: candidate };
    }
    if (candidate === parsed.branchName) {
      return { matched: candidate, incompatible: null };
    }
    const existingRef = await gh.rest(
      `/repos/${gh.repository}/git/ref/heads/${encodeRef(candidate)}`
    );
    if (existingRef.ok) {
      return { matched: candidate, incompatible: null };
    }
    return { matched: null, incompatible: null };
  };

  const bodyBranchCheck = await extractValidatedExistingBranchFromIssueBody(issue.body);
  const validatedExistingBranch = bodyBranchCheck.matched;
  if (!incompatibleExistingBranch && bodyBranchCheck.incompatible) {
    incompatibleExistingBranch = bodyBranchCheck.incompatible;
  }
  const hasMatchingExistingBranchMarker = Boolean(validatedExistingBranch);
  const issueAuthor = String(issue.user?.login || "").trim();

  const { branchName, resolvedDev } = await createBranchFromDev(gh, {
    config,
    issueNodeId,
    repositoryNodeId,
    issueNumber,
    desiredBranch: isDependabotPoolIssue
      ? effectivePoolBranch
      : validatedExistingBranch || parsed.branchName,
    allowNumericSuffix: !isDependabotPoolIssue,
    reuseExistingBranch: hasMatchingExistingBranchMarker || isDependabotPoolIssue,
    alwaysReuseExisting: isDependabotPoolIssue,
    expectedTitle: parsed.title,
    issueAuthor,
    explicitBaseBranch: requestedTaskBase,
  });

  setOutput("branch", branchName, outputEnv);
  const baseBranchComment = renderIssueBranchComment({
    branchName,
    devBranch: resolvedDev,
    issueTitle: parsed.title,
  });
  const renameNotice = incompatibleExistingBranch
    ? `\n\n> ⚠️ Existing branch ${formatInlineCode(incompatibleExistingBranch)} does not match Issue #${issueNumber}'s 1:1 slug (${formatInlineCode(branchName)}). If you have local commits on it, rename it, rebase onto ${formatInlineCode(`origin/${branchName}`)} (resolving any conflicts with \`git rebase --continue\` before pushing), and push to the 1:1 branch:\n> \`git fetch origin && git branch -m ${incompatibleExistingBranch} ${branchName} && git rebase origin/${branchName} && git push -u origin ${branchName}\``
    : "";
  await gh.upsertBotComment(issueNumber, ISSUE_GUARD_MARKER, `${baseBranchComment}${renameNotice}`);
  console.log(`Created branch '${branchName}' from '${resolvedDev}' for Issue #${issueNumber}.`);
}

async function findOpenIssuesByExactTitle(
  gh,
  targetTitle,
  headRef,
  {
    trustedAssociations = null,
    requireTrusted = false,
    disambiguateByHeadSuffix = true,
    returnSearchMeta = false,
  } = {}
) {
  const wanted = String(targetTitle ?? "").trim();
  if (!wanted) return returnSearchMeta ? { matches: [], incomplete: false } : [];

  let matches = [];
  let incomplete = false;
  for (let page = 1; page <= 10; page += 1) {
    const res = await gh.rest(`/repos/${gh.repository}/issues?state=open&per_page=100&page=${page}`);
    if (!res.ok || !Array.isArray(res.data)) {
      throw new ActionRuntimeError(`Failed to search open issues (HTTP ${res.status}).`);
    }
    if (res.data.length === 0) break;
    for (const item of res.data) {
      if (item?.pull_request) continue;
      if (String(item?.title || "").trim() === wanted) {
        const effAssoc = trustedAssociations
          ? await resolveEffectiveAuthorAssociation(
              gh,
              item.author_association,
              item.user?.login,
              trustedAssociations
            )
          : typeof item.author_association === "string"
            ? item.author_association
            : undefined;
        matches.push({
          number: item.number,
          title: item.title || "",
          state: typeof item.state === "string" ? item.state : "open",
          authorAssociation: effAssoc,
          isPullRequest: false,
        });
      }
    }
    if (res.data.length < 100) break;
    if (page === 10) incomplete = true;
  }

  if (requireTrusted && trustedAssociations && !trustedAssociations.has("*")) {
    matches = matches.filter(
      (m) => !m.authorAssociation || isTrustedAuthorAssociation(m.authorAssociation, trustedAssociations)
    );
  }

  if (disambiguateByHeadSuffix && matches.length > 1 && headRef) {
    const suffixMatch = String(headRef).match(/-(\d+)$/);
    if (suffixMatch) {
      const bySuffix = matches.find((m) => m.number === Number(suffixMatch[1]));
      if (bySuffix) {
        const resolved = [bySuffix];
        return returnSearchMeta ? { matches: resolved, incomplete } : resolved;
      }
    }
  }

  if (matches.length > 1 && trustedAssociations && !trustedAssociations.has("*")) {
    const trustedOnly = matches.filter(
      (m) => !m.authorAssociation || isTrustedAuthorAssociation(m.authorAssociation, trustedAssociations)
    );
    if (trustedOnly.length === 1) {
      return returnSearchMeta ? { matches: trustedOnly, incomplete } : trustedOnly;
    }
  }

  return returnSearchMeta ? { matches, incomplete } : matches;
}

function isOpenPrItemSameRepo(item, repoFullName) {
  if (!item?.head?.repo) return false;
  if (
    typeof item.head.repo.id === "number" &&
    typeof item?.base?.repo?.id === "number" &&
    item.head.repo.id !== item.base.repo.id
  ) {
    return false;
  }
  const headRepoFullName =
    typeof item.head.repo.full_name === "string" ? item.head.repo.full_name.trim() : "";
  const expectedFullName = String(repoFullName || "").trim();
  return Boolean(
    headRepoFullName &&
      expectedFullName &&
      headRepoFullName.toLowerCase() === expectedFullName.toLowerCase()
  );
}

async function findConflictingOpenPrs(gh, { currentPrNumber, issueNumber, issueTitle }) {
  const conflicts = [];
  const wantedTitle = String(issueTitle ?? "").trim();

  for (let page = 1; page <= 10; page += 1) {
    const res = await gh.rest(`/repos/${gh.repository}/pulls?state=open&per_page=100&page=${page}`);
    if (!res.ok || !Array.isArray(res.data)) {
      throw new ActionRuntimeError(`Failed to list open Pull Requests (HTTP ${res.status}).`);
    }
    if (res.data.length === 0) break;
    for (const other of res.data) {
      if (typeof other?.number !== "number" || other.number === currentPrNumber) continue;
      if (!isOpenPrItemSameRepo(other, gh.repository)) continue;
      const otherIssues = extractLinkedIssueNumbers(other.body || "");
      const claimsSameIssue =
        otherIssues.includes(issueNumber) ||
        (otherIssues.length === 0 && wantedTitle && String(other.title || "").trim() === wantedTitle);
      if (claimsSameIssue) {
        conflicts.push(`#${other.number}`);
      }
    }
    if (res.data.length < 100) break;
  }

  return conflicts;
}

function isOpenPrItemTrustedBot(item, targetRule, repoFullName) {
  if (!targetRule) return false;
  const headRef = typeof item?.head?.ref === "string" ? item.head.ref : "";
  const isSameRepo = isOpenPrItemSameRepo(item, repoFullName);
  const authorLogin = typeof item?.user?.login === "string" ? item.user.login : "";
  const authorType = item?.user?.type === "Bot" ? "Bot" : "User";
  return isTrustedBotPullRequest({
    headRef,
    authorLogin,
    authorType,
    isSameRepo,
    targetRule,
  });
}

async function hasExistingBotRebaseComment(gh, prNumber) {
  try {
    const commentsRes = await gh.rest(
      `/repos/${gh.repository}/issues/${prNumber}/comments?per_page=50`
    );
    if (!commentsRes.ok || !Array.isArray(commentsRes.data)) return false;
    return commentsRes.data.some(
      (c) =>
        c?.user?.type === "Bot" &&
        typeof c.body === "string" &&
        /@dependabot\s+rebase\b/i.test(c.body)
    );
  } catch {
    return false;
  }
}

async function findBlockingActiveIntegrationPr(
  gh,
  {
    baseBranch,
    mainBranch,
    currentPrNumber,
    currentPrDraft = false,
    currentIsTrustedBot = false,
    targetRule = null,
    lockMode = "all",
    action,
  }
) {
  if (currentIsTrustedBot && currentPrDraft) {
    return null;
  }

  const others = [];

  for (let page = 1; page <= 10; page += 1) {
    const res = await gh.rest(
      `/repos/${gh.repository}/pulls?state=open&base=${encodeURIComponent(baseBranch)}&per_page=100&page=${page}`
    );
    if (!res.ok || !Array.isArray(res.data)) {
      throw new ActionRuntimeError(
        `Failed to inspect open Pull Requests on '${baseBranch}' (HTTP ${res.status}).`
      );
    }
    if (res.data.length === 0) break;
    for (const item of res.data) {
      if (typeof item?.number !== "number" || item.number === currentPrNumber) continue;
      if (typeof item?.base?.ref === "string" && item.base.ref !== baseBranch) continue;
      if (!isOpenPrItemSameRepo(item, gh.repository)) continue;
      others.push({
        number: item.number,
        title: typeof item.title === "string" ? item.title.trim() : "",
        headRef: typeof item?.head?.ref === "string" ? item.head.ref : "",
        draft: Boolean(item.draft),
        isTrustedBot: isOpenPrItemTrustedBot(item, targetRule, gh.repository),
      });
    }
    if (res.data.length < 100) break;
  }

  if (others.length === 0) return null;

  // Draft Tier-3 conflict-alert PRs (`draft && (headRef === mainBranch || chore/sync-<main>-*)`) and parked Draft trusted-bot PRs
  // must NEVER block human feature/fix PRs from running Draft CI checks on `dev`!
  const eligibleBlockers = others.filter(
    (p) =>
      !(
        p.draft &&
        (p.headRef === mainBranch ||
          isSystemMainToDevSyncBranch(p.headRef, mainBranch) ||
          p.isTrustedBot)
      )
  );
  if (eligibleBlockers.length === 0) return null;

  const prioritySyncPr = eligibleBlockers.find(
    (p) =>
      !p.draft &&
      (p.headRef === mainBranch || isSystemMainToDevSyncBranch(p.headRef, mainBranch))
  );
  if (prioritySyncPr) return prioritySyncPr;

  if (lockMode === "off") return null;
  if (lockMode === "ready-only" && currentPrDraft) return null;

  const blockingPool =
    lockMode === "ready-only" ? eligibleBlockers.filter((p) => !p.draft) : eligibleBlockers;
  if (blockingPool.length === 0) return null;

  blockingPool.sort((a, b) => a.number - b.number);

  // Enforce strict FIFO by PR number so simultaneous PRs never mutually deadlock. A reopened or
  // newly promoted (`ready_for_review`) PR must never steal ownership from a higher-numbered PR
  // that already holds the queue, so it queues behind any other open PR. A queued PR (guard
  // comment shows the lock notice) is skipped only while the PR named in its notice is still open
  // and enforcing the lock (e.g. a reopened or promoted PR queued behind the current owner). A
  // stale notice whose blocker already closed does not prove anything: that PR is the pending FIFO
  // head, so it keeps blocking later PRs.
  const liveOwnerNumbers = new Set([currentPrNumber, ...blockingPool.map((p) => p.number)]);
  const blockerCache = new Map();
  const candidates =
    action === "reopened" || action === "ready_for_review"
      ? blockingPool
      : blockingPool.filter((p) => p.number < currentPrNumber);
  for (const candidate of candidates) {
    if (await isPrQueuedBehindLiveOwner(gh, candidate.number, liveOwnerNumbers, blockerCache)) {
      continue;
    }
    return candidate;
  }
  return null;
}

const PR_QUEUED_NOTICE = "🔒 **Pull Request Queued";
const PR_QUEUED_BLOCKER_RE = /is currently locked while Pull Request #(\d+)\b/;
const PR_DRAFT_PARK_FAILED_NOTICE = "⛔ **Failed to Park Dependabot PR as Draft";

async function parkPullRequestAsDraftOrThrow(
  gh,
  { prNumber, prNodeId, baseRef, reason, allowTokenRestrictionFallback = false }
) {
  if (!prNodeId) {
    const msg = `Failed to park PR #${prNumber} as Draft (${reason}): missing pull_request.node_id.`;
    await gh.upsertBotComment(
      prNumber,
      PR_GUARD_MARKER,
      [
        `${PR_DRAFT_PARK_FAILED_NOTICE} (\`${baseRef}\`)**`,
        "",
        `- ${sanitizeCommentText(msg)}`,
        `- Convert PR #${prNumber} to Draft manually or re-trigger validation (e.g. synchronize or reopen) to retry parking.`,
      ].join("\n")
    );
    throw new ActionRuntimeError(msg);
  }
  const draftRes = await gh.graphql(
    `mutation($pullRequestId: ID!) {
      convertPullRequestToDraft(input: { pullRequestId: $pullRequestId }) {
        pullRequest { id isDraft }
      }
    }`,
    { pullRequestId: prNodeId }
  );
  const isDraftNow = Boolean(draftRes?.data?.convertPullRequestToDraft?.pullRequest?.isDraft);
  if (!draftRes?.ok || draftRes.errors?.length || !isDraftNow) {
    const detail =
      draftRes?.errors?.map((e) => e?.message).filter(Boolean).join("; ") ||
      `HTTP ${draftRes?.status || 0}`;
    if (isGitHubDraftPrPlanRestrictionError(draftRes?.status ?? 200, detail)) {
      const planWarn = `GitHub Free blocks Draft Pull Requests on private organization repositories (${detail}). Proceeding with non-Draft PR #${prNumber} under Eggy software CI/review gates — upgrade to GitHub Team/Enterprise to enable Draft PR parking.`;
      logWarning(planWarn);
      await gh.upsertBotComment(
        prNumber,
        PR_GUARD_MARKER,
        [
          `⚠️ **Draft PR Unavailable on Current GitHub Plan (\`${baseRef}\`)**`,
          "",
          `- ${sanitizeCommentText(planWarn)}`,
        ].join("\n")
      );
      return false;
    }
    if (
      allowTokenRestrictionFallback &&
      /resource not accessible by integration/i.test(detail)
    ) {
      const tokenWarn = `GitHub Actions GITHUB_TOKEN cannot convert Dependabot PR #${prNumber} to Draft (${detail}). Proceeding with validation because '${baseRef}' is an isolated Dependabot branch pool that does not lock the integration branch.`;
      logWarning(tokenWarn);
      await gh.upsertBotComment(
        prNumber,
        PR_GUARD_MARKER,
        [
          `ℹ️ **Dependabot Pool PR Validated Without Draft Parking (\`${baseRef}\`)**`,
          "",
          `- ${sanitizeCommentText(tokenWarn)}`,
          `- Run \`eggy deps pool --all\`, \`eggy deps check\`, and \`eggy deps promote --pool\` when ready to promote updates to \`dev\`.`,
        ].join("\n")
      );
      return false;
    }
    const msg = `Failed to park PR #${prNumber} as Draft (${reason}): ${detail}.`;
    await gh.upsertBotComment(
      prNumber,
      PR_GUARD_MARKER,
      [
        `${PR_DRAFT_PARK_FAILED_NOTICE} (\`${baseRef}\`)**`,
        "",
        `- ${sanitizeCommentText(msg)}`,
        `- Convert PR #${prNumber} to Draft manually or re-trigger validation (e.g. \`@dependabot rebase\`, synchronize, or reopen) to retry parking.`,
      ].join("\n")
    );
    throw new ActionRuntimeError(msg);
  }
  return true;
}

async function readQueuedBlockerNumber(gh, prNumber, blockerCache) {
  if (blockerCache.has(prNumber)) {
    return blockerCache.get(prNumber);
  }
  if (typeof gh?.findCommentWithMarker !== "function") {
    blockerCache.set(prNumber, null);
    return null;
  }
  try {
    const comment = await gh.findCommentWithMarker(prNumber, PR_GUARD_MARKER);
    if (typeof comment?.body !== "string" || !comment.body.includes(PR_QUEUED_NOTICE)) {
      blockerCache.set(prNumber, null);
      return null;
    }
    const blocker = PR_QUEUED_BLOCKER_RE.exec(comment.body);
    const blockerNumber = blocker ? Number(blocker[1]) : NaN;
    const valid =
      Number.isInteger(blockerNumber) && blockerNumber > 0 && blockerNumber !== prNumber
        ? blockerNumber
        : null;
    blockerCache.set(prNumber, valid);
    return valid;
  } catch {
    blockerCache.set(prNumber, null);
    return null;
  }
}

async function isPrQueuedBehindLiveOwner(gh, prNumber, liveOwnerNumbers, blockerCache = new Map()) {
  const firstBlocker = await readQueuedBlockerNumber(gh, prNumber, blockerCache);
  if (!firstBlocker || !liveOwnerNumbers.has(firstBlocker)) {
    return false;
  }
  const visited = [prNumber];
  const visitedSet = new Set(visited);
  let curr = firstBlocker;
  while (curr !== null && liveOwnerNumbers.has(curr)) {
    if (visitedSet.has(curr)) {
      // Mutual queue notice cycle: break tie deterministically by strict FIFO PR number so the
      // lowest-numbered PR in the cycle is never skipped and cannot admit a second Ready PR.
      if (curr === prNumber) {
        return visited.some((num) => num < prNumber);
      }
      return true;
    }
    visited.push(curr);
    visitedSet.add(curr);
    const next = await readQueuedBlockerNumber(gh, curr, blockerCache);
    if (next === null || !liveOwnerNumbers.has(next)) {
      // Reached a live owner with no active live queue notice (e.g. reopened-owner case).
      return true;
    }
    curr = next;
  }
  return false;
}

function resolveQueueLockMode(config) {
  return config?.devQueueLock || (config?.accountType === "organization" ? "ready-only" : "all");
}

function isLockedIntegrationOrHotfixTarget(baseRef, config, matrix) {
  const releaseStem = getReleaseStem(config);
  const hotfixStem = config.hotfixBranch || matrix?.hotfixBranch || null;
  const poolBranch =
    config.dependabotMode === "branch-pool" ? config.dependabotPoolBranch || null : null;
  return (
    baseRef === config.devBranch ||
    (Array.isArray(matrix?.devCandidates) && matrix.devCandidates.includes(baseRef)) ||
    Boolean(poolBranch && baseRef === poolBranch) ||
    Boolean(hotfixStem && (baseRef === hotfixStem || isHotfixStagingBranch(baseRef, hotfixStem))) ||
    isReleaseStagingBranch(baseRef, releaseStem)
  );
}

function isPriorityMainToDevSyncPr({ headRef, baseRef, isSameRepo, config, matrix }) {
  if (!isSameRepo) return false;
  const isDevBase =
    baseRef === config.devBranch ||
    (Array.isArray(matrix?.devCandidates) && matrix.devCandidates.includes(baseRef));
  return (
    isDevBase &&
    (headRef === config.mainBranch || isSystemMainToDevSyncBranch(headRef, config.mainBranch))
  );
}

async function fetchPullRequestCommits(gh, prNumber) {
  const all = [];
  for (let page = 1; page <= 10; page += 1) {
    const res = await gh.rest(`/repos/${gh.repository}/pulls/${prNumber}/commits?per_page=100&page=${page}`);
    if (!res.ok || !Array.isArray(res.data)) {
      throw new ActionRuntimeError(`Failed to fetch commits for PR #${prNumber} (HTTP ${res.status}).`);
    }
    if (res.data.length === 0) break;
    for (const item of res.data) {
      all.push({
        sha: item.sha || "",
        message: item.commit?.message || "",
        parentCount: item.parents?.length ?? 1,
      });
    }
    if (res.data.length < 100) break;
  }

  const nonMerge = all.filter((c) => c.parentCount <= 1);
  return nonMerge.length > 0 ? nonMerge : all;
}

async function verifyDependabotFastTrackSafety(
  gh,
  pr,
  { title = "", body = "", allowMajorVersionBump = false, allowedBotLogins } = {}
) {
  const prNum = pr?.number;
  if (typeof prNum !== "number") {
    return { safeForAutoMerge: false, reasons: ["invalid-pr-number"] };
  }
  const filesRes = await gh.rest(`/repos/${gh.repository}/pulls/${prNum}/files?per_page=100`);
  if (
    !filesRes.ok ||
    !Array.isArray(filesRes.data) ||
    filesRes.data.length === 0 ||
    filesRes.data.length >= 100
  ) {
    return { safeForAutoMerge: false, reasons: ["changed-files-unavailable-or-truncated"] };
  }
  const commitsRes = await gh.rest(`/repos/${gh.repository}/pulls/${prNum}/commits?per_page=100`);
  if (
    !commitsRes.ok ||
    !Array.isArray(commitsRes.data) ||
    commitsRes.data.length === 0 ||
    commitsRes.data.length >= 100
  ) {
    return { safeForAutoMerge: false, reasons: ["commits-unavailable-or-truncated"] };
  }
  const commitAuthors = commitsRes.data.map((c) => ({
    login: typeof c?.author?.login === "string" ? c.author.login : "",
    type: typeof c?.author?.type === "string" ? c.author.type : "",
    verified: c?.commit?.verification?.verified === true,
    committerLogin: typeof c?.committer?.login === "string" ? c.committer.login : "",
    committerType: typeof c?.committer?.type === "string" ? c.committer.type : "",
  }));
  const rawCommitMessages = commitsRes.data
    .map((c) => (typeof c?.commit?.message === "string" ? c.commit.message.trim() : ""))
    .filter(Boolean);
  const labels = Array.isArray(pr?.labels)
    ? pr.labels.map((l) => (typeof l === "string" ? l : String(l?.name ?? "")))
    : [];
  return evaluateDependabotPromoteSafetyGuard({
    changedFiles: filesRes.data,
    commitMessages: [
      `${String(title ?? "").trim()}\n${String(body ?? "").trim()}`,
      ...rawCommitMessages,
    ],
    commitAuthors,
    ...(Array.isArray(allowedBotLogins) ? { allowedBotLogins } : {}),
    labels,
    policy: {
      blockOnWorkflowScriptChange: true,
      autoMergeOnlyMinorPatch: !allowMajorVersionBump,
    },
  });
}

export async function runPrValidateMode(gh, event, config) {
  const pr = event?.pull_request;
  if (!pr || typeof pr.number !== "number") {
    throw new ActionRuntimeError("pr-validate mode requires a 'pull_request' event payload.");
  }

  const prNumber = pr.number;
  const prNodeId = typeof pr.node_id === "string" ? pr.node_id : "";
  const prTitle = pr.title || "";
  let effectivePrBody = pr.body || "";
  let effectiveBaseRef = pr.base?.ref || "";
  let effectiveDraft = Boolean(pr.draft);
  const eventAction = String(event?.action || "");
  const headRef = pr.head?.ref || "";
  const isSameRepo = isOpenPrItemSameRepo(pr, pr.base?.repo?.full_name || gh.repository);
  const authorLogin = pr.user?.login || "";
  const authorType = pr.user?.type === "Bot" ? "Bot" : "User";
  const matrix =
    config.branchMatrix ||
    buildBranchMatrix({
      mainBranch: config.mainBranch,
      devBranch: config.devBranch,
      hotfixBranch: config.hotfixBranch,
      allowedTypes: config.allowedTypes,
    });
  const effectiveConfig = { ...config, branchMatrix: matrix };
  let retargetedSecurityPr = false;
  let parkedThisRun = false;

  // Auto-retarget Dependabot Security Updates that GitHub forces onto `main` -> `dev` or pool branch.
  if (
    String(pr.state || "open").toLowerCase() === "open" &&
    isDependabotSecurityPrTargetingMain({
      headRef,
      baseRef: effectiveBaseRef,
      authorLogin,
      authorType,
      isSameRepo,
      config: effectiveConfig,
    })
  ) {
    let retargetBase = resolveDependabotTargetBranch(effectiveConfig);
    if (retargetBase !== effectiveConfig.devBranch) {
      const poolExistsRes = await gh.rest(
        `/repos/${gh.repository}/git/ref/heads/${encodeRef(retargetBase)}`
      );
      if (!poolExistsRes.ok) {
        retargetBase = effectiveConfig.devBranch;
      }
    }
    const retargetRes = await gh.rest(`/repos/${gh.repository}/pulls/${prNumber}`, {
      method: "PATCH",
      body: { base: retargetBase },
    });
    if (retargetRes.ok) {
      effectiveBaseRef = retargetBase;
      retargetedSecurityPr = true;
      const isEggyFirstPartySecurityPr = isOfficialEggyFirstPartyDependabotUpdate({
        title: prTitle,
        headRef,
        body: effectivePrBody,
      });
      const candidateFastTrackSecurity =
        effectiveConfig.dependabotMode === "auto-merge" ||
        isEggyFirstPartySecurityPr ||
        (effectiveConfig.dependabotMode === "branch-pool" &&
          effectiveBaseRef === effectiveConfig.dependabotPoolBranch &&
          isDependabotPrSafeMinorOrPatch({ title: prTitle, headRef, body: effectivePrBody }));
      let verifiedFastTrackSecurity = false;
      if (candidateFastTrackSecurity && !effectiveDraft) {
        const guard = await verifyDependabotFastTrackSafety(gh, pr, {
          title: prTitle,
          body: effectivePrBody,
          allowMajorVersionBump:
            effectiveConfig.dependabotMode === "auto-merge" || isEggyFirstPartySecurityPr,
          allowedBotLogins: resolveTargetBranchRule(matrix, effectiveBaseRef)?.allowedBots,
        });
        verifiedFastTrackSecurity = guard.safeForAutoMerge;
      }
      if (!verifiedFastTrackSecurity && !effectiveDraft) {
        const parkedSecurity = await parkPullRequestAsDraftOrThrow(gh, {
          prNumber,
          prNodeId,
          baseRef: effectiveBaseRef,
          reason: `security update retargeted to '${effectiveBaseRef}'`,
          allowTokenRestrictionFallback:
            effectiveConfig.dependabotMode === "branch-pool" &&
            effectiveBaseRef === effectiveConfig.dependabotPoolBranch,
        });
        if (parkedSecurity) {
          effectiveDraft = true;
          parkedThisRun = true;
        }
      }
      await gh
        .rest(`/repos/${gh.repository}/issues/${prNumber}/labels`, {
          method: "POST",
          body: { labels: ["security", "dependencies"] },
        })
        .catch(() => undefined);
      await gh.upsertBotComment(
        prNumber,
        PR_GUARD_MARKER,
        [
          `🛡️ **Dependabot Security Update Retargeted (\`${effectiveConfig.mainBranch}\` → \`${effectiveBaseRef}\`)**`,
          "",
          `- GitHub Security Updates target \`${effectiveConfig.mainBranch}\` by default, which is reserved for signed SemVer releases.`,
          `- Eggy automatically retargeted this PR onto \`${effectiveBaseRef}\`${effectiveDraft ? " and parked it as Draft" : ""}.`,
          `- Run \`eggy deps\` (or \`eggy dependabot\`) or mark this PR **Ready for review** when you are ready to promote it.`,
        ].join("\n")
      );
      if (
        authorLogin.toLowerCase() === "dependabot[bot]" &&
        !(await hasExistingBotRebaseComment(gh, prNumber))
      ) {
        await gh
          .rest(`/repos/${gh.repository}/issues/${prNumber}/comments`, {
            method: "POST",
            body: { body: "@dependabot rebase" },
          })
          .catch(() => undefined);
      }
      console.log(
        `PR #${prNumber} security update retargeted from '${effectiveConfig.mainBranch}' to '${effectiveBaseRef}'.`
      );
    }
  }

  const targetRule = resolveTargetBranchRule(matrix, effectiveBaseRef);
  const isTrustedBot = isTrustedBotPullRequest({
    headRef,
    authorLogin,
    authorType,
    isSameRepo,
    targetRule,
  });

  // Auto-park trusted-bot PRs as Draft ("Virtual Draft Pool") unless they pass full
  // `evaluateDependabotPromoteSafetyGuard` verification (safe dependency manifest paths,
  // non-truncated non-lockfile patches, zero lifecycle script or unpinned workflow mutations).
  const isEggyFirstPartyTitle = isOfficialEggyFirstPartyDependabotUpdate({
    title: prTitle,
    headRef,
    body: effectivePrBody,
  });
  const isSafeMinorOrPatchTitle =
    isEggyFirstPartyTitle ||
    isDependabotPrSafeMinorOrPatch({
      title: prTitle,
      headRef,
      body: effectivePrBody,
    });
  const candidateUnparkedBot =
    effectiveConfig.dependabotMode === "auto-merge" ||
    isEggyFirstPartyTitle ||
    (effectiveConfig.dependabotMode === "branch-pool" &&
      effectiveBaseRef === effectiveConfig.dependabotPoolBranch &&
      isSafeMinorOrPatchTitle);
  let verifiedUnparkedBot = false;
  if (isTrustedBot && !retargetedSecurityPr && candidateUnparkedBot && !effectiveDraft) {
    const guard = await verifyDependabotFastTrackSafety(gh, pr, {
      title: prTitle,
      body: effectivePrBody,
      allowMajorVersionBump:
        effectiveConfig.dependabotMode === "auto-merge" || isEggyFirstPartyTitle,
      allowedBotLogins: targetRule?.allowedBots,
    });
    verifiedUnparkedBot = guard.safeForAutoMerge;
  }
  const isRetryEvent = eventAction === "synchronize" || eventAction === "reopened";
  let shouldRetryDraftPark = false;
  if (
    isTrustedBot &&
    !retargetedSecurityPr &&
    !verifiedUnparkedBot &&
    !effectiveDraft &&
    isRetryEvent
  ) {
    const priorGuardBody =
      typeof gh?.findCommentWithMarker === "function"
        ? (await gh.findCommentWithMarker(prNumber, PR_GUARD_MARKER))?.body || ""
        : "";
    shouldRetryDraftPark =
      priorGuardBody.includes(PR_DRAFT_PARK_FAILED_NOTICE) ||
      (!isSafeMinorOrPatchTitle && !priorGuardBody) ||
      (candidateUnparkedBot &&
        !verifiedUnparkedBot &&
        !priorGuardBody.includes("Parked in Eggy Virtual Draft Pool"));
  }
  const needsAutoPark =
    isTrustedBot &&
    !retargetedSecurityPr &&
    !verifiedUnparkedBot &&
    !effectiveDraft &&
    (eventAction === "opened" || shouldRetryDraftPark);
  if (needsAutoPark) {
    const parkedBotPr = await parkPullRequestAsDraftOrThrow(gh, {
      prNumber,
      prNodeId,
      baseRef: effectiveBaseRef,
      reason: `trusted bot PR targeting '${effectiveBaseRef}'`,
      allowTokenRestrictionFallback:
        effectiveConfig.dependabotMode === "branch-pool" &&
        effectiveBaseRef === effectiveConfig.dependabotPoolBranch,
    });
    if (parkedBotPr) {
      effectiveDraft = true;
      parkedThisRun = true;
    }
    await gh
      .rest(`/repos/${gh.repository}/issues/${prNumber}/labels`, {
        method: "POST",
        body: { labels: ["dependencies"] },
      })
      .catch(() => undefined);
    if (parkedBotPr) {
      await gh
        .upsertBotComment(
          prNumber,
          PR_GUARD_MARKER,
          [
            `📦 **Parked in Eggy Virtual Draft Pool (\`${effectiveBaseRef}\`)**`,
            "",
            `- Dependabot PRs are parked as Draft so they **never block \`eggy push\`** and **keep CodeRabbit quiet** until promotion.`,
            `- Dependabot will continue auto-rebasing this Draft PR as \`${effectiveBaseRef}\` advances.`,
            `- Run \`eggy deps\` (or \`eggy dependabot\`) — or click **Ready for review** — when you are ready to promote and merge.`,
          ].join("\n")
        )
        .catch((err) => {
          logWarning(`Failed to post Draft pool comment on PR #${prNumber}: ${err?.message || err}`);
        });
    }
  }

  const isLockedQueueTarget = isLockedIntegrationOrHotfixTarget(effectiveBaseRef, effectiveConfig, matrix);
  const isPrioritySync = isPriorityMainToDevSyncPr({
    headRef,
    baseRef: effectiveBaseRef,
    isSameRepo,
    config: effectiveConfig,
    matrix,
  });

  if (isSameRepo && isLockedQueueTarget && !isPrioritySync) {
    const resolvedLockMode = resolveQueueLockMode(effectiveConfig);
    const blockingPr = await findBlockingActiveIntegrationPr(gh, {
      baseBranch: effectiveBaseRef,
      mainBranch: effectiveConfig.mainBranch,
      currentPrNumber: prNumber,
      currentPrDraft: effectiveDraft,
      currentIsTrustedBot: isTrustedBot,
      targetRule,
      lockMode: resolvedLockMode,
      action: eventAction,
    });
    if (blockingPr) {
      const lockMsg = `Target branch '${effectiveBaseRef}' is currently locked while Pull Request #${blockingPr.number}${blockingPr.title ? ` ("${sanitizeCommentText(blockingPr.title)}")` : ""} is still being processed. Only 1 active Pull Request may be processed and squash-merged into '${effectiveBaseRef}' at a time.`;
      await gh.upsertBotComment(
        prNumber,
        PR_GUARD_MARKER,
        [
          `🔒 **Pull Request Queued — Target Branch \`${effectiveBaseRef}\` Is Currently Locked**`,
          "",
          `- ${lockMsg}`,
          `- This Pull Request remains open (preserving Dependabot updates & preview deployments) and its \`validate\` check will automatically unlock once Pull Request #${blockingPr.number} merges or closes.`,
          `- Before merging, ensure your branch is synced with latest \`origin/${effectiveBaseRef}\` (e.g. via \`eggy push\`).`,
        ].join("\n")
      );
      throw new ActionRuntimeError(lockMsg);
    }
  }
  // `isTrustedBot` was already computed above before `devQueueLock` evaluation.

  let linkedIssues = [];
  let conflictingOpenPrs = [];
  const isReleaseTarget =
    targetRule?.kind === "release" || /^release:\s+v/i.test(String(prTitle).trim());

  if (!isTrustedBot) {
    const freshPrRes = await gh.rest(`/repos/${gh.repository}/pulls/${prNumber}`);
    if (freshPrRes.ok && typeof freshPrRes.data?.body === "string") {
      effectivePrBody = freshPrRes.data.body;
    }

    const issueNumbers = extractLinkedIssueNumbers(effectivePrBody);
    if (issueNumbers.length > 0) {
      for (const num of issueNumbers) {
        const res = await gh.rest(`/repos/${gh.repository}/issues/${num}`);
        if (!res.ok || !res.data) {
          linkedIssues.push({ number: num, title: "", isPullRequest: false, missing: true });
          continue;
        }
        const effAssoc = await resolveEffectiveAuthorAssociation(
          gh,
          res.data.author_association,
          res.data.user?.login,
          config.branchAuthorAssociations
        );
        linkedIssues.push({
          number: num,
          title: res.data.title || "",
          state: typeof res.data.state === "string" ? res.data.state : "open",
          authorAssociation: effAssoc,
          isPullRequest: Boolean(res.data.pull_request),
        });
      }
    } else {
      linkedIssues = await findOpenIssuesByExactTitle(gh, prTitle, headRef, {
        trustedAssociations: config.branchAuthorAssociations,
        requireTrusted: isReleaseTarget,
      });
    }

    const missing = linkedIssues.filter((i) => i.missing);
    if (missing.length > 0) {
      const msg = `Linked issue(s) not found in ${gh.repository}: ${missing.map((i) => `#${i.number}`).join(", ")}.`;
      await gh.upsertBotComment(prNumber, PR_GUARD_MARKER, `⛔ **Pull Request Blocked**\n\n- ${msg}`);
      throw new ActionRuntimeError(msg);
    }

    if (
      linkedIssues.length === 1 &&
      !linkedIssues[0].missing &&
      !linkedIssues[0].isPullRequest &&
      String(linkedIssues[0].title || "").trim() !== String(prTitle || "").trim()
    ) {
      const rebound = await findOpenIssuesByExactTitle(gh, prTitle, headRef, {
        trustedAssociations: config.branchAuthorAssociations,
        requireTrusted: isReleaseTarget,
      });
      if (rebound.length === 1) {
        linkedIssues = rebound;
      }
    }

    if (
      linkedIssues.length === 1 &&
      !linkedIssues[0].isPullRequest &&
      String(linkedIssues[0].state || "open").toLowerCase() === "open"
    ) {
      conflictingOpenPrs = await findConflictingOpenPrs(gh, {
        currentPrNumber: prNumber,
        issueNumber: linkedIssues[0].number,
        issueTitle: linkedIssues[0].title,
      });

      if (conflictingOpenPrs.length === 0) {
        const prCommits = await fetchPullRequestCommits(gh, prNumber);
        const generatedBody = buildPrDescription({
          issue: linkedIssues[0],
          commits: prCommits,
          existingBody: effectivePrBody,
          isRelease: isReleaseTarget,
        });

        if (generatedBody && generatedBody.trim() !== String(effectivePrBody).trim()) {
          const updateRes = await gh.rest(`/repos/${gh.repository}/pulls/${prNumber}`, {
            method: "PATCH",
            body: { body: generatedBody },
          });
          if (updateRes.ok) {
            console.log(
              `Auto-populated PR #${prNumber} description with Issue #${linkedIssues[0].number} and ${prCommits.length} commit(s).`
            );
          } else if (updateRes.status === 403) {
            logWarning(
              `Skipping PR #${prNumber} description auto-fill (read-only token on fork Pull Request).`
            );
          } else {
            logWarning(`Could not update PR #${prNumber} description (HTTP ${updateRes.status}).`);
          }
          effectivePrBody = generatedBody;
        }
      }
    }
  }

  const existingTagNames = targetRule?.kind === "release" ? await gh.listAllTags() : [];
  const result = validatePullRequest({
    prTitle,
    prBody: effectivePrBody,
    baseRef: effectiveBaseRef,
    headRef,
    mainBranch: config.mainBranch,
    devBranch: config.devBranch,
    releaseBranch: config.releaseBranch,
    hotfixBranch: config.hotfixBranch,
    allowedTypes: config.allowedTypes,
    branchMatrix: matrix,
    isSameRepo,
    authorLogin,
    authorType,
    linkedIssues,
    existingTagNames,
    allowedIssueAuthorAssociations: config.branchAuthorAssociations,
  });

  if (conflictingOpenPrs.length > 0 && linkedIssues.length === 1) {
    result.ok = false;
    result.errors.push(
      `Issue #${linkedIssues[0].number} is already linked to open Pull Request ${conflictingOpenPrs.join(", ")} (1 Issue = 1 PR).`
    );
  }

  if (!result.ok) {
    await gh.upsertBotComment(
      prNumber,
      PR_GUARD_MARKER,
      [
        "⛔ **Pull Request Governance Check Failed**",
        "",
        ...result.errors.map((e) => `- ${sanitizeCommentText(e)}`),
        "",
        "_Update the Pull Request title/description to automatically re-run this check._",
      ].join("\n")
    );
    throw new ActionRuntimeError(result.errors.join(" | "));
  }

  const PROTECTION_WARNING_MARKER = "<!-- eggy-protection-warning -->";
  if (config?.protectionWarning) {
    await gh.upsertBotComment(
      prNumber,
      PROTECTION_WARNING_MARKER,
      `> [!WARNING]\n> **Unprotected GitHub Repository Warning**\n>\n> ${sanitizeCommentText(config.protectionWarning)}`
    );
  } else {
    const priorProtWarn = await gh.findCommentWithMarker(prNumber, PROTECTION_WARNING_MARKER);
    if (priorProtWarn && priorProtWarn.body.includes("[!WARNING]")) {
      await gh.upsertBotComment(
        prNumber,
        PROTECTION_WARNING_MARKER,
        "✅ **GitHub Branch & Tag Protection is now active.**"
      );
    }
  }

  if (!retargetedSecurityPr && !parkedThisRun) {
    const priorComment = await gh.findCommentWithMarker(prNumber, PR_GUARD_MARKER);
    if (priorComment && (priorComment.body.includes("⛔") || priorComment.body.includes("🔒"))) {
      await gh.upsertBotComment(prNumber, PR_GUARD_MARKER, "✅ **All Pull Request governance checks passed.**");
    }
  }
  console.log(`PR #${prNumber} passed all GitOps governance checks.`);
  return { parkedThisRun };
}

async function revalidateNextQueuedPrInAction(gh, config, baseBranch, closedPrNumber) {
  if (!config || !baseBranch) return;
  const openItems = [];
  for (let page = 1; page <= 10; page += 1) {
    const res = await gh.rest(
      `/repos/${gh.repository}/pulls?state=open&base=${encodeURIComponent(baseBranch)}&sort=created&direction=asc&per_page=100&page=${page}`
    );
    if (!res.ok || !Array.isArray(res.data) || res.data.length === 0) break;
    openItems.push(...res.data);
    if (res.data.length < 100) break;
  }
  if (openItems.length === 0) return;

  const baseRule = resolveTargetBranchRule(config.branchMatrix, baseBranch);
  const lockMode = resolveQueueLockMode(config);
  // Mirror `findBlockingActiveIntegrationPr`: priority sync PRs first, then strict FIFO by PR
  // number (in `ready-only` mode Draft PRs never block, so Ready PRs are unlocked first).
  const getRevalidatePriority = (item) => {
    const head = String(item?.head?.ref || "");
    const isDraft = Boolean(item?.draft);
    if (!isDraft && (head === config.mainBranch || isSystemMainToDevSyncBranch(head, config.mainBranch))) {
      return 0;
    }
    if (isDraft && lockMode === "ready-only") return 2;
    return 1;
  };

  const candidates = openItems
    .filter(
      (item) =>
        typeof item?.number === "number" &&
        item.number !== closedPrNumber &&
        isOpenPrItemSameRepo(item, gh.repository) &&
        !(Boolean(item.draft) && String(item.head?.ref || "") === config.mainBranch) &&
        !(Boolean(item.draft) && isSystemMainToDevSyncBranch(String(item.head?.ref || ""), config.mainBranch)) &&
        !(Boolean(item.draft) && isOpenPrItemTrustedBot(item, baseRule, gh.repository))
    )
    .sort((a, b) => {
      const aPrio = getRevalidatePriority(a);
      const bPrio = getRevalidatePriority(b);
      if (aPrio !== bPrio) return aPrio - bPrio;
      return Number(a.number) - Number(b.number);
    });

  for (const nextItem of candidates) {
    if (!nextItem || typeof nextItem.number !== "number") continue;

    const fullRes = await gh.rest(`/repos/${gh.repository}/pulls/${nextItem.number}`);
    const prPayload = fullRes.ok && fullRes.data ? fullRes.data : nextItem;
    if (String(prPayload.state || "").toLowerCase() !== "open") continue;
    try {
      const validateOutcome = await runPrValidateMode(
        gh,
        { action: "synchronize", pull_request: prPayload },
        config
      );
      const nextHeadSha = String(prPayload.head?.sha || "");
      if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(nextHeadSha)) {
        const checkRes = await gh
          .rest(`/repos/${gh.repository}/check-runs`, {
            method: "POST",
            body: {
              name: "validate",
              head_sha: nextHeadSha,
              status: "completed",
              conclusion: "success",
              output: {
                title: "All Pull Request governance checks passed",
                summary: `Unlocked and validated PR #${nextItem.number} after PR #${closedPrNumber} closed.`,
              },
            },
          })
          .catch((err) => {
            logWarning(`Failed to post unlocked validate check-run on PR #${nextItem.number}: ${err?.message || err}`);
            return { ok: false, status: 0 };
          });
        if (!checkRes.ok) {
          logWarning(`Failed to post unlocked validate check-run on PR #${nextItem.number} (HTTP ${checkRes.status}).`);
        }
      }
      console.log(`Unlocked and re-validated queued PR #${nextItem.number} on '${baseBranch}'.`);
      // If a retry parked this trusted-bot PR as Draft, it does not own the queue — continue to
      // the next eligible Ready candidate so it is unlocked immediately.
      if (validateOutcome?.parkedThisRun) {
        continue;
      }
      break;
    } catch (err) {
      const nextHeadSha = String(prPayload.head?.sha || "");
      if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(nextHeadSha)) {
        await gh.rest(`/repos/${gh.repository}/check-runs`, {
          method: "POST",
          body: {
            name: "validate",
            head_sha: nextHeadSha,
            status: "completed",
            conclusion: "failure",
            output: {
              title: "Pull Request governance checks failed after queue unlock",
              summary: String(err?.message || err).slice(0, 1000),
            },
          },
        }).catch(() => {});
      }
      logWarning(`Queued PR #${nextItem.number} re-validation failed: ${err?.message || err}`);
      break;
    }
  }
}

async function cleanupClosedEphemeralBotBranch(gh, pr, config) {
  if (pr.merged) return;
  if (pr.user?.type !== "Bot") return;
  const headRef = String(pr.head?.ref || "").trim();
  if (!headRef) return;
  const headRepoFullName = String(pr.head?.repo?.full_name || "").trim();
  if (headRepoFullName.toLowerCase() !== gh.repository.toLowerCase()) {
    return;
  }
  const isEphemeralBotBranch =
    headRef.startsWith("dependabot/") ||
    headRef.startsWith("renovate/") ||
    headRef.startsWith("stepsecurity/");
  if (!isEphemeralBotBranch) return;
  const protectedSet = new Set([config?.mainBranch || "main", config?.devBranch || "dev"]);
  const releaseStem = config?.releaseBranch
    ? extractVersionedBranchStem(config.releaseBranch, "release-branch") || "release"
    : "release";
  const hotfixBranchRaw = config?.hotfixBranch ?? config?.branchMatrix?.hotfixBranch ?? null;
  const hotfixStem = (hotfixBranchRaw || "hotfix").replace(/\/\*+$/, "");
  if (
    protectedSet.has(headRef) ||
    headRef.startsWith("release/") ||
    headRef.startsWith("hotfix") ||
    isReleaseStagingBranch(headRef, releaseStem) ||
    (releaseStem && (headRef === releaseStem || headRef.startsWith(`${releaseStem}/`))) ||
    Boolean(hotfixBranchRaw && (headRef === hotfixBranchRaw || isHotfixStagingBranch(headRef, hotfixBranchRaw))) ||
    (hotfixStem && (headRef === hotfixStem || headRef.startsWith(`${hotfixStem}/`)))
  ) {
    return;
  }
  try {
    const owner = gh.repository.split("/")[0] || "";
    const [openHeadRes, openBaseRes] = await Promise.all([
      gh.rest(`/repos/${gh.repository}/pulls?state=open&head=${encodeURIComponent(`${owner}:${headRef}`)}&per_page=5`),
      gh.rest(`/repos/${gh.repository}/pulls?state=open&base=${encodeURIComponent(headRef)}&per_page=5`),
    ]);
    if (
      !openHeadRes.ok ||
      !Array.isArray(openHeadRes.data) ||
      openHeadRes.data.length > 0 ||
      !openBaseRes.ok ||
      !Array.isArray(openBaseRes.data) ||
      openBaseRes.data.length > 0
    ) {
      return;
    }
    const delRes = await gh.rest(`/repos/${gh.repository}/git/refs/heads/${encodeRef(headRef)}`, {
      method: "DELETE",
    });
    if (delRes.ok) {
      console.log(`Deleted closed bot branch '${headRef}' in ${gh.repository}.`);
    }
  } catch {
    // Best-effort non-fatal cleanup
  }
}

function isEphemeralTaskWorkBranch(rawHeadRef, config = null) {
  const headRef = String(rawHeadRef || "").trim();
  if (!headRef) return false;
  const mainBranch = config?.mainBranch || "main";
  const devBranch = config?.devBranch || "dev";
  const poolBranch =
    (typeof config?.dependabotPoolBranch === "string" && config.dependabotPoolBranch.trim()) ||
    DEFAULT_DEPENDABOT_POOL_BRANCH;
  const devCandidates = Array.isArray(config?.branchMatrix?.devCandidates)
    ? config.branchMatrix.devCandidates
    : [devBranch, ...(devBranch === "dev" ? ["development"] : [])];
  const protectedExact = new Set([
    "main",
    "dev",
    "development",
    "release",
    "hotfix",
    DEFAULT_DEPENDABOT_POOL_BRANCH,
    mainBranch,
    devBranch,
    poolBranch,
    ...devCandidates,
  ]);
  for (const extraSource of [
    ...(Array.isArray(config?.devAllowedSources) ? config.devAllowedSources : []),
    ...(Array.isArray(config?.mainAllowedSources) ? config.mainAllowedSources : []),
  ]) {
    const name = String(extraSource || "").trim();
    if (name) protectedExact.add(name);
  }
  const matrixTargets = config?.branchMatrix?.targets;
  if (matrixTargets && typeof matrixTargets.entries === "function") {
    for (const [targetName, rule] of matrixTargets.entries()) {
      const normalizedTarget = String(targetName || "").trim();
      if (normalizedTarget) protectedExact.add(normalizedTarget);
      if (Array.isArray(rule?.allowedSources)) {
        for (const src of rule.allowedSources) {
          const normalizedSrc = String(src || "").trim();
          if (normalizedSrc) protectedExact.add(normalizedSrc);
        }
      }
    }
  }
  if (protectedExact.has(headRef)) return false;

  const releaseStem = getReleaseStem(config);
  const rawHotfix = config?.hotfixBranch ?? config?.branchMatrix?.hotfixBranch ?? null;
  const hotfixStem = rawHotfix
    ? extractVersionedBranchStem(rawHotfix, "hotfix-branch")
    : "hotfix";

  if (
    headRef.startsWith("release/") ||
    headRef.startsWith("hotfix/") ||
    isReleaseStagingBranch(headRef, releaseStem) ||
    headRef === releaseStem ||
    headRef.startsWith(`${releaseStem}/`) ||
    (hotfixStem &&
      (headRef === hotfixStem ||
        headRef.startsWith(`${hotfixStem}/`) ||
        isHotfixStagingBranch(headRef, hotfixStem)))
  ) {
    return false;
  }
  return true;
}

export async function runPrCloseMode(gh, event, config = null) {
  const pr = event?.pull_request;
  if (!pr) {
    console.log("Missing pull_request payload; nothing to close.");
    return;
  }

  const unlockNextIfNeeded = async () => {
    if (!config) return;
    const closedBaseRef = String(pr.base?.ref || "");
    if (isLockedIntegrationOrHotfixTarget(closedBaseRef, config, config.branchMatrix)) {
      await revalidateNextQueuedPrInAction(gh, config, closedBaseRef, pr.number);
    }
  };

  if (!pr.merged) {
    if (!isOpenPrItemSameRepo(pr, pr.base?.repo?.full_name || gh.repository)) {
      console.log("Unmerged fork Pull Request closed; skipping queue unlock.");
      return;
    }
    console.log("Pull Request was not merged; checking queued PRs to unlock.");
    await cleanupClosedEphemeralBotBranch(gh, pr, config);
    await unlockNextIfNeeded();
    return;
  }
  if (pr.user?.type === "Bot") {
    console.log("Bot Pull Request merged; skipping issue auto-close.");
    await unlockNextIfNeeded();
    return;
  }

  const headRef = String(pr.head?.ref || "").trim();
  const prTitle = String(pr.title || "").trim();
  const isWorkBranch = isEphemeralTaskWorkBranch(headRef, config);

  const cleanupMergedTaskWorkBranchIfNeeded = async () => {
    if (!isWorkBranch) return;
    const headRepoFullName = String(pr.head?.repo?.full_name || "").trim();
    if (
      pr.head?.repo?.fork === true ||
      !headRepoFullName ||
      headRepoFullName.toLowerCase() !== String(gh.repository || "").toLowerCase()
    ) {
      return;
    }
    try {
      const owner = String(gh.repository || "").split("/")[0] || "";
      const expectedHeadSha = String(pr.head?.sha || "").trim();
      if (expectedHeadSha) {
        const refRes = await gh.rest(
          `/repos/${gh.repository}/git/ref/heads/${encodeRef(headRef)}`
        );
        if (refRes?.status === 404) {
          return;
        }
        const liveSha = String(refRes?.data?.object?.sha || "").trim();
        if (!refRes?.ok || !liveSha || liveSha !== expectedHeadSha) {
          return;
        }
      }
      const [openHeadRes, openBaseRes] = await Promise.all([
        gh.rest(
          `/repos/${gh.repository}/pulls?state=open&head=${encodeURIComponent(`${owner}:${headRef}`)}&per_page=5`
        ),
        gh.rest(
          `/repos/${gh.repository}/pulls?state=open&base=${encodeURIComponent(headRef)}&per_page=5`
        ),
      ]);
      if (
        !openHeadRes?.ok ||
        !Array.isArray(openHeadRes.data) ||
        openHeadRes.data.length > 0 ||
        !openBaseRes?.ok ||
        !Array.isArray(openBaseRes.data) ||
        openBaseRes.data.length > 0
      ) {
        return;
      }
      const delRes = await gh.rest(
        `/repos/${gh.repository}/git/refs/heads/${encodeRef(headRef)}`,
        { method: "DELETE" }
      );
      if (delRes?.ok) {
        console.log(`Deleted merged work branch '${headRef}' in ${gh.repository}.`);
      } else if (delRes && delRes.status !== 404 && delRes.status !== 422) {
        logWarning(
          `Could not delete merged work branch '${headRef}' in ${gh.repository} (HTTP ${delRes.status}).`
        );
      }
    } catch {
      // Best-effort non-fatal cleanup
    }
  };

  const issueNumbers = extractLinkedIssueNumbers(pr.body || "");
  if (issueNumbers.length === 0) {
    if (isWorkBranch && prTitle) {
      try {
        const { matches: matched, incomplete } = await findOpenIssuesByExactTitle(
          gh,
          prTitle,
          headRef,
          {
            trustedAssociations: config?.branchAuthorAssociations || null,
            disambiguateByHeadSuffix: false,
            returnSearchMeta: true,
          }
        );
        if (incomplete) {
          logWarning(
            `Open issue search reached pagination limit while matching merged PR #${pr.number} ("${prTitle}"); skipping exact-title auto-close to avoid ambiguity.`
          );
          await cleanupMergedTaskWorkBranchIfNeeded();
          await unlockNextIfNeeded();
          return;
        }
        if (matched.length === 1) {
          const fallbackNum = matched[0].number;
          const closeFallbackRes = await gh.rest(`/repos/${gh.repository}/issues/${fallbackNum}`, {
            method: "PATCH",
            body: { state: "closed", state_reason: "completed" },
          });
          if (closeFallbackRes.ok) {
            console.log(
              `Closed exact-title matched Issue #${fallbackNum} after merging PR #${pr.number}.`
            );
          } else {
            logWarning(`Could not close Issue #${fallbackNum}: HTTP ${closeFallbackRes.status}.`);
          }
          await cleanupMergedTaskWorkBranchIfNeeded();
          await unlockNextIfNeeded();
          return;
        }
        if (matched.length > 1) {
          logWarning(
            `Merged PR #${pr.number} matched multiple open issues titled "${prTitle}" (${matched.map((m) => `#${m.number}`).join(", ")}); skipping auto-close to enforce 1 PR = 1 Issue.`
          );
          await cleanupMergedTaskWorkBranchIfNeeded();
          await unlockNextIfNeeded();
          return;
        }
      } catch (err) {
        logWarning(
          `Could not search open issues by title for merged PR #${pr.number}: ${err?.message || err}`
        );
      }
    }
    console.log("No linked issue found in merged PR; nothing to close.");
    await cleanupMergedTaskWorkBranchIfNeeded();
    await unlockNextIfNeeded();
    return;
  }
  if (issueNumbers.length > 1) {
    logWarning(
      `Merged PR #${pr.number} references multiple issues (${issueNumbers.map((n) => `#${n}`).join(", ")}); skipping auto-close to enforce 1 PR = 1 Issue.`
    );
    await cleanupMergedTaskWorkBranchIfNeeded();
    await unlockNextIfNeeded();
    return;
  }

  const num = issueNumbers[0];
  const issueRes = await gh.rest(`/repos/${gh.repository}/issues/${num}`);
  if (!issueRes.ok || !issueRes.data || issueRes.data.pull_request) {
    logWarning(`Could not load linked Issue #${num} (HTTP ${issueRes.status}); skipping auto-close.`);
    await cleanupMergedTaskWorkBranchIfNeeded();
    await unlockNextIfNeeded();
    return;
  }

  const issueTitle = String(issueRes.data.title || "").trim();
  if (prTitle !== issueTitle) {
    logWarning(
      `Skipping auto-close of Issue #${num}: title "${issueTitle}" does not match merged PR #${pr.number} title "${prTitle}".`
    );
    await cleanupMergedTaskWorkBranchIfNeeded();
    await unlockNextIfNeeded();
    return;
  }

  if (issueRes.data.state === "closed") {
    console.log(`Linked Issue #${num} is already closed.`);
    await cleanupMergedTaskWorkBranchIfNeeded();
    await unlockNextIfNeeded();
    return;
  }

  const closeRes = await gh.rest(`/repos/${gh.repository}/issues/${num}`, {
    method: "PATCH",
    body: { state: "closed", state_reason: "completed" },
  });
  if (closeRes.ok) {
    console.log(`Closed linked Issue #${num} after merging PR #${pr.number}.`);
  } else {
    logWarning(`Could not close Issue #${num}: HTTP ${closeRes.status}.`);
  }
  await cleanupMergedTaskWorkBranchIfNeeded();
  await unlockNextIfNeeded();
}

function isNewerWorkflowRun(prev, next) {
  const prevTs = Date.parse(String(prev?.created_at ?? prev?.run_started_at ?? ""));
  const nextTs = Date.parse(String(next?.created_at ?? next?.run_started_at ?? ""));
  if (Number.isFinite(prevTs) && Number.isFinite(nextTs) && prevTs !== nextTs) return nextTs > prevTs;
  return Number(next?.id ?? 0) > Number(prev?.id ?? 0);
}

async function filterSupersededActionCheckRuns(gh, headSha, allCheckRuns) {
  if (allCheckRuns.length <= 1) return allCheckRuns;
  try {
    const wfRes = await gh.rest(`/repos/${gh.repository}/actions/runs?head_sha=${encodeURIComponent(headSha)}&per_page=100`);
    const wfRuns = wfRes?.ok && Array.isArray(wfRes.data?.workflow_runs) ? wfRes.data.workflow_runs : null;
    if (!wfRuns || wfRuns.length === 0 || Number(wfRes.data?.total_count ?? wfRuns.length) > wfRuns.length) return allCheckRuns;

    const suiteRunIds = new Map();
    const runsByScope = new Map();
    for (const wr of wfRuns) {
      const runId = wr?.id !== undefined && wr?.id !== null ? String(wr.id) : "";
      if (!runId) continue;
      if (wr?.check_suite_id !== undefined && wr?.check_suite_id !== null) {
        const sk = String(wr.check_suite_id);
        suiteRunIds.set(sk, suiteRunIds.has(sk) && suiteRunIds.get(sk) !== runId ? "" : runId);
      }
      const baseWf = String(wr?.workflow_id ?? wr?.path ?? "").trim();
      const ev = String(wr?.event ?? "").trim();
      const headBr = typeof wr?.head_branch === "string" ? wr.head_branch.trim() : "";
      if (!baseWf || !ev || !headBr) continue;
      const scope = `${baseWf}@${ev}@${headBr}`;
      if (!runsByScope.has(scope)) runsByScope.set(scope, []);
      runsByScope.get(scope).push(wr);
    }

    const resolveRunId = (run) => {
      if (String(run?.app?.slug ?? "").trim().toLowerCase() !== "github-actions") return "";
      const m = /\/actions\/runs\/(\d+)(?:\/|$)/.exec(String(run?.details_url ?? run?.html_url ?? ""));
      if (m?.[1]) return m[1];
      const sid = run?.check_suite?.id !== undefined && run?.check_suite?.id !== null ? String(run.check_suite.id) : "";
      return (sid && suiteRunIds.get(sid)) || "";
    };

    const observedRunIds = new Set(allCheckRuns.map(resolveRunId).filter(Boolean));
    const collectedCheckIds = new Set(allCheckRuns.map((run) => (run?.id !== undefined && run?.id !== null ? String(run.id) : "")).filter(Boolean));
    const supersededRunIds = new Set();
    const latestJobIdsByRun = new Map();

    for (const group of runsByScope.values()) {
      let latest = group[0];
      for (let i = 1; i < group.length; i += 1) if (isNewerWorkflowRun(latest, group[i])) latest = group[i];
      const latestId = String(latest.id);
      if (observedRunIds.has(latestId)) {
        for (const wr of group) {
          if (String(wr.id) !== latestId && String(wr?.conclusion ?? "").toLowerCase() === "cancelled") {
            supersededRunIds.add(String(wr.id));
          }
        }
      }
      if (Number(latest?.run_attempt ?? 1) > 1 && observedRunIds.has(latestId)) {
        const jobsRes = await gh.rest(`/repos/${gh.repository}/actions/runs/${encodeURIComponent(latestId)}/jobs?filter=latest&per_page=100`);
        const jobs = jobsRes?.ok && Array.isArray(jobsRes.data?.jobs) ? jobsRes.data.jobs : null;
        if (jobs && jobs.length > 0 && Number(jobsRes.data?.total_count ?? jobs.length) <= jobs.length) {
          const latestJobIds = new Set(jobs.map((j) => (j?.id !== undefined && j?.id !== null ? String(j.id) : "")).filter(Boolean));
          if (latestJobIds.size === jobs.length && [...latestJobIds].every((id) => collectedCheckIds.has(id))) {
            latestJobIdsByRun.set(latestId, latestJobIds);
          }
        }
      }
    }

    return allCheckRuns.filter((run) => {
      const rId = resolveRunId(run);
      if (!rId) return true;
      if (supersededRunIds.has(rId)) return false;
      const latestJobs = latestJobIdsByRun.get(rId);
      if (latestJobs && run?.id !== undefined && run?.id !== null) return latestJobs.has(String(run.id));
      return true;
    });
  } catch {
    return allCheckRuns;
  }
}

async function verifyReleaseHeadChecks(gh, prNumber, headSha, requiredChecks = []) {
  const allCheckRuns = [];
  for (let page = 1; page <= 10; page += 1) {
    const checksRes = await gh.rest(
      `/repos/${gh.repository}/commits/${headSha}/check-runs?per_page=100&page=${page}`
    );
    if (!checksRes.ok || !Array.isArray(checksRes.data?.check_runs)) {
      throw new ActionRuntimeError(
        `Failed to verify CI check-runs for ${headSha} (HTTP ${checksRes.status}).`
      );
    }
    allCheckRuns.push(...checksRes.data.check_runs);
    if (checksRes.data.check_runs.length < 100) break;
    if (page === 10) {
      throw new ActionRuntimeError(
        `Commit ${headSha} exceeded 1000 check-runs pagination limit; refusing fail-open merge.`
      );
    }
  }

  const statusRes = await gh.rest(`/repos/${gh.repository}/commits/${headSha}/status`);
  if (!statusRes.ok || !statusRes.data || typeof statusRes.data !== "object") {
    throw new ActionRuntimeError(
      `Failed to verify commit statuses for ${headSha} (HTTP ${statusRes.status}).`
    );
  }
  const allStatuses = Array.isArray(statusRes.data.statuses) ? [...statusRes.data.statuses] : [];
  if (Number(statusRes.data.total_count ?? allStatuses.length) > allStatuses.length) {
    for (let sPage = 1; sPage <= 10; sPage += 1) {
      const pageRes = await gh.rest(
        `/repos/${gh.repository}/commits/${headSha}/statuses?per_page=100&page=${sPage}`
      );
      if (!pageRes.ok || !Array.isArray(pageRes.data)) {
        throw new ActionRuntimeError(
          `Failed to paginate commit statuses for ${headSha} (HTTP ${pageRes.status}).`
        );
      }
      if (sPage === 1) allStatuses.length = 0;
      allStatuses.push(...pageRes.data);
      if (pageRes.data.length < 100) break;
      if (sPage === 10) {
        throw new ActionRuntimeError(
          `Commit ${headSha} exceeded 1000 commit statuses pagination limit; refusing fail-open merge.`
        );
      }
    }
  }

  const activeCheckRuns = await filterSupersededActionCheckRuns(gh, headSha, allCheckRuns);
  const failingOrPendingNames = [];
  const passingNames = new Set();

  for (const run of activeCheckRuns) {
    const name = String(run?.name || "check").trim() || "check";
    if (name === "merge-release") continue;
    const conclusion = String(run?.conclusion || "");
    if (run?.status !== "completed" || !["success", "skipped", "neutral"].includes(conclusion)) {
      failingOrPendingNames.push(name);
    } else if (conclusion === "success") {
      passingNames.add(name);
    }
  }

  const seenContexts = new Set();
  const rawStatuses = allStatuses;
  for (const item of rawStatuses) {
    const context = String(item?.context || "status");
    if (seenContexts.has(context)) continue;
    seenContexts.add(context);
    const state = String(item?.state || "");
    if (state === "success") {
      passingNames.add(context);
    } else {
      failingOrPendingNames.push(context);
    }
  }

  if (failingOrPendingNames.length > 0) {
    const uniqueNames = [...new Set(failingOrPendingNames)].map((n) => formatInlineCode(n)).join(", ");
    const msg = `Cannot merge release while CI checks are pending or failing: ${uniqueNames}.`;
    await gh.upsertBotComment(prNumber, PR_GUARD_MARKER, `⏳ **Release Merge Pending Checks**\n\n- ${msg}`);
    throw new ActionRuntimeError(msg);
  }

  if (passingNames.size === 0) {
    const msg = `Cannot merge release: no passing CI checks were found on ${headSha.slice(0, 7)}. Wait for CI checks to run and pass before commenting '/release'.`;
    await gh.upsertBotComment(prNumber, PR_GUARD_MARKER, `⏳ **Release Merge Pending Checks**\n\n- ${msg}`);
    throw new ActionRuntimeError(msg);
  }

  const missingRequired = (requiredChecks || []).filter((name) => !passingNames.has(name));
  if (missingRequired.length > 0) {
    const names = missingRequired.map((n) => formatInlineCode(n)).join(", ");
    const msg = `Cannot merge release: required CI check(s) have not succeeded: ${names}.`;
    await gh.upsertBotComment(prNumber, PR_GUARD_MARKER, `⏳ **Release Merge Pending Checks**\n\n- ${msg}`);
    throw new ActionRuntimeError(msg);
  }
}

async function verifyReleasePrReviewsAndDrift(
  gh,
  { prNumber, headRef, headSha, authorLogin, baseOwnerType, config }
) {
  // 1. Base-drift gate: refuse merging a release PR that is behind live mainBranch (fail closed on ref error)
  const mainRefRes = await gh.rest(
    `/repos/${gh.repository}/git/ref/heads/${encodeRef(config.mainBranch)}`
  );
  const liveMainSha =
    mainRefRes.ok && typeof mainRefRes.data?.object?.sha === "string"
      ? mainRefRes.data.object.sha.trim()
      : "";
  if (!liveMainSha) {
    throw new ActionRuntimeError(
      `Failed to resolve '${config.mainBranch}' branch SHA before release merge (HTTP ${mainRefRes.status}).`
    );
  }
  if (liveMainSha !== headSha) {
    const cmpRes = await gh.rest(
      `/repos/${gh.repository}/compare/${encodeURIComponent(liveMainSha)}...${encodeURIComponent(headSha)}`
    );
    if (
      !cmpRes.ok ||
      typeof cmpRes.data?.behind_by !== "number" ||
      !Number.isInteger(cmpRes.data.behind_by) ||
      cmpRes.data.behind_by < 0
    ) {
      throw new ActionRuntimeError(
        `Failed to verify base drift against '${config.mainBranch}' (HTTP ${cmpRes.status}).`
      );
    }
    const behindBy = cmpRes.data.behind_by;
    if (behindBy > 0) {
      const msg = `Cannot merge release: Pull Request #${prNumber} (${headRef}) is behind '${config.mainBranch}' by ${behindBy} commit(s). Sync '${headRef}' with '${config.mainBranch}' first.`;
      await gh.upsertBotComment(prNumber, PR_GUARD_MARKER, `⛔ **Release Merge Blocked**\n\n- ${msg}`);
      throw new ActionRuntimeError(msg);
    }
  }

  // 2. Pull Request review gate: block unresolved CHANGES_REQUESTED & require human approval on org repos
  const MAX_REVIEW_PAGES = 20;
  const allReviews = [];
  for (let page = 1; page <= MAX_REVIEW_PAGES; page += 1) {
    const revRes = await gh.rest(
      `/repos/${gh.repository}/pulls/${prNumber}/reviews?per_page=100&page=${page}`
    );
    if (!revRes.ok || !Array.isArray(revRes.data)) {
      throw new ActionRuntimeError(
        `Failed to verify Pull Request #${prNumber} reviews (HTTP ${revRes.status}).`
      );
    }
    allReviews.push(...revRes.data);
    if (revRes.data.length < 100) break;
    if (page === MAX_REVIEW_PAGES) {
      throw new ActionRuntimeError(
        `Pull Request #${prNumber} exceeded ${MAX_REVIEW_PAGES * 100} reviews pagination limit; refusing fail-open release merge.`
      );
    }
  }

  const latestByReviewer = new Map();
  for (const rv of allReviews) {
    const state = String(rv?.state || "").toUpperCase();
    const login = String(rv?.user?.login || "").trim();
    if (!login) continue;
    if (state === "APPROVED" || state === "CHANGES_REQUESTED") {
      latestByReviewer.set(login.toLowerCase(), {
        login,
        state,
        commitId: typeof rv?.commit_id === "string" ? rv.commit_id.trim() : "",
        isBot: rv?.user?.type === "Bot" || login.toLowerCase().endsWith("[bot]"),
      });
    } else if (state === "DISMISSED") {
      latestByReviewer.delete(login.toLowerCase());
    }
  }

  const blockingReviewers = [];
  for (const r of latestByReviewer.values()) {
    if (r.state !== "CHANGES_REQUESTED") continue;
    if (r.isBot) {
      blockingReviewers.push(r.login);
      continue;
    }
    try {
      const permRes = await gh.rest(
        `/repos/${gh.repository}/collaborators/${encodeURIComponent(r.login)}/permission`
      );
      const level =
        permRes.ok && typeof permRes.data?.permission === "string"
          ? permRes.data.permission.trim().toLowerCase()
          : "";
      if (!permRes.ok || level === "admin" || level === "maintain" || level === "write") {
        blockingReviewers.push(r.login);
      }
    } catch {
      // Fail closed when collaborator permission lookup fails
      blockingReviewers.push(r.login);
    }
  }
  if (blockingReviewers.length > 0) {
    const msg = `Cannot merge release: Pull Request #${prNumber} has active CHANGES_REQUESTED review(s) from ${blockingReviewers.join(", ")}.`;
    await gh.upsertBotComment(prNumber, PR_GUARD_MARKER, `⛔ **Release Merge Blocked**\n\n- ${msg}`);
    throw new ActionRuntimeError(msg);
  }

  const isOrganizationRepo =
    config.accountType === "organization" ||
    String(baseOwnerType || "").trim().toLowerCase() === "organization";
  if (isOrganizationRepo) {
    const authorLower = String(authorLogin || "").trim().toLowerCase();
    const candidateApprovers = [...latestByReviewer.values()].filter(
      (r) =>
        r.state === "APPROVED" &&
        !r.isBot &&
        r.login.toLowerCase() !== authorLower &&
        Boolean(r.commitId) &&
        r.commitId === headSha
    );
    let hasHumanApproval = false;
    for (const approver of candidateApprovers) {
      try {
        const permRes = await gh.rest(
          `/repos/${gh.repository}/collaborators/${encodeURIComponent(approver.login)}/permission`
        );
        const level =
          permRes.ok && typeof permRes.data?.permission === "string"
            ? permRes.data.permission.trim().toLowerCase()
            : "";
        if (level === "admin" || level === "maintain" || level === "write") {
          hasHumanApproval = true;
          break;
        }
      } catch {
        // Fail closed on collaborator permission lookup error
      }
    }
    if (!hasHumanApproval) {
      const msg = `Cannot merge release: organization Pull Request #${prNumber} requires at least 1 non-author human APPROVED review from a collaborator with write/maintain/admin permission on current HEAD (${headSha.slice(0, 7)}).`;
      await gh.upsertBotComment(prNumber, PR_GUARD_MARKER, `⛔ **Release Merge Blocked**\n\n- ${msg}`);
      throw new ActionRuntimeError(msg);
    }
  }

  // 3. Unresolved review threads gate (paginated fail-closed GraphQL inspection when available)
  if (typeof gh.graphql === "function") {
    const [owner = "", name = ""] = String(gh.repository || "").split("/");
    if (owner && name) {
      let unresolvedThreads = 0;
      let cursor = null;
      for (let page = 1; page <= MAX_REVIEW_PAGES; page += 1) {
        const threadRes = await gh.graphql(
          `query($owner: String!, $name: String!, $pr: Int!, $after: String) {
            repository(owner: $owner, name: $name) {
              pullRequest(number: $pr) {
                reviewThreads(first: 100, after: $after) {
                  nodes { isResolved isOutdated }
                  pageInfo { hasNextPage endCursor }
                }
              }
            }
          }`,
          { owner, name, pr: prNumber, after: cursor }
        );
        if (!threadRes?.ok || (Array.isArray(threadRes.errors) && threadRes.errors.length > 0)) {
          throw new ActionRuntimeError(
            `Failed to verify Pull Request #${prNumber} review threads via GraphQL.`
          );
        }
        const rt = threadRes.data?.repository?.pullRequest?.reviewThreads;
        if (!rt || !Array.isArray(rt.nodes)) {
          throw new ActionRuntimeError(
            `Malformed GraphQL reviewThreads response for Pull Request #${prNumber}.`
          );
        }
        for (const node of rt.nodes) {
          if (node && node.isResolved === false && node.isOutdated === false) {
            unresolvedThreads += 1;
          }
        }
        if (!rt.pageInfo?.hasNextPage) break;
        const nextCursor =
          typeof rt.pageInfo?.endCursor === "string" ? rt.pageInfo.endCursor.trim() : "";
        if (!nextCursor || page === MAX_REVIEW_PAGES) {
          throw new ActionRuntimeError(
            `Pull Request #${prNumber} reviewThreads pagination truncated; refusing fail-open release merge.`
          );
        }
        cursor = nextCursor;
      }
      if (unresolvedThreads > 0) {
        const msg = `Cannot merge release: Pull Request #${prNumber} has ${unresolvedThreads} unresolved review thread(s).`;
        await gh.upsertBotComment(prNumber, PR_GUARD_MARKER, `⛔ **Release Merge Blocked**\n\n- ${msg}`);
        throw new ActionRuntimeError(msg);
      }
    }
  }
}

export async function runPrMergeMode(gh, event, config) {
  const outputEnv = config?.env || process.env;
  if (event?.action && event.action !== "created") {
    console.log(`Skipping issue_comment action '${event.action}'.`);
    return;
  }
  if (!event?.issue?.pull_request || typeof event.issue.number !== "number") {
    console.log("Comment is not on a Pull Request; nothing to merge.");
    return;
  }

  const prNumber = event.issue.number;
  const rawComment = String(event?.comment?.body || "").trim();
  const isSyncDevCommand = /^\/sync-dev(?:\s|$)/i.test(rawComment);
  const isReleaseCommand = /^\/(?:release|production)(?:\s|$)/i.test(rawComment);
  if (!isReleaseCommand && !isSyncDevCommand) {
    console.log("Comment is not a '/release', '/production', or '/sync-dev' command; skipping.");
    return;
  }

  const commenter = String(event?.comment?.user?.login || "").trim();
  const association = await resolveEffectiveAuthorAssociation(
    gh,
    event?.comment?.author_association || "NONE",
    commenter,
    config.branchAuthorAssociations
  );
  if (!commenter || !isTrustedAuthorAssociation(association, config.branchAuthorAssociations)) {
    throw new ActionRuntimeError(
      `User '${commenter || "unknown"}' (association '${association}') is not authorized to run '${isSyncDevCommand ? "/sync-dev" : "/release"}'.`
    );
  }

  const permRes = await gh.rest(
    `/repos/${gh.repository}/collaborators/${encodeURIComponent(commenter)}/permission`
  );
  const permLevel = String(permRes.data?.permission || "");
  if (!permRes.ok || !["admin", "maintain", "write"].includes(permLevel)) {
    throw new ActionRuntimeError(
      `User '${commenter}' lacks repository write/admin permission required to merge.`
    );
  }

  const prRes = await gh.rest(`/repos/${gh.repository}/pulls/${prNumber}`);
  if (!prRes.ok || !prRes.data) {
    throw new ActionRuntimeError(`Failed to load Pull Request #${prNumber} (HTTP ${prRes.status}).`);
  }

  const pr = prRes.data;
  if (pr.state !== "open" || pr.draft) {
    throw new ActionRuntimeError(`Pull Request #${prNumber} must be open and non-draft to merge.`);
  }

  const baseRef = pr.base?.ref || "";
  const headRef = pr.head?.ref || "";
  const headSha = pr.head?.sha || "";

  if (isSyncDevCommand) {
    const isSameRepoSync = isOpenPrItemSameRepo(pr, pr.base?.repo?.full_name || gh.repository);
    if (
      baseRef !== config.devBranch ||
      !isSameRepoSync ||
      (headRef !== config.mainBranch && !isSystemMainToDevSyncBranch(headRef, config.mainBranch))
    ) {
      throw new ActionRuntimeError(
        `'/sync-dev' may only sync same-repository '${config.mainBranch}' or 'chore/sync-${config.mainBranch}-*' Pull Requests targeting '${config.devBranch}'.`
      );
    }
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(headSha)) {
      throw new ActionRuntimeError(`Invalid head SHA on Pull Request #${prNumber}.`);
    }
    const mainRefRes = await gh.rest(`/repos/${gh.repository}/git/ref/heads/${encodeRef(config.mainBranch)}`);
    const mainSha = String(mainRefRes.data?.object?.sha || "");
    if (!mainRefRes.ok || !mainSha) {
      throw new ActionRuntimeError(`Failed to resolve '${config.mainBranch}' branch SHA (HTTP ${mainRefRes.status}).`);
    }
    if (mainSha !== headSha) {
      const cmpMain = await gh.rest(
        `/repos/${gh.repository}/compare/${encodeURIComponent(config.mainBranch)}...${encodeURIComponent(headSha)}`
      );
      if (!cmpMain.ok || Number(cmpMain.data?.behind_by ?? -1) !== 0) {
        const msg = `Sync branch '${headRef}' (${headSha.slice(0, 7)}) does not contain latest '${config.mainBranch}' (${mainSha.slice(0, 7)}). Sync latest '${config.mainBranch}' first so 100% of '${config.mainBranch}' commit hashes are preserved in '${config.devBranch}'.`;
        await gh.upsertBotComment(prNumber, PR_GUARD_MARKER, `⛔ **Sync Blocked**\n\n- ${msg}`);
        throw new ActionRuntimeError(msg);
      }
    }

    if (headRef !== config.mainBranch) {
      await verifyReleaseHeadChecks(gh, prNumber, headSha, config.requiredChecks);
    }

    const releaseStem = getReleaseStem(config);
    if (isSystemMainToDevSyncBranch(headRef, config.mainBranch)) {
      const syncReviewsRes = await gh.rest(
        `/repos/${gh.repository}/pulls/${prNumber}/reviews?per_page=100&page=1`
      );
      if (!syncReviewsRes.ok || !Array.isArray(syncReviewsRes.data)) {
        throw new ActionRuntimeError(
          `Failed to verify Pull Request #${prNumber} reviews (HTTP ${syncReviewsRes.status}).`
        );
      }
      const latestSyncReviews = new Map();
      for (const rv of syncReviewsRes.data) {
        const st = String(rv?.state || "").toUpperCase();
        const lg = String(rv?.user?.login || "").trim();
        if (!lg) continue;
        if (st === "APPROVED" || st === "CHANGES_REQUESTED") {
          latestSyncReviews.set(lg.toLowerCase(), {
            login: lg,
            state: st,
            commitId: typeof rv?.commit_id === "string" ? rv.commit_id.trim() : "",
            isBot: rv?.user?.type === "Bot" || lg.toLowerCase().endsWith("[bot]"),
          });
        } else if (st === "DISMISSED") {
          latestSyncReviews.delete(lg.toLowerCase());
        }
      }
      const syncBlockers = [...latestSyncReviews.values()]
        .filter((r) => r.state === "CHANGES_REQUESTED")
        .map((r) => r.login);
      if (syncBlockers.length > 0) {
        const msg = `Cannot sync: Pull Request #${prNumber} has active CHANGES_REQUESTED review(s) from ${syncBlockers.join(", ")}.`;
        await gh.upsertBotComment(prNumber, PR_GUARD_MARKER, `⛔ **Sync Blocked**\n\n- ${msg}`);
        throw new ActionRuntimeError(msg);
      }
      const promoted = await promoteSyncBranchLinearlyOntoDev({
        gh,
        config,
        prNumber,
        prTitle: pr.title || "",
        prBody: pr.body || "",
        headRef,
        headSha,
      });
      if (promoted.status === "conflict") {
        const msg = promoted.reason || `Concurrent conflict detected while promoting '${headRef}' onto '${config.devBranch}'.`;
        await gh.upsertBotComment(prNumber, PR_GUARD_MARKER, `⚠️ **Sync Conflict Remaining**\n\n- ${msg}`);
        throw new ActionRuntimeError(msg);
      }
      if (promoted.status !== "promoted") {
        throw new ActionRuntimeError(
          `Zero-sync-commit linear promotion of '${headRef}' into '${config.devBranch}' could not complete (${promoted.reason || promoted.status}).`
        );
      }
      setOutput("merged-sha", promoted.devSha, outputEnv);
      setOutput("dev-sync-status", promoted.replayedCount === 0 ? "fast-forwarded" : "linear-replayed", outputEnv);
      return;
    }

    const syncSourceBranch = config.mainBranch;
    const syncSourceSha = mainSha;
    const syncRes = await syncBranchOntoBaseZeroCommit({
      repository: gh.repository,
      rest: gh.rest,
      graphql: gh.graphql,
      baseBranch: syncSourceBranch,
      baseSha: syncSourceSha,
      targetBranch: config.devBranch,
    });

    if (syncRes.status === "conflict") {
      const msg = `Line-level conflict remains between '${syncSourceBranch}' (${syncSourceSha.slice(0, 7)}) and '${config.devBranch}' at commit ${(syncRes.conflictCommitSha || "").slice(0, 7)}. Resolve overlapping lines via 'eggy sync --resolve' or GitHub Web UI on 'chore/sync-${config.mainBranch}-*'.`;
      await gh.upsertBotComment(prNumber, PR_GUARD_MARKER, `⚠️ **Sync Conflict Remaining**\n\n- ${msg}`);
      throw new ActionRuntimeError(msg);
    }
    if (
      syncRes.status !== "already-synced" &&
      syncRes.status !== "fast-forwarded" &&
      syncRes.status !== "linear-replayed"
    ) {
      throw new ActionRuntimeError(
        `Zero-sync-commit synchronization of '${syncSourceBranch}' into '${config.devBranch}' could not complete (${syncRes.status}).`
      );
    }

    if (syncRes.status === "linear-replayed" && syncRes.sha) {
      await cascadeReplayOpenWorkBranchesOntoBase({
        repository: gh.repository,
        rest: gh.rest,
        graphql: gh.graphql,
        devBranch: config.devBranch,
        newDevSha: syncRes.sha,
        protectedMainBranch: config.mainBranch,
        releaseStem,
        hotfixStem: config.hotfixBranch,
      }).catch(() => []);
    }
    if (config.dependabotMode === "branch-pool" && config.dependabotPoolBranch && syncRes.sha) {
      await syncBranchOntoBaseZeroCommit({
        repository: gh.repository,
        rest: gh.rest,
        graphql: gh.graphql,
        baseBranch: config.devBranch,
        baseSha: syncRes.sha,
        targetBranch: config.dependabotPoolBranch,
      }).catch(() => undefined);
    }

    const syncedSha = String(syncRes.sha || syncSourceSha);
    setOutput("merged-sha", syncedSha, outputEnv);
    setOutput("dev-sync-status", syncRes.status, outputEnv);
    await gh.upsertBotComment(
      prNumber,
      PR_GUARD_MARKER,
      `🔄 **Synced ${formatInlineCode(config.mainBranch)} into ${formatInlineCode(config.devBranch)}** (${formatInlineCode(syncedSha.slice(0, 7))}, mode: ${formatInlineCode(syncRes.status)}) — zero synthetic sync commits created.`
    );
    await gh
      .rest(`/repos/${gh.repository}/pulls/${prNumber}`, {
        method: "PATCH",
        body: { state: "closed" },
      })
      .catch(() => undefined);
    for (const issueNum of extractLinkedIssueNumbers(pr.body || "")) {
      await gh
        .rest(`/repos/${gh.repository}/issues/${issueNum}`, {
          method: "PATCH",
          body: { state: "closed", state_reason: "completed" },
        })
        .catch(() => undefined);
    }
    await revalidateNextQueuedPrInAction(gh, config, config.devBranch, prNumber).catch(() => undefined);
    return;
  }

  if (baseRef !== config.mainBranch) {
    throw new ActionRuntimeError(
      `'/release' may only merge Pull Requests targeting '${config.mainBranch}' (got '${baseRef}').`
    );
  }
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(headSha)) {
    throw new ActionRuntimeError(`Invalid head SHA on Pull Request #${prNumber}.`);
  }

  const prTitle = pr.title || "";
  let effectivePrBody = pr.body || "";
  const isSameRepo = isOpenPrItemSameRepo(pr, pr.base?.repo?.full_name || gh.repository);
  const authorLogin = pr.user?.login || "";
  const authorType = pr.user?.type === "Bot" ? "Bot" : "User";

  let linkedIssues = [];
  let conflictingOpenPrs = [];
  const issueNumbers = extractLinkedIssueNumbers(effectivePrBody);
  if (issueNumbers.length > 0) {
    for (const num of issueNumbers) {
      const res = await gh.rest(`/repos/${gh.repository}/issues/${num}`);
      if (!res.ok || !res.data) {
        linkedIssues.push({ number: num, title: "", isPullRequest: false, missing: true });
        continue;
      }
      const effAssoc = await resolveEffectiveAuthorAssociation(
        gh,
        res.data.author_association,
        res.data.user?.login,
        config.branchAuthorAssociations
      );
      linkedIssues.push({
        number: num,
        title: res.data.title || "",
        state: typeof res.data.state === "string" ? res.data.state : "open",
        authorAssociation: effAssoc,
        isPullRequest: Boolean(res.data.pull_request),
      });
    }
  } else {
    linkedIssues = await findOpenIssuesByExactTitle(gh, prTitle, headRef, {
      trustedAssociations: config.branchAuthorAssociations,
      requireTrusted: true,
    });
  }

  if (linkedIssues.some((i) => i.missing)) {
    throw new ActionRuntimeError(`Linked issue not found on Pull Request #${prNumber}.`);
  }

  if (
    linkedIssues.length === 1 &&
    !linkedIssues[0].isPullRequest &&
    String(linkedIssues[0].state || "open").toLowerCase() === "open"
  ) {
    conflictingOpenPrs = await findConflictingOpenPrs(gh, {
      currentPrNumber: prNumber,
      issueNumber: linkedIssues[0].number,
      issueTitle: linkedIssues[0].title,
    });

    if (conflictingOpenPrs.length === 0) {
      const prCommits = await fetchPullRequestCommits(gh, prNumber);
      const generatedBody = buildPrDescription({
        issue: linkedIssues[0],
        commits: prCommits,
        existingBody: effectivePrBody,
        isRelease: true,
      });
      if (generatedBody && generatedBody.trim() !== String(effectivePrBody).trim()) {
        await gh.rest(`/repos/${gh.repository}/pulls/${prNumber}`, {
          method: "PATCH",
          body: { body: generatedBody },
        });
        effectivePrBody = generatedBody;
      }
    }
  }

  const existingTagNames = await gh.listAllTags();
  const validation = validatePullRequest({
    prTitle,
    prBody: effectivePrBody,
    baseRef,
    headRef,
    mainBranch: config.mainBranch,
    devBranch: config.devBranch,
    releaseBranch: config.releaseBranch,
    hotfixBranch: config.hotfixBranch,
    allowedTypes: config.allowedTypes,
    branchMatrix: config.branchMatrix,
    isSameRepo,
    authorLogin,
    authorType,
    linkedIssues,
    existingTagNames,
    allowedIssueAuthorAssociations: config.branchAuthorAssociations,
  });

  if (conflictingOpenPrs.length > 0 && linkedIssues.length === 1) {
    validation.ok = false;
    validation.errors.push(
      `Issue #${linkedIssues[0].number} is already linked to open Pull Request ${conflictingOpenPrs.join(", ")} (1 Issue = 1 PR).`
    );
  }

  if (!validation.ok || !validation.parsedTitle || validation.parsedTitle.kind !== "release") {
    await gh.upsertBotComment(
      prNumber,
      PR_GUARD_MARKER,
      [
        "⛔ **Release Merge Blocked**",
        "",
        ...validation.errors.map((e) => `- ${sanitizeCommentText(e)}`),
      ].join("\n")
    );
    throw new ActionRuntimeError(validation.errors.join(" | ") || "Release validation failed.");
  }

  await verifyReleaseHeadChecks(gh, prNumber, headSha, config.requiredChecks);
  await verifyReleasePrReviewsAndDrift(gh, {
    prNumber,
    headRef,
    headSha,
    authorLogin,
    baseOwnerType: pr?.base?.repo?.owner?.type || event?.repository?.owner?.type,
    config,
  });

  const commitTitle = `${validation.parsedTitle.title} (#${prNumber})`;
  const mergeRes = await gh.rest(`/repos/${gh.repository}/pulls/${prNumber}/merge`, {
    method: "PUT",
    body: {
      commit_title: commitTitle,
      commit_message: effectivePrBody,
      sha: headSha,
      merge_method: "merge",
    },
  });

  if (!mergeRes.ok || !mergeRes.data?.merged) {
    throw new ActionRuntimeError(
      `Failed to merge Release Pull Request #${prNumber} (HTTP ${mergeRes.status}).`
    );
  }

  const mergedSha = String(mergeRes.data.sha || "");
  setOutput("merged-sha", mergedSha, outputEnv);
  setOutput("version", validation.parsedTitle.version, outputEnv);
  setOutput("tag", validation.parsedTitle.tag, outputEnv);

  const releaseStem = getReleaseStem(config);
  const isEphemeralReleaseOrHotfix =
    isReleaseStagingBranch(headRef, releaseStem) ||
    headRef.startsWith(`${releaseStem}/`) ||
    headRef.startsWith("release/") ||
    Boolean(
      config.hotfixBranch &&
        (headRef === config.hotfixBranch ||
          headRef.startsWith(`${config.hotfixBranch}/`) ||
          isHotfixStagingBranch(headRef, config.hotfixBranch))
    );
  if (
    isEphemeralReleaseOrHotfix &&
    headRef !== config.mainBranch &&
    headRef !== config.devBranch
  ) {
    try {
      await gh.rest(`/repos/${gh.repository}/git/refs/heads/${encodeRef(headRef)}`, {
        method: "DELETE",
      });
    } catch {
      // Best-effort cleanup of merged ephemeral release/v* or hotfix/v* branch
    }
  }

  const protectionNote = config.protectionWarning
    ? `\n\n> [!WARNING]\n> ${sanitizeCommentText(config.protectionWarning)}`
    : "";
  await gh.upsertBotComment(
    prNumber,
    PR_GUARD_MARKER,
    `🚀 **Merged ${formatInlineCode(commitTitle)} into ${formatInlineCode(config.mainBranch)}** (${formatInlineCode(mergedSha.slice(0, 7))}) — release workflow triggered.${protectionNote}`
  );
  console.log(`Merged Release PR #${prNumber} into '${config.mainBranch}' -> ${mergedSha}`);
}

async function fetchCommitsForRelease(gh, previousTag, headSha) {
  if (previousTag) {
    const commits = [];
    for (let page = 1; page <= 10; page += 1) {
      const cmp = await gh.rest(
        `/repos/${gh.repository}/compare/${encodeURIComponent(previousTag)}...${encodeURIComponent(headSha)}?per_page=100&page=${page}`
      );
      if (!cmp.ok || !Array.isArray(cmp.data?.commits)) {
        throw new ActionRuntimeError(
          `Failed to compare commits ${previousTag}...${headSha} (HTTP ${cmp.status}).`
        );
      }
      for (const c of cmp.data.commits) {
        if ((c.parents?.length ?? 0) <= 1) {
          commits.push({ sha: c.sha, message: c.commit?.message || "" });
        }
      }
      if (cmp.data.commits.length < 100) break;
    }
    return commits.reverse();
  }

  const commits = [];
  for (let page = 1; page <= 10; page += 1) {
    const res = await gh.rest(
      `/repos/${gh.repository}/commits?sha=${encodeURIComponent(headSha)}&per_page=100&page=${page}`
    );
    if (!res.ok || !Array.isArray(res.data)) {
      throw new ActionRuntimeError(`Failed to list commits for ${headSha} (HTTP ${res.status}).`);
    }
    if (res.data.length === 0) break;
    for (const c of res.data) {
      if ((c.parents?.length ?? 0) <= 1) {
        commits.push({ sha: c.sha, message: c.commit?.message || "" });
      }
    }
    if (res.data.length < 100) break;
  }
  return commits;
}

export async function runReleaseMode(
  gh,
  config,
  { headSha, gitRef = "", event = {}, oidcTagSign = null, env }
) {
  const outputEnv = env || config?.env || process.env;
  if (event?.deleted || /^0+$/.test(String(headSha || ""))) {
    console.log("Ref deletion event detected; skipping release.");
    return;
  }

  const expectedRef = `refs/heads/${config.mainBranch}`;
  if (gitRef && gitRef !== expectedRef) {
    throw new ActionRuntimeError(
      `Release mode must run on '${expectedRef}' (got '${gitRef}').`
    );
  }

  if (!headSha || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(headSha)) {
    throw new ActionRuntimeError(`Invalid GITHUB_SHA for release: '${headSha}'.`);
  }

  const headCommitRes = await gh.rest(`/repos/${gh.repository}/commits/${headSha}`);
  if (!headCommitRes.ok || !headCommitRes.data) {
    throw new ActionRuntimeError(`Failed to fetch HEAD commit ${headSha} (HTTP ${headCommitRes.status}).`);
  }

  const parents = headCommitRes.data.parents || [];
  if (parents.length < 2) {
    throw new ActionRuntimeError(
      `Release aborted: push to '${config.mainBranch}' must be a merge commit from 'dev'/'development', 'hotfix', or 'release' (not squash or rebase).`
    );
  }

  const rawMessage = String(headCommitRes.data.commit?.message || "");
  const [headSubject, ...bodyLines] = rawMessage.split(/\r?\n/);
  const headBody = bodyLines.join("\n").trim();

  let target;
  try {
    target = parseReleaseCommitSubject(headSubject, config.mainBranch);
  } catch (err) {
    throw new ActionRuntimeError(`Release aborted: ${err.message}`);
  }

  const allTags = await gh.listAllTags();
  const existingSameTag = allTags.find((t) => t.name === target.tag);
  if (existingSameTag && existingSameTag.sha !== headSha) {
    throw new ActionRuntimeError(
      `Release aborted: tag ${target.tag} already exists on commit ${existingSameTag.sha}.`
    );
  }

  const otherTags = allTags.filter((t) => t.sha !== headSha && t.name !== target.tag);
  const latest = findLatestVersion(otherTags);

  if (latest && compareSemver(target.semver, latest) <= 0) {
    throw new ActionRuntimeError(
      `Release aborted: target version ${target.tag} is lower than or equal to existing release v${latest.version}.`
    );
  }

  const isPrerelease = Boolean(target.semver.prereleaseChannel);
  const baseline = !isPrerelease
    ? findLatestVersion(otherTags, { stableOnly: true }) || latest
    : latest;
  const previousTag = baseline ? `v${baseline.version}` : null;
  const commits = await fetchCommitsForRelease(gh, previousTag, headSha);

  if (
    baseline &&
    target.semver.major > baseline.major &&
    !hasBreakingChangeMarker(headBody) &&
    !hasBreakingCommit(commits)
  ) {
    throw new ActionRuntimeError(
      `Release aborted: ${target.tag} increments MAJOR version from v${baseline.version} without a BREAKING CHANGE note in the PR/merge commit or commits.`
    );
  }

  const commitDate = headCommitRes.data.commit?.committer?.date || new Date().toISOString();
  const breakingItems = [...extractBreakingNotes(headBody)];
  for (const c of commits) {
    const rawMsg = String(c.message || "").trim();
    if (!rawMsg) continue;
    const [firstLine = "", ...rest] = rawMsg.split(/\r?\n/);
    const bangMatch = firstLine.trim().match(/^[a-z][a-z0-9-]*(?:\([^)]+\))?!:\s*(.+)$/);
    if (bangMatch?.[1] && !breakingItems.includes(bangMatch[1].trim())) {
      breakingItems.push(bangMatch[1].trim());
    }
    for (const note of extractBreakingNotes(rest.join("\n"))) {
      if (!breakingItems.includes(note)) breakingItems.push(note);
    }
  }

  let generatedReleaseBody = "";
  try {
    const genNotesRes = await gh.rest(`/repos/${gh.repository}/releases/generate-notes`, {
      method: "POST",
      body: {
        tag_name: target.tag,
        target_commitish: headSha,
        ...(previousTag ? { previous_tag_name: previousTag } : {}),
      },
    });
    if (genNotesRes.ok && typeof genNotesRes.data?.body === "string" && genNotesRes.data.body.trim()) {
      generatedReleaseBody = genNotesRes.data.body.trim();
    }
  } catch {
    // Fall back to deterministic Conventional Commits changelog
  }

  const summary = extractReleaseSummary(headBody, { stripBreakingLines: true });
  let fullNotes;
  if (generatedReleaseBody) {
    const breakingHeader =
      breakingItems.length > 0
        ? `### ⚠ BREAKING CHANGES\n\n${breakingItems.map((n) => `* ${n}`).join("\n")}`
        : "";
    fullNotes = [breakingHeader, summary, generatedReleaseBody].filter(Boolean).join("\n\n");
  } else {
    const changelog = generateChangelogMarkdown({
      version: target.version,
      previousTag,
      currentTag: target.tag,
      repoWebUrl: gh.repoWebUrl,
      dateIso: commitDate,
      commits,
      headBody,
    });
    fullNotes = [summary, changelog].filter(Boolean).join("\n\n");
  }

  const desiredFloatingTags =
    !isPrerelease && config.syncFloatingTags
      ? [`v${target.semver.major}`, `v${target.semver.major}.${target.semver.minor}`]
      : [];

  let tagVerified = false;
  let floatingTagsAlreadySyncedViaCloud = false;
  const hasCompleteCloudFloatingTags = (cloudRes, expectedCount) =>
    expectedCount > 0 &&
    Array.isArray(cloudRes?.floatingTags) &&
    cloudRes.floatingTags.length === expectedCount &&
    cloudRes.floatingTags.every(
      (ft) =>
        typeof ft === "string" ||
        ft?.status === "created" ||
        ft?.status === "updated" ||
        ft?.status === "skipped"
    );

  if (!existingSameTag) {
    let cloudSigned = null;
    if (oidcTagSign) {
      cloudSigned = await requestCloudSignedTagsViaOidc({
        brokerUrl: oidcTagSign.brokerUrl,
        audience: oidcTagSign.audience,
        tag: target.tag,
        commitSha: headSha,
        message: `Release ${target.tag}`,
        floatingTags: desiredFloatingTags,
        timeoutMs: config.timeoutMs || 20_000,
        requireSigned: Boolean(oidcTagSign.requireSigned),
        ...(oidcTagSign.env ? { env: oidcTagSign.env } : {}),
        logWarning,
      });
    }
    if (cloudSigned) {
      tagVerified = cloudSigned.verified;
      floatingTagsAlreadySyncedViaCloud = hasCompleteCloudFloatingTags(
        cloudSigned,
        desiredFloatingTags.length
      );
      if (
        desiredFloatingTags.length > 0 &&
        !floatingTagsAlreadySyncedViaCloud &&
        oidcTagSign?.requireSigned
      ) {
        throw new ActionRuntimeError(
          `Cloud tag signing broker did not return complete signed floating tag confirmations for ${target.tag}; refusing unsigned REST fallback while require-signed is active.`
        );
      }
    } else {
      const createdTag = await gh.createSignedReleaseTag(
        target.tag,
        headSha,
        `Release ${target.tag}`
      );
      tagVerified = createdTag.verified;
    }
  } else {
    console.log(
      `Tag ${target.tag} already points to ${headSha}; verifying GitHub Release and floating tags.`
    );
    if (oidcTagSign && desiredFloatingTags.length === 0) {
      const upgraded = await requestCloudSignedTagsViaOidc({
        brokerUrl: oidcTagSign.brokerUrl,
        audience: oidcTagSign.audience,
        tag: target.tag,
        commitSha: headSha,
        message: `Release ${target.tag}`,
        floatingTags: [],
        timeoutMs: config.timeoutMs || 20_000,
        requireSigned: Boolean(oidcTagSign.requireSigned),
        ...(oidcTagSign.env ? { env: oidcTagSign.env } : {}),
        logWarning,
      });
      if (upgraded) tagVerified = upgraded.verified;
    }
  }

  let releaseUrl = "";
  let releaseExists = false;
  if (existingSameTag) {
    const existingRel = await gh.rest(
      `/repos/${gh.repository}/releases/tags/${encodeURIComponent(target.tag)}`
    );
    if (existingRel.status === 200) {
      releaseExists = true;
      releaseUrl = existingRel.data?.html_url || "";
    } else if (existingRel.status !== 404) {
      throw new ActionRuntimeError(
        `Failed to inspect existing GitHub Release ${target.tag} (HTTP ${existingRel.status}).`
      );
    }
  }

  if (!releaseExists) {
    const releaseRes = await gh.rest(`/repos/${gh.repository}/releases`, {
      method: "POST",
      body: {
        tag_name: target.tag,
        name: target.tag,
        body: fullNotes,
        prerelease: isPrerelease,
        make_latest: isPrerelease ? "false" : "true",
      },
    });

    if (!releaseRes.ok) {
      throw new ActionRuntimeError(
        `Failed to publish GitHub Release ${target.tag} (HTTP ${releaseRes.status}).`
      );
    }
    releaseUrl = releaseRes.data?.html_url || "";
  }

  setOutput("version", target.version, outputEnv);
  setOutput("tag", target.tag, outputEnv);
  setOutput("release-url", releaseUrl, outputEnv);
  console.log(
    `Published ${tagVerified ? "GitHub-verified " : ""}Git tag and GitHub Release ${target.tag} -> ${headSha}`
  );

  if (!isPrerelease && config.syncFloatingTags) {
    const majorTag = `v${target.semver.major}`;
    const minorTag = `v${target.semver.major}.${target.semver.minor}`;
    if (!floatingTagsAlreadySyncedViaCloud) {
      let syncedCloud = null;
      if (oidcTagSign && existingSameTag) {
        syncedCloud = await requestCloudSignedTagsViaOidc({
          brokerUrl: oidcTagSign.brokerUrl,
          audience: oidcTagSign.audience,
          tag: target.tag,
          commitSha: headSha,
          message: `Release ${target.tag}`,
          floatingTags: [majorTag, minorTag],
          timeoutMs: config.timeoutMs || 20_000,
          requireSigned: Boolean(oidcTagSign.requireSigned),
          ...(oidcTagSign.env ? { env: oidcTagSign.env } : {}),
          logWarning,
        });
      }
      const retryFloatingComplete = hasCompleteCloudFloatingTags(syncedCloud, 2);
      if (syncedCloud && !retryFloatingComplete && oidcTagSign?.requireSigned) {
        throw new ActionRuntimeError(
          `Cloud tag signing broker did not return complete signed floating tag confirmations for ${target.tag}; refusing unsigned REST fallback while require-signed is active.`
        );
      }
      if (!retryFloatingComplete) {
        await gh.syncFloatingTag(majorTag, headSha, target.tag);
        await gh.syncFloatingTag(minorTag, headSha, target.tag);
      }
    }
    setOutput("major-tag", majorTag, outputEnv);
    setOutput("minor-tag", minorTag, outputEnv);
    console.log(`Synced signed floating tags ${majorTag} and ${minorTag} -> ${headSha}`);
  }

  const mergedPrMatch = /\(#(\d+)\)\s*$/.exec(String(headSubject || "").trim());
  const mergedPrNumber = mergedPrMatch ? Number(mergedPrMatch[1]) : null;
  const parentShas = Array.isArray(parents)
    ? parents.map((p) => (typeof p?.sha === "string" ? p.sha.trim() : "")).filter(Boolean)
    : [];

  await syncBranchesAfterReleaseInAction(gh, config, headSha, target.tag, {
    mergedPrNumber,
    mainParentShas: parentShas,
    outputEnv,
  });
}

async function syncBranchesAfterReleaseInAction(
  gh,
  config,
  mainSha,
  tag,
  { mergedPrNumber = null, mainParentShas = [], outputEnv = config?.env || process.env } = {}
) {
  const releaseStem = getReleaseStem(config);

  // 1. Cascade sync any active `release/v*` staging PRs onto latest `mainSha` (e.g. after a production hotfix)
  try {
    await cascadeSyncActiveReleaseBranchesOntoMain({
      repository: gh.repository,
      rest: gh.rest,
      graphql: gh.graphql,
      mainBranch: config.mainBranch,
      mainSha,
      publishedTag: tag,
      releaseStem,
      hotfixStem: config.hotfixBranch,
      excludePrNumber: mergedPrNumber,
      mainParentShas,
      upsertBotComment: (num, marker, body) => gh.upsertBotComment(num, marker, body),
    });
  } catch {
    // Non-fatal best-effort active release/v* cascade sync
  }

  // 2. Best-effort fast-forward/replay static `hotfix` branch if configured and existing
  if (
    config.hotfixBranch &&
    config.hotfixBranch !== config.mainBranch &&
    config.hotfixBranch !== config.devBranch &&
    !config.hotfixBranch.includes("*")
  ) {
    try {
      const hotfixSync = await syncBranchOntoBaseZeroCommit({
        repository: gh.repository,
        rest: gh.rest,
        graphql: gh.graphql,
        baseBranch: config.mainBranch,
        baseSha: mainSha,
        targetBranch: config.hotfixBranch,
      });
      if (hotfixSync.status === "fast-forwarded" || hotfixSync.status === "linear-replayed") {
        console.log(`Synced '${config.hotfixBranch}' to '${config.mainBranch}' (${hotfixSync.sha}).`);
      }
    } catch {
      // Non-fatal best-effort hotfix sync
    }
  }

  // 3. 3-Tier Zero-Sync-Commit synchronization of `main` (`mainSha`) into `dev` (`config.devBranch`)
  if (!config.devBranch || config.devBranch === config.mainBranch) return;

  try {
    const syncRes = await syncBranchOntoBaseZeroCommit({
      repository: gh.repository,
      rest: gh.rest,
      graphql: gh.graphql,
      baseBranch: config.mainBranch,
      baseSha: mainSha,
      targetBranch: config.devBranch,
    });

    if (
      syncRes.status === "already-synced" ||
      syncRes.status === "fast-forwarded" ||
      syncRes.status === "linear-replayed"
    ) {
      setOutput("dev-sync-status", syncRes.status, outputEnv);
      if (syncRes.status === "linear-replayed" && syncRes.sha) {
        await cascadeReplayOpenWorkBranchesOntoBase({
          repository: gh.repository,
          rest: gh.rest,
          graphql: gh.graphql,
          devBranch: config.devBranch,
          newDevSha: syncRes.sha,
          protectedMainBranch: config.mainBranch,
          releaseStem,
          hotfixStem: config.hotfixBranch,
        }).catch(() => []);
      }
      if (syncRes.status !== "already-synced") {
        console.log(
          `Synced '${config.devBranch}' onto '${config.mainBranch}' via ${syncRes.status} (${syncRes.sha}).`
        );
      }
      return;
    }

    // Tier 3 (True line-level HTTP 409 conflict): open one unified idempotent `chore/sync-<main>-<tag>` Issue + Branch + Draft PR
    if (syncRes.status === "conflict") {
      const tier3 = await ensureTier3SyncBranchIssueAndPr({
        repository: gh.repository,
        rest: gh.rest,
        mainBranch: config.mainBranch,
        devBranch: config.devBranch,
        mainSha,
        tag,
        conflictCommitSha: syncRes.conflictCommitSha,
        prefixTipSha: syncRes.prefixTipSha,
        baseDevSha: syncRes.baseTargetSha,
        remainingCommits: syncRes.remainingCommitShas,
        upsertBotComment: (num, marker, body) => gh.upsertBotComment(num, marker, body),
      });
      if (tier3.prNumber !== null) {
        setOutput("dev-sync-status", "conflict-pr-opened", outputEnv);
      }
    }
  } catch (err) {
    logWarning(`Post-release sync of '${config.mainBranch}' into '${config.devBranch}' skipped: ${err?.message || err}`);
  }
}

export async function ensureTier3SyncBranchIssueAndPr({
  repository,
  rest,
  mainBranch,
  devBranch,
  mainSha,
  tag,
  conflictCommitSha,
  prefixTipSha,
  baseDevSha,
  remainingCommits,
  upsertBotComment,
}) {
  const [rawOwner = "", rawRepo = ""] = String(repository || "").split("/");
  const tagSlug =
    String(tag || "latest")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "latest";
  const syncBranch = `chore/sync-${mainBranch}-${tagSlug}`;
  const syncTitle = `chore: sync ${mainBranch} ${tag}`;
  if (!rawOwner || !rawRepo) {
    return { syncBranch, effectiveHead: syncBranch, issueNumber: null, prNumber: null };
  }
  const repoBase = `/repos/${encodeURIComponent(rawOwner)}/${encodeURIComponent(rawRepo)}`;
  const seedSha = String(prefixTipSha || mainSha || "").trim();
  const conflictShort = String(conflictCommitSha || "").slice(0, 7);

  const openPrsRes = await rest(
    `${repoBase}/pulls?state=open&base=${encodeURIComponent(devBranch)}&per_page=50`
  );
  const sameRepoOpenPrs =
    openPrsRes.ok && Array.isArray(openPrsRes.data)
      ? openPrsRes.data.filter((p) => isOpenPrItemSameRepo(p, repository))
      : [];

  const existingSyncPr =
    sameRepoOpenPrs.find((p) => String(p?.head?.ref ?? "").trim() === syncBranch) ??
    sameRepoOpenPrs.find((p) => String(p?.head?.ref ?? "").trim() === mainBranch);

  let issueNumber = null;
  const openIssuesRes = await rest(`${repoBase}/issues?state=open&per_page=100`);
  if (openIssuesRes.ok && Array.isArray(openIssuesRes.data)) {
    const matched = openIssuesRes.data.find(
      (it) =>
        !it?.pull_request &&
        typeof it?.number === "number" &&
        typeof it?.title === "string" &&
        it.title.trim().toLowerCase() === syncTitle.toLowerCase()
    );
    if (matched) issueNumber = matched.number;
  }

  const summaryLine = `Release ${formatInlineCode(tag)} (${formatInlineCode(String(mainSha).slice(0, 7))}) modified lines that overlap with unreleased commit ${formatInlineCode(conflictShort || "unknown")} on ${formatInlineCode(devBranch)}.`;

  if (issueNumber === null) {
    const createdIssue = await rest(`${repoBase}/issues`, {
      method: "POST",
      body: {
        title: syncTitle,
        body: [
          summaryLine,
          "",
          `- Run \`eggy sync --resolve\` locally (or resolve conflicts in GitHub UI on \`${syncBranch}\`) and run \`eggy push\` / \`/sync-dev\` to promote linearly onto \`${devBranch}\` with 0 synthetic sync commits.`,
        ].join("\n"),
      },
    });
    if (createdIssue.ok && typeof createdIssue.data?.number === "number") {
      issueNumber = createdIssue.data.number;
    }
  }

  let effectiveHead = syncBranch;
  if (existingSyncPr && typeof existingSyncPr.head?.ref === "string" && existingSyncPr.head.ref.trim()) {
    effectiveHead = existingSyncPr.head.ref.trim();
  } else {
    const refCheck = await rest(`${repoBase}/git/ref/heads/${encodeRef(syncBranch)}`);
    if (!refCheck.ok && seedSha) {
      const createdRef = await rest(`${repoBase}/git/refs`, {
        method: "POST",
        body: { ref: `refs/heads/${syncBranch}`, sha: seedSha },
      });
      if (!createdRef.ok && createdRef.status !== 422) {
        effectiveHead = mainBranch;
      }
    }
  }

  const metaComment = encodeTier3SyncMetaComment({
    mainSha,
    ...(seedSha ? { prefixTipSha: seedSha } : {}),
    ...(baseDevSha ? { baseDevSha } : {}),
    ...(conflictCommitSha ? { conflictCommitSha } : {}),
    tag,
    ...(Array.isArray(remainingCommits) && remainingCommits.length > 0 ? { remainingCommits } : {}),
  });

  const prBodyParts = [];
  if (issueNumber !== null) prBodyParts.push(`issues:\n- ${syncTitle} (#${issueNumber})`);
  prBodyParts.push(summaryLine);
  prBodyParts.push(
    `- Resolve overlapping lines via \`eggy sync --resolve\` locally (or GitHub Web UI "Resolve conflicts" on ${formatInlineCode(effectiveHead)}), then run \`eggy push\` or comment \`/sync-dev\` to linearly promote onto ${formatInlineCode(devBranch)} with zero synthetic \`chore: sync\` commits.`
  );
  if (metaComment) prBodyParts.push(metaComment);
  const prBody = prBodyParts.join("\n\n");

  let prNumber = existingSyncPr && typeof existingSyncPr.number === "number" ? existingSyncPr.number : null;
  if (prNumber === null) {
    const createdPr = await rest(`${repoBase}/pulls`, {
      method: "POST",
      body: {
        title: syncTitle,
        head: effectiveHead,
        base: devBranch,
        draft: true,
        body: prBody,
      },
    });
    if (createdPr.ok && typeof createdPr.data?.number === "number") {
      prNumber = createdPr.data.number;
    } else if (
      isGitHubDraftPrPlanRestrictionError(
        createdPr.status,
        typeof createdPr.data?.message === "string"
          ? createdPr.data.message
          : JSON.stringify(createdPr.data ?? "")
      )
    ) {
      logWarning(
        `GitHub Free blocks Draft Pull Requests on private organization repositories; retrying Tier-3 sync PR '${syncTitle}' as a non-Draft PR.`
      );
      const nonDraftPr = await rest(`${repoBase}/pulls`, {
        method: "POST",
        body: {
          title: syncTitle,
          head: effectiveHead,
          base: devBranch,
          draft: false,
          body: prBody,
        },
      });
      if (nonDraftPr.ok && typeof nonDraftPr.data?.number === "number") {
        prNumber = nonDraftPr.data.number;
      }
    } else if (createdPr.status === 422) {
      const retryOpen = await rest(
        `${repoBase}/pulls?state=open&head=${encodeURIComponent(`${rawOwner}:${effectiveHead}`)}&base=${encodeURIComponent(devBranch)}&per_page=5`
      );
      if (retryOpen.ok && Array.isArray(retryOpen.data) && typeof retryOpen.data[0]?.number === "number") {
        prNumber = retryOpen.data[0].number;
      }
    }
  } else {
    await rest(`${repoBase}/pulls/${prNumber}`, {
      method: "PATCH",
      body: { title: syncTitle, body: prBody },
    }).catch(() => undefined);
  }

  if (prNumber !== null && upsertBotComment) {
    await upsertBotComment(
      prNumber,
      PR_GUARD_MARKER,
      [
        `⚠️ **Line-Level Conflict Detected (${formatInlineCode(mainBranch)} ${formatInlineCode(tag)} → ${formatInlineCode(devBranch)})**`,
        "",
        `- ${summaryLine}`,
        `- Run \`eggy sync --resolve\` locally (or use GitHub "Resolve conflicts" on ${formatInlineCode(effectiveHead)}), then run \`eggy push\` or comment \`/sync-dev\` so ${formatInlineCode(devBranch)} preserves 100% linear GitHub-Verified history with zero synthetic sync commits.`,
      ].join("\n")
    ).catch(() => undefined);
  }

  return { syncBranch, effectiveHead, issueNumber, prNumber };
}

export async function promoteSyncBranchLinearlyOntoDev({
  gh,
  config,
  prNumber,
  prBody,
  headRef,
  headSha,
  pollDelayMs = 250,
}) {
  const [rawOwner = "", rawRepo = ""] = String(gh.repository || "").split("/");
  if (!rawOwner || !rawRepo) return { status: "skipped", reason: "Invalid repository identifier." };
  const repoBase = `/repos/${encodeURIComponent(rawOwner)}/${encodeURIComponent(rawRepo)}`;
  const releaseStem = getReleaseStem(config);

  const mainRefRes = await gh.rest(`${repoBase}/git/ref/heads/${encodeRef(config.mainBranch)}`);
  const mainSha =
    mainRefRes.ok && typeof mainRefRes.data?.object?.sha === "string"
      ? mainRefRes.data.object.sha.trim()
      : "";
  if (!mainSha) return { status: "skipped", reason: `Could not resolve '${config.mainBranch}' SHA.` };

  const readDevSha = async () => {
    const devRes = await gh.rest(`${repoBase}/git/ref/heads/${encodeRef(config.devBranch)}`);
    return devRes.ok && typeof devRes.data?.object?.sha === "string"
      ? devRes.data.object.sha.trim()
      : "";
  };
  const initialDevSha = await readDevSha();
  if (!initialDevSha) return { status: "skipped", reason: `Could not resolve '${config.devBranch}' SHA.` };

  const meta = parseTier3SyncMetaComment(prBody);

  const cmpMainToHead = await gh.rest(
    `${repoBase}/compare/${encodeURIComponent(mainSha)}...${encodeURIComponent(headSha)}`
  );
  if (!cmpMainToHead.ok) {
    return { status: "skipped", reason: `Failed to compare '${config.mainBranch}' and '${headRef}'.` };
  }
  if (Number(cmpMainToHead.data?.behind_by ?? -1) !== 0) {
    return {
      status: "blocked",
      reason: `Sync branch '${headRef}' (${headSha.slice(0, 7)}) does not contain latest '${config.mainBranch}' (${mainSha.slice(0, 7)}).`,
    };
  }

  const readCommitTreeSha = async (commitSha) => {
    const res = await gh.rest(`${repoBase}/git/commits/${encodeURIComponent(commitSha)}`);
    if (!res.ok || !res.data) return "";
    if (typeof res.data.tree?.sha === "string" && res.data.tree.sha.trim()) return res.data.tree.sha.trim();
    if (typeof res.data.commit?.tree?.sha === "string" && res.data.commit.tree.sha.trim()) {
      return res.data.commit.tree.sha.trim();
    }
    return "";
  };

  const mainTreeSha = await readCommitTreeSha(mainSha);
  const headTreeSha = headSha === mainSha ? mainTreeSha : await readCommitTreeSha(headSha);
  const headCommits = Array.isArray(cmpMainToHead.data?.commits) ? cmpMainToHead.data.commits : [];

  let cachedRequiresSignatures = null;
  const requiresVerifiedCommits = async () => {
    if (cachedRequiresSignatures === null) {
      cachedRequiresSignatures =
        (await branchRequiresCommitSignatures(gh.rest, repoBase, config.devBranch)) ||
        (await branchRequiresCommitSignatures(gh.rest, repoBase, config.mainBranch));
    }
    return cachedRequiresSignatures;
  };

  let verifiedSyncTipSha;
  let replayedCount = 0;

  if (headSha === mainSha || (mainTreeSha && headTreeSha && mainTreeSha === headTreeSha)) {
    verifiedSyncTipSha = mainSha;
    replayedCount = 0;
  } else {
    const hasTwoParentMerge = headCommits.some((c) => Array.isArray(c.parents) && c.parents.length > 1);
    if (!hasTwoParentMerge && headCommits.length > 0) {
      let curTip = mainSha;
      let curTree = mainTreeSha;
      for (const entry of headCommits) {
        const entrySha = typeof entry?.sha === "string" ? entry.sha.trim() : "";
        if (!entrySha) continue;
        const entryTree =
          typeof entry.commit?.tree?.sha === "string" && entry.commit.tree.sha.trim()
            ? entry.commit.tree.sha.trim()
            : await readCommitTreeSha(entrySha);
        if (!entryTree) {
          return { status: "skipped", reason: `Could not resolve tree SHA for ${entrySha.slice(0, 7)}.` };
        }
        if (curTree && entryTree === curTree) continue;
        const msg = buildReplayedCommitMessage(entry.commit?.message, entry.commit?.author);
        const minted = await gh.rest(`${repoBase}/git/commits`, {
          method: "POST",
          body: { message: msg, tree: entryTree, parents: [curTip] },
        });
        if (!minted.ok || typeof minted.data?.sha !== "string" || !minted.data.sha.trim()) {
          return { status: "skipped", reason: `Failed to mint verified commit for ${entrySha.slice(0, 7)}.` };
        }
        if (minted.data?.verification?.verified === false && (await requiresVerifiedCommits())) {
          return {
            status: "blocked",
            reason: `Minted commit for ${entrySha.slice(0, 7)} is unsigned ('verified: false'), which violates active 'required_signatures' branch protection.`,
          };
        }
        curTip = minted.data.sha.trim();
        curTree = entryTree;
        replayedCount += 1;
      }
      verifiedSyncTipSha = curTip;
    } else {
      if (!headTreeSha) {
        return { status: "skipped", reason: `Could not resolve tree SHA for '${headRef}' HEAD.` };
      }
      const refDevForCanonical = meta?.baseDevSha || initialDevSha;
      const devCmp = await gh.rest(
        `${repoBase}/compare/${encodeURIComponent(mainSha)}...${encodeURIComponent(refDevForCanonical)}`
      );
      const unreleasedDevCommits =
        devCmp.ok && Array.isArray(devCmp.data?.commits)
          ? devCmp.data.commits.map((c) => ({
              sha: typeof c?.sha === "string" ? c.sha.trim() : "",
              message: typeof c?.commit?.message === "string" ? c.commit.message : "",
              author: c?.commit?.author ?? null,
            }))
          : [];
      const picked = selectCanonicalWebUiResolvedCommitMessage(unreleasedDevCommits);
      const msg = buildReplayedCommitMessage(picked.message, picked.author);
      const minted = await gh.rest(`${repoBase}/git/commits`, {
        method: "POST",
        body: { message: msg, tree: headTreeSha, parents: [mainSha] },
      });
      if (!minted.ok || typeof minted.data?.sha !== "string" || !minted.data.sha.trim()) {
        return { status: "skipped", reason: "Failed to mint verified commit from Web UI conflict merge." };
      }
      if (minted.data?.verification?.verified === false && (await requiresVerifiedCommits())) {
        return {
          status: "blocked",
          reason: "Minted Web UI conflict commit is unsigned ('verified: false'), which violates active 'required_signatures' branch protection.",
        };
      }
      verifiedSyncTipSha = minted.data.sha.trim();
      replayedCount = 1;
    }
  }

  const liveDevSha = await readDevSha();
  if (
    isSystemMainToDevSyncBranch(headRef, config.mainBranch) &&
    !meta?.baseDevSha &&
    liveDevSha &&
    liveDevSha !== mainSha &&
    liveDevSha !== headSha
  ) {
    const ancestorCmp = await gh.rest(
      `${repoBase}/compare/${encodeURIComponent(liveDevSha)}...${encodeURIComponent(headSha)}`
    );
    if (!ancestorCmp.ok || Number(ancestorCmp.data?.behind_by ?? 1) > 0) {
      return {
        status: "conflict",
        reason: `Missing 'eggy-sync-meta' baseDevSha while '${config.devBranch}' (${liveDevSha.slice(0, 7)}) has commits not present in '${headRef}'; refusing destructive force-update.`,
      };
    }
  }
  const finalDevSha = verifiedSyncTipSha;
  if (meta?.baseDevSha && liveDevSha && liveDevSha !== meta.baseDevSha) {
    const driftCmp = await gh.rest(
      `${repoBase}/compare/${encodeURIComponent(meta.baseDevSha)}...${encodeURIComponent(liveDevSha)}`
    );
    if (!driftCmp.ok) {
      return { status: "skipped", reason: `Failed to inspect concurrent drift on '${config.devBranch}'.` };
    }
    const driftCommits = Array.isArray(driftCmp.data?.commits) ? driftCmp.data.commits : [];
    const aheadCount = Number(driftCmp.data?.ahead_by ?? 0);
    const behindCount = Number(driftCmp.data?.behind_by ?? 0);
    if (aheadCount > 0 || behindCount > 0 || driftCmp.data?.status !== "identical") {
      const headContainsLiveDev = await gh.rest(
        `${repoBase}/compare/${encodeURIComponent(liveDevSha)}...${encodeURIComponent(headSha)}`
      );
      const recoveredFromDrift = Boolean(
        headContainsLiveDev.ok &&
          typeof headContainsLiveDev.data?.behind_by === "number" &&
          headContainsLiveDev.data.behind_by === 0
      );
      if (!recoveredFromDrift) {
        return {
          status: "conflict",
          reason:
            aheadCount > 0 && driftCommits.length > 0
              ? `'${config.devBranch}' advanced by ${driftCommits.length} commit(s) since this sync PR was opened (${meta.baseDevSha.slice(0, 7)} -> ${liveDevSha.slice(0, 7)}). Rebase or re-sync '${headRef}' onto latest '${config.devBranch}' before running /sync-dev so resolved conflicts cannot be silently overwritten.`
              : `'${config.devBranch}' diverged from expected base ${meta.baseDevSha.slice(0, 7)} (now ${liveDevSha.slice(0, 7)}). Re-sync '${headRef}' onto latest '${config.devBranch}' before running /sync-dev.`,
        };
      }
    }
  }

  const expectedDevSha = liveDevSha || initialDevSha;
  const casDevBeforeHead = await readDevSha();
  if (!casDevBeforeHead || casDevBeforeHead !== expectedDevSha) {
    return { status: "skipped", reason: `Concurrent update detected on '${config.devBranch}' during CAS check.` };
  }

  let syncHeadMutated = false;
  if (
    isSystemMainToDevSyncBranch(headRef, config.mainBranch) &&
    replayedCount > 0 &&
    headSha !== verifiedSyncTipSha
  ) {
    const syncHeadUpdated = await patchBranchRefDirect({
      repoBase,
      owner: rawOwner,
      repo: rawRepo,
      rest: gh.rest,
      graphql: gh.graphql,
      targetBranch: headRef,
      nextSha: verifiedSyncTipSha,
      expectedOldSha: headSha,
      force: true,
    }).catch(() => false);
    if (!syncHeadUpdated) {
      return { status: "skipped", reason: `Concurrent update detected on '${headRef}' during promotion.` };
    }
    syncHeadMutated = true;
    for (let p = 0; p < 3; p += 1) {
      const prCheck = await gh.rest(`${repoBase}/pulls/${prNumber}`);
      if (prCheck.ok && String(prCheck.data?.head?.sha ?? "").trim() === verifiedSyncTipSha) break;
      if (pollDelayMs > 0) await new Promise((r) => setTimeout(r, pollDelayMs));
    }
  }

  const restoreMutatedSyncHead = async () => {
    if (!syncHeadMutated) return true;
    return patchBranchRefDirect({
      repoBase,
      owner: rawOwner,
      repo: rawRepo,
      rest: gh.rest,
      graphql: gh.graphql,
      targetBranch: headRef,
      nextSha: headSha,
      expectedOldSha: verifiedSyncTipSha,
      force: true,
    }).catch(() => false);
  };

  const casDevNow = await readDevSha();
  if (!casDevNow || casDevNow !== expectedDevSha) {
    await restoreMutatedSyncHead();
    return { status: "skipped", reason: `Concurrent update detected on '${config.devBranch}' during CAS check.` };
  }

  const devUpdated = await patchBranchRefDirect({
    repoBase,
    owner: rawOwner,
    repo: rawRepo,
    rest: gh.rest,
    graphql: gh.graphql,
    targetBranch: config.devBranch,
    nextSha: finalDevSha,
    expectedOldSha: expectedDevSha,
    force: true,
  });
  if (!devUpdated) {
    await restoreMutatedSyncHead();
    return { status: "skipped", reason: `Failed to update '${config.devBranch}' ref to ${finalDevSha.slice(0, 7)}.` };
  }

  let prStillOpen = true;
  for (let p = 0; p < (replayedCount > 0 ? 3 : 1); p += 1) {
    const prState = await gh.rest(`${repoBase}/pulls/${prNumber}`);
    if (prState.ok && (prState.data?.merged === true || prState.data?.state === "closed")) {
      prStillOpen = false;
      break;
    }
    if (replayedCount > 0 && pollDelayMs > 0 && p < 2) {
      await new Promise((r) => setTimeout(r, pollDelayMs));
    }
  }
  if (prStillOpen) {
    await gh.rest(`${repoBase}/pulls/${prNumber}`, { method: "PATCH", body: { state: "closed" } }).catch(() => undefined);
  }

  for (const issueNum of extractLinkedIssueNumbers(prBody || "")) {
    const issueCheck = await gh.rest(`${repoBase}/issues/${issueNum}`).catch(() => null);
    if (issueCheck?.ok && issueCheck.data && !Array.isArray(issueCheck.data) && issueCheck.data.pull_request) {
      continue;
    }
    await gh
      .rest(`${repoBase}/issues/${issueNum}`, {
        method: "PATCH",
        body: { state: "closed", state_reason: "completed" },
      })
      .catch(() => undefined);
  }

  if (isSystemMainToDevSyncBranch(headRef, config.mainBranch)) {
    await gh.rest(`${repoBase}/git/refs/heads/${encodeRef(headRef)}`, { method: "DELETE" }).catch(() => undefined);
  }

  const cascaded = await cascadeReplayOpenWorkBranchesOntoBase({
    repository: gh.repository,
    rest: gh.rest,
    graphql: gh.graphql,
    devBranch: config.devBranch,
    newDevSha: finalDevSha,
    protectedMainBranch: config.mainBranch,
    releaseStem,
    hotfixStem: config.hotfixBranch,
  }).catch(() => []);

  if (config.dependabotMode === "branch-pool" && config.dependabotPoolBranch) {
    await syncBranchOntoBaseZeroCommit({
      repository: gh.repository,
      rest: gh.rest,
      graphql: gh.graphql,
      baseBranch: config.devBranch,
      baseSha: finalDevSha,
      targetBranch: config.dependabotPoolBranch,
    }).catch(() => undefined);
  }

  const receiptSummary =
    replayedCount === 0
      ? `Aligned ${formatInlineCode(config.devBranch)} directly to ${formatInlineCode(config.mainBranch)} (${formatInlineCode(finalDevSha.slice(0, 7))}) with 0 remaining unreleased commits — 0 diff, 0 synthetic sync commits.`
      : `Promoted ${replayedCount} GitHub-Verified linear commit(s) onto ${formatInlineCode(config.mainBranch)} (${formatInlineCode(finalDevSha.slice(0, 7))}, cascaded open PRs: ${cascaded.length}) — 100% commit-hash parity with zero synthetic \`chore: sync\` commits.`;

  await gh
    .upsertBotComment(
      prNumber,
      PR_GUARD_MARKER,
      `🔄 **Synced ${formatInlineCode(config.mainBranch)} into ${formatInlineCode(config.devBranch)}**\n\n- ${receiptSummary}`
    )
    .catch(() => undefined);

  await revalidateNextQueuedPrInAction(gh, config, config.devBranch, prNumber).catch(() => undefined);

  return { status: "promoted", devSha: finalDevSha, replayedCount };
}
