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
  CharacterProfile,
  DiscreteFovDeg,
  Episode,
  EpisodeStructureLock,
  ExpositionVetoRecord,
  EyelineDirection,
  GlobalCraftLocks,
  NarrativeGroupType,
  PerformanceBeat,
  Project,
  QAIssue,
  QASeverity,
  Scene,
  Shot,
  ShotScale,
  SkillCartridge,
  StoryAdaptationEntry,
  StoryData,
  StoryWhiteSpaceItem,
} from '../types/studio';
import { isTauri } from '@tauri-apps/api/core';
import { getActiveLlmProfile, getLlmStore } from '../lib/llmClient';
import { assembleContinuitySheet } from './memoryEngine';
import { buildCartridgeStageExpertsBrief } from './skillRuntime';
import { resolveCartridgeSoul } from '../packages/baseSouls';
import { callDesktopLlmEndpoint } from './desktopLlmBridge';
import {
  formatLocationSpatialBaseline,
  isVisionCapableLlmConfig,
  loadAssetImageAsAttachment,
  normalizeAssetInspectResponse,
} from './assetVisionEngine';
import {
  computeLockedEpisodeStructurePlan,
  findShotExpositionOverlap,
  pruneExpositionDialogueInSceneSegment,
  reconcileEpisodeStructureDuration,
  resolveDefaultShotLedgerRefs,
  resolveEpisodeLiterarySource,
} from './structureEngine';
import {
  COMPOUND_CAMERA_MOVE_REGEX,
  DISCRETE_FOV_DEGREES,
  SHOT_SCALE_TO_FOV,
  VAGUE_CAMERA_BUZZWORD_REGEX,
  compileMinimaxH3Prompt,
  buildSpeakerMapFromScript,
  compileShotPrompt,
  detectClicheImageryHits,
  formatPerformanceFromBeat,
  getActivePromptVersion,
  getLinkedAssets,
  getProviderAdapter,
  hasUntranslatedH3Chinese,
  isCharacterTurnaroundAssetType,
  isPureAdjectivePerformance,
  resolveCartridgeClicheBlacklist,
  resolveGlobalCraftLocks,
  resolveShotFovDeg,
  resolveShotMusicCue,
  resolveShotOrderIndex,
  synthesizeAssetImagePrompt,
  validateGlobalCraftLocks,
  validateShotPerformanceCraft,
} from './compileEngine';
import { validateStageArtifact, writeCheckpoint } from './governanceEngine';

export const DEFAULT_AI_MODEL_CONFIG: AIModelConfig = {
  provider: 'agy',
  model: 'gemini-4-neon-medium',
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
  const s = String(val ?? '').trim().toUpperCase();
  if (VALID_SCALES.has(s as ShotScale)) return s as ShotScale;
  const prefix = s.match(/^(ECU|CU|MCU|MS|MLS|LS|ELS)\b/);
  if (prefix && VALID_SCALES.has(prefix[1] as ShotScale)) return prefix[1] as ShotScale;
  return 'MS';
}

function sanitizeMovement(val: unknown): CameraMovement {
  const s = String(val ?? '').trim();
  if (VALID_MOVEMENTS.has(s as CameraMovement)) return s as CameraMovement;
  const lower = s.toLowerCase();
  if (/推|push|dolly\s*in/.test(lower)) return '缓慢推轨';
  if (/拉|pull|dolly\s*out/.test(lower)) return '缓慢拉轨';
  if (/纵摇|俯仰|tilt/.test(lower)) return '纵摇';
  if (/摇|pan/.test(lower)) return '横摇';
  if (/侧移|横移|truck|crab/.test(lower)) return '侧移跟拍';
  if (/手持|晃|跟|handheld|follow|track/.test(lower)) return '手持跟拍';
  if (/升降|俯拍|crane|boom|pedestal/.test(lower)) return '升降俯拍';
  return '固定机位';
}

function sanitizeAxis(val: unknown): AxisSide {
  const s = String(val ?? '').trim().replace(/\(/g, '（').replace(/\)/g, '）');
  if (VALID_AXES.has(s as AxisSide)) return s as AxisSide;
  if (/b侧|跨轴|反转/i.test(s)) return 'B侧（跨轴反转）';
  return 'A侧（标准轴线内）';
}

function sanitizeEyeline(val: unknown): EyelineDirection {
  const s = String(val ?? '').trim();
  return VALID_EYELINES.has(s as EyelineDirection) ? (s as EyelineDirection) : '向画面左侧';
}

function sanitizeAssetType(val: unknown): AssetType {
  return VALID_ASSET_TYPES.has(val as AssetType) ? (val as AssetType) : 'prop';
}

function normalizeAssetMatchName(name: string): string {
  return name.replace(/[（(][^）)]*[）)]/g, '').trim().toLowerCase();
}

function resolveAssetRefToId(
  rawRef: unknown,
  projectAssets: Asset[],
  validAssetIds?: Set<string>
): string | undefined {
  const ref = String(rawRef ?? '').trim();
  if (!ref) return undefined;
  if (validAssetIds?.has(ref)) return ref;
  const byId = projectAssets.find((a) => a.id === ref);
  if (byId) return byId.id;
  const lower = ref.toLowerCase();
  const byCode = projectAssets.find((a) => a.code?.trim().toLowerCase() === lower);
  if (byCode) return byCode.id;
  const normRef = normalizeAssetMatchName(ref);
  if (normRef) {
    const byName = projectAssets.find(
      (a) => a.name.trim().toLowerCase() === lower || normalizeAssetMatchName(a.name) === normRef
    );
    if (byName) return byName.id;
  }
  const codeMatch = ref.match(/\b([A-Z]{2,5}-\d{1,3})\b/i);
  if (codeMatch) {
    const codeLower = codeMatch[1].toLowerCase();
    const byToken = projectAssets.find((a) => a.code?.trim().toLowerCase() === codeLower);
    if (byToken) return byToken.id;
  }
  return undefined;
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
            ...(cartridge.assetGranularity ? { assetGranularity: cartridge.assetGranularity } : {}),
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
  const rawWhiteSpace = Array.isArray(raw.whiteSpaceDraft) ? raw.whiteSpaceDraft : [];
  const rawAdaptationLog = Array.isArray(raw.adaptationLogDraft) ? raw.adaptationLogDraft : [];

  const imageryRec =
    raw.imagerySystemDraft && typeof raw.imagerySystemDraft === 'object'
      ? (raw.imagerySystemDraft as Record<string, unknown>)
      : undefined;
  const vcDraftRec =
    raw.visualConstitutionDraft && typeof raw.visualConstitutionDraft === 'object'
      ? (raw.visualConstitutionDraft as Record<string, unknown>)
      : undefined;

  return {
    summary: String(raw.summary || '已完成编剧定版三件套的筹备解析，请核对品味四问与提案项。'),
    model: formatModelLabel(data.provider, data.model),
    createdAt: data.createdAt || new Date().toISOString(),
    literaryScriptDraft:
      typeof raw.literaryScriptDraft === 'string' ? raw.literaryScriptDraft.trim() : undefined,
    themeOneLiner:
      typeof raw.themeOneLiner === 'string' && raw.themeOneLiner.trim()
        ? raw.themeOneLiner.trim()
        : vcDraftRec && typeof vcDraftRec.coreTheme === 'string' && vcDraftRec.coreTheme.trim()
        ? vcDraftRec.coreTheme.trim()
        : undefined,
    imagerySystemDraft: imageryRec
      ? {
          systemName: String(imageryRec.systemName || '').trim(),
          coreMotifs: Array.isArray(imageryRec.coreMotifs)
            ? imageryRec.coreMotifs.map((m) => String(m || '').trim()).filter(Boolean)
            : [],
          conflictFreeNote: String(imageryRec.conflictFreeNote || '').trim(),
        }
      : undefined,
    whiteSpaceDraft: rawWhiteSpace
      .map((w) => {
        const item = (w && typeof w === 'object' ? w : {}) as Record<string, unknown>;
        return {
          item: String(item.item || '').trim(),
          deliberateReason: String(item.deliberateReason || '').trim(),
        };
      })
      .filter((w) => w.item || w.deliberateReason),
    adaptationLogDraft: rawAdaptationLog
      .map((a) => {
        const rec = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
        const rawType = String(rec.changeType || 'rewrite').trim();
        const changeType = (
          ['add', 'delete', 'merge', 'imagery', 'rewrite'].includes(rawType) ? rawType : 'rewrite'
        ) as 'add' | 'delete' | 'merge' | 'imagery' | 'rewrite';
        return {
          changeType,
          target: String(rec.target || '').trim(),
          detail: String(rec.detail || '').trim(),
          themeRationale: String(rec.themeRationale || '').trim(),
        };
      })
      .filter((a) => a.target || a.detail),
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
    visualConstitutionDraft: vcDraftRec
      ? {
          coreTheme: String(vcDraftRec.coreTheme || ''),
          toneAndPacing: String(vcDraftRec.toneAndPacing || ''),
          visualGrammar: String(vcDraftRec.visualGrammar || ''),
          colorScript: String(vcDraftRec.colorScript || ''),
          lightingRatio: String(vcDraftRec.lightingRatio || ''),
          colorTempSpec: String(vcDraftRec.colorTempSpec || ''),
          focalLengthSpec: String(vcDraftRec.focalLengthSpec || ''),
          lightingRules: String(vcDraftRec.lightingRules || ''),
          cameraRules: String(vcDraftRec.cameraRules || ''),
          continuityRules: String(vcDraftRec.continuityRules || ''),
          ...(vcDraftRec.globalLocks && typeof vcDraftRec.globalLocks === 'object'
            ? {
                globalLocks: (() => {
                  const gl = vcDraftRec.globalLocks as Record<string, unknown>;
                  const policy = gl.musicPolicy === 'arc_locked' ? 'arc_locked' : 'none_na';
                  return {
                    musicPolicy: policy,
                    musicDefaultCue: String(gl.musicDefaultCue || 'N/A').trim() || 'N/A',
                    ...(Array.isArray(gl.musicArcRules)
                      ? {
                          musicArcRules: gl.musicArcRules
                            .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
                            .map((r) => ({
                              ...(typeof r.sceneId === 'string' && r.sceneId.trim()
                                ? { sceneId: r.sceneId.trim() }
                                : {}),
                              condition: String(r.condition || '').trim(),
                              musicCue: String(r.musicCue || '').trim(),
                            }))
                            .filter((r) => Boolean(r.musicCue)),
                        }
                      : {}),
                    lightingBaseline: String(
                      gl.lightingBaseline || vcDraftRec.lightingRules || ''
                    ).trim(),
                    colorTempQuota: Array.isArray(gl.colorTempQuota)
                      ? gl.colorTempQuota.map((k) => String(k || '').trim()).filter(Boolean)
                      : [],
                  } satisfies GlobalCraftLocks;
                })(),
              }
            : {}),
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
        const pbRec =
          rec.performanceBaseline && typeof rec.performanceBaseline === 'object'
            ? (rec.performanceBaseline as Record<string, unknown>)
            : undefined;
        const performanceBaseline = pbRec
          ? {
              rhythm: String(pbRec.rhythm || '').trim(),
              voiceTexture: String(pbRec.voiceTexture || '').trim(),
              habitualAction: String(pbRec.habitualAction || '').trim(),
              emotionExternalization: String(pbRec.emotionExternalization || '').trim(),
            }
          : undefined;
        return {
          name: String(rec.name || '').trim(),
          roleInStory: String(rec.roleInStory || '').trim(),
          motivation: String(rec.motivation || '').trim(),
          visualAnchor: String(rec.visualAnchor || '').trim(),
          sourceQuote: String(rec.sourceQuote || '').trim(),
          ...(opt('uselessDetail') ? { uselessDetail: opt('uselessDetail') } : {}),
          ...(performanceBaseline ? { performanceBaseline } : {}),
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
      const rawAuthority = String(rec.referenceAuthority || '').trim();
      const referenceAuthority = isCharacterTurnaroundAssetType(assetType)
        ? 'character_sheet_ignore_studio_bg'
        : rawAuthority === 'character_sheet_ignore_studio_bg'
          ? ''
          : rawAuthority;
      const rawSummary = String(
        rec.summary || rec.description || rec.visualAnchor || rec.appearance || ''
      ).trim();
      const summary =
        rawSummary ||
        attrs.map((kv) => `${kv.key}：${kv.value}`).join('，');
      const rawBasis = typeof rec.granularityBasis === 'string' ? rec.granularityBasis.trim() : '';
      const granularityBasis: AIPrepAssetDraft['granularityBasis'] =
        rawBasis === 'independent_state' || rawBasis === 'independent_binding'
          ? rawBasis
          : undefined;
      const subParts = Array.isArray(rec.subParts)
        ? rec.subParts
            .map((sp) => {
              const s = (sp && typeof sp === 'object' ? sp : {}) as Record<string, unknown>;
              return {
                name: String(s.name || '').trim(),
                role: String(s.role || '母资产子部件').trim(),
                visualSpec: String(s.visualSpec || '').trim(),
              };
            })
            .filter((sp) => sp.name && sp.visualSpec)
        : [];
      const stateVariants = Array.isArray(rec.stateVariants)
        ? rec.stateVariants
            .map((sv) => {
              const s = (sv && typeof sv === 'object' ? sv : {}) as Record<string, unknown>;
              return {
                stateName: String(s.stateName || '').trim(),
                visualFacts: String(s.visualFacts || '').trim(),
                ...(typeof s.triggerCondition === 'string' && s.triggerCondition.trim()
                  ? { triggerCondition: s.triggerCondition.trim() }
                  : {}),
              };
            })
            .filter((sv) => sv.stateName && sv.visualFacts)
        : [];

      return {
        code: String(rec.code || `${prefix}-${String(idx + 1).padStart(2, '0')}`).trim(),
        name: String(rec.name || '').trim(),
        type: assetType,
        summary,
        referenceAuthority,
        tags: Array.isArray(rec.tags) ? rec.tags.map(String).filter(Boolean) : [],
        attributes: attrs,
        ...(granularityBasis ? { granularityBasis } : {}),
        ...(subParts.length > 0 ? { subParts } : {}),
        ...(stateVariants.length > 0 ? { stateVariants } : {}),
      };
    })
    .filter((a) => a.name);
}

/** Converts AI prep asset drafts into deduplicated Asset records with turnaround defaults, A4 state variants & A6 granularity folding. */
export function materializeAssetsFromPrepDraft(
  project: Project,
  drafts: AIPrepAssetDraft[],
  now = new Date().toISOString(),
  profiles: Array<{ name: string; visualAnchor?: string }> = [],
  cartridge?: SkillCartridge | null
): Asset[] {
  const existingNames = new Set(project.assets.map((a) => a.name.trim().toLowerCase()));
  const addedAssets: Asset[] = [];
  const subPartKeywords = (cartridge?.assetGranularity?.subPartExamples ?? [
    '纽扣',
    '拉链',
    '鞋带',
    '口袋',
    '领口',
    '固定家具',
    '桌椅',
    '墙面装饰',
  ]).flatMap((ex) => ex.split(/[、，,/（）()]+/).map((s) => s.trim()).filter((s) => s.length >= 2));

  drafts.forEach((draft, idx) => {
    if (existingNames.has(draft.name.trim().toLowerCase())) return;

    // A6 deterministic folding: static sub-parts without independent state/binding fold into parent asset
    const hasIndependentBasis =
      draft.granularityBasis === 'independent_state' ||
      draft.granularityBasis === 'independent_binding';
    const hasVariants = (draft.stateVariants?.length ?? 0) > 0;
    const isSubPartCandidate =
      (draft.type === 'prop' || draft.type === 'wardrobe') &&
      !hasIndependentBasis &&
      !hasVariants &&
      subPartKeywords.some((kw) => draft.name.includes(kw));
    if (isSubPartCandidate) {
      const targetParent =
        addedAssets.find((a) => a.type === 'character' || a.type === 'location') ??
        project.assets.find((a) => a.type === 'character' || a.type === 'location');
      if (targetParent) {
        const nextSubParts = [...(targetParent.subParts ?? [])];
        if (!nextSubParts.some((sp) => sp.name.trim().toLowerCase() === draft.name.trim().toLowerCase())) {
          nextSubParts.push({
            id: `sp-${Date.now().toString(36)}-${idx}`,
            name: draft.name,
            role: '母资产子部件（A6 自动折叠）',
            visualSpec: draft.summary || draft.attributes.map((kv) => `${kv.key}:${kv.value}`).join('；'),
          });
          targetParent.subParts = nextSubParts;
        }
        return;
      }
    }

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

    const subParts = (draft.subParts ?? []).map((sp, spIdx) => ({
      id: `sp-${Date.now().toString(36)}-${idx}-${spIdx}`,
      name: sp.name,
      role: sp.role || '母资产子部件',
      visualSpec: sp.visualSpec,
    }));
    const stateVariants = (draft.stateVariants ?? []).map((sv, svIdx) => ({
      id: `sv-${Date.now().toString(36)}-${idx}-${svIdx}`,
      stateName: sv.stateName,
      visualFacts: sv.visualFacts,
      ...(sv.triggerCondition ? { triggerCondition: sv.triggerCondition } : {}),
      sourceRef: `${draft.code} / 筹备阶段预设`,
    }));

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
      ...(draft.granularityBasis
        ? { granularityBasis: draft.granularityBasis }
        : draft.type === 'character' || draft.type === 'location'
        ? { granularityBasis: 'independent_binding' as const }
        : hasVariants
        ? { granularityBasis: 'independent_state' as const }
        : {}),
      ...(subParts.length > 0 ? { subParts } : {}),
      ...(stateVariants.length > 0 ? { stateVariants } : {}),
      updatedAt: now,
    });
  });
  return addedAssets;
}

/**
 * A1 + A2 + A5: Sends an asset's actual image + text spec to vision LLM for item-by-item
 * reconciliation and structured visual fact extraction.
 */
export async function inspectAssetImageWithAI(params: {
  project: Project;
  asset: Asset;
  aiConfig?: AIModelConfig;
}): Promise<{
  model: string;
  imageAudit: NonNullable<Asset['imageAudit']>;
  visualFacts: NonNullable<Asset['visualFacts']>;
  suggestedStateVariants: NonNullable<Asset['stateVariants']>;
}> {
  const { project, asset, aiConfig } = params;
  const attachment = await loadAssetImageAsAttachment(asset);
  if (!attachment) {
    throw new Error(`资产 ${asset.code} 缺少可读的参考图像素数据，请先上传或生成有效参考图后再执行看图对账。`);
  }
  const data = await postJson<{
    provider?: string;
    model: string;
    createdAt: string;
    inspection: Record<string, unknown>;
  }>('/api/assets/inspect', {
    asset: {
      id: asset.id,
      code: asset.code,
      name: asset.name,
      type: asset.type,
      summary: asset.summary,
      attributes: asset.attributes,
      referenceAuthority: asset.referenceAuthority,
    },
    projectTitle: project.title,
    visualConstitution: {
      colorScript: project.visualConstitution.colorScript,
      lightingRatio: project.visualConstitution.lightingRatio,
    },
    images: [attachment],
    aiConfig,
  });

  const modelLabel = formatModelLabel(data.provider, data.model);
  const normalized = normalizeAssetInspectResponse({
    asset,
    rawData: data.inspection ?? {},
    modelLabel,
  });

  return {
    model: modelLabel,
    ...normalized,
  };
}

/**
 * Shared helper that applies Writers' Room (Story + CharacterProfiles + VisualConstitution)
 * fields from an AIPrepProposal onto a Project without duplicating merge logic across Pro/Simple flows.
 */
export function applyWritersRoomPrepToProject(
  project: Project,
  proposal: AIPrepProposal,
  options: { applyConstitution: boolean; applyProfiles: boolean; now?: string }
): Project {
  const now = options.now ?? new Date().toISOString();
  let next = project;

  if (options.applyConstitution) {
    const draft = proposal.visualConstitutionDraft;
    const nextCoreTheme =
      proposal.themeOneLiner?.trim() ||
      draft?.coreTheme?.trim() ||
      next.visualConstitution.coreTheme;

    const nextWhiteSpace: StoryWhiteSpaceItem[] | undefined =
      proposal.whiteSpaceDraft && proposal.whiteSpaceDraft.length > 0
        ? proposal.whiteSpaceDraft.map((w, idx) => ({
            id: `ws-${Date.now().toString(36)}-${idx}`,
            item: w.item,
            deliberateReason: w.deliberateReason,
          }))
        : next.story.whiteSpaceList;

    const nextAdaptationLog: StoryAdaptationEntry[] | undefined =
      proposal.adaptationLogDraft && proposal.adaptationLogDraft.length > 0
        ? proposal.adaptationLogDraft.map((a, idx) => ({
            id: `adp-${Date.now().toString(36)}-${idx}`,
            changeType: a.changeType,
            target: a.target,
            detail: a.detail,
            themeRationale: a.themeRationale,
          }))
        : next.story.adaptationLog;

    const nextStory: StoryData = {
      ...next.story,
      ...(proposal.literaryScriptDraft ? { literaryScript: proposal.literaryScriptDraft } : {}),
      ...(nextCoreTheme ? { themeOneLiner: nextCoreTheme, themeStatement: nextCoreTheme } : {}),
      ...(proposal.imagerySystemDraft ? { imagerySystem: proposal.imagerySystemDraft } : {}),
      ...(nextWhiteSpace ? { whiteSpaceList: nextWhiteSpace } : {}),
      ...(nextAdaptationLog ? { adaptationLog: nextAdaptationLog } : {}),
    };

    next = {
      ...next,
      story: nextStory,
      visualConstitution:
        draft && !next.visualConstitution.locked
          ? {
              ...next.visualConstitution,
              coreTheme: nextCoreTheme || next.visualConstitution.coreTheme,
              toneAndPacing: draft.toneAndPacing || next.visualConstitution.toneAndPacing,
              visualGrammar: draft.visualGrammar || next.visualConstitution.visualGrammar,
              colorScript: draft.colorScript || next.visualConstitution.colorScript,
              lightingRatio: draft.lightingRatio || next.visualConstitution.lightingRatio,
              colorTempSpec: draft.colorTempSpec || next.visualConstitution.colorTempSpec,
              focalLengthSpec: draft.focalLengthSpec || next.visualConstitution.focalLengthSpec,
              lightingRules: draft.lightingRules || next.visualConstitution.lightingRules,
              cameraRules: draft.cameraRules || next.visualConstitution.cameraRules,
              continuityRules: draft.continuityRules || next.visualConstitution.continuityRules,
              ...(draft.globalLocks ? { globalLocks: draft.globalLocks } : {}),
            }
          : next.visualConstitution,
    };

    const projExtDrafts = proposal.projectExtensionsDraft ?? [];
    if (projExtDrafts.length > 0) {
      const nextExt = { ...next.typeExtensions };
      for (const kv of projExtDrafts) {
        nextExt[kv.key] = kv.value;
      }
      next = { ...next, typeExtensions: nextExt };
    }
  }

  if (options.applyProfiles && proposal.characterProfiles.length > 0) {
    const existingMap = new Map(
      next.characterProfiles.map((prof) => [prof.name.trim().toLowerCase(), prof])
    );
    const mergedProfiles: CharacterProfile[] = [...next.characterProfiles];
    proposal.characterProfiles.forEach((draft, idx) => {
      const key = draft.name.trim().toLowerCase();
      const prev = existingMap.get(key);
      if (prev) {
        const idxInArr = mergedProfiles.findIndex((item) => item.id === prev.id);
        if (idxInArr >= 0) {
          mergedProfiles[idxInArr] = {
            ...prev,
            roleSummary: draft.roleInStory || prev.roleSummary,
            motivationFromScript: draft.motivation || prev.motivationFromScript,
            visualAnchorFromScript: draft.visualAnchor || prev.visualAnchorFromScript,
            sourceQuote: draft.sourceQuote || prev.sourceQuote,
            ...(draft.uselessDetail ? { uselessDetail: draft.uselessDetail } : {}),
            ...(draft.performanceBaseline
              ? { performanceBaseline: draft.performanceBaseline }
              : {}),
            ...(draft.want ? { want: draft.want } : {}),
            ...(draft.need ? { need: draft.need } : {}),
            ...(draft.arc ? { arc: draft.arc } : {}),
            ...(draft.contradiction ? { contradiction: draft.contradiction } : {}),
          };
        }
      } else {
        mergedProfiles.push({
          id: `prof-${Date.now().toString(36)}-${idx}`,
          name: draft.name,
          roleSummary: draft.roleInStory,
          motivationFromScript: draft.motivation,
          visualAnchorFromScript: draft.visualAnchor,
          sourceQuote: draft.sourceQuote,
          ...(draft.uselessDetail ? { uselessDetail: draft.uselessDetail } : {}),
          ...(draft.performanceBaseline
            ? { performanceBaseline: draft.performanceBaseline }
            : {}),
          ...(draft.want ? { want: draft.want } : {}),
          ...(draft.need ? { need: draft.need } : {}),
          ...(draft.arc ? { arc: draft.arc } : {}),
          ...(draft.contradiction ? { contradiction: draft.contradiction } : {}),
        });
      }
    });
    next = { ...next, characterProfiles: mergedProfiles };
  }

  return { ...next, updatedAt: now };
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
  // S1: Scene breakdown is faithful strictly to the Writers' Room literary script, NOT the raw seed synopsis.
  const literarySource = resolveEpisodeLiterarySource(project, episode);
  if (!literarySource) {
    throw new Error(
      '缺少编剧部文学剧本定版稿（story.literaryScript），拆场仅对编剧定版稿负责，请先完成编剧定版再执行 AI 智能拆场（S1）。'
    );
  }

  const sheet = assembleContinuitySheet(project, episode.id);
  const validAssetIds = new Set(project.assets.map((a) => a.id));
  const structurePlanPreview = computeLockedEpisodeStructurePlan(project, episode, cartridge);

  const data = await postJson<{
    provider?: string;
    model: string;
    createdAt: string;
    proposal: Record<string, unknown>;
  }>('/api/generate/scenes', {
    projectTitle: project.title,
    episodeId: episode.id,
    episodeTitle: episode.title,
    literaryScript: literarySource,
    inputScript: literarySource,
    targetDurationSec: structurePlanPreview.lockedTotalDurationSec,
    structurePlanPreview,
    stateLedger: episode.stateLedger ?? [],
    visualConstitution: project.visualConstitution,
    routingSheet: project.routingSheet,
    continuitySheet: sheet.items,
    assets: project.assets.map((a) => ({
      id: a.id,
      code: a.code,
      name: a.name,
      type: a.type,
      status: a.status,
      summary: a.visualFacts ? `[索引] ${a.summary}` : a.summary,
      visualFacts: a.visualFacts ?? null,
      stateVariants: a.stateVariants ?? [],
      subParts: a.subParts ?? [],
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
    projectAssets: project.assets,
    defaultLightingDirection: project.routingSheet.lightingDirection,
    modelLabel: formatModelLabel(data.provider, data.model),
    createdAt: data.createdAt,
    project,
    episode,
    cartridge,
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
  projectAssets?: Asset[];
  defaultLightingDirection: string;
  modelLabel: string;
  createdAt?: string;
  project?: Project;
  episode?: Episode;
  cartridge?: SkillCartridge | null;
}): AISceneBreakdownProposal {
  const {
    rawInput,
    episodeId,
    validAssetIds,
    projectAssets = [],
    defaultLightingDirection,
    modelLabel,
    createdAt,
    project,
    episode,
    cartridge,
  } = params;
  const locationAssets = projectAssets.filter((a) => a.type === 'location');
  const raw =
    !Array.isArray(rawInput.scenes) && rawInput.result && typeof rawInput.result === 'object'
      ? (rawInput.result as Record<string, unknown>)
      : rawInput;
  const rawScenes = Array.isArray(raw.scenes) ? raw.scenes : [];
  const rawExtRaw = raw.episodeExtensionsDraft ?? raw.episode_extensions_draft;
  const rawExt = Array.isArray(rawExtRaw) ? rawExtRaw : [];
  const rawCastRaw = raw.recommendedCastAssetIds ?? raw.recommended_cast_asset_ids;
  const rawCast = Array.isArray(rawCastRaw) ? rawCastRaw : [];
  const rawVetoesRaw = raw.expositionVetoes ?? raw.exposition_vetoes;
  const collectedVetoes: ExpositionVetoRecord[] = Array.isArray(rawVetoesRaw)
    ? rawVetoesRaw
        .filter((v): v is Record<string, unknown> => Boolean(v && typeof v === 'object'))
        .map((v) => ({
          sceneId: String(v.sceneId || v.scene_id || '').trim() || 'SC',
          removedLine: String(v.removedLine || v.removed_line || '').trim(),
          audiovisualEvidence: String(v.audiovisualEvidence || v.audiovisual_evidence || '').trim(),
          reason: String(v.reason || 'S5 解说否决').trim(),
        }))
        .filter((v) => Boolean(v.removedLine))
    : [];

  const scenes = rawScenes.map((sc, idx) => {
    const r =
      typeof sc === 'string'
        ? ({ scriptSegment: sc } as Record<string, unknown>)
        : sc && typeof sc === 'object'
        ? (sc as Record<string, unknown>)
        : {};
    const sceneId =
      pickSceneText(r, ['id', 'sceneId', 'scene_id', 'code']) || `SC-${String(idx + 1).padStart(2, '0')}`;
    const rawLocId = pickSceneText(r, ['locationAssetId', 'location_asset_id', 'locationId', 'location_id']);
    const titleText =
      pickSceneText(r, ['title', 'sceneTitle', 'scene_title', 'name', 'sceneName', 'scene_name', 'heading']) ||
      `场次 ${idx + 1}`;
    const rawScriptText = pickSceneText(r, [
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
    ]);

    // A5 zero-unbound fallback: resolve by valid ID/code/name, name match, or single available location asset
    let resolvedLocId = resolveAssetRefToId(rawLocId, locationAssets, validAssetIds) ?? '';
    if (!resolvedLocId && locationAssets.length > 0) {
      const byName = locationAssets.find(
        (loc) =>
          titleText.includes(loc.name) ||
          (titleText.length >= 2 && loc.name.includes(titleText)) ||
          rawScriptText.includes(loc.name)
      );
      resolvedLocId = byName?.id ?? (locationAssets.length === 1 ? locationAssets[0].id : '');
    }

    const boundLocation = locationAssets.find((a) => a.id === resolvedLocId);
    const rawSpatialLayout = pickSceneText(r, ['spatialLayout', 'spatial_layout', 'layout', 'blocking']);
    let spatialLayout = rawSpatialLayout;
    if (boundLocation?.visualFacts?.locationFacts) {
      const baseline = formatLocationSpatialBaseline(boundLocation);
      if (!spatialLayout) {
        spatialLayout = baseline;
      } else if (
        boundLocation.visualFacts.locationFacts.leftRightAnchors &&
        !spatialLayout.includes(boundLocation.visualFacts.locationFacts.leftRightAnchors)
      ) {
        spatialLayout = `[继承 ${boundLocation.code} 定版平面：${baseline}] 本场细化：${spatialLayout}`;
      }
    }

    const lightingNote =
      pickSceneText(r, ['lightingNote', 'lighting_note', 'lighting']) || defaultLightingDirection;

    // S5 Exposition Veto (QA warning only): collect redundant-dialogue advisories without deleting user/script lines.
    const pruned = pruneExpositionDialogueInSceneSegment(
      sceneId,
      rawScriptText,
      `${lightingNote} ${spatialLayout}`
    );
    if (pruned.vetoes.length > 0) {
      collectedVetoes.push(...pruned.vetoes);
    }

    const refRaw = r.referencedAssetIds ?? r.referenced_asset_ids ?? r.assetIds ?? r.asset_ids;
    const refIds: string[] = [];
    if (Array.isArray(refRaw)) {
      for (const item of refRaw) {
        const resolved = resolveAssetRefToId(item, projectAssets, validAssetIds);
        if (resolved && !refIds.includes(resolved)) refIds.push(resolved);
      }
    }
    if (resolvedLocId && !refIds.includes(resolvedLocId)) {
      refIds.unshift(resolvedLocId);
    }

    const intExtRaw = pickSceneText(r, [
      'intExt',
      'int_ext',
      'interiorExterior',
      'interior_exterior',
      'settingType',
    ]);
    const intExt: '内景' | '外景' | '内外景' = intExtRaw.includes('内外')
      ? '内外景'
      : /外|室外|户外|\bext/i.test(intExtRaw)
      ? '外景'
      : '内景';

    const rawAllocatedSec = Number(r.allocatedDurationSec ?? r.allocated_duration_sec);

    return {
      id: sceneId,
      title: titleText,
      locationAssetId: resolvedLocId,
      intExt,
      timeOfDay: pickSceneText(r, ['timeOfDay', 'time_of_day', 'time', 'period']) || '日',
      weather: pickSceneText(r, ['weather', 'atmosphere']) || '晴',
      lightingNote,
      dramaticGoal: pickSceneText(r, [
        'dramaticGoal',
        'dramatic_goal',
        'goal',
        'objective',
        'dramaticObjective',
        'purpose',
      ]),
      spatialLayout,
      scriptSegment: rawScriptText,
      referencedAssetIds: refIds,
      ...(Number.isFinite(rawAllocatedSec) && rawAllocatedSec > 0
        ? { allocatedDurationSec: Math.round(rawAllocatedSec) }
        : {}),
      ...(typeof r.isTwistAnchorScene === 'boolean'
        ? { isTwistAnchorScene: r.isTwistAnchorScene }
        : {}),
    };
  });

  const hasAnyContent = scenes.some(
    (s) => s.dramaticGoal.trim() || s.scriptSegment.trim() || !/^场次\s*\d+$/.test(s.title.trim())
  );
  if (scenes.length === 0 || !hasAnyContent) {
    throw new Error('AI 拆场返回内容缺少有效场次标题、戏剧目标或剧本段落，请重试或检查模型配置。');
  }

  let structureLockDraft: EpisodeStructureLock | undefined;
  if (project) {
    const tempEp: Episode = {
      ...(episode ?? {
        id: episodeId,
        order: 1,
        title: episodeId,
        inputScript: '',
        castAssetIds: [],
        castConfirmed: false,
        shots: [],
        takes: [],
        stageRevisions: {},
        settled: false,
        typeExtensions: {},
      }),
      scenes: scenes.map((sc, idx) => ({ ...sc, order: idx + 1 })),
    };
    structureLockDraft = computeLockedEpisodeStructurePlan(project, tempEp, cartridge ?? null);
    const allocMap = new Map(structureLockDraft.sceneAllocations.map((a) => [a.sceneId, a]));
    for (const sc of scenes) {
      const alloc = allocMap.get(sc.id);
      if (alloc) {
        sc.allocatedDurationSec = alloc.allocatedSec;
        sc.isTwistAnchorScene = structureLockDraft.twistAnchorSceneId === sc.id;
      }
    }
  }

  return {
    episodeId,
    summary: String(raw.summary || `已从 ${episodeId} 编剧定版稿拆解出物理场次提案，请确认后落盘。`),
    model: modelLabel,
    createdAt: createdAt || new Date().toISOString(),
    recommendedCastAssetIds: Array.from(
      new Set(
        rawCast
          .map((item) => resolveAssetRefToId(item, projectAssets, validAssetIds))
          .filter((id): id is string => Boolean(id))
      )
    ),
    episodeExtensionsDraft: rawExt
      .map((item) => ({
        key: String((item as Record<string, unknown>).key || '').trim(),
        value: String((item as Record<string, unknown>).value || '').trim(),
      }))
      .filter((x) => x.key && x.value),
    ...(collectedVetoes.length > 0 ? { expositionVetoes: collectedVetoes } : {}),
    ...(structureLockDraft ? { structureLockDraft } : {}),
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
  episode?: Episode;
  cartridge?: SkillCartridge | null;
}): AIShotDraft[] {
  const { rawShots, scene, project, validAssetIds, episode, cartridge } = params;
  const ledger = episode?.stateLedger ?? [];
  const ledgerIds = new Set(ledger.map((e) => e.id));
  const discreteFovSet = new Set<number>(DISCRETE_FOV_DEGREES);
  const effectiveCartridge = cartridge ?? project.pinnedCartridgeSnapshot ?? null;
  const baseOrder = episode?.shots.length ?? 0;

  return rawShots
    .filter((sh): sh is Record<string, unknown> => Boolean(sh && typeof sh === 'object'))
    .map((r, idx) => {
      const warnings: string[] = [];

      // P2: Parse performanceBeat FIRST (before shotScale / fovDeg / cameraMovement)
      let performanceBeat: PerformanceBeat | undefined;
      const rawBeat =
        (r.performanceBeat && typeof r.performanceBeat === 'object' && !Array.isArray(r.performanceBeat)
          ? (r.performanceBeat as Record<string, unknown>)
          : null) ??
        (r.performance_beat && typeof r.performance_beat === 'object' && !Array.isArray(r.performance_beat)
          ? (r.performance_beat as Record<string, unknown>)
          : null);
      if (rawBeat) {
        const actionChain = String(rawBeat.actionChain ?? rawBeat.action_chain ?? '').trim();
        const eyeTask = String(rawBeat.eyeTask ?? rawBeat.eye_task ?? '').trim();
        const breath = String(rawBeat.breath ?? '').trim();
        const derivedFramingRationale = String(
          rawBeat.derivedFramingRationale ?? rawBeat.derived_framing_rationale ?? ''
        ).trim();
        const baselineSourceRef = String(
          rawBeat.baselineSourceRef ?? rawBeat.baseline_source_ref ?? ''
        ).trim();
        if (actionChain || eyeTask || breath) {
          performanceBeat = {
            actionChain,
            eyeTask,
            breath,
            ...(derivedFramingRationale ? { derivedFramingRationale } : {}),
            ...(baselineSourceRef ? { baselineSourceRef } : {}),
          };
        }
      }

      const rawPerfText = typeof r.performance === 'string' ? r.performance.trim() : '';
      const performanceText =
        performanceBeat && (!rawPerfText || isPureAdjectivePerformance(rawPerfText))
          ? formatPerformanceFromBeat(performanceBeat)
          : rawPerfText;

      const shotScale = sanitizeScale(r.shotScale);
      const rawFov = Number(r.fovDeg ?? r.fov_deg);
      let fovDeg: DiscreteFovDeg = SHOT_SCALE_TO_FOV[shotScale];
      if (Number.isFinite(rawFov) && rawFov > 0) {
        if (discreteFovSet.has(rawFov)) {
          fovDeg = rawFov as DiscreteFovDeg;
        } else {
          warnings.push(
            `D4 拦截：fovDeg=${rawFov}° 非离散档位（仅允许 84°/63°/47°/29°/18°/12°），已按景别归位为 ${fovDeg}°`
          );
        }
      }
      const lensDistanceNote =
        typeof (r.lensDistanceNote ?? r.lens_distance_note) === 'string' &&
        String(r.lensDistanceNote ?? r.lens_distance_note).trim()
          ? String(r.lensDistanceNote ?? r.lens_distance_note).trim()
          : undefined;

      const rawDur = Number(r.durationSec);
      const durationSec = Number.isFinite(rawDur) ? Math.min(12, Math.max(2, Math.round(rawDur))) : 5;
      const axisSide = sanitizeAxis(r.axisSide);
      const rawLinked = r.linkedAssetIds ?? r.linked_asset_ids;
      const linked: string[] = [];
      if (Array.isArray(rawLinked)) {
        for (const item of rawLinked) {
          const resolved = resolveAssetRefToId(item, project.assets ?? [], validAssetIds);
          if (resolved && !linked.includes(resolved)) {
            linked.push(resolved);
          }
        }
      }
      if (scene.locationAssetId && validAssetIds.has(scene.locationAssetId) && !linked.includes(scene.locationAssetId)) {
        linked.push(scene.locationAssetId);
      }

      const rawGroupType = r.narrativeGroupType;
      const narrativeGroupType =
        typeof rawGroupType === 'string' &&
        VALID_NARRATIVE_GROUP_TYPES.has(rawGroupType as NarrativeGroupType)
          ? (rawGroupType as NarrativeGroupType)
          : undefined;

      const assetStates: Record<string, string> = {};
      const stateEntries: Array<[string, unknown]> = Array.isArray(r.assetStates)
        ? r.assetStates
            .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
            .map((item) => [String(item.assetId ?? item.asset_id ?? item.id ?? '').trim(), item.stateName ?? item.state_name ?? item.state])
        : r.assetStates && typeof r.assetStates === 'object'
        ? Object.entries(r.assetStates as Record<string, unknown>)
        : [];
      if (stateEntries.length > 0) {
        const hasProjectAssets = (project.assets?.length ?? 0) > 0;
        for (const [k, v] of stateEntries) {
          if (!k || typeof v !== 'string' || !v.trim()) continue;
          const cleanState = v.trim();
          if (!hasProjectAssets) {
            assetStates[k] = cleanState;
            continue;
          }
          const resolvedId = resolveAssetRefToId(k, project.assets, validAssetIds);
          const matchedAsset = resolvedId ? project.assets.find((a) => a.id === resolvedId) : undefined;
          if (!matchedAsset) {
            warnings.push(`assetStates 引用未知资产「${k}」已移除（A4）`);
            continue;
          }
          const registered = (matchedAsset.stateVariants ?? []).find(
            (sv) => sv.stateName.trim() === cleanState
          );
          if (!registered) {
            warnings.push(
              `资产 ${matchedAsset.code} 状态「${cleanState}」未在状态变体表登记，已归零拦截（A4）`
            );
            continue;
          }
          assetStates[matchedAsset.id] = registered.stateName;
        }
      }

      // S2: Validate stateLedgerRefs against episode.stateLedger or auto-bind matching ledger entries
      let stateLedgerRefs: string[] | undefined;
      if (ledger.length > 0) {
        const rawRefs = Array.isArray(r.stateLedgerRefs)
          ? r.stateLedgerRefs.map(String).map((s) => s.trim()).filter(Boolean)
          : [];
        const validRefs: string[] = [];
        for (const refId of rawRefs) {
          if (ledgerIds.has(refId)) {
            if (!validRefs.includes(refId)) validRefs.push(refId);
          } else {
            warnings.push(`stateLedgerRefs 引用未知台账条目「${refId}」已移除（S2）`);
          }
        }
        stateLedgerRefs =
          validRefs.length > 0
            ? validRefs
            : resolveDefaultShotLedgerRefs(episode!, scene.id, linked);
      }

      const inPoint = normalizeInOutPoint(r.inPoint, 'inPoint', DEFAULT_SHOT_IN_POINT, warnings);
      const outPoint = normalizeInOutPoint(r.outPoint, 'outPoint', DEFAULT_SHOT_OUT_POINT, warnings);
      const blocking = normalizeBlocking(r.blocking, axisSide, warnings);
      const actionText = String(r.action || '');
      const audioNotesText =
        typeof r.audioNotes === 'string' && r.audioNotes.trim() ? r.audioNotes.trim() : undefined;
      const rawDialogue =
        r.dialogue ?? r.dialog ?? r.spokenDialogue ?? r.spoken_dialogue ?? r.lines;
      let dialogueText: string | undefined;
      if (typeof rawDialogue === 'string' && rawDialogue.trim()) {
        dialogueText = rawDialogue.trim();
      } else if (Array.isArray(rawDialogue)) {
        const joined = rawDialogue
          .map((item) => (typeof item === 'string' ? item.trim() : ''))
          .filter(Boolean)
          .join(' / ');
        if (joined) dialogueText = joined;
      }
      if (!dialogueText && typeof r.minimaxH3PromptEn === 'string') {
        const inlineLines = [...r.minimaxH3PromptEn.matchAll(/<d\b[^>]*>(?:\s*\[[^\]]*\]\s*)?([\s\S]*?)<\/d>/gi)]
          .map((m) => m[1].trim())
          .filter(Boolean);
        if (inlineLines.length > 0) dialogueText = inlineLines.join('\n');
      }
      if (dialogueText) {
        const expOverlap = findShotExpositionOverlap(
          dialogueText,
          actionText,
          audioNotesText
        );
        if (expOverlap.length > 0) {
          warnings.push(
            `S5 解说否决告警（已保留原台词）：对白「${dialogueText}」与画面/声效实证信息（${expOverlap.slice(0, 3).join('、')}）存在复述`
          );
        }
      }

      const cameraPosition = String(r.cameraPosition || '标准平视 A 侧机位');
      const cameraAngle = String(r.cameraAngle || '平视');
      const cameraMovement = sanitizeMovement(r.cameraMovement);
      const composition = String(r.composition || '三分法稳定构图');
      const subjectPlacement = String(r.subjectPlacement || '主体居中偏右');
      const visualStyle = String(r.visualStyle || project.visualConstitution.visualGrammar);
      const lighting = String(
        r.lighting || scene.lightingNote || project.routingSheet.lightingDirection
      );
      const colorPalette = String(r.colorPalette || project.visualConstitution.colorScript);

      const candidateShot: Shot = {
        id: `draft-${idx}`,
        code: `DRAFT-${idx + 1}`,
        sceneId: scene.id,
        order: baseOrder + idx + 1,
        title: String(r.title || `镜头 ${idx + 1}`),
        narrativeGroupId: String(r.narrativeGroupId || `NG-${scene.id}`),
        ...(narrativeGroupType ? { narrativeGroupType } : {}),
        narrativePurpose: String(r.narrativePurpose || '推进本场叙事与情绪'),
        ...(performanceBeat ? { performanceBeat } : {}),
        performance: performanceText,
        action: actionText,
        emotion: String(r.emotion || ''),
        shotScale,
        fovDeg,
        ...(lensDistanceNote ? { lensDistanceNote } : {}),
        cameraPosition,
        cameraAngle,
        cameraMovement,
        composition,
        subjectPlacement,
        spatialRelation: String(r.spatialRelation || scene.spatialLayout || '维持本场主轴线方位'),
        axisSide,
        eyelineDirection: sanitizeEyeline(r.eyelineDirection),
        lighting,
        colorPalette,
        visualStyle,
        inPoint,
        outPoint,
        durationSec,
        editTransition: String(r.editTransition || '动接动硬切'),
        continuityNotes: String(r.continuityNotes || '保持已定版服装与空间轴线一致'),
        dialogue: dialogueText,
        audioNotes: audioNotesText,
        linkedAssetIds: linked,
        ...(Object.keys(assetStates).length > 0 ? { assetStates } : {}),
        ...(stateLedgerRefs && stateLedgerRefs.length > 0 ? { stateLedgerRefs } : {}),
        status: '规划中',
        blocking,
        promptVersions: [],
        activePromptVersion: 1,
      };

      // Surface P2/P3, D2, D3, D4 craft warnings explicitly (never silently pass bad craft!)
      for (const pv of validateShotPerformanceCraft(project, candidateShot)) {
        warnings.push(pv.message);
      }
      for (const lv of validateGlobalCraftLocks(project, episode, candidateShot, effectiveCartridge)) {
        warnings.push(lv.message);
      }
      for (const ch of detectClicheImageryHits(project, candidateShot, effectiveCartridge)) {
        warnings.push(`D3 俗套意象拦截：命中「${ch.matchedTerm}」，${ch.imageryReplacementHint}`);
      }
      const buzzMatch = `${visualStyle} ${cameraPosition} ${cameraAngle} ${composition}`.match(
        VAGUE_CAMERA_BUZZWORD_REGEX
      );
      if (buzzMatch) {
        warnings.push(`D4 拦截：含空泛器材词「${buzzMatch[0]}」`);
      }
      const compMoveMatch = `${cameraPosition} ${cameraAngle} ${composition} ${actionText}`.match(
        COMPOUND_CAMERA_MOVE_REGEX
      );
      if (compMoveMatch) {
        warnings.push(`D4 拦截：含复合多运镜描述「${compMoveMatch[0]}」`);
      }

      const rawH3Candidate =
        typeof r.minimaxH3PromptEn === 'string' && r.minimaxH3PromptEn.trim()
          ? compileMinimaxH3Prompt({
              project,
              episode,
              shot: candidateShot,
              cartridge: effectiveCartridge,
              rawLlmH3Prompt: r.minimaxH3PromptEn.trim(),
              shotOrderOverride: baseOrder + idx + 1,
            })
          : undefined;
      const rawH3 =
        rawH3Candidate && !hasUntranslatedH3Chinese(rawH3Candidate) ? rawH3Candidate : undefined;

      return {
        title: candidateShot.title,
        narrativeGroupId: candidateShot.narrativeGroupId,
        ...(narrativeGroupType ? { narrativeGroupType } : {}),
        narrativePurpose: candidateShot.narrativePurpose,
        ...(performanceBeat ? { performanceBeat } : {}),
        performance: candidateShot.performance,
        action: candidateShot.action,
        emotion: candidateShot.emotion,
        shotScale: candidateShot.shotScale,
        fovDeg: candidateShot.fovDeg,
        ...(lensDistanceNote ? { lensDistanceNote } : {}),
        cameraPosition: candidateShot.cameraPosition,
        cameraAngle: candidateShot.cameraAngle,
        cameraMovement: candidateShot.cameraMovement,
        composition: candidateShot.composition,
        subjectPlacement: candidateShot.subjectPlacement,
        spatialRelation: candidateShot.spatialRelation,
        axisSide: candidateShot.axisSide,
        eyelineDirection: candidateShot.eyelineDirection,
        lighting: candidateShot.lighting,
        colorPalette: candidateShot.colorPalette,
        visualStyle: candidateShot.visualStyle,
        inPoint: candidateShot.inPoint,
        outPoint: candidateShot.outPoint,
        durationSec: candidateShot.durationSec,
        editTransition: candidateShot.editTransition,
        continuityNotes: candidateShot.continuityNotes,
        dialogue: candidateShot.dialogue,
        audioNotes: candidateShot.audioNotes,
        linkedAssetIds: candidateShot.linkedAssetIds,
        ...(Object.keys(assetStates).length > 0 ? { assetStates } : {}),
        ...(stateLedgerRefs && stateLedgerRefs.length > 0 ? { stateLedgerRefs } : {}),
        blocking,
        ...(rawH3 ? { minimaxH3PromptEn: rawH3 } : {}),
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
  groundingMode?: 'auto' | 'multimodal' | 'fact_sheet_only';
}): Promise<AIShotStoryboardProposal> {
  const {
    project,
    episode,
    scene,
    cartridge,
    targetShotCount = 4,
    userDirective,
    aiConfig,
    groundingMode = 'fact_sheet_only',
  } = params;
  const sheet = assembleContinuitySheet(project, episode.id);
  const validAssetIds = new Set(project.assets.map((a) => a.id));

  // A3: Determine whether configured engine supports visual input; attach up to 4 locked scene-relevant images
  let visionSupported = false;
  if (groundingMode === 'multimodal') {
    visionSupported = true;
  } else if (groundingMode === 'auto') {
    if (isTauri()) {
      const store = await getLlmStore().catch(() => null);
      const profile = store ? getActiveLlmProfile(store) : undefined;
      visionSupported = isVisionCapableLlmConfig({
        protocol: profile?.protocol,
        model: profile?.model,
      }).supported;
    } else {
      const cfg = aiConfig ?? DEFAULT_AI_MODEL_CONFIG;
      // server.ts passes allowVisionFallback: true and callAgyJsonWithRetry drops images in that mode,
      // so skip reading/uploading base64 reference images for agy.
      visionSupported =
        cfg.provider === 'agy'
          ? false
          : isVisionCapableLlmConfig({
              provider: cfg.provider,
              model: cfg.model,
            }).supported;
    }
  }

  let groundingImages: Array<{ label?: string; mimeType: string; base64: string }> = [];
  if (visionSupported) {
    const priorityIds = Array.from(
      new Set([
        scene.locationAssetId,
        ...(scene.referencedAssetIds ?? []),
        ...(episode.castAssetIds ?? []),
      ].filter(Boolean))
    );
    const candidateAssets = [
      ...priorityIds
        .map((id) => project.assets.find((a) => a.id === id))
        .filter((a): a is Asset => Boolean(a)),
      ...project.assets.filter((a) => !priorityIds.includes(a.id)),
    ]
      .filter((a) => Boolean(a.referenceImageUrl?.trim()))
      .slice(0, 4);

    const loaded = await Promise.all(
      candidateAssets.map((a, idx) =>
        loadAssetImageAsAttachment(a, `<Picture ${idx + 1}> ${a.code} ${a.name} (${a.type})`)
      )
    );
    groundingImages = loaded.filter((x): x is NonNullable<typeof x> => Boolean(x));
  }

  const literarySource = resolveEpisodeLiterarySource(project, episode);
  const sceneAllocation = episode.structureLock?.sceneAllocations.find(
    (a) => a.sceneId === scene.id
  );
  const lockedTwistAnchor = episode.structureLock?.locked
    ? {
        sceneId: episode.structureLock.twistAnchorSceneId,
        timeSec: episode.structureLock.twistAnchorTimeSec,
        label: episode.structureLock.twistAnchorLabel,
      }
    : undefined;

  const lockedCraftLocks = resolveGlobalCraftLocks(project, episode, cartridge);
  const clicheImageryBlacklist = resolveCartridgeClicheBlacklist(cartridge, project);

  const data = await postJson<{
    provider?: string;
    model: string;
    createdAt: string;
    groundingMode?: 'multimodal' | 'fact_sheet_only' | 'fact_sheet_fallback';
    proposal: Record<string, unknown>;
  }>('/api/generate/shots', {
    projectTitle: project.title,
    aspectRatio: project.aspectRatio,
    episodeId: episode.id,
    scene,
    literaryScript: literarySource || undefined,
    speakerMap: buildSpeakerMapFromScript(literarySource ?? '', project.characterProfiles.map((cp) => cp.name)),
    sceneAllocation,
    lockedTwistAnchor,
    lockedCraftLocks,
    clicheImageryBlacklist,
    stateLedger: episode.stateLedger ?? [],
    visualConstitution: project.visualConstitution,
    stylePlaybook: project.stylePlaybook,
    characterProfiles: project.characterProfiles.map((cp) => ({
      name: cp.name,
      roleSummary: cp.roleSummary,
      motivationFromScript: cp.motivationFromScript,
      uselessDetail: cp.uselessDetail,
      performanceBaseline: cp.performanceBaseline,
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
      status: a.status,
      summary: a.visualFacts ? `[索引] ${a.summary}` : a.summary,
      attributes: a.visualFacts ? undefined : a.attributes,
      visualFacts: a.visualFacts ?? null,
      stateVariants: a.stateVariants ?? [],
      subParts: a.subParts ?? [],
    })),
    cartridge: cartridge
      ? (() => {
          const soul = resolveCartridgeSoul(cartridge);
          return {
            name: cartridge.manifest.name,
            budget: cartridge.budget,
            allowAdjacentSameScale: cartridge.allowAdjacentSameScale ?? false,
            clicheImageryBlacklist,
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
    targetShotCount: sceneAllocation?.targetShotCount ?? targetShotCount,
    userDirective: userDirective?.trim() || undefined,
    ...(groundingImages.length > 0 ? { groundingImages } : {}),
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
    groundingMode: data.groundingMode ?? (groundingImages.length > 0 ? 'multimodal' : 'fact_sheet_only'),
    shots: normalizeAIShotDrafts({ rawShots, scene, project, validAssetIds, episode, cartridge }),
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
    return /(?:http|status(?:\s+code)?)\s*[:=]?\s*(400|401|403|404|405|410|413|415|422)\b/i.test(msg);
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
  reconciliationRejected?: boolean;
  reconciliationDetail?: string;
  craftGateRejected?: boolean;
  craftGateDetail?: string;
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
  concurrency?: number;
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
    concurrency = 3,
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

  const pendingTasks: Array<{ index: number; scene: Scene }> = [];
  for (let i = 0; i < scenesToProcess.length; i++) {
    const sc = scenesToProcess[i];
    const currentEp = current.episodes.find((e) => e.id === episodeId);
    if (!currentEp) break;
    if (currentEp.shots.some((sh) => sh.sceneId === sc.id)) {
      skippedCount += 1;
      continue;
    }
    pendingTasks.push({ index: i, scene: sc });
  }

  const baseEpisodeShots = (current.episodes.find((e) => e.id === episodeId)?.shots ?? []).slice();
  const baseStamp = Date.now().toString(36);
  const generatedBySceneId = new Map<
    string,
    { index: number; scene: Scene; drafts: AIShotStoryboardProposal['shots']; settledAt: string }
  >();

  const buildSceneShots = (
    proj: Project,
    ep: Episode,
    sceneIndex: number,
    sc: Scene,
    drafts: AIShotStoryboardProposal['shots'],
    baseOrder: number,
    settledAt: string
  ): Shot[] => {
    const scNum = sc.id.replace(/\D/g, '') || String(sceneIndex + 1).padStart(2, '0');
    return drafts.map((draft, idx) => {
      const order = baseOrder + idx + 1;
      const shotId = `sh-${baseStamp}-${sceneIndex}-${idx}`;
      const baseShot: Shot = {
        id: shotId,
        code: `S${scNum.padStart(2, '0')}-SH${String(order).padStart(2, '0')}`,
        sceneId: sc.id,
        order,
        title: draft.title,
        narrativeGroupId: draft.narrativeGroupId,
        ...(draft.narrativeGroupType ? { narrativeGroupType: draft.narrativeGroupType } : {}),
        narrativePurpose: draft.narrativePurpose,
        ...(draft.performanceBeat ? { performanceBeat: draft.performanceBeat } : {}),
        performance: draft.performance,
        action: draft.action,
        emotion: draft.emotion,
        shotScale: draft.shotScale,
        fovDeg: draft.fovDeg ?? resolveShotFovDeg(draft),
        ...(draft.lensDistanceNote ? { lensDistanceNote: draft.lensDistanceNote } : {}),
        cameraPosition: draft.cameraPosition,
        cameraAngle: draft.cameraAngle,
        cameraMovement: draft.cameraMovement,
        composition: draft.composition,
        subjectPlacement: draft.subjectPlacement,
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
        ...(draft.stateLedgerRefs ? { stateLedgerRefs: draft.stateLedgerRefs } : {}),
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
      const compiled = compileShotPrompt(proj, ep, baseShot, cartridge);
      const compiledH3Candidate = draft.minimaxH3PromptEn
        ? compileMinimaxH3Prompt({
            project: proj,
            episode: ep,
            shot: baseShot,
            cartridge,
            rawLlmH3Prompt: draft.minimaxH3PromptEn,
            shotOrderOverride: order,
          })
        : undefined;
      const compiledH3 =
        compiledH3Candidate && !hasUntranslatedH3Chinese(compiledH3Candidate)
          ? compiledH3Candidate
          : undefined;
      return {
        ...baseShot,
        promptVersions: [
          {
            id: `pv-${shotId}-v1`,
            version: 1,
            createdAt: settledAt,
            author: '确定性编译器',
            note: '分镜流水线自动编译',
            sourceHash: compiled.sourceHash,
            isManualOverride: false,
            masterPrompt: compiled.masterPrompt,
            negativeConstraints: compiled.negativeConstraints,
            continuityConstraints: compiled.continuityConstraints,
            ...(compiledH3
              ? {
                  providerPromptsEn: {
                    minimax_h3: {
                      prompt: compiledH3,
                      sourceHash: compiled.sourceHash,
                    },
                  },
                }
              : {}),
          },
        ],
      };
    });
  };

  const rebuildOrderedShots = (proj: Project): Shot[] => {
    const ep = proj.episodes.find((e) => e.id === episodeId);
    if (!ep) return baseEpisodeShots;
    const merged: Shot[] = [];
    const orderedScenes = [...ep.scenes].sort((a, b) => a.order - b.order);
    const seenSceneIds = new Set<string>();
    for (const sc of orderedScenes) {
      seenSceneIds.add(sc.id);
      const entry = generatedBySceneId.get(sc.id);
      if (entry) {
        const built = buildSceneShots(
          proj,
          ep,
          entry.index,
          entry.scene,
          entry.drafts,
          merged.length,
          entry.settledAt
        );
        merged.push(...built);
      } else {
        const existing = baseEpisodeShots.filter((sh) => sh.sceneId === sc.id);
        for (const sh of existing) {
          const nextOrder = merged.length + 1;
          merged.push({
            ...sh,
            order: nextOrder,
            code: `SH-${String(nextOrder).padStart(2, '0')}`,
          });
        }
      }
    }
    for (const sh of baseEpisodeShots) {
      if (!seenSceneIds.has(sh.sceneId)) {
        const nextOrder = merged.length + 1;
        merged.push({
          ...sh,
          order: nextOrder,
          code: `SH-${String(nextOrder).padStart(2, '0')}`,
        });
      }
    }
    return merged;
  };

  // Snapshot project/episode before concurrent dispatch so every scene sees identical, deterministic inputs.
  const dispatchProject = current;
  const dispatchEpisode = dispatchProject.episodes.find((e) => e.id === episodeId);
  const maxConcurrency = Math.min(Math.max(1, Math.floor(concurrency || 3)), 3);
  let cursor = 0;
  let fatalError: unknown = null;

  const runWorker = async () => {
    while (cursor < pendingTasks.length && fatalError === null && dispatchEpisode) {
      const task = pendingTasks[cursor++];
      const { index: i, scene: sc } = task;
      onProgress?.(i + 1, scenesToProcess.length, sc);

      const outcome = await executeSceneWithRetry(async () => {
        const sceneAlloc = dispatchEpisode.structureLock?.sceneAllocations.find(
          (a) => a.sceneId === sc.id
        );
        const proposal = await requestShots({
          project: dispatchProject,
          episode: dispatchEpisode,
          scene: sc,
          cartridge,
          targetShotCount: sceneAlloc?.targetShotCount ?? targetShotCount,
          aiConfig,
        });
        if (!proposal.shots || proposal.shots.length === 0) {
          throw new Error(`场次 ${sc.id} 分镜解析为空或未返回有效镜头`);
        }
        return proposal;
      }, sleep);

      if (fatalError !== null) return;

      if (!outcome.ok) {
        if (outcome.fatal) {
          fatalError = outcome.error;
          return;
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
      generatedBySceneId.set(sc.id, {
        index: i,
        scene: sc,
        drafts: outcome.value.shots,
        settledAt: now,
      });
      const orderedShots = rebuildOrderedShots(current);
      current = {
        ...current,
        updatedAt: now,
        episodes: current.episodes.map((ep) =>
          ep.id === episodeId ? { ...ep, shots: orderedShots } : ep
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
      succeededScenes.push({ id: sc.id, title: sc.title, shotCount: outcome.value.shots.length });
      onSceneSettled?.(current);
    }
  };

  const workerCount = Math.min(maxConcurrency, pendingTasks.length);
  if (workerCount > 0) {
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  }
  if (fatalError !== null) {
    throw fatalError;
  }

  let reconciliationRejected = false;
  let reconciliationDetail: string | undefined;
  let craftGateRejected = false;
  let craftGateDetail: string | undefined;

  if (failedScenes.length === 0 && scenesToProcess.length > 0) {
    const doneIds = getDoneSceneIds(current);
    const finalEp = current.episodes.find((e) => e.id === episodeId);
    const recon = finalEp
      ? reconcileEpisodeStructureDuration(current, finalEp, cartridge)
      : null;
    if (recon && recon.hasLock && (!recon.withinTolerance || !recon.twistAnchorMatched)) {
      reconciliationRejected = true;
      const reasons: string[] = [];
      if (!recon.withinTolerance) {
        reasons.push(
          `总时长 ${recon.totalActualSec}s 与锁定值 ${recon.totalTargetSec}s 偏差 ${recon.signedDeviationPct}%（超出 ±${recon.tolerancePct}% 阈值）`
        );
      }
      if (!recon.twistAnchorMatched && recon.twistAnchorDetail) {
        reasons.push(recon.twistAnchorDetail);
      }
      reconciliationDetail = reasons.join('；');
    }

    if (finalEp && (recon?.hasLock || Boolean(current.story?.literaryScript?.trim()))) {
      const stageErrs = validateStageArtifact(current, 'director_storyboard', finalEp);
      if (stageErrs.length > 0) {
        craftGateRejected = true;
        craftGateDetail = stageErrs.slice(0, 3).map((e) => e.message).join('；');
      }
    }

    if (reconciliationRejected || craftGateRejected) {
      const combinedDetail = [reconciliationDetail, craftGateDetail].filter(Boolean).join(' | ');
      const now = new Date().toISOString();
      current = writeCheckpoint(
        {
          ...current,
          updatedAt: now,
          activityLog: [
            {
              id: `act-gate-reject-${Date.now().toString(36)}`,
              timestamp: now,
              actor: reconciliationRejected ? '结构层 S3 对账闸' : '分镜与修饰工艺出口门',
              category: 'shot' as const,
              summary: `${episodeId} 拆镜交卷被打回：${combinedDetail}`,
            },
            ...current.activityLog,
          ].slice(0, 40),
        },
        {
          stageId: 'director_storyboard',
          episodeId,
          status: 'needs_revision',
          completedUnits: doneIds,
          humanApproved: false,
          notes: `出口门打回：${combinedDetail}`,
        }
      );
    } else {
      current = writeCheckpoint(current, {
        stageId: 'director_storyboard',
        episodeId,
        status: 'completed',
        completedUnits: doneIds,
        humanApproved: false,
        notes: `completed_scenes:${doneIds.join(',')}`,
      });
    }
    onSceneSettled?.(current);
  }

  return {
    project: current,
    summary: {
      totalScenes: scenesToProcess.length,
      skippedCount,
      succeededScenes,
      failedScenes,
      ...(reconciliationRejected ? { reconciliationRejected, reconciliationDetail } : {}),
      ...(craftGateRejected ? { craftGateRejected, craftGateDetail } : {}),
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
  const locks = resolveGlobalCraftLocks(params.project, params.episode, params.cartridge);
  const speakerMap = buildSpeakerMapFromScript(
    params.project.story?.literaryScript ?? '',
    (params.project.characterProfiles ?? []).map((cp) => cp.name)
  );
  const seenSpeakers = new Set(speakerMap.map((s) => s.speaker));
  for (const sh of params.episode.shots ?? []) {
    for (const line of (sh.dialogue ?? '').split(/\r?\n/)) {
      const m = line.trim().match(/^([^\s：:，。！？；、…—「」『』（）()]{1,12})[：:]\s*\S/);
      if (m && !seenSpeakers.has(m[1])) {
        seenSpeakers.add(m[1]);
        speakerMap.push({ speaker: m[1], speakerId: `S${speakerMap.length + 1}` });
      }
    }
  }
  const shotById = new Map(params.shots.map((s) => [s.id, s]));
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
      const shotNumber = resolveShotOrderIndex(params.project, params.episode, shot);
      const fovDeg = resolveShotFovDeg(shot);
      const lockedMusicCue = resolveShotMusicCue(locks, shot.sceneId);
      return {
        shotId: shot.id,
        shotNumber,
        fovDeg,
        lockedMusicCue,
        sourceHash: pv.sourceHash,
        mode: adapted.parameters.mode,
        durationSec: Number(adapted.parameters.durationSec || shot.durationSec),
        sceneTitle: scene?.title ?? '',
        dialogue: shot.dialogue ?? '',
        ...(speakerMap.length > 0 ? { speakerMap } : {}),
        audioNotes: shot.audioNotes ?? '',
        assets: assets.map((a, idx) => ({
          subjectTag: `<Subject ${idx + 1}>`,
          pictureTag: `<Picture ${idx + 1}>`,
          name: a.name,
          code: a.code,
          type: a.type,
          summary: a.summary,
          ...(a.attributes && Object.keys(a.attributes).length > 0 ? { attributes: a.attributes } : {}),
          ...(a.visualFacts && Object.keys(a.visualFacts).length > 0 ? { visualFacts: a.visualFacts } : {}),
          isTurnaroundSheet: isCharacterTurnaroundAssetType(a.type),
        })),
        shotDetails: {
          shotNumber: 1,
          episodeShotNumber: shotNumber,
          hasCharacters:
            assets.some((a) => a.type === 'character') || Boolean(shot.dialogue?.trim()),
          fovDeg,
          lockedMusicCue,
          performanceBeat: shot.performanceBeat ?? null,
          performance: shot.performance,
          action: shot.action,
          shotScale: shot.shotScale,
          cameraPosition: shot.cameraPosition,
          cameraAngle: shot.cameraAngle,
          cameraMovement: shot.cameraMovement,
          composition: shot.composition,
          subjectPlacement: shot.subjectPlacement,
          spatialRelation: shot.spatialRelation,
          axisSide: shot.axisSide,
          eyelineDirection: shot.eyelineDirection,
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
      const rawPrompt = String(item.prompt || '').trim();
      const sourceHash = hashByShotId.get(id);
      const shotObj = shotById.get(id);
      if (id && rawPrompt && sourceHash && shotObj) {
        // D1: Deterministically inject subject_definitions template, [Shot N], 6/3 structure, and D2 music lock
        const deterministicPrompt = compileMinimaxH3Prompt({
          project: params.project,
          episode: params.episode,
          shot: shotObj,
          cartridge: params.cartridge,
          rawLlmH3Prompt: rawPrompt,
        });
        if (!hasUntranslatedH3Chinese(deterministicPrompt)) {
          translations[id] = { prompt: deterministicPrompt, sourceHash };
        }
      }
    }
  }

  return { model: modelLabel, translations };
}
