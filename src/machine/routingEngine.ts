import type {
  RoutingResolutionEntry,
  RoutingSheet,
  RoutingTags,
  SkillCartridge,
  ToneDirectionOption,
} from '../types/studio';

/**
 * Hardcoded Machine Routing Conflict Precedence (PRD v1.1 Section 3.7):
 * - Lighting listens to Emotion dimension
 * - Camera style listens to Format dimension
 * - Scale & Pacing listens to Genre dimension
 * - Constraint dimension holds absolute VETO over all dimensions
 */
export const ROUTING_PRECEDENCE = {
  lighting: 'emotionDim',
  cameraStyle: 'formatDim',
  scaleAndPacing: 'genreDim',
  veto: 'constraintDim',
} as const;

export function synthesizeRoutingSheet(
  tags: RoutingTags,
  cartridge: SkillCartridge
): RoutingSheet {
  const genreOpt =
    cartridge.routing.genreDim.find((g) => g.value === tags.genrePrimary) ??
    cartridge.routing.genreDim[0];
  const genreSecOpt = tags.genreSecondary
    ? cartridge.routing.genreDim.find((g) => g.value === tags.genreSecondary)
    : undefined;

  const emotionOpt =
    cartridge.routing.emotionDim.find((e) => e.value === tags.emotionPrimary) ??
    cartridge.routing.emotionDim[0];
  const emotionSecOpt = tags.emotionSecondary
    ? cartridge.routing.emotionDim.find((e) => e.value === tags.emotionSecondary)
    : undefined;

  const formatOpt =
    cartridge.routing.formatDim.find((f) => f.value === tags.formatPrimary) ??
    cartridge.routing.formatDim[0];

  const matchedConstraints = tags.constraintTags
    .map((cVal) => cartridge.routing.constraintDim.find((c) => c.value === cVal))
    .filter((c): c is NonNullable<typeof c> => Boolean(c));

  const activeVetoes = matchedConstraints
    .map((c) => c.vetoConstraint || c.label)
    .filter(Boolean);

  const lightingDirection = [
    emotionOpt?.lightingTendency || '遵循自然光源动机',
    emotionSecOpt?.lightingTendency ? `（辅助情绪融合：${emotionSecOpt.label}）` : '',
  ]
    .filter(Boolean)
    .join('');

  const cameraDirection = formatOpt?.cameraTendency || '标准可控定焦运镜';

  const scaleAndPacingDirection = [
    genreOpt?.scalePacingTendency || '均衡景别阶梯与自然节奏',
    genreSecOpt?.scalePacingTendency ? `（副题材调和：${genreSecOpt.label}）` : '',
  ]
    .filter(Boolean)
    .join('');

  const resolutions: RoutingResolutionEntry[] = [
    {
      dimension: 'lighting',
      ruleLabel: '光线听情绪维',
      winningSource: `情绪维主标签：${emotionOpt?.label ?? tags.emotionPrimary}`,
      resolvedValue: lightingDirection,
    },
    {
      dimension: 'cameraStyle',
      ruleLabel: '拍摄听形式维',
      winningSource: `形式维主标签：${formatOpt?.label ?? tags.formatPrimary}`,
      resolvedValue: cameraDirection,
    },
    {
      dimension: 'scaleAndPacing',
      ruleLabel: '景别与节奏听题材维',
      winningSource: `题材维主标签：${genreOpt?.label ?? tags.genrePrimary}`,
      resolvedValue: scaleAndPacingDirection,
    },
  ];

  if (activeVetoes.length > 0) {
    resolutions.push({
      dimension: 'veto',
      ruleLabel: '约束维一票否决（覆盖所有维度冲突）',
      winningSource: matchedConstraints.map((c) => c.label).join(' + '),
      resolvedValue: activeVetoes.join('；'),
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    tagsSnapshot: { ...tags },
    lightingDirection,
    cameraDirection,
    scaleAndPacingDirection,
    activeVetoes,
    resolutions,
  };
}

/**
 * Generates 3 deterministic Tone Direction proposals from RoutingSheet + Cartridge budget.
 * Strictly gives verifiable scene/shot counts; never fabricates currency cost numbers (PRD 5.1).
 */
export function buildToneProposalsFromRouting(
  routingSheet: RoutingSheet,
  cartridge: SkillCartridge,
  targetDurationSec: number
): ToneDirectionOption[] {
  const clampedSec = Math.max(15, targetDurationSec);
  const ratio = Math.min(1.2, clampedSec / Math.max(30, cartridge.budget.calibratedMaxDurationSec));
  const baseScenes = Math.max(
    cartridge.budget.recommendedScenesMin,
    Math.min(
      cartridge.budget.recommendedScenesMax,
      Math.round(
        cartridge.budget.recommendedScenesMin +
          ratio * (cartridge.budget.recommendedScenesMax - cartridge.budget.recommendedScenesMin)
      )
    )
  );
  const estDialogueShots = Math.max(
    4,
    Math.round((clampedSec / 60) * cartridge.budget.maxShotsPerMinuteDialogue * 0.75)
  );
  const estActionShots = Math.max(
    6,
    Math.round((clampedSec / 60) * cartridge.budget.maxShotsPerMinuteAction * 0.85)
  );

  return [
    {
      id: 'tone-canonical',
      title: '方案 A · 路由基准精准定调（推荐）',
      summary: `严格按《路由单》裁决执行：光线服从情绪维、拍摄服从形式维、节奏服从题材维，并全面遵守 ${routingSheet.activeVetoes.length} 项否决约束。`,
      lightingKey: routingSheet.lightingDirection,
      cameraKey: routingSheet.cameraDirection,
      pacingKey: routingSheet.scaleAndPacingDirection,
      estimatedScenes: baseScenes,
      estimatedShots: Math.round((estDialogueShots + estActionShots) / 2),
    },
    {
      id: 'tone-restrained',
      title: '方案 B · 克制凝练长镜方案',
      summary: '降低切镜频率以提升单镜稳定度与画面连贯性，减少多机位切换引发的资产漂移风险。',
      lightingKey: `${routingSheet.lightingDirection}（收敛局部高光变化）`,
      cameraKey: `${routingSheet.cameraDirection}（以定机与匀速缓推为主）`,
      pacingKey: '长呼吸镜头节奏，减少镜头总数以保障单镜质量',
      estimatedScenes: Math.max(2, baseScenes - 1),
      estimatedShots: estDialogueShots,
    },
    {
      id: 'tone-kinetic',
      title: '方案 C · 高密张力切镜方案',
      summary: '提高局部细节特写与动作切点密度，强化紧迫感与视觉冲击力（接近卡带镜头密度上限）。',
      lightingKey: `${routingSheet.lightingDirection}（拉大明暗反差层次）`,
      cameraKey: `${routingSheet.cameraDirection}（增加贴身跟拍与特写切入）`,
      pacingKey: '高密度短镜推进，强化视觉钩子与转折冲击',
      estimatedScenes: Math.min(cartridge.budget.recommendedScenesMax, baseScenes + 1),
      estimatedShots: estActionShots,
    },
  ];
}
