import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  app.get('/api/health', (_req, res) => {
    const ai = getGeminiClient();
    res.json({
      ok: true,
      aiConfigured: Boolean(ai),
      model: 'gemini-4-hydrogen',
    });
  });

  app.post('/api/skills/execute', async (req, res) => {
    try {
      const { skillId, skillName, systemInstruction, contextPayload, userDirective } = req.body ?? {};
      if (!skillId || !systemInstruction) {
        res.status(400).json({ error: '缺少必填参数 skillId 或 systemInstruction。' });
        return;
      }

      const ai = getGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: '尚未配置 GEMINI_API_KEY，请在 Settings > Secrets 中配置后再运行云端 AI 推演，或使用本地规则引擎进行结构化推演。',
          code: 'API_KEY_MISSING',
        });
        return;
      }

      const prompt = [
        `当前调用的专业 Skill：${skillName || skillId}`,
        `创作者指令：${userDirective || '基于现有项目资料提供专业结构化建议'}`,
        `当前项目上下文（JSON）：`,
        JSON.stringify(contextPayload ?? {}, null, 2),
        `请严格输出结构化中文 JSON 提案，不要包含任何 Markdown 代码块包裹。`,
      ].join('\n\n');

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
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
          },
        },
      });

      const raw = (response.text ?? '{}').trim();
      const parsed = JSON.parse(raw);
      res.json({
        mode: 'gemini',
        model: 'gemini-4-hydrogen',
        skillId,
        result: parsed,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'AI Skill 调用失败';
      res.status(502).json({
        error: `AI Skill 调用遇到上游错误：${message}`,
        code: 'UPSTREAM_ERROR',
      });
    }
  });

  app.post('/api/qa/analyze', async (req, res) => {
    try {
      const { projectSnapshot } = req.body ?? {};
      if (!projectSnapshot) {
        res.status(400).json({ error: '缺少 projectSnapshot 参数。' });
        return;
      }

      const ai = getGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: '尚未配置 GEMINI_API_KEY，当前可使用内置确定性 QA 规则引擎完成 8 大维度检查。',
          code: 'API_KEY_MISSING',
        });
        return;
      }

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `请作为资深电影场记与 AI 视频制作监制，审查以下项目数据的连续性、资产一致性、轴线视线逻辑和 Prompt 完整性，返回 2-4 条高价值问题（勿重复显而易见的空值错误）：\n\n${JSON.stringify(projectSnapshot)}`,
        config: {
          systemInstruction:
            '你是 AI Video Director Studio 的连续性与制作 QA 审查员。你只提出可供人类导演确认的审查意见，绝不静默修改数据。输出严格遵循 JSON schema。',
          responseMimeType: 'application/json',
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
                    evidence: { type: Type.STRING },
                    suggestedFix: { type: Type.STRING },
                  },
                },
              },
            },
          },
        },
      });

      const raw = (response.text ?? '{"issues":[]}').trim();
      const parsed = JSON.parse(raw);
      res.json({
        mode: 'gemini',
        model: 'gemini-4-hydrogen',
        issues: Array.isArray(parsed.issues) ? parsed.issues : [],
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'AI QA 审查失败';
      res.status(502).json({
        error: `AI QA 审查遇到上游错误：${message}`,
        code: 'UPSTREAM_ERROR',
      });
    }
  });

  app.post('/api/studio/generate', async (req, res) => {
    try {
      const { kind, systemInstruction, prompt } = req.body ?? {};
      if (!kind || !systemInstruction || !prompt) {
        res.status(400).json({ error: '缺少必填参数 kind、systemInstruction 或 prompt。' });
        return;
      }

      const ai = getGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: '尚未配置 GEMINI_API_KEY，请在设置中配置或切换到桌面端模型后使用 AI 生成。',
          code: 'API_KEY_MISSING',
        });
        return;
      }

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
        },
      });

      const raw = (response.text ?? '{}').trim();
      res.json({
        mode: 'gemini',
        kind,
        result: raw,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'AI 结构化生成失败';
      res.status(502).json({
        error: `AI 结构化生成遇到上游错误：${message}`,
        code: 'UPSTREAM_ERROR',
      });
    }
  });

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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AI Video Director Studio running on http://localhost:${PORT}`);
  });
}

startServer();
