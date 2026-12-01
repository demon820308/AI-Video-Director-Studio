import { invoke, isTauri } from '@tauri-apps/api/core';
import type { LlmImageAttachment, SkillProposal } from '../types/studio';

export type LlmProtocol = 'agy' | 'openai_compatible' | 'gemini' | 'anthropic';

export interface LlmProfile {
  id: string;
  name: string;
  vendor: string;
  protocol: LlmProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  costPerCallUsd?: number;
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

const sessionBrowserApiKeys = new Map<string, string>();

export function loadBrowserLlmStore(): LlmConfigStore {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_LLM_STORE;
    const raw = localStorage.getItem(LLM_CONFIG_STORAGE_KEY);
    if (!raw) return DEFAULT_LLM_STORE;
    const normalized = normalizeLlmStore(JSON.parse(raw));
    return {
      ...normalized,
      profiles: normalized.profiles.map((p) => ({
        ...p,
        apiKey: p.apiKey || sessionBrowserApiKeys.get(p.id) || '',
      })),
    };
  } catch {
    return DEFAULT_LLM_STORE;
  }
}

export async function getLlmStore(): Promise<LlmConfigStore> {
  if (isTauri()) {
    const raw = await invokeTauri<unknown>('get_llm_config');
    return normalizeLlmStore(raw);
  }
  return loadBrowserLlmStore();
}

export async function saveLlmStore(store: LlmConfigStore): Promise<LlmConfigStore> {
  const normalized = normalizeLlmStore(store);
  if (isTauri()) {
    const saved = await invokeTauri<unknown>('save_llm_config', { config: normalized });
    return normalizeLlmStore(saved);
  }
  for (const profile of normalized.profiles) {
    if (profile.apiKey.trim()) {
      sessionBrowserApiKeys.set(profile.id, profile.apiKey);
    } else {
      sessionBrowserApiKeys.delete(profile.id);
    }
  }
  // Never persist plaintext API keys in browser localStorage
  const redacted: LlmConfigStore = {
    ...normalized,
    profiles: normalized.profiles.map((p) => ({ ...p, apiKey: '' })),
  };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LLM_CONFIG_STORAGE_KEY, JSON.stringify(redacted));
    }
  } catch {
    // ignore storage quota
  }
  return normalized;
}

export function formatTauriError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  if (err && typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    if (typeof obj.message === 'string' && obj.message.trim()) return obj.message;
    if (typeof obj.error === 'string' && obj.error.trim()) return obj.error;
  }
  return fallback;
}

export function toTauriError(err: unknown, fallback = '桌面端调用失败'): Error {
  if (err instanceof Error && err.message.trim()) return err;
  return new Error(formatTauriError(err, fallback));
}

// Tauri invoke rejects with a plain string from Rust Result<_, String>; wrap as Error so callers using `instanceof Error` don't swallow it.
async function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    throw toTauriError(err, `桌面端命令 ${cmd} 执行失败`);
  }
}

export async function fetchLlmModels(profile: LlmProfile): Promise<AgyModelOption[]> {
  if (!isTauri()) return [];
  return invokeTauri<AgyModelOption[]>('fetch_llm_models', { profile });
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
  return invokeTauri<AgyStatus>('probe_agy_status');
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

function stripThinkBlocks(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function extractBalancedJsonObjects(text: string): string[] {
  const candidates: string[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '{') {
      i += 1;
      continue;
    }
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let j = i; j < text.length; j += 1) {
      const ch = text[j];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end > i) {
      candidates.push(text.slice(i, end + 1));
      i = end + 1;
    } else {
      i += 1;
    }
  }
  return candidates;
}

export function parseJsonObject<T>(raw: unknown): T | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as T;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = stripThinkBlocks(raw);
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

  for (const fenceMatch of trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)\s*```/gi)) {
    if (fenceMatch[1]) {
      const fromFence = tryParse(fenceMatch[1].trim());
      if (fromFence) return fromFence;
    }
  }

  for (const candidate of extractBalancedJsonObjects(trimmed)) {
    const fromBraces = tryParse(candidate);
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
  skill: { id: string; name: string; cartridgeId?: string; projectedInputKeys?: string[] }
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
    cartridgeId: skill.cartridgeId ?? '',
    mode: 'gemini',
    summary,
    rationale,
    recommendations,
    continuityWarnings,
    projectedInputKeys: skill.projectedInputKeys ?? [],
    createdAt: new Date().toISOString(),
  };
}

export async function testLlmConnectivity(
  profile: LlmProfile
): Promise<{ model: string; reply: string; elapsedMs: number }> {
  const started = Date.now();
  const res = await invokeTauri<RustLlmCompleteResponse>('llm_complete', {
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

function describeSchemaNode(node: Record<string, unknown>, depth = 0): unknown {
  if (!node || typeof node !== 'object' || depth > 5) return '<string>';
  const rawType = String(node.type || '').toUpperCase();
  if (rawType === 'OBJECT' && node.properties && typeof node.properties === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(
      node.properties as Record<string, Record<string, unknown>>
    )) {
      out[key] = describeSchemaNode(val, depth + 1);
    }
    return out;
  }
  if (rawType === 'ARRAY') {
    const items = (node.items as Record<string, unknown>) || { type: 'STRING' };
    return [describeSchemaNode(items, depth + 1)];
  }
  if (rawType === 'NUMBER' || rawType === 'INTEGER') return 0;
  if (rawType === 'BOOLEAN') return true;
  return typeof node.description === 'string' && node.description.trim()
    ? `<string: ${node.description.trim()}>`
    : '<string>';
}

/**
 * Formats a JSON schema into an explicit system prompt template so desktop LLM protocols
 * without native schema enforcement still emit exact field names.
 */
export function buildJsonFormatDirective(schema: Record<string, unknown>): string {
  const blueprint = JSON.stringify(describeSchemaNode(schema), null, 2);
  return [
    '【严格输出格式要求】',
    '你必须只输出一个合法的 UTF-8 JSON 对象，字段语言严格遵循上方指令，不要输出任何解释文字或 Markdown 代码块围栏。',
    'JSON 字段名与嵌套结构必须严格匹配以下模板（不要改名或省略必填字段）：',
    blueprint,
  ].join('\n');
}

export function unwrapDesktopStructuredData(
  data: Record<string, unknown>,
  jsonSchema?: Record<string, unknown>
): Record<string, unknown> {
  const required = Array.isArray(jsonSchema?.required)
    ? jsonSchema.required.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
    : [];
  if (required.length === 0 || required.every((k) => data[k] !== undefined && data[k] !== null)) {
    return data;
  }
  for (const wrapperKey of ['result', 'proposal', 'data']) {
    const inner = data[wrapperKey];
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      const innerObj = inner as Record<string, unknown>;
      if (required.every((k) => innerObj[k] !== undefined && innerObj[k] !== null)) {
        return innerObj;
      }
    }
  }
  return data;
}

function validateDesktopRequiredFields(
  data: Record<string, unknown>,
  jsonSchema?: Record<string, unknown>
): void {
  if (Object.keys(data).length === 0) {
    throw new Error('桌面端 LLM 返回了空 JSON 对象 {}，缺少必填字段。');
  }
  const required = Array.isArray(jsonSchema?.required)
    ? jsonSchema.required.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
    : [];
  for (const key of required) {
    if (data[key] === undefined || data[key] === null) {
      throw new Error(
        `桌面端 LLM 返回的 JSON 缺少必填字段：${key}（实际顶层字段：${Object.keys(data).join(', ')}）`
      );
    }
  }
}

export async function completeStructuredViaDesktopLlm<T = Record<string, unknown>>(params: {
  systemInstruction: string;
  prompt: string;
  images?: LlmImageAttachment[];
  jsonSchema?: Record<string, unknown>;
  timeoutSec?: number;
  maxTokens?: number;
  profileOverride?: LlmProfile;
}): Promise<{ provider: string; model: string; data: T }> {
  const directive = params.jsonSchema ? buildJsonFormatDirective(params.jsonSchema) : '';
  const systemInstruction = directive
    ? `${params.systemInstruction.trim()}\n\n${directive}`.trim()
    : params.systemInstruction;
  const res = await invokeTauri<RustLlmCompleteResponse>('llm_complete', {
    req: {
      systemInstruction,
      prompt: params.prompt,
      images: params.images ?? [],
      jsonSchema: params.jsonSchema,
      timeoutSec: params.timeoutSec ?? 180,
      maxTokens: Math.max(16384, params.maxTokens ?? 16384),
      profileOverride: params.profileOverride,
    },
  });
  const parsed =
    parseJsonObject<T>(res.structuredOutput) ??
    parseJsonObject<T>(res.text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const preview = (res.text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    throw new Error(
      `桌面端 LLM (${res.provider}/${res.model}) 返回内容不是有效的 JSON 对象，请重试或切换模型。${preview ? `（返回片段：${preview}）` : '（模型返回为空）'}`
    );
  }
  const unwrapped = unwrapDesktopStructuredData(
    parsed as Record<string, unknown>,
    params.jsonSchema
  );
  validateDesktopRequiredFields(unwrapped, params.jsonSchema);
  return {
    provider: res.provider,
    model: res.model,
    data: unwrapped as T,
  };
}


