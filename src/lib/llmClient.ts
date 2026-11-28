import { invoke, isTauri } from '@tauri-apps/api/core';
import type { QAIssue, Shot, SkillDefinition, SkillProposal, Project } from '../types/studio';

export type LlmProtocol = 'agy' | 'openai_compatible' | 'gemini' | 'anthropic';

export interface LlmProfile {
  id: string;
  name: string;
  vendor: string;
  protocol: LlmProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface LlmConfigStore {
  activeProfileId: string;
  profiles: LlmProfile[];
}

export interface AgyModelOption {
  id: string;
  label: string;
}

export interface AgyStatus {
  installed: boolean;
  binPath: string | null;
  loggedIn: boolean;
  models: AgyModelOption[];
  error: string | null;
}

interface RustLlmCompleteResponse {
  provider: string;
  model: string;
  text: string;
  structuredOutput: unknown;
}

export const LLM_CONFIG_STORAGE_KEY = 'ai_video_director_llm_config_v1';

export const LLM_PROFILE_TEMPLATES: {
  id: string;
  label: string;
  name: string;
  vendor: string;
  protocol: LlmProtocol;
  baseUrl: string;
  model: string;
}[] = [
  {
    id: 'minimax-anthropic',
    label: 'MiniMax (Anthropic 兼容)',
    name: 'MiniMax 主力',
    vendor: 'MiniMax',
    protocol: 'anthropic',
    baseUrl: 'https://api.minimaxi.com/anthropic/v1',
    model: 'MiniMax-M2.5',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    name: 'DeepSeek 推演',
    vendor: 'DeepSeek',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    id: 'qwen',
    label: '通义千问 (百炼)',
    name: '通义千问 Qwen',
    vendor: '阿里云百炼',
    protocol: 'openai_compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    name: 'OpenAI GPT',
    vendor: 'OpenAI',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4.1-mini',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    name: 'Gemini 官方接口',
    vendor: 'Google',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-flash',
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    name: 'Claude 官方接口',
    vendor: 'Anthropic',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-sonnet-4-20250514',
  },
  {
    id: 'ollama',
    label: 'Ollama 本地模型',
    name: 'Ollama 本地',
    vendor: 'Ollama',
    protocol: 'openai_compatible',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5:14b',
  },
  {
    id: 'agy',
    label: 'Antigravity CLI (agy)',
    name: 'Antigravity CLI',
    vendor: 'Antigravity CLI',
    protocol: 'agy',
    baseUrl: '',
    model: 'gemini-4-hydrogen-medium',
  },
];

export const DEFAULT_LLM_STORE: LlmConfigStore = {
  activeProfileId: 'profile-agy-default',
  profiles: [
    {
      id: 'profile-agy-default',
      name: 'Antigravity CLI 默认',
      vendor: 'Antigravity CLI',
      protocol: 'agy',
      baseUrl: '',
      apiKey: '',
      model: 'gemini-4-hydrogen-medium',
    },
  ],
};

function isProtocol(v: unknown): v is LlmProtocol {
  return v === 'agy' || v === 'openai_compatible' || v === 'gemini' || v === 'anthropic';
}

export function normalizeLlmStore(raw: unknown): LlmConfigStore {
  if (!raw || typeof raw !== 'object') return DEFAULT_LLM_STORE;
  const obj = raw as Record<string, unknown>;

  if (Array.isArray(obj.profiles) && obj.profiles.length > 0) {
    const profiles: LlmProfile[] = obj.profiles
      .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
      .map((p, idx) => ({
        id: typeof p.id === 'string' && p.id.trim() ? p.id : `profile-${idx + 1}`,
        name: typeof p.name === 'string' && p.name.trim() ? p.name : `模型配置 ${idx + 1}`,
        vendor: typeof p.vendor === 'string' && p.vendor.trim() ? p.vendor : '自定义提供商',
        protocol: isProtocol(p.protocol) ? p.protocol : 'openai_compatible',
        baseUrl: typeof p.baseUrl === 'string' ? p.baseUrl : '',
        apiKey: typeof p.apiKey === 'string' ? p.apiKey : '',
        model: typeof p.model === 'string' ? p.model : '',
      }));
    if (profiles.length > 0) {
      const activeId =
        typeof obj.activeProfileId === 'string' && profiles.some((p) => p.id === obj.activeProfileId)
          ? obj.activeProfileId
          : profiles[0].id;
      return { activeProfileId: activeId, profiles };
    }
  }

  // Migrate legacy single-config format
  if (isProtocol(obj.provider)) {
    const protocol = obj.provider;
    const baseUrl = typeof obj.baseUrl === 'string' ? obj.baseUrl : '';
    const model =
      protocol === 'agy' && typeof obj.agyModel === 'string' && obj.agyModel.trim()
        ? obj.agyModel
        : typeof obj.model === 'string'
        ? obj.model
        : '';
    return {
      activeProfileId: 'profile-migrated',
      profiles: [
        {
          id: 'profile-migrated',
          name: protocol === 'agy' ? 'Antigravity CLI' : '已迁移配置',
          vendor:
            baseUrl.includes('minimaxi') || baseUrl.includes('minimax')
              ? 'MiniMax'
              : protocol === 'agy'
              ? 'Antigravity CLI'
              : protocol === 'gemini'
              ? 'Google'
              : protocol === 'anthropic'
              ? 'Anthropic'
              : 'OpenAI 兼容',
          protocol,
          baseUrl,
          apiKey: typeof obj.apiKey === 'string' ? obj.apiKey : '',
          model,
        },
      ],
    };
  }

  return DEFAULT_LLM_STORE;
}

export function getActiveLlmProfile(store: LlmConfigStore): LlmProfile {
  return (
    store.profiles.find((p) => p.id === store.activeProfileId) ??
    store.profiles[0] ??
    DEFAULT_LLM_STORE.profiles[0]
  );
}

export function loadBrowserLlmStore(): LlmConfigStore {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_LLM_STORE;
    const raw = localStorage.getItem(LLM_CONFIG_STORAGE_KEY);
    if (!raw) return DEFAULT_LLM_STORE;
    return normalizeLlmStore(JSON.parse(raw));
  } catch {
    return DEFAULT_LLM_STORE;
  }
}

export async function getLlmStore(): Promise<LlmConfigStore> {
  if (isTauri()) {
    const raw = await invoke<unknown>('get_llm_config');
    return normalizeLlmStore(raw);
  }
  return loadBrowserLlmStore();
}

export async function saveLlmStore(store: LlmConfigStore): Promise<LlmConfigStore> {
  const normalized = normalizeLlmStore(store);
  if (isTauri()) {
    const saved = await invoke<unknown>('save_llm_config', { config: normalized });
    return normalizeLlmStore(saved);
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LLM_CONFIG_STORAGE_KEY, JSON.stringify(normalized));
    }
  } catch {
    // ignore storage quota
  }
  return normalized;
}

export function formatTauriError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return fallback;
}

export async function fetchLlmModels(profile: LlmProfile): Promise<AgyModelOption[]> {
  if (!isTauri()) return [];
  return invoke<AgyModelOption[]>('fetch_llm_models', { profile });
}

export async function probeAgyStatus(): Promise<AgyStatus> {
  if (!isTauri()) {
    return {
      installed: false,
      binPath: null,
      loggedIn: false,
      models: [],
      error: 'agy CLI 仅支持在 Tauri 桌面端调用',
    };
  }
  return invoke<AgyStatus>('probe_agy_status');
}

export function isLlmConfigured(
  store: LlmConfigStore,
  agyStatus: AgyStatus | null,
  serverAiConfigured: boolean
): boolean {
  if (!isTauri()) {
    return serverAiConfigured;
  }
  const profile = getActiveLlmProfile(store);
  if (profile.protocol === 'agy') {
    return Boolean(agyStatus?.installed && agyStatus?.loggedIn);
  }
  const base = profile.baseUrl.trim();
  const isLocal = base.includes('localhost') || base.includes('127.0.0.1');
  return Boolean(
    profile.model.trim() &&
      (profile.apiKey.trim() || (profile.protocol === 'openai_compatible' && isLocal))
  );
}

export function parseJsonObject<T>(raw: unknown): T | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as T;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const tryParse = (candidate: string): T | null => {
    try {
      const parsed = JSON.parse(candidate);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as T)
        : null;
    } catch {
      return null;
    }
  };

  const direct = tryParse(trimmed);
  if (direct) return direct;

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch?.[1]) {
    const fromFence = tryParse(fenceMatch[1].trim());
    if (fromFence) return fromFence;
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const fromBraces = tryParse(trimmed.slice(firstBrace, lastBrace + 1));
    if (fromBraces) return fromBraces;
  }

  return null;
}

function asText(val: unknown): string {
  if (typeof val === 'string') return val.trim();
  if (Array.isArray(val)) {
    return val.map(asText).filter(Boolean).join('；');
  }
  if (val && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    const priority = obj.overallVerdict ?? obj.summary ?? obj.conclusion ?? obj.verdict ?? obj.text;
    if (typeof priority === 'string' && priority.trim()) {
      return priority.trim();
    }
    return Object.entries(obj)
      .map(([, v]) => asText(v))
      .filter(Boolean)
      .join('；');
  }
  return '';
}

export function normalizeSkillProposal(
  rawInput: unknown,
  fallbackText: string,
  skill: Pick<SkillDefinition, 'id' | 'name'>
): SkillProposal {
  const root = parseJsonObject<Record<string, unknown>>(rawInput) ?? {};
  const payload =
    root.result && typeof root.result === 'object' && !Array.isArray(root.result)
      ? (root.result as Record<string, unknown>)
      : root;

  const summaryObj =
    payload.summary && typeof payload.summary === 'object' && !Array.isArray(payload.summary)
      ? (payload.summary as Record<string, unknown>)
      : null;

  const summary =
    asText(payload.summary) ||
    asText(payload.overallVerdict) ||
    (fallbackText.trim().startsWith('{')
      ? 'AI 已完成分析，但返回结构异常，请重试或切换模型。'
      : fallbackText.trim().slice(0, 220)) ||
    'AI 已完成专业分析。';

  const rationale =
    asText(payload.rationale) ||
    (summaryObj ? asText(summaryObj.strengths ?? summaryObj.analysis ?? summaryObj.reason) : '') ||
    '';

  const rawRecs = Array.isArray(payload.recommendations)
    ? payload.recommendations
    : summaryObj && Array.isArray(summaryObj.recommendations)
    ? summaryObj.recommendations
    : [];

  const recommendations = rawRecs
    .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
    .map((r) => ({
      title: asText(r.title) || '优化建议',
      detail: asText(r.detail) || asText(r.description) || '',
      targetField: typeof r.targetField === 'string' ? r.targetField : undefined,
      suggestedValue: typeof r.suggestedValue === 'string' ? r.suggestedValue : undefined,
    }))
    .filter((r) => r.detail || r.title);

  const rawWarnings = Array.isArray(payload.continuityWarnings)
    ? payload.continuityWarnings
    : summaryObj && Array.isArray(summaryObj.continuityWarnings)
    ? summaryObj.continuityWarnings
    : [];
  const continuityWarnings = rawWarnings.map(asText).filter(Boolean);

  return {
    skillId: skill.id,
    skillName: skill.name,
    mode: 'gemini',
    summary,
    rationale,
    recommendations,
    continuityWarnings,
    createdAt: new Date().toISOString(),
  };
}

const SKILL_JSON_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    rationale: { type: 'string' },
    recommendations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          detail: { type: 'string' },
          targetField: { type: 'string' },
          suggestedValue: { type: 'string' },
        },
        required: ['title', 'detail'],
      },
    },
    continuityWarnings: {
      type: 'array',
      items: { type: 'string' },
    },
  },
  required: ['summary', 'rationale', 'recommendations', 'continuityWarnings'],
};

const QA_JSON_SCHEMA = {
  type: 'object',
  properties: {
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          category: { type: 'string' },
          severity: { type: 'string' },
          title: { type: 'string' },
          targetType: { type: 'string' },
          targetId: { type: 'string' },
          targetLabel: { type: 'string' },
          evidence: { type: 'string' },
          suggestedFix: { type: 'string' },
        },
        required: ['title', 'evidence', 'suggestedFix'],
      },
    },
  },
  required: ['issues'],
};

export async function testLlmConnectivity(
  profile: LlmProfile
): Promise<{ model: string; reply: string; elapsedMs: number }> {
  const started = Date.now();
  const res = await invoke<RustLlmCompleteResponse>('llm_complete', {
    req: {
      systemInstruction: '你是连接测试助手，请用简短中文回复。',
      prompt: '请仅回复“连接正常”四个字。',
      timeoutSec: 45,
      profileOverride: profile,
    },
  });
  return {
    model: res.model,
    reply: res.text.trim() || '连接正常',
    elapsedMs: Date.now() - started,
  };
}

export async function executeSkillViaDesktopLlm(
  skill: SkillDefinition,
  project: Project,
  shot?: Shot
): Promise<SkillProposal> {
  const userDirective = shot
    ? `请重点分析镜头 ${shot.code}（${shot.title}）并提出可落地的专业改进建议。`
    : `请针对项目《${project.title}》提供专业审查与创作提案。`;

  const contextPayload = {
    title: project.title,
    synopsis: project.synopsis,
    aspectRatio: project.aspectRatio,
    bible: project.bible,
    sceneCount: project.scenes.length,
    shot: shot ?? project.shots[0] ?? null,
  };

  const prompt = [
    `当前调用的专业 Skill：${skill.name} (${skill.id})`,
    `创作者指令：${userDirective}`,
    `当前项目上下文（JSON）：`,
    JSON.stringify(contextPayload),
    `请严格只输出一个 JSON 对象，summary 和 rationale 必须是纯中文字符串（禁止嵌套对象），格式如下：
{
  "summary": "1-2句核心结论字符串",
  "rationale": "导演/专业视角的详细依据与推理说明",
  "recommendations": [
    { "title": "建议标题", "detail": "可执行改进详情", "targetField": "可选字段如 bible.toneAndPacing", "suggestedValue": "可选建议文本" }
  ],
  "continuityWarnings": ["连续性风险提示"]
}`,
  ].join('\n\n');

  const res = await invoke<RustLlmCompleteResponse>('llm_complete', {
    req: {
      systemInstruction: skill.systemPrompt,
      prompt,
      jsonSchema: SKILL_JSON_SCHEMA,
      timeoutSec: 240,
    },
  });

  return normalizeSkillProposal(res.structuredOutput ?? res.text, res.text, skill);
}

export async function analyzeQaViaDesktopLlm(project: Project): Promise<Partial<QAIssue>[]> {
  const snapshot = {
    title: project.title,
    aspectRatio: project.aspectRatio,
    bible: project.bible,
    assets: project.assets.map((a) => ({
      id: a.id,
      code: a.code,
      name: a.name,
      type: a.type,
      status: a.status,
      attributes: a.attributes,
    })),
    scenes: project.scenes,
    shots: project.shots.map((s) => ({
      id: s.id,
      code: s.code,
      sceneId: s.sceneId,
      shotScale: s.shotScale,
      cameraMovement: s.cameraMovement,
      axisSide: s.axisSide,
      eyelineDirection: s.eyelineDirection,
      action: s.action,
      lighting: s.lighting,
      linkedAssetIds: s.linkedAssetIds,
    })),
  };

  const prompt = `请作为资深电影场记与 AI 视频制作监制，审查以下项目数据的连续性、资产一致性、轴线视线逻辑和 Prompt 完整性，返回 2-4 条高价值问题（JSON 格式 {"issues": [...]}，勿重复显而易见的空值错误）：\n\n${JSON.stringify(snapshot)}`;

  const res = await invoke<RustLlmCompleteResponse>('llm_complete', {
    req: {
      systemInstruction:
        '你是 AI Video Director Studio 的连续性与制作 QA 审查员。你只提出可供人类导演确认的审查意见，绝不静默修改数据。严格输出 JSON。',
      prompt,
      jsonSchema: QA_JSON_SCHEMA,
      timeoutSec: 240,
    },
  });

  const parsed =
    parseJsonObject<{ issues?: Partial<QAIssue>[] }>(res.structuredOutput) ??
    parseJsonObject<{ issues?: Partial<QAIssue>[] }>(res.text);

  return Array.isArray(parsed?.issues) ? parsed.issues : [];
}

export async function generateStudioContent(
  kind: import('../engine/studioGeneration').StudioGenerationKind,
  project: Project,
  scene?: import('../types/studio').Scene
): Promise<import('../engine/studioGeneration').StudioGenerationPreview> {
  const {
    STUDIO_GENERATION_SCHEMAS,
    buildStudioGenerationPrompt,
    normalizeGeneratedAssets,
    normalizeGeneratedBible,
    normalizeGeneratedShots,
    normalizeGeneratedStoryScenes,
  } = await import('../engine/studioGeneration');

  const { systemInstruction, prompt } = buildStudioGenerationPrompt(kind, project, scene);
  let rawOutput: unknown = null;

  if (isTauri()) {
    const res = await invoke<RustLlmCompleteResponse>('llm_complete', {
      req: {
        systemInstruction,
        prompt,
        jsonSchema: STUDIO_GENERATION_SCHEMAS[kind],
        timeoutSec: 240,
      },
    });
    rawOutput = res.structuredOutput ?? res.text;
  } else {
    const response = await fetch('/api/studio/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind,
        systemInstruction,
        prompt,
        jsonSchema: STUDIO_GENERATION_SCHEMAS[kind],
      }),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || 'AI 生成接口调用失败。');
    }
    rawOutput = data.result ?? data;
  }

  if (kind === 'bible') {
    return { kind: 'bible', data: normalizeGeneratedBible(rawOutput, project) };
  }
  if (kind === 'story_scenes') {
    return { kind: 'story_scenes', data: normalizeGeneratedStoryScenes(rawOutput, project) };
  }
  if (kind === 'assets') {
    return { kind: 'assets', data: normalizeGeneratedAssets(rawOutput, project) };
  }
  const targetScene = scene ?? project.scenes[0];
  return {
    kind: 'storyboard_shots',
    sceneId: targetScene?.id ?? 'SC-01',
    sceneTitle: targetScene?.title ?? '开场主场景',
    data: normalizeGeneratedShots(rawOutput, project),
  };
}

export async function runStoryPrepPipeline(
  initialProject: Project,
  onProgress?: (step: number, total: number, message: string) => void
): Promise<Project> {
  const { applyGeneratedPreviewToProject } = await import('../engine/studioGeneration');
  const { runProductionQA } = await import('../engine/qaEngine');

  let current = initialProject;

  onProgress?.(1, 2, '正在构思创作总纲与视觉基调 (1/2)...');
  const biblePreview = await generateStudioContent('bible', current);
  current = applyGeneratedPreviewToProject(current, biblePreview, true);

  onProgress?.(2, 2, '正在编写剧本并拆解场次，完成后请您审核 (2/2)...');
  const storyPreview = await generateStudioContent('story_scenes', current);
  current = applyGeneratedPreviewToProject(current, storyPreview, true);

  return {
    ...current,
    updatedAt: new Date().toISOString(),
    qaIssues: runProductionQA(current),
  };
}

export async function runAssetsPipeline(
  initialProject: Project,
  onProgress?: (step: number, total: number, message: string) => void
): Promise<Project> {
  const { applyGeneratedPreviewToProject } = await import('../engine/studioGeneration');
  const { runProductionQA } = await import('../engine/qaEngine');

  onProgress?.(1, 1, '已确认剧本，正在提取角色/场景/道具资产与生图 Prompt...');
  const assetsPreview = await generateStudioContent('assets', initialProject);
  const current = applyGeneratedPreviewToProject(initialProject, assetsPreview, true);

  return {
    ...current,
    updatedAt: new Date().toISOString(),
    qaIssues: runProductionQA(current),
  };
}

export async function runPrepPipeline(
  initialProject: Project,
  onProgress?: (step: number, total: number, message: string) => void
): Promise<Project> {
  const withStory = await runStoryPrepPipeline(initialProject, (step, _total, msg) => {
    onProgress?.(step, 3, msg);
  });
  return runAssetsPipeline(withStory, (_step, _total, msg) => {
    onProgress?.(3, 3, msg);
  });
}

export async function runStoryboardPipeline(
  initialProject: Project,
  onProgress?: (step: number, total: number, message: string) => void
): Promise<Project> {
  const { applyGeneratedPreviewToProject } = await import('../engine/studioGeneration');
  const { runProductionQA } = await import('../engine/qaEngine');

  let current: Project = { ...initialProject, shots: [] };
  const scenesToShot = current.scenes.slice(0, 12);
  for (let i = 0; i < scenesToShot.length; i++) {
    const sc = scenesToShot[i];
    onProgress?.(
      i + 1,
      scenesToShot.length,
      `正在基于已建档资产生成第 ${i + 1}/${scenesToShot.length} 场分镜与视频 Prompt（${sc.title}）...`
    );
    const shotPreview = await generateStudioContent('storyboard_shots', current, sc);
    current = applyGeneratedPreviewToProject(current, shotPreview, true);
  }

  return {
    ...current,
    updatedAt: new Date().toISOString(),
    qaIssues: runProductionQA(current),
  };
}

export async function runOneClickPipeline(
  initialProject: Project,
  onProgress?: (step: number, total: number, message: string) => void
): Promise<Project> {
  const prepped = await runPrepPipeline(initialProject, onProgress);
  return runStoryboardPipeline(prepped, onProgress);
}
