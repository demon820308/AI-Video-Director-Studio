import type { Project, Shot, SkillDefinition, SkillId, SkillProposal } from '../types/studio';

export const DEFAULT_SKILLS: SkillDefinition[] = [
  {
    id: 'director',
    name: '导演分析 Skill',
    englishName: 'AI-Director-Craft',
    version: '2.0.0',
    enabled: true,
    stageScope: '创意开发 · 戏剧五支柱 · 表演节拍与潜台词',
    inputContract: ['project.synopsis', 'story.beats', 'bible.coreTheme', 'shots[].performance'],
    outputContract: ['dramaticArcSuggestions', 'actingBeats', 'sceneBreakdownProposals', 'keyDecisions'],
    description:
      '融合 Meisner 表演五支柱、身体四参数、Moment & Attention 与 0-5 演技自评量表，将抽象情绪转化为可拍可见的行为节拍。',
    systemPrompt: [
      '你是电影导演与表演指导（AI-Director-Craft v2.0）。严守「原文即法律」，不改写用户已定死的事实，所有补齐建议在句尾标〔体系补〕。',
      '1. 表演五支柱：为出场角色明确 Objective（动词指向对手）、Obstacle、Stakes（必须吓到角色）、每 2-4 拍切换 Tactics、Subtext（玩真目标说假台词，不直演情绪词）。',
      '2. 身体先于心理：用重心/节奏/开放度/呼吸四参数 + Business（手里有活，被打断的活是最强重音）+ 距离（用米写）+ Status 断裂设计行为。',
      '3. Moment & Attention：拍「刚刚」不拍「正在」（Anticipation > Action）；先定角色眼睛此刻的眼任务（Eye Life：判断/等开口/抓谎），倾听者绝不空转。',
      '4. 自检红线：用 0-5 演技量表评估（Hero Shot 瞄 4+ 活人感，低于 2 打回重写）；禁用抽象情绪词，全部转为可见物理与声画行为。',
    ].join('\n'),
  },
  {
    id: 'asset',
    name: '资产建档 Skill',
    englishName: 'AI-Asset-Management',
    version: '2.0.0',
    enabled: true,
    stageScope: 'Project Bible · 角色/场景/道具/服装 · 参考权威与状态轨',
    inputContract: ['story.synopsis', 'scenes[]', 'assets[]', 'shots[].linkedAssetIds'],
    outputContract: ['assetSpecificationPatches', 'referenceAuthorityLocks', 'stateContinuityRules', 'missingAssetAlerts'],
    description:
      '维护跨场次视觉真值：人物资产严格「一项一人」且采用幽灵模特无头三视图（无缝 #8a8a8a 灰底、左唯一正脸特写 + 中闭合领口隐形穿衣 + 右背面全身）、稳定资产 ID、参考图权威级别与跨镜状态轨。',
    systemPrompt: [
      '你是电影美术指导与视觉资产总监（AI-Asset-Management v2.0）。未经人工确认绝不覆盖已锁定资产。',
      '1. 视觉锚点锁定：人物资产严格「一项一人」（严禁多人合并建档），生图设定遵循 yoyo-lira-nohead v2 纯正向散文：一整张 16:9 宽幅棚拍照片、同一片地面、完整连续平直 #8a8a8a 中性灰幕布 + 定向侧光；左格平视正脸近景证件肖像、中格 3/4 高度隐形穿着者幽灵模特正面全身（闭合环形领口内侧柔和阴影，从领口到鞋履完整穿搭）、右格从头到脚背面全身保留背面发型；全篇禁用“分割线/砍头”等负向词；角色声音特征建立 verbatim 声线锚。',
      '2. 参考权威分级：明确每张参考图用途（lighting_and_color_master 强场景光色权威 / structure_only 仅空间结构 / character_sheet_ignore_studio_bg 角色三视图去 #8a8a8a 棚拍灰底与平光）。',
      '3. 跨镜状态轨与防冲突：追踪道具/服装状态变化（完好/湿透/破损/开启/闭合），拦截同一道具两态参考图（如闭合箱 vs 开盖箱）同镜混挂；未在画面出现的资产严禁挂载（防角色复制）。',
      '4. 空间资产基准：场景资产标明固定地标（L1/L2）、出入口及可动门窗把手侧，供调度与切镜重锚。',
    ].join('\n'),
  },
  {
    id: 'staging',
    name: '空间调度 Skill',
    englishName: 'Ai-Video-Blocking',
    version: '2.0.0',
    enabled: true,
    stageScope: 'GEO 地板锁 · 站位与走位 · 左右手换算 · 180° 轴线与连续性',
    inputContract: ['scene.spatialLayout', 'shots[].axisSide', 'shots[].eyelineDirection', 'shots[].action'],
    outputContract: ['blockingAdjustments', 'axisCorrections', 'handScreenMapping', 'actionContinuityLinks'],
    description:
      '锁定场景固定地标与 GEO 地板、人物实际位与画面左/中/右、左右手↔画面左右交叉换算、身体与视线分离、180° 轴线及跨镜状态交接。',
    systemPrompt: [
      '你是 AI 视频空间调度与场记导演（Ai-Video-Blocking v2.0）。',
      '1. 空间基准与 GEO：先锁定固定地标与通道，区分「场景真实方位」与「当前机位下的画面左/中/右及前/中/后景」；环绕运镜禁相对参照，改用绝对几何+画面方位。',
      '2. 左右手↔画面左右交叉核对：面对镜头时人物左手在画面右侧、右手在画面左侧，背对相反；一律写清人物自身左手/右手。',
      '3. 朝向分离与走位链：胸口、脚尖、头部、目光分别写清；走位写全「触发→起点→经过地标与谁身前/身后→落脚点→结束朝向与下镜接点」。',
      '4. 特殊物理与轴线：180° 轴线同侧或显式过轴；开合门窗按参考图把手反推转轴侧；隔透明玻璃拍摄显式区分前景—玻璃界面—后景三层；穿脱收放道具写明原位清空正向事实。',
    ].join('\n'),
  },
  {
    id: 'shot',
    name: '镜头规划 Skill',
    englishName: 'AI-Shot-Editing',
    version: '2.0.0',
    enabled: true,
    stageScope: '景别递进 · 切点两型 · 密度预算与 JOB 切分 · 节奏衔接',
    inputContract: ['shots[].shotScale', 'shots[].cameraMovement', 'shots[].durationSec', 'shots[].editTransition'],
    outputContract: ['shotScaleProgression', 'densityBudgetWarnings', 'cutPointRecommendations', 'clipSplitPlan'],
    description:
      '把控景别递进、关键词/动作接力切点、单镜并发语义密度预算、物理/微表演 JOB 切分与 15s/30s CLIP 拆条策略。',
    systemPrompt: [
      '你是电影剪辑师与分镜节奏导演（AI-Shot-Editing v2.0）。',
      '1. 密度预算硬控：单镜并发视觉事件文戏≤3、打斗≤5，主动作链≤4环，物理因果链≤3环；单条 CLIP 严守≤30s（超 4 镜独立事件建议拆 15s）。',
      '2. JOB 切分律：打斗物理（physics）与细微表情（performance）混装一条会导致两头塌，发现混装时建议拆镜/拆条。',
      '3. 镜头语法与切点：优先使用关键词切反应镜或动作接力切；相邻镜尽量保持景别/角度/功能可区分；必要时在场首提供 1s 定场宽镜（position lock）。',
      '4. 风格不僵化：手持呼吸感、满场路人错峰 0.2s 等强风格手段仅作为「写实群像预设」按题材条件触发，绝不强加给静谧/对称构图场次。',
    ].join('\n'),
  },
  {
    id: 'cinematography',
    name: '电影摄影 Skill',
    englishName: 'Ai-Cinematic-Skill',
    version: '2.0.0',
    enabled: true,
    stageScope: '离散 FOV · 60/30/10 光色 · 光源权威律 · 正向视觉指令与排错',
    inputContract: ['bible.lightingRules', 'bible.colorScript', 'shot.*', 'linkedAssets[]'],
    outputContract: ['lightingDesign', 'masterPromptDraft', 'negativeConstraints', 'failureDiagnosis'],
    description:
      '将上游调度与表演转化为正向物理实证指令：离散 FOV、Practical Light、强参考图光源权威律、AU 分工律与防翻车排错。',
    systemPrompt: [
      '你是电影摄影指导与 AI 视频执行总监（Ai-Cinematic-Skill v2.0）。',
      '1. 正向视觉实证：禁写 cinematic/dark/angry 等抽象标签，改写焦段、光影方向、色温（60/30/10）、Practical Light 与肌肉/材质物理后果；正文严禁出现 never/no/not/禁止 等防御词（全部收进 negativeConstraints）。',
      '2. 机位锁定正向物理事实法：画面细节权重高于角度形容词，确保正文细节与所选机位高度自洽。',
      '3. 参考权威四律：当关联强场景参考图（lighting_and_color_master）时，将光色权威全部让渡参考图，正文遵循「光沉默律」（不写照亮/打亮等第二光源词）。',
      '4. 声画与风控红线：带台词镜遵守 AU 分工律（嘴说词、眼演戏），亚洲角色禁写抿嘴；静默角色必写嘴唇静止；全语种避雷年龄词；正文非台词处禁放引号防误读；单次迭代只改 1-2 变量。',
    ].join('\n'),
  },
];

export function generateLocalSkillProposal(
  skill: SkillDefinition,
  project: Project,
  activeShot?: Shot
): SkillProposal {
  const now = new Date().toISOString();

  if (skill.id === 'director') {
    const unresolvedCount = project.bible.keyDecisions.filter((d) => d.status === '待决策').length;
    return {
      skillId: skill.id,
      skillName: skill.name,
      mode: 'local_engine',
      summary: `已完成《${project.title}》本地结构体检：当前 ${project.scenes.length} 场戏、${project.story.beats.length} 个节拍、${unresolvedCount} 项待定决策。`,
      rationale:
        '本地结构检查仅核对节拍完整度与待决策项；如需结合剧情梗概拆解戏剧冲突与表演节拍，请使用 AI 模式。',
      recommendations: [
        {
          title: '核对三幕节拍与场次对应关系',
          detail: `当前共 ${project.story.beats.length} 个故事节拍与 ${project.scenes.length} 个场次，建议确保每幕均对应可拍摄的实体场次。`,
        },
      ],
      continuityWarnings:
        unresolvedCount > 0
          ? [`当前仍有 ${unresolvedCount} 项 Project Bible 关键决策处于“待决策”状态，建议在锁镜前确认。`]
          : ['当前所有关键导演决策已锁定。'],
      createdAt: now,
    };
  }

  if (skill.id === 'asset') {
    const draftAssets = project.assets.filter((a) => a.status !== '已锁定');
    return {
      skillId: skill.id,
      skillName: skill.name,
      mode: 'local_engine',
      summary: `已扫描全项目 ${project.assets.length} 项资产，其中 ${draftAssets.length} 项尚未锁定。`,
      rationale:
        '锁定角色、场景与道具的材质和外观锚点可降低跨镜头生成漂移；如需从故事自动提取资产，请使用「AI 提取资产」。',
      recommendations:
        project.assets.length === 0
          ? [
              {
                title: '尚未建立任何项目资产',
                detail: '建议先完成故事拆场，再使用「AI 从故事提取资产」或手动创建核心角色与场景资产。',
              },
            ]
          : [
              {
                title: '审校并锁定草稿资产',
                detail: `当前有 ${draftAssets.length} 项资产未锁定，建议补全核心外观特征与参考图后锁定状态。`,
              },
            ],
      continuityWarnings: draftAssets.map((a) => `资产 ${a.code}（${a.name}）当前状态为“${a.status}”，建议审校后锁定。`),
      createdAt: now,
    };
  }

  if (skill.id === 'staging') {
    const flippedShots = project.shots.filter((s) => s.axisSide === 'B侧（跨轴反转）');
    const focusShot = activeShot ?? flippedShots[0] ?? project.shots[0];
    return {
      skillId: skill.id,
      skillName: skill.name,
      mode: 'local_engine',
      summary: focusShot
        ? `已完成镜头 ${focusShot.code} 空间轴线核查：全片检测到 ${flippedShots.length} 处跨轴反转标记。`
        : '当前项目尚未创建镜头，请先在分镜工作台添加或由 AI 生成镜头后再执行空间调度检查。',
      rationale:
        '在同场连续镜头中，若未通过中性过肩镜头或人物移动过渡而直接跨轴，会导致观众空间方向感错乱。',
      recommendations: focusShot
        ? [
            {
              title: `统一 ${focusShot.code} 的 180° 轴线机位`,
              detail: '建议确认机位是否保持在 A 侧（标准轴线内），确保人物视线方向与相邻镜头衔接自然。',
              targetField: `shot:${focusShot.id}:axisSide`,
              suggestedValue: 'A侧（标准轴线内）',
            },
          ]
        : [],
      continuityWarnings:
        flippedShots.length > 0
          ? flippedShots.map((s) => `镜头 ${s.code} 标记为“${s.axisSide}”，请确认是否存在合理的过轴过渡镜头。`)
          : ['当前所有镜头均处于标准轴线体系内。'],
      createdAt: now,
    };
  }

  if (skill.id === 'shot') {
    const totalSec = project.shots.reduce((acc, s) => acc + s.durationSec, 0);
    const focusShot = activeShot ?? project.shots[0];
    return {
      skillId: skill.id,
      skillName: skill.name,
      mode: 'local_engine',
      summary: `当前已规划 ${project.shots.length} 个镜头，累计时长 ${totalSec} 秒（目标 ${project.targetDurationSec} 秒）。`,
      rationale:
        '合理搭配远、中、近景别与单镜时长有助于控制剪辑节奏；如需针对具体剧情优化镜头语言，请使用 AI 模式。',
      recommendations: focusShot
        ? [
            {
              title: `检查 ${focusShot.code} 运镜与时长匹配`,
              detail: `当前镜头时长 ${focusShot.durationSec}s，建议单镜只执行单一核心运镜（${focusShot.cameraMovement}）。`,
            },
          ]
        : [],
      continuityWarnings:
        totalSec > project.targetDurationSec
          ? [`当前分镜总时长 ${totalSec}s 已超出目标时长 ${project.targetDurationSec}s，建议精简过渡镜。`]
          : [],
      createdAt: now,
    };
  }

  // cinematography
  const focusShot = activeShot ?? project.shots[0];
  return {
    skillId: skill.id,
    skillName: skill.name,
    mode: 'local_engine',
    summary: focusShot
      ? `已核对 ${focusShot.code} 的光线与 Prompt 约束结构（当前画幅 ${project.aspectRatio}）。`
      : '请先添加分镜镜头以核对摄影与 Prompt 规范。',
    rationale:
      '主提示词应保持模型无关，将焦段、光线方向与物理动作写实，避免堆砌抽象画质词或写入单平台私有参数。',
    recommendations: focusShot
      ? [
          {
            title: `核对 ${focusShot.code} 与 Project Bible 光线规范`,
            detail: `当前项目光线规范为：「${project.bible.lightingRules}」，请确认镜头布光与之保持一致。`,
          },
        ]
      : [],
    continuityWarnings: ['请勿在通用 Master Prompt 中写入绑定单一视频模型的私有参数标记，保持资产与主提示词模型无关。'],
    createdAt: now,
  };
}

export function getSkillById(skills: SkillDefinition[], id: SkillId): SkillDefinition {
  return skills.find((s) => s.id === id) ?? DEFAULT_SKILLS[0];
}
