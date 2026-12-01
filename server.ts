import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { Type } from '@google/genai';
import {
  callStructuredLlmJson,
  fetchProviderModels,
  getProvidersSummary,
  InvalidAIConfigError,
  MissingApiKeyError,
  testProviderConnection,
} from './server/llmGateway';
import {
  MINIMAX_H3_SHOT_FIELD_RULE,
  MINIMAX_H3_TRANSLATE_SYSTEM_PROMPT,
} from './src/machine/compileEngine';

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
  app.use(express.json({ limit: '4mb' }));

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
    const gemini = providers.find((p) => p.id === 'gemini');
    res.json({
      ok: true,
      authRequired: true,
      aiConfigured: providers.some((p) => p.configured),
      model: gemini?.defaultModel ?? 'gemini-4-hydrogen',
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
        mode: 'gemini',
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

      const cartridgeSoulPrompt =
        typeof cartridge?.soul?.directorPrompt === 'string' ? cartridge.soul.directorPrompt.trim() : '';
      const cartridgeExpertsBrief =
        typeof cartridge?.soul?.expertsBrief === 'string' ? cartridge.soul.expertsBrief.trim() : '';
      const cartridgeMediumStyle =
        typeof cartridge?.soul?.aestheticDna?.mediumStyle === 'string'
          ? cartridge.soul.aestheticDna.mediumStyle.trim()
          : '';
      const systemInstruction = [
        cartridgeSoulPrompt
          ? `【当前卡带灵魂·导演大脑】\n${cartridgeSoulPrompt}`
          : '你是 AI Video Director Studio 的筹备期总导演与制片架构师。',
        cartridgeExpertsBrief ? `【卡带专家团方法论与红线】\n${cartridgeExpertsBrief}` : '',
        cartridgeMediumStyle ? `【卡带美学基因】${cartridgeMediumStyle}` : '',
        '铁律 1（严禁无中生有剧情）：所有人物档案的剧情履历、动机与原文摘录（sourceQuote）必须严格从用户提供的 synopsis 提取，原内容未提及的剧情履历或动机缺项留空字符串；但资产定妆与美术字段（assetsDraft）必须完整影视化具象化，禁止留空。',
        '铁律 2（卡带路由匹配）：若提供了 cartridge.routing，则 routingRecommendation 的 genrePrimary / emotionPrimary / formatPrimary / constraintTags 必须严格从 cartridge.routing 声明的 value 中挑选，严禁自造不存在的标签值。',
        '铁律 3（资产规范与无头三视图）：assetsDraft 的 type 仅可取 character / wardrobe / location / prop，code 按 CHR-01、WRD-01、LOC-01、PRP-01 编号；仅提取原文真实出现的主体、场景与关键道具。每项资产的 summary（1句高密度视觉识别摘要）与 attributes（结构化视觉属性数组）均为必填且绝对禁止留空：若原文未写明角色穿着或场景陈设，必须结合角色职业、场次年代与项目基调做合理可拍的影视化定妆/置景设计（character/wardrobe 须含 年龄段与体型、面部与发型、上衣、下装、鞋履；location 须含 空间结构、材质与光影；prop 须含 基底材质、磨损与尺寸）。人物（character）严格「一项一人」，常服写在 character 中，仅剧情中途换装才建 wardrobe（名称须含角色名）；凡 character 与 wardrobe 的 referenceAuthority 一律填 "character_sheet_ignore_studio_bg"，遵循 16:9 yoyo-lira-nohead v2 纯正向三视图（#8a8a8a 中性灰幕布、左正脸近景 + 中幽灵模特正面全身 + 右背面全身，禁用负向词且不混入暗调电影颗粒）。',
        '铁律 4（卡带专属字段）：若 cartridge.schema.fields 中存在 level="project" 的字段，请在 projectExtensionsDraft 中按对应 key 生成提案值。',
      ]
        .filter(Boolean)
        .join('\n');

      const contents = [
        `项目名称：${projectTitle || '未命名影片'}`,
        `目标画幅：${aspectRatio || '16:9'} · 单集/成片目标时长：${targetDurationSec || 90} 秒`,
        userDirective ? `导演额外指令：${userDirective}` : '',
        `用户喂入原始内容（唯一事实源）：\n${synopsis}`,
        cartridge
          ? `当前挂载卡带规格（routing / schema / budget）：\n${JSON.stringify(cartridge)}`
          : '当前为裸机模式（未插卡带），routingRecommendation 可留空字符串。',
        existingAssets?.length
          ? `项目已有资产（避免重复造相同资产）：\n${JSON.stringify(existingAssets)}`
          : '',
        '请输出严格符合 JSON schema 的中文筹备提案。',
      ]
        .filter(Boolean)
        .join('\n\n');

      const { provider, model, data: parsed } = await callStructuredLlmJson({
        aiConfig,
        stage: 'prep',
        llmOptions,
        featureLabel: 'AI 筹备一键解析',
        contents,
        systemInstruction,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: { type: Type.STRING },
            routingRecommendation: {
              type: Type.OBJECT,
              properties: {
                genrePrimary: { type: Type.STRING },
                emotionPrimary: { type: Type.STRING },
                formatPrimary: { type: Type.STRING },
                constraintTags: { type: Type.ARRAY, items: { type: Type.STRING } },
                rationale: { type: Type.STRING },
              },
            },
            visualConstitutionDraft: {
              type: Type.OBJECT,
              properties: {
                coreTheme: { type: Type.STRING },
                toneAndPacing: { type: Type.STRING },
                visualGrammar: { type: Type.STRING },
                colorScript: { type: Type.STRING },
                lightingRatio: { type: Type.STRING },
                colorTempSpec: { type: Type.STRING },
                focalLengthSpec: { type: Type.STRING },
                lightingRules: { type: Type.STRING },
                cameraRules: { type: Type.STRING },
                continuityRules: { type: Type.STRING },
              },
            },
            projectExtensionsDraft: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  key: { type: Type.STRING },
                  value: { type: Type.STRING },
                },
              },
            },
            characterProfiles: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  name: { type: Type.STRING },
                  roleInStory: { type: Type.STRING },
                  motivation: { type: Type.STRING },
                  visualAnchor: { type: Type.STRING },
                  sourceQuote: { type: Type.STRING },
                  want: { type: Type.STRING },
                  need: { type: Type.STRING },
                  arc: { type: Type.STRING },
                  contradiction: { type: Type.STRING },
                },
              },
            },
            assetsDraft: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  code: { type: Type.STRING },
                  name: { type: Type.STRING },
                  type: { type: Type.STRING },
                  summary: {
                    type: Type.STRING,
                    description: '必填非空：1句高密度视觉识别摘要（含颜色/材质/轮廓/穿搭）',
                  },
                  referenceAuthority: { type: Type.STRING },
                  tags: { type: Type.ARRAY, items: { type: Type.STRING } },
                  attributes: {
                    type: Type.ARRAY,
                    description: '必填非空：character/wardrobe 至少含年龄段与体型、面部与发型、上衣、下装、鞋履；location/prop 含材质与结构',
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        key: { type: Type.STRING },
                        value: { type: Type.STRING },
                      },
                      required: ['key', 'value'],
                    },
                  },
                },
                required: ['code', 'name', 'type', 'summary', 'attributes'],
              },
            },
          },
          required: ['summary', 'visualConstitutionDraft', 'characterProfiles', 'assetsDraft'],
        },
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

  app.post('/api/generate/scenes', requireLocalApiAuth, async (req, res) => {
    try {
      const {
        projectTitle,
        episodeId,
        episodeTitle,
        inputScript,
        visualConstitution,
        routingSheet,
        continuitySheet,
        assets,
        cartridge,
        userDirective,
        aiConfig,
        llmOptions,
      } = req.body ?? {};
      if (!inputScript || typeof inputScript !== 'string' || !inputScript.trim()) {
        res.status(400).json({ error: '请先在本集输入剧情原文后再执行 AI 智能拆场。' });
        return;
      }

      const cartridgeSoulPrompt =
        typeof cartridge?.soul?.directorPrompt === 'string' ? cartridge.soul.directorPrompt.trim() : '';
      const cartridgeExpertsBrief =
        typeof cartridge?.soul?.expertsBrief === 'string' ? cartridge.soul.expertsBrief.trim() : '';
      const systemInstruction = [
        cartridgeSoulPrompt
          ? `【当前卡带灵魂·拆场方法论】\n${cartridgeSoulPrompt}`
          : '你是 AI Video Director Studio 的分集剧本统筹与物理拆场专家。',
        cartridgeExpertsBrief ? `【卡带专家团方法论与红线】\n${cartridgeExpertsBrief}` : '',
        '铁律 1（严格忠于原文）：仅基于本集 inputScript 拆解物理场次（SC-01、SC-02…），严禁无中生有增加未出现的剧情事件或角色。',
        '铁律 2（场次预算与资产绑定）：场次数量尽量落在卡带 budget.recommendedScenesMin ~ recommendedScenesMax 区间内。locationAssetId、referencedAssetIds 与 recommendedCastAssetIds 必须严格使用提供的 assets[].id，找不到匹配资产时留空字符串或省略。',
        '铁律 3（时空与空间布局）：intExt 仅可取 内景 / 外景 / 内外景；spatialLayout 必须给出明确的左右参照物布局（便于下游建立 180° 轴线）；lightingNote 必须对齐 visualConstitution 与 routingSheet。',
        '铁律 4（卡带分集扩展字段）：若 cartridge.schema.fields 存在 level="episode" 的字段，请在 episodeExtensionsDraft 中逐一生成对应 key 的值。',
      ].join('\n');

      const contents = [
        `项目：${projectTitle || '未命名影片'} · 分集：${episodeId || 'EP-01'} ${episodeTitle || ''}`,
        userDirective ? `统筹额外指令：${userDirective}` : '',
        `本集喂入剧情原文：\n${inputScript}`,
        `视觉宪法：${JSON.stringify(visualConstitution ?? {})}`,
        `路由单裁决：${JSON.stringify(routingSheet ?? {})}`,
        `本集《场记单》（跨集连续性记忆）：${JSON.stringify(continuitySheet ?? [])}`,
        `项目已建档资产（务必引用准确 id）：${JSON.stringify(assets ?? [])}`,
        cartridge ? `卡带预算与分集扩展字段：${JSON.stringify(cartridge)}` : '',
        '请输出严格符合 JSON schema 的中文拆场提案。',
      ]
        .filter(Boolean)
        .join('\n\n');

      const { provider, model, data: parsed } = await callStructuredLlmJson({
        aiConfig,
        stage: 'scenes',
        llmOptions,
        featureLabel: 'AI 智能拆场',
        contents,
        systemInstruction,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: { type: Type.STRING },
            recommendedCastAssetIds: { type: Type.ARRAY, items: { type: Type.STRING } },
            episodeExtensionsDraft: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  key: { type: Type.STRING },
                  value: { type: Type.STRING },
                },
              },
            },
            scenes: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  title: { type: Type.STRING },
                  locationAssetId: { type: Type.STRING },
                  intExt: { type: Type.STRING },
                  timeOfDay: { type: Type.STRING },
                  weather: { type: Type.STRING },
                  lightingNote: { type: Type.STRING },
                  dramaticGoal: { type: Type.STRING },
                  spatialLayout: { type: Type.STRING },
                  scriptSegment: { type: Type.STRING },
                  referencedAssetIds: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: [
                  'id',
                  'title',
                  'intExt',
                  'timeOfDay',
                  'weather',
                  'dramaticGoal',
                  'spatialLayout',
                  'scriptSegment',
                ],
              },
            },
          },
          required: ['summary', 'scenes'],
        },
      });

      if (!Array.isArray(parsed.scenes) || parsed.scenes.length === 0) {
        throw new Error('上游模型返回的 scenes 为空，未拆出任何有效场次。');
      }

      res.json({
        provider,
        model,
        createdAt: new Date().toISOString(),
        proposal: {
          episodeId: episodeId || 'EP-01',
          ...parsed,
        },
      });
    } catch (err: unknown) {
      handleLlmRouteError(res, err, 'AI 智能拆场');
    }
  });

  app.post('/api/generate/shots', requireLocalApiAuth, async (req, res) => {
    try {
      const {
        projectTitle,
        aspectRatio,
        episodeId,
        scene,
        visualConstitution,
        stylePlaybook,
        characterProfiles,
        routingSheet,
        continuitySheet,
        assets,
        cartridge,
        targetShotCount,
        userDirective,
        aiConfig,
        llmOptions,
      } = req.body ?? {};
      if (!scene || !scene.id) {
        res.status(400).json({ error: '缺少目标场次 scene 数据，无法执行 AI 拆镜。' });
        return;
      }

      const cartridgeSoulPrompt =
        typeof cartridge?.soul?.directorPrompt === 'string' ? cartridge.soul.directorPrompt.trim() : '';
      const cartridgePromptPolish =
        typeof cartridge?.soul?.promptPolish === 'string' ? cartridge.soul.promptPolish.trim() : '';
      const cartridgeExpertsBrief =
        typeof cartridge?.soul?.expertsBrief === 'string' ? cartridge.soul.expertsBrief.trim() : '';
      const cartridgeMediumStyle =
        typeof cartridge?.soul?.aestheticDna?.mediumStyle === 'string'
          ? cartridge.soul.aestheticDna.mediumStyle.trim()
          : '';
      const systemInstruction = [
        cartridgeSoulPrompt
          ? `【当前卡带灵魂·分镜导演大脑】\n${cartridgeSoulPrompt}`
          : '你是 AI Video Director Studio 的首席导演与分镜调度专家。',
        cartridgeExpertsBrief ? `【卡带专家团方法论与红线】\n${cartridgeExpertsBrief}` : '',
        cartridgePromptPolish ? `【成词润色与校对清单】\n${cartridgePromptPolish}` : '',
        cartridgeMediumStyle ? `【卡带美学与材质基因】${cartridgeMediumStyle}` : '',
        '铁律 1（枚举严格合规）：',
        '- shotScale 仅可取: EWS / WS / MS / MCU / CU / ECU',
        '- cameraMovement 仅可取: 固定机位 / 缓慢推轨 / 缓慢拉轨 / 横摇 / 纵摇 / 手持跟拍 / 侧移跟拍 / 升降俯拍',
        '- axisSide 仅可取: A侧（标准轴线内） / B侧（跨轴反转） / 中性轴线',
        '- eyelineDirection 仅可取: 向画面右侧 / 向画面左侧 / 直视镜头 / 向下凝视 / 向上仰望',
        '- narrativeGroupType（选填）仅可取: montage / progression / causal / contrast',
        '铁律 2（180° 轴线、出入点与俯视坐标）：同场相邻镜头默认保持「A侧（标准轴线内）」或「中性轴线」；inPoint/outPoint 必须写首末帧具体可见姿态与落点（严禁写“承接上一镜/衔接下一镜”等套话）；blocking 为俯视调度百分比坐标（cameraX/Y、subjectX/Y 取 0-100，axisAngleDeg 取 0-180），须与 subjectPlacement 和 axisSide 一致。',
        '铁律 3（单镜单运镜与约束维否决）：严格遵守 routingSheet.activeVetoes 与 visualConstitution；linkedAssetIds 必须使用提供的 assets[].id；若资产在本镜发生状态变化（如空杯/未上桌），请在 assetStates 写明。',
        '铁律 4（忠于本场剧本段落 + 声画）：每个镜头动作（action）严格从 scene.scriptSegment 与 scene.dramaticGoal 拆解，不得捏造新人物；如有台词或关键音效请填入 dialogue / audioNotes。',
        MINIMAX_H3_SHOT_FIELD_RULE,
      ]
        .filter(Boolean)
        .join('\n');

      const contents = [
        `项目：${projectTitle || '未命名影片'}（画幅 ${aspectRatio || '16:9'}） · 分集 ${episodeId || 'EP-01'}`,
        `期望为本场生成的镜头数参考：${targetShotCount || 4} 镜（可按叙事节拍微调为 3–6 镜）`,
        userDirective ? `导演调度指令：${userDirective}` : '',
        `目标拆镜场次：\n${JSON.stringify(scene)}`,
        `视觉宪法：${JSON.stringify(visualConstitution ?? {})}`,
        stylePlaybook ? `风格 Playbook 约束：${JSON.stringify(stylePlaybook)}` : '',
        Array.isArray(characterProfiles) && characterProfiles.length > 0
          ? `人物档案（Want/Need/弧光，表演须呼应）：${JSON.stringify(characterProfiles)}`
          : '',
        `路由单裁决与否决约束：${JSON.stringify(routingSheet ?? {})}`,
        `本集《场记单》连续性事实：${JSON.stringify(continuitySheet ?? [])}`,
        `可用定版资产（linkedAssetIds 务必使用准确 id）：${JSON.stringify(assets ?? [])}`,
        cartridge ? `卡带预算与导演方法：${JSON.stringify(cartridge)}` : '',
        '请输出严格符合 JSON schema 的中文分镜表提案。',
      ]
        .filter(Boolean)
        .join('\n\n');

      const { provider, model, data: parsed } = await callStructuredLlmJson({
        aiConfig,
        stage: 'shots',
        llmOptions,
        featureLabel: 'AI 批量拆镜',
        contents,
        systemInstruction,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: { type: Type.STRING },
            shots: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  narrativeGroupId: { type: Type.STRING },
                  narrativeGroupType: { type: Type.STRING },
                  narrativePurpose: { type: Type.STRING },
                  shotScale: { type: Type.STRING },
                  cameraPosition: { type: Type.STRING },
                  cameraAngle: { type: Type.STRING },
                  cameraMovement: { type: Type.STRING },
                  composition: { type: Type.STRING },
                  subjectPlacement: { type: Type.STRING },
                  action: { type: Type.STRING },
                  performance: { type: Type.STRING },
                  emotion: { type: Type.STRING },
                  spatialRelation: { type: Type.STRING },
                  axisSide: { type: Type.STRING },
                  eyelineDirection: { type: Type.STRING },
                  lighting: { type: Type.STRING },
                  colorPalette: { type: Type.STRING },
                  visualStyle: { type: Type.STRING },
                  inPoint: { type: Type.STRING },
                  outPoint: { type: Type.STRING },
                  durationSec: { type: Type.NUMBER },
                  editTransition: { type: Type.STRING },
                  continuityNotes: { type: Type.STRING },
                  dialogue: { type: Type.STRING },
                  audioNotes: { type: Type.STRING },
                  linkedAssetIds: { type: Type.ARRAY, items: { type: Type.STRING } },
                  minimaxH3PromptEn: { type: Type.STRING },
                  assetStates: { type: Type.OBJECT },
                  blocking: {
                    type: Type.OBJECT,
                    properties: {
                      cameraX: { type: Type.NUMBER },
                      cameraY: { type: Type.NUMBER },
                      subjectX: { type: Type.NUMBER },
                      subjectY: { type: Type.NUMBER },
                      secondaryX: { type: Type.NUMBER },
                      secondaryY: { type: Type.NUMBER },
                      axisAngleDeg: { type: Type.NUMBER },
                    },
                  },
                },
              },
            },
          },
          required: ['summary', 'shots'],
        },
      });

      if (!Array.isArray(parsed.shots) || parsed.shots.length === 0) {
        throw new Error('上游模型返回的 shots 为空，未生成任何分镜。');
      }

      res.json({
        provider,
        model,
        createdAt: new Date().toISOString(),
        proposal: {
          episodeId: episodeId || 'EP-01',
          sceneId: scene.id,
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
        source: 'gemini',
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
