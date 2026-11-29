import type { Project, RoutingTags, SkillCartridge, UnfreezeRecord } from '../types/studio';
import { buildToneProposalsFromRouting, synthesizeRoutingSheet } from './routingEngine';

export interface GreenlightCheckItem {
  key: 'cartridge_pinned' | 'visual_constitution' | 'primary_subjects' | 'core_locations' | 'tone_and_routing';
  label: string;
  passed: boolean;
  detail: string;
}

export interface GreenlightEvaluation {
  passed: boolean;
  checks: GreenlightCheckItem[];
  blockers: string[];
}

/**
 * Unified Greenlight Gate Evaluator (PRD v1.3 Section 3.4 & 6.1).
 * Bare-machine projects (cartridgeId === null) cannot pass routing/tone or Greenlight Gate until a cartridge is inserted.
 */
export function evaluateGreenlightGate(project: Project): GreenlightEvaluation {
  const cartridgePinned = Boolean(project.cartridgeId && project.cartridgeVersion);

  const constitutionReady =
    project.visualConstitution.locked &&
    Boolean(project.visualConstitution.colorScript.trim()) &&
    Boolean(project.visualConstitution.lightingRatio.trim()) &&
    Boolean(project.visualConstitution.colorTempSpec.trim());

  const subjectAssets = project.assets.filter(
    (a) => a.type === 'character' || a.type === 'prop'
  );
  const lockedSubjects = subjectAssets.filter(
    (a) => a.status === '已定版' && a.humanConfirmed && Boolean(a.referenceAuthority.trim())
  );
  const primarySubjectsReady =
    subjectAssets.length > 0 &&
    lockedSubjects.length > 0 &&
    project.assets
      .filter((a) => a.type === 'character')
      .every((a) => a.status === '已定版' && a.humanConfirmed && Boolean(a.referenceAuthority.trim()));

  const locationAssets = project.assets.filter((a) => a.type === 'location');
  const lockedLocations = locationAssets.filter(
    (a) => a.status === '已定版' && a.humanConfirmed && Boolean(a.referenceAuthority.trim())
  );
  const coreLocationsReady =
    locationAssets.length > 0 && lockedLocations.length === locationAssets.length;

  const toneReady =
    cartridgePinned &&
    project.selectedToneLocked &&
    Boolean(project.selectedToneId) &&
    (project.routingTags.confidence === 'high' || project.routingTags.userConfirmed);

  const checks: GreenlightCheckItem[] = [
    ...(cartridgePinned
      ? []
      : [
          {
            key: 'cartridge_pinned' as const,
            label: '0. 收纳包插带定版',
            passed: false,
            detail: '当前为裸机立项（未插带），须先从收纳包插入已发布卡带并钉死版本号才可路由定调',
          },
        ]),
    {
      key: 'visual_constitution',
      label: '1. 视觉宪法定稿',
      passed: constitutionReady,
      detail: constitutionReady
        ? `已锁定（光比 ${project.visualConstitution.lightingRatio} · 色温 ${project.visualConstitution.colorTempSpec}）`
        : '需补全色板/光比/色温档位并由人工点击定稿锁定',
    },
    {
      key: 'primary_subjects',
      label: '2. 主要人物 / 主体资产定版',
      passed: primarySubjectsReady,
      detail: primarySubjectsReady
        ? `已定版 ${lockedSubjects.length} 项主体资产且均已指定参考权威`
        : subjectAssets.length === 0
        ? '尚未建档主要人物或核心主体资产'
        : '存在未定版、未人工确认或未指定参考权威的人物/主体资产',
    },
    {
      key: 'core_locations',
      label: '3. 核心复现场景定版',
      passed: coreLocationsReady,
      detail: coreLocationsReady
        ? `全部 ${lockedLocations.length} 项场景资产已定版并指定参考权威`
        : locationAssets.length === 0
        ? '尚未建档核心取景地/场景资产'
        : `已定版 ${lockedLocations.length} / ${locationAssets.length} 项场景资产（须全定版且指定参考权威）`,
    },
    {
      key: 'tone_and_routing',
      label: '4. 定调与风格定版',
      passed: toneReady,
      detail: toneReady
        ? '四维路由已裁决，定调基准方向已由人工拍板锁定'
        : !cartridgePinned
        ? '裸机状态下无类型路由倾向表，请先补插卡带'
        : project.routingTags.confidence === 'low' && !project.routingTags.userConfirmed
        ? '四维标签处于低置信度，必须先由人工裁定确认'
        : '尚未选定并锁定最终定调方向',
    },
  ];

  const blockers = checks.filter((c) => !c.passed).map((c) => `${c.label}：${c.detail}`);
  return {
    passed: blockers.length === 0,
    checks,
    blockers,
  };
}

/**
 * Calculates downstream impact scope before unfreezing a locked item or swapping cartridge (PRD 3.3, 3.4 & 5.1).
 */
export function calculateImpactScope(
  project: Project,
  targetType: UnfreezeRecord['targetType'],
  targetId: string
): string[] {
  const impacted: string[] = [];

  if (
    targetType === 'visual_constitution' ||
    targetType === 'tone' ||
    targetType === 'cartridge_swap'
  ) {
    for (const ep of project.episodes) {
      for (const shot of ep.shots) {
        impacted.push(`${ep.id} / ${shot.code}（${shot.title}）`);
      }
    }
    return impacted;
  }

  for (const ep of project.episodes) {
    for (const scene of ep.scenes) {
      if (scene.locationAssetId === targetId || scene.referencedAssetIds.includes(targetId)) {
        impacted.push(`${ep.id} / 场景 ${scene.id}（${scene.title}）`);
      }
    }
    for (const shot of ep.shots) {
      if (shot.linkedAssetIds.includes(targetId)) {
        impacted.push(`${ep.id} / 镜头 ${shot.code}（${shot.title}）`);
      }
    }
  }
  return impacted;
}

/**
 * Executes formal Unfreeze protocol:
 * - Requires non-empty reason
 * - Records append-only UnfreezeRecord
 * - Marks impacted downstream shots stale
 * - Unlocks target for revision (requiring re-lock to pass Greenlight Gate again)
 */
export function unfreezeLockedItem(
  project: Project,
  params: {
    targetType: Exclude<UnfreezeRecord['targetType'], 'cartridge_swap'>;
    targetId: string;
    targetLabel: string;
    reason: string;
  }
): Project {
  const cleanReason = params.reason.trim();
  if (!cleanReason) {
    throw new Error('解冻定版项属于立项级事件，必须填写明确的解冻理由。');
  }

  const now = new Date().toISOString();
  const impactedItems = calculateImpactScope(project, params.targetType, params.targetId);
  const record: UnfreezeRecord = {
    id: `UNF-${Date.now().toString(36).toUpperCase()}`,
    targetType: params.targetType,
    targetId: params.targetId,
    targetLabel: params.targetLabel,
    reason: cleanReason,
    impactedItems,
    unfrozenAt: now,
  };

  let next: Project = {
    ...project,
    status: '待过开机门',
    updatedAt: now,
    unfreezeRecords: [record, ...project.unfreezeRecords],
    activityLog: [
      {
        id: `act-${Date.now().toString(36)}`,
        timestamp: now,
        actor: '创作者（立项级解冻）',
        category: 'gate',
        summary: `解冻「${params.targetLabel}」（理由：${cleanReason}），牵连 ${impactedItems.length} 项下游产物已标过期。`,
      },
      ...project.activityLog,
    ],
  };

  const staleNotice = `上游定版项「${params.targetLabel}」已解冻（${cleanReason}），需待重新定版后复核`;

  if (params.targetType === 'visual_constitution') {
    next = {
      ...next,
      visualConstitution: { ...next.visualConstitution, locked: false },
      episodes: next.episodes.map((ep) => ({
        ...ep,
        shots: ep.shots.map((sh) => ({ ...sh, staleReason: staleNotice })),
      })),
    };
  } else if (params.targetType === 'tone') {
    next = {
      ...next,
      selectedToneLocked: false,
      episodes: next.episodes.map((ep) => ({
        ...ep,
        shots: ep.shots.map((sh) => ({ ...sh, staleReason: staleNotice })),
      })),
    };
  } else if (params.targetType === 'asset') {
    next = {
      ...next,
      assets: next.assets.map((a) =>
        a.id === params.targetId
          ? { ...a, status: '审核中', humanConfirmed: false, staleReason: `已解冻修订：${cleanReason}` }
          : a
      ),
      episodes: next.episodes.map((ep) => ({
        ...ep,
        shots: ep.shots.map((sh) =>
          sh.linkedAssetIds.includes(params.targetId)
            ? { ...sh, staleReason: staleNotice }
            : sh
        ),
      })),
    };
  }

  return next;
}

/**
 * Formal Project-Level Cartridge Insert / Swap Event (PRD v1.3 Section 5.1, 5.7 & 6.1).
 * Same discipline as Unfreeze:
 * - Only published cartridges may be inserted
 * - Requires non-empty reason
 * - Pins immutable cartridge snapshot & exact version
 * - Records append-only audit entry in `unfreezeRecords`
 * - Marks existing downstream shots stale & unlocks tone so user re-confirms under new cartridge
 */
export function insertOrSwapProjectCartridge(
  project: Project,
  nextCartridge: SkillCartridge,
  reason: string
): Project {
  const cleanReason = reason.trim();
  if (!cleanReason) {
    throw new Error('项目中途插带或换带属于立项级事件，必须填写明确理由。');
  }
  if (!nextCartridge.manifest.published) {
    throw new Error('未通过试装与发布的草稿卡带不可插入正式项目，请先在卡带工坊发布定版。');
  }

  const now = new Date().toISOString();
  const prevLabel = project.cartridgeId
    ? `${project.cartridgeId}@v${project.cartridgeVersion ?? '?'}`
    : '裸机（未插带）';
  const nextLabel = `${nextCartridge.manifest.name}@v${nextCartridge.manifest.version}`;
  const impactedItems = calculateImpactScope(project, 'cartridge_swap', nextCartridge.manifest.id);

  const routingTags: RoutingTags = {
    genrePrimary: nextCartridge.routing.genreDim[0]?.value ?? '',
    emotionPrimary: nextCartridge.routing.emotionDim[0]?.value ?? '',
    formatPrimary: nextCartridge.routing.formatDim[0]?.value ?? '',
    constraintTags: nextCartridge.routing.constraintDim[0]
      ? [nextCartridge.routing.constraintDim[0].value]
      : [],
    confidence: 'high',
    userConfirmed: true,
  };
  const routingSheet = synthesizeRoutingSheet(routingTags, nextCartridge);
  const toneOptions = buildToneProposalsFromRouting(
    routingSheet,
    nextCartridge,
    project.targetDurationSec
  );

  const record: UnfreezeRecord = {
    id: `SWAP-${Date.now().toString(36).toUpperCase()}`,
    targetType: 'cartridge_swap',
    targetId: nextCartridge.manifest.id,
    targetLabel: `卡带变更：${prevLabel} → ${nextLabel}`,
    reason: cleanReason,
    impactedItems,
    unfrozenAt: now,
  };

  const staleNotice = `项目已发生立项级卡带变更（${prevLabel} → ${nextLabel}，理由：${cleanReason}），请复核分镜与成词`;
  const snapshot: SkillCartridge = JSON.parse(JSON.stringify(nextCartridge));

  return {
    ...project,
    cartridgeId: nextCartridge.manifest.id,
    cartridgeVersion: nextCartridge.manifest.version,
    pinnedCartridgeSnapshot: snapshot,
    status: '待过开机门',
    currentStage: 'routing',
    routingTags,
    routingSheet,
    toneOptions,
    selectedToneId: toneOptions[0]?.id ?? '',
    selectedToneLocked: false,
    updatedAt: now,
    unfreezeRecords: [record, ...project.unfreezeRecords],
    episodes: project.episodes.map((ep) => ({
      ...ep,
      shots: ep.shots.map((sh) => ({ ...sh, staleReason: staleNotice })),
    })),
    activityLog: [
      {
        id: `act-${Date.now().toString(36)}`,
        timestamp: now,
        actor: '创作者（立项级插带/换带）',
        category: 'gate',
        summary: `已钉死卡带 ${nextLabel}（原：${prevLabel}，理由：${cleanReason}），${impactedItems.length} 个已有镜头已标过期。`,
      },
      ...project.activityLog,
    ],
  };
}
