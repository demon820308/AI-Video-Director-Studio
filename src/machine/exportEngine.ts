import type {
  Asset,
  Episode,
  Project,
  PromptVersion,
  Scene,
  Shot,
  SkillCartridge,
} from '../types/studio';
import { REGISTERED_CARTRIDGES, getCartridgeById } from '../packages/cartridgeRegistry';
import {
  compileShotPrompt,
  computeClipDeliveryGroups,
  getActivePromptVersion,
  getProviderAdapter,
} from './compileEngine';
import { evaluateGreenlightGate } from './greenlightGate';
import { runGovernanceQA } from './governanceEngine';
import { assembleContinuitySheet } from './memoryEngine';
import { buildToneProposalsFromRouting, synthesizeRoutingSheet } from './routingEngine';

/**
 * Clean Downstream Production Delivery Package Export (PRD v1.1 Section 1.3 & 9.2).
 * Rules:
 * - Zero internal planning jargon (no PRD/Skill/Cartridge/Redline internal markers).
 * - Prompt text matches active PromptVersion verbatim.
 * - Carries explicit per-shot adapter warnings.
 * - Explicitly displays dailies review status, including "未审片（无回流毛片）" when no take exists.
 */
export function exportProductionPackageMarkdown(
  project: Project,
  cartridge: SkillCartridge | null,
  providerId: string,
  targetEpisodeId?: string
): string {
  const adapter = getProviderAdapter(providerId);
  const episodesToExport = targetEpisodeId
    ? project.episodes.filter((ep) => ep.id === targetEpisodeId)
    : project.episodes;
  const gate = evaluateGreenlightGate(project);

  const lines: string[] = [];
  lines.push(`# ${project.title} · 影视制作交付包`);
  if (project.englishTitle) {
    lines.push(`> ${project.englishTitle}`);
  }
  lines.push('');
  lines.push('## 一、项目交付规格');
  lines.push(`- **画幅比例**：${project.aspectRatio}`);
  lines.push(`- **目标时长**：${project.targetDurationSec} 秒`);
  lines.push(`- **导出目标通道**：${adapter.config.name}（${adapter.config.vendor}）`);
  lines.push(`- **定版放行状态**：${gate.passed ? '已全部定版放行' : '筹备项尚未全部定版（仅供审阅）'}`);
  lines.push(`- **导出时间**：${new Date().toISOString()}`);
  lines.push('');

  lines.push('## 二、视觉宪法与摄影规范');
  lines.push(`- **核心主题**：${project.visualConstitution.coreTheme}`);
  lines.push(`- **影调与节奏**：${project.visualConstitution.toneAndPacing}`);
  lines.push(`- **视觉语法**：${project.visualConstitution.visualGrammar}`);
  lines.push(`- **色彩脚本**：${project.visualConstitution.colorScript}`);
  lines.push(
    `- **光学档位**：光比 ${project.visualConstitution.lightingRatio} · 色温 ${project.visualConstitution.colorTempSpec} · 焦段 ${project.visualConstitution.focalLengthSpec}`
  );
  lines.push(`- **灯光执行规范**：${project.visualConstitution.lightingRules}`);
  lines.push(`- **摄影机运动规范**：${project.visualConstitution.cameraRules}`);
  lines.push(`- **全片连续性规范**：${project.visualConstitution.continuityRules}`);
  if (project.routingSheet.activeVetoes.length > 0) {
    lines.push(`- **全局否决约束**：${project.routingSheet.activeVetoes.join('；')}`);
  }
  lines.push('');

  lines.push('## 三、锁定视觉资产表');
  for (const asset of project.assets) {
    lines.push(`### ${asset.code} · ${asset.name}（${asset.status} · v${asset.version}）`);
    lines.push(`- **简介**：${asset.summary}`);
    lines.push(`- **参考权威**：${asset.referenceAuthority || '尚未指定参考权威'}`);
    for (const [k, v] of Object.entries(asset.attributes)) {
      if (v?.trim()) lines.push(`- **${k}**：${v}`);
    }
    lines.push('');
  }

  for (const ep of episodesToExport) {
    lines.push(`---`);
    lines.push(`## 四、分集交付：${ep.id} · ${ep.title}`);
    const totalEpSec = ep.shots.reduce((sum, s) => sum + s.durationSec, 0);
    lines.push(`- **场次数 / 镜头数 / 累计时长**：${ep.scenes.length} 场 · ${ep.shots.length} 镜 · ${totalEpSec} 秒`);

    // Render any populated episode extension fields cleanly by human label
    for (const field of (cartridge?.schema.fields ?? []).filter((f) => f.level === 'episode')) {
      const val = ep.typeExtensions?.[field.key];
      if (val?.trim()) {
        lines.push(`- **${field.label}**：${val}`);
      }
    }
    lines.push('');

    // Delivery CLIP groups
    const clipGroups = computeClipDeliveryGroups(
      ep.shots,
      Math.min(cartridge?.budget.defaultClipMaxSec ?? 10, adapter.config.maxDurationSec)
    );
    lines.push('### 交付片段分组（CLIP）');
    for (const grp of clipGroups) {
      lines.push(
        `- **${grp.groupId}**（${grp.totalDurationSec}s）：${grp.shotCodes.join(' → ')} — ${grp.reason}`
      );
    }
    lines.push('');

    // Scenes
    lines.push('### 场次表');
    for (const sc of [...ep.scenes].sort((a, b) => a.order - b.order)) {
      lines.push(
        `- **${sc.id} ${sc.title}**（${sc.intExt} · ${sc.timeOfDay} · ${sc.weather}）：${sc.dramaticGoal}`
      );
      lines.push(`  - 光线执行：${sc.lightingNote}`);
      lines.push(`  - 空间布局：${sc.spatialLayout}`);
      if (sc.declaredVariation?.trim()) {
        lines.push(`  - 场级变奏说明：${sc.declaredVariation}`);
      }
    }
    lines.push('');

    // Shots + verbatim Active Prompt + Adapter Output + Warnings + Dailies Status
    lines.push('### 分镜契约与生效提示词');
    const sortedShots = [...ep.shots].sort((a, b) => a.order - b.order);
    for (const shot of sortedShots) {
      const activePv = getActivePromptVersion(shot);
      const takes = ep.takes
        .filter((t) => t.shotId === shot.id)
        .sort((a, b) => b.takeNumber - a.takeNumber);
      const latestTake = takes[0];

      const dailiesLabel = !latestTake
        ? '未审片（无回流毛片）'
        : latestTake.reviewStatus === 'approved'
        ? `审片通过（Take #${latestTake.takeNumber}）`
        : latestTake.reviewStatus === 'rejected'
        ? `审片打回重拍（Take #${latestTake.takeNumber}：${latestTake.rejectionReason || '未达标'}）`
        : `待审片（Take #${latestTake.takeNumber}）`;

      lines.push(`#### ${shot.code} · ${shot.title}（${shot.shotScale} · ${shot.durationSec}s · ${shot.cameraMovement}）`);
      lines.push(
        `- **所属场景 / 叙事组**：${shot.sceneId} / ${shot.narrativeGroupId}${shot.narrativeGroupType ? `（${shot.narrativeGroupType}）` : ''}`
      );
      lines.push(`- **轴线与视线**：${shot.axisSide} · ${shot.eyelineDirection}`);
      lines.push(`- **出入点与剪辑衔接**：入点「${shot.inPoint}」 → 出点「${shot.outPoint}」 · ${shot.editTransition}`);
      lines.push(`- **毛片审片状态**：${dailiesLabel}`);

      if (activePv) {
        const adapted = adapter.adaptPrompt({ project, shot, promptVersion: activePv });
        lines.push(`- **生效提示词版本**：v${activePv.version}（校验哈希 ${activePv.sourceHash}${activePv.isManualOverride ? ' · 人工改稿生效' : ''}）`);
        lines.push('');
        lines.push('```text');
        lines.push(activePv.masterPrompt);
        lines.push('```');
        lines.push('');
        lines.push(`- **负面约束**：${activePv.negativeConstraints}`);
        lines.push(`- **连续性锚点**：${activePv.continuityConstraints}`);
        if (adapter.config.id !== 'universal') {
          lines.push(`- **通道适配提示词（${adapter.config.name}）**：`);
          lines.push('```text');
          lines.push(adapted.adaptedPrompt);
          lines.push('```');
        }
        if (adapted.warnings.length > 0) {
          lines.push(`- **通道适配警告（不可忽略）**：`);
          for (const warn of adapted.warnings) {
            lines.push(`  - ⚠ ${warn}`);
          }
        }
      } else {
        lines.push(`- **生效提示词**：尚未编译生成`);
      }
      lines.push('');
    }
  }

  return lines.join('\n');
}

/**
 * PRD v1.3 Section 6.2 Project-Level Complete Delivery Export:
 * Exports Locked Prep Artifacts (Visual Constitution + Assets) + All Episodes' Production Packs + Cross-Episode Memory Summary.
 * Strictly clean downstream copy (zero internal engineering jargon).
 */
export function exportProjectCompletePackageMarkdown(
  project: Project,
  cartridge: SkillCartridge | null,
  providerId: string
): string {
  const baseDoc = exportProductionPackageMarkdown(project, cartridge, providerId);
  const lines: string[] = [baseDoc, '', '---', '## 五、全片跨集连续性记忆总账（场记单汇总）'];

  const activeFacts = project.memory.facts.filter((f) => !f.archived);
  if (activeFacts.length === 0) {
    lines.push('- 暂无已入账跨集连续性事实。');
  } else {
    for (const fact of activeFacts) {
      lines.push(`- **${fact.subjectLabel}**：${fact.content}（出处：${fact.sourceRef}）`);
    }
  }

  if (project.memory.appearances.length > 0) {
    lines.push('');
    lines.push('### 跨集出场与状态演变');
    for (const app of project.memory.appearances) {
      lines.push(`- **${app.episodeId} / ${app.sceneId} · ${app.assetName}**：${app.stateSummary}`);
    }
  }

  if (project.memory.rejections.length > 0) {
    lines.push('');
    lines.push('### 已否决方案留档（避免返工）');
    for (const rej of project.memory.rejections) {
      lines.push(`- **${rej.targetArea}**：已否决「${rej.rejectedOption}」——理由：${rej.reason}`);
    }
  }

  return lines.join('\n');
}

export function exportProjectJSON(project: Project): string {
  return JSON.stringify(project, null, 2);
}

/**
 * Parses and migrates v1.1 or legacy v1.0 flat Project JSON into a valid v1.1 Project (PRD 8.1 / 9.2).
 */
export function parseAndMigrateProjectJSON(rawJson: string): {
  project: Project;
  migratedFromLegacy: boolean;
} {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawJson) as Record<string, unknown>;
  } catch {
    throw new Error('JSON 格式解析失败，请确认导入文件为有效的项目 JSON。');
  }

  if (!parsed || typeof parsed !== 'object' || typeof parsed.title !== 'string') {
    throw new Error('导入的项目数据缺少必填字段 title。');
  }

  const defaultCartridge = REGISTERED_CARTRIDGES[0];

  // Already v1.1 schema
  if (parsed.schemaVersion === '1.1' && Array.isArray(parsed.episodes)) {
    const rawProj = parsed as unknown as Project;
    const isBare = rawProj.cartridgeId === null;
    const resolvedCart = isBare
      ? null
      : rawProj.pinnedCartridgeSnapshot ??
        getCartridgeById(rawProj.cartridgeId || defaultCartridge.manifest.id);
    const hydrated: Project = {
      ...rawProj,
      cartridgeVersion: isBare
        ? null
        : rawProj.cartridgeVersion ?? resolvedCart?.manifest.version ?? '1.0.0',
      pinnedCartridgeSnapshot: isBare
        ? undefined
        : rawProj.pinnedCartridgeSnapshot ??
          (resolvedCart ? JSON.parse(JSON.stringify(resolvedCart)) : undefined),
    };
    return {
      project: {
        ...hydrated,
        qaIssues: runGovernanceQA(hydrated, resolvedCart),
      },
      migratedFromLegacy: false,
    };
  }

  // Legacy v1.0 migration path (flat scenes/shots/bible -> Episode EP-01 + VisualConstitution + Memory)
  const now = new Date().toISOString();
  const cartridge = defaultCartridge;
  const legacyBible = (parsed.bible as Record<string, unknown>) || {};
  const legacyAssets = Array.isArray(parsed.assets) ? (parsed.assets as Record<string, unknown>[]) : [];
  const legacyScenes = Array.isArray(parsed.scenes) ? (parsed.scenes as Record<string, unknown>[]) : [];
  const legacyShots = Array.isArray(parsed.shots) ? (parsed.shots as Record<string, unknown>[]) : [];

  const routingTags = {
    genrePrimary: cartridge.routing.genreDim[0].value,
    emotionPrimary: cartridge.routing.emotionDim[0].value,
    formatPrimary: cartridge.routing.formatDim[0].value,
    constraintTags: [cartridge.routing.constraintDim[0].value],
    confidence: 'high' as const,
    userConfirmed: true,
  };
  const routingSheet = synthesizeRoutingSheet(routingTags, cartridge);
  const targetDurationSec =
    typeof parsed.targetDurationSec === 'number' ? parsed.targetDurationSec : 150;
  const toneOptions = buildToneProposalsFromRouting(routingSheet, cartridge, targetDurationSec);

  const migratedAssets: Asset[] = legacyAssets.map((a, idx) => ({
    id: String(a.id || `asset-mig-${idx + 1}`),
    code: String(a.code || `AST-${idx + 1}`),
    name: String(a.name || `迁移资产 ${idx + 1}`),
    type: (a.type as Asset['type']) || 'prop',
    version: typeof a.version === 'number' ? a.version : 1,
    status: (a.status as Asset['status']) || '草稿',
    referenceAuthority:
      typeof a.referenceImageUrl === 'string' && a.referenceImageUrl
        ? `迁移参考图（${String(a.code || a.name)}）`
        : '',
    humanConfirmed: a.status === '已定版',
    tags: Array.isArray(a.tags) ? (a.tags as string[]) : [],
    summary: String(a.summary || ''),
    attributes:
      a.attributes && typeof a.attributes === 'object'
        ? (a.attributes as Record<string, string>)
        : {},
    referenceImageUrl: typeof a.referenceImageUrl === 'string' ? a.referenceImageUrl : undefined,
    attachments: Array.isArray(a.attachments) ? (a.attachments as Asset['attachments']) : [],
    updatedAt: String(a.updatedAt || now),
  }));

  const migratedScenes: Scene[] = legacyScenes.map((sc, idx) => ({
    id: String(sc.id || `SC-${String(idx + 1).padStart(2, '0')}`),
    order: typeof sc.order === 'number' ? sc.order : idx + 1,
    title: String(sc.title || `场次 ${idx + 1}`),
    locationAssetId: String(sc.locationAssetId || ''),
    intExt: (sc.intExt as Scene['intExt']) || '内景',
    timeOfDay: String(sc.timeOfDay || '夜'),
    weather: String(sc.weather || '晴'),
    lightingNote: String(sc.lightingNote || ''),
    dramaticGoal: String(sc.dramaticGoal || ''),
    spatialLayout: String(sc.spatialLayout || ''),
    scriptSegment: String(sc.scriptSegment || ''),
    referencedAssetIds: Array.isArray(sc.referencedAssetIds)
      ? (sc.referencedAssetIds as string[])
      : [],
  }));

  const migratedShots: Shot[] = legacyShots.map((sh, idx) => {
    const rawPvs = Array.isArray(sh.promptVersions)
      ? (sh.promptVersions as Record<string, unknown>[])
      : [];
    const promptVersions: PromptVersion[] = rawPvs.map((pv, pIdx) => ({
      id: String(pv.id || `pv-mig-${idx}-${pIdx + 1}`),
      version: typeof pv.version === 'number' ? pv.version : pIdx + 1,
      createdAt: String(pv.createdAt || now),
      author: String(pv.author || 'v1.0 迁移'),
      note: String(pv.note || '从 v1.0 项目迁移'),
      sourceHash: String(pv.sourceHash || 'LEGACY_V1'),
      isManualOverride: Boolean(pv.isManualOverride),
      masterPrompt: String(pv.masterPrompt || ''),
      negativeConstraints: String(pv.negativeConstraints || ''),
      continuityConstraints: String(pv.continuityConstraints || ''),
    }));

    return {
      id: String(sh.id || `shot-mig-${idx + 1}`),
      code: String(sh.code || `S01-SH${String(idx + 1).padStart(2, '0')}`),
      sceneId: String(sh.sceneId || migratedScenes[0]?.id || 'SC-01'),
      order: typeof sh.order === 'number' ? sh.order : idx + 1,
      title: String(sh.title || `镜头 ${idx + 1}`),
      narrativeGroupId: `NG-${String(sh.sceneId || 'SC-01')}`,
      narrativePurpose: String(sh.narrativePurpose || ''),
      shotScale: (sh.shotScale as Shot['shotScale']) || 'MS',
      cameraPosition: String(sh.cameraPosition || '标准机位'),
      cameraAngle: String(sh.cameraAngle || '平视'),
      cameraMovement: (sh.cameraMovement as Shot['cameraMovement']) || '固定机位',
      composition: String(sh.composition || ''),
      subjectPlacement: String(sh.subjectPlacement || ''),
      action: String(sh.action || ''),
      performance: String(sh.performance || ''),
      emotion: String(sh.emotion || ''),
      spatialRelation: String(sh.spatialRelation || ''),
      axisSide: (sh.axisSide as Shot['axisSide']) || 'A侧（标准轴线内）',
      eyelineDirection: (sh.eyelineDirection as Shot['eyelineDirection']) || '向画面右侧',
      lighting: String(sh.lighting || ''),
      colorPalette: String(sh.colorPalette || ''),
      visualStyle: String(sh.visualStyle || ''),
      inPoint: String(sh.inPoint || ''),
      outPoint: String(sh.outPoint || ''),
      durationSec: typeof sh.durationSec === 'number' ? sh.durationSec : 4,
      editTransition: String(sh.editTransition || '硬切'),
      continuityNotes: String(sh.continuityNotes || ''),
      linkedAssetIds: Array.isArray(sh.linkedAssetIds) ? (sh.linkedAssetIds as string[]) : [],
      status: (sh.status as Shot['status']) || '规划中',
      blocking:
        sh.blocking && typeof sh.blocking === 'object'
          ? (sh.blocking as Shot['blocking'])
          : { cameraX: 50, cameraY: 75, subjectX: 50, subjectY: 38, axisAngleDeg: 0 },
      promptVersions,
      activePromptVersion:
        typeof sh.activePromptVersion === 'number' ? sh.activePromptVersion : promptVersions[0]?.version || 1,
    };
  });

  const ep1: Episode = {
    id: 'EP-01',
    order: 1,
    title: '第 1 集（v1.0 迁移）',
    inputScript: String(parsed.synopsis || ''),
    castAssetIds: migratedAssets
      .filter((a) => a.type === 'character' || a.type === 'prop')
      .map((a) => a.id),
    castConfirmed: true,
    scenes: migratedScenes,
    shots: migratedShots,
    takes: [],
    stageRevisions: {},
    settled: false,
    typeExtensions: {},
  };

  const legacyStory = (parsed.story as Project['story']) || {
    logline: String(parsed.synopsis || ''),
    synopsis: String(parsed.synopsis || ''),
    themeStatement: String(legacyBible.coreTheme || ''),
    beats: [],
  };

  const migratedProject: Project = {
    id: String(parsed.id || `proj-mig-${Date.now().toString(36)}`),
    schemaVersion: '1.1',
    cartridgeId: cartridge.manifest.id,
    cartridgeVersion: cartridge.manifest.version,
    pinnedCartridgeSnapshot: JSON.parse(JSON.stringify(cartridge)),
    title: String(parsed.title),
    englishTitle: String(parsed.englishTitle || ''),
    synopsis: String(parsed.synopsis || ''),
    targetDurationSec,
    aspectRatio: (parsed.aspectRatio as Project['aspectRatio']) || '16:9',
    status: '待过开机门',
    currentStage: 'greenlight_gate',
    activeEpisodeId: 'EP-01',
    createdAt: String(parsed.createdAt || now),
    updatedAt: now,
    routingTags,
    routingSheet,
    toneOptions,
    selectedToneId: toneOptions[0].id,
    selectedToneLocked: false,
    visualConstitution: {
      coreTheme: String(legacyBible.coreTheme || ''),
      toneAndPacing: String(legacyBible.toneAndPacing || ''),
      visualGrammar: String(legacyBible.visualStyle || ''),
      colorScript: String(legacyBible.colorPalette || '冷暖克制电影级影调'),
      lightingRatio: '4:1',
      colorTempSpec: '3200K / 5600K',
      focalLengthSpec: '35mm / 50mm',
      lightingRules: String(legacyBible.lightingRules || ''),
      cameraRules: String(legacyBible.cameraRules || ''),
      continuityRules: String(legacyBible.continuityRules || ''),
      locked: false,
      keyDecisions: Array.isArray(legacyBible.keyDecisions)
        ? (legacyBible.keyDecisions as Project['visualConstitution']['keyDecisions'])
        : [],
    },
    characterProfiles: [],
    assets: migratedAssets,
    story: legacyStory,
    memory: {
      facts: [],
      appearances: [],
      rejections: [],
      pendingProposals: [],
    },
    unfreezeRecords: [],
    checkpoints: [],
    checkpointHistory: [],
    typeExtensions: {},
    episodes: [ep1],
    qaIssues: [],
    skillHistory: [],
    mockJobs: [],
    activityLog: [
      {
        id: `act-mig-${Date.now().toString(36)}`,
        timestamp: now,
        actor: '数据迁移器',
        category: 'project',
        summary: '已将旧版 v1.0 项目无损升级至 v1.1 分集与卡带架构，待补齐定版门校验。',
      },
    ],
  };

  // Re-evaluate continuity sheet & ensure shots with no prompt get a deterministic initial compile
  migratedProject.episodes[0].continuitySheet = assembleContinuitySheet(migratedProject, 'EP-01');
  migratedProject.episodes[0].shots = migratedProject.episodes[0].shots.map((sh) => {
    if (sh.promptVersions.length > 0) return sh;
    const compiled = compileShotPrompt(migratedProject, migratedProject.episodes[0], sh, cartridge);
    return {
      ...sh,
      activePromptVersion: 1,
      promptVersions: [
        {
          id: `pv-${sh.id}-v1`,
          version: 1,
          createdAt: now,
          author: '确定性编译器（迁移初始化）',
          note: '迁移后自动补齐初始编译版本',
          sourceHash: compiled.sourceHash,
          isManualOverride: false,
          masterPrompt: compiled.masterPrompt,
          negativeConstraints: compiled.negativeConstraints,
          continuityConstraints: compiled.continuityConstraints,
        },
      ],
    };
  });

  migratedProject.qaIssues = runGovernanceQA(migratedProject, cartridge);
  return { project: migratedProject, migratedFromLegacy: true };
}
