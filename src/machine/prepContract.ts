export interface PrepContractInput {
  projectTitle?: string;
  synopsis: string;
  aspectRatio?: string;
  targetDurationSec?: number;
  userDirective?: string;
  cartridge?: {
    assetGranularity?: {
      standaloneRule?: string;
      standaloneExamples?: string[];
      subPartExamples?: string[];
      maxStandaloneProps?: number;
    };
    soul?: {
      directorPrompt?: string;
      expertsBrief?: string;
      aestheticDna?: { mediumStyle?: string };
    };
    [key: string]: unknown;
  } | null;
  existingAssets?: unknown[];
}

/**
 * Shared Writers' Room (Prep) prompt & JSON schema contract consumed by both
 * server.ts (Web) and desktopLlmBridge.ts (Tauri Desktop) to prevent prompt drift.
 */
export function buildPrepPromptContract(input: PrepContractInput): {
  systemInstruction: string;
  prompt: string;
  jsonSchema: Record<string, unknown>;
} {
  const {
    projectTitle,
    synopsis,
    aspectRatio,
    targetDurationSec,
    userDirective,
    cartridge,
    existingAssets,
  } = input;

  const cartridgeSoulPrompt =
    typeof cartridge?.soul?.directorPrompt === 'string'
      ? cartridge.soul.directorPrompt.trim()
      : '';
  const cartridgeExpertsBrief =
    typeof cartridge?.soul?.expertsBrief === 'string'
      ? cartridge.soul.expertsBrief.trim()
      : '';
  const cartridgeMediumStyle =
    typeof cartridge?.soul?.aestheticDna?.mediumStyle === 'string'
      ? cartridge.soul.aestheticDna.mediumStyle.trim()
      : '';

  const systemInstruction = [
    cartridgeSoulPrompt
      ? `【当前卡带灵魂·编剧部与导演大脑】\n${cartridgeSoulPrompt}`
      : '你是 AI Video Director Studio 的编剧部主笔与筹备期总导演。',
    cartridgeExpertsBrief ? `【卡带编剧品味与专家团方法论】\n${cartridgeExpertsBrief}` : '',
    cartridgeMediumStyle ? `【卡带美学基因】${cartridgeMediumStyle}` : '',
    '铁律 1（W1 编剧定版三件套）：筹备期不再只是转录原文，而是以用户喂入内容为「种子」（可能是一句话梗概、简短大纲或完整剧本），产出三件可独立拍板的定版物：① 文学剧本定版稿（literaryScriptDraft，可直接交下游拆场）；② 视觉宪法与主题意象体系（themeOneLiner + imagerySystemDraft + visualConstitutionDraft + whiteSpaceDraft）；③ 人物小传（characterProfiles）。',
    '铁律 2（W2 主题授权与增删记账）：允许围绕核心主题增删情节细节、合并人物、新造意象与改写对白——边界是「核心主题」，不是原文。但每一处相对用户种子的增删、合并、新造意象或改写，都必须登记在 adaptationLogDraft 中并附一句指向主题的理由（themeRationale）；禁止无理由的任性加戏。',
    '铁律 3（W3 品味四门标准）：① themeOneLiner 必须能用一句话说清本片主题；② imagerySystemDraft 只允许建立一套彼此呼应的核心意象体系（systemName + coreMotifs + conflictFreeNote），严禁堆砌互不相干的意象；③ 每位主要人物必须拥有至少一处与剧情推进无关的「无用细节」（uselessDetail），让角色像真实的人而非剧情工具；④ whiteSpaceDraft 必须至少列出一处「本可解释、决定不解释」的留白清单（item + deliberateReason）。',
    '铁律 4（W4/P1 人物小传与表演基线）：每位人物必须填写 uselessDetail 与四维 performanceBaseline（rhythm 节奏、voiceTexture 声线质地、habitualAction 习惯动作、emotionExternalization 情绪外化方式——如难过/紧张时更安静还是更忙）。want / need / arc 仅在用户种子明确给出时提取，未提及则必须留空字符串，严禁杜撰人物背景履历。',
    '铁律 5（卡带路由匹配）：若提供了 cartridge.routing，则 routingRecommendation 的 genrePrimary / emotionPrimary / formatPrimary / constraintTags 必须严格从 cartridge.routing 声明的 value 中挑选，严禁自造标签。',
    '铁律 6（资产规范、粒度判据 A6 与状态变体 A4）：assetsDraft 的 type 仅可取 character / wardrobe / location / prop，code 按 CHR-01、WRD-01、LOC-01、PRP-01 编号；严格对应定版稿中的主体、场景与关键道具。每项资产的 summary 与 attributes 均必填且禁止留空（character/wardrobe 须含 年龄段与体型、面部与发型、上衣、下装、鞋履；location 须含 空间结构、材质与光影；prop 须含 基底材质、磨损与尺寸）。粒度判据：只有能独立发生状态变化（granularityBasis="independent_state"）或能被镜头独立绑定（granularityBasis="independent_binding"）的主体才独立建档；不可独立变态或附属的小物件（如纽扣、普通固定桌椅、常驻配件）不得拆成独立资产，必须折入母资产的 subParts 或 attributes。关键资产若存在剧情状态切换，请在 stateVariants 预先登记合法状态名与视觉事实。人物（character）严格「一项一人」，常服写在 character 中，仅剧情中途换装才建 wardrobe（名称须含角色名）；凡 character 与 wardrobe 的 referenceAuthority 一律填 "character_sheet_ignore_studio_bg"，遵循 16:9 yoyo-lira-nohead v2 纯正向三视图（#8a8a8a 中性灰幕布、左正脸近景 + 中幽灵模特正面全身 + 右背面全身，禁用负向词且不混入暗调电影颗粒）。',
    cartridge?.assetGranularity?.standaloneRule
      ? `【当前卡带资产粒度规格（A6）】${cartridge.assetGranularity.standaloneRule}（独立成档：${(cartridge.assetGranularity.standaloneExamples ?? []).join('、')}；折入子部件：${(cartridge.assetGranularity.subPartExamples ?? []).join('、')}）`
      : '',
    '铁律 6b（D2 全局锁定表）：必须在 visualConstitutionDraft.globalLocks 中一次性定下全片音乐策略（musicPolicy: "none_na" 或 "arc_locked"，none_na 时 musicDefaultCue 填 "N/A"，arc_locked 时仅允许列出的 musicArcRules 场次使用音乐）、光位基线（lightingBaseline）与色温配额（colorTempQuota 数组，如 ["2800K","5600K"]），下游结构层锁死、修饰层只引用不新设。',
    '铁律 7（卡带专属字段）：若 cartridge.schemaFields / schema.fields 中存在 level="project" 的字段，请在 projectExtensionsDraft 中按对应 key 生成提案值。',
  ]
    .filter(Boolean)
    .join('\n');

  const prompt = [
    `项目名称：${projectTitle || '未命名影片'}`,
    `目标画幅：${aspectRatio || '16:9'} · 单集/成片目标时长：${targetDurationSec || 90} 秒`,
    userDirective ? `导演额外指令：${userDirective}` : '',
    `用户喂入创作种子（可能是一句话梗概、大纲或初稿剧本）：\n${synopsis}`,
    cartridge
      ? `当前挂载卡带规格（routing / schema / budget / 编剧品味）：\n${JSON.stringify(cartridge)}`
      : '当前为裸机模式（未插卡带），routingRecommendation 可留空字符串。',
    existingAssets?.length
      ? `项目已有资产（避免重复造相同资产）：\n${JSON.stringify(existingAssets)}`
      : '',
    '请严格只输出一个中文 JSON 对象，包含 summary, literaryScriptDraft, themeOneLiner, imagerySystemDraft, whiteSpaceDraft, adaptationLogDraft, routingRecommendation, visualConstitutionDraft, projectExtensionsDraft, characterProfiles, assetsDraft。',
  ]
    .filter(Boolean)
    .join('\n\n');

  const jsonSchema: Record<string, unknown> = {
    type: 'OBJECT',
    properties: {
      summary: { type: 'STRING' },
      literaryScriptDraft: {
        type: 'STRING',
        description: '完整文学剧本定版稿（含分场标题、环境与动作、人物对白）',
      },
      themeOneLiner: {
        type: 'STRING',
        description: '一句话说清的核心主题',
      },
      imagerySystemDraft: {
        type: 'OBJECT',
        properties: {
          systemName: { type: 'STRING' },
          coreMotifs: { type: 'ARRAY', items: { type: 'STRING' } },
          conflictFreeNote: { type: 'STRING' },
        },
        required: ['systemName', 'coreMotifs', 'conflictFreeNote'],
      },
      whiteSpaceDraft: {
        type: 'ARRAY',
        description: '留白清单：至少一项本可解释、决定不解释的设定或前史',
        items: {
          type: 'OBJECT',
          properties: {
            item: { type: 'STRING' },
            deliberateReason: { type: 'STRING' },
          },
          required: ['item', 'deliberateReason'],
        },
      },
      adaptationLogDraft: {
        type: 'ARRAY',
        description: '相对用户种子的增删改写记录，每条须带指向主题的理由',
        items: {
          type: 'OBJECT',
          properties: {
            changeType: { type: 'STRING' },
            target: { type: 'STRING' },
            detail: { type: 'STRING' },
            themeRationale: { type: 'STRING' },
          },
          required: ['changeType', 'target', 'detail', 'themeRationale'],
        },
      },
      routingRecommendation: {
        type: 'OBJECT',
        properties: {
          genrePrimary: { type: 'STRING' },
          emotionPrimary: { type: 'STRING' },
          formatPrimary: { type: 'STRING' },
          constraintTags: { type: 'ARRAY', items: { type: 'STRING' } },
          rationale: { type: 'STRING' },
        },
      },
      visualConstitutionDraft: {
        type: 'OBJECT',
        properties: {
          coreTheme: { type: 'STRING' },
          toneAndPacing: { type: 'STRING' },
          visualGrammar: { type: 'STRING' },
          colorScript: { type: 'STRING' },
          lightingRatio: { type: 'STRING' },
          colorTempSpec: { type: 'STRING' },
          focalLengthSpec: { type: 'STRING' },
          lightingRules: { type: 'STRING' },
          cameraRules: { type: 'STRING' },
          continuityRules: { type: 'STRING' },
          globalLocks: {
            type: 'OBJECT',
            properties: {
              musicPolicy: { type: 'STRING', description: 'none_na 或 arc_locked' },
              musicDefaultCue: { type: 'STRING', description: 'none_na 时固定为 N/A' },
              musicArcRules: {
                type: 'ARRAY',
                items: {
                  type: 'OBJECT',
                  properties: {
                    sceneId: { type: 'STRING' },
                    condition: { type: 'STRING' },
                    musicCue: { type: 'STRING' },
                  },
                },
              },
              lightingBaseline: { type: 'STRING' },
              colorTempQuota: { type: 'ARRAY', items: { type: 'STRING' } },
            },
            required: ['musicPolicy', 'musicDefaultCue', 'lightingBaseline', 'colorTempQuota'],
          },
        },
      },
      projectExtensionsDraft: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            key: { type: 'STRING' },
            value: { type: 'STRING' },
          },
        },
      },
      characterProfiles: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            name: { type: 'STRING' },
            roleInStory: { type: 'STRING' },
            motivation: { type: 'STRING' },
            visualAnchor: { type: 'STRING' },
            sourceQuote: { type: 'STRING' },
            uselessDetail: { type: 'STRING' },
            performanceBaseline: {
              type: 'OBJECT',
              properties: {
                rhythm: { type: 'STRING' },
                voiceTexture: { type: 'STRING' },
                habitualAction: { type: 'STRING' },
                emotionExternalization: { type: 'STRING' },
              },
              required: ['rhythm', 'voiceTexture', 'habitualAction', 'emotionExternalization'],
            },
            want: { type: 'STRING' },
            need: { type: 'STRING' },
            arc: { type: 'STRING' },
            contradiction: { type: 'STRING' },
          },
          required: ['name', 'roleInStory', 'uselessDetail', 'performanceBaseline'],
        },
      },
      assetsDraft: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            code: { type: 'STRING' },
            name: { type: 'STRING' },
            type: { type: 'STRING' },
            summary: {
              type: 'STRING',
              description: '必填非空：1句高密度视觉识别摘要（含颜色/材质/轮廓/穿搭）',
            },
            referenceAuthority: { type: 'STRING' },
            granularityBasis: { type: 'STRING', description: 'independent_state 或 independent_binding' },
            tags: { type: 'ARRAY', items: { type: 'STRING' } },
            attributes: {
              type: 'ARRAY',
              description:
                '必填非空：character/wardrobe 至少含年龄段与体型、面部与发型、上衣、下装、鞋履；location/prop 含材质与结构',
              items: {
                type: 'OBJECT',
                properties: {
                  key: { type: 'STRING' },
                  value: { type: 'STRING' },
                },
                required: ['key', 'value'],
              },
            },
            subParts: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                properties: {
                  name: { type: 'STRING' },
                  role: { type: 'STRING' },
                  visualSpec: { type: 'STRING' },
                },
              },
            },
            stateVariants: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                properties: {
                  stateName: { type: 'STRING' },
                  visualFacts: { type: 'STRING' },
                  triggerCondition: { type: 'STRING' },
                },
              },
            },
          },
          required: ['code', 'name', 'type', 'summary', 'attributes'],
        },
      },
    },
    required: [
      'summary',
      'literaryScriptDraft',
      'themeOneLiner',
      'imagerySystemDraft',
      'whiteSpaceDraft',
      'visualConstitutionDraft',
      'characterProfiles',
      'assetsDraft',
    ],
  };

  return { systemInstruction, prompt, jsonSchema };
}
