import type {
  ContinuitySheet,
  ContinuitySheetItem,
  Episode,
  MemoryFact,
  MemoryProposal,
  Project,
} from '../types/studio';
import { formatLocationSpatialBaseline } from './assetVisionEngine';

const CONTINUITY_SHEET_MAX_ITEMS = 16;

export interface MemoryCommitResult {
  ok: boolean;
  error?: string;
  conflictWith?: MemoryFact;
  updatedProject: Project;
}

/**
 * Validates and commits a MemoryProposal into the Project Memory ledger (PRD v1.1 Section 3.3).
 * Enforces:
 * 1. Mandatory provenance (sourceRef must not be empty)
 * 2. Hard conflict block against locked facts (must cite both sources; never silent overwrite)
 */
export function commitMemoryProposal(
  project: Project,
  proposalId: string,
  options?: { forceReplaceConflict?: boolean }
): MemoryCommitResult {
  const proposal = project.memory.pendingProposals.find((p) => p.id === proposalId);
  if (!proposal) {
    return { ok: false, error: '未找到对应的待确认记忆提案。', updatedProject: project };
  }

  if (!proposal.sourceRef || !proposal.sourceRef.trim()) {
    return {
      ok: false,
      error: '记忆条目缺少出处（sourceRef），系统禁止无出处条目入账。',
      updatedProject: project,
    };
  }

  const conflictingLocked = project.memory.facts.find(
    (fact) =>
      fact.locked &&
      !fact.archived &&
      fact.category === proposal.category &&
      fact.subjectKey === proposal.subjectKey &&
      fact.content.trim() !== proposal.proposedContent.trim()
  );

  if (conflictingLocked && !options?.forceReplaceConflict) {
    const flaggedProject: Project = {
      ...project,
      memory: {
        ...project.memory,
        pendingProposals: project.memory.pendingProposals.map((p) =>
          p.id === proposalId
            ? {
                ...p,
                conflictWithFactId: conflictingLocked.id,
                conflictSummary: `与已锁定记忆冲突——原条目（出处：${conflictingLocked.sourceRef}）：“${conflictingLocked.content}” vs 新提案（出处：${proposal.sourceRef}）：“${proposal.proposedContent}”`,
              }
            : p
        ),
      },
    };
    return {
      ok: false,
      conflictWith: conflictingLocked,
      error: `触发锁定记忆冲突拦截：原出处 [${conflictingLocked.sourceRef}] 与新提案出处 [${proposal.sourceRef}] 不一致，拒绝静默覆盖。`,
      updatedProject: flaggedProject,
    };
  }

  const now = new Date().toISOString();
  const newFact: MemoryFact = {
    id: `mem-${Date.now().toString(36)}`,
    category: proposal.category,
    subjectKey: proposal.subjectKey,
    subjectLabel: proposal.subjectLabel,
    content: proposal.proposedContent.trim(),
    sourceRef: proposal.sourceRef.trim(),
    locked: proposal.category === 'identity' || proposal.category === 'decision',
    episodeId: proposal.episodeId,
    createdAt: now,
  };

  // Archive superseded state fact (identity/decision facts are NEVER compressed/archived silently)
  const nextFacts = project.memory.facts.map((f) => {
    if (conflictingLocked && f.id === conflictingLocked.id && f.category === 'state') {
      return { ...f, archived: true };
    }
    return f;
  });

  const updatedProject: Project = {
    ...project,
    updatedAt: now,
    memory: {
      ...project.memory,
      facts: [newFact, ...nextFacts],
      pendingProposals: project.memory.pendingProposals.map((p) =>
        p.id === proposalId ? { ...p, status: 'accepted' } : p
      ),
    },
    activityLog: [
      {
        id: `act-${Date.now().toString(36)}`,
        timestamp: now,
        actor: '创作者（记忆过门确认）',
        category: 'memory',
        summary: `确认入账记忆 [${newFact.subjectLabel}]（出处：${newFact.sourceRef}）。`,
      },
      ...project.activityLog,
    ],
  };

  return { ok: true, updatedProject };
}

/**
 * Rejects a MemoryProposal and logs it into Rejections so the machine never resurfaces it.
 */
export function rejectMemoryProposal(
  project: Project,
  proposalId: string,
  reason: string
): Project {
  const proposal = project.memory.pendingProposals.find((p) => p.id === proposalId);
  if (!proposal) return project;
  const now = new Date().toISOString();

  return {
    ...project,
    updatedAt: now,
    memory: {
      ...project.memory,
      pendingProposals: project.memory.pendingProposals.map((p) =>
        p.id === proposalId ? { ...p, status: 'rejected' } : p
      ),
      rejections: [
        {
          id: `rej-${Date.now().toString(36)}`,
          targetArea: `记忆提案 · ${proposal.subjectLabel}`,
          rejectedOption: proposal.proposedContent,
          reason: reason.trim() || '人工否决该状态记录',
          rejectedAt: now,
        },
        ...project.memory.rejections,
      ],
    },
    activityLog: [
      {
        id: `act-${Date.now().toString(36)}`,
        timestamp: now,
        actor: '创作者（记忆否决）',
        category: 'memory',
        summary: `否决记忆提案「${proposal.subjectLabel}」并记入否决账本。`,
      },
      ...project.activityLog,
    ],
  };
}

/**
 * Extracts end-of-episode state & spatial memory proposals during Episode Settle (PRD 3.3 & 5.2).
 * Proposals remain `pending` until human confirmation!
 */
export function extractEpisodeSettleProposals(
  project: Project,
  episode: Episode
): MemoryProposal[] {
  const now = new Date().toISOString();
  const proposals: MemoryProposal[] = [];

  const lastShot = [...episode.shots].sort((a, b) => a.order - b.order).at(-1);
  if (lastShot) {
    for (const assetId of lastShot.linkedAssetIds) {
      const asset = project.assets.find((a) => a.id === assetId);
      if (!asset) continue;
      if (asset.type === 'character' || asset.type === 'prop') {
        proposals.push({
          id: `mprop-${episode.id}-${asset.id}-${Date.now().toString(36)}`,
          category: 'state',
          subjectKey: asset.id,
          subjectLabel: `${asset.code} ${asset.name}（${episode.id} 结尾状态）`,
          proposedContent:
            lastShot.continuityNotes || `${episode.id} 结尾出现于 ${lastShot.code}：${lastShot.action}`,
          sourceRef: `${episode.id} / ${lastShot.code} / 杀青抽取`,
          episodeId: episode.id,
          status: 'pending',
          createdAt: now,
        });
      }
    }
  }

  for (const scene of episode.scenes) {
    if (scene.locationAssetId && scene.spatialLayout.trim()) {
      const loc = project.assets.find((a) => a.id === scene.locationAssetId);
      if (loc) {
        proposals.push({
          id: `mprop-${episode.id}-${scene.id}-${Date.now().toString(36)}`,
          category: 'spatial',
          subjectKey: loc.id,
          subjectLabel: `${loc.code} ${loc.name} 空间基准`,
          proposedContent: scene.spatialLayout,
          sourceRef: `${episode.id} / ${scene.id} / 场景空间结算`,
          episodeId: episode.id,
          status: 'pending',
          createdAt: now,
        });
      }
    }
  }

  return proposals;
}

/**
 * Canonical Continuity Sheet (场记单) Assembler (PRD v1.1 Section 3.3).
 * Single projection point: injects ONLY locked decision summary + appearing cast identity +
 * involved locations' spatial facts + previous episode ending state + matched appearances.
 * Bounded length, every item carries provenance. Never dumps entire ledger!
 */
export function assembleContinuitySheet(
  project: Project,
  episodeId: string
): ContinuitySheet {
  const episode =
    project.episodes.find((ep) => ep.id === episodeId) ?? project.episodes[0];
  const castSet = new Set(episode?.castAssetIds ?? []);
  const involvedLocationIds = new Set(
    (episode?.scenes ?? []).map((sc) => sc.locationAssetId).filter(Boolean)
  );
  const relevantSubjectKeys = new Set([...castSet, ...involvedLocationIds]);

  const rawItems: ContinuitySheetItem[] = [];

  // 1. Locked Decision Summary
  for (const fact of project.memory.facts) {
    if (fact.archived) continue;
    if (fact.category === 'decision' && fact.locked) {
      rawItems.push({
        category: 'decision',
        label: fact.subjectLabel,
        fact: fact.content,
        sourceRef: fact.sourceRef,
      });
    }
  }

  // 2. Appearing Cast Identity + Involved Location Spatial + Ending States
  const coveredSpatialKeys = new Set<string>();
  for (const fact of project.memory.facts) {
    if (fact.archived) continue;
    if (fact.category === 'decision') continue;
    if (relevantSubjectKeys.size === 0 || relevantSubjectKeys.has(fact.subjectKey)) {
      if (fact.category === 'spatial') coveredSpatialKeys.add(fact.subjectKey);
      rawItems.push({
        category: fact.category,
        label: fact.subjectLabel,
        fact: fact.content,
        sourceRef: fact.sourceRef,
      });
    }
  }

  // 2b. A5/A2 Location Spatial Baseline from Visual Fact Sheets (when not overridden in memory.facts)
  for (const locId of involvedLocationIds) {
    if (coveredSpatialKeys.has(locId)) continue;
    const loc = project.assets.find((a) => a.id === locId);
    if (loc?.visualFacts?.locationFacts) {
      rawItems.push({
        category: 'spatial',
        label: `${loc.code} ${loc.name}（A5 一次定版平面基准）`,
        fact: formatLocationSpatialBaseline(loc),
        sourceRef: loc.visualFacts.sourceRef,
      });
    }
  }

  // 3. Matched Appearance Records from prior episodes
  for (const app of project.memory.appearances) {
    if (app.episodeId === episodeId) continue;
    if (relevantSubjectKeys.size === 0 || relevantSubjectKeys.has(app.assetId)) {
      rawItems.push({
        category: 'appearance',
        label: `${app.assetName}（${app.episodeId}/${app.sceneId} 出场对样）`,
        fact: app.stateSummary,
        sourceRef: app.sourceRef,
      });
    }
  }

  // 4. S2 Structured State Ledger items (projected after core memory items within the 16-item cap)
  for (const entry of episode?.stateLedger ?? []) {
    if (entry.category === 'location_binding' && coveredSpatialKeys.has(entry.locationAssetId ?? '')) {
      continue;
    }
    rawItems.push({
      category: entry.category === 'location_binding' ? 'spatial' : 'state',
      label: `[状态台账 ${entry.id}] ${entry.subjectLabel}`,
      fact: entry.designWhiteSpace
        ? `${entry.initialState} → ${entry.currentState}（S4 设计留白：${entry.designWhiteSpaceReason || '刻意不回收'}）`
        : `${entry.initialState} → ${entry.currentState}`,
      sourceRef: entry.sourceRef,
    });
  }

  const bounded = rawItems.slice(0, CONTINUITY_SHEET_MAX_ITEMS);
  const castNames = [...castSet]
    .map((id) => project.assets.find((a) => a.id === id)?.name)
    .filter((n): n is string => Boolean(n));

  return {
    episodeId: episode?.id ?? episodeId,
    generatedAt: new Date().toISOString(),
    castNames,
    items: bounded,
    truncatedCount: Math.max(0, rawItems.length - bounded.length),
  };
}
