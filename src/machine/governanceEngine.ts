import type {
  AssetType,
  AxisSide,
  CameraMovement,
  CheckpointRecord,
  Episode,
  EyelineDirection,
  PipelineStageId,
  Project,
  QAIssue,
  Shot,
  ShotScale,
  ShotTake,
  SkillCartridge,
} from '../types/studio';
import { getStageDefinition } from './pipelineManifest';
import {
  AGE_RISK_REGEX,
  DEFENSIVE_BODY_REGEX,
  HOMOGRAPH_RISK_REGEX,
  LIP_PRESS_REGEX,
  NON_DIALOGUE_QUOTE_REGEX,
  compileMinimaxH3Prompt,
  compileShotPrompt,
  computeDeterministicHash,
  deriveNegativeConstraints,
  detectClicheImageryHits,
  getActivePromptVersion,
  isCharacterTurnaroundAssetType,
  isPromptStale,
  resolveGlobalCraftLocks,
  resolveShotFovDeg,
  resolveShotMusicCue,
  validateGlobalCraftLocks,
  validateH3PromptCompliance,
  validateLensGrammar,
  validateShotPerformanceCraft,
} from './compileEngine';
import { evaluateWritersRoomGate } from './greenlightGate';
import {
  evaluateAssetImageLockGate,
  formatLocationSpatialBaseline,
  validateAssetGranularity,
  validateSceneSpatialInheritance,
  verifyDownstreamVisualProvenance,
} from './assetVisionEngine';
import {
  applyStructureLockToEpisode,
  computeLockedEpisodeStructurePlan,
  detectExpositionVetoViolations,
  markStateLineAsDesignWhiteSpace,
  pruneExpositionDialogueInSceneSegment,
  reconcileEpisodeStructureDuration,
  resolveDefaultShotLedgerRefs,
  syncEpisodeStateLedger,
  validateStateLedgerCompliance,
  verifyLiteraryScriptFidelity,
} from './structureEngine';
import { detectStylePlaybookColorConflict } from './stylePlaybooks';

export interface ArtifactValidationError {
  fieldPath: string;
  message: string;
}

const VALID_ASSET_TYPES = new Set<AssetType>(['character', 'location', 'prop', 'wardrobe', 'visual_ref']);
const VALID_SCALES = new Set<ShotScale>(['EWS', 'WS', 'MS', 'MCU', 'CU', 'ECU']);
const VALID_MOVEMENTS = new Set<CameraMovement>([
  '固定机位',
  '缓慢推轨',
  '缓慢拉轨',
  '横摇',
  '纵摇',
  '手持跟拍',
  '侧移跟拍',
  '升降俯拍',
]);
const VALID_AXIS = new Set<AxisSide>(['A侧（标准轴线内）', 'B侧（跨轴反转）', '中性轴线']);
const VALID_EYELINE = new Set<EyelineDirection>([
  '向画面右侧',
  '向画面左侧',
  '直视镜头',
  '向下凝视',
  '向上仰望',
]);
const VALID_INT_EXT = new Set(['内景', '外景', '内外景']);

/**
 * Defense Line 1: Stage Artifact Validation (PRD 3.6).
 * Reports exact field-path errors (schema, enum domains, and cross-entity references);
 * never uses silent fallback normalization to pass broken data.
 */
export function validateStageArtifact(
  project: Project,
  stageId: PipelineStageId,
  episode?: Episode
): ArtifactValidationError[] {
  const errors: ArtifactValidationError[] = [];

  if (stageId === 'project_setup') {
    if (!project.title.trim()) errors.push({ fieldPath: 'project.title', message: '项目名称不能为空' });
    if (!project.synopsis.trim()) errors.push({ fieldPath: 'project.synopsis', message: '项目梗概不能为空' });
  } else if (stageId === 'routing') {
    if (project.routingTags.confidence === 'low' && !project.routingTags.userConfirmed) {
      errors.push({
        fieldPath: 'project.routingTags.userConfirmed',
        message: '低置信度标签必须经人工裁定确认，禁止静默选用',
      });
    }
  } else if (stageId === 'tone_direction') {
    if (!project.selectedToneId || !project.selectedToneLocked) {
      errors.push({
        fieldPath: 'project.selectedToneLocked',
        message: '定调方向必须由人工拍板并锁定',
      });
    }
  } else if (stageId === 'visual_constitution') {
    const vc = project.visualConstitution as unknown as Record<string, unknown>;
    const requiredVcStrings = [
      'coreTheme',
      'toneAndPacing',
      'visualGrammar',
      'colorScript',
      'lightingRatio',
      'lightingRules',
      'cameraRules',
      'continuityRules',
    ] as const;
    for (const key of requiredVcStrings) {
      if (typeof vc[key] !== 'string') {
        errors.push({ fieldPath: `visualConstitution.${key}`, message: `visualConstitution.${key} 必须为字符串` });
      }
    }
    if (!project.visualConstitution.colorScript.trim()) {
      errors.push({ fieldPath: 'visualConstitution.colorScript', message: '色彩脚本不能为空' });
    }
    if (!project.visualConstitution.lightingRatio.trim()) {
      errors.push({ fieldPath: 'visualConstitution.lightingRatio', message: '光比档位不能为空' });
    }
    if (!project.visualConstitution.locked) {
      errors.push({ fieldPath: 'visualConstitution.locked', message: '视觉宪法尚未人工定稿锁定' });
    }
    const writersGate = evaluateWritersRoomGate(project);
    for (const item of writersGate.checks) {
      if (!item.passed) {
        errors.push({ fieldPath: `writersRoom.${item.key}`, message: `${item.label}：${item.detail}` });
      }
    }
  } else if (stageId === 'asset_production') {
    if (project.assets.length === 0) {
      errors.push({ fieldPath: 'project.assets', message: '至少需要 1 项已建档资产' });
    }
    project.assets.forEach((a, idx) => {
      if (!a.id.trim()) errors.push({ fieldPath: `assets[${idx}].id`, message: '资产 id 不能为空' });
      if (!a.name.trim()) errors.push({ fieldPath: `assets[${idx}].name`, message: '资产名称不能为空' });
      if (!VALID_ASSET_TYPES.has(a.type)) {
        errors.push({ fieldPath: `assets[${idx}].type`, message: `资产类型非法「${String(a.type)}」` });
      }
      if (a.status === '已定版') {
        const imgGate = evaluateAssetImageLockGate(a);
        if (!imgGate.passed) {
          errors.push({
            fieldPath: `assets[${idx}].imageAudit`,
            message: `${a.code}「${a.name}」未过图定版门：${imgGate.blockers.join('；')}`,
          });
        }
      }
    });
    for (const granIssue of validateAssetGranularity(project, project.pinnedCartridgeSnapshot ?? null)) {
      errors.push({
        fieldPath: `assets.${granIssue.assetCode}.granularityBasis`,
        message: granIssue.detail,
      });
    }
  } else if (stageId === 'episode_intake_breakdown' && episode) {
    if (!project.story?.literaryScript?.trim()) {
      errors.push({
        fieldPath: 'story.literaryScript',
        message: '缺少编剧部文学剧本定版稿（story.literaryScript），S1 拆场仅对编剧定版稿负责',
      });
    }
    if (!episode.castConfirmed) {
      errors.push({ fieldPath: `${episode.id}.castConfirmed`, message: '本集出场表尚未人工确认' });
    }
    if (episode.scenes.length === 0) {
      errors.push({ fieldPath: `${episode.id}.scenes`, message: '本集至少需要拆出 1 个物理场次' });
    }
    episode.scenes.forEach((sc, idx) => {
      if (!sc.id.trim()) errors.push({ fieldPath: `${episode.id}.scenes[${idx}].id`, message: '场次 id 不能为空' });
      if (!sc.title.trim()) errors.push({ fieldPath: `${episode.id}.scenes[${idx}].title`, message: '场次标题不能为空' });
      if (!VALID_INT_EXT.has(sc.intExt)) {
        errors.push({ fieldPath: `${episode.id}.scenes[${idx}].intExt`, message: `内外景取值非法「${String(sc.intExt)}」` });
      }
    });
    for (const spIssue of validateSceneSpatialInheritance(project, episode)) {
      errors.push({
        fieldPath:
          spIssue.kind === 'unbound'
            ? `${episode.id}.scenes.${spIssue.sceneId}.locationAssetId`
            : `${episode.id}.scenes.${spIssue.sceneId}.spatialLayout`,
        message: spIssue.detail,
      });
    }
    // S1: Literary script structure & zero out-of-script entities
    for (const s1Issue of verifyLiteraryScriptFidelity(project, episode)) {
      if (s1Issue.targetType === 'shot') continue;
      errors.push({ fieldPath: s1Issue.fieldPath, message: s1Issue.detail });
    }
    // S3: Structural duration/ratio/twist lock required at scene breakdown exit
    if (episode.scenes.length > 0 && !episode.structureLock?.locked) {
      errors.push({
        fieldPath: `${episode.id}.structureLock`,
        message: '结构层尚未按卡带预算与目标时长算定并锁定场配比与反转落点（S3）',
      });
    } else if (episode.structureLock?.locked) {
      const recon = reconcileEpisodeStructureDuration(
        project,
        episode,
        project.pinnedCartridgeSnapshot ?? null
      );
      if (!recon.twistAnchorMatched && recon.twistAnchorDetail) {
        errors.push({
          fieldPath: `${episode.id}.typeExtensions.twistAnchor`,
          message: recon.twistAnchorDetail,
        });
      }
    }
    // S2 & S4: Critical ledger defects (never reject valid S4 designWhiteSpace)
    for (const s2Issue of validateStateLedgerCompliance(project, episode)) {
      if (s2Issue.severity === 'critical' && s2Issue.targetType !== 'shot') {
        errors.push({ fieldPath: s2Issue.fieldPath, message: s2Issue.detail });
      }
    }
    // S5: Exposition veto in scenes
    for (const s5Err of detectExpositionVetoViolations(project, episode)) {
      if (s5Err.targetType === 'scene') {
        errors.push({ fieldPath: s5Err.fieldPath, message: s5Err.detail });
      }
    }
  } else if (stageId === 'director_storyboard' && episode) {
    const sceneIds = new Set(episode.scenes.map((s) => s.id));
    const assetIds = new Set(project.assets.map((a) => a.id));
    const assetNames = new Set(project.assets.map((a) => a.name));
    for (const shot of episode.shots) {
      if (!shot.code.trim()) {
        errors.push({ fieldPath: `${episode.id}.shots.${shot.id}.code`, message: '镜头编号 code 不能为空' });
      }
      if (!shot.sceneId.trim() || !sceneIds.has(shot.sceneId)) {
        errors.push({
          fieldPath: `${episode.id}.shots.${shot.code}.sceneId`,
          message: `镜头 ${shot.code} 引用的场次「${shot.sceneId}」不存在`,
        });
      }
      if (!shot.action.trim()) {
        errors.push({
          fieldPath: `${episode.id}.shots.${shot.code}.action`,
          message: `镜头 ${shot.code} 缺少动作与表演描述`,
        });
      }
      if (typeof shot.durationSec !== 'number' || !Number.isFinite(shot.durationSec) || shot.durationSec <= 0) {
        errors.push({
          fieldPath: `${episode.id}.shots.${shot.code}.durationSec`,
          message: `镜头 ${shot.code} 时长必须大于 0`,
        });
      }
      if (!VALID_SCALES.has(shot.shotScale)) {
        errors.push({ fieldPath: `${episode.id}.shots.${shot.code}.shotScale`, message: `景别取值非法「${String(shot.shotScale)}」` });
      }
      if (!VALID_MOVEMENTS.has(shot.cameraMovement)) {
        errors.push({ fieldPath: `${episode.id}.shots.${shot.code}.cameraMovement`, message: `运镜取值非法「${String(shot.cameraMovement)}」` });
      }
      if (!VALID_AXIS.has(shot.axisSide)) {
        errors.push({ fieldPath: `${episode.id}.shots.${shot.code}.axisSide`, message: `轴线取值非法「${String(shot.axisSide)}」` });
      }
      if (!VALID_EYELINE.has(shot.eyelineDirection)) {
        errors.push({ fieldPath: `${episode.id}.shots.${shot.code}.eyelineDirection`, message: `视线取值非法「${String(shot.eyelineDirection)}」` });
      }
      for (const linkedId of shot.linkedAssetIds) {
        if (!assetIds.has(linkedId)) {
          errors.push({
            fieldPath: `${episode.id}.shots.${shot.code}.linkedAssetIds`,
            message: `引用了不存在的资产 ID「${linkedId}」`,
          });
        }
      }
      if (shot.assetStates) {
        for (const [stateKey, stateVal] of Object.entries(shot.assetStates)) {
          if (!assetIds.has(stateKey) && !assetNames.has(stateKey)) {
            errors.push({
              fieldPath: `${episode.id}.shots.${shot.code}.assetStates.${stateKey}`,
              message: `assetStates 引用了不存在的资产「${stateKey}」`,
            });
            continue;
          }
          const matchedAsset = project.assets.find(
            (a) => a.id === stateKey || a.name === stateKey
          );
          if (matchedAsset) {
            const registered = (matchedAsset.stateVariants ?? []).some(
              (v) => v.stateName.trim() === String(stateVal).trim()
            );
            if (!registered) {
              errors.push({
                fieldPath: `${episode.id}.shots.${shot.code}.assetStates.${stateKey}`,
                message: `资产「${matchedAsset.code} ${matchedAsset.name}」引用的状态「${stateVal}」未在资产层状态变体表（A4）中登记`,
              });
            }
          }
        }
      }
    }
    for (const provErr of verifyDownstreamVisualProvenance(project, episode)) {
      errors.push({
        fieldPath: provErr.fieldPath,
        message: provErr.detail,
      });
    }
    // S1: Out-of-script elements in shots
    for (const s1Issue of verifyLiteraryScriptFidelity(project, episode)) {
      if (s1Issue.targetType === 'shot') {
        errors.push({ fieldPath: s1Issue.fieldPath, message: s1Issue.detail });
      }
    }
    // S2 & S4: Shot ledger refs, location alignment & valid white-space exemption
    for (const s2Issue of validateStateLedgerCompliance(project, episode)) {
      if (s2Issue.severity === 'critical') {
        errors.push({ fieldPath: s2Issue.fieldPath, message: s2Issue.detail });
      }
    }
    // S3: ±5% Total Duration Reconciliation & Twist Anchor Alignment when Structure Lock is active
    if (episode.structureLock?.locked && episode.shots.length > 0) {
      const recon = reconcileEpisodeStructureDuration(
        project,
        episode,
        project.pinnedCartridgeSnapshot ?? null
      );
      if (!recon.withinTolerance) {
        errors.push({
          fieldPath: `${episode.id}.shots.durationSec`,
          message: `S3 总时长对账不通过：实际累计 ${recon.totalActualSec}s 与锁定目标 ${recon.totalTargetSec}s 偏差 ${recon.signedDeviationPct}%（超出 ±${recon.tolerancePct}% 阈值）`,
        });
      }
      if (!recon.twistAnchorMatched && recon.twistAnchorDetail) {
        errors.push({
          fieldPath: `${episode.id}.typeExtensions.twistAnchor`,
          message: recon.twistAnchorDetail,
        });
      }
    }
    // S5: Exposition veto in shot dialogue
    for (const s5Err of detectExpositionVetoViolations(project, episode)) {
      if (s5Err.targetType === 'shot') {
        errors.push({ fieldPath: s5Err.fieldPath, message: s5Err.detail });
      }
    }
    // Batch 3 (P2/P3 + D2 + D3 + D4) Storyboard Craft Exit Gate
    const activeCartridge = project.pinnedCartridgeSnapshot ?? null;
    const bySceneShots = new Map<string, Shot[]>();
    for (const sh of episode.shots) {
      const arr = bySceneShots.get(sh.sceneId) ?? [];
      arr.push(sh);
      bySceneShots.set(sh.sceneId, arr);
    }
    const prevShotById = new Map<string, Shot>();
    for (const list of bySceneShots.values()) {
      const sorted = [...list].sort((a, b) => a.order - b.order);
      for (let i = 1; i < sorted.length; i += 1) {
        prevShotById.set(sorted[i].id, sorted[i - 1]);
      }
    }
    for (const shot of episode.shots) {
      for (const pvErr of validateShotPerformanceCraft(project, shot)) {
        errors.push({
          fieldPath: `${episode.id}.shots.${shot.code}.performanceBeat`,
          message: pvErr.message,
        });
      }
      for (const glErr of validateGlobalCraftLocks(project, episode, shot, activeCartridge)) {
        errors.push({
          fieldPath: `${episode.id}.shots.${shot.code}.${glErr.kind === 'music_drift' ? 'audioNotes' : 'lighting'}`,
          message: glErr.message,
        });
      }
      for (const clHit of detectClicheImageryHits(project, shot, activeCartridge)) {
        errors.push({
          fieldPath: `${episode.id}.shots.${shot.code}.${clHit.fieldLocation}`,
          message: `D3 俗套意象黑名单拦截：镜头 ${shot.code} 命中「${clHit.matchedTerm}」——${clHit.imageryReplacementHint}`,
        });
      }
      for (const lensErr of validateLensGrammar(shot, prevShotById.get(shot.id), activeCartridge)) {
        errors.push({
          fieldPath: `${episode.id}.shots.${shot.code}.${lensErr.kind === 'invalid_fov' ? 'fovDeg' : lensErr.kind === 'adjacent_same_scale' ? 'shotScale' : 'cameraMovement'}`,
          message: lensErr.message,
        });
      }
    }
  } else if (stageId === 'prompt_compile_adapt' && episode) {
    const activeCartridge = project.pinnedCartridgeSnapshot ?? null;
    for (const shot of episode.shots) {
      if (!Array.isArray(shot.promptVersions) || shot.promptVersions.length === 0) {
        errors.push({
          fieldPath: `${episode.id}.shots.${shot.code}.promptVersions`,
          message: `镜头 ${shot.code} 缺少 Prompt 版本`,
        });
        continue;
      }
      shot.promptVersions.forEach((pv, j) => {
        if (!pv.masterPrompt.trim()) {
          errors.push({
            fieldPath: `${episode.id}.shots.${shot.code}.promptVersions[${j}].masterPrompt`,
            message: 'masterPrompt 不能为空',
          });
        }
        if (typeof pv.version !== 'number' || !Number.isFinite(pv.version) || pv.version <= 0) {
          errors.push({
            fieldPath: `${episode.id}.shots.${shot.code}.promptVersions[${j}].version`,
            message: 'Prompt version 必须为正整数',
          });
        }
      });

      // Batch 3 Craft Exit Gate (D1/D2/D3/D4 + P2/P3)
      const staleCheck = isPromptStale(project, episode, shot, activeCartridge);
      if (staleCheck.stale) {
        errors.push({
          fieldPath: `${episode.id}.shots.${shot.code}.promptVersions`,
          message: `D1 拦截：镜头 ${shot.code} Prompt 哈希已失步（${staleCheck.promptHash} ≠ ${staleCheck.currentHash}），请先重编译同步。`,
        });
      }
      for (const pvErr of validateShotPerformanceCraft(project, shot)) {
        errors.push({
          fieldPath: `${episode.id}.shots.${shot.code}.performanceBeat`,
          message: pvErr.message,
        });
      }
      for (const glErr of validateGlobalCraftLocks(project, episode, shot, activeCartridge)) {
        errors.push({
          fieldPath: `${episode.id}.shots.${shot.code}.promptVersions`,
          message: glErr.message,
        });
      }
      for (const clHit of detectClicheImageryHits(project, shot, activeCartridge)) {
        errors.push({
          fieldPath: `${episode.id}.shots.${shot.code}.promptVersions`,
          message: `D3 俗套意象黑名单拦截：镜头 ${shot.code} 成词命中「${clHit.matchedTerm}」——${clHit.imageryReplacementHint}`,
        });
      }
      const activePv = getActivePromptVersion(shot);
      const h3Prompt = activePv?.providerPromptsEn?.minimax_h3?.prompt?.trim();
      if (h3Prompt || project.preferredProviderId === 'minimax_h3') {
        if (!h3Prompt) {
          errors.push({
            fieldPath: `${episode.id}.shots.${shot.code}.promptVersions.minimax_h3`,
            message: `D1 拦截：镜头 ${shot.code} 缺少纯英文 MiniMax H3 确定性编译输出。`,
          });
        } else {
          for (const h3Err of validateH3PromptCompliance(project, episode, shot, h3Prompt, activeCartridge)) {
            if (h3Err.severity === 'warning') continue;
            errors.push({
              fieldPath: `${episode.id}.shots.${shot.code}.promptVersions.minimax_h3`,
              message: h3Err.message,
            });
          }
        }
      }
    }
  }

  return errors;
}

/**
 * Defense Line 2 & 3: Neutral Governance QA Engine executing Cartridge-registered rules + Memory audit + Dailies review (PRD 3.6).
 * Critical findings without a concrete suggestedFix are automatically downgraded to `warning` by code!
 */
export function runGovernanceQA(
  project: Project,
  cartridge: SkillCartridge | null
): QAIssue[] {
  const prevById = new Map(project.qaIssues.map((i) => [i.id, i]));
  const issues: QAIssue[] = [];

  const pushIssue = (raw: Omit<QAIssue, 'status' | 'downgradedFromCritical'>) => {
    const existing = prevById.get(raw.id);
    let severity = raw.severity;
    let downgradedFromCritical = false;
    if (severity === 'critical' && !raw.suggestedFix.trim()) {
      severity = 'warning';
      downgradedFromCritical = true;
    }
    issues.push({
      ...raw,
      severity,
      downgradedFromCritical,
      status: existing?.status === 'acknowledged' ? 'acknowledged' : 'open',
    });
  };

  if (!cartridge) {
    pushIssue({
      id: `qa-bare-machine-${project.id}`,
      ruleId: 'machine-bare-no-cartridge',
      source: 'rule_engine',
      category: '筹备期插带状态',
      severity: 'warning',
      title: '当前项目处于裸机立项模式（尚未插入卡带）',
      fieldPath: 'project.cartridgeId',
      targetType: 'project',
      targetId: project.id,
      targetLabel: '项目插带状态',
      evidence: '未插带状态下仅提供通用机器能力，未装载类型路由、预算与专属 QA 规则。',
      suggestedFix: '前往「筹备期与开机总门」从收纳包正式插入一套已发布卡带并钉死版本。',
    });
  }

  const assetIds = new Set(project.assets.map((a) => a.id));
  const colorKeywords = ['橄榄绿', '深炭灰', '炭灰', '卡其', '米色', '红', '白', '蓝', '绿', '黑', '黄'];

  for (const rule of cartridge?.qaRules ?? []) {
    if (rule.checkType === 'required_extension_field' && rule.targetFieldKey) {
      if (rule.targetFieldLevel === 'project') {
        const val = project.typeExtensions?.[rule.targetFieldKey] ?? '';
        if (!val.trim()) {
          pushIssue({
            id: `qa-ext-proj-${rule.targetFieldKey}`,
            ruleId: rule.id,
            source: 'cartridge_rule',
            category: rule.category,
            severity: rule.severity,
            title: rule.title,
            fieldPath: `project.typeExtensions.${rule.targetFieldKey}`,
            targetType: 'project',
            targetId: project.id,
            targetLabel: `卡带结构字段 · ${rule.targetFieldKey}`,
            evidence: rule.description,
            suggestedFix: '前往「筹备期」或「分集统筹」补全该卡带声明的必填结构字段。',
          });
        }
      } else if (rule.targetFieldLevel === 'episode') {
        for (const ep of project.episodes) {
          const val = ep.typeExtensions?.[rule.targetFieldKey] ?? '';
          if (!val.trim()) {
            pushIssue({
              id: `qa-ext-ep-${ep.id}-${rule.targetFieldKey}`,
              ruleId: rule.id,
              source: 'cartridge_rule',
              category: rule.category,
              severity: rule.severity,
              title: `${ep.id}：${rule.title}`,
              fieldPath: `${ep.id}.typeExtensions.${rule.targetFieldKey}`,
              targetType: 'episode',
              targetId: ep.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} · ${ep.title}`,
              evidence: rule.description,
              suggestedFix: `前往「分集统筹与拆场」补充 ${ep.id} 的「${rule.targetFieldKey}」结构字段。`,
            });
          }
        }
      }
      continue;
    }

    if (rule.checkType === 'memory_audit') {
      const pendingCount = project.memory.pendingProposals.filter((p) => p.status === 'pending').length;
      const conflictCount = project.memory.pendingProposals.filter(
        (p) => p.status === 'pending' && Boolean(p.conflictWithFactId)
      ).length;
      if (pendingCount > 0) {
        pushIssue({
          id: `qa-memory-pending-${project.id}`,
          ruleId: rule.id,
          source: 'memory_audit',
          category: rule.category,
          severity: conflictCount > 0 ? 'critical' : 'warning',
          title:
            conflictCount > 0
              ? `记忆账本存在 ${conflictCount} 条锁定冲突提案（总待确认 ${pendingCount} 条）`
              : `记忆账本存在 ${pendingCount} 条待人工确认入账提案`,
          fieldPath: 'project.memory.pendingProposals',
          targetType: 'memory',
          targetId: project.id,
          targetLabel: '项目记忆账本',
          evidence:
            conflictCount > 0
              ? '部分杀青抽取状态与已锁定记忆发生冲突，已拦截等待导演裁决。'
              : '存在未入账的状态/空间记忆提案，可能影响下集场记单准确性。',
          suggestedFix: '前往「项目记忆与场记单」逐条核对出处并确认入账或否决。',
        });
      }
      continue;
    }

    for (const ep of project.episodes) {
      const sceneMap = new Map(ep.scenes.map((s) => [s.id, s]));

      if (rule.checkType === 'duration_budget_deviation' && cartridge && ep.shots.length > 0) {
        const totalSec = ep.shots.reduce((acc, sh) => acc + sh.durationSec, 0);
        const target = Math.max(15, project.targetDurationSec);
        const pct = Math.round((totalSec / target) * 100);
        if (pct > cartridge.budget.durationDeviationWarnPct) {
          pushIssue({
            id: `qa-budget-dur-${ep.id}`,
            ruleId: rule.id,
            source: 'cartridge_rule',
            category: rule.category,
            severity: pct > cartridge.budget.durationDeviationCriticalPct ? 'critical' : 'warning',
            title: `${ep.id} 累计时长 ${totalSec}s 超出目标 ${target}s（${pct}%）`,
            fieldPath: `${ep.id}.shots.durationSec`,
            targetType: 'episode',
            targetId: ep.id,
            episodeId: ep.id,
            targetLabel: `${ep.id} · 时长预算`,
            evidence: `卡带「${cartridge.manifest.name}」预算阈值为 ${cartridge.budget.durationDeviationWarnPct}% 警告 / ${cartridge.budget.durationDeviationCriticalPct}% 高危。`,
            suggestedFix: '压缩过渡镜头时长或合并重复叙事镜头，使其回归目标预算区间。',
          });
        }
        continue;
      }

      if (rule.checkType === 'undeclared_variation') {
        const darkConstitution = /夜|低键|冷灰蓝|暗/.test(project.visualConstitution.colorScript);
        for (const sc of ep.scenes) {
          const deviates =
            darkConstitution && /日光|正午|晴朗明亮/.test(`${sc.lightingNote} ${sc.timeOfDay}`);
          if (deviates && !sc.declaredVariation?.trim()) {
            pushIssue({
              id: `qa-undeclared-var-${ep.id}-${sc.id}`,
              ruleId: rule.id,
              source: 'cartridge_rule',
              category: rule.category,
              severity: 'warning',
              title: `${ep.id} 场景 ${sc.id} 光线偏离视觉宪法且未声明变奏`,
              fieldPath: `${ep.id}.scenes.${sc.id}.declaredVariation`,
              targetType: 'scene',
              targetId: sc.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} / ${sc.id} · ${sc.title}`,
              evidence: `场次光线「${sc.lightingNote}」偏离全片视觉宪法基调，且未填写声明变奏理由。`,
              suggestedFix: '若为有意戏剧反差，请补写「声明变奏」；否则回调光线与视觉宪法对齐。',
              fixPayload: {
                type: 'declare_scene_variation',
                targetId: sc.id,
                episodeId: ep.id,
                patchSummary: '补充场景级声明变奏说明',
                value: '导演有意设计的光影反差变奏场次',
              },
            });
          }
        }
        continue;
      }

      if (rule.checkType === 'missing_asset_ref') {
        for (const shot of ep.shots) {
          const missing = shot.linkedAssetIds.filter((id) => !assetIds.has(id));
          if (missing.length > 0 || shot.linkedAssetIds.length === 0) {
            pushIssue({
              id: `qa-asset-ref-${ep.id}-${shot.id}`,
              ruleId: rule.id,
              source: 'cartridge_rule',
              category: rule.category,
              severity: missing.length > 0 ? 'critical' : 'warning',
              title:
                missing.length > 0
                  ? `${ep.id} ${shot.code} 引用了不存在的资产 ID`
                  : `${ep.id} ${shot.code} 尚未关联任何定版资产`,
              fieldPath: `${ep.id}.shots.${shot.code}.linkedAssetIds`,
              targetType: 'shot',
              targetId: shot.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} / ${shot.code}`,
              evidence:
                missing.length > 0
                  ? `失效引用：${missing.join(', ')}`
                  : '镜头未关联角色/场景/道具资产，下游生成易产生视觉漂移。',
              suggestedFix: '清理失效引用并关联所属场次对应的锁定场景与主体资产。',
              fixPayload: {
                type: 'link_scene_location',
                targetId: shot.id,
                episodeId: ep.id,
                patchSummary: '自动关联所属场景资产并清理失效引用',
              },
            });
          }
        }
      }

      if (rule.checkType === 'wardrobe_conflict') {
        const subjectAssets = project.assets.filter(
          (a) => a.type === 'character' || a.type === 'wardrobe'
        );
        for (const shot of ep.shots) {
          const shotText = `${shot.action} ${shot.performance} ${shot.composition} ${shot.continuityNotes}`;
          for (const asset of subjectAssets) {
            if (!shot.linkedAssetIds.includes(asset.id)) continue;
            const lockedWardrobe = asset.attributes['服装'] || asset.attributes['主套装'] || '';
            if (!lockedWardrobe) continue;
            const expectedColor = colorKeywords.find((c) => lockedWardrobe.includes(c));
            const mentionedColor = colorKeywords.find(
              (c) =>
                c !== expectedColor &&
                !lockedWardrobe.includes(c) &&
                !(expectedColor && expectedColor.includes(c)) &&
                (shotText.includes(`${c}色大衣`) ||
                  shotText.includes(`${c}色风衣`) ||
                  shotText.includes(`${c}色外套`) ||
                  shotText.includes(`${c}大衣`) ||
                  shotText.includes(`${c}风衣`))
            );
            if (expectedColor && mentionedColor) {
              pushIssue({
                id: `qa-wardrobe-${ep.id}-${shot.id}-${asset.id}`,
                ruleId: rule.id,
                source: 'cartridge_rule',
                category: rule.category,
                severity: 'critical',
                title: `${ep.id} ${shot.code} 服装描述与定版资产 ${asset.code} 冲突`,
                fieldPath: `${ep.id}.shots.${shot.code}.action`,
                targetType: 'shot',
                targetId: shot.id,
                episodeId: ep.id,
                targetLabel: `${ep.id} / ${shot.code}`,
                evidence: `资产 ${asset.name} 锁定服装为「${lockedWardrobe}」，但镜头中出现「${mentionedColor}」大衣/风衣描述。`,
                suggestedFix: `将镜头服装统一修正为资产 ${asset.code} 锁定的「${expectedColor}」。`,
                fixPayload: {
                  type: 'normalize_wardrobe',
                  targetId: shot.id,
                  episodeId: ep.id,
                  patchSummary: `将服装配色统一为 ${expectedColor}`,
                  value: `${mentionedColor}色=>${expectedColor}|${mentionedColor}=>${expectedColor}`,
                },
              });
            }
          }
        }
      }

      if (rule.checkType === 'scene_lighting_conflict') {
        for (const shot of ep.shots) {
          const sc = sceneMap.get(shot.sceneId);
          if (!sc) continue;
          const isNight = /夜|午夜|凌晨|深夜/.test(sc.timeOfDay);
          const hasDaylight = /正午阳光|烈日|白天强光|清晨阳光/.test(`${shot.lighting} ${shot.visualStyle}`);
          if (isNight && hasDaylight) {
            pushIssue({
              id: `qa-light-${ep.id}-${shot.id}`,
              ruleId: rule.id,
              source: 'cartridge_rule',
              category: rule.category,
              severity: 'critical',
              title: `${ep.id} ${shot.code} 光线时间与场景 ${sc.id} 冲突`,
              fieldPath: `${ep.id}.shots.${shot.code}.lighting`,
              targetType: 'shot',
              targetId: shot.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} / ${shot.code}`,
              evidence: `场景 ${sc.id} 为「${sc.timeOfDay}」，但镜头光线写为「${shot.lighting}」。`,
              suggestedFix: `同步场景 ${sc.id} 光线规范：「${sc.lightingNote}」。`,
              fixPayload: {
                type: 'sync_shot_lighting',
                targetId: shot.id,
                episodeId: ep.id,
                patchSummary: '同步所属场景光线设定',
                value: sc.lightingNote,
              },
            });
          }
        }
      }

      if (rule.checkType === 'axis_eyeline_flip' || rule.checkType === 'action_continuity_break') {
        const byScene = new Map<string, Shot[]>();
        for (const sh of ep.shots) {
          const list = byScene.get(sh.sceneId) ?? [];
          list.push(sh);
          byScene.set(sh.sceneId, list);
        }
        for (const [sceneId, sceneShots] of byScene.entries()) {
          const sorted = [...sceneShots].sort((a, b) => a.order - b.order);
          for (let i = 1; i < sorted.length; i += 1) {
            const prev = sorted[i - 1];
            const curr = sorted[i];
            if (
              rule.checkType === 'axis_eyeline_flip' &&
              ((prev.axisSide === 'A侧（标准轴线内）' && curr.axisSide === 'B侧（跨轴反转）') ||
                (prev.axisSide === 'B侧（跨轴反转）' && curr.axisSide === 'A侧（标准轴线内）'))
            ) {
              pushIssue({
                id: `qa-axis-${ep.id}-${curr.id}`,
                ruleId: rule.id,
                source: 'cartridge_rule',
                category: rule.category,
                severity: 'critical',
                title: `${ep.id} ${curr.code} 相对前镜 ${prev.code} 存在 180° 越轴风险`,
                fieldPath: `${ep.id}.shots.${curr.code}.axisSide`,
                targetType: 'shot',
                targetId: curr.id,
                episodeId: ep.id,
                targetLabel: `${ep.id} / ${curr.code}`,
                evidence: `同属场景 ${sceneId}：前镜为「${prev.axisSide}」，本镜直接反转至「${curr.axisSide}」。`,
                suggestedFix: `将 ${curr.code} 回调至「A侧（标准轴线内）」保持空间与视线连贯。`,
                fixPayload: {
                  type: 'align_axis',
                  targetId: curr.id,
                  episodeId: ep.id,
                  patchSummary: '将镜头回调至 A侧（标准轴线内）',
                },
              });
            }
            if (rule.checkType === 'action_continuity_break') {
              const prevRemoved = /摘下耳机|放下耳机/.test(`${prev.action} ${prev.outPoint}`);
              const currWearing = /戴着耳机|耳机罩在耳/.test(`${curr.action} ${curr.inPoint}`);
              const hasWhiteSpaceExemption = (ep.stateLedger ?? []).some(
                (entry) =>
                  entry.designWhiteSpace &&
                  Boolean(entry.designWhiteSpaceReason?.trim()) &&
                  (curr.linkedAssetIds.includes(entry.subjectId) ||
                    entry.subjectLabel.includes('耳机'))
              );
              if (prevRemoved && currWearing && !hasWhiteSpaceExemption) {
                pushIssue({
                  id: `qa-action-${ep.id}-${curr.id}`,
                  ruleId: rule.id,
                  source: 'cartridge_rule',
                  category: rule.category,
                  severity: 'warning',
                  title: `${ep.id} ${curr.code} 与前镜 ${prev.code} 存在穿戴/道具动作断裂`,
                  fieldPath: `${ep.id}.shots.${curr.code}.inPoint`,
                  targetType: 'shot',
                  targetId: curr.id,
                  episodeId: ep.id,
                  targetLabel: `${ep.id} / ${curr.code}`,
                  evidence: `前镜出点（${prev.outPoint}）与本镜入点动作冲突。`,
                  suggestedFix: '修正本镜入点动作描述，保持道具持握与穿戴状态连贯。',
                });
              }
            }
          }
        }
      }

      if (rule.checkType === 'shot_spec_contradiction') {
        for (const shot of ep.shots) {
          const text = `${shot.cameraPosition} ${shot.composition} ${shot.action}`;
          if (shot.cameraMovement === '固定机位' && /(高速跟拍|快速推轨|剧烈晃动手持)/.test(text)) {
            pushIssue({
              id: `qa-contradict-${ep.id}-${shot.id}`,
              ruleId: rule.id,
              source: 'cartridge_rule',
              category: rule.category,
              severity: 'critical',
              title: `${ep.id} ${shot.code} 固定机位与动态跟拍描述矛盾`,
              fieldPath: `${ep.id}.shots.${shot.code}.cameraMovement`,
              targetType: 'shot',
              targetId: shot.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} / ${shot.code}`,
              evidence: 'cameraMovement 为「固定机位」，但动作文本描述了高速跟拍/推轨。',
              suggestedFix: '将运镜方式统一为「手持跟拍」或修正动作文本。',
              fixPayload: {
                type: 'fix_shot_contradiction',
                targetId: shot.id,
                episodeId: ep.id,
                patchSummary: '将运镜规格统一为「手持跟拍」',
              },
            });
          }
        }
      }

      if (rule.checkType === 'prompt_stale_or_incomplete') {
        for (const shot of ep.shots) {
          const staleCheck = isPromptStale(project, ep, shot, cartridge);
          const active = getActivePromptVersion(shot);
          const missingConstraint =
            !active ||
            !active.negativeConstraints.trim() ||
            !active.continuityConstraints.trim();
          if (staleCheck.stale || missingConstraint) {
            pushIssue({
              id: `qa-prompt-${ep.id}-${shot.id}`,
              ruleId: rule.id,
              source: 'cartridge_rule',
              category: rule.category,
              severity: missingConstraint ? 'critical' : 'warning',
              title: missingConstraint
                ? `${ep.id} ${shot.code} 生效 Prompt 缺少负面或连续性约束`
                : `${ep.id} ${shot.code} 生效 Prompt 已过期（sourceHash 失步）`,
              fieldPath: `${ep.id}.shots.${shot.code}.promptVersions`,
              targetType: 'prompt',
              targetId: shot.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} / ${shot.code} · v${shot.activePromptVersion}`,
              evidence: missingConstraint
                ? '生效版本缺少必填的负面约束或连续性锁定。'
                : `分镜字段已变更（当前哈希 ${staleCheck.currentHash} ≠ 生效词哈希 ${staleCheck.promptHash}）。`,
              suggestedFix: '运行确定性编译器重新生成同步版本并派生完整负面约束。',
              fixPayload: {
                type: 'recompile_prompt',
                targetId: shot.id,
                episodeId: ep.id,
                patchSummary: `确定性重编译 ${shot.code} Master Prompt`,
              },
            });
          }
        }
      }

      if (rule.checkType === 'negative_overload' && cartridge) {
        for (const shot of ep.shots) {
          const derived = deriveNegativeConstraints(project, shot, cartridge);
          if (derived.items.length > cartridge.budget.negativeConstraintMaxCount + 2) {
            pushIssue({
              id: `qa-neg-overload-${ep.id}-${shot.id}`,
              ruleId: rule.id,
              source: 'cartridge_rule',
              category: rule.category,
              severity: 'warning',
              title: `${ep.id} ${shot.code} 负面约束条目过载（${derived.items.length} 条）`,
              fieldPath: `${ep.id}.shots.${shot.code}.manualNegativeAdditions`,
              targetType: 'prompt',
              targetId: shot.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} / ${shot.code}`,
              evidence: `超出卡带预算上限（${cartridge.budget.negativeConstraintMaxCount} 条），可能导致模型指令稀释。`,
              suggestedFix: '精简手填附加负面项，保留最关键的防漂移约束。',
            });
          }
        }
      }

      if (rule.checkType === 'dailies_unreviewed_or_rejected') {
        for (const shot of ep.shots) {
          const takes = ep.takes.filter((t) => t.shotId === shot.id);
          const latestTake = takes.sort((a, b) => b.takeNumber - a.takeNumber)[0];
          if (latestTake && latestTake.reviewStatus === 'rejected') {
            pushIssue({
              id: `qa-take-rejected-${ep.id}-${shot.id}`,
              ruleId: rule.id,
              source: 'dailies_review',
              category: rule.category,
              severity: 'critical',
              title: `${ep.id} ${shot.code} 毛片 Take #${latestTake.takeNumber} 审片被打回重拍`,
              fieldPath: `${ep.id}.takes.${latestTake.id}`,
              targetType: 'take',
              targetId: shot.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} / ${shot.code} · Take #${latestTake.takeNumber}`,
              evidence: `打回原因：${latestTake.rejectionReason || '未满足分镜契约或视觉宪法'}`,
              suggestedFix: '修正分镜或重跑外部生成后登记新 Take 并再次审片。',
            });
          }
        }
      }

      if (rule.checkType === 'adjacent_scale_repeat') {
        const byScene = new Map<string, Shot[]>();
        for (const sh of ep.shots) {
          const list = byScene.get(sh.sceneId) ?? [];
          list.push(sh);
          byScene.set(sh.sceneId, list);
        }
        for (const [, sceneShots] of byScene.entries()) {
          const sorted = [...sceneShots].sort((a, b) => a.order - b.order);
          for (let i = 1; i < sorted.length; i += 1) {
            const prev = sorted[i - 1];
            const curr = sorted[i];
            const msToSimilar = prev.shotScale === 'MS' && (curr.shotScale === 'MS' || curr.shotScale === 'MCU');
            const sameScaleAndMove =
              prev.shotScale === curr.shotScale && prev.cameraMovement === curr.cameraMovement;
            if (msToSimilar || sameScaleAndMove) {
              pushIssue({
                id: `qa-scale-repeat-${ep.id}-${curr.id}`,
                ruleId: rule.id,
                source: 'cartridge_rule',
                category: rule.category,
                severity: rule.severity,
                title: `${ep.id} ${curr.code} 与前镜 ${prev.code} 存在相似景别生硬切换（${prev.shotScale} → ${curr.shotScale}）`,
                fieldPath: `${ep.id}.shots.${curr.code}.shotScale`,
                targetType: 'shot',
                targetId: curr.id,
                episodeId: ep.id,
                targetLabel: `${ep.id} / ${curr.code}`,
                evidence: `前镜 ${prev.code}（${prev.shotScale}·${prev.cameraMovement}）与本镜 ${curr.code}（${curr.shotScale}·${curr.cameraMovement}）缺少跨档视觉语言区分。`,
                suggestedFix: `将 ${curr.code} 景别跨档拉开（如改用 CU/WS）或调整运镜与机位角度，保证相邻镜至少变化 2 项语言维度。`,
              });
            }
          }
        }
      }

      if (rule.checkType === 'prompt_hygiene_risk') {
        for (const shot of ep.shots) {
          const bodyText = `${shot.action} ${shot.performance} ${shot.visualStyle} ${shot.lighting}`;
          const hits: string[] = [];
          const defMatch = bodyText.match(DEFENSIVE_BODY_REGEX);
          if (defMatch) hits.push(`防御否定词「${defMatch[0]}」`);
          const ageMatch = bodyText.match(AGE_RISK_REGEX);
          if (ageMatch) hits.push(`年龄风控词「${ageMatch[0]}」`);
          const lipMatch = `${shot.action} ${shot.performance}`.match(LIP_PRESS_REGEX);
          if (lipMatch) hits.push(`唇挤压词「${lipMatch[0]}」`);
          const quoteMatch = `${shot.action} ${shot.performance}`.match(NON_DIALOGUE_QUOTE_REGEX);
          if (quoteMatch) hits.push(`非台词引号「${quoteMatch[0]}」`);
          const homoMatch = `${shot.action} ${shot.performance} ${shot.visualStyle}`.match(HOMOGRAPH_RISK_REGEX);
          if (homoMatch) hits.push(`英文同形歧义词「${homoMatch[0]}」`);
          if (hits.length > 0) {
            pushIssue({
              id: `qa-hygiene-${ep.id}-${shot.id}`,
              ruleId: rule.id,
              source: 'cartridge_rule',
              category: rule.category,
              severity: rule.severity,
              title: `${ep.id} ${shot.code} 存在 SD2.5 字面执行风险词（${hits.length} 项）`,
              fieldPath: `${ep.id}.shots.${shot.code}.action`,
              targetType: 'shot',
              targetId: shot.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} / ${shot.code}`,
              evidence: `命中：${hits.join('、')}。视频模型字面执行正文，易引发反向召唤、风控拦截或误配台词。`,
              suggestedFix: '全部改写为纯正向可见物理动作，年龄词改用体型与服装特征，潜台词引号转为行为描写。',
            });
          }
        }
      }

      if (rule.checkType === 'physics_density_overload') {
        for (const shot of ep.shots) {
          const text = `${shot.cameraPosition} ${shot.composition} ${shot.action}`;
          const ecuWideConflict =
            shot.shotScale === 'ECU' && /(奔跑|追逐|全景|大场面|穿梭街道|冲下)/.test(text);
          const staticMoveConflict =
            shot.cameraMovement === '固定机位' && /(缓慢推轨|缓慢拉轨|侧移跟拍|环绕运镜)/.test(text);
          const derivedNeg = deriveNegativeConstraints(project, shot, cartridge);
          const negOverload = derivedNeg.items.length >= 8;
          if (ecuWideConflict || staticMoveConflict || negOverload) {
            const reasons = [
              ecuWideConflict ? 'ECU 极特写与大范围奔跑/全景动作冲突' : '',
              staticMoveConflict ? '固定机位与文本中的推轨/跟拍运镜描述冲突' : '',
              negOverload ? `派生+手动负面约束已达 ${derivedNeg.items.length} 条（≥8 条表示正文密度过载）` : '',
            ].filter(Boolean);
            pushIssue({
              id: `qa-physics-${ep.id}-${shot.id}`,
              ruleId: rule.id,
              source: 'cartridge_rule',
              category: rule.category,
              severity: rule.severity,
              title: `${ep.id} ${shot.code} 物理景别矛盾或并发约束密度过载`,
              fieldPath: `${ep.id}.shots.${shot.code}.shotScale`,
              targetType: 'shot',
              targetId: shot.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} / ${shot.code}`,
              evidence: reasons.join('；'),
              suggestedFix: '统一景别与动作尺度、保证每镜单一核心运镜，或按文戏≤3/打斗≤5 并发事件拆镜减负。',
            });
          }
        }
      }

      if (rule.checkType === 'cliche_imagery_blacklist') {
        for (const shot of ep.shots) {
          for (const hit of detectClicheImageryHits(project, shot, cartridge)) {
            pushIssue({
              id: `qa-cliche-${ep.id}-${shot.id}-${hit.entry.id}`,
              ruleId: rule.id,
              source: 'cartridge_rule',
              category: rule.category,
              severity: rule.severity,
              title: `${ep.id} ${shot.code} 命中俗套意象黑名单「${hit.matchedTerm}」`,
              fieldPath: `${ep.id}.shots.${shot.code}.${hit.fieldLocation}`,
              targetType: 'shot',
              targetId: shot.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} / ${shot.code}`,
              evidence: `字段 ${hit.fieldLocation} 命中黑名单词「${hit.entry.term}」（匹配文本：${hit.matchedTerm}）。`,
              suggestedFix: hit.imageryReplacementHint,
            });
          }
        }
      }

      if (rule.checkType === 'performance_craft_gate') {
        for (const shot of ep.shots) {
          for (const pvErr of validateShotPerformanceCraft(project, shot)) {
            pushIssue({
              id: `qa-perf-rule-${ep.id}-${shot.id}-${pvErr.code}`,
              ruleId: rule.id,
              source: 'cartridge_rule',
              category: rule.category,
              severity: rule.severity,
              title: pvErr.message,
              fieldPath: `${ep.id}.shots.${shot.code}.performanceBeat`,
              targetType: 'shot',
              targetId: shot.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} / ${shot.code}`,
              evidence: pvErr.message,
              suggestedFix: '返回拆镜层先补齐结构化表演节拍（肌肉动作链 + 眼任务 + 呼吸）并溯源至 P1 表演基线。',
            });
          }
        }
      }

      if (rule.checkType === 'global_craft_lock_drift') {
        for (const shot of ep.shots) {
          for (const glErr of validateGlobalCraftLocks(project, ep, shot, cartridge)) {
            pushIssue({
              id: `qa-lock-rule-${ep.id}-${shot.id}-${glErr.kind}`,
              ruleId: rule.id,
              source: 'cartridge_rule',
              category: rule.category,
              severity: rule.severity,
              title: glErr.message,
              fieldPath: `${ep.id}.shots.${shot.code}.${glErr.kind === 'music_drift' ? 'audioNotes' : 'lighting'}`,
              targetType: 'shot',
              targetId: shot.id,
              episodeId: ep.id,
              targetLabel: `${ep.id} / ${shot.code}`,
              evidence: glErr.message,
              suggestedFix: '将本镜音乐/光位/色温对齐编剧层与结构层锁定的全局锁定表。',
            });
          }
        }
      }

      if (rule.checkType === 'lens_grammar_template') {
        const byScene = new Map<string, Shot[]>();
        for (const sh of ep.shots) {
          const arr = byScene.get(sh.sceneId) ?? [];
          arr.push(sh);
          byScene.set(sh.sceneId, arr);
        }
        for (const list of byScene.values()) {
          const sorted = [...list].sort((a, b) => a.order - b.order);
          for (let i = 0; i < sorted.length; i += 1) {
            const prev = i > 0 ? sorted[i - 1] : undefined;
            for (const lensErr of validateLensGrammar(sorted[i], prev, cartridge)) {
              pushIssue({
                id: `qa-lens-rule-${ep.id}-${sorted[i].id}-${lensErr.kind}`,
                ruleId: rule.id,
                source: 'cartridge_rule',
                category: rule.category,
                severity: rule.severity,
                title: lensErr.message,
                fieldPath: `${ep.id}.shots.${sorted[i].code}.shotScale`,
                targetType: 'shot',
                targetId: sorted[i].id,
                episodeId: ep.id,
                targetLabel: `${ep.id} / ${sorted[i].code}`,
                evidence: lensErr.message,
                suggestedFix: '使用离散 FOV（84°/63°/47°/29°/18°/12°）、拉开相邻镜景别阶梯并保持单镜单运镜。',
              });
            }
          }
        }
      }
    }
  }

  // Turnaround reference sheet hygiene checks (always active across cartridges)
  for (const ep of project.episodes) {
    for (const shot of ep.shots) {
      const linkedAssets = shot.linkedAssetIds
        .map((id) => project.assets.find((a) => a.id === id))
        .filter((a): a is NonNullable<typeof a> => Boolean(a));
      const linkedChars = linkedAssets.filter((a) => a.type === 'character');
      const linkedWardrobes = linkedAssets.filter((a) => a.type === 'wardrobe');

      for (const ch of linkedChars) {
        const dupWardrobe = linkedWardrobes.find((w) => w.name.includes(ch.name));
        if (dupWardrobe) {
          pushIssue({
            id: `qa-dup-turnaround-${ep.id}-${shot.id}-${ch.id}`,
            ruleId: 'machine-dup-turnaround',
            source: 'rule_engine',
            category: '参考图密度与冲突',
            severity: 'warning',
            title: `${ep.id} ${shot.code} 同时挂载了「${ch.name}」的常服与换装两套三视图`,
            fieldPath: `${ep.id}.shots.${shot.code}.linkedAssetIds`,
            targetType: 'shot',
            targetId: shot.id,
            episodeId: ep.id,
            targetLabel: `${ep.id} / ${shot.code}`,
            evidence: `同时挂入 ${ch.code} 与 ${dupWardrobe.code} 会让视频模型重复接收同一人物两张灰底三视图，易造成服装穿帮或权重稀释。`,
            suggestedFix: `按本镜实际穿着二选一：仅保留 ${ch.code} 或 ${dupWardrobe.code}。`,
          });
        }
      }

      const isNoCharCloseup =
        (shot.shotScale === 'CU' || shot.shotScale === 'ECU') &&
        ((shot.eyelineDirection as string) === '无人物' ||
          /(无人物|纯物象|纯道具特写)/.test(
            `${shot.subjectPlacement} ${shot.composition} ${shot.performance}`
          ));
      if (isNoCharCloseup && (linkedChars.length > 0 || linkedWardrobes.length > 0)) {
        pushIssue({
          id: `qa-nochar-turnaround-${ep.id}-${shot.id}`,
          ruleId: 'machine-nochar-turnaround',
          source: 'rule_engine',
          category: '参考图密度与冲突',
          severity: 'warning',
          title: `无人物特写 ${ep.id} ${shot.code} 误挂了人物三视图参考`,
          fieldPath: `${ep.id}.shots.${shot.code}.linkedAssetIds`,
          targetType: 'shot',
          targetId: shot.id,
          episodeId: ep.id,
          targetLabel: `${ep.id} / ${shot.code}`,
          evidence: '本镜为无人物/纯道具特写，挂载人物三视图会与禁人脸约束冲突并干扰特写构图。',
          suggestedFix: '取消关联该镜头的 character/wardrobe 三视图，仅保留场景或道具资产。',
        });
      }
    }
  }

  // Flag assets whose summary and attributes are both empty so they don't produce blank/hallucinated sheets
  for (const asset of project.assets) {
    const hasSummary = Boolean(asset.summary?.trim());
    const hasAttrs = Object.values(asset.attributes ?? {}).some((v) => Boolean(v?.trim()));
    if (!hasSummary && !hasAttrs) {
      pushIssue({
        id: `qa-empty-asset-anchor-${asset.id}`,
        ruleId: 'machine-empty-asset-anchor',
        source: 'rule_engine',
        category: '资产视觉锚点缺失',
        severity: 'warning',
        title: `资产 ${asset.code}「${asset.name}」缺少视觉摘要与穿搭/材质属性`,
        fieldPath: `assets.${asset.code}.attributes`,
        targetType: 'asset',
        targetId: asset.id,
        targetLabel: `${asset.code} · ${asset.name}`,
        evidence: 'summary 与 attributes 均为空，直接生图会导致模型仅按灰底模板自由发挥，易出现千人一面或跑偏服装。',
        suggestedFix: '补全该资产的视觉摘要及具体穿搭/材质属性后，点击「重合成」再生成参考图。',
      });
    }
  }

  // Always check unresolved Key Decisions in Visual Constitution
  for (const dec of project.visualConstitution.keyDecisions) {
    if (dec.status === '待决策') {
      pushIssue({
        id: `qa-decision-${dec.id}`,
        ruleId: 'machine-unresolved-decision',
        source: 'rule_engine',
        category: '未解决的创作决策',
        severity: 'warning',
        title: `视觉宪法存在待拍板决策：${dec.topic}`,
        fieldPath: `visualConstitution.keyDecisions.${dec.id}`,
        targetType: 'decision',
        targetId: dec.id,
        targetLabel: `视觉宪法 · ${dec.topic}`,
        evidence: `决策「${dec.decision}」仍为待决策状态。`,
        suggestedFix: '经人工确认后将该决策标记为已锁定。',
        fixPayload: {
          type: 'lock_decision',
          targetId: dec.id,
          patchSummary: `锁定决策「${dec.topic}」`,
        },
      });
    }
  }

  // Cross-cartridge narrative craft, prop-state, playbook & bare-machine duration checks
  for (const ep of project.episodes) {
    // 1. Consecutive dialogue shots monotony (>=4 consecutive dialogue shots with identical shotScale & cameraAngle)
    const byScene = new Map<string, Shot[]>();
    for (const sh of ep.shots) {
      const arr = byScene.get(sh.sceneId) ?? [];
      arr.push(sh);
      byScene.set(sh.sceneId, arr);
    }
    for (const [sceneId, sceneShots] of byScene.entries()) {
      const ordered = [...sceneShots].sort((a, b) => a.order - b.order);
      let run: Shot[] = [];
      const flushRun = () => {
        if (run.length >= 4) {
          const first = run[0];
          pushIssue({
            id: `qa-dialogue-monotony-${ep.id}-${sceneId}-${first.order}`,
            ruleId: 'machine-dialogue-monotony',
            source: 'rule_engine',
            category: '镜头语言单调风险',
            severity: 'suggestion',
            title: `${ep.id} 场次 ${sceneId} 连续 ${run.length} 个对白镜头景别与机位完全相同（${first.shotScale} / ${first.cameraAngle}）`,
            fieldPath: `${ep.id}.shots.${first.code}.shotScale`,
            targetType: 'scene',
            targetId: sceneId,
            episodeId: ep.id,
            targetLabel: `${ep.id} / ${sceneId} · ${run.map((s) => s.code).join('、')}`,
            evidence: `镜头 ${run.map((s) => s.code).join('、')} 均含台词且连续使用相同景别（${first.shotScale}）与机位角度（${first.cameraAngle}）。`,
            suggestedFix: '建议穿插过肩镜头、反应镜特写或调整机位角度与景别层次。',
          });
        }
        run = [];
      };
      for (const s of ordered) {
        if (!s.dialogue?.trim()) {
          flushRun();
          continue;
        }
        if (
          run.length === 0 ||
          (run[0].shotScale === s.shotScale && run[0].cameraAngle.trim() === s.cameraAngle.trim())
        ) {
          run.push(s);
        } else {
          flushRun();
          run = [s];
        }
      }
      flushRun();
    }

    // 2. Prop state contradiction & StylePlaybook color conflict
    for (const shot of ep.shots) {
      const activePv = getActivePromptVersion(shot);
      const bodyText = activePv?.masterPrompt ?? '';
      const assetSection = bodyText.match(/【锁定视觉资产】[^\n]*/g)?.join(' ') ?? '';
      const shotStateText = `${shot.action} ${shot.composition} ${shot.continuityNotes}`;
      if (
        /(空杯|空置|尚未上桌|未上桌|未冲泡)/.test(shotStateText) &&
        /(咖啡液体|奶泡|热气|水汽|拿铁)/.test(assetSection)
      ) {
        pushIssue({
          id: `qa-prop-state-conflict-${ep.id}-${shot.id}`,
          ruleId: 'machine-prop-state-conflict',
          source: 'rule_engine',
          category: '道具状态连续性冲突',
          severity: 'warning',
          title: `${ep.id} ${shot.code} 道具状态与 Prompt 锁定资产描写冲突`,
          fieldPath: `${ep.id}.shots.${shot.code}.assetStates`,
          targetType: 'prompt',
          targetId: shot.id,
          episodeId: ep.id,
          targetLabel: `${ep.id} / ${shot.code}`,
          evidence: '镜头正文明确为“空杯/尚未上桌/未冲泡”，但 Prompt 资产段仍注入了“咖啡液体/奶泡/热气”。',
          suggestedFix: '为该镜头设置 assetStates 状态覆写（或移除未出场道具引用），然后重编译 Prompt。',
          fixPayload: {
            type: 'recompile_prompt',
            targetId: shot.id,
            episodeId: ep.id,
            patchSummary: `重编译 ${shot.code} Prompt 同步道具状态`,
          },
        });
      }

      if (project.stylePlaybook) {
        const conflict = detectStylePlaybookColorConflict(shot.colorPalette, project.stylePlaybook);
        if (conflict.conflicted) {
          pushIssue({
            id: `qa-playbook-color-${ep.id}-${shot.id}`,
            ruleId: 'machine-playbook-color-conflict',
            source: 'rule_engine',
            category: '风格 Playbook 色彩一致性',
            severity: 'suggestion',
            title: `${ep.id} ${shot.code} 色彩脚本与风格 Playbook「${project.stylePlaybook.name}」存在冲突`,
            fieldPath: `${ep.id}.shots.${shot.code}.colorPalette`,
            targetType: 'shot',
            targetId: shot.id,
            episodeId: ep.id,
            targetLabel: `${ep.id} / ${shot.code}`,
            evidence: conflict.reason ?? '镜头色彩描写未命中 Playbook 一致性锚点且存在色系冲突。',
            suggestedFix: `调整 ${shot.code} 的 colorPalette，使其呼应 Playbook 锚点（${project.stylePlaybook.consistencyAnchors.join('、')}）。`,
          });
        }
      }
    }

    // 3. Bare-machine duration budget guard (> 125% of targetDurationSec when no cartridge duration rule covers it)
    const hasCartridgeDurationRule = Boolean(
      cartridge?.qaRules.some((r) => r.checkType === 'duration_budget_deviation')
    );
    if (!hasCartridgeDurationRule && ep.shots.length > 0 && project.targetDurationSec > 0) {
      const totalEpSec = ep.shots.reduce((sum, s) => sum + (s.durationSec || 0), 0);
      if (totalEpSec > Math.round(project.targetDurationSec * 1.25)) {
        pushIssue({
          id: `qa-total-duration-${ep.id}`,
          ruleId: 'machine-total-duration-budget',
          source: 'rule_engine',
          category: '时长与体量预算',
          severity: 'warning',
          title: `${ep.id} 镜头累计时长（${totalEpSec}s）超出目标时长（${project.targetDurationSec}s）`,
          fieldPath: `${ep.id}.shots`,
          targetType: 'episode',
          targetId: ep.id,
          episodeId: ep.id,
          targetLabel: `${ep.id} · 共 ${ep.shots.length} 镜`,
          evidence: `当前 ${ep.shots.length} 个镜头总计 ${totalEpSec} 秒，超过目标 ${project.targetDurationSec} 秒的 125% 上限。`,
          suggestedFix: '精简合并冗余镜头或缩短单镜时长，使成片总时长贴近目标时长。',
        });
      }
    }
  }

  // 4. Motif system echo check across all shots
  const selectedTone = project.toneOptions.find((t) => t.id === project.selectedToneId);
  const motifSystem = project.visualConstitution.motifSystem ?? selectedTone?.motifSystem;
  const motifWords = (motifSystem?.motifs ?? []).map((m) => m.trim()).filter(Boolean);
  const allShots = project.episodes.flatMap((ep) => ep.shots);
  if (motifWords.length > 0 && allShots.length > 0) {
    const allShotText = allShots
      .map((s) => {
        const pv = getActivePromptVersion(s);
        return [
          s.title,
          s.narrativePurpose,
          s.action,
          s.composition,
          s.lighting,
          s.continuityNotes,
          pv?.masterPrompt ?? '',
        ].join(' ');
      })
      .join(' ');
    const anyHit = motifWords.some((m) => allShotText.includes(m));
    if (!anyHit) {
      pushIssue({
        id: 'qa-motif-ungrounded',
        source: 'rule_engine',
        ruleId: 'machine-motif-ungrounded',
        category: '导演意象体系落地',
        severity: 'suggestion',
        title: '意象体系未落地（全片分镜未见视觉母题呼应）',
        fieldPath: 'visualConstitution.motifSystem',
        targetType: 'project',
        targetId: project.id,
        targetLabel: project.title,
        evidence: `意象体系已设定视觉母题「${motifWords.join('、')}」，但当前 ${allShots.length} 个分镜中未检出任何母题词呼应。`,
        suggestedFix: '在关键开场、转折或收尾镜头中植入对应视觉母题或意象元素。',
      });
    }
  }

  // Batch 1.5 (A1/A2/A4/A5/A6) Asset Vision & Spatial Governance Rules
  for (const asset of project.assets) {
    const hasImg = Boolean(asset.referenceImageUrl?.trim() || asset.referenceStorageKey?.trim());
    if (asset.status === '已定版' || asset.imageAudit?.status === 'rejected' || hasImg) {
      const gate = evaluateAssetImageLockGate(asset);
      if (!gate.passed) {
        const isCritical = asset.status === '已定版' || asset.imageAudit?.status === 'rejected';
        pushIssue({
          id: `qa-asset-img-gate-${asset.id}`,
          ruleId: 'machine-asset-image-gate',
          source: 'rule_engine',
          category: '资产图定版门与视觉事实表（A1/A2）',
          severity: isCritical ? 'critical' : 'warning',
          title: `资产 ${asset.code}「${asset.name}」未通过图实对账或视觉事实表校验`,
          fieldPath: `assets.${asset.code}.imageAudit`,
          targetType: 'asset',
          targetId: asset.id,
          targetLabel: `${asset.code} · ${asset.name}`,
          evidence: gate.blockers.join('；'),
          suggestedFix: '前往「资产档案中心」重新对账、重绘参考图或按图实测同步文字规格并补全视觉事实表。',
        });
      }
    }
  }

  for (const granIssue of validateAssetGranularity(project, cartridge)) {
    pushIssue({
      id: `qa-gran-${granIssue.id}`,
      ruleId: 'machine-asset-granularity',
      source: 'rule_engine',
      category: '资产粒度判据校验（A6）',
      severity: 'warning',
      title: `资产 ${granIssue.assetCode}「${granIssue.assetName}」粒度不合卡带判据`,
      fieldPath: `assets.${granIssue.assetCode}.granularityBasis`,
      targetType: 'asset',
      targetId: granIssue.assetId,
      targetLabel: `${granIssue.assetCode} · ${granIssue.assetName}`,
      evidence: granIssue.detail,
      suggestedFix: '在资产档案中心声明独立成档判据（能独立发生状态变化/能被独立绑定），或将该项折入母资产 subParts。',
    });
  }

  for (const spIssue of validateSceneSpatialInheritance(project)) {
    const loc = spIssue.locationAssetId
      ? project.assets.find((a) => a.id === spIssue.locationAssetId)
      : undefined;
    pushIssue({
      id: `qa-sp-${spIssue.id}`,
      ruleId:
        spIssue.kind === 'unbound' ? 'machine-scene-location-unbound' : 'machine-scene-spatial-drift',
      source: 'rule_engine',
      category: '场景平面一次定版与绑定（A5）',
      severity: 'critical',
      title:
        spIssue.kind === 'unbound'
          ? `${spIssue.episodeId} 场次 ${spIssue.sceneId} 场景资产绑定为空`
          : `${spIssue.episodeId} 场次 ${spIssue.sceneId} 空间基准偏离定版场景（A5）`,
      fieldPath:
        spIssue.kind === 'unbound'
          ? `${spIssue.episodeId}.scenes.${spIssue.sceneId}.locationAssetId`
          : `${spIssue.episodeId}.scenes.${spIssue.sceneId}.spatialLayout`,
      targetType: 'scene',
      targetId: spIssue.sceneId,
      episodeId: spIssue.episodeId,
      targetLabel: `${spIssue.episodeId} / ${spIssue.sceneId} · ${spIssue.sceneTitle}`,
      evidence: spIssue.detail,
      suggestedFix:
        loc?.visualFacts?.locationFacts
          ? `直接继承 ${loc.code} 定版平面基准：${formatLocationSpatialBaseline(loc)}`
          : '在分集统筹中选择有效已定版场景资产并继承其一次定版平面关系。',
      ...(loc?.visualFacts?.locationFacts && spIssue.kind === 'spatial_drift'
        ? {
            fixPayload: {
              type: 'inherit_scene_spatial_baseline',
              targetId: spIssue.sceneId,
              episodeId: spIssue.episodeId,
              patchSummary: `重置 ${spIssue.sceneId} 空间布局以直接继承 ${loc.code} 定版基准`,
              value: formatLocationSpatialBaseline(loc),
            },
          }
        : {}),
    });
  }

  for (const ep of project.episodes) {
    for (const shot of ep.shots) {
      if (!shot.assetStates) continue;
      for (const [stateKey, stateName] of Object.entries(shot.assetStates)) {
        const matchedAsset = project.assets.find((a) => a.id === stateKey || a.name === stateKey);
        if (!matchedAsset) continue;
        const isRegistered = (matchedAsset.stateVariants ?? []).some(
          (v) => v.stateName.trim() === String(stateName).trim()
        );
        if (!isRegistered) {
          pushIssue({
            id: `qa-state-var-${ep.id}-${shot.id}-${matchedAsset.id}`,
            ruleId: 'machine-unregistered-asset-state',
            source: 'rule_engine',
            category: '资产状态变体表合规（A4）',
            severity: 'critical',
            title: `${ep.id} ${shot.code} 引用了未在资产层登记的状态「${stateName}」`,
            fieldPath: `${ep.id}.shots.${shot.code}.assetStates.${stateKey}`,
            targetType: 'shot',
            targetId: shot.id,
            episodeId: ep.id,
            targetLabel: `${ep.id} / ${shot.code}`,
            evidence: `资产 ${matchedAsset.code}「${matchedAsset.name}」的合法状态变体表中不包含「${stateName}」（当前已登记：${
              (matchedAsset.stateVariants ?? []).map((v) => v.stateName).join('、') || '空'
            }）。`,
            suggestedFix: `移除表外状态引用，或返回资产中心为 ${matchedAsset.code} 补登记「${stateName}」后再引用。`,
            fixPayload: {
              type: 'clear_unregistered_asset_state',
              targetId: shot.id,
              episodeId: ep.id,
              patchSummary: `清除 ${shot.code} 对 ${matchedAsset.code} 的表外状态「${stateName}」`,
              value: stateKey,
            },
          });
        }
      }
    }
  }

  for (const prov of verifyDownstreamVisualProvenance(project)) {
    pushIssue({
      id: `qa-${prov.id}`,
      ruleId: 'machine-visual-provenance-ungrounded',
      source: 'rule_engine',
      category: '视觉事实表出处核验（A2）',
      severity: 'critical',
      title: `${prov.targetLabel} 出现事实表外${prov.category}描写「${prov.ungroundedTerm}」`,
      fieldPath: prov.fieldPath,
      targetType: prov.targetType,
      targetId: prov.targetId,
      episodeId: prov.episodeId,
      targetLabel: prov.targetLabel,
      evidence: prov.detail,
      suggestedFix: `将「${prov.ungroundedTerm}」改写为已定版资产视觉事实表中的实测描述，或回资产层核验更新事实表/状态变体表。`,
    });
  }

  // Batch 2 (S1-S5) Structural Discipline Governance QA
  for (const ep of project.episodes) {
    if (ep.scenes.length > 0 && !project.story?.literaryScript?.trim()) {
      pushIssue({
        id: `qa-s1-no-script-${ep.id}`,
        ruleId: 'machine-s1-missing-literary-script',
        source: 'rule_engine',
        category: 'S1 拆场忠实定版稿',
        severity: 'warning',
        title: `${ep.id} 尚未绑定编剧定版稿（story.literaryScript）`,
        fieldPath: 'story.literaryScript',
        targetType: 'episode',
        targetId: ep.id,
        episodeId: ep.id,
        targetLabel: `${ep.id} · ${ep.title}`,
        evidence: 'S1 要求拆场只对编剧定版稿负责；当前项目缺少定版稿，无法核对场次结构与原文外元素。',
        suggestedFix: '前往「筹备期与编剧部」产出并锁定文学剧本定版稿。',
      });
    }

    for (const s1Issue of verifyLiteraryScriptFidelity(project, ep)) {
      pushIssue({
        id: `qa-${s1Issue.id}`,
        ruleId:
          s1Issue.kind === 'scene_structure_mismatch'
            ? 'machine-s1-scene-structure-mismatch'
            : 'machine-s1-out-of-script-element',
        source: 'rule_engine',
        category: 'S1 拆场忠实定版稿',
        severity: 'critical',
        title: s1Issue.detail,
        fieldPath: s1Issue.fieldPath,
        targetType: s1Issue.targetType,
        targetId: s1Issue.targetId,
        episodeId: ep.id,
        targetLabel: s1Issue.targetLabel,
        evidence: 'S1 判据：编剧定版稿中没有的情节、场景、道具、台词，拆场与拆镜不得新增。',
        suggestedFix: s1Issue.suggestedFix,
      });
    }

    for (const s2Issue of validateStateLedgerCompliance(project, ep)) {
      const ruleId =
        s2Issue.kind === 'unclosed_state_line'
          ? 'machine-s2-unclosed-state-line'
          : s2Issue.kind === 'whitespace_missing_reason'
          ? 'machine-s4-whitespace-missing-reason'
          : s2Issue.kind === 'shot_location_mismatch'
          ? 'machine-s2-shot-location-mismatch'
          : s2Issue.kind === 'location_mismatch'
          ? 'machine-s2-ledger-location-mismatch'
          : s2Issue.kind === 'state_unregistered'
          ? 'machine-s2-ledger-state-unregistered'
          : s2Issue.kind === 'unknown_ledger_ref'
          ? 'machine-s2-unknown-ledger-ref'
          : s2Issue.kind === 'shot_missing_ledger_ref'
          ? 'machine-s2-shot-missing-ledger-ref'
          : 'machine-s2-ledger-missing-provenance';

      pushIssue({
        id: `qa-${s2Issue.id}`,
        ruleId,
        source: 'rule_engine',
        category:
          s2Issue.kind === 'unclosed_state_line' || s2Issue.kind === 'whitespace_missing_reason'
            ? 'S2/S4 状态线台账与设计留白'
            : 'S2 状态线台账约束',
        severity: s2Issue.severity,
        title: s2Issue.detail,
        fieldPath: s2Issue.fieldPath,
        targetType: s2Issue.targetType,
        targetId: s2Issue.targetId,
        episodeId: ep.id,
        targetLabel: s2Issue.targetLabel,
        evidence: s2Issue.detail,
        suggestedFix: s2Issue.suggestedFix,
        ...(s2Issue.kind === 'unclosed_state_line' && s2Issue.ledgerEntryId
          ? {
              fixPayload: {
                type: 'register_design_whitespace',
                targetId: s2Issue.ledgerEntryId,
                episodeId: ep.id,
                patchSummary: '显式登记为 S4「设计留白」',
                value: 'S4 设计留白：刻意保留未闭环线索以维持余韵与悬念',
              },
            }
          : s2Issue.kind === 'shot_missing_ledger_ref' || s2Issue.kind === 'unknown_ledger_ref'
          ? {
              fixPayload: {
                type: 'sync_shot_state_ledger_refs',
                targetId: s2Issue.targetId,
                episodeId: ep.id,
                patchSummary: '自动同步本镜状态线台账引用',
              },
            }
          : {}),
      });
    }

    if (ep.scenes.length > 0 && !ep.structureLock?.locked) {
      pushIssue({
        id: `qa-s3-unlocked-${ep.id}`,
        ruleId: 'machine-s3-structure-unlocked',
        source: 'rule_engine',
        category: 'S3 时长与反转落点锁定',
        severity: 'warning',
        title: `${ep.id} 尚未锁定结构层时长配比与反转落点（S3）`,
        fieldPath: `${ep.id}.structureLock`,
        targetType: 'episode',
        targetId: ep.id,
        episodeId: ep.id,
        targetLabel: `${ep.id} · ${ep.title}`,
        evidence: '未锁定结构预算时下游拆镜容易出现总时长漂移与反转错位。',
        suggestedFix: '按卡带 budget 与 targetDurationSec 一次算定并锁定总时长、各场配比与反转落点。',
        fixPayload: {
          type: 'lock_episode_structure',
          targetId: ep.id,
          episodeId: ep.id,
          patchSummary: '按卡带预算算定并锁定 S3 结构配比',
        },
      });
    } else if (ep.structureLock?.locked) {
      const recon = reconcileEpisodeStructureDuration(project, ep, cartridge);
      if (ep.shots.length > 0 && !recon.withinTolerance) {
        pushIssue({
          id: `qa-s3-dur-${ep.id}`,
          ruleId: 'machine-s3-duration-reconciliation',
          source: 'rule_engine',
          category: 'S3 总时长 ±5% 对账拦截',
          severity: 'critical',
          title: `${ep.id} 拆镜交卷总时长（${recon.totalActualSec}s）偏离锁定值（${recon.totalTargetSec}s）达 ${recon.signedDeviationPct}%`,
          fieldPath: `${ep.id}.shots.durationSec`,
          targetType: 'episode',
          targetId: ep.id,
          episodeId: ep.id,
          targetLabel: `${ep.id} · 共 ${ep.shots.length} 镜`,
          evidence: `结构层 S3 对账要求偏差 ≤ ±${recon.tolerancePct}%（允许区间 ${Math.round(
            recon.totalTargetSec * (1 - recon.tolerancePct / 100)
          )}s–${Math.round(recon.totalTargetSec * (1 + recon.tolerancePct / 100))}s），当前偏差 ${
            recon.signedDeviationPct
          }% 必须打回修订。`,
          suggestedFix: '增减镜头或微调单镜时长，使全集累计时长收敛至锁定总时长的 ±5% 区间内。',
        });
      }
      if (!recon.twistAnchorMatched && recon.twistAnchorDetail) {
        pushIssue({
          id: `qa-s3-twist-${ep.id}`,
          ruleId: 'machine-s3-twist-anchor-mismatch',
          source: 'rule_engine',
          category: 'S3 反转落点对齐',
          severity: 'critical',
          title: `${ep.id} 反转锚点落点偏离结构层锁定值`,
          fieldPath: `${ep.id}.typeExtensions.twistAnchor`,
          targetType: 'episode',
          targetId: ep.id,
          episodeId: ep.id,
          targetLabel: `${ep.id} · 反转落点`,
          evidence: recon.twistAnchorDetail,
          suggestedFix: `将反转锚点时间及对应场次时长调整回锁定值 ${ep.structureLock.twistAnchorLabel}。`,
        });
      }
      for (const drift of recon.sceneDrifts) {
        pushIssue({
          id: `qa-s3-scdrift-${ep.id}-${drift.sceneId}`,
          ruleId: 'machine-s3-scene-allocation-drift',
          source: 'rule_engine',
          category: 'S3 分场时长配比偏差',
          severity: 'warning',
          title: `${ep.id} ${drift.sceneId} 实际时长（${drift.actualSec}s）偏离锁定配比（${drift.allocatedSec}s）${drift.deviationPct}%`,
          fieldPath: `${ep.id}.scenes.${drift.sceneId}.allocatedDurationSec`,
          targetType: 'scene',
          targetId: drift.sceneId,
          episodeId: ep.id,
          targetLabel: `${ep.id} / ${drift.sceneId} · ${drift.sceneTitle}`,
          evidence: `结构层为本场锁定 ${drift.allocatedSec}s，当前分镜累计 ${drift.actualSec}s。`,
          suggestedFix: `调整 ${drift.sceneId} 镜头时长使其贴近锁定配比 ${drift.allocatedSec}s。`,
        });
      }
    }

    for (const s5Issue of detectExpositionVetoViolations(project, ep)) {
      pushIssue({
        id: `qa-${s5Issue.id}`,
        ruleId: 'machine-s5-exposition-veto',
        source: 'rule_engine',
        category: 'S5 解说否决',
        severity: 'critical',
        title: s5Issue.detail,
        fieldPath: s5Issue.fieldPath,
        targetType: s5Issue.targetType,
        targetId: s5Issue.targetId,
        episodeId: ep.id,
        targetLabel: s5Issue.targetLabel,
        evidence: `声画实证上下文：${s5Issue.audiovisualEvidence}`,
        suggestedFix: '对白只许漏、不许讲全——删除该句已被声画实证的复述对白，保留画面与声音呈示。',
        fixPayload: {
          type: 'strip_exposition_dialogue',
          targetId: s5Issue.targetId,
          episodeId: ep.id,
          patchSummary: `依 S5 删除冗余复述对白（${s5Issue.targetType === 'scene' ? '场次' : '镜头'}）`,
          value: s5Issue.targetType,
        },
      });
    }

    // Batch 3 (D1–D4 & P2/P3) Machine-Level Craft & Performance Exit Gate QA
    const hasPerfRule = Boolean(cartridge?.qaRules.some((r) => r.checkType === 'performance_craft_gate'));
    const hasLockRule = Boolean(cartridge?.qaRules.some((r) => r.checkType === 'global_craft_lock_drift'));
    const hasClicheRule = Boolean(cartridge?.qaRules.some((r) => r.checkType === 'cliche_imagery_blacklist'));
    const hasLensRule = Boolean(cartridge?.qaRules.some((r) => r.checkType === 'lens_grammar_template'));

    const bySceneShots = new Map<string, Shot[]>();
    for (const sh of ep.shots) {
      const list = bySceneShots.get(sh.sceneId) ?? [];
      list.push(sh);
      bySceneShots.set(sh.sceneId, list);
    }
    const prevShotMap = new Map<string, Shot>();
    for (const list of bySceneShots.values()) {
      const sorted = [...list].sort((a, b) => a.order - b.order);
      for (let i = 1; i < sorted.length; i += 1) {
        prevShotMap.set(sorted[i].id, sorted[i - 1]);
      }
    }

    for (const shot of ep.shots) {
      if (!hasPerfRule) {
        for (const pvErr of validateShotPerformanceCraft(project, shot)) {
          const ruleId =
            pvErr.code === 'p2_pure_adjective'
              ? 'machine-p2-pure-adjective'
              : pvErr.code === 'p3_missing_three_piece'
              ? 'machine-p3-performance-unexpanded'
              : pvErr.code === 'p3_abstract_emotion_leak'
              ? 'machine-p3-abstract-emotion-leak'
              : 'machine-p3-p1-traceability';
          pushIssue({
            id: `qa-${pvErr.code}-${ep.id}-${shot.id}`,
            ruleId,
            source: 'rule_engine',
            category: 'P2/P3 表演节拍与三件套落词',
            severity: 'critical',
            title: pvErr.message,
            fieldPath: `${ep.id}.shots.${shot.code}.performanceBeat`,
            targetType: 'shot',
            targetId: shot.id,
            episodeId: ep.id,
            targetLabel: `${ep.id} / ${shot.code}`,
            evidence: pvErr.message,
            suggestedFix: '在分镜表先定结构化表演节拍（肌肉动作链 + 眼任务 + 呼吸）并溯源至 P1 基线，禁用纯形容词。',
          });
        }
      }

      if (!hasLockRule) {
        for (const glErr of validateGlobalCraftLocks(project, ep, shot, cartridge)) {
          const ruleId =
            glErr.kind === 'music_drift'
              ? 'machine-d2-music-drift'
              : glErr.kind === 'colortemp_drift'
              ? 'machine-d2-colortemp-drift'
              : 'machine-d2-lighting-drift';
          pushIssue({
            id: `qa-${glErr.kind}-${ep.id}-${shot.id}`,
            ruleId,
            source: 'rule_engine',
            category: 'D2 全局锁定表（音乐/光位/色温）',
            severity: 'critical',
            title: glErr.message,
            fieldPath: `${ep.id}.shots.${shot.code}.${glErr.kind === 'music_drift' ? 'audioNotes' : 'lighting'}`,
            targetType: 'shot',
            targetId: shot.id,
            episodeId: ep.id,
            targetLabel: `${ep.id} / ${shot.code}`,
            evidence: glErr.message,
            suggestedFix: '重置本镜音乐/色温/光位至项目视觉宪法与结构层全局锁定表。',
            fixPayload: {
              type: 'sync_shot_global_locks',
              targetId: shot.id,
              episodeId: ep.id,
              patchSummary: `将 ${shot.code} 音乐/色温/光位回调至 D2 全局锁定表`,
            },
          });
        }
      }

      if (!hasClicheRule) {
        for (const hit of detectClicheImageryHits(project, shot, cartridge)) {
          pushIssue({
            id: `qa-d3-cliche-${ep.id}-${shot.id}-${hit.entry.id}`,
            ruleId: 'machine-d3-cliche-blacklist',
            source: 'rule_engine',
            category: 'D3 俗套意象黑名单拦截',
            severity: 'critical',
            title: `${ep.id} ${shot.code} 命中俗套意象黑名单「${hit.matchedTerm}」`,
            fieldPath: `${ep.id}.shots.${shot.code}.${hit.fieldLocation}`,
            targetType: 'shot',
            targetId: shot.id,
            episodeId: ep.id,
            targetLabel: `${ep.id} / ${shot.code}`,
            evidence: `字段 ${hit.fieldLocation} 命中俗套意象「${hit.entry.term}」。`,
            suggestedFix: hit.imageryReplacementHint,
          });
        }
      }

      if (!hasLensRule) {
        for (const lensErr of validateLensGrammar(shot, prevShotMap.get(shot.id), cartridge)) {
          pushIssue({
            id: `qa-d4-lens-${ep.id}-${shot.id}-${lensErr.kind}`,
            ruleId: 'machine-d4-lens-grammar',
            source: 'rule_engine',
            category: 'D4 镜头语言模板化',
            severity: 'critical',
            title: lensErr.message,
            fieldPath: `${ep.id}.shots.${shot.code}.${lensErr.kind === 'invalid_fov' ? 'fovDeg' : 'shotScale'}`,
            targetType: 'shot',
            targetId: shot.id,
            episodeId: ep.id,
            targetLabel: `${ep.id} / ${shot.code}`,
            evidence: lensErr.message,
            suggestedFix: '切换至离散 FOV（84°/63°/47°/29°/18°/12°）、拉开景别阶梯、清理空泛器材词并保留单一运镜。',
          });
        }
      }

      const activePv = getActivePromptVersion(shot);
      const h3Prompt = activePv?.providerPromptsEn?.minimax_h3?.prompt?.trim();
      if (h3Prompt) {
        for (const h3Err of validateH3PromptCompliance(project, ep, shot, h3Prompt, cartridge)) {
          pushIssue({
            id: `qa-d1-h3-${ep.id}-${shot.id}-${h3Err.kind}`,
            ruleId: 'machine-d1-h3-template-drift',
            source: 'rule_engine',
            category: 'D1 H3 确定性编译同构校验',
            severity: h3Err.severity === 'warning' ? 'warning' : 'critical',
            title: h3Err.message,
            fieldPath: `${ep.id}.shots.${shot.code}.promptVersions.minimax_h3`,
            targetType: 'prompt',
            targetId: shot.id,
            episodeId: ep.id,
            targetLabel: `${ep.id} / ${shot.code}`,
            evidence: h3Err.message,
            suggestedFix: '运行确定性编译器重新注入 H3 模板结构、独立首镜 [Shot 1]、风格总起句与 D2 音乐锁定。',
            fixPayload: {
              type: 'recompile_prompt',
              targetId: shot.id,
              episodeId: ep.id,
              patchSummary: `确定性重注入 ${shot.code} H3 模板与 [Shot 1]`,
            },
          });
        }
      }
    }
  }

  for (const prev of project.qaIssues) {
    if (prev.source === 'ai_review' && prev.status !== 'resolved') {
      issues.push(prev);
    }
  }

  return issues;
}

/**
 * Applies a human-confirmed QA fix cleanly (PRD 8: AI/QA never silently mutates data).
 */
export function applyConfirmedQAFix(
  project: Project,
  cartridge: SkillCartridge | null,
  issueId: string
): Project {
  const issue = project.qaIssues.find((i) => i.id === issueId);
  if (!issue || !issue.fixPayload) return project;

  const { type, targetId, episodeId, value } = issue.fixPayload;
  const now = new Date().toISOString();
  let updated: Project = { ...project, updatedAt: now };

  const mapEpisode = (fn: (ep: Episode) => Episode) => ({
    ...updated,
    episodes: updated.episodes.map((ep) =>
      !episodeId || ep.id === episodeId ? fn(ep) : ep
    ),
  });

  if (type === 'lock_decision') {
    updated = {
      ...updated,
      visualConstitution: {
        ...updated.visualConstitution,
        keyDecisions: updated.visualConstitution.keyDecisions.map((d) =>
          d.id === targetId ? { ...d, status: '已锁定', updatedAt: now } : d
        ),
      },
    };
  } else if (type === 'align_axis') {
    updated = mapEpisode((ep) => ({
      ...ep,
      shots: ep.shots.map((s) =>
        s.id === targetId
          ? {
              ...s,
              axisSide: 'A侧（标准轴线内）',
              blocking: { ...s.blocking, cameraY: Math.max(62, s.blocking.cameraY) },
            }
          : s
      ),
    }));
  } else if (type === 'sync_shot_lighting' && value) {
    updated = mapEpisode((ep) => ({
      ...ep,
      shots: ep.shots.map((s) => (s.id === targetId ? { ...s, lighting: value } : s)),
    }));
  } else if (type === 'link_scene_location') {
    updated = mapEpisode((ep) => ({
      ...ep,
      shots: ep.shots.map((s) => {
        if (s.id !== targetId) return s;
        const valid = s.linkedAssetIds.filter((id) => updated.assets.some((a) => a.id === id));
        const sc = ep.scenes.find((scene) => scene.id === s.sceneId);
        if (sc?.locationAssetId && !valid.includes(sc.locationAssetId)) {
          valid.unshift(sc.locationAssetId);
        }
        return { ...s, linkedAssetIds: valid };
      }),
    }));
  } else if (type === 'normalize_wardrobe' && value) {
    const pairs = value.split('|').map((entry) => entry.split('=>'));
    updated = mapEpisode((ep) => ({
      ...ep,
      shots: ep.shots.map((s) => {
        if (s.id !== targetId) return s;
        let nextAction = s.action;
        let nextComp = s.composition;
        let nextCont = s.continuityNotes;
        for (const [wrong, right] of pairs) {
          if (wrong && right) {
            nextAction = nextAction.replaceAll(wrong, right);
            nextComp = nextComp.replaceAll(wrong, right);
            nextCont = nextCont.replaceAll(wrong, right);
          }
        }
        return { ...s, action: nextAction, composition: nextComp, continuityNotes: nextCont };
      }),
    }));
  } else if (type === 'fix_shot_contradiction') {
    updated = mapEpisode((ep) => ({
      ...ep,
      shots: ep.shots.map((s) => (s.id === targetId ? { ...s, cameraMovement: '手持跟拍' } : s)),
    }));
  } else if (type === 'declare_scene_variation' && value) {
    updated = mapEpisode((ep) => ({
      ...ep,
      scenes: ep.scenes.map((sc) =>
        sc.id === targetId ? { ...sc, declaredVariation: value } : sc
      ),
    }));
  } else if (type === 'clear_unregistered_asset_state' && value) {
    updated = mapEpisode((ep) => ({
      ...ep,
      shots: ep.shots.map((s) => {
        if (s.id !== targetId || !s.assetStates) return s;
        const nextStates = { ...s.assetStates };
        delete nextStates[value];
        return {
          ...s,
          assetStates: Object.keys(nextStates).length > 0 ? nextStates : undefined,
        };
      }),
    }));
  } else if (type === 'inherit_scene_spatial_baseline' && value) {
    updated = mapEpisode((ep) => ({
      ...ep,
      scenes: ep.scenes.map((sc) =>
        sc.id === targetId ? { ...sc, spatialLayout: value } : sc
      ),
    }));
  } else if (type === 'lock_episode_structure') {
    updated = mapEpisode((ep) => {
      const lock = computeLockedEpisodeStructurePlan(updated, ep, cartridge, now);
      const lockedEp = applyStructureLockToEpisode(ep, lock);
      return {
        ...lockedEp,
        stateLedger: syncEpisodeStateLedger(updated, lockedEp),
      };
    });
  } else if (type === 'register_design_whitespace' && value) {
    updated = mapEpisode((ep) => ({
      ...ep,
      stateLedger: markStateLineAsDesignWhiteSpace(ep.stateLedger ?? [], targetId, value),
    }));
  } else if (type === 'strip_exposition_dialogue') {
    updated = mapEpisode((ep) => {
      if (value === 'scene') {
        const nextVetoes = [...(ep.expositionVetoes ?? [])];
        const nextScenes = ep.scenes.map((sc) => {
          if (sc.id !== targetId) return sc;
          const pruned = pruneExpositionDialogueInSceneSegment(
            sc.id,
            sc.scriptSegment,
            `${sc.lightingNote} ${sc.spatialLayout}`
          );
          nextVetoes.push(...pruned.vetoes);
          return { ...sc, scriptSegment: pruned.cleanedScriptSegment };
        });
        return { ...ep, scenes: nextScenes, expositionVetoes: nextVetoes };
      }
      return {
        ...ep,
        shots: ep.shots.map((sh) => {
          if (sh.id !== targetId) return sh;
          const prevDialogue = sh.dialogue?.trim() || '';
          return {
            ...sh,
            dialogue: undefined,
            continuityNotes: prevDialogue
              ? `${sh.continuityNotes} [S5已删冗余对白：${prevDialogue}]`.trim()
              : sh.continuityNotes,
          };
        }),
      };
    });
  } else if (type === 'sync_shot_state_ledger_refs') {
    updated = mapEpisode((ep) => {
      const syncedLedger = ep.stateLedger?.length
        ? ep.stateLedger
        : syncEpisodeStateLedger(updated, ep);
      const epWithLedger = { ...ep, stateLedger: syncedLedger };
      return {
        ...epWithLedger,
        shots: ep.shots.map((sh) =>
          sh.id === targetId
            ? {
                ...sh,
                stateLedgerRefs: resolveDefaultShotLedgerRefs(
                  epWithLedger,
                  sh.sceneId,
                  sh.linkedAssetIds
                ),
              }
            : sh
        ),
      };
    });
  } else if (type === 'sync_shot_global_locks') {
    updated = mapEpisode((ep) => {
      const locks = resolveGlobalCraftLocks(updated, ep, cartridge);
      const expectedMusic = resolveShotMusicCue(locks, ep.scenes[0]?.id ?? '');
      return {
        ...ep,
        shots: ep.shots.map((s) => {
          if (s.id !== targetId) return s;
          const sceneCue = resolveShotMusicCue(locks, s.sceneId) || expectedMusic;
          const scene = ep.scenes.find((sc) => sc.id === s.sceneId);
          const cleanedAudio =
            sceneCue.toUpperCase() === 'N/A' && s.audioNotes
              ? s.audioNotes
                  .replace(/(?:配乐|背景音乐|BGM|低鸣|弦乐|钢琴曲|合成器长音)/gi, '环境物理底噪')
              : s.audioNotes;
          const nextLighting =
            scene?.lightingNote?.trim() || locks.lightingBaseline || s.lighting;
          const nextFov = resolveShotFovDeg(s);
          return {
            ...s,
            fovDeg: nextFov,
            lighting: nextLighting,
            ...(cleanedAudio !== undefined ? { audioNotes: cleanedAudio } : {}),
          };
        }),
      };
    });
  } else if (type === 'recompile_prompt') {
    updated = mapEpisode((ep) => ({
      ...ep,
      shots: ep.shots.map((s) => {
        if (s.id !== targetId) return s;
        const compiled = compileShotPrompt(updated, ep, s, cartridge);
        const activePrev = getActivePromptVersion(s);
        const prevH3 = activePrev?.providerPromptsEn?.minimax_h3?.prompt;
        const nextH3 = prevH3
          ? compileMinimaxH3Prompt({
              project: updated,
              episode: ep,
              shot: s,
              cartridge,
              rawLlmH3Prompt: prevH3,
            })
          : undefined;
        const nextVer = s.promptVersions.reduce((m, pv) => Math.max(m, pv.version), 0) + 1;
        return {
          ...s,
          staleReason: undefined,
          activePromptVersion: nextVer,
          promptVersions: [
            ...s.promptVersions,
            {
              id: `pv-${s.id}-v${nextVer}`,
              version: nextVer,
              createdAt: now,
              author: '确定性编译器（人工确认）',
              note: '响应 QA 检查重新确定性编译同步版本',
              sourceHash: compiled.sourceHash,
              isManualOverride: false,
              masterPrompt: compiled.masterPrompt,
              negativeConstraints: compiled.negativeConstraints,
              continuityConstraints: compiled.continuityConstraints,
              ...(nextH3
                ? {
                    providerPromptsEn: {
                      minimax_h3: { prompt: nextH3, sourceHash: compiled.sourceHash },
                    },
                  }
                : {}),
            },
          ],
        };
      }),
    }));
  }

  return {
    ...updated,
    qaIssues: runGovernanceQA(updated, cartridge),
    activityLog: [
      {
        id: `act-${Date.now().toString(36)}`,
        timestamp: now,
        actor: '创作者（QA 确认）',
        category: 'qa',
        summary: `已人工确认并应用修复：${issue.title}`,
      },
      ...updated.activityLog,
    ],
  };
}

/**
 * Dailies / Take Review Engine (PRD v1.1 Section 3.6 & 5.2).
 * Evaluates a returned take against Shot Contract (axis, eyeline, asset consistency) and
 * Visual Constitution (palette/lighting alignment).
 * Any hard defect rejects the take and increments stage revision count (capped at 3).
 */
export function evaluateAndRecordTakeReview(
  project: Project,
  cartridge: SkillCartridge | null,
  episodeId: string,
  takeId: string
): {
  status: 'approved' | 'rejected';
  reasons: string[];
  escalateToHuman: boolean;
  updatedProject: Project;
} {
  const episode = project.episodes.find((ep) => ep.id === episodeId);
  const take = episode?.takes.find((t) => t.id === takeId);
  const shot = episode?.shots.find((s) => s.id === take?.shotId);

  if (!episode || !take || !shot) {
    throw new Error('未找到对应的分集、镜头或毛片 Take。');
  }

  const reasons: string[] = [];
  if (take.axisObserved !== shot.axisSide) {
    reasons.push(`越轴穿帮：毛片实测为「${take.axisObserved}」，违背分镜契约「${shot.axisSide}」`);
  }
  if (take.eyelineObserved !== shot.eyelineDirection) {
    reasons.push(`视线不匹配：毛片实测「${take.eyelineObserved}」，违背分镜契约「${shot.eyelineDirection}」`);
  }
  if (!take.assetConsistent) {
    reasons.push('资产穿帮：人物服装/道具状态与定版参考权威不一致');
  }
  if (!take.paletteAligned) {
    reasons.push('偏离视觉宪法：色板、光比或色温与定稿宪法不符');
  }

  const status: 'approved' | 'rejected' = reasons.length === 0 ? 'approved' : 'rejected';
  const currentRev = episode.stageRevisions.dailies_review ?? 0;
  const nextRev = status === 'rejected' ? currentRev + 1 : currentRev;
  const maxRev = getStageDefinition('dailies_review').maxRevisions;
  const escalateToHuman = nextRev >= maxRev && status === 'rejected';
  const now = new Date().toISOString();

  const updatedBase: Project = {
    ...project,
    updatedAt: now,
    episodes: project.episodes.map((ep) =>
      ep.id !== episodeId
        ? ep
        : {
            ...ep,
            stageRevisions: { ...ep.stageRevisions, dailies_review: nextRev },
            takes: ep.takes.map((t) =>
              t.id === takeId
                ? {
                    ...t,
                    reviewStatus: status,
                    rejectionReason: reasons.length > 0 ? reasons.join('；') : undefined,
                    reviewedAt: now,
                  }
                : t
            ),
          }
    ),
    activityLog: [
      {
        id: `act-${Date.now().toString(36)}`,
        timestamp: now,
        actor: '审片校验通道',
        category: 'dailies',
        summary:
          status === 'approved'
            ? `${episode.id} ${shot.code} Take #${take.takeNumber} 审片通过（轴线/视线/资产/宪法全匹配）。`
            : `${episode.id} ${shot.code} Take #${take.takeNumber} 审片打回重拍（第 ${nextRev}/${maxRev} 次）：${reasons.join('；')}${
                escalateToHuman ? '【已达上限，升级人工介入】' : ''
              }`,
      },
      ...project.activityLog,
    ],
  };

  return {
    status,
    reasons,
    escalateToHuman,
    updatedProject: {
      ...updatedBase,
      qaIssues: runGovernanceQA(updatedBase, cartridge),
    },
  };
}

/**
 * Single Unified Checkpoint Write Gateway (PRD v1.1 Section 3.6).
 * Hard error if attempting to write `completed` on a `gated` stage without `humanApproved: true`.
 * Old checkpoints are archived append-only into `checkpointHistory`.
 */
export function writeCheckpoint(
  project: Project,
  params: {
    stageId: PipelineStageId;
    episodeId?: string;
    status: CheckpointRecord['status'];
    completedUnits: string[];
    humanApproved: boolean;
    notes?: string;
  }
): Project {
  const stageDef = getStageDefinition(params.stageId);
  if (stageDef.checkpointPolicy === 'gated' && params.status === 'completed' && !params.humanApproved) {
    throw new Error(
      `硬错误拦截：阶段「${stageDef.label}」为 gated 人工关卡，未获人工批准严禁写入 completed 检查点。`
    );
  }

  const now = new Date().toISOString();
  const prevSame = project.checkpoints.find(
    (c) => c.stageId === params.stageId && c.episodeId === params.episodeId
  );

  const record: CheckpointRecord = {
    id: `CKP-${Date.now().toString(36).toUpperCase()}`,
    level: stageDef.level,
    episodeId: params.episodeId,
    stageId: params.stageId,
    status: params.status,
    artifactHash: computeDeterministicHash(
      JSON.stringify({
        stageId: params.stageId,
        episodeId: params.episodeId,
        completedUnits: params.completedUnits,
        updatedAt: project.updatedAt,
      })
    ),
    completedUnits: params.completedUnits,
    humanApproved: params.humanApproved,
    revisionCount: (prevSame?.revisionCount ?? 0) + (params.status === 'needs_revision' ? 1 : 0),
    notes: params.notes,
    writtenAt: now,
  };

  const remaining = project.checkpoints.filter(
    (c) => !(c.stageId === params.stageId && c.episodeId === params.episodeId)
  );

  return {
    ...project,
    currentStage: params.stageId,
    updatedAt: now,
    checkpoints: [record, ...remaining],
    checkpointHistory: prevSame ? [prevSame, ...project.checkpointHistory] : project.checkpointHistory,
  };
}
