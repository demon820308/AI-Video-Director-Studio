import type { Episode, PipelineStageId, Project, StageReviewFinding } from '../types/studio';
import { validateStageArtifact, writeCheckpoint } from './governanceEngine';
import { getStageDefinition } from './pipelineManifest';

export const MAX_STAGE_REVIEW_ROUNDS = 3;
export const DEFAULT_PROJECT_REVIEW_BUDGET = 9;
export const DEFAULT_STAGE_WALL_MINUTES = 12;

export interface RawStageReviewFinding {
  severity?: unknown;
  field?: unknown;
  message?: unknown;
  proposedFix?: unknown;
}

export interface NormalizedReviewOutput {
  findings: StageReviewFinding[];
  droppedWithoutFieldCount: number;
  downgradedCriticalCount: number;
}

/**
 * Normalizes stage review findings:
 * - Drops vague findings without a concrete field path.
 * - Downgrades `critical` findings lacking a `proposedFix` to `investigation`.
 */
export function normalizeStageReviewFindings(
  rawFindings: readonly RawStageReviewFinding[]
): NormalizedReviewOutput {
  const findings: StageReviewFinding[] = [];
  let droppedWithoutFieldCount = 0;
  let downgradedCriticalCount = 0;

  for (const raw of rawFindings) {
    if (!raw || typeof raw !== 'object') continue;
    const field = typeof raw.field === 'string' ? raw.field.trim() : '';
    if (!field) {
      droppedWithoutFieldCount += 1;
      continue;
    }
    const message = typeof raw.message === 'string' ? raw.message.trim() : '';
    if (!message) continue;

    const rawSeverity = raw.severity;
    let severity: StageReviewFinding['severity'] =
      rawSeverity === 'critical' || rawSeverity === 'suggestion' || rawSeverity === 'investigation'
        ? rawSeverity
        : 'investigation';

    const proposedFix =
      typeof raw.proposedFix === 'string' && raw.proposedFix.trim()
        ? raw.proposedFix.trim()
        : undefined;

    if (severity === 'critical' && !proposedFix) {
      severity = 'investigation';
      downgradedCriticalCount += 1;
    }

    findings.push({
      severity,
      field,
      message,
      ...(proposedFix ? { proposedFix } : {}),
    });
  }

  return { findings, droppedWithoutFieldCount, downgradedCriticalCount };
}

export type StageSemanticReviewer = (
  project: Project,
  stageId: PipelineStageId,
  context: { reviewFocus: string; successCriteria: string }
) => Promise<RawStageReviewFinding[]>;

export async function reviewStageArtifact(
  project: Project,
  stageId: PipelineStageId,
  episode?: Episode,
  semanticReviewer?: StageSemanticReviewer
): Promise<NormalizedReviewOutput & { schemaFailed: boolean }> {
  const schemaErrors = validateStageArtifact(project, stageId, episode);
  if (schemaErrors.length > 0) {
    return {
      schemaFailed: true,
      findings: schemaErrors.map((e) => ({
        severity: 'critical',
        field: e.fieldPath,
        message: e.message,
        proposedFix: `修正字段 ${e.fieldPath} 使其符合阶段产物 Schema`,
      })),
      droppedWithoutFieldCount: 0,
      downgradedCriticalCount: 0,
    };
  }

  if (!semanticReviewer) {
    return {
      schemaFailed: false,
      findings: [],
      droppedWithoutFieldCount: 0,
      downgradedCriticalCount: 0,
    };
  }

  const def = getStageDefinition(stageId);
  const raw = await semanticReviewer(project, stageId, {
    reviewFocus: def.reviewFocus,
    successCriteria: def.successCriteria,
  });
  const normalized = normalizeStageReviewFindings(Array.isArray(raw) ? raw : []);
  return {
    schemaFailed: false,
    ...normalized,
  };
}

export interface StageReviewLoopOptions {
  episodeId?: string;
  humanApproved?: boolean;
  semanticReviewer?: StageSemanticReviewer;
  now?: () => number;
  projectRoundsUsed?: number;
}

/**
 * Executes a stage with deterministic schema validation + bounded CHAI semantic review loop.
 * Escalates to `needs_revision` (awaiting human decision) when stage, project, or wall-clock caps are hit.
 */
export async function runStageWithReviewLoop(
  initialProject: Project,
  stageId: PipelineStageId,
  generateOrRevise: (
    project: Project,
    pendingCriticalFindings: StageReviewFinding[],
    round: number
  ) => Promise<Project>,
  options?: StageReviewLoopOptions
): Promise<{
  project: Project;
  escalated: boolean;
  revisionsUsed: number;
  projectRoundsUsed: number;
}> {
  const nowFn = options?.now ?? Date.now;
  const startedAt = nowFn();
  const stageDef = getStageDefinition(stageId);
  const budget = initialProject.reviewBudget ?? DEFAULT_PROJECT_REVIEW_BUDGET;
  const wallLimitMs = (initialProject.reviewWallTimeMinutes ?? DEFAULT_STAGE_WALL_MINUTES) * 60_000;
  const resolveEpisode = (proj: Project) =>
    options?.episodeId
      ? proj.episodes.find((ep) => ep.id === options.episodeId)
      : proj.episodes.find((ep) => ep.id === proj.activeEpisodeId);

  let projectRoundsUsed = options?.projectRoundsUsed ?? 0;
  let revisionsUsed = 0;
  let pendingFindings: StageReviewFinding[] = [];
  let current = writeCheckpoint(initialProject, {
    stageId,
    episodeId: options?.episodeId,
    status: 'in_progress',
    completedUnits: [],
    humanApproved: false,
    notes: 'stage_started',
  });

  if (current.stageReviewEnabled !== true) {
    current = await generateOrRevise(current, [], 0);
    const errors = validateStageArtifact(current, stageId, resolveEpisode(current));
    if (errors.length > 0) {
      throw new Error(errors.map((e) => `${e.fieldPath}: ${e.message}`).join('；'));
    }
    const settleStatus =
      stageDef.checkpointPolicy === 'gated' && !options?.humanApproved ? 'needs_revision' : 'completed';
    current = writeCheckpoint(current, {
      stageId,
      episodeId: options?.episodeId,
      status: settleStatus,
      completedUnits: [stageId],
      humanApproved: Boolean(options?.humanApproved),
      notes: settleStatus === 'completed' ? 'settled' : 'awaiting_human_gate',
    });
    return { project: current, escalated: false, revisionsUsed: 0, projectRoundsUsed };
  }

  while (true) {
    current = await generateOrRevise(current, pendingFindings, revisionsUsed);
    const review = await reviewStageArtifact(
      current,
      stageId,
      resolveEpisode(current),
      options?.semanticReviewer
    );
    const criticals = review.findings.filter((f) => f.severity === 'critical');
    const elapsedMs = Math.max(0, nowFn() - startedAt);
    const logTime = new Date(nowFn()).toISOString();

    if (review.droppedWithoutFieldCount > 0 || review.downgradedCriticalCount > 0) {
      current = {
        ...current,
        activityLog: [
          {
            id: `act-rev-norm-${nowFn().toString(36)}-${revisionsUsed}`,
            timestamp: logTime,
            actor: '阶段审查器',
            category: 'qa' as const,
            summary: `阶段「${stageId}」审查归一化：丢弃无字段 findings ${review.droppedWithoutFieldCount} 条，降级无修复建议 critical ${review.downgradedCriticalCount} 条`,
          },
          ...current.activityLog,
        ].slice(0, 40),
      };
    }

    if (criticals.length === 0) {
      const settleStatus =
        stageDef.checkpointPolicy === 'gated' && !options?.humanApproved ? 'needs_revision' : 'completed';
      current = {
        ...current,
        stageReviewFindings: review.findings.length > 0 ? review.findings : undefined,
      };
      current = writeCheckpoint(current, {
        stageId,
        episodeId: options?.episodeId,
        status: settleStatus,
        completedUnits: [stageId],
        humanApproved: Boolean(options?.humanApproved),
        notes: `review_rounds:${revisionsUsed};elapsed_ms:${elapsedMs}`,
      });
      return { project: current, escalated: false, revisionsUsed, projectRoundsUsed };
    }

    const hitStageLimit = revisionsUsed >= MAX_STAGE_REVIEW_ROUNDS;
    const hitBudgetLimit = projectRoundsUsed >= budget;
    const hitWallLimit = elapsedMs >= wallLimitMs;

    if (hitStageLimit || hitBudgetLimit || hitWallLimit) {
      const reason = hitStageLimit
        ? `单阶段送回修订已达上限（${MAX_STAGE_REVIEW_ROUNDS} 次）`
        : hitBudgetLimit
        ? `项目审查预算已耗尽（${budget} 轮）`
        : `单阶段审查耗时超限（${Math.round(elapsedMs / 60_000)} 分钟）`;
      current = {
        ...current,
        stageReviewFindings: review.findings,
        activityLog: [
          {
            id: `act-rev-esc-${nowFn().toString(36)}`,
            timestamp: logTime,
            actor: '阶段审查器',
            category: 'qa' as const,
            summary: `阶段「${stageId}」升级人工裁决：${reason}（已修订 ${revisionsUsed} 次，耗时 ${Math.round(elapsedMs / 1000)}s，剩余 critical ${criticals.length} 条）`,
          },
          ...current.activityLog,
        ].slice(0, 40),
      };
      current = writeCheckpoint(current, {
        stageId,
        episodeId: options?.episodeId,
        status: 'needs_revision',
        completedUnits: [],
        humanApproved: false,
        notes: `escalated:${reason};review_rounds:${revisionsUsed};elapsed_ms:${elapsedMs}`,
      });
      return { project: current, escalated: true, revisionsUsed, projectRoundsUsed };
    }

    revisionsUsed += 1;
    projectRoundsUsed += 1;
    pendingFindings = criticals;
    current = {
      ...current,
      activityLog: [
        {
          id: `act-rev-sendback-${nowFn().toString(36)}-${revisionsUsed}`,
          timestamp: logTime,
          actor: '阶段审查器',
          category: 'qa' as const,
          summary: `阶段「${stageId}」第 ${revisionsUsed}/${MAX_STAGE_REVIEW_ROUNDS} 次送回修订（critical ${criticals.length} 条，项目累计 ${projectRoundsUsed}/${budget} 轮）`,
        },
        ...current.activityLog,
      ].slice(0, 40),
    };
    current = writeCheckpoint(current, {
      stageId,
      episodeId: options?.episodeId,
      status: 'needs_revision',
      completedUnits: [],
      humanApproved: false,
      notes: `review_rounds:${revisionsUsed}`,
    });
  }
}
