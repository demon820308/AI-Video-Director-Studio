import type {
  AIModelConfig,
  AIPrepAssetDraft,
  AIPrepProposal,
  AIProviderStatusItem,
  AISceneBreakdownProposal,
  AIShotDraft,
  AIShotStoryboardProposal,
  Asset,
  AssetType,
  AxisSide,
  BlockingDiagramData,
  CameraMovement,
  Episode,
  EyelineDirection,
  NarrativeGroupType,
  Project,
  QAIssue,
  QASeverity,
  Scene,
  Shot,
  ShotScale,
  SkillCartridge,
} from '../types/studio';
import { isTauri } from '@tauri-apps/api/core';
import { assembleContinuitySheet } from './memoryEngine';
import { buildCartridgeStageExpertsBrief } from './skillRuntime';
import { resolveCartridgeSoul } from '../packages/baseSouls';
import { callDesktopLlmEndpoint } from './desktopLlmBridge';
import {
  compileShotPrompt,
  getActivePromptVersion,
  getLinkedAssets,
  getProviderAdapter,
  hasUntranslatedH3Chinese,
  isCharacterTurnaroundAssetType,
  synthesizeAssetImagePrompt,
} from './compileEngine';
import { writeCheckpoint } from './governanceEngine';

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
const VALID_ASSET_TYPES = new Set<AssetType>(['character', 'wardrobe', 'location', 'prop']);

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

function getClientApiAuthHeaders(): Record<string, string> {
  try {
    if (typeof sessionStorage !== 'undefined') {
      const token = sessionStorage.getItem('avds_api_token')?.trim();
      if (token) return { 'x-avds-token': token };
    }
  } catch {
    // Ignore storage access restrictions in test/sandbox contexts
  }
  return {};
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  if (isTauri()) {
    return callDesktopLlmEndpoint<T>(url, (body ?? {}) as Record<string, unknown>);
  }
  const resp = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...getClientApiAuthHeaders(),
    },
    body: JSON.stringify(body),
  });
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    const errText =
      typeof data.error === 'string' && data.error.trim()
        ? data.error
        : `服务端请求失败（HTTP ${resp.status}）`;
    const err = new Error(errText) as Error & { status?: number };
    err.status = resp.status;
    throw err;
  }
  return data as T;
}

export async function executeSkillWithAI(payload: {
  skillId: string;
  skillName: string;
  systemInstruction: string;
  contextPayload: unknown;
  userDirective: string;
  aiConfig?: AIModelConfig;
}): Promise<{ mode?: string; provider?: string; model?: string; result: Record<string, unknown> }> {
  return postJson('/api/skills/execute', payload);
}

export async function assistCartridgeWithAI(payload: Record<string, unknown>): Promise<{
  mode?: string;
  source?: string;
  provider?: string;
  model?: string;
  result: Record<string, unknown>;
}> {
  return postJson('/api/cartridges/assist', payload);
}

function formatModelLabel(provider?: string, model?: string): string {
  const m = model || DEFAULT_AI_MODEL_CONFIG.model;
  if (!provider) return m;
  return `${provider} / ${m}`;
}

export async function fetchAIProviders(): Promise<AIProviderStatusItem[]> {
  const resp = await fetch('/api/ai/providers', {
    credentials: 'same-origin',
    headers: getClientApiAuthHeaders(),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    providers?: AIProviderStatusItem[];
    error?: string;
  };
  if (!resp.ok || !Array.isArray(data.providers)) {
    throw new Error(
      typeof data.error === 'string' && data.error.trim()
        ? data.error
        : `无法读取模型服务配置（HTTP ${resp.status}）`
    );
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
      ? (() => {
          const soul = resolveCartridgeSoul(cartridge);
          return {
            id: cartridge.manifest.id,
            name: cartridge.manifest.name,
            routing: cartridge.routing,
            schemaFields: cartridge.schema.fields.filter((f) => f.level === 'project'),
            budget: cartridge.budget,
            soul: {
              directorPrompt: soul.directorPrompts.prep,
              expertsBrief: buildCartridgeStageExpertsBrief(cartridge, 'prep'),
              aestheticDna: soul.aestheticDna,
            },
          };
        })()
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
      .map((p) => {
        const rec = p as Record<string, unknown>;
        const opt = (key: string) =>
          typeof rec[key] === 'string' && rec[key].trim() ? rec[key].trim() : undefined;
        return {
          name: String(rec.name || '').trim(),
          roleInStory: String(rec.roleInStory || '').trim(),
          motivation: String(rec.motivation || '').trim(),
          visualAnchor: String(rec.visualAnchor || '').trim(),
          sourceQuote: String(rec.sourceQuote || '').trim(),
          ...(opt('want') ? { want: opt('want') } : {}),
          ...(opt('need') ? { need: opt('need') } : {}),
          ...(opt('arc') ? { arc: opt('arc') } : {}),
          ...(opt('contradiction') ? { contradiction: opt('contradiction') } : {}),
        };
      })
      .filter((p) => p.name),
    assetsDraft: normalizePrepAssetsDraft(rawAssets),
  };
}

/** Normalizes raw AI prep asset drafts, supporting both array and object attributes plus summary fallbacks. */
export function normalizePrepAssetsDraft(rawAssets: unknown[]): AIPrepAssetDraft[] {
  return rawAssets
    .map((a, idx) => {
      const rec = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
      let attrs: Array<{ key: string; value: string }> = [];
      if (Array.isArray(rec.attributes)) {
        attrs = rec.attributes
          .map((kv) => {
            const item = (kv && typeof kv === 'object' ? kv : {}) as Record<string, unknown>;
            return {
              key: String(item.key || item.name || '').trim(),
              value: String(item.value || '').trim(),
            };
          })
          .filter((kv) => kv.key && kv.value);
      } else if (rec.attributes && typeof rec.attributes === 'object') {
        attrs = Object.entries(rec.attributes as Record<string, unknown>)
          .map(([k, v]) => ({ key: k.trim(), value: String(v ?? '').trim() }))
          .filter((kv) => kv.key && kv.value);
      }

      const assetType = sanitizeAssetType(rec.type);
      const prefix =
        assetType === 'character'
          ? 'CHR'
          : assetType === 'wardrobe'
          ? 'WRD'
          : assetType === 'location'
          ? 'LOC'
          : 'PRP';
      const referenceAuthority = isCharacterTurnaroundAssetType(assetType)
        ? 'character_sheet_ignore_studio_bg'
        : String(rec.referenceAuthority || '').trim();
      const rawSummary = String(
        rec.summary || rec.description || rec.visualAnchor || rec.appearance || ''
      ).trim();
      const summary =
        rawSummary ||
        attrs.map((kv) => `${kv.key}：${kv.value}`).join('，');
      return {
        code: String(rec.code || `${prefix}-${String(idx + 1).padStart(2, '0')}`).trim(),
        name: String(rec.name || '').trim(),
        type: assetType,
        summary,
        referenceAuthority,
        tags: Array.isArray(rec.tags) ? rec.tags.map(String).filter(Boolean) : [],
        attributes: attrs,
      };
    })
    .filter((a) => a.name);
}

/** Converts AI prep asset drafts into deduplicated Asset records with turnaround defaults and profile anchor fallback. */
export function materializeAssetsFromPrepDraft(
  project: Project,
  drafts: AIPrepAssetDraft[],
  now = new Date().toISOString(),
  profiles: Array<{ name: string; visualAnchor?: string }> = []
): Asset[] {
  const existingNames = new Set(project.assets.map((a) => a.name.trim().toLowerCase()));
  const addedAssets: Asset[] = [];
  drafts.forEach((draft, idx) => {
    if (existingNames.has(draft.name.trim().toLowerCase())) return;
    existingNames.add(draft.name.trim().toLowerCase());
    const attrRecord: Record<string, string> = {};
    for (const kv of draft.attributes) {
      if (kv.key.trim() && kv.value.trim()) attrRecord[kv.key.trim()] = kv.value.trim();
    }
    const isTurnaround = isCharacterTurnaroundAssetType(draft.type);
    let summary = draft.summary.trim();
    if (isTurnaround && (!summary || Object.keys(attrRecord).length === 0)) {
      const matchedProfile = profiles.find((p) => {
        const pn = p.name.trim().toLowerCase();
        const dn = draft.name.trim().toLowerCase();
        return Boolean(pn) && (dn.includes(pn) || pn.includes(dn));
      });
      const anchor = matchedProfile?.visualAnchor?.trim() || '';
      if (anchor) {
        if (!summary) summary = anchor;
        if (Object.keys(attrRecord).length === 0) attrRecord['视觉与穿搭'] = anchor;
      }
    }
    if (!summary && Object.keys(attrRecord).length > 0) {
      summary = Object.entries(attrRecord)
        .map(([k, v]) => `${k}：${v}`)
        .join('，');
    }
    addedAssets.push({
      id: `ast-${Date.now().toString(36)}-${idx}`,
      code: draft.code,
      name: draft.name,
      type: draft.type,
      status: '草稿',
      humanConfirmed: false,
      version: 1,
      summary,
      referenceAuthority: isTurnaround
        ? 'character_sheet_ignore_studio_bg'
        : draft.referenceAuthority,
      imagePrompt: synthesizeAssetImagePrompt(project, {
        name: draft.name,
        type: draft.type,
        summary,
        attributes: attrRecord,
      }),
      tags: draft.tags,
      attributes: attrRecord,
      attachments: [],
      updatedAt: now,
    });
  });
  return addedAssets;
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
  const effectiveInputScript = episode.inputScript.trim() || project.synopsis.trim();
  if (!effectiveInputScript) {
    throw new Error('请先输入本集剧情原文或项目梗概，再执行 AI 智能拆场。');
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
    inputScript: effectiveInputScript,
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
      ? (() => {
          const soul = resolveCartridgeSoul(cartridge);
          return {
            name: cartridge.manifest.name,
            budget: cartridge.budget,
            episodeSchemaFields: cartridge.schema.fields.filter((f) => f.level === 'episode'),
            soul: {
              directorPrompt: soul.directorPrompts.scenes,
              expertsBrief: buildCartridgeStageExpertsBrief(cartridge, 'scenes'),
              aestheticDna: soul.aestheticDna,
            },
          };
        })()
      : null,
    userDirective: userDirective?.trim() || undefined,
    aiConfig,
  });

  return normalizeAISceneBreakdownProposal({
    rawInput: data.proposal ?? {},
    episodeId: episode.id,
    validAssetIds,
    defaultLightingDirection: project.routingSheet.lightingDirection,
    modelLabel: formatModelLabel(data.provider, data.model),
    createdAt: data.createdAt,
  });
}

function pickSceneText(rec: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const val = rec[k];
    if (typeof val === 'string' && val.trim()) return val.trim();
    if (typeof val === 'number') return String(val);
  }
  return '';
}

/**
 * Normalizes raw LLM scene-breakdown JSON into a validated proposal, supporting
 * snake_case/common key aliases and rejecting empty placeholder-only responses.
 */
export function normalizeAISceneBreakdownProposal(params: {
  rawInput: Record<string, unknown>;
  episodeId: string;
  validAssetIds: Set<string>;
  defaultLightingDirection: string;
  modelLabel: string;
  createdAt?: string;
}): AISceneBreakdownProposal {
  const { rawInput, episodeId, validAssetIds, defaultLightingDirection, modelLabel, createdAt } = params;
  const raw =
    !Array.isArray(rawInput.scenes) && rawInput.result && typeof rawInput.result === 'object'
      ? (rawInput.result as Record<string, unknown>)
      : rawInput;
  const rawScenes = Array.isArray(raw.scenes) ? raw.scenes : [];
  const rawExtRaw = raw.episodeExtensionsDraft ?? raw.episode_extensions_draft;
  const rawExt = Array.isArray(rawExtRaw) ? rawExtRaw : [];
  const rawCastRaw = raw.recommendedCastAssetIds ?? raw.recommended_cast_asset_ids;
  const rawCast = Array.isArray(rawCastRaw) ? rawCastRaw : [];

  const scenes = rawScenes.map((sc, idx) => {
    const r =
      typeof sc === 'string'
        ? ({ scriptSegment: sc } as Record<string, unknown>)
        : sc && typeof sc === 'object'
        ? (sc as Record<string, unknown>)
        : {};
    const locId = pickSceneText(r, ['locationAssetId', 'location_asset_id', 'locationId', 'location_id']);
    const refRaw = r.referencedAssetIds ?? r.referenced_asset_ids ?? r.assetIds ?? r.asset_ids;
    const refIds = Array.isArray(refRaw)
      ? refRaw.map(String).filter((id) => validAssetIds.has(id))
      : [];
    const intExtRaw = pickSceneText(r, [
      'intExt',
      'int_ext',
      'interiorExterior',
      'interior_exterior',
      'settingType',
    ]);
    const intExt: '内景' | '外景' | '内外景' = intExtRaw.includes('内外')
      ? '内外景'
      : intExtRaw === '外' || intExtRaw.includes('外景')
      ? '外景'
      : '内景';

    return {
      id: pickSceneText(r, ['id', 'sceneId', 'scene_id', 'code']) || `SC-${String(idx + 1).padStart(2, '0')}`,
      title:
        pickSceneText(r, ['title', 'sceneTitle', 'scene_title', 'name', 'sceneName', 'scene_name', 'heading']) ||
        `场次 ${idx + 1}`,
      locationAssetId: validAssetIds.has(locId) ? locId : '',
      intExt,
      timeOfDay: pickSceneText(r, ['timeOfDay', 'time_of_day', 'time', 'period']) || '日',
      weather: pickSceneText(r, ['weather', 'atmosphere']) || '晴',
      lightingNote:
        pickSceneText(r, ['lightingNote', 'lighting_note', 'lighting']) || defaultLightingDirection,
      dramaticGoal: pickSceneText(r, [
        'dramaticGoal',
        'dramatic_goal',
        'goal',
        'objective',
        'dramaticObjective',
        'purpose',
      ]),
      spatialLayout: pickSceneText(r, ['spatialLayout', 'spatial_layout', 'layout', 'blocking']),
      scriptSegment: pickSceneText(r, [
        'scriptSegment',
        'script_segment',
        'script',
        'content',
        'description',
        'summary',
        'sceneText',
        'scene_text',
        'text',
        'action',
      ]),
      referencedAssetIds: refIds,
    };
  });

  const hasAnyContent = scenes.some(
    (s) => s.dramaticGoal.trim() || s.scriptSegment.trim() || !/^场次\s*\d+$/.test(s.title.trim())
  );
  if (scenes.length === 0 || !hasAnyContent) {
    throw new Error('AI 拆场返回内容缺少有效场次标题、戏剧目标或剧本段落，请重试或检查模型配置。');
  }

  return {
    episodeId,
    summary: String(raw.summary || `已从 ${episodeId} 剧情原文拆解出物理场次提案，请确认后落盘。`),
    model: modelLabel,
    createdAt: createdAt || new Date().toISOString(),
    recommendedCastAssetIds: rawCast.map(String).filter((id) => validAssetIds.has(id)),
    episodeExtensionsDraft: rawExt
      .map((item) => ({
        key: String((item as Record<string, unknown>).key || '').trim(),
        value: String((item as Record<string, unknown>).value || '').trim(),
      }))
      .filter((x) => x.key && x.value),
    scenes,
  };
}

/**
 * 3. Scene-to-Shot AI Storyboard Generation:
 * Generates a coherent shot list for a specific scene respecting 180° axis, routingSheet & continuitySheet.
 */
export const DEFAULT_SHOT_IN_POINT = '首帧起拍可见定格姿态';
export const DEFAULT_SHOT_OUT_POINT = '末帧动作落稳可见姿态';
const IN_OUT_CLICHE_REGEX = /(承接上一镜|衔接下一镜|承接上镜|衔接下镜|承接前镜动作入点|动作落定出点)/;
const VALID_NARRATIVE_GROUP_TYPES = new Set<NarrativeGroupType>([
  'montage',
  'progression',
  'causal',
  'contrast',
]);

export function normalizeInOutPoint(
  rawValue: unknown,
  field: 'inPoint' | 'outPoint',
  fallback: string,
  warnings: string[]
): string {
  const text = typeof rawValue === 'string' ? rawValue.trim() : '';
  if (!text) {
    warnings.push(`${field} 缺失已回退为「${fallback}」`);
    return fallback;
  }
  if (IN_OUT_CLICHE_REGEX.test(text)) {
    warnings.push(`${field} 命中套话「${text}」已拦截并回退为「${fallback}」`);
    return fallback;
  }
  return text;
}

export function normalizeBlocking(
  rawBlocking: unknown,
  axisSide: AxisSide,
  warnings: string[]
): BlockingDiagramData {
  const fallback: BlockingDiagramData = {
    cameraX: 50,
    cameraY: axisSide.includes('B侧') ? 22 : 76,
    subjectX: 50,
    subjectY: 44,
    axisAngleDeg: 0,
  };
  if (!rawBlocking || typeof rawBlocking !== 'object' || Array.isArray(rawBlocking)) {
    warnings.push('blocking 缺失已回退为默认俯视坐标');
    return fallback;
  }
  const obj = rawBlocking as Record<string, unknown>;
  const inRange = (v: unknown, min: number, max: number): v is number =>
    typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

  if (
    !inRange(obj.cameraX, 0, 100) ||
    !inRange(obj.cameraY, 0, 100) ||
    !inRange(obj.subjectX, 0, 100) ||
    !inRange(obj.subjectY, 0, 100) ||
    !inRange(obj.axisAngleDeg, 0, 180)
  ) {
    warnings.push('blocking 坐标或轴线角缺失/越界已回退为默认俯视坐标');
    return fallback;
  }

  const result: BlockingDiagramData = {
    cameraX: obj.cameraX,
    cameraY: obj.cameraY,
    subjectX: obj.subjectX,
    subjectY: obj.subjectY,
    axisAngleDeg: obj.axisAngleDeg,
  };
  if (obj.secondaryX !== undefined || obj.secondaryY !== undefined) {
    if (inRange(obj.secondaryX, 0, 100) && inRange(obj.secondaryY, 0, 100)) {
      result.secondaryX = obj.secondaryX;
      result.secondaryY = obj.secondaryY;
    } else {
      warnings.push('blocking secondaryX/secondaryY 非法已忽略');
    }
  }
  return result;
}

export function normalizeAIShotDrafts(params: {
  rawShots: unknown[];
  scene: Scene;
  project: Project;
  validAssetIds: Set<string>;
}): AIShotDraft[] {
  const { rawShots, scene, project, validAssetIds } = params;
  return rawShots
    .filter((sh): sh is Record<string, unknown> => Boolean(sh && typeof sh === 'object'))
    .map((r, idx) => {
      const warnings: string[] = [];
      const rawDur = Number(r.durationSec);
      const durationSec = Number.isFinite(rawDur) ? Math.min(12, Math.max(2, Math.round(rawDur))) : 5;
      const axisSide = sanitizeAxis(r.axisSide);
      const linked = Array.isArray(r.linkedAssetIds)
        ? r.linkedAssetIds.map(String).filter((id) => validAssetIds.has(id))
        : [];
      if (linked.length === 0 && scene.locationAssetId && validAssetIds.has(scene.locationAssetId)) {
        linked.push(scene.locationAssetId);
      }

      const rawGroupType = r.narrativeGroupType;
      const narrativeGroupType =
        typeof rawGroupType === 'string' &&
        VALID_NARRATIVE_GROUP_TYPES.has(rawGroupType as NarrativeGroupType)
          ? (rawGroupType as NarrativeGroupType)
          : undefined;

      const assetStates: Record<string, string> = {};
      if (r.assetStates && typeof r.assetStates === 'object' && !Array.isArray(r.assetStates)) {
        for (const [k, v] of Object.entries(r.assetStates as Record<string, unknown>)) {
          if (typeof v === 'string' && v.trim()) {
            assetStates[k] = v.trim();
          }
        }
      }

      const inPoint = normalizeInOutPoint(r.inPoint, 'inPoint', DEFAULT_SHOT_IN_POINT, warnings);
      const outPoint = normalizeInOutPoint(r.outPoint, 'outPoint', DEFAULT_SHOT_OUT_POINT, warnings);
      const blocking = normalizeBlocking(r.blocking, axisSide, warnings);

      return {
        title: String(r.title || `镜头 ${idx + 1}`),
        narrativeGroupId: String(r.narrativeGroupId || `NG-${scene.id}`),
        ...(narrativeGroupType ? { narrativeGroupType } : {}),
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
        axisSide,
        eyelineDirection: sanitizeEyeline(r.eyelineDirection),
        lighting: String(r.lighting || scene.lightingNote || project.routingSheet.lightingDirection),
        colorPalette: String(r.colorPalette || project.visualConstitution.colorScript),
        visualStyle: String(r.visualStyle || project.visualConstitution.visualGrammar),
        inPoint,
        outPoint,
        durationSec,
        editTransition: String(r.editTransition || '动接动硬切'),
        continuityNotes: String(r.continuityNotes || '保持已定版服装与空间轴线一致'),
        dialogue: typeof r.dialogue === 'string' && r.dialogue.trim() ? r.dialogue.trim() : undefined,
        audioNotes: typeof r.audioNotes === 'string' && r.audioNotes.trim() ? r.audioNotes.trim() : undefined,
        linkedAssetIds: linked,
        ...(Object.keys(assetStates).length > 0 ? { assetStates } : {}),
        blocking,
        ...(typeof r.minimaxH3PromptEn === 'string' &&
        r.minimaxH3PromptEn.trim() &&
        !hasUntranslatedH3Chinese(r.minimaxH3PromptEn)
          ? { minimaxH3PromptEn: r.minimaxH3PromptEn.trim() }
          : {}),
        ...(warnings.length > 0 ? { normalizationWarnings: warnings } : {}),
      };
    });
}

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
    stylePlaybook: project.stylePlaybook,
    characterProfiles: project.characterProfiles.map((cp) => ({
      name: cp.name,
      roleSummary: cp.roleSummary,
      motivationFromScript: cp.motivationFromScript,
      want: cp.want,
      need: cp.need,
      arc: cp.arc,
      contradiction: cp.contradiction,
    })),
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
      ? (() => {
          const soul = resolveCartridgeSoul(cartridge);
          return {
            name: cartridge.manifest.name,
            budget: cartridge.budget,
            directorMethod: cartridge.experts[0]?.method || '',
            soul: {
              directorPrompt: soul.directorPrompts.shots,
              promptPolish: soul.directorPrompts.promptPolish,
              expertsBrief: buildCartridgeStageExpertsBrief(cartridge, 'shots'),
              aestheticDna: soul.aestheticDna,
            },
          };
        })()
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
    shots: normalizeAIShotDrafts({ rawShots, scene, project, validAssetIds }),
  };
}

const SCENE_RETRY_DELAYS_MS = [2000, 6000];
const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export type SceneRetryOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; fatal: boolean; error: unknown; reason: string };

export async function executeSceneWithRetry<T>(
  task: () => Promise<T>,
  sleep: (ms: number) => Promise<void> = defaultSleep
): Promise<SceneRetryOutcome<T>> {
  const isConfigOrClientFailure = (err: unknown): boolean => {
    const status =
      err &&
      typeof err === 'object' &&
      'status' in err &&
      typeof (err as { status?: unknown }).status === 'number'
        ? (err as { status: number }).status
        : null;
    if (status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429) {
      return true;
    }
    const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
    if (
      /未配置|尚未配置|未登录|未安装|请填写|api_key_missing|api key|not configured|authentication required|unauthorized|forbidden|permission denied|invalid api key|缺少必填参数|bad request|invalid argument/.test(
        msg
      )
    ) {
      return true;
    }
    return /\b(400|401|403|404|405|410|413|415|422)\b/.test(msg);
  };

  let lastErr: unknown;
  for (let attempt = 0; attempt <= SCENE_RETRY_DELAYS_MS.length; attempt++) {
    try {
      const value = await task();
      return { ok: true, value };
    } catch (err) {
      lastErr = err;
      if (isConfigOrClientFailure(err)) {
        return {
          ok: false,
          fatal: true,
          error: err,
          reason: err instanceof Error ? err.message : '模型配置或请求参数错误',
        };
      }
      if (attempt >= SCENE_RETRY_DELAYS_MS.length) {
        return {
          ok: false,
          fatal: false,
          error: err,
          reason: err instanceof Error ? err.message : '暂时性生成失败',
        };
      }
      await sleep(SCENE_RETRY_DELAYS_MS[attempt]);
    }
  }
  return {
    ok: false,
    fatal: false,
    error: lastErr,
    reason: lastErr instanceof Error ? lastErr.message : '暂时性生成失败',
  };
}

export interface EpisodeStoryboardBatchSummary {
  totalScenes: number;
  skippedCount: number;
  succeededScenes: { id: string; title: string; shotCount: number }[];
  failedScenes: { id: string; title: string; reason: string }[];
}

export async function runEpisodeStoryboardBatch(params: {
  project: Project;
  episodeId: string;
  cartridge: SkillCartridge | null;
  aiConfig?: AIModelConfig;
  targetShotCount?: number;
  regenerateAll?: boolean;
  maxScenes?: number;
  sleep?: (ms: number) => Promise<void>;
  requestShots?: typeof requestAIShotStoryboard;
  onProgress?: (index: number, total: number, scene: Scene) => void;
  onSceneSettled?: (project: Project) => void;
}): Promise<{ project: Project; summary: EpisodeStoryboardBatchSummary }> {
  const {
    project: initialProject,
    episodeId,
    cartridge,
    aiConfig,
    targetShotCount = 4,
    regenerateAll = false,
    maxScenes,
    sleep = defaultSleep,
    requestShots = requestAIShotStoryboard,
    onProgress,
    onSceneSettled,
  } = params;

  const targetEpInitial = initialProject.episodes.find((ep) => ep.id === episodeId);
  if (!targetEpInitial) {
    throw new Error(`未找到分集 ${episodeId}`);
  }

  const effectiveMaxScenes =
    typeof maxScenes === 'number' && maxScenes > 0
      ? maxScenes
      : Math.max(
          targetEpInitial.scenes.length,
          cartridge?.budget.recommendedScenesMax ?? 0
        );
  const scenesToProcess = targetEpInitial.scenes.slice(0, effectiveMaxScenes);
  let current: Project = regenerateAll
    ? {
        ...initialProject,
        episodes: initialProject.episodes.map((ep) =>
          ep.id === episodeId ? { ...ep, shots: [] } : ep
        ),
      }
    : initialProject;

  if (regenerateAll) {
    onSceneSettled?.(current);
  }

  const getDoneSceneIds = (proj: Project) => {
    const ep = proj.episodes.find((e) => e.id === episodeId);
    if (!ep) return [];
    return scenesToProcess
      .filter((sc) => ep.shots.some((sh) => sh.sceneId === sc.id))
      .map((sc) => sc.id);
  };

  current = writeCheckpoint(current, {
    stageId: 'director_storyboard',
    episodeId,
    status: 'in_progress',
    completedUnits: getDoneSceneIds(current),
    humanApproved: false,
    notes: `completed_scenes:${getDoneSceneIds(current).join(',')}`,
  });

  const succeededScenes: { id: string; title: string; shotCount: number }[] = [];
  const failedScenes: { id: string; title: string; reason: string }[] = [];
  let skippedCount = 0;

  for (let i = 0; i < scenesToProcess.length; i++) {
    const sc = scenesToProcess[i];
    const currentEp = current.episodes.find((e) => e.id === episodeId);
    if (!currentEp) break;

    if (currentEp.shots.some((sh) => sh.sceneId === sc.id)) {
      skippedCount += 1;
      continue;
    }

    onProgress?.(i + 1, scenesToProcess.length, sc);

    const outcome = await executeSceneWithRetry(async () => {
      const proposal = await requestShots({
        project: current,
        episode: currentEp,
        scene: sc,
        cartridge,
        targetShotCount,
        aiConfig,
      });
      if (!proposal.shots || proposal.shots.length === 0) {
        throw new Error(`场次 ${sc.id} 分镜解析为空或未返回有效镜头`);
      }
      return proposal;
    }, sleep);

    if (!outcome.ok) {
      if (outcome.fatal) {
        throw outcome.error;
      }
      const now = new Date().toISOString();
      const reasonSummary = outcome.reason.slice(0, 180);
      failedScenes.push({ id: sc.id, title: sc.title, reason: reasonSummary });
      current = writeCheckpoint(
        {
          ...current,
          updatedAt: now,
          activityLog: [
            {
              id: `act-sb-fail-${Date.now().toString(36)}-${i}`,
              timestamp: now,
              actor: 'AI 分镜流水线',
              category: 'shot' as const,
              summary: `分镜生成失败：${sc.id}「${sc.title}」（已重试 2 次仍失败：${reasonSummary}）`,
            },
            ...current.activityLog,
          ].slice(0, 40),
        },
        {
          stageId: 'director_storyboard',
          episodeId,
          status: 'in_progress',
          completedUnits: getDoneSceneIds(current),
          humanApproved: false,
          notes: `completed_scenes:${getDoneSceneIds(current).join(',')}`,
        }
      );
      onSceneSettled?.(current);
      continue;
    }

    const now = new Date().toISOString();
    const scNum = sc.id.replace(/\D/g, '') || String(i + 1).padStart(2, '0');
    const baseOrder = currentEp.shots.length;
    const newShots: Shot[] = outcome.value.shots.map((draft, idx) => {
      const order = baseOrder + idx + 1;
      const shotId = `sh-${Date.now().toString(36)}-${i}-${idx}`;
      const baseShot: Shot = {
        id: shotId,
        code: `S${scNum.padStart(2, '0')}-SH${String(order).padStart(2, '0')}`,
        sceneId: sc.id,
        order,
        title: draft.title,
        narrativeGroupId: draft.narrativeGroupId,
        ...(draft.narrativeGroupType ? { narrativeGroupType: draft.narrativeGroupType } : {}),
        narrativePurpose: draft.narrativePurpose,
        shotScale: draft.shotScale,
        cameraPosition: draft.cameraPosition,
        cameraAngle: draft.cameraAngle,
        cameraMovement: draft.cameraMovement,
        composition: draft.composition,
        subjectPlacement: draft.subjectPlacement,
        action: draft.action,
        performance: draft.performance,
        emotion: draft.emotion,
        spatialRelation: draft.spatialRelation,
        axisSide: draft.axisSide,
        eyelineDirection: draft.eyelineDirection,
        lighting: draft.lighting,
        colorPalette: draft.colorPalette,
        visualStyle: draft.visualStyle,
        inPoint: draft.inPoint,
        outPoint: draft.outPoint,
        durationSec: draft.durationSec,
        editTransition: draft.editTransition,
        continuityNotes: draft.continuityNotes,
        dialogue: draft.dialogue,
        audioNotes: draft.audioNotes,
        linkedAssetIds: draft.linkedAssetIds,
        ...(draft.assetStates ? { assetStates: draft.assetStates } : {}),
        status: '规划中',
        blocking: draft.blocking ?? {
          cameraX: 50,
          cameraY: draft.axisSide.includes('B侧') ? 22 : 76,
          subjectX: 50,
          subjectY: 44,
          axisAngleDeg: 0,
        },
        promptVersions: [],
        activePromptVersion: 1,
      };
      const compiled = compileShotPrompt(current, currentEp, baseShot, cartridge);
      return {
        ...baseShot,
        promptVersions: [
          {
            id: `pv-${shotId}-v1`,
            version: 1,
            createdAt: now,
            author: '确定性编译器',
            note: '分镜流水线自动编译',
            sourceHash: compiled.sourceHash,
            isManualOverride: false,
            masterPrompt: compiled.masterPrompt,
            negativeConstraints: compiled.negativeConstraints,
            continuityConstraints: compiled.continuityConstraints,
            ...(draft.minimaxH3PromptEn
              ? {
                  providerPromptsEn: {
                    minimax_h3: {
                      prompt: draft.minimaxH3PromptEn,
                      sourceHash: compiled.sourceHash,
                    },
                  },
                }
              : {}),
          },
        ],
      };
    });

    current = {
      ...current,
      updatedAt: now,
      episodes: current.episodes.map((ep) =>
        ep.id === episodeId ? { ...ep, shots: [...ep.shots, ...newShots] } : ep
      ),
    };
    const doneIds = getDoneSceneIds(current);
    current = writeCheckpoint(current, {
      stageId: 'director_storyboard',
      episodeId,
      status: 'in_progress',
      completedUnits: doneIds,
      humanApproved: false,
      notes: `completed_scenes:${doneIds.join(',')}`,
    });
    succeededScenes.push({ id: sc.id, title: sc.title, shotCount: newShots.length });
    onSceneSettled?.(current);
  }

  if (failedScenes.length === 0 && scenesToProcess.length > 0) {
    const doneIds = getDoneSceneIds(current);
    current = writeCheckpoint(current, {
      stageId: 'director_storyboard',
      episodeId,
      status: 'completed',
      completedUnits: doneIds,
      humanApproved: false,
      notes: `completed_scenes:${doneIds.join(',')}`,
    });
    onSceneSettled?.(current);
  }

  return {
    project: current,
    summary: {
      totalScenes: scenesToProcess.length,
      skippedCount,
      succeededScenes,
      failedScenes,
    },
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

export async function translateShotsToMinimaxH3En(params: {
  project: Project;
  episode: Episode;
  shots: Shot[];
  cartridge?: SkillCartridge | null;
  aiConfig?: AIModelConfig;
}): Promise<{ model: string; translations: Record<string, { prompt: string; sourceHash: string }> }> {
  const h3Adapter = getProviderAdapter('minimax_h3');
  const payloadShots = params.shots
    .map((shot) => {
      const pv = getActivePromptVersion(shot);
      if (!pv) return null;
      const adapted = h3Adapter.adaptPrompt({
        project: params.project,
        shot,
        promptVersion: pv,
        cartridge: params.cartridge,
      });
      const assets = getLinkedAssets(params.project, shot);
      const scene = params.episode.scenes.find((s) => s.id === shot.sceneId);
      return {
        shotId: shot.id,
        sourceHash: pv.sourceHash,
        mode: adapted.parameters.mode,
        durationSec: Number(adapted.parameters.durationSec || shot.durationSec),
        sceneTitle: scene?.title ?? '',
        dialogue: shot.dialogue ?? '',
        audioNotes: shot.audioNotes ?? '',
        assets: assets.map((a, idx) => ({
          subjectTag: `<Subject ${idx + 1}>`,
          pictureTag: `<Picture ${idx + 1}>`,
          name: a.name,
          code: a.code,
          type: a.type,
          summary: a.summary,
          isTurnaroundSheet:
            isCharacterTurnaroundAssetType(a.type) ||
            a.referenceAuthority === 'character_sheet_ignore_studio_bg',
        })),
        shotDetails: {
          shotScale: shot.shotScale,
          cameraPosition: shot.cameraPosition,
          cameraAngle: shot.cameraAngle,
          cameraMovement: shot.cameraMovement,
          composition: shot.composition,
          subjectPlacement: shot.subjectPlacement,
          spatialRelation: shot.spatialRelation,
          axisSide: shot.axisSide,
          eyelineDirection: shot.eyelineDirection,
          action: shot.action,
          performance: shot.performance,
          lighting: shot.lighting,
          colorPalette: shot.colorPalette,
          continuityConstraints: pv.continuityConstraints,
        },
        draftPrompt: adapted.adaptedPrompt,
      };
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item));

  const translations: Record<string, { prompt: string; sourceHash: string }> = {};
  if (payloadShots.length === 0) {
    return { model: 'none', translations };
  }

  const hashByShotId = new Map(payloadShots.map((s) => [s.shotId, s.sourceHash]));
  let modelLabel = DEFAULT_AI_MODEL_CONFIG.model;
  const BATCH_SIZE = 4;
  for (let i = 0; i < payloadShots.length; i += BATCH_SIZE) {
    const batch = payloadShots.slice(i, i + BATCH_SIZE);
    const data = await postJson<{
      provider?: string;
      model?: string;
      items?: { shotId?: string; prompt?: string }[];
    }>('/api/translate/h3', {
      shots: batch.map(({ sourceHash: _ignored, ...rest }) => rest),
      aiConfig: params.aiConfig,
    });
    modelLabel = formatModelLabel(data.provider, data.model);
    for (const item of data.items ?? []) {
      const id = String(item.shotId || '').trim();
      const prompt = String(item.prompt || '').trim();
      const sourceHash = hashByShotId.get(id);
      if (id && prompt && sourceHash) {
        translations[id] = { prompt, sourceHash };
      }
    }
  }

  return { model: modelLabel, translations };
}
