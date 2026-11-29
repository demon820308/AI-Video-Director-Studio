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
    version: '1.0.0-sd',
    writableFields:
      expert.id === 'director'
        ? [
            ...expert.writableFields,
            'episode.typeExtensions.openingHook3s',
            'episode.typeExtensions.episodeCliffhanger',
          ]
        : expert.writableFields,
    method:
      expert.id === 'director'
        ? '遵循竖屏短剧“前 3 秒抛强冲突 → 每 15 秒小反转 → 集末强卡点”结构，并确保每集结尾的服装/道具/伤妆事实精准写入下集场记单。'
        : expert.method,
  })),
};
