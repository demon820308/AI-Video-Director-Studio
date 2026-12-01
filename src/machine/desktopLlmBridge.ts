import { completeStructuredViaDesktopLlm } from '../lib/llmClient';
import {
  MINIMAX_H3_SHOT_FIELD_RULE,
  MINIMAX_H3_TRANSLATE_SYSTEM_PROMPT,
} from './compileEngine';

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
    const prompt = [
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
      '请严格只输出一个 JSON 对象，包含 summary, routingRecommendation, visualConstitutionDraft, projectExtensionsDraft, characterProfiles, assetsDraft。',
    ].filter(Boolean).join('\n\n');
    const jsonSchema = {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        routingRecommendation: {
          type: 'object',
          properties: {
            genrePrimary: { type: 'string' },
            emotionPrimary: { type: 'string' },
            formatPrimary: { type: 'string' },
            constraintTags: { type: 'array', items: { type: 'string' } },
            rationale: { type: 'string' },
          },
        },
        visualConstitutionDraft: {
          type: 'object',
          properties: {
            coreTheme: { type: 'string' },
            toneAndPacing: { type: 'string' },
            visualGrammar: { type: 'string' },
            colorScript: { type: 'string' },
            lightingRatio: { type: 'string' },
            colorTempSpec: { type: 'string' },
            focalLengthSpec: { type: 'string' },
            lightingRules: { type: 'string' },
            cameraRules: { type: 'string' },
            continuityRules: { type: 'string' },
          },
        },
        projectExtensionsDraft: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              key: { type: 'string' },
              value: { type: 'string' },
            },
          },
        },
        characterProfiles: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              roleInStory: { type: 'string' },
              motivation: { type: 'string' },
              visualAnchor: { type: 'string' },
              sourceQuote: { type: 'string' },
              want: { type: 'string' },
              need: { type: 'string' },
              arc: { type: 'string' },
              contradiction: { type: 'string' },
            },
          },
        },
        assetsDraft: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              code: { type: 'string' },
              name: { type: 'string' },
              type: { type: 'string' },
              summary: {
                type: 'string',
                description: '必填非空：1句高密度视觉识别摘要（含颜色/材质/轮廓/穿搭）',
              },
              referenceAuthority: { type: 'string' },
              tags: { type: 'array', items: { type: 'string' } },
              attributes: {
                type: 'array',
                description: '必填非空：character/wardrobe 至少含年龄段与体型、面部与发型、上衣、下装、鞋履；location/prop 含材质与结构',
                items: {
                  type: 'object',
                  properties: {
                    key: { type: 'string' },
                    value: { type: 'string' },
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
    };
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

  if (url === '/api/generate/scenes') {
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
    } = body as Record<string, any>;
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
    const prompt = [
      `项目：${projectTitle || '未命名影片'} · 分集：${episodeId || 'EP-01'} ${episodeTitle || ''}`,
      userDirective ? `统筹额外指令：${userDirective}` : '',
      `本集喂入剧情原文：\n${inputScript}`,
      `视觉宪法：${JSON.stringify(visualConstitution ?? {})}`,
      `路由单裁决：${JSON.stringify(routingSheet ?? {})}`,
      `本集《场记单》（跨集连续性记忆）：${JSON.stringify(continuitySheet ?? [])}`,
      `项目已建档资产（务必引用准确 id）：${JSON.stringify(assets ?? [])}`,
      cartridge ? `卡带预算与分集扩展字段：${JSON.stringify(cartridge)}` : '',
      '请严格只输出一个 JSON 对象，包含 summary, recommendedCastAssetIds, episodeExtensionsDraft, scenes（每场必须包含 id, title, intExt, timeOfDay, weather, lightingNote, dramaticGoal, spatialLayout, scriptSegment, locationAssetId, referencedAssetIds）。',
    ].filter(Boolean).join('\n\n');
    const jsonSchema = {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        recommendedCastAssetIds: { type: 'array', items: { type: 'string' } },
        episodeExtensionsDraft: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              key: { type: 'string' },
              value: { type: 'string' },
            },
          },
        },
        scenes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              locationAssetId: { type: 'string' },
              intExt: { type: 'string' },
              timeOfDay: { type: 'string' },
              weather: { type: 'string' },
              lightingNote: { type: 'string' },
              dramaticGoal: { type: 'string' },
              spatialLayout: { type: 'string' },
              scriptSegment: { type: 'string' },
              referencedAssetIds: { type: 'array', items: { type: 'string' } },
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
    };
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
      proposal: { episodeId: episodeId || 'EP-01', ...res.data },
    } as T;
  }

  if (url === '/api/generate/shots') {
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
    } = body as Record<string, any>;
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
    const prompt = [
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
      '请严格只输出一个 JSON 对象，包含 summary 和 shots 数组。',
    ].filter(Boolean).join('\n\n');
    const jsonSchema = {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        shots: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              narrativeGroupId: { type: 'string' },
              narrativeGroupType: { type: 'string' },
              narrativePurpose: { type: 'string' },
              shotScale: { type: 'string' },
              cameraPosition: { type: 'string' },
              cameraAngle: { type: 'string' },
              cameraMovement: { type: 'string' },
              composition: { type: 'string' },
              subjectPlacement: { type: 'string' },
              action: { type: 'string' },
              performance: { type: 'string' },
              emotion: { type: 'string' },
              spatialRelation: { type: 'string' },
              axisSide: { type: 'string' },
              eyelineDirection: { type: 'string' },
              lighting: { type: 'string' },
              colorPalette: { type: 'string' },
              visualStyle: { type: 'string' },
              inPoint: { type: 'string' },
              outPoint: { type: 'string' },
              durationSec: { type: 'number' },
              editTransition: { type: 'string' },
              continuityNotes: { type: 'string' },
              dialogue: { type: 'string' },
              audioNotes: { type: 'string' },
              linkedAssetIds: { type: 'array', items: { type: 'string' } },
              minimaxH3PromptEn: { type: 'string' },
              assetStates: { type: 'object' },
              blocking: {
                type: 'object',
                properties: {
                  cameraX: { type: 'number' },
                  cameraY: { type: 'number' },
                  subjectX: { type: 'number' },
                  subjectY: { type: 'number' },
                  secondaryX: { type: 'number' },
                  secondaryY: { type: 'number' },
                  axisAngleDeg: { type: 'number' },
                },
              },
            },
          },
        },
      },
      required: ['summary', 'shots'],
    };
    const res = await completeStructuredViaDesktopLlm<Record<string, unknown>>({
      systemInstruction,
      prompt,
      jsonSchema,
      maxTokens: 16384,
      timeoutSec: 180,
    });
    if (!Array.isArray(res.data?.shots) || res.data.shots.length === 0) {
      throw new Error('桌面端 LLM 返回的 shots 为空，未生成任何分镜。');
    }
    return {
      provider: res.provider,
      model: res.model,
      createdAt: new Date().toISOString(),
      proposal: { episodeId: episodeId || 'EP-01', sceneId: scene?.id, ...res.data },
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
