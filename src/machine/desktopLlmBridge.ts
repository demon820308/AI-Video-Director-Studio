import { completeStructuredViaDesktopLlm } from '../lib/llmClient';
import type { LlmImageAttachment } from '../types/studio';
import {
  buildAssetInspectPromptContract,
  prepareScenesGenerationContract,
  prepareShotsGenerationContract,
  resolveShotGroundingMode,
} from './assetVisionEngine';
import { MINIMAX_H3_TRANSLATE_SYSTEM_PROMPT } from './compileEngine';
import { buildPrepPromptContract } from './prepContract';

function isDesktopVisionRejection(message: string): boolean {
  return /(暂不支持直接传图|image_url|inlineData|multimodal|vision|does not support image|unsupported.*image|invalid.*content|content must be a string)/i.test(
    message
  );
}

/**
 * Mirrors server.ts prompt/schema contracts for Tauri desktop mode so all AI
 * endpoints work directly through Rust `llm_complete` (multi-profile + AGY)
 * without needing a local Express server.
 */
export async function callDesktopLlmEndpoint<T>(url: string, body: Record<string, unknown>): Promise<T> {
  if (url === '/api/generate/prep') {
    const {
      projectTitle,
      synopsis,
      aspectRatio,
      targetDurationSec,
      userDirective,
      cartridge,
      existingAssets,
    } = body as Record<string, any>;
    const { systemInstruction, prompt, jsonSchema } = buildPrepPromptContract({
      projectTitle,
      synopsis: String(synopsis ?? ''),
      aspectRatio,
      targetDurationSec,
      userDirective,
      cartridge,
      existingAssets,
    });
    const res = await completeStructuredViaDesktopLlm<Record<string, unknown>>({
      systemInstruction,
      prompt,
      jsonSchema,
      maxTokens: 16384,
      timeoutSec: 180,
    });
    return {
      provider: res.provider,
      model: res.model,
      createdAt: new Date().toISOString(),
      proposal: res.data,
    } as T;
  }

  if (url === '/api/assets/inspect') {
    const { asset, projectTitle, visualConstitution, images } = body as Record<string, any>;
    const validImages: LlmImageAttachment[] = Array.isArray(images) ? images : [];
    if (!asset?.id || validImages.length === 0) {
      throw new Error('缺少待核验资产或参考图，无法执行桌面端资产图实对账。');
    }
    const { systemInstruction, prompt, jsonSchema } = buildAssetInspectPromptContract({
      asset,
      projectTitle,
      visualConstitution,
    });
    const res = await completeStructuredViaDesktopLlm<Record<string, unknown>>({
      systemInstruction,
      prompt,
      images: validImages,
      jsonSchema,
      maxTokens: 16384,
      timeoutSec: 180,
    });
    return {
      provider: res.provider,
      model: res.model,
      createdAt: new Date().toISOString(),
      inspection: res.data,
    } as T;
  }

  if (url === '/api/generate/scenes') {
    const prepared = prepareScenesGenerationContract(body);
    const { systemInstruction, prompt, jsonSchema } = prepared.contract;
    const res = await completeStructuredViaDesktopLlm<Record<string, unknown>>({
      systemInstruction,
      prompt,
      jsonSchema,
      maxTokens: 16384,
      timeoutSec: 180,
    });
    if (!Array.isArray(res.data?.scenes) || res.data.scenes.length === 0) {
      throw new Error('桌面端 LLM 返回的 scenes 为空，未拆出任何有效场次。');
    }
    return {
      provider: res.provider,
      model: res.model,
      createdAt: new Date().toISOString(),
      proposal: { episodeId: prepared.episodeId, ...res.data },
    } as T;
  }

  if (url === '/api/generate/shots') {
    const validImages: LlmImageAttachment[] = Array.isArray(body.groundingImages)
      ? (body.groundingImages as LlmImageAttachment[])
      : [];
    const prepared = prepareShotsGenerationContract(body, validImages.length);
    const { systemInstruction, prompt, jsonSchema } = prepared.contract;

    let res: { provider: string; model: string; data: Record<string, unknown> };
    let visionFallbackUsed = false;
    try {
      res = await completeStructuredViaDesktopLlm<Record<string, unknown>>({
        systemInstruction,
        prompt,
        images: validImages.length > 0 ? validImages : undefined,
        jsonSchema,
        maxTokens: 16384,
        timeoutSec: 180,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (validImages.length > 0 && isDesktopVisionRejection(msg)) {
        visionFallbackUsed = true;
        res = await completeStructuredViaDesktopLlm<Record<string, unknown>>({
          systemInstruction,
          prompt,
          jsonSchema,
          maxTokens: 16384,
          timeoutSec: 180,
        });
      } else {
        throw err;
      }
    }
    if (!Array.isArray(res.data?.shots) || res.data.shots.length === 0) {
      throw new Error('桌面端 LLM 返回的 shots 为空，未生成任何分镜。');
    }
    const groundingMode = resolveShotGroundingMode(validImages.length, visionFallbackUsed);
    return {
      provider: res.provider,
      model: res.model,
      createdAt: new Date().toISOString(),
      groundingMode,
      proposal: { episodeId: prepared.episodeId, sceneId: prepared.sceneId, ...res.data },
    } as T;
  }

  if (url === '/api/qa/analyze') {
    const { projectSnapshot } = body as Record<string, any>;
    const systemInstruction =
      '你是 AI Video Director Studio 的连续性与制作 QA 审查员。你只提出可供人类导演确认的审查意见，绝不静默修改数据。severity 仅可取 critical / warning / suggestion；targetType 仅可取 project / asset / scene / shot / prompt / memory / take。严格输出 JSON。';
    const prompt = `请作为资深电影场记与 AI 视频制作监制，审查以下项目数据的连续性、资产一致性、轴线视线逻辑和 Prompt 完整性，返回 2-5 条高价值、具体可执行的问题（JSON 格式 {"issues": [...]}，勿重复显而易见的空值错误）：\n\n${JSON.stringify(projectSnapshot)}`;
    const jsonSchema = {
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
              fieldPath: { type: 'string' },
              evidence: { type: 'string' },
              suggestedFix: { type: 'string' },
            },
          },
        },
      },
      required: ['issues'],
    };
    const res = await completeStructuredViaDesktopLlm<{ issues?: unknown[] }>({
      systemInstruction,
      prompt,
      jsonSchema,
    });
    return {
      mode: res.provider,
      provider: res.provider,
      model: res.model,
      issues: Array.isArray(res.data?.issues) ? res.data.issues : [],
    } as T;
  }

  if (url === '/api/skills/execute') {
    const { skillId, skillName, systemInstruction, contextPayload, userDirective } = body as Record<string, any>;
    const prompt = [
      `当前调用的专业 Skill：${skillName || skillId}`,
      `创作者指令：${userDirective || '基于现有项目资料提供专业结构化建议'}`,
      `当前项目上下文（JSON）：`,
      JSON.stringify(contextPayload ?? {}, null, 2),
      '请严格输出结构化中文 JSON 提案，包含 summary, rationale, recommendations, continuityWarnings，不要包含任何 Markdown 代码块包裹。',
    ].join('\n\n');
    const jsonSchema = {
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
          },
        },
        continuityWarnings: { type: 'array', items: { type: 'string' } },
      },
      required: ['summary', 'rationale', 'recommendations'],
    };
    const res = await completeStructuredViaDesktopLlm<Record<string, unknown>>({
      systemInstruction: String(systemInstruction || ''),
      prompt,
      jsonSchema,
    });
    return {
      mode: res.provider,
      provider: res.provider,
      model: res.model,
      skillId,
      result: res.data,
    } as T;
  }

  if (url === '/api/cartridges/assist') {
    const {
      mode,
      cartridge,
      userPrompt,
      activePiece,
      clarifyingAnswers,
      validationErrors,
      trialReport,
    } = body as Record<string, any>;
    const systemInstruction = [
      '你是 AI Video Director Studio 卡带工坊的「中立规格助手」（PRD 5.5）。',
      '你只懂五件套协议（manifest / schema / routing / budget / qa_rules / experts），绝不内置对特定题材的偏好。',
      '铁律 1（提案制）：你只产出可供人工勾选确认的结构化建议，绝不直接写入。',
      '铁律 2（预算待校准）：只要涉及预算参数建议，必须将 budgetPendingCalibration 设为 true 并提醒须经实测校准。',
      '铁律 3（挂载点缺口上报）：若用户提出超出五件套挂载点的能力，必须立刻停止起草，填写 mountPointGap 明确指出缺少哪个挂载点。',
      '铁律 4（红线保护）：严禁在 experts.writableFields 中写入受保护结构字段。',
    ].join('\n');
    const prompt = [
      `协助模式：${mode}`,
      `当前编辑件：${activePiece || '全五件套'}`,
      `用户需求：${userPrompt || '请分析当前卡带并给出规范提案'}`,
      clarifyingAnswers ? `用户对反问的答复：${JSON.stringify(clarifyingAnswers)}` : '',
      validationErrors ? `当前元规格校验错误：${JSON.stringify(validationErrors)}` : '',
      trialReport ? `最近一次沙盒试装报告：${JSON.stringify(trialReport)}` : '',
      `当前卡带五件套快照：\n${JSON.stringify(cartridge)}`,
      '请严格只输出一个 JSON 对象，包含 summary, budgetPendingCalibration, clarifyingQuestions, mountPointGap, changes。',
    ].filter(Boolean).join('\n\n');
    const jsonSchema = {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        budgetPendingCalibration: { type: 'boolean' },
        clarifyingQuestions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              question: { type: 'string' },
              placeholder: { type: 'string' },
            },
          },
        },
        mountPointGap: {
          type: 'object',
          properties: {
            requestedCapability: { type: 'string' },
            missingMountPoint: { type: 'string' },
            explanation: { type: 'string' },
          },
        },
        changes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              piece: { type: 'string' },
              action: { type: 'string' },
              title: { type: 'string' },
              detail: { type: 'string' },
            },
          },
        },
      },
      required: ['summary', 'changes'],
    };
    const res = await completeStructuredViaDesktopLlm<Record<string, unknown>>({
      systemInstruction,
      prompt,
      jsonSchema,
    });
    return {
      mode,
      source: res.provider,
      provider: res.provider,
      model: res.model,
      result: res.data,
    } as T;
  }

  if (url === '/api/translate/h3') {
    const { shots } = body as Record<string, any>;
    const prompt = [
      'Translate and compile the following storyboard shots into pure English MiniMax H3 prompts.',
      'Input shots JSON:',
      JSON.stringify(shots ?? [], null, 2),
      'Return strictly JSON { "items": [{ "shotId": "...", "prompt": "..." }] } with pure English H3 prompts.',
    ].join('\n\n');
    const jsonSchema = {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              shotId: { type: 'string' },
              prompt: { type: 'string' },
            },
            required: ['shotId', 'prompt'],
          },
        },
      },
      required: ['items'],
    };
    const res = await completeStructuredViaDesktopLlm<{ items?: { shotId: string; prompt: string }[] }>({
      systemInstruction: MINIMAX_H3_TRANSLATE_SYSTEM_PROMPT,
      prompt,
      jsonSchema,
      maxTokens: 16384,
      timeoutSec: 180,
    });
    if (!Array.isArray(res.data?.items) || res.data.items.length === 0) {
      throw new Error('桌面端 LLM 返回的 H3 翻译 items 为空。');
    }
    return {
      provider: res.provider,
      model: res.model,
      items: res.data.items,
    } as T;
  }

  throw new Error(`Desktop LLM bridge does not support endpoint: ${url}`);
}
