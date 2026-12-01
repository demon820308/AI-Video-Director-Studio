import type { SkillCartridge } from '../../types/studio';
import { DRAMA_CARTRIDGE } from '../skill-drama-package';

export const SHORT_DRAMA_CARTRIDGE: SkillCartridge = {
  manifest: {
    id: 'skill-short-drama-package',
    name: '竖屏短剧包',
    englishName: 'Vertical Short Drama Package',
    version: '1.0.0',
    source: 'official',
    published: true,
    family: '剧情叙事族（多集分集）',
    description: '第二套卡带（换装机制首次实证）：复用剧情专家内核，开启多集显形、每集结尾强钩子字段与跨集场记账本审计。',
    recommendedSpec: '9:16 竖屏 · 每集 60–90 秒 · 多集连载强钩子',
    supportsMultiEpisode: true,
    attribution: 'AI Video Director Studio 官方原研竖屏短剧包 v1.0（复用剧情包专家内核并增量挂载多集结构件）',
  },
  schema: {
    fields: [
      {
        key: 'seriesArc',
        label: '全剧总爽点与主线悬念',
        level: 'project',
        fieldType: 'textarea',
        placeholder: '例如：每集揭开一条旧电台隐藏坐标，第 10 集指向最终幕后真相',
        required: true,
        writableBySkill: true,
      },
      {
        key: 'openingHook3s',
        label: '前 3 秒强留存开场钩子',
        level: 'episode',
        fieldType: 'text',
        placeholder: '例如：开场第 1 秒倒计时警报响起，主角猛然截住陌生人手腕',
        required: true,
        writableBySkill: true,
      },
      {
        key: 'episodeCliffhanger',
        label: '集末卡点悬念（Cliffhanger）',
        level: 'episode',
        fieldType: 'textarea',
        placeholder: '例如：录音机回放出未知女声呼唤主角真名，画面骤停黑屏',
        required: true,
        writableBySkill: true,
      },
      {
        key: 'carryoverStateNote',
        label: '下集继承状态交接说明',
        level: 'episode',
        fieldType: 'text',
        placeholder: '例如：林深大衣右肩撕裂并保持雨湿状态，铝盘磁带移交苏晚保管',
        writableBySkill: true,
      },
    ],
  },
  routing: {
    genreDim: [
      {
        value: 'suspense_revenge',
        label: '强反转悬疑 / 都市逆袭',
        scalePacingTendency: '竖屏紧构图（MCU/CU 占比 ≥60%），每 2.5–4s 切镜推进信息',
      },
      {
        value: 'urban_romance',
        label: '高张力情感短剧',
        scalePacingTendency: '近景眼神特写与浅景深双人框，3–5s 节奏强调情绪反打',
      },
    ],
    emotionDim: [
      {
        value: 'high_stakes',
        label: '高压冲突 · 步步紧逼',
        lightingTendency: '明暗反差鲜明（光比 5:1），人物面部眼神光清晰确保小屏可读性',
      },
      {
        value: 'glossy_drama',
        label: '精致都市 · 情绪浓烈',
        lightingTendency: '干净轮廓光分离背景与主体，高识别度冷暖配色',
      },
    ],
    formatDim: [
      {
        value: 'vertical_9_16',
        label: '移动端竖屏原生（9:16）',
        cameraTendency: '中近景居中主体构图，预留底部 18% 字幕与交互安全区',
      },
    ],
    constraintDim: [
      {
        value: 'mobile_safe_frame',
        label: '竖屏小屏高可读性约束',
        vetoConstraint: '全局否决过远极小人物构图，确保核心动作与道具占据竖屏视觉中心',
      },
      {
        value: 'cliffhanger_required',
        label: '每集必须有显式集末卡点',
        vetoConstraint: '每集未填写集末卡点悬念不得判定杀青',
      },
    ],
  },
  budget: {
    calibratedMaxDurationSec: 90,
    recommendedScenesMin: 2,
    recommendedScenesMax: 4,
    maxShotsPerMinuteDialogue: 18,
    maxShotsPerMinuteAction: 24,
    durationDeviationWarnPct: 110,
    durationDeviationCriticalPct: 120,
    negativeConstraintMaxCount: 5,
    defaultClipMaxSec: 6,
  },
  qaRules: [
    ...DRAMA_CARTRIDGE.qaRules.filter((r) => r.id !== 'drama-imagery-required'),
    {
      id: 'short-drama-opening-hook',
      category: '竖屏短剧前3秒钩子',
      severity: 'critical',
      title: '本集缺少「前 3 秒强留存开场钩子」声明',
      description: '竖屏短剧包要求每集明确黄金前 3 秒视觉冲突。',
      checkType: 'required_extension_field',
      targetFieldKey: 'openingHook3s',
      targetFieldLevel: 'episode',
    },
    {
      id: 'short-drama-cliffhanger',
      category: '竖屏短剧集末卡点',
      severity: 'critical',
      title: '本集缺少「集末卡点悬念」声明',
      description: '竖屏短剧包要求每集结尾具备驱动下集点击的强卡点。',
      checkType: 'required_extension_field',
      targetFieldKey: 'episodeCliffhanger',
      targetFieldLevel: 'episode',
    },
  ],
  experts: DRAMA_CARTRIDGE.experts.map((expert) => ({
    ...expert,
    version: '1.3.0-sd',
    writableFields:
      expert.id === 'director'
        ? [
            ...expert.writableFields,
            'episode.typeExtensions.openingHook3s',
            'episode.typeExtensions.episodeCliffhanger',
          ]
        : expert.writableFields,
    redline:
      expert.id === 'director'
        ? '【红线·机器锁定】1. 允许围绕高冲突核心主题做减法、强钩子重排与新造不可逆标志意象，但每处相对种子的增删须登记指向主题的理由；禁止脱离主题注水与杜撰未给定履历。2. 严禁修改项目/场/镜 ID、顺序、锁定状态或绕过人工定调与编剧定版门。'
        : expert.redline,
    method:
      expert.id === 'director'
        ? '【编剧口味·竖屏强冲突派】围绕单一核心冲突做高密度减法，保留“前 3 秒抛强冲突 → 每 15 秒小反转 → 集末强卡点”结构；只选一套不可逆物理意象贯穿全剧，对前史做刻意留白不作回忆注水；为每位主角设定高频习惯动作与外化反差表演基线，并将结尾不可逆状态精准写入下集场记单。'
        : expert.id === 'shot'
        ? '竖屏 9:16 原生构图：MCU/CU 占比 ≥60%，每 2.5–4s 切镜但保持相邻镜至少改变 2 项语言维度；带台词镜遵循“嘴说词、眼演戏”AU 分工（唇颌让位口型，眉眼演潜台词），亚洲角色禁用“抿嘴”，非说话人锁定嘴唇静止，底部预留 18% 字幕安全区。'
        : expert.method,
  })),
  assetGranularity: {
    standaloneRule:
      '竖屏短剧包粒度判据（A6）：仅跨集继承状态的主角/核心换装、独立取景场地与产生不可逆反转的标志物独立成资产；一次性消耗件与服装局部痕迹归入母资产 stateVariants 或 subParts。',
    standaloneExamples: ['主要角色（CHR）', '跨集换装（WRD）', '核心标志物（PRP）', '独立取景场地（LOC）'],
    subPartExamples: ['一次性背景道具', '衣物固定装饰/拉链', '不可独立移动的街头陈设'],
    maxStandaloneProps: 5,
  },
  allowAdjacentSameScale: false,
  clicheImageryBlacklist: [...(DRAMA_CARTRIDGE.clicheImageryBlacklist ?? [])],
  soul: {
    extendsSoulIds: ['physical_cinema'],
    workflowModules: {
      enablePrepGate: false,
      enableMemoryLedger: true,
      enableMultiEpisode: true,
      enableSceneBreakdown: true,
    },
    directorPrompts: {
      prep: '【编剧口味·竖屏强冲突派】专攻 9:16 竖屏强爽点连载短剧：以高密度删繁就简改写种子，确立单一不可逆标志物意象体系、一处刻意不解释的前史留白，以及高外化反差的人物无用细节与表演基线；服装、随身道具与不可逆痕迹（伤痕/湿衣/破损）具备跨集版本化高辨识度；严禁年龄风控词。',
      scenes: '每集控制在 2–4 场，第一场前 3 秒直接丢出高张力冲突钩子（openingHook3s），最后一场结尾定格强悬念卡点（episodeCliffhanger）；每场明确 GEO 固定地标、180° 轴线与跨集交接末态。',
      shots: '竖屏紧构图（29°/18° 离散 FOV 为主力，MCU/CU ≥60%），每 2.5–4 秒切镜推进信息且避免连续同景别；对白用言前/言中/言后三拍与断奏短句（4s 镜尽量给足信息或用音效占满沉默窗口防喃喃），未开口人写清嘴唇闭合静止，底部预留字幕安全区。',
      promptPolish: '确保面部眼神光与 Eye Life 眼任务清晰可读，清除非台词引号、防御否定词与亚洲角色“抿嘴”描述。',
    },
    aestheticDna: {
      mediumStyle: '竖屏精品短剧实拍质感·人物面部眼神光清晰·高对比冷暖分离·移动端小屏高可读性',
      defaultAudioRule: '保留清晰贴耳的人声对白与强节奏物理拟音，关键反转瞬间留白停顿；无无关背景音乐干扰对白。',
      extraNegativeConstraints: [
        '禁止人物过小淹没在远景背景中，禁止底部字幕区遮挡核心动作',
        'characters looking at the camera（人物不看镜头）',
      ],
    },
    promptRecipe: {
      defaultProviderId: 'seedance_2_5',
      stylePrefix: '9:16 竖屏强戏剧冲突短剧',
      includeEpisodeExtensionKeys: ['openingHook3s', 'episodeCliffhanger'],
      enableClipTimelineGrouping: true,
    },
  },
};
