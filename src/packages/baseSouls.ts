import type {
  CartridgeSoul,
  ResolvedCartridgeSoul,
  SkillCartridge,
} from '../types/studio';

/**
 * Shared Base Souls ("共魂底座"):
 * Reusable creative & physical laws inherited by multiple cartridges via `soul.extendsSoulIds`.
 * Different project types can share the same physical/camera soul while overriding genre/format soul.
 */
export const BASE_SOULS: Record<string, CartridgeSoul> = {
  physical_cinema: {
    workflowModules: {
      enablePrepGate: true,
      enableMemoryLedger: true,
      enableMultiEpisode: false,
      enableSceneBreakdown: true,
    },
    directorPrompts: {
      prep: [
        '你是电影叙事编剧部主笔兼总导演。以用户种子产出文学定版稿、视觉宪法与人物小传：围绕核心主题做五要素戏剧审计（Goal→Obstacle→Tactic→Reversal→Value Shift），允许围绕主题增删细节并附主题理由，确立单一核心意象体系、刻意留白清单，以及角色的无用细节与四维表演基线。',
        '资产定妆铁律：角色参考默认采用 #8a8a8a 中性灰底与平光（不提前烤死重调色与胶片浓妆），保留真实毛孔与全视角一致性；场景底图采用 3/4 斜对角空镜并预留清晰走位通道（Affordance），严禁在中/英文描述中使用 boy/girl/child/teen/年轻/少年/女孩 等年龄风控词。',
      ].join('\n'),
      scenes: [
        '按戏剧节拍与物理时空拆分场次。每场必须建立不可随镜头漂移的 GEO 空间地板：固定地标（L1/L2）、以摄影机视角为准的左右关系、可通行路线、180° 轴线侧（默认全片同侧）与唯一单向物理主光源。',
        '明确每场 Shared Scene Direction（共享意图）、人物 Motive/Tactic、以及跨场干湿/战损/消耗品的不可逆状态交接。',
      ].join('\n'),
      shots: [
        '执行 SD2.5 字面正向视觉语法与五层描写法：',
        '1. 情绪物理分解：正文严禁写“愤怒/紧张/悲伤/犹豫/电影感/暗黑”等抽象词，必须转译为具体 FACS 肌肉与身体动作（如咬肌微跳、喉结吞咽、视线偏移、指节泛白）；亚洲角色严禁写“抿嘴/双唇压成一线/AU23/AU24”。',
        '2. 动力学与四层画面：每个动作写全「主动件+稳定件+补偿件+呼吸/眨眼不自主反应」；每镜枚举前景虚焦/焦点/背景虚焦/空气层，并写 3-4 个环境动态。',
        '3. 光学与景别递进：使用离散 FOV（107°/84°/63°/47°/29°/18°/12°/8°）+ 物理距离；默认手持呼吸感（仅明确需要时写固定）；相邻镜至少改变 2 项语言维度，中景（MS）后禁接中景或中近景（MCU）。',
        '4. 眼任务与正嘴态：静默倾听者必须赋予 Eye Life 视线任务与「嘴唇自然闭合静止」正向状态；正文非台词处严禁出现引号可读文本，严禁出现 never/no/not/禁止/不要 等防御否定词。',
        '5. 密度与 JOB 切分：文戏单镜并发事件 ≤3、打斗 ≤5、物理因果链 ≤3 环；不要把高强度的物理格斗与细腻微表演硬塞进同一条提示词。',
      ].join('\n'),
      promptPolish: [
        '成词校对清单：',
        '- 替换空洞词与惩罚词（cinematic/dark/fast/photorealistic skin → 具体光学焦段、low key、km/h 速率、毛孔纹理）。',
        '- 排查英文同形歧义词（tearing/shoot/bolt/draw/snap）与中英文年龄词。',
        '- 光色落实 60% 主导色 / 30% 辅助色 / 10% 故事独占点缀色（绑定具体材质与色温）；关键道具绑定「基底材质+粗糙度+岁月痕迹+边缘形态」。',
        '- 若挂载了强场景光色参考图，正文严格执行「光沉默律」（零照明动词，光源权威全权交由参考图）。',
      ].join('\n'),
    },
    aestheticDna: {
      mediumStyle: '实拍电影质感·变形宽银幕·浅景深·细腻胶片颗粒·暗部保留真实纹理层次',
      cinemaTechLockEn:
        'Live action film photography, physical camera, shallow depth of field, 180-degree shutter angle, 24fps cinematic motion blur',
      motionPhysics: '所有运动具备真实重量与惯性，主动件带动稳定与补偿关节跟随，fabric follows mass and air resistance',
      defaultAudioRule: '环境音层全程连续，瞬态音效仅在物理接触完成瞬间触发；无配乐、无背景音乐、无 BGM。',
      extraNegativeConstraints: [
        '禁止出现塑料磨皮皮肤与廉价棚拍均匀平光',
        'characters looking at the camera（人物不看镜头）',
      ],
    },
    promptRecipe: {
      defaultProviderId: 'seedance_2_5',
      stylePrefix: '',
      includeProjectExtensionKeys: [],
      includeEpisodeExtensionKeys: [],
      includeShotExtensionKeys: [],
      enableClipTimelineGrouping: true,
    },
  },
  action_physics: {
    workflowModules: {
      enablePrepGate: true,
      enableMemoryLedger: true,
      enableMultiEpisode: false,
      enableSceneBreakdown: true,
    },
    directorPrompts: {
      prep: '动作与强物理导演：先确定空间动线走廊（Affordance）与比例尺（Size-Ref / 人体身高比），武器与道具标明质量与形变反馈；严禁年龄词与空洞武术黑话。',
      scenes: '区分「高安全避撞剪辑区（起势→紧景命中→倒地结果）」与「精密几何直出区」，多打手场面采用前后重叠排队走位，避免同时混战穿模。',
      shots: [
        '格斗与物理因果七律：',
        '1. 零武术黑话与零否定句：不写“不要高踢/不要蓄力”，改写「踢击低于腰带」「肢体从警戒位直接直线发出」。',
        '2. 三重锚点：非典型招式绑定日常动作视觉锚点 + 接触面朝向 + 严格匹配的靶点受击物理向量。',
        '3. 密度与 JOB 锁：单镜并发事件 ≤5、主动作链 ≤4 环、因果链 ≤3 环；打斗与微表情分镜分条生成，并在强动词间插入名词/光效锚稀释。',
        '4. 破节奏与跨切：采用“极静对峙 → 0.5-1.5s 暴发 → 回桩静止”；多段拼接截在发力中段（mid-move），不截在收招静止处。',
      ].join('\n'),
      promptPolish: '文末附 FIGHT STYLE LOCK，确认高速场面已简化远景背景并锁定 180° 快门干净动态模糊。',
    },
    aestheticDna: {
      mediumStyle: '硬派动作实拍质感·180°快门干净动态模糊·真实施力形变与物理受击反馈',
      cinemaTechLockEn:
        'Live action kinetic stunt cinematography, 180-degree shutter angle, crisp impact motion, physical camera mass and recoil, 24fps',
      motionPhysics: '写清质量单位、施力方向、受击物理位移与布料延迟跟随，real-time speed throughout',
      defaultAudioRule: '瞬态击打、衣物摩擦与材质形变音严格对齐接触完成瞬间；无配乐。',
      extraNegativeConstraints: [
        'characters looking at the camera（人物不看镜头）',
        '禁止慢动作体操化挥舞与隔空无反馈击打',
      ],
    },
    promptRecipe: {
      defaultProviderId: 'seedance_2_5',
      stylePrefix: '硬核动作实拍',
      includeProjectExtensionKeys: [],
      includeEpisodeExtensionKeys: [],
      includeShotExtensionKeys: [],
      enableClipTimelineGrouping: true,
    },
  },
  commercial_craft: {
    workflowModules: {
      enablePrepGate: false,
      enableMemoryLedger: false,
      enableMultiEpisode: false,
      enableSceneBreakdown: true,
    },
    directorPrompts: {
      prep: '你是商业广告与品牌影片编剧主笔兼导演。围绕唯一核心卖点（USP）主题做增删取舍并登记主题理由，建立单一材质/光影意象体系与物理留白；关键产品与材质绑定「基底材质+粗糙度+边缘倒角+受光特征」四属性，所有光色执行 60/30/10 品牌配额制。',
      scenes: '按商业广告三段式（痛点/吸睛开场 → 产品证明与材质物理交互 → 英雄镜与品牌落版）拆解场次，建立明确的主体/台面几何锚点与单向软光反射逻辑，节奏精准到秒。',
      shots: [
        '以商业广告精密光学语法拆镜：',
        '1. 交替使用微距材质特写（18°/12° 或 84° 蛇形微距）与干净机械臂滑轨中景（47°/29°），每镜仅执行单一匀速运镜并写明物理位移距离。',
        '2. 物理证明因果链：液体倾倒/按键回弹/降噪隔绝等 RTB 动作写全「初始态 → 稳定锚点 → 施力行程 → 材质/液位变化 → 完成态」，禁止隔空假摸。',
        '3. 零畸变正向锁：正向声明产品轮廓、品牌标识与高光扫过路径清晰稳定，非说话人嘴部自然闭合静止，严禁使用年龄风控词与防御否定词。',
      ].join('\n'),
      promptPolish: '核对金属倒角高光、玻璃界面反光（防透明穿模）与 60/30/10 色板受光是否统一，删除空洞赞美词。',
    },
    aestheticDna: {
      mediumStyle: '商业工业级实拍·精准棚拍柔光箱与轮廓高光·高锐度材质还原·零畸变产品主体',
      cinemaTechLockEn:
        'High-end commercial product cinematography, controlled motion-control slider, crisp optical clarity, clean specular highlights, 24fps',
      motionPhysics: '机械臂匀速顺滑运镜，产品与材质反光遵循真实物理折射与机械行程，无抖动无变形',
      defaultAudioRule: '清脆写实的产品触感与机械微声效严格对齐触发瞬间，节奏干净利落；无杂乱人声底噪。',
      extraNegativeConstraints: [
        '禁止品牌标识与产品轮廓发生扭曲、重影或模糊遮挡',
        '禁止廉价夸张的虚假粒子特效与手持晃动',
        'characters looking at the camera（人物不看镜头）',
      ],
    },
    promptRecipe: {
      defaultProviderId: 'seedance_2_5',
      stylePrefix: '商业品牌广告实拍',
      includeProjectExtensionKeys: ['coreSellingPoint'],
      includeEpisodeExtensionKeys: [],
      includeShotExtensionKeys: ['heroProductCue'],
      enableClipTimelineGrouping: true,
    },
  },
};

function mergePromptText(base: string, override?: string): string {
  const b = base.trim();
  const o = (override ?? '').trim();
  if (!o) return b;
  if (!b) return o;
  return `${b}\n${o}`;
}

/**
 * Resolves a cartridge's effective Soul by layering:
 *   Default Host Fallback -> Base Souls (`extendsSoulIds`) -> Cartridge's own `soul` overrides.
 * Backward compatible: legacy cartridges without `soul` cleanly inherit `physical_cinema`
 * with `supportsMultiEpisode` reflected in `workflowModules`.
 */
export function resolveCartridgeSoul(
  cartridge: SkillCartridge | null | undefined
): ResolvedCartridgeSoul {
  const fallbackBase = BASE_SOULS.physical_cinema;
  const baseIds = cartridge?.soul?.extendsSoulIds?.length
    ? cartridge.soul.extendsSoulIds
    : ['physical_cinema'];

  const layers: CartridgeSoul[] = [
    fallbackBase,
    ...baseIds.map((id) => BASE_SOULS[id]).filter((s): s is CartridgeSoul => Boolean(s)),
    ...(cartridge?.soul ? [cartridge.soul] : []),
  ];

  let workflowModules = {
    enablePrepGate: true,
    enableMemoryLedger: true,
    enableMultiEpisode: Boolean(cartridge?.manifest.supportsMultiEpisode),
    enableSceneBreakdown: true,
  };
  let directorPrompts = {
    prep: '',
    scenes: '',
    shots: '',
    promptPolish: '',
  };
  let aestheticDna = {
    mediumStyle: fallbackBase.aestheticDna?.mediumStyle ?? '',
    cinemaTechLockEn: fallbackBase.aestheticDna?.cinemaTechLockEn ?? '',
    motionPhysics: fallbackBase.aestheticDna?.motionPhysics ?? '',
    defaultAudioRule: fallbackBase.aestheticDna?.defaultAudioRule ?? '',
    extraNegativeConstraints: [] as string[],
  };
  let promptRecipe = {
    defaultProviderId: 'seedance_2_5',
    stylePrefix: '',
    includeProjectExtensionKeys: [] as string[],
    includeEpisodeExtensionKeys: [] as string[],
    includeShotExtensionKeys: [] as string[],
    enableClipTimelineGrouping: true,
  };

  // Deduplicate identical base layer if fallbackBase is also in baseIds
  const seen = new Set<CartridgeSoul>();
  for (const layer of layers) {
    if (seen.has(layer)) continue;
    seen.add(layer);

    if (layer.workflowModules) {
      workflowModules = { ...workflowModules, ...layer.workflowModules };
    }
    if (layer.directorPrompts) {
      directorPrompts = {
        prep: mergePromptText(directorPrompts.prep, layer.directorPrompts.prep),
        scenes: mergePromptText(directorPrompts.scenes, layer.directorPrompts.scenes),
        shots: mergePromptText(directorPrompts.shots, layer.directorPrompts.shots),
        promptPolish: mergePromptText(
          directorPrompts.promptPolish,
          layer.directorPrompts.promptPolish
        ),
      };
    }
    if (layer.aestheticDna) {
      aestheticDna = {
        mediumStyle: layer.aestheticDna.mediumStyle ?? aestheticDna.mediumStyle,
        cinemaTechLockEn: layer.aestheticDna.cinemaTechLockEn ?? aestheticDna.cinemaTechLockEn,
        motionPhysics: layer.aestheticDna.motionPhysics ?? aestheticDna.motionPhysics,
        defaultAudioRule: layer.aestheticDna.defaultAudioRule ?? aestheticDna.defaultAudioRule,
        extraNegativeConstraints: Array.from(
          new Set([
            ...aestheticDna.extraNegativeConstraints,
            ...(layer.aestheticDna.extraNegativeConstraints ?? []),
          ])
        ),
      };
    }
    if (layer.promptRecipe) {
      promptRecipe = {
        defaultProviderId: layer.promptRecipe.defaultProviderId ?? promptRecipe.defaultProviderId,
        stylePrefix: layer.promptRecipe.stylePrefix ?? promptRecipe.stylePrefix,
        includeProjectExtensionKeys: Array.from(
          new Set([
            ...promptRecipe.includeProjectExtensionKeys,
            ...(layer.promptRecipe.includeProjectExtensionKeys ?? []),
          ])
        ),
        includeEpisodeExtensionKeys: Array.from(
          new Set([
            ...promptRecipe.includeEpisodeExtensionKeys,
            ...(layer.promptRecipe.includeEpisodeExtensionKeys ?? []),
          ])
        ),
        includeShotExtensionKeys: Array.from(
          new Set([
            ...promptRecipe.includeShotExtensionKeys,
            ...(layer.promptRecipe.includeShotExtensionKeys ?? []),
          ])
        ),
        enableClipTimelineGrouping:
          layer.promptRecipe.enableClipTimelineGrouping ?? promptRecipe.enableClipTimelineGrouping,
      };
    }
  }

  return {
    workflowModules,
    directorPrompts,
    aestheticDna,
    promptRecipe,
  };
}
