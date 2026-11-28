import type { Project, Shot, SkillDefinition, SkillId, SkillProposal } from '../types/studio';

export const DEFAULT_SKILLS: SkillDefinition[] = [
  {
    id: 'director',
    name: '导演分析 Skill',
    englishName: 'Director Skill',
    version: '1.2.0',
    enabled: true,
    stageScope: '创意开发 · 戏剧结构 · 故事拆场',
    inputContract: ['project.synopsis', 'story.beats', 'bible.coreTheme'],
    outputContract: ['dramaticArcSuggestions', 'sceneBreakdownProposals', 'keyDecisions'],
    description: '负责提炼核心主题、校验三幕戏剧张力、明确人物动机冲突并产出可执行的拆场建议。',
    systemPrompt:
      '你是资深电影导演与剧本医生（Director Skill）。请基于项目梗概、人物动机和核心主题，检查戏剧冲突是否成立、节拍是否紧凑，并输出具体可落地的中文修改提案。',
  },
  {
    id: 'asset',
    name: '资产建档 Skill',
    englishName: 'Asset Skill',
    version: '1.1.0',
    enabled: true,
    stageScope: 'Project Bible · 角色/场景/道具/服装/视觉参考',
    inputContract: ['story.synopsis', 'scenes[]', 'assets[]'],
    outputContract: ['assetSpecificationPatches', 'wardrobeConsistencyRules', 'missingAssetAlerts'],
    description: '确保角色外观、服装变体、场景环境与关键道具拥有稳定的结构化描述与跨场一致性锚点。',
    systemPrompt:
      '你是电影美术指导与资产总监（Asset Skill）。请审查角色、服装、场景、道具设定是否具备视觉锚点且跨场一致，指出遗漏或容易引发生成漂移的细节。',
  },
  {
    id: 'staging',
    name: '空间调度 Skill',
    englishName: 'Staging & Blocking Skill',
    version: '1.3.0',
    enabled: true,
    stageScope: '场景空间布局 · 人物走位 · 180°轴线 · 动作连续性',
    inputContract: ['scene.spatialLayout', 'shots[].axisSide', 'shots[].eyelineDirection', 'shots[].action'],
    outputContract: ['blockingAdjustments', 'axisCorrections', 'actionContinuityLinks'],
    description: '校验同一场景内相邻镜头的机位方位、180°轴线关系、视线匹配与人物动作进出画连续性。',
    systemPrompt:
      '你是电影场面调度指导（Staging Skill）。请严格检查场景空间方位、人物走位、180度轴线、视线方向与动作衔接，提出精确的机位与走位修正方案。',
  },
  {
    id: 'shot',
    name: '镜头规划 Skill',
    englishName: 'Shot & Editorial Skill',
    version: '1.2.0',
    enabled: true,
    stageScope: '景别节奏 · 机位运动 · 入出点与剪辑衔接',
    inputContract: ['shots[].shotScale', 'shots[].cameraMovement', 'shots[].durationSec', 'shots[].editTransition'],
    outputContract: ['shotScaleProgression', 'cameraMovementPacing', 'cutPointRecommendations'],
    description: '规划景别递进、镜头运动节奏、单镜时长分配及前后镜头的动接动/声音先行剪辑关系。',
    systemPrompt:
      '你是电影剪辑师与分镜导演（Shot Skill）。请优化镜头景别组合、机位运动语义、时长节拍与前后镜头的入出点剪辑衔接，避免无效运动和节奏拖沓。',
  },
  {
    id: 'cinematography',
    name: '电影摄影 Skill',
    englishName: 'Cinematography & Prompt Skill',
    version: '1.4.0',
    enabled: true,
    stageScope: '光影色彩 · 镜头语言 · 模型无关 Prompt 编写',
    inputContract: ['bible.lightingRules', 'bible.colorScript', 'shot.*', 'linkedAssets[]'],
    outputContract: ['lightingDesign', 'masterPromptDraft', 'negativeConstraints'],
    description: '将视觉规范、摄影光学语言与结构化镜头参数转化为模型无关、高精度且可控的专业视频提示词。',
    systemPrompt:
      '你是电影摄影指导（Cinematography Skill）。请严格遵循 Project Bible 的光影色彩规则，不使用绑定特定视频模型的黑话，编写高清晰度、结构化的模型无关镜头摄影描述与约束。',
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
      summary: `已审阅《${project.title}》的 ${project.scenes.length} 场戏与 ${project.story.beats.length} 个节拍，建议强化中段信息反转并锁定 ${unresolvedCount} 项待定导演决策。`,
      rationale:
        '根据三幕短片时长配比原则（25% / 50% / 25%），当前开场氛围铺陈充分，但第二幕触发事件后的情感代价需要更直观的视觉载体。',
      recommendations: [
        {
          title: '强化第二幕关键反转节拍',
          detail: '在第二幕结尾增加声音错位细节，让主角听见自己 5 分钟后即将说出的台词，形成强烈的宿命紧迫感。',
          targetField: 'bible.toneAndPacing',
          suggestedValue: `${project.bible.toneAndPacing} 并在中段转折点采用“声音领先画面 2 秒”的错位剪辑强化悬疑张力。`,
        },
        {
          title: '明确开场场次的戏剧目标',
          detail: '确保 SC-01 在前 20 秒内建立“雨夜孤岛感”与“异常电波信号”两个核心悬念钩子。',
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
      summary: `扫描全项目 ${project.assets.length} 项资产，发现 ${draftAssets.length} 项尚未锁定；建议为关键服装与道具补充“潮湿状态”变体描述。`,
      rationale:
        'AI 视频生成最容易在跨镜头中发生服装颜色与小道具材质漂移。在资产表锁定明确的材质词汇（如“深炭灰粗纺羊毛大衣”“拉丝铝盘式磁带”）能显著降低生成不一致风险。',
      recommendations: [
        {
          title: '补充角色雨湿状态视觉锚点',
          detail: '在角色与服装资产中明确外景淋雨后的肩部深色水渍与头发湿润程度，防止内外景切换时服装突然变干。',
          targetField: 'bible.continuityRules',
          suggestedValue: `${project.bible.continuityRules} 外景雨夜场景需统一保持肩部湿润反光与微弱雨雾粒子。`,
        },
        {
          title: '锁定核心道具的物理识别特征',
          detail: '对盘式磁带补充手写标签位置与金属划痕方向，便于特写镜头与中景镜头保持一致。',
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
        ? `针对镜头 ${focusShot.code} 及同场调度关系完成空间核查，检测到 ${flippedShots.length} 处潜在越轴风险。`
        : '当前项目尚未创建镜头，请先在分镜工作台添加镜头后再执行空间调度检查。',
      rationale:
        '在双人对话或人物朝向固定窗户的封闭空间内，若未通过中性过肩镜头或人物移动过渡而直接跨轴，会导致观众空间方向感错乱。',
      recommendations: focusShot
        ? [
            {
              title: `统一 ${focusShot.code} 的 180° 轴线机位`,
              detail: '建议将机位回调至 A 侧（标准轴线内），保持人物视线方向与上一镜头形成自然呼应。',
              targetField: `shot:${focusShot.id}:axisSide`,
              suggestedValue: 'A侧（标准轴线内）',
            },
            {
              title: '明确人物走位出画方向',
              detail: '在动作连续性说明中固定“自左向右入画，向画面右侧凝视”，避免剪辑接点方向跳变。',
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
      summary: `当前已规划 ${project.shots.length} 个镜头，累计时长 ${totalSec} 秒（目标 ${project.targetDurationSec} 秒）；建议优化特写与远景的节奏反差。`,
      rationale:
        '在悬疑叙事中，连续使用同类景别会削弱情绪递进。通过“远景建立空间 → 中景推进动作 → 特写锁定心理细节”的景别阶梯可显著提升剪辑呼吸感。',
      recommendations: focusShot
        ? [
            {
              title: `优化 ${focusShot.code} 剪辑衔接方式`,
              detail: '建议使用“L-Cut（声音先行 0.8s）”将电波电流声提前带入，增强镜头切换流畅度。',
              targetField: `shot:${focusShot.id}:editTransition`,
              suggestedValue: 'L-Cut 声音先行切入（0.8s 模拟电流底噪铺垫）',
            },
            {
              title: '控制单镜运动幅度',
              detail: '将缓慢推轨控制在 4–6 秒内匀速完成，避免在单一 AI 生成镜头中叠加过多复合运镜指令。',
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
      ? `已基于 Project Bible 色彩脚本为 ${focusShot.code} 核对光学与布光规范，建议强化冷暖色温对比并补充物理镜头约束。`
      : '请先添加分镜镜头以生成摄影与 Prompt 建议。',
    rationale:
      '电影感来自受控的色温反差（室内 2800K 琥珀钨丝灯 vs 室外 5600K 冷灰蓝雨夜海雾）以及克制的镜头焦段描述，而非堆砌空洞的画质形容词。',
    recommendations: focusShot
      ? [
          {
            title: `强化 ${focusShot.code} 光影层次描述`,
            detail: '明确主光来源、轮廓光色温及雨滴玻璃造成的自然焦外散景，保证跨镜头色彩脚本统一。',
            targetField: `shot:${focusShot.id}:lighting`,
            suggestedValue: '室内 2800K 琥珀钨丝台灯侧逆主光，窗外 5600K 港湾冷灰蓝雨雾补光，高反差保留暗部细节',
          },
          {
            title: '补充防变形与防闪烁负面约束',
            detail: '在 Prompt 约束中明确禁止现代LED霓虹眩光、禁止人物服装材质跳变、禁止画面过度锐化。',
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
