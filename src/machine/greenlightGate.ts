import type { Project, RoutingTags, SkillCartridge, UnfreezeRecord } from '../types/studio';
import { evaluateAssetImageLockGate } from './assetVisionEngine';
import { buildToneProposalsFromRouting, synthesizeRoutingSheet } from './routingEngine';

export interface WritersRoomCheckItem {
  key:
    | 'literary_script'
    | 'theme_clarity'
    | 'imagery_coherence'
    | 'character_taste_and_baseline'
    | 'white_space_list'
    | 'adaptation_rationale';
  label: string;
  passed: boolean;
  detail: string;
}

export interface WritersRoomEvaluation {
  passed: boolean;
  checks: WritersRoomCheckItem[];
  blockers: string[];
}

/**
 * Writers' Room Taste Gate (Batch 1: W1–W4 & P1).
 * Blocks progression when theme clarity, coherent imagery, character useless detail + performance baseline,
 * deliberate white-space omissions, or theme-justified adaptation logs fail.
 */
export function evaluateWritersRoomGate(project: Project): WritersRoomEvaluation {
  const literaryReady = Boolean(project.story.literaryScript?.trim());

  const themeText = (
    project.story.themeOneLiner ||
    project.visualConstitution.coreTheme ||
    project.story.themeStatement ||
    ''
  ).trim();
  const themeConcise = Boolean(themeText) && themeText.length <= 120;

  const imagery = project.story.imagerySystem;
  const motifs = (imagery?.coreMotifs ?? []).map((m) => m.trim()).filter(Boolean);
  const imageryReady =
    Boolean(imagery?.systemName?.trim()) &&
    motifs.length >= 1 &&
    Boolean(imagery?.conflictFreeNote?.trim());

  const hasCharacterAssets = project.assets.some((a) => a.type === 'character');
  const profiles = project.characterProfiles ?? [];
  const profileIssues: string[] = [];
  if (hasCharacterAssets && profiles.length === 0) {
    profileIssues.push('存在人物资产但缺少人物小传（W4）');
  }
  for (const cp of profiles) {
    if (!cp.uselessDetail?.trim()) {
      profileIssues.push(`角色「${cp.name}」缺少与剧情无关的无用细节（W3③/W4）`);
    }
    const pb = cp.performanceBaseline;
    const missingPb: string[] = [];
    if (!pb?.rhythm?.trim()) missingPb.push('节奏');
    if (!pb?.voiceTexture?.trim()) missingPb.push('声线质地');
    if (!pb?.habitualAction?.trim()) missingPb.push('习惯动作');
    if (!pb?.emotionExternalization?.trim()) missingPb.push('情绪外化方式');
    if (missingPb.length > 0) {
      profileIssues.push(`角色「${cp.name}」表演基线缺项（${missingPb.join('、')}）（P1）`);
    }
  }
  const characterTasteReady = profileIssues.length === 0;

  const validWhiteSpaces = (project.story.whiteSpaceList ?? []).filter(
    (w) => w.item.trim() && w.deliberateReason.trim()
  );
  const whiteSpaceReady = validWhiteSpaces.length >= 1;

  const unjustifiedChanges = (project.story.adaptationLog ?? []).filter(
    (entry) => !entry.themeRationale?.trim()
  );
  const adaptationReady = unjustifiedChanges.length === 0;

  const checks: WritersRoomCheckItem[] = [
    {
      key: 'literary_script',
      label: 'W1 文学剧本定版稿',
      passed: literaryReady,
      detail: literaryReady
        ? `已定稿（${project.story.literaryScript!.trim().length} 字）`
        : '缺少编剧部文学剧本定版稿（story.literaryScript）',
    },
    {
      key: 'theme_clarity',
      label: 'W3① 主题一句话说清',
      passed: themeConcise,
      detail: !themeText
        ? '主题尚未填写，请用一句话说清本片主题'
        : themeText.length > 120
        ? `当前主题过长（${themeText.length} 字），须收敛为不超过 120 字的一句话`
        : `主题清晰：「${themeText}」`,
    },
    {
      key: 'imagery_coherence',
      label: 'W3② 意象单一体系不打架',
      passed: imageryReady,
      detail: imageryReady
        ? `体系「${imagery!.systemName.trim()}」（${motifs.join(' / ')}）`
        : '须声明单一核心意象体系名称、至少 1 项核心意象及体系自洽说明',
    },
    {
      key: 'character_taste_and_baseline',
      label: 'W3③/W4/P1 人物无用细节与表演基线',
      passed: characterTasteReady,
      detail: characterTasteReady
        ? profiles.length > 0
          ? `全部 ${profiles.length} 位主要角色均已具备无用细节与四维表演基线`
          : '当前无人物角色小传需求'
        : profileIssues.join('；'),
    },
    {
      key: 'white_space_list',
      label: 'W3④ 留白清单（本可解释、决定不解释）',
      passed: whiteSpaceReady,
      detail: whiteSpaceReady
        ? `已登记 ${validWhiteSpaces.length} 项刻意留白`
        : '留白清单为空：至少须登记 1 处“本可解释、决定不解释”的留白',
    },
    {
      key: 'adaptation_rationale',
      label: 'W2 编剧增删改写主题理由',
      passed: adaptationReady,
      detail: adaptationReady
        ? (project.story.adaptationLog?.length ?? 0) > 0
          ? `全部 ${project.story.adaptationLog!.length} 处增删改写均已绑定主题理由`
          : '无未解释的增删条目'
        : unjustifiedChanges
            .map((c) => `增删「${c.target || c.detail || '未命名'}」缺少指向主题的理由`)
            .join('；'),
    },
  ];

  const blockers = checks.filter((c) => !c.passed).map((c) => `${c.label}：${c.detail}`);
  return {
    passed: blockers.length === 0,
    checks,
    blockers,
  };
}

export interface GreenlightCheckItem {
  key:
    | 'cartridge_pinned'
    | 'writers_room_taste'
    | 'visual_constitution'
    | 'primary_subjects'
    | 'core_locations'
    | 'tone_and_routing';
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
 * Unified Greenlight Gate Evaluator (PRD v1.3 Section 3.4 & 6.1 + Batch 1 Writers' Room Gate).
 * Bare-machine projects (cartridgeId === null) cannot pass routing/tone or Greenlight Gate until a cartridge is inserted.
 */
export function evaluateGreenlightGate(project: Project): GreenlightEvaluation {
  const cartridgePinned = Boolean(project.cartridgeId && project.cartridgeVersion);
  const writersRoom = evaluateWritersRoomGate(project);

  const globalLocks = project.visualConstitution.globalLocks;
  const globalLocksValid =
    !globalLocks ||
    (Boolean(globalLocks.musicDefaultCue?.trim()) &&
      Boolean(globalLocks.lightingBaseline?.trim()) &&
      Array.isArray(globalLocks.colorTempQuota) &&
      globalLocks.colorTempQuota.length > 0);

  const constitutionReady =
    project.visualConstitution.locked &&
    Boolean(project.visualConstitution.colorScript.trim()) &&
    Boolean(project.visualConstitution.lightingRatio.trim()) &&
    Boolean(project.visualConstitution.colorTempSpec.trim()) &&
    globalLocksValid;

  const subjectAssets = project.assets.filter(
    (a) => a.type === 'character' || a.type === 'prop'
  );
  const isAssetFullyLocked = (a: Project['assets'][number]) =>
    a.status === '已定版' && a.humanConfirmed && evaluateAssetImageLockGate(a).passed;
  const lockedSubjects = subjectAssets.filter(isAssetFullyLocked);
  const characterAssets = project.assets.filter((a) => a.type === 'character');
  const failedSubjectGateDetails = subjectAssets
    .filter((a) => a.type === 'character' || a.status === '已定版')
    .map((a) => ({ asset: a, gate: evaluateAssetImageLockGate(a) }))
    .filter(({ asset, gate }) => asset.status !== '已定版' || !asset.humanConfirmed || !gate.passed)
    .slice(0, 2)
    .map(({ asset, gate }) =>
      gate.blockers.length > 0
        ? `${asset.code}（${gate.blockers[0]}）`
        : `${asset.code}（尚未人工定版）`
    );
  const primarySubjectsReady =
    subjectAssets.length > 0 &&
    lockedSubjects.length > 0 &&
    characterAssets.every(isAssetFullyLocked);

  const locationAssets = project.assets.filter((a) => a.type === 'location');
  const lockedLocations = locationAssets.filter(isAssetFullyLocked);
  const failedLocationDetails = locationAssets
    .map((a) => ({ asset: a, gate: evaluateAssetImageLockGate(a) }))
    .filter(({ asset, gate }) => asset.status !== '已定版' || !asset.humanConfirmed || !gate.passed)
    .slice(0, 2)
    .map(({ asset, gate }) =>
      gate.blockers.length > 0
        ? `${asset.code}（${gate.blockers[0]}）`
        : `${asset.code}（尚未人工定版）`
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
      key: 'writers_room_taste',
      label: '0b. 编剧部品味定版门（W1–W4/P1）',
      passed: writersRoom.passed,
      detail: writersRoom.passed
        ? '编剧定版稿、一句话主题、单一意象体系、留白清单与人物表演基线已全绿'
        : writersRoom.blockers.join(' | '),
    },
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
      label: '2. 主要人物 / 主体资产图定版门（A1/A2）',
      passed: primarySubjectsReady,
      detail: primarySubjectsReady
        ? `已定版 ${lockedSubjects.length} 项主体资产（均已过图定版门并具备视觉事实表）`
        : subjectAssets.length === 0
        ? '尚未建档主要人物或核心主体资产'
        : `未过图定版门：${failedSubjectGateDetails.join('；') || '存在未定版、未人工确认或未过图实对账的主体资产'}`,
    },
    {
      key: 'core_locations',
      label: '3. 核心复现场景图与平面定版（A1/A5）',
      passed: coreLocationsReady,
      detail: coreLocationsReady
        ? `全部 ${lockedLocations.length} 项场景资产已定版并锁定平面基准与视觉事实表`
        : locationAssets.length === 0
        ? '尚未建档核心取景地/场景资产'
        : `已定版 ${lockedLocations.length} / ${locationAssets.length} 项场景资产：${failedLocationDetails.join('；')}`,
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
