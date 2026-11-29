import type {
  AIModelConfig,
  AIPrepProposal,
  AIProviderStatusItem,
  AISceneBreakdownProposal,
  AIShotStoryboardProposal,
  AssetType,
  AxisSide,
  CameraMovement,
  Episode,
  EyelineDirection,
  Project,
  QAIssue,
  QASeverity,
  Scene,
  ShotScale,
  SkillCartridge,
} from '../types/studio';
import { assembleContinuitySheet } from './memoryEngine';

export const DEFAULT_AI_MODEL_CONFIG: AIModelConfig = {
  provider: 'gemini',
  model: 'gemini-4-hydrogen',
};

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
const VALID_AXES = new Set<AxisSide>([
  'A侧（标准轴线内）',
  'B侧（跨轴反转）',
  '中性轴线',
]);
const VALID_EYELINES = new Set<EyelineDirection>([
  '向画面右侧',
  '向画面左侧',
  '直视镜头',
  '向下凝视',
  '向上仰望',
]);
const VALID_ASSET_TYPES = new Set<AssetType>(['character', 'location', 'prop']);

function sanitizeScale(val: unknown): ShotScale {
  return VALID_SCALES.has(val as ShotScale) ? (val as ShotScale) : 'MS';
}

function sanitizeMovement(val: unknown): CameraMovement {
  return VALID_MOVEMENTS.has(val as CameraMovement) ? (val as CameraMovement) : '固定机位';
}

function sanitizeAxis(val: unknown): AxisSide {
  return VALID_AXES.has(val as AxisSide) ? (val as AxisSide) : 'A侧（标准轴线内）';
}

function sanitizeEyeline(val: unknown): EyelineDirection {
  return VALID_EYELINES.has(val as EyelineDirection) ? (val as EyelineDirection) : '向画面左侧';
}

function sanitizeAssetType(val: unknown): AssetType {
  return VALID_ASSET_TYPES.has(val as AssetType) ? (val as AssetType) : 'prop';
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    const errText =
      typeof data.error === 'string' && data.error.trim()
        ? data.error
        : `服务端请求失败（HTTP ${resp.status}）`;
    throw new Error(errText);
  }
  return data as T;
}

function formatModelLabel(provider?: string, model?: string): string {
  const m = model || DEFAULT_AI_MODEL_CONFIG.model;
  if (!provider) return m;
  return `${provider} / ${m}`;
}

export async function fetchAIProviders(): Promise<AIProviderStatusItem[]> {
  const resp = await fetch('/api/ai/providers');
  const data = (await resp.json().catch(() => ({}))) as { providers?: AIProviderStatusItem[] };
  if (!resp.ok || !Array.isArray(data.providers)) {
    throw new Error(`无法读取模型服务配置（HTTP ${resp.status}）`);
  }
  return data.providers;
}

export async function testAIModelConnection(aiConfig: AIModelConfig): Promise<{
  ok: true;
  provider: string;
  model: string;
  latencyMs: number;
}> {
  return postJson<{ ok: true; provider: string; model: string; latencyMs: number }>('/api/ai/test', {
    aiConfig,
  });
}

export async function fetchProviderModelList(aiConfig: AIModelConfig): Promise<{
  provider: string;
  endpointHost: string;
  models: string[];
}> {
  return postJson<{ provider: string; endpointHost: string; models: string[] }>('/api/ai/models', {
    aiConfig,
  });
}

/**
 * 1. Prep-Stage AI Structured Analysis:
 * Strictly translates user-supplied project synopsis into a reviewable proposal
 * (routing recommendation, visual constitution draft, project extensions, character profiles with quotes, draft assets).
 */
export async function requestAIPrepProposal(params: {
  project: Project;
  cartridge: SkillCartridge | null;
  synopsisOverride?: string;
  userDirective?: string;
  aiConfig?: AIModelConfig;
}): Promise<AIPrepProposal> {
  const { project, cartridge, synopsisOverride, userDirective, aiConfig } = params;
  const synopsis = (synopsisOverride ?? project.synopsis).trim();
  if (!synopsis) {
    throw new Error('请先填写原始剧情梗概或品牌 Brief，再执行 AI 筹备解析。');
  }

  const data = await postJson<{
    provider?: string;
    model: string;
    createdAt: string;
    proposal: Record<string, unknown>;
  }>('/api/generate/prep', {
    projectTitle: project.title,
    synopsis,
    aspectRatio: project.aspectRatio,
    targetDurationSec: project.targetDurationSec,
    userDirective: userDirective?.trim() || undefined,
    aiConfig,
    cartridge: cartridge
      ? {
          id: cartridge.manifest.id,
          name: cartridge.manifest.name,
          routing: cartridge.routing,
          schemaFields: cartridge.schema.fields.filter((f) => f.level === 'project'),
          budget: cartridge.budget,
        }
      : null,
    existingAssets: project.assets.map((a) => ({
      code: a.code,
      name: a.name,
      type: a.type,
      status: a.status,
    })),
  });

  const raw = data.proposal ?? {};
  const rawProfiles = Array.isArray(raw.characterProfiles) ? raw.characterProfiles : [];
  const rawAssets = Array.isArray(raw.assetsDraft) ? raw.assetsDraft : [];
  const rawExt = Array.isArray(raw.projectExtensionsDraft) ? raw.projectExtensionsDraft : [];

  return {
    summary: String(raw.summary || '已完成原始内容的筹备期结构化解析，请勾选需要应用的提案项。'),
    model: formatModelLabel(data.provider, data.model),
    createdAt: data.createdAt || new Date().toISOString(),
    routingRecommendation: raw.routingRecommendation
      ? {
          genrePrimary: String((raw.routingRecommendation as Record<string, unknown>).genrePrimary || ''),
          emotionPrimary: String((raw.routingRecommendation as Record<string, unknown>).emotionPrimary || ''),
          formatPrimary: String((raw.routingRecommendation as Record<string, unknown>).formatPrimary || ''),
          constraintTags: Array.isArray(
            (raw.routingRecommendation as Record<string, unknown>).constraintTags
          )
            ? ((raw.routingRecommendation as Record<string, unknown>).constraintTags as unknown[]).map(
                String
              )
            : [],
          rationale: String((raw.routingRecommendation as Record<string, unknown>).rationale || ''),
        }
      : undefined,
    visualConstitutionDraft: raw.visualConstitutionDraft
      ? {
          coreTheme: String((raw.visualConstitutionDraft as Record<string, unknown>).coreTheme || ''),
          toneAndPacing: String(
            (raw.visualConstitutionDraft as Record<string, unknown>).toneAndPacing || ''
          ),
          visualGrammar: String(
            (raw.visualConstitutionDraft as Record<string, unknown>).visualGrammar || ''
          ),
          colorScript: String(
            (raw.visualConstitutionDraft as Record<string, unknown>).colorScript || ''
          ),
          lightingRatio: String(
            (raw.visualConstitutionDraft as Record<string, unknown>).lightingRatio || ''
          ),
          colorTempSpec: String(
            (raw.visualConstitutionDraft as Record<string, unknown>).colorTempSpec || ''
          ),
          focalLengthSpec: String(
            (raw.visualConstitutionDraft as Record<string, unknown>).focalLengthSpec || ''
          ),
          lightingRules: String(
            (raw.visualConstitutionDraft as Record<string, unknown>).lightingRules || ''
          ),
          cameraRules: String(
            (raw.visualConstitutionDraft as Record<string, unknown>).cameraRules || ''
          ),
          continuityRules: String(
            (raw.visualConstitutionDraft as Record<string, unknown>).continuityRules || ''
          ),
        }
      : undefined,
    projectExtensionsDraft: rawExt
      .map((item) => ({
        key: String((item as Record<string, unknown>).key || '').trim(),
        value: String((item as Record<string, unknown>).value || '').trim(),
      }))
      .filter((x) => x.key && x.value),
    characterProfiles: rawProfiles
      .map((p) => ({
        name: String((p as Record<string, unknown>).name || '').trim(),
        roleInStory: String((p as Record<string, unknown>).roleInStory || '').trim(),
        motivation: String((p as Record<string, unknown>).motivation || '').trim(),
        visualAnchor: String((p as Record<string, unknown>).visualAnchor || '').trim(),
        sourceQuote: String((p as Record<string, unknown>).sourceQuote || '').trim(),
      }))
      .filter((p) => p.name),
    assetsDraft: rawAssets
      .map((a, idx) => {
        const rec = a as Record<string, unknown>;
        const attrs = Array.isArray(rec.attributes)
          ? rec.attributes
              .map((kv) => ({
                key: String((kv as Record<string, unknown>).key || '').trim(),
                value: String((kv as Record<string, unknown>).value || '').trim(),
              }))
              .filter((kv) => kv.key && kv.value)
          : [];
        const assetType = sanitizeAssetType(rec.type);
        const prefix =
          assetType === 'character' ? 'CHR' : assetType === 'location' ? 'LOC' : 'PRP';
        return {
          code: String(rec.code || `${prefix}-${String(idx + 1).padStart(2, '0')}`).trim(),
          name: String(rec.name || '').trim(),
          type: assetType,
          summary: String(rec.summary || '').trim(),
          referenceAuthority: String(rec.referenceAuthority || '').trim(),
          tags: Array.isArray(rec.tags) ? rec.tags.map(String).filter(Boolean) : [],
          attributes: attrs,
        };
      })
      .filter((a) => a.name),
  };
}

/**
 * 2. Episode-Stage AI Scene Breakdown:
 * Translates episode.inputScript into physical scenes + cast list + episode extension fields.
 */
export async function requestAISceneBreakdown(params: {
  project: Project;
  episode: Episode;
  cartridge: SkillCartridge | null;
  userDirective?: string;
  aiConfig?: AIModelConfig;
}): Promise<AISceneBreakdownProposal> {
  const { project, episode, cartridge, userDirective, aiConfig } = params;
  if (!episode.inputScript.trim()) {
    throw new Error('请先输入本集剧情原文，再执行 AI 智能拆场。');
  }

  const sheet = assembleContinuitySheet(project, episode.id);
  const validAssetIds = new Set(project.assets.map((a) => a.id));

  const data = await postJson<{
    provider?: string;
    model: string;
    createdAt: string;
    proposal: Record<string, unknown>;
  }>('/api/generate/scenes', {
    projectTitle: project.title,
    episodeId: episode.id,
    episodeTitle: episode.title,
    inputScript: episode.inputScript,
    visualConstitution: project.visualConstitution,
    routingSheet: project.routingSheet,
    continuitySheet: sheet.items,
    assets: project.assets.map((a) => ({
      id: a.id,
      code: a.code,
      name: a.name,
      type: a.type,
      summary: a.summary,
    })),
    cartridge: cartridge
      ? {
          name: cartridge.manifest.name,
          budget: cartridge.budget,
          episodeSchemaFields: cartridge.schema.fields.filter((f) => f.level === 'episode'),
        }
      : null,
    userDirective: userDirective?.trim() || undefined,
    aiConfig,
  });

  const raw = data.proposal ?? {};
  const rawScenes = Array.isArray(raw.scenes) ? raw.scenes : [];
  const rawExt = Array.isArray(raw.episodeExtensionsDraft) ? raw.episodeExtensionsDraft : [];
  const rawCast = Array.isArray(raw.recommendedCastAssetIds) ? raw.recommendedCastAssetIds : [];

  return {
    episodeId: episode.id,
    summary: String(raw.summary || `已从 ${episode.id} 剧情原文拆解出物理场次提案，请确认后落盘。`),
    model: formatModelLabel(data.provider, data.model),
    createdAt: data.createdAt || new Date().toISOString(),
    recommendedCastAssetIds: rawCast.map(String).filter((id) => validAssetIds.has(id)),
    episodeExtensionsDraft: rawExt
      .map((item) => ({
        key: String((item as Record<string, unknown>).key || '').trim(),
        value: String((item as Record<string, unknown>).value || '').trim(),
      }))
      .filter((x) => x.key && x.value),
    scenes: rawScenes.map((sc, idx) => {
      const r = sc as Record<string, unknown>;
      const locId = String(r.locationAssetId || '');
      const refIds = Array.isArray(r.referencedAssetIds)
        ? r.referencedAssetIds.map(String).filter((id) => validAssetIds.has(id))
        : [];
      const intExtRaw = String(r.intExt || '内景');
      const intExt: '内景' | '外景' | '内外景' =
        intExtRaw === '外景' || intExtRaw === '内外景' ? intExtRaw : '内景';
      return {
        id: String(r.id || `SC-${String(idx + 1).padStart(2, '0')}`),
        title: String(r.title || `场次 ${idx + 1}`),
        locationAssetId: validAssetIds.has(locId) ? locId : '',
        intExt,
        timeOfDay: String(r.timeOfDay || '日'),
        weather: String(r.weather || '晴'),
        lightingNote: String(r.lightingNote || project.routingSheet.lightingDirection),
        dramaticGoal: String(r.dramaticGoal || ''),
        spatialLayout: String(r.spatialLayout || ''),
        scriptSegment: String(r.scriptSegment || ''),
        referencedAssetIds: refIds,
      };
    }),
  };
}

/**
 * 3. Scene-to-Shot AI Storyboard Generation:
 * Generates a coherent shot list for a specific scene respecting 180° axis, routingSheet & continuitySheet.
 */
export async function requestAIShotStoryboard(params: {
  project: Project;
  episode: Episode;
  scene: Scene;
  cartridge: SkillCartridge | null;
  targetShotCount?: number;
  userDirective?: string;
  aiConfig?: AIModelConfig;
}): Promise<AIShotStoryboardProposal> {
  const { project, episode, scene, cartridge, targetShotCount = 4, userDirective, aiConfig } = params;
  const sheet = assembleContinuitySheet(project, episode.id);
  const validAssetIds = new Set(project.assets.map((a) => a.id));

  const data = await postJson<{
    provider?: string;
    model: string;
    createdAt: string;
    proposal: Record<string, unknown>;
  }>('/api/generate/shots', {
    projectTitle: project.title,
    aspectRatio: project.aspectRatio,
    episodeId: episode.id,
    scene,
    visualConstitution: project.visualConstitution,
    routingSheet: project.routingSheet,
    continuitySheet: sheet.items,
    assets: project.assets.map((a) => ({
      id: a.id,
      code: a.code,
      name: a.name,
      type: a.type,
      summary: a.summary,
      attributes: a.attributes,
    })),
    cartridge: cartridge
      ? {
          name: cartridge.manifest.name,
          budget: cartridge.budget,
          directorMethod: cartridge.experts[0]?.method || '',
        }
      : null,
    targetShotCount,
    userDirective: userDirective?.trim() || undefined,
    aiConfig,
  });

  const raw = data.proposal ?? {};
  const rawShots = Array.isArray(raw.shots) ? raw.shots : [];

  return {
    episodeId: episode.id,
    sceneId: scene.id,
    summary: String(raw.summary || `已为 ${scene.id}「${scene.title}」生成连贯分镜表提案，请勾选写入。`),
    model: formatModelLabel(data.provider, data.model),
    createdAt: data.createdAt || new Date().toISOString(),
    shots: rawShots.map((sh, idx) => {
      const r = sh as Record<string, unknown>;
      const rawDur = Number(r.durationSec);
      const durationSec = Number.isFinite(rawDur) ? Math.min(12, Math.max(2, Math.round(rawDur))) : 5;
      const linked = Array.isArray(r.linkedAssetIds)
        ? r.linkedAssetIds.map(String).filter((id) => validAssetIds.has(id))
        : [];
      if (linked.length === 0 && scene.locationAssetId && validAssetIds.has(scene.locationAssetId)) {
        linked.push(scene.locationAssetId);
      }
      return {
        title: String(r.title || `镜头 ${idx + 1}`),
        narrativeGroupId: String(r.narrativeGroupId || `NG-${scene.id}`),
        narrativePurpose: String(r.narrativePurpose || '推进本场叙事与情绪'),
        shotScale: sanitizeScale(r.shotScale),
        cameraPosition: String(r.cameraPosition || '标准平视 A 侧机位'),
        cameraAngle: String(r.cameraAngle || '平视'),
        cameraMovement: sanitizeMovement(r.cameraMovement),
        composition: String(r.composition || '三分法稳定构图'),
        subjectPlacement: String(r.subjectPlacement || '主体居中偏右'),
        action: String(r.action || ''),
        performance: String(r.performance || '克制自然'),
        emotion: String(r.emotion || '专注'),
        spatialRelation: String(r.spatialRelation || scene.spatialLayout || '维持本场主轴线方位'),
        axisSide: sanitizeAxis(r.axisSide),
        eyelineDirection: sanitizeEyeline(r.eyelineDirection),
        lighting: String(r.lighting || scene.lightingNote || project.routingSheet.lightingDirection),
        colorPalette: String(r.colorPalette || project.visualConstitution.colorScript),
        visualStyle: String(r.visualStyle || project.visualConstitution.visualGrammar),
        inPoint: String(r.inPoint || '承接前镜动作入点'),
        outPoint: String(r.outPoint || '动作落定出点'),
        durationSec,
        editTransition: String(r.editTransition || '动接动硬切'),
        continuityNotes: String(r.continuityNotes || '保持已定版服装与空间轴线一致'),
        linkedAssetIds: linked,
      };
    }),
  };
}

/**
 * 4. Cloud AI Deep Continuity QA Audit:
 * Calls /api/qa/analyze and returns human-reviewable QAIssue items (never silently mutates data).
 */
export async function requestAIContinuityQA(params: {
  project: Project;
  episode: Episode | undefined;
  aiConfig?: AIModelConfig;
}): Promise<{ model: string; issues: QAIssue[] }> {
  const { project, episode, aiConfig } = params;
  const snapshot = {
    projectTitle: project.title,
    aspectRatio: project.aspectRatio,
    targetDurationSec: project.targetDurationSec,
    visualConstitution: project.visualConstitution,
    routingSheet: project.routingSheet,
    assets: project.assets.map((a) => ({
      id: a.id,
      code: a.code,
      name: a.name,
      type: a.type,
      status: a.status,
      attributes: a.attributes,
    })),
    memoryFacts: project.memory.facts.filter((f) => !f.archived).slice(0, 16),
    episode: episode
      ? {
          id: episode.id,
          title: episode.title,
          scenes: episode.scenes,
          shots: episode.shots.map((s) => ({
            id: s.id,
            code: s.code,
            sceneId: s.sceneId,
            title: s.title,
            shotScale: s.shotScale,
            cameraMovement: s.cameraMovement,
            axisSide: s.axisSide,
            eyelineDirection: s.eyelineDirection,
            action: s.action,
            lighting: s.lighting,
            durationSec: s.durationSec,
            linkedAssetIds: s.linkedAssetIds,
            continuityNotes: s.continuityNotes,
          })),
        }
      : null,
  };

  const data = await postJson<{
    provider?: string;
    model: string;
    issues: Record<string, unknown>[];
  }>('/api/qa/analyze', { projectSnapshot: snapshot, aiConfig });

  const validTargetTypes = new Set<QAIssue['targetType']>([
    'project',
    'asset',
    'scene',
    'shot',
    'prompt',
    'memory',
    'take',
  ]);
  const validSeverities = new Set<QASeverity>(['critical', 'warning', 'suggestion']);

  const mapped: QAIssue[] = (Array.isArray(data.issues) ? data.issues : []).map((raw, idx) => {
    const sev = validSeverities.has(raw.severity as QASeverity)
      ? (raw.severity as QASeverity)
      : 'warning';
    const tType = validTargetTypes.has(raw.targetType as QAIssue['targetType'])
      ? (raw.targetType as QAIssue['targetType'])
      : 'project';
    const suggestedFix = String(raw.suggestedFix || '').trim();
    const downgraded = sev === 'critical' && !suggestedFix;
    return {
      id: `ai-qa-${Date.now().toString(36)}-${idx}`,
      ruleId: 'ai-continuity-audit',
      source: 'ai_review' as const,
      category: `AI 深度审查 · ${String(raw.category || '连续性与镜头逻辑')}`,
      severity: downgraded ? 'warning' : sev,
      downgradedFromCritical: downgraded || undefined,
      title: String(raw.title || 'AI 审查发现潜在连续性问题'),
      targetType: tType,
      targetId: String(raw.targetId || project.id),
      episodeId:
        tType === 'scene' || tType === 'shot' || tType === 'prompt' || tType === 'take'
          ? episode?.id
          : undefined,
      targetLabel: String(raw.targetLabel || project.title),
      fieldPath: String(raw.fieldPath || 'project.continuity'),
      evidence: String(raw.evidence || '由云端 AI 连续性审查模型检出'),
      suggestedFix: suggestedFix || '请导演人工复核对应分镜与资产设定。',
      status: 'open',
    };
  });

  return {
    model: formatModelLabel(data.provider, data.model),
    issues: mapped,
  };
}
