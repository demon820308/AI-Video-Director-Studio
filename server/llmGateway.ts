import { GoogleGenAI } from '@google/genai';

export type AIProviderType = 'gemini' | 'openai' | 'anthropic';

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
        ? `请在 Settings > Secrets 中配置 ${envVar}。`
        : `请在「专家与机器设置」填写 API Key，或在服务端配置 ${envVar}。`;
    throw new MissingApiKeyError(
      resolved.provider,
      `尚未配置 ${providerLabel} 密钥，无法执行${featureLabel}。${hint}`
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

function extractJsonObject(rawText: string): Record<string, unknown> {
  const trimmed = rawText.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    const parsed = JSON.parse(unfenced || '{}');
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

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 55000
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
  useResponseFormat: boolean;
}): Promise<
  { ok: true; data: Record<string, unknown> } | { ok: false; status: number; message: string }
> {
  const normalizedBase = normalizeOpenAIBase(params.baseUrl);
  const endpoint = `${normalizedBase}/chat/completions`;

  const body: Record<string, unknown> = {
    model: params.model,
    messages: [
      { role: 'system', content: params.systemInstruction },
      { role: 'user', content: params.contents },
    ],
  };
  if (params.useResponseFormat) {
    body.response_format = { type: 'json_object' };
  }

  const resp = await fetchWithTimeout(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify(body),
  });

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

  return { ok: true, data: extractJsonObject(text) };
}

async function callOpenAIJsonWithRetry(params: {
  apiKey: string;
  baseUrlOverride?: string;
  model: string;
  systemInstruction: string;
  contents: string;
  responseSchema: Record<string, unknown>;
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
        useResponseFormat,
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
      const retryable = /429|503|502|500|timeout|abort|ECONNRESET|fetch failed/i.test(
        lastError.message
      );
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
  responseSchema: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  const baseUrl = validateSafePublicBaseUrl(
    params.baseUrlOverride || process.env.ANTHROPIC_BASE_URL,
    'https://api.anthropic.com'
  );
  const endpoint = buildAnthropicEndpoint(baseUrl, 'messages');

  const fullSystem = `${params.systemInstruction}\n\n${buildJsonFormatDirective(params.responseSchema)}`;
  let lastError: Error = new Error('Anthropic 模型调用失败');

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const resp = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': params.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: params.model,
          max_tokens: 4096,
          system: fullSystem,
          messages: [{ role: 'user', content: params.contents }],
        }),
      });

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

      return extractJsonObject(text);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      const retryable = /429|529|503|502|500|timeout|abort|ECONNRESET|fetch failed/i.test(
        lastError.message
      );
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
  responseSchema: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  const ai = new GoogleGenAI({
    apiKey: params.apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model: params.model,
        contents: params.contents,
        config: {
          systemInstruction: params.systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: params.responseSchema,
        },
      });
      return extractJsonObject(response.text ?? '{}');
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const retryable = /429|503|502|500|timeout|ECONNRESET|fetch failed/i.test(msg);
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
  responseSchema: Record<string, unknown>;
  featureLabel: string;
}): Promise<{
  provider: AIProviderType;
  model: string;
  data: Record<string, unknown>;
}> {
  const resolved = resolveAIConfig(params.aiConfig);
  const apiKey = resolveEffectiveApiKey(resolved, params.featureLabel);

  let data: Record<string, unknown>;
  if (resolved.provider === 'openai') {
    data = await callOpenAIJsonWithRetry({
      apiKey,
      baseUrlOverride: resolved.baseUrl,
      model: resolved.model,
      systemInstruction: params.systemInstruction,
      contents: params.contents,
      responseSchema: params.responseSchema,
    });
  } else if (resolved.provider === 'anthropic') {
    data = await callAnthropicJsonWithRetry({
      apiKey,
      baseUrlOverride: resolved.baseUrl,
      model: resolved.model,
      systemInstruction: params.systemInstruction,
      contents: params.contents,
      responseSchema: params.responseSchema,
    });
  } else {
    data = await callGeminiJsonWithRetry({
      apiKey,
      model: resolved.model,
      systemInstruction: params.systemInstruction,
      contents: params.contents,
      responseSchema: params.responseSchema,
    });
  }

  return {
    provider: resolved.provider,
    model: resolved.model,
    data,
  };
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
    },
    featureLabel: '模型连通性测试',
  });

  return {
    ok: true,
    provider: result.provider,
    model: result.model,
    latencyMs: Date.now() - started,
  };
}
