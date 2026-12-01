import { GoogleGenAI } from '@google/genai';

export type AIProviderType = 'gemini' | 'openai' | 'anthropic';

export interface LlmImageInput {
  label?: string;
  mimeType: string;
  base64: string;
}

const VALID_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);

export function sanitizeIncomingImages(raw: unknown): LlmImageInput[] {
  if (!Array.isArray(raw)) return [];
  const out: LlmImageInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawMime = typeof rec.mimeType === 'string' ? rec.mimeType.trim().toLowerCase() : '';
    const mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
    if (!VALID_IMAGE_MIME_TYPES.has(mimeType)) continue;
    let base64 = typeof rec.base64 === 'string' ? rec.base64.trim() : '';
    const prefixIdx = base64.indexOf('base64,');
    if (prefixIdx >= 0) {
      base64 = base64.slice(prefixIdx + 7).trim();
    }
    if (!base64 || base64.length > 6 * 1024 * 1024) continue;
    const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : undefined;
    out.push({ label, mimeType, base64 });
    if (out.length >= 4) break;
  }
  return out;
}

export function isVisionRejectionError(errMessage: string): boolean {
  return /(image_url|inlineData|multimodal|vision|does not support image|unsupported.*image|invalid.*content.*type|content must be a string|cannot read.*image|image is not supported)/i.test(
    errMessage
  );
}

export type LlmExecutionStage =
  | 'prep'
  | 'scenes'
  | 'shots'
  | 'skills'
  | 'qa'
  | 'cartridges'
  | 'translate_h3'
  | 'test'
  | 'default';

export interface StageLlmOptionsInput {
  maxTokens?: unknown;
  timeoutMs?: unknown;
}

export interface ResolvedStageLlmOptions {
  stage: LlmExecutionStage;
  maxTokens: number;
  timeoutMs: number;
}

export const MIN_STAGE_ANTHROPIC_MAX_TOKENS = 16384;
export const DEFAULT_STAGE_TIMEOUT_MS = 180_000;
const TEST_STAGE_TIMEOUT_MS = 30_000;

function parsePositiveInt(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return Math.floor(val);
  }
  if (typeof val === 'string' && val.trim()) {
    const parsed = Number(val.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.floor(parsed);
    }
  }
  return undefined;
}

const STAGE_ENV_SUFFIX: Partial<Record<LlmExecutionStage, string>> = {
  prep: 'PREP',
  scenes: 'SCENES',
  shots: 'SHOTS',
  skills: 'SKILLS',
  qa: 'QA',
  cartridges: 'CARTRIDGES',
  translate_h3: 'TRANSLATE_H3',
};

/**
 * Resolves stage-specific max_tokens (>= 16384 for pipeline stages) and timeoutMs (default 180s).
 */
export function resolveStageLlmOptions(
  stage: LlmExecutionStage = 'default',
  overrides?: StageLlmOptionsInput
): ResolvedStageLlmOptions {
  const suffix = STAGE_ENV_SUFFIX[stage];
  const envMaxTokens =
    (suffix ? parsePositiveInt(process.env[`ANTHROPIC_MAX_TOKENS_${suffix}`]) : undefined) ??
    parsePositiveInt(process.env.ANTHROPIC_MAX_TOKENS);
  const envTimeoutMs =
    (suffix ? parsePositiveInt(process.env[`LLM_TIMEOUT_MS_${suffix}`]) : undefined) ??
    parsePositiveInt(process.env.LLM_TIMEOUT_MS);

  const rawMaxTokens =
    parsePositiveInt(overrides?.maxTokens) ?? envMaxTokens ?? MIN_STAGE_ANTHROPIC_MAX_TOKENS;
  const maxTokens =
    stage === 'test'
      ? Math.min(Math.max(rawMaxTokens, 1024), 65536)
      : Math.min(Math.max(rawMaxTokens, MIN_STAGE_ANTHROPIC_MAX_TOKENS), 131072);

  const defaultTimeout = stage === 'test' ? TEST_STAGE_TIMEOUT_MS : DEFAULT_STAGE_TIMEOUT_MS;
  const rawTimeoutMs = parsePositiveInt(overrides?.timeoutMs) ?? envTimeoutMs ?? defaultTimeout;
  const timeoutMs = Math.min(Math.max(rawTimeoutMs, 5_000), 600_000);

  return { stage, maxTokens, timeoutMs };
}

export interface IncomingAIConfig {
  provider?: unknown;
  model?: unknown;
  baseUrl?: unknown;
  apiKey?: unknown;
}

export interface ResolvedAIConfig {
  provider: AIProviderType;
  model: string;
  baseUrl?: string;
  apiKeyOverride?: string;
}

export interface ProviderSummaryItem {
  id: AIProviderType;
  label: string;
  protocol: string;
  configured: boolean;
  defaultModel: string;
  endpointHost: string;
  defaultBaseUrl: string;
  presetModels: string[];
  requiredEnvVar: string;
  optionalEnvVars: string[];
}

export class MissingApiKeyError extends Error {
  readonly code = 'API_KEY_MISSING';
  readonly provider: AIProviderType;

  constructor(provider: AIProviderType, message: string) {
    super(message);
    this.name = 'MissingApiKeyError';
    this.provider = provider;
  }
}

export class InvalidAIConfigError extends Error {
  readonly code = 'INVALID_AI_CONFIG';

  constructor(message: string) {
    super(message);
    this.name = 'InvalidAIConfigError';
  }
}

const DEFAULT_MODELS: Record<AIProviderType, string> = {
  gemini: 'gemini-4-hydrogen',
  openai: 'gpt-4.1',
  anthropic: 'claude-sonnet-4-5',
};

const PRESET_MODELS: Record<AIProviderType, string[]> = {
  gemini: ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-2.5-flash'],
  openai: ['gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'o4-mini'],
  anthropic: ['claude-sonnet-4-5', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
};

const MODEL_ID_REGEX = /^[a-zA-Z0-9._:/-]{1,160}$/;

function isPrivateOrForbiddenHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  // IPv4 checks: loopback (127.0.0.0/8), link-local (169.254.0.0/16), RFC1918 private ranges, CGNAT, 0.0.0.0/8
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }

  // IPv6 private / link-local prefixes
  if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
    return true;
  }

  return false;
}

/**
 * Validates third-party API base URLs to prevent SSRF, embedded credentials, or plaintext key transmission.
 * Only public HTTPS hosts are permitted.
 */
export function validateSafePublicBaseUrl(rawUrl: string | undefined, fallbackUrl: string): string {
  const candidate = (rawUrl || '').trim() || fallbackUrl;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new InvalidAIConfigError('接口地址 URL 格式无效，请填写完整的 https:// 地址。');
  }
  if (parsed.protocol !== 'https:') {
    throw new InvalidAIConfigError('第三方模型接口地址必须使用 https:// 协议。');
  }
  if (parsed.username || parsed.password) {
    throw new InvalidAIConfigError('接口地址 URL 中不允许包含内嵌凭据。');
  }
  if (isPrivateOrForbiddenHost(parsed.hostname)) {
    throw new InvalidAIConfigError('第三方模型接口地址禁止指向本机、内网或元数据地址。');
  }
  return parsed.toString().replace(/\/+$/, '');
}

function normalizeOpenAIBase(baseUrl: string): string {
  const stripped = baseUrl.replace(/\/chat\/completions\/?$/i, '').replace(/\/models\/?$/i, '').replace(/\/+$/, '');
  const parsed = new URL(stripped);
  if (parsed.pathname === '' || parsed.pathname === '/') {
    return `${stripped}/v1`;
  }
  return stripped;
}

function normalizeAnthropicBase(baseUrl: string): string {
  return baseUrl.replace(/\/messages\/?$/i, '').replace(/\/models\/?$/i, '').replace(/\/+$/, '');
}

function buildAnthropicEndpoint(baseUrl: string, resource: 'messages' | 'models'): string {
  const normalized = normalizeAnthropicBase(baseUrl);
  if (normalized.endsWith('/v1')) {
    return `${normalized}/${resource}`;
  }
  return `${normalized}/v1/${resource}`;
}

function getEnvApiKey(provider: AIProviderType): string | null {
  if (provider === 'gemini') {
    const key = process.env.GEMINI_API_KEY?.trim();
    if (!key || key === 'MY_GEMINI_API_KEY') return null;
    return key;
  }
  if (provider === 'openai') {
    const key = process.env.OPENAI_API_KEY?.trim();
    if (!key || key === 'MY_OPENAI_API_KEY') return null;
    return key;
  }
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  if (!key || key === 'MY_ANTHROPIC_API_KEY') return null;
  return key;
}

function getDefaultModelForProvider(provider: AIProviderType): string {
  if (provider === 'openai' && process.env.OPENAI_MODEL?.trim()) {
    const envModel = process.env.OPENAI_MODEL.trim();
    if (MODEL_ID_REGEX.test(envModel)) return envModel;
  }
  if (provider === 'anthropic' && process.env.ANTHROPIC_MODEL?.trim()) {
    const envModel = process.env.ANTHROPIC_MODEL.trim();
    if (MODEL_ID_REGEX.test(envModel)) return envModel;
  }
  return DEFAULT_MODELS[provider];
}

export function resolveAIConfig(incoming?: IncomingAIConfig): ResolvedAIConfig {
  const rawProvider =
    typeof incoming?.provider === 'string' ? incoming.provider.trim().toLowerCase() : 'gemini';
  const provider: AIProviderType =
    rawProvider === 'openai' || rawProvider === 'anthropic' ? rawProvider : 'gemini';

  const rawModel = typeof incoming?.model === 'string' ? incoming.model.trim() : '';
  let model = getDefaultModelForProvider(provider);
  if (rawModel) {
    if (!MODEL_ID_REGEX.test(rawModel)) {
      throw new InvalidAIConfigError('模型名称格式不合法（仅允许字母、数字与 . _ : / - 字符）。');
    }
    model = rawModel;
  }

  let baseUrl: string | undefined;
  if (provider !== 'gemini' && typeof incoming?.baseUrl === 'string' && incoming.baseUrl.trim()) {
    baseUrl = incoming.baseUrl.trim();
  }

  let apiKeyOverride: string | undefined;
  if (provider !== 'gemini' && typeof incoming?.apiKey === 'string' && incoming.apiKey.trim()) {
    const candidateKey = incoming.apiKey.trim();
    if (/[\r\n]/.test(candidateKey) || candidateKey.length > 512) {
      throw new InvalidAIConfigError('API Key 格式不合法。');
    }
    apiKeyOverride = candidateKey;
  }

  return { provider, model, baseUrl, apiKeyOverride };
}

function resolveEffectiveApiKey(resolved: ResolvedAIConfig, featureLabel: string): string {
  // Built-in Gemini strictly uses server environment key only
  const apiKey =
    resolved.provider === 'gemini'
      ? getEnvApiKey('gemini')
      : resolved.apiKeyOverride || getEnvApiKey(resolved.provider);

  if (!apiKey) {
    const envVar =
      resolved.provider === 'openai'
        ? 'OPENAI_API_KEY'
        : resolved.provider === 'anthropic'
        ? 'ANTHROPIC_API_KEY'
        : 'GEMINI_API_KEY';
    const providerLabel =
      resolved.provider === 'openai'
        ? 'OpenAI 协议'
        : resolved.provider === 'anthropic'
        ? 'Anthropic 协议'
        : '内置 Gemini';
    const hint =
      resolved.provider === 'gemini'
        ? `请在项目根目录 .env 中配置 ${envVar}，或进入左侧「专家与机器设置 → AI 推理模型接入」切换为已配置的 OpenAI / Anthropic 协议模型。`
        : `请进入左侧「专家与机器设置 → AI 推理模型接入」填写 API Key，或在项目根目录 .env 中配置 ${envVar}。`;
    throw new MissingApiKeyError(
      resolved.provider,
      `尚未配置 ${providerLabel} 密钥（缺少 ${envVar}），无法执行${featureLabel}。${hint}`
    );
  }
  return apiKey;
}

export function getProvidersSummary(): ProviderSummaryItem[] {
  const safeUrlInfo = (rawUrl: string | undefined, fallback: string) => {
    try {
      const normalized = validateSafePublicBaseUrl(rawUrl, fallback);
      return { url: normalized, host: new URL(normalized).host };
    } catch {
      return { url: fallback, host: '配置无效（请检查 HTTPS 公网地址）' };
    }
  };

  const openaiUrl = safeUrlInfo(process.env.OPENAI_BASE_URL, 'https://api.openai.com/v1');
  const anthropicUrl = safeUrlInfo(process.env.ANTHROPIC_BASE_URL, 'https://api.anthropic.com');

  return [
    {
      id: 'gemini',
      label: '内置 Gemini',
      protocol: 'Google GenAI SDK',
      configured: Boolean(getEnvApiKey('gemini')),
      defaultModel: getDefaultModelForProvider('gemini'),
      endpointHost: 'generativelanguage.googleapis.com',
      defaultBaseUrl: 'https://generativelanguage.googleapis.com',
      presetModels: PRESET_MODELS.gemini,
      requiredEnvVar: 'GEMINI_API_KEY',
      optionalEnvVars: [],
    },
    {
      id: 'openai',
      label: 'OpenAI 协议',
      protocol: 'OpenAI Chat Completions (/v1/chat/completions)',
      configured: Boolean(getEnvApiKey('openai')),
      defaultModel: getDefaultModelForProvider('openai'),
      endpointHost: openaiUrl.host,
      defaultBaseUrl: openaiUrl.url,
      presetModels: PRESET_MODELS.openai,
      requiredEnvVar: 'OPENAI_API_KEY',
      optionalEnvVars: ['OPENAI_BASE_URL', 'OPENAI_MODEL'],
    },
    {
      id: 'anthropic',
      label: 'Anthropic 协议',
      protocol: 'Anthropic Messages (/v1/messages)',
      configured: Boolean(getEnvApiKey('anthropic')),
      defaultModel: getDefaultModelForProvider('anthropic'),
      endpointHost: anthropicUrl.host,
      defaultBaseUrl: anthropicUrl.url,
      presetModels: PRESET_MODELS.anthropic,
      requiredEnvVar: 'ANTHROPIC_API_KEY',
      optionalEnvVars: ['ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL'],
    },
  ];
}

function describeSchemaNode(node: Record<string, unknown>, depth = 0): unknown {
  if (!node || typeof node !== 'object' || depth > 5) return 'string';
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

function buildJsonFormatDirective(responseSchema: Record<string, unknown>): string {
  const blueprint = JSON.stringify(describeSchemaNode(responseSchema), null, 2);
  return [
    '【严格输出格式要求】',
    '你必须只输出一个合法的 JSON 对象（UTF-8 中文内容），不要输出任何解释文字或 Markdown 代码块围栏。',
    'JSON 字段结构必须严格匹配以下模板：',
    blueprint,
  ].join('\n');
}

export function extractJsonObject(rawText: string): Record<string, unknown> {
  const withoutThink = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const unfenced = withoutThink
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (!unfenced) {
    throw new Error('上游模型返回空文本，未输出 JSON 对象。');
  }

  try {
    const parsed = JSON.parse(unfenced);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Try extracting the outermost JSON object if surrounded by preamble text
  }

  const firstBrace = unfenced.indexOf('{');
  const lastBrace = unfenced.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const slice = unfenced.slice(firstBrace, lastBrace + 1);
    const parsed = JSON.parse(slice);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  }

  throw new Error('上游模型返回的内容不是合法的 JSON 对象。');
}

export function validateSchemaRequiredFields(
  data: Record<string, unknown>,
  responseSchema?: Record<string, unknown>
): Record<string, unknown> {
  if (Object.keys(data).length === 0) {
    throw new Error('上游模型返回了空 JSON 对象 {}，缺少必填字段。');
  }
  const required = Array.isArray(responseSchema?.required)
    ? responseSchema.required.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
    : [];
  const props =
    responseSchema?.properties && typeof responseSchema.properties === 'object'
      ? (responseSchema.properties as Record<string, Record<string, unknown>>)
      : undefined;

  for (const key of required) {
    const val = data[key];
    if (val === undefined || val === null) {
      throw new Error(`上游模型返回的 JSON 缺少必填字段：${key}`);
    }
    const propType = String(props?.[key]?.type ?? '').toUpperCase();
    if (propType === 'ARRAY' && !Array.isArray(val)) {
      throw new Error(`上游模型返回的 JSON 字段 ${key} 不是有效数组。`);
    }
    if (propType === 'OBJECT' && (typeof val !== 'object' || Array.isArray(val))) {
      throw new Error(`上游模型返回的 JSON 字段 ${key} 不是有效对象。`);
    }
  }
  return data;
}

const RETRYABLE_LLM_ERROR_REGEX =
  /429|529|503|502|500|timeout|abort|ECONNRESET|fetch failed|空文本|空 JSON|不是合法的 JSON|缺少必填字段|Unexpected/i;

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = DEFAULT_STAGE_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // redirect: 'error' prevents SSRF redirect bypasses to private/metadata hosts
    return await fetch(url, { ...init, redirect: 'error', signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function callOpenAIJsonOnce(params: {
  apiKey: string;
  baseUrl: string;
  model: string;
  systemInstruction: string;
  contents: string;
  images?: LlmImageInput[];
  useResponseFormat: boolean;
  timeoutMs: number;
  responseSchema: Record<string, unknown>;
}): Promise<
  { ok: true; data: Record<string, unknown> } | { ok: false; status: number; message: string }
> {
  const normalizedBase = normalizeOpenAIBase(params.baseUrl);
  const endpoint = `${normalizedBase}/chat/completions`;

  const userContent =
    params.images && params.images.length > 0
      ? [
          { type: 'text', text: params.contents },
          ...params.images.flatMap((img) => [
            ...(img.label ? [{ type: 'text', text: `[参考图标签] ${img.label}` }] : []),
            {
              type: 'image_url',
              image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
            },
          ]),
        ]
      : params.contents;

  const body: Record<string, unknown> = {
    model: params.model,
    messages: [
      { role: 'system', content: params.systemInstruction },
      { role: 'user', content: userContent },
    ],
  };
  if (params.useResponseFormat) {
    body.response_format = { type: 'json_object' };
  }

  const resp = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify(body),
    },
    params.timeoutMs
  );

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    let errMsg = `OpenAI 接口返回 HTTP ${resp.status}`;
    try {
      const parsedErr = JSON.parse(errText) as { error?: { message?: string } };
      if (parsedErr.error?.message) {
        errMsg = `OpenAI 接口错误（HTTP ${resp.status}）：${parsedErr.error.message}`;
      }
    } catch {
      if (errText.trim()) {
        errMsg = `OpenAI 接口错误（HTTP ${resp.status}）：${errText.slice(0, 220)}`;
      }
    }
    return { ok: false, status: resp.status, message: errMsg };
  }

  const json = (await resp.json()) as {
    choices?: { message?: { content?: string | Array<{ type?: string; text?: string }> } }[];
  };
  const content = json.choices?.[0]?.message?.content;
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
      ? content.map((part) => part.text || '').join('\n')
      : '';

  return {
    ok: true,
    data: validateSchemaRequiredFields(extractJsonObject(text), params.responseSchema),
  };
}

async function callOpenAIJsonWithRetry(params: {
  apiKey: string;
  baseUrlOverride?: string;
  model: string;
  systemInstruction: string;
  contents: string;
  images?: LlmImageInput[];
  responseSchema: Record<string, unknown>;
  timeoutMs: number;
}): Promise<Record<string, unknown>> {
  const baseUrl = validateSafePublicBaseUrl(
    params.baseUrlOverride || process.env.OPENAI_BASE_URL,
    'https://api.openai.com/v1'
  );
  const fullSystem = `${params.systemInstruction}\n\n${buildJsonFormatDirective(params.responseSchema)}`;

  let useResponseFormat = true;
  let lastError: Error = new Error('OpenAI 模型调用失败');

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const result = await callOpenAIJsonOnce({
        apiKey: params.apiKey,
        baseUrl,
        model: params.model,
        systemInstruction: fullSystem,
        contents: params.contents,
        images: params.images,
        useResponseFormat,
        timeoutMs: params.timeoutMs,
        responseSchema: params.responseSchema,
      });

      if (result.ok) {
        return result.data;
      }

      if (
        result.status === 400 &&
        useResponseFormat &&
        /response_format|json_object/i.test(result.message)
      ) {
        useResponseFormat = false;
        continue;
      }

      lastError = new Error(result.message);
      const retryable = result.status === 429 || result.status >= 500;
      if (!retryable || attempt === 2) {
        throw lastError;
      }
      await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      const retryable = RETRYABLE_LLM_ERROR_REGEX.test(lastError.message);
      if (!retryable || attempt === 2) {
        throw lastError;
      }
      await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
    }
  }

  throw lastError;
}

async function callAnthropicJsonWithRetry(params: {
  apiKey: string;
  baseUrlOverride?: string;
  model: string;
  systemInstruction: string;
  contents: string;
  images?: LlmImageInput[];
  responseSchema: Record<string, unknown>;
  maxTokens: number;
  timeoutMs: number;
}): Promise<Record<string, unknown>> {
  const baseUrl = validateSafePublicBaseUrl(
    params.baseUrlOverride || process.env.ANTHROPIC_BASE_URL,
    'https://api.anthropic.com'
  );
  const endpoint = buildAnthropicEndpoint(baseUrl, 'messages');

  const fullSystem = `${params.systemInstruction}\n\n${buildJsonFormatDirective(params.responseSchema)}`;
  const userContent =
    params.images && params.images.length > 0
      ? [
          ...params.images.flatMap((img) => [
            ...(img.label ? [{ type: 'text', text: `[参考图标签] ${img.label}` }] : []),
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: img.mimeType,
                data: img.base64,
              },
            },
          ]),
          { type: 'text', text: params.contents },
        ]
      : params.contents;

  let lastError: Error = new Error('Anthropic 模型调用失败');

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const resp = await fetchWithTimeout(
        endpoint,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': params.apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: params.model,
            max_tokens: params.maxTokens,
            system: fullSystem,
            messages: [{ role: 'user', content: userContent }],
          }),
        },
        params.timeoutMs
      );

      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        let errMsg = `Anthropic 接口返回 HTTP ${resp.status}`;
        try {
          const parsedErr = JSON.parse(errText) as { error?: { message?: string } };
          if (parsedErr.error?.message) {
            errMsg = `Anthropic 接口错误（HTTP ${resp.status}）：${parsedErr.error.message}`;
          }
        } catch {
          if (errText.trim()) {
            errMsg = `Anthropic 接口错误（HTTP ${resp.status}）：${errText.slice(0, 220)}`;
          }
        }
        lastError = new Error(errMsg);
        const retryable = resp.status === 429 || resp.status === 529 || resp.status >= 500;
        if (!retryable || attempt === 2) {
          throw lastError;
        }
        await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
        continue;
      }

      const json = (await resp.json()) as {
        content?: Array<{ type?: string; text?: string }>;
      };
      const text = (json.content ?? [])
        .filter((block) => block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('\n');

      return validateSchemaRequiredFields(extractJsonObject(text), params.responseSchema);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      const retryable = RETRYABLE_LLM_ERROR_REGEX.test(lastError.message);
      if (!retryable || attempt === 2) {
        throw lastError;
      }
      await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
    }
  }

  throw lastError;
}

async function callGeminiJsonWithRetry(params: {
  apiKey: string;
  model: string;
  systemInstruction: string;
  contents: string;
  images?: LlmImageInput[];
  responseSchema: Record<string, unknown>;
  timeoutMs: number;
}): Promise<Record<string, unknown>> {
  const ai = new GoogleGenAI({
    apiKey: params.apiKey,
    httpOptions: {
      timeout: params.timeoutMs,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const contentsPayload =
    params.images && params.images.length > 0
      ? [
          ...params.images.flatMap((img) => [
            ...(img.label ? [{ text: `[参考图标签] ${img.label}` }] : []),
            { inlineData: { mimeType: img.mimeType, data: img.base64 } },
          ]),
          { text: params.contents },
        ]
      : params.contents;

  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model: params.model,
        contents: contentsPayload,
        config: {
          systemInstruction: params.systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: params.responseSchema,
        },
      });
      const rawText = typeof response.text === 'string' ? response.text : '';
      return validateSchemaRequiredFields(extractJsonObject(rawText), params.responseSchema);
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const retryable = RETRYABLE_LLM_ERROR_REGEX.test(msg);
      if (!retryable || attempt === 2) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
    }
  }
  throw lastError;
}

/**
 * Live model discovery for OpenAI-compatible (/models) and Anthropic (/v1/models) endpoints.
 */
export async function fetchProviderModels(incoming?: IncomingAIConfig): Promise<{
  provider: AIProviderType;
  endpointHost: string;
  models: string[];
}> {
  const resolved = resolveAIConfig(incoming);

  if (resolved.provider === 'gemini') {
    return {
      provider: 'gemini',
      endpointHost: 'generativelanguage.googleapis.com',
      models: PRESET_MODELS.gemini,
    };
  }

  const apiKey = resolveEffectiveApiKey(resolved, '拉取模型列表');

  if (resolved.provider === 'openai') {
    const safeBase = validateSafePublicBaseUrl(
      resolved.baseUrl || process.env.OPENAI_BASE_URL,
      'https://api.openai.com/v1'
    );
    const normalizedBase = normalizeOpenAIBase(safeBase);
    const endpoint = `${normalizedBase}/models`;

    const resp = await fetchWithTimeout(
      endpoint,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
      },
      20000
    );

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      let errMsg = `拉取 OpenAI 模型列表失败（HTTP ${resp.status}）`;
      try {
        const parsedErr = JSON.parse(errText) as { error?: { message?: string } };
        if (parsedErr.error?.message) {
          errMsg = `拉取 OpenAI 模型列表失败（HTTP ${resp.status}）：${parsedErr.error.message}`;
        }
      } catch {
        if (errText.trim()) {
          errMsg = `拉取 OpenAI 模型列表失败（HTTP ${resp.status}）：${errText.slice(0, 180)}`;
        }
      }
      throw new Error(errMsg);
    }

    const payload = (await resp.json()) as {
      data?: Array<{ id?: string }>;
      models?: Array<{ id?: string } | string>;
    };
    const rawItems = Array.isArray(payload.data)
      ? payload.data
      : Array.isArray(payload.models)
      ? payload.models
      : Array.isArray(payload)
      ? (payload as Array<{ id?: string } | string>)
      : [];

    const models = Array.from(
      new Set(
        rawItems
          .map((item) => (typeof item === 'string' ? item : String(item?.id || '')).trim())
          .filter((id) => id && MODEL_ID_REGEX.test(id))
      )
    ).sort((a, b) => a.localeCompare(b));

    return {
      provider: 'openai',
      endpointHost: new URL(safeBase).host,
      models,
    };
  }

  // Anthropic protocol: GET /v1/models
  const safeBase = validateSafePublicBaseUrl(
    resolved.baseUrl || process.env.ANTHROPIC_BASE_URL,
    'https://api.anthropic.com'
  );
  const endpoint = buildAnthropicEndpoint(safeBase, 'models');

  const resp = await fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        Accept: 'application/json',
      },
    },
    20000
  );

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    let errMsg = `拉取 Anthropic 模型列表失败（HTTP ${resp.status}）`;
    try {
      const parsedErr = JSON.parse(errText) as { error?: { message?: string } };
      if (parsedErr.error?.message) {
        errMsg = `拉取 Anthropic 模型列表失败（HTTP ${resp.status}）：${parsedErr.error.message}`;
      }
    } catch {
      if (errText.trim()) {
        errMsg = `拉取 Anthropic 模型列表失败（HTTP ${resp.status}）：${errText.slice(0, 180)}`;
      }
    }
    throw new Error(errMsg);
  }

  const payload = (await resp.json()) as {
    data?: Array<{ id?: string }>;
    models?: Array<{ id?: string } | string>;
  };
  const rawItems = Array.isArray(payload.data)
    ? payload.data
    : Array.isArray(payload.models)
    ? payload.models
    : [];

  const models = Array.from(
    new Set(
      rawItems
        .map((item) => (typeof item === 'string' ? item : String(item?.id || '')).trim())
        .filter((id) => id && MODEL_ID_REGEX.test(id))
    )
  );

  return {
    provider: 'anthropic',
    endpointHost: new URL(safeBase).host,
    models,
  };
}

export async function callStructuredLlmJson(params: {
  aiConfig?: IncomingAIConfig;
  systemInstruction: string;
  contents: string;
  images?: LlmImageInput[];
  allowVisionFallback?: boolean;
  responseSchema: Record<string, unknown>;
  featureLabel: string;
  stage?: LlmExecutionStage;
  llmOptions?: StageLlmOptionsInput;
}): Promise<{
  provider: AIProviderType;
  model: string;
  data: Record<string, unknown>;
  visionFallbackUsed?: boolean;
}> {
  const resolved = resolveAIConfig(params.aiConfig);
  const apiKey = resolveEffectiveApiKey(resolved, params.featureLabel);
  const stageOptions = resolveStageLlmOptions(params.stage ?? 'default', params.llmOptions);

  const invokeProvider = async (images?: LlmImageInput[]): Promise<Record<string, unknown>> => {
    if (resolved.provider === 'openai') {
      return callOpenAIJsonWithRetry({
        apiKey,
        baseUrlOverride: resolved.baseUrl,
        model: resolved.model,
        systemInstruction: params.systemInstruction,
        contents: params.contents,
        images,
        responseSchema: params.responseSchema,
        timeoutMs: stageOptions.timeoutMs,
      });
    }
    if (resolved.provider === 'anthropic') {
      return callAnthropicJsonWithRetry({
        apiKey,
        baseUrlOverride: resolved.baseUrl,
        model: resolved.model,
        systemInstruction: params.systemInstruction,
        contents: params.contents,
        images,
        responseSchema: params.responseSchema,
        maxTokens: stageOptions.maxTokens,
        timeoutMs: stageOptions.timeoutMs,
      });
    }
    return callGeminiJsonWithRetry({
      apiKey,
      model: resolved.model,
      systemInstruction: params.systemInstruction,
      contents: params.contents,
      images,
      responseSchema: params.responseSchema,
      timeoutMs: stageOptions.timeoutMs,
    });
  };

  try {
    const data = await invokeProvider(params.images);
    return {
      provider: resolved.provider,
      model: resolved.model,
      data,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (params.images && params.images.length > 0 && isVisionRejectionError(msg)) {
      if (params.allowVisionFallback) {
        const data = await invokeProvider(undefined);
        return {
          provider: resolved.provider,
          model: resolved.model,
          data,
          visionFallbackUsed: true,
        };
      }
      throw new InvalidAIConfigError(
        `当前模型（${resolved.provider}/${resolved.model}）不支持视觉图像输入，无法执行${params.featureLabel}。请切换为支持视觉的多模态模型（如 Gemini、GPT-4o/4.1、Claude 3.5+/4 或 Qwen-VL）。`
      );
    }
    throw err;
  }
}

export async function testProviderConnection(incoming?: IncomingAIConfig): Promise<{
  ok: true;
  provider: AIProviderType;
  model: string;
  latencyMs: number;
}> {
  const started = Date.now();
  const result = await callStructuredLlmJson({
    aiConfig: incoming,
    systemInstruction: '你是模型连通性测试助手，仅返回 JSON：{"ok": true, "echo": "ready"}。',
    contents: '请返回连通确认 JSON。',
    responseSchema: {
      type: 'OBJECT',
      properties: {
        ok: { type: 'BOOLEAN' },
        echo: { type: 'STRING' },
      },
      required: ['ok', 'echo'],
    },
    featureLabel: '模型连通性测试',
    stage: 'test',
  });

  return {
    ok: true,
    provider: result.provider,
    model: result.model,
    latencyMs: Date.now() - started,
  };
}
