import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';

const Type = {
  OBJECT: 'OBJECT',
  STRING: 'STRING',
  ARRAY: 'ARRAY',
  NUMBER: 'NUMBER',
  INTEGER: 'INTEGER',
  BOOLEAN: 'BOOLEAN',
} as const;
import {
  callStructuredLlmJson,
  fetchProviderModels,
  getProvidersSummary,
  InvalidAIConfigError,
  MissingApiKeyError,
  sanitizeIncomingImages,
  testProviderConnection,
} from './server/llmGateway';
import {
  buildAssetInspectPromptContract,
  prepareScenesGenerationContract,
  prepareShotsGenerationContract,
  resolveShotGroundingMode,
} from './src/machine/assetVisionEngine';
import {
  MINIMAX_H3_TRANSLATE_SYSTEM_PROMPT,
} from './src/machine/compileEngine';
import { buildPrepPromptContract } from './src/machine/prepContract';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST?.trim() || '127.0.0.1';
const isProduction = process.env.NODE_ENV === 'production';

const LOCAL_AUTH_COOKIE = 'avds_local_token';

function isLoopbackHostName(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

function isLoopbackAddress(ip: string | undefined): boolean {
  if (!ip) return false;
  const normalized = ip.trim().toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '::ffff:127.0.0.1'
  );
}

function parseCookieValue(cookieHeader: string | undefined, name: string): string {
  if (!cookieHeader) return '';
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return '';
}

function tokensMatch(expected: string, actual: string): boolean {
  if (!expected || !actual) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function extractPresentedApiToken(req: express.Request): string {
  const headerToken = req.header('x-avds-token')?.trim();
  if (headerToken) return headerToken;
  const authHeader = req.header('authorization')?.trim() ?? '';
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  return parseCookieValue(req.headers.cookie, LOCAL_AUTH_COOKIE);
}

function handleLlmRouteError(res: express.Response, err: unknown, label: string): void {
  if (err instanceof MissingApiKeyError) {
    res.status(503).json({
      error: err.message,
      code: err.code,
      provider: err.provider,
    });
    return;
  }
  if (err instanceof InvalidAIConfigError) {
    res.status(400).json({
      error: err.message,
      code: err.code,
    });
    return;
  }
  const message = err instanceof Error ? err.message : `${label}失败`;
  res.status(502).json({
    error: `${label}遇到上游错误：${message}`,
    code: 'UPSTREAM_ERROR',
  });
}

export function createServerApp(options?: {
  apiToken?: string;
  host?: string;
}): { app: express.Express; apiToken: string; usingExplicitToken: boolean } {
  const app = express();
  app.use(express.json({ limit: '16mb' }));

  const envToken = (options?.apiToken ?? process.env.AVDS_API_TOKEN ?? '').trim();
  const usingExplicitToken = envToken.length > 0;
  const apiToken = usingExplicitToken ? envToken : crypto.randomBytes(24).toString('hex');
  const effectiveHost = options?.host ?? HOST;
  const allowAutoLoopbackCookie = !usingExplicitToken && isLoopbackHostName(effectiveHost);

  if (allowAutoLoopbackCookie) {
    app.use((req, res, next) => {
      if (
        req.method === 'GET' &&
        !req.path.startsWith('/api/') &&
        (req.headers.accept ?? '').includes('text/html') &&
        isLoopbackAddress(req.ip || req.socket?.remoteAddress)
      ) {
        res.cookie(LOCAL_AUTH_COOKIE, apiToken, {
          httpOnly: true,
          sameSite: 'strict',
          path: '/',
        });
      }
      next();
    });
  }

  const requireLocalApiAuth: express.RequestHandler = (req, res, next) => {
    const presented = extractPresentedApiToken(req);
    if (!tokensMatch(apiToken, presented)) {
      res.status(401).json({
        error: usingExplicitToken
          ? '未授权访问：服务端已启用访问令牌（AVDS_API_TOKEN），请提供有效的 x-avds-token / Bearer 令牌。'
          : '未授权访问：缺少有效的本地访问令牌，请通过本地浏览器页面访问或在请求头携带 x-avds-token。',
        code: 'UNAUTHORIZED',
      });
      return;
    }
    next();
  };

  app.post('/api/auth/session', (req, res) => {
    const presented =
      typeof req.body?.token === 'string'
        ? req.body.token.trim()
        : extractPresentedApiToken(req);
    if (!tokensMatch(apiToken, presented)) {
      res.status(401).json({
        error: '访问令牌无效，无法建立本地会话。',
        code: 'UNAUTHORIZED',
      });
      return;
    }
    res.cookie(LOCAL_AUTH_COOKIE, apiToken, {
      httpOnly: true,
      sameSite: 'strict',
      path: '/',
    });
    res.json({ ok: true });
  });

  app.get('/api/health', (_req, res) => {
    const providers = getProvidersSummary();
    const defaultProvider = providers.find((p) => p.configured) ?? providers[0];
    res.json({
      ok: true,
      authRequired: true,
      aiConfigured: providers.some((p) => p.configured),
      model: defaultProvider?.defaultModel ?? 'gpt-4.1',
      providers: providers.map((p) => ({
        id: p.id,
        configured: p.configured,
        defaultModel: p.defaultModel,
      })),
    });
  });

  app.get('/api/ai/providers', requireLocalApiAuth, (_req, res) => {
    res.json({
      providers: getProvidersSummary(),
    });
  });

  app.post('/api/ai/models', requireLocalApiAuth, async (req, res) => {
    try {
      const result = await fetchProviderModels(req.body?.aiConfig);
      res.json(result);
    } catch (err: unknown) {
      handleLlmRouteError(res, err, '拉取模型列表');
    }
  });

  app.post('/api/ai/test', requireLocalApiAuth, async (req, res) => {
    try {
      const result = await testProviderConnection(req.body?.aiConfig);
      res.json(result);
    } catch (err: unknown) {
      handleLlmRouteError(res, err, '模型连通性测试');
    }
  });

  app.post('/api/skills/execute', requireLocalApiAuth, async (req, res) => {
    try {
      const { skillId, skillName, systemInstruction, contextPayload, userDirective, aiConfig, llmOptions } =
        req.body ?? {};
      if (!skillId || !systemInstruction) {
        res.status(400).json({ error: '缺少必填参数 skillId 或 systemInstruction。' });
        return;
      }

      const prompt = [
        `当前调用的专业 Skill：${skillName || skillId}`,
        `创作者指令：${userDirective || '基于现有项目资料提供专业结构化建议'}`,
        `当前项目上下文（JSON）：`,
        JSON.stringify(contextPayload ?? {}, null, 2),
        `请严格输出结构化中文 JSON 提案，不要包含任何 Markdown 代码块包裹。`,
      ].join('\n\n');

      const { provider, model, data: parsed } = await callStructuredLlmJson({
        aiConfig,
        stage: 'skills',
        llmOptions,
        systemInstruction: String(systemInstruction),
        contents: prompt,
        featureLabel: '专家 Skill 推理',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: {
              type: Type.STRING,
              description: '本次 Skill 专业分析的核心结论（1-2句话）',
            },
            rationale: {
              type: Type.STRING,
              description: '导演/专业视角的详细依据与推理说明',
            },
            recommendations: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  detail: { type: Type.STRING },
                  targetField: { type: Type.STRING },
                  suggestedValue: { type: Type.STRING },
                },
              },
            },
            continuityWarnings: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
          required: ['summary', 'rationale', 'recommendations'],
        },
      });

      res.json({
        mode: 'llm',
        provider,
        model,
        skillId,
        result: parsed,
      });
    } catch (err: unknown) {
      handleLlmRouteError(res, err, 'AI Skill 调用');
    }
  });

  app.post('/api/qa/analyze', requireLocalApiAuth, async (req, res) => {
    try {
      const { projectSnapshot, aiConfig, llmOptions } = req.body ?? {};
      if (!projectSnapshot) {
        res.status(400).json({ error: '缺少 projectSnapshot 参数。' });
        return;
      }

      const { provider, model, data: parsed } = await callStructuredLlmJson({
        aiConfig,
        stage: 'qa',
        llmOptions,
        featureLabel: 'AI 深度连续性审查',
        contents: `请作为资深电影场记与 AI 视频制作监制，审查以下项目数据的连续性、资产一致性、轴线视线逻辑和 Prompt 完整性，返回 2-5 条高价值、具体可执行的问题（勿重复显而易见的空值错误）：\n\n${JSON.stringify(projectSnapshot)}`,
        systemInstruction:
          '你是 AI Video Director Studio 的连续性与制作 QA 审查员。你只提出可供人类导演确认的审查意见，绝不静默修改数据。severity 仅可取 critical / warning / suggestion；targetType 仅可取 project / asset / scene / shot / prompt / memory / take。输出严格遵循 JSON schema。',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            issues: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  category: { type: Type.STRING },
                  severity: { type: Type.STRING },
                  title: { type: Type.STRING },
                  targetType: { type: Type.STRING },
                  targetId: { type: Type.STRING },
                  targetLabel: { type: Type.STRING },
                  fieldPath: { type: Type.STRING },
                  evidence: { type: Type.STRING },
                  suggestedFix: { type: Type.STRING },
                },
              },
            },
          },
          required: ['issues'],
        },
      });

      res.json({
        mode: provider,
        provider,
        model,
        issues: Array.isArray(parsed.issues) ? parsed.issues : [],
      });
    } catch (err: unknown) {
      handleLlmRouteError(res, err, 'AI QA 审查');
    }
  });

  // ---------- AI-Driven Structured Pipeline Generation (Proposal-Only, Strictly Grounded) ----------

  app.post('/api/generate/prep', requireLocalApiAuth, async (req, res) => {
    try {
      const {
        projectTitle,
        synopsis,
        aspectRatio,
        targetDurationSec,
        userDirective,
        cartridge,
        existingAssets,
        aiConfig,
        llmOptions,
      } = req.body ?? {};
      if (!synopsis || typeof synopsis !== 'string' || !synopsis.trim()) {
        res.status(400).json({ error: '请先喂入原始剧情梗概或品牌 Brief，机器绝不无中生有编造内容。' });
        return;
      }

      const { systemInstruction, prompt: contents, jsonSchema } = buildPrepPromptContract({
        projectTitle,
        synopsis,
        aspectRatio,
        targetDurationSec,
        userDirective,
        cartridge,
        existingAssets,
      });

      const { provider, model, data: parsed } = await callStructuredLlmJson({
        aiConfig,
        stage: 'prep',
        llmOptions,
        featureLabel: 'AI 筹备一键解析',
        contents,
        systemInstruction,
        responseSchema: jsonSchema,
      });

      res.json({
        provider,
        model,
        createdAt: new Date().toISOString(),
        proposal: parsed,
      });
    } catch (err: unknown) {
      handleLlmRouteError(res, err, 'AI 筹备解析');
    }
  });

  app.post('/api/assets/inspect', requireLocalApiAuth, async (req, res) => {
    try {
      const { asset, projectTitle, visualConstitution, images, aiConfig, llmOptions } = req.body ?? {};
      if (!asset || !asset.id) {
        res.status(400).json({ error: '缺少待核验资产信息 asset。' });
        return;
      }
      const validImages = sanitizeIncomingImages(images);
      if (validImages.length === 0) {
        res.status(400).json({ error: '缺少有效的资产参考图（images），请先生成或上传参考图后再过图定版门。' });
        return;
      }

      const { systemInstruction, prompt: contents, jsonSchema } = buildAssetInspectPromptContract({
        asset,
        projectTitle,
        visualConstitution,
      });

      const { provider, model, data: parsed } = await callStructuredLlmJson({
        aiConfig,
        stage: 'prep',
        llmOptions,
        featureLabel: '资产图实对账与事实表提取',
        contents,
        images: validImages,
        allowVisionFallback: false,
        systemInstruction,
        responseSchema: jsonSchema,
      });

      res.json({
        provider,
        model,
        createdAt: new Date().toISOString(),
        inspection: parsed,
      });
    } catch (err: unknown) {
      handleLlmRouteError(res, err, '资产图实对账');
    }
  });

  app.post('/api/generate/scenes', requireLocalApiAuth, async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      let prepared: ReturnType<typeof prepareScenesGenerationContract>;
      try {
        prepared = prepareScenesGenerationContract(body);
      } catch (validationErr) {
        res.status(400).json({
          error:
            validationErr instanceof Error
              ? validationErr.message
              : '缺少编剧定版稿，无法执行 AI 智能拆场。',
        });
        return;
      }

      const { systemInstruction, prompt: contents, jsonSchema } = prepared.contract;
      const { provider, model, data: parsed } = await callStructuredLlmJson({
        aiConfig: body.aiConfig as Parameters<typeof callStructuredLlmJson>[0]['aiConfig'],
        stage: 'scenes',
        llmOptions: body.llmOptions as Parameters<typeof callStructuredLlmJson>[0]['llmOptions'],
        featureLabel: 'AI 智能拆场',
        contents,
        systemInstruction,
        responseSchema: jsonSchema,
      });

      if (!Array.isArray(parsed.scenes) || parsed.scenes.length === 0) {
        throw new Error('上游模型返回的 scenes 为空，未拆出任何有效场次。');
      }

      res.json({
        provider,
        model,
        createdAt: new Date().toISOString(),
        proposal: {
          episodeId: prepared.episodeId,
          ...parsed,
        },
      });
    } catch (err: unknown) {
      handleLlmRouteError(res, err, 'AI 智能拆场');
    }
  });

  app.post('/api/generate/shots', requireLocalApiAuth, async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const validGroundingImages = sanitizeIncomingImages(body.groundingImages);
      let prepared: ReturnType<typeof prepareShotsGenerationContract>;
      try {
        prepared = prepareShotsGenerationContract(body, validGroundingImages.length);
      } catch (validationErr) {
        res.status(400).json({
          error:
            validationErr instanceof Error
              ? validationErr.message
              : '缺少目标场次 scene 数据，无法执行 AI 拆镜。',
        });
        return;
      }

      const { systemInstruction, prompt: contents, jsonSchema } = prepared.contract;
      const { provider, model, data: parsed, visionFallbackUsed } = await callStructuredLlmJson({
        aiConfig: body.aiConfig as Parameters<typeof callStructuredLlmJson>[0]['aiConfig'],
        stage: 'shots',
        llmOptions: body.llmOptions as Parameters<typeof callStructuredLlmJson>[0]['llmOptions'],
        featureLabel: 'AI 批量拆镜',
        contents,
        images: validGroundingImages.length > 0 ? validGroundingImages : undefined,
        allowVisionFallback: true,
        systemInstruction,
        responseSchema: jsonSchema,
      });

      if (!Array.isArray(parsed.shots) || parsed.shots.length === 0) {
        throw new Error('上游模型返回的 shots 为空，未生成任何分镜。');
      }

      const groundingMode = resolveShotGroundingMode(
        validGroundingImages.length,
        Boolean(visionFallbackUsed)
      );

      res.json({
        provider,
        model,
        createdAt: new Date().toISOString(),
        groundingMode,
        proposal: {
          episodeId: prepared.episodeId,
          sceneId: prepared.sceneId,
          ...parsed,
        },
      });
    } catch (err: unknown) {
      handleLlmRouteError(res, err, 'AI 批量拆镜');
    }
  });

  app.post('/api/cartridges/assist', requireLocalApiAuth, async (req, res) => {
    try {
      const {
        mode,
        cartridge,
        userPrompt,
        activePiece,
        clarifyingAnswers,
        validationErrors,
        trialReport,
        aiConfig,
        llmOptions,
      } = req.body ?? {};
      if (!mode || !cartridge) {
        res.status(400).json({ error: '缺少必填参数 mode 或 cartridge。' });
        return;
      }

      const systemInstruction = [
        '你是 AI Video Director Studio 卡带工坊的「中立规格助手」（PRD 5.5）。',
        '你只懂五件套协议（manifest / schema / routing / budget / qa_rules / experts），绝不内置对特定题材的偏好。',
        '铁律 1（提案制）：你只产出可供人工勾选确认的结构化建议，绝不直接写入。',
        '铁律 2（预算待校准）：只要涉及预算参数建议，必须将 budgetPendingCalibration 设为 true 并提醒须经实测校准。',
        '铁律 3（挂载点缺口上报）：若用户提出超出五件套挂载点的能力（如实时 3D 渲染、互动分支播放器、直播导播台、多轨 DAW、DMX 硬件、自研模型训练），必须立刻停止起草，填写 mountPointGap 明确指出缺少哪个挂载点，严禁勉强凑合实现。',
        '铁律 4（红线保护）：严禁在 experts.writableFields 中写入受保护结构字段（id/code/order/status/locked/cartridgeId/sceneId/episodeId/linkedAssetIds/promptVersions/checkpoints/unfreezeRecords/referenceAuthority）。',
      ].join('\n');

      const prompt = [
        `协助模式：${mode}`,
        `当前编辑件：${activePiece || '全五件套'}`,
        `用户需求：${userPrompt || '请分析当前卡带并给出规范提案'}`,
        clarifyingAnswers ? `用户对反问的答复：${JSON.stringify(clarifyingAnswers)}` : '',
        validationErrors ? `当前元规格校验错误：${JSON.stringify(validationErrors)}` : '',
        trialReport ? `最近一次沙盒试装报告：${JSON.stringify(trialReport)}` : '',
        `当前卡带五件套快照：\n${JSON.stringify(cartridge)}`,
        '请输出严格符合 JSON schema 的中文提案。',
      ]
        .filter(Boolean)
        .join('\n\n');

      const { provider, model, data: parsed } = await callStructuredLlmJson({
        aiConfig,
        stage: 'cartridges',
        llmOptions,
        featureLabel: 'AI 制带助手',
        contents: prompt,
        systemInstruction,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: { type: Type.STRING },
            budgetPendingCalibration: { type: Type.BOOLEAN },
            clarifyingQuestions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  question: { type: Type.STRING },
                  placeholder: { type: Type.STRING },
                },
              },
            },
            mountPointGap: {
              type: Type.OBJECT,
              properties: {
                requestedCapability: { type: Type.STRING },
                missingMountPoint: { type: Type.STRING },
                explanation: { type: Type.STRING },
              },
            },
            changes: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  piece: { type: Type.STRING },
                  action: { type: Type.STRING },
                  title: { type: Type.STRING },
                  detail: { type: Type.STRING },
                },
              },
            },
          },
          required: ['summary', 'changes'],
        },
      });

      res.json({
        mode,
        source: 'llm',
        provider,
        model,
        result: parsed,
      });
    } catch (err: unknown) {
      handleLlmRouteError(res, err, 'AI 制带助手');
    }
  });

  app.post('/api/translate/h3', requireLocalApiAuth, async (req, res) => {
    try {
      const { shots, aiConfig, llmOptions } = req.body ?? {};
      if (!Array.isArray(shots) || shots.length === 0) {
        res.status(400).json({ error: '缺少待翻译的分镜列表 shots。' });
        return;
      }
      const prompt = [
        'Translate and compile the following storyboard shots into pure English MiniMax H3 prompts.',
        'Input shots JSON:',
        JSON.stringify(shots, null, 2),
      ].join('\n\n');

      const { provider, model, data: parsed } = await callStructuredLlmJson({
        aiConfig,
        stage: 'translate_h3',
        llmOptions,
        systemInstruction: MINIMAX_H3_TRANSLATE_SYSTEM_PROMPT,
        contents: prompt,
        featureLabel: 'MiniMax H3 纯英文编译',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            items: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  shotId: { type: Type.STRING },
                  prompt: { type: Type.STRING },
                },
                required: ['shotId', 'prompt'],
              },
            },
          },
          required: ['items'],
        },
      });

      if (!Array.isArray(parsed.items) || parsed.items.length === 0) {
        throw new Error('上游模型返回的 H3 翻译 items 为空。');
      }

      res.json({ provider, model, items: parsed.items });
    } catch (err: unknown) {
      handleLlmRouteError(res, err, 'MiniMax H3 纯英文编译');
    }
  });

  return { app, apiToken, usingExplicitToken };
}

export async function startServer() {
  const { app, apiToken, usingExplicitToken } = createServerApp();

  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`AI Video Director Studio running on http://${HOST}:${PORT}`);
    if (!usingExplicitToken) {
      if (isLoopbackHostName(HOST)) {
        console.log(
          `[AVDS Auth] 已启用本地鉴权：同源本地浏览器将自动下发 HttpOnly 会话 Cookie；外部脚本调用请使用请求头 x-avds-token: ${apiToken}（或设置 AVDS_API_TOKEN 环境变量）。`
        );
      } else {
        console.warn(
          `[AVDS Auth] 警告：监听非回环地址 ${HOST} 且未设置 AVDS_API_TOKEN，已拒绝自动签发 Cookie；所有 LLM 路由必须携带 x-avds-token: ${apiToken}。`
        );
      }
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  startServer();
}
