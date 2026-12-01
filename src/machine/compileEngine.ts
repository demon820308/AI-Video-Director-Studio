import type {
  Asset,
  ClicheBlacklistEntry,
  DiscreteFovDeg,
  Episode,
  GlobalCraftLocks,
  MockGenerationJob,
  PerformanceBeat,
  Project,
  PromptVersion,
  ProviderAdapterConfig,
  Shot,
  ShotScale,
  SkillCartridge,
} from '../types/studio';
import { resolveCartridgeSoul } from '../packages/baseSouls';
import { getEffectiveAssetVisualDescription } from './assetVisionEngine';

export interface CompiledPromptOutput {
  masterPrompt: string;
  negativeConstraints: string;
  negativeItems: string[];
  continuityConstraints: string;
  sourceHash: string;
}

export interface ClipDeliveryGroup {
  groupId: string;
  sceneId: string;
  shotIds: string[];
  shotCodes: string[];
  totalDurationSec: number;
  reason: string;
}

export interface ProviderPromptAdaptation {
  providerId: string;
  providerName: string;
  adaptedPrompt: string;
  adaptedNegative: string;
  /** Optional Chinese director-facing mirror for side-by-side comparison UI */
  chinesePrompt?: string;
  parameters: Record<string, string | number | boolean>;
  warnings: string[];
}

export interface VideoProviderAdapter {
  config: ProviderAdapterConfig;
  adaptPrompt: (input: {
    project: Project;
    shot: Shot;
    promptVersion: PromptVersion;
    cartridge?: SkillCartridge | null;
  }) => ProviderPromptAdaptation;
}

/**
 * Deterministic FNV-1a 32-bit hash for prompt staleness detection (PRD 3.5).
 */
export function computeDeterministicHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `H${(hash >>> 0).toString(16).padStart(8, '0').toUpperCase()}`;
}

export function getActivePromptVersion(shot: Shot): PromptVersion | undefined {
  return (
    shot.promptVersions.find((v) => v.version === shot.activePromptVersion) ??
    shot.promptVersions[shot.promptVersions.length - 1]
  );
}

export function isCharacterTurnaroundAssetType(type: string): boolean {
  return type === 'character' || type === 'wardrobe';
}

const CHARACTER_TURNAROUND_SPEC =
  '一整张 16:9 宽幅真人棚拍定妆设定板，同一人物形象横向三格等距排布在同一面完整连续的平直中性灰（#8a8a8a）幕布前，柔和定向侧光塑造服装面料纹理。最左侧为平视正脸近景证件式肖像，头部端正、正对镜头、头发静止对称、神情中性，作为全图唯一清晰可读的人脸；居中为约 3/4 高度的隐形穿着者正面全身像（服装电商幽灵模特拍法），肩部上方留出大片空白中性灰背景，双臂衣袖自然垂于身侧，衣物撑起自然肩宽与人体廓形，衣领顶部为中空闭合环形领口且内侧带柔和阴影，完整呈现从领口到裤装鞋履的全身穿搭；最右侧为从头到脚的背面全身直立像，背对镜头保留头部以完整展示背面发型与从肩背到鞋履的全身服装；全图纯正向写实棚拍质感';

export function synthesizeAssetImagePrompt(
  project: Project,
  asset: Pick<Asset, 'name' | 'type' | 'summary' | 'attributes'>
): string {
  const attrText = Object.entries(asset.attributes ?? {})
    .filter(([, val]) => Boolean(val?.trim()))
    .map(([k, v]) => `${k}：${v.trim().replace(/[。；;，,]+$/, '')}`)
    .join('，');
  const cleanSummary = (asset.summary || '').trim().replace(/[。；;，,]+$/, '');

  const framingByType: Record<Asset['type'], string> = {
    character: CHARACTER_TURNAROUND_SPEC,
    location:
      '空镜环境概念设定图，无人无角色入镜，广角透视交代空间纵深与固定地标，自然真实光影，无文字水印',
    prop:
      '关键道具静物特写设定图，纯浅灰工作台背景，微距细节清晰交代材质、磨损与结构，无手部遮挡，无文字水印',
    wardrobe: CHARACTER_TURNAROUND_SPEC,
    visual_ref:
      '电影级视觉参考概念帧，突出光影对比、色温层次与质感，无文字水印',
  };

  if (isCharacterTurnaroundAssetType(asset.type)) {
    const visualDetails = attrText || cleanSummary;
    const roleLabel = asset.type === 'wardrobe' ? '人物换装造型' : '角色';
    return [
      framingByType[asset.type],
      visualDetails
        ? `${roleLabel}「${asset.name}」视觉与穿搭锚点：${visualDetails}`
        : `${roleLabel}「${asset.name}」`,
    ]
      .filter(Boolean)
      .join('；');
  }

  const styleText = (project.visualConstitution?.visualGrammar || '').trim();
  const tailSpec = [
    styleText ? `整体画风：${styleText}` : '',
    project.aspectRatio ? `画幅 ${project.aspectRatio}` : '',
  ]
    .filter(Boolean)
    .join('，');

  return [
    cleanSummary ? `${asset.name}：${cleanSummary}` : asset.name,
    attrText ? `细节特征：${attrText}` : '',
    `构图与规格：${framingByType[asset.type]}`,
    tailSpec,
  ]
    .filter(Boolean)
    .join('；');
}

export function getLinkedAssets(project: Project, shot: Shot): Asset[] {
  return (shot.linkedAssetIds ?? [])
    .map((id) => (project.assets ?? []).find((a) => a.id === id))
    .filter((a): a is Asset => Boolean(a));
}

/**
 * Single Source of Truth Deterministic Negative Constraint Derivation (PRD 3.5).
 * Strictly derived from structured shot fields + visual constitution + routing vetoes.
 * Bounded by cartridge negativeConstraintMaxCount; NEVER silently discards manualNegativeAdditions!
 */
export function deriveNegativeConstraints(
  project: Project,
  shot: Shot,
  cartridge: SkillCartridge | null
): { items: string[]; joined: string; truncatedCount: number } {
  const derived: string[] = [];

  if (shot.linkedAssetIds.length > 0) {
    derived.push('禁止已定版主体面部特征、轮廓比例与服装配色发生漂移');
  }
  if (shot.cameraMovement === '固定机位') {
    derived.push('禁止画面出现非预期镜头晃动或漂移');
  } else {
    derived.push('禁止超出单一运镜指令的突变跳帧或景别畸变');
  }
  if (/夜|雨|暗|低键/.test(`${shot.lighting} ${project.visualConstitution.colorScript}`)) {
    derived.push('禁止过曝日景强光与塑料磨皮质感');
  } else {
    derived.push('禁止过度锐化与人工塑料皮肤质感');
  }
  for (const veto of project.routingSheet.activeVetoes) {
    derived.push(`严格执行否决约束：${veto}`);
  }
  const soul = resolveCartridgeSoul(cartridge);
  for (const extraNeg of soul.aestheticDna.extraNegativeConstraints) {
    if (extraNeg.trim() && !derived.includes(extraNeg.trim())) {
      derived.push(extraNeg.trim());
    }
  }
  derived.push('禁止出现畸形肢体、错乱文字水印或闪烁伪影');

  const maxAllowed = cartridge?.budget.negativeConstraintMaxCount ?? 6;
  const boundedDerived = derived.slice(0, maxAllowed);
  const truncatedCount = Math.max(0, derived.length - boundedDerived.length);

  // Never silently discard user manual negative additions!
  const manualParts = (shot.manualNegativeAdditions || '')
    .split(/[；;。\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const allItems = [...boundedDerived, ...manualParts];
  return {
    items: allItems,
    joined: allItems.join('；'),
    truncatedCount,
  };
}

export const DISCRETE_FOV_DEGREES = [84, 63, 47, 29, 18, 12] as const;

export const SHOT_SCALE_TO_FOV: Record<ShotScale, DiscreteFovDeg> = {
  EWS: 84,
  WS: 63,
  MS: 47,
  MCU: 29,
  CU: 18,
  ECU: 12,
};

const VALID_FOV_SET = new Set<number>(DISCRETE_FOV_DEGREES);
const ALLOWED_FOV_BY_SCALE: Record<ShotScale, DiscreteFovDeg[]> = {
  EWS: [84],
  WS: [84, 63],
  MS: [63, 47],
  MCU: [47, 29],
  CU: [29, 18],
  ECU: [18, 12],
};

export function resolveShotFovDeg(shot: Pick<Shot, 'shotScale' | 'fovDeg'>): DiscreteFovDeg {
  if (typeof shot.fovDeg === 'number' && VALID_FOV_SET.has(shot.fovDeg)) {
    return shot.fovDeg as DiscreteFovDeg;
  }
  return SHOT_SCALE_TO_FOV[shot.shotScale] ?? 47;
}

export function resolveShotOrderIndex(
  project: Project,
  episode: Episode | undefined,
  shot: Shot
): number {
  const ep = episode ?? (project.episodes ?? []).find((e) => e.shots.some((s) => s.id === shot.id));
  if (!ep) return Math.max(1, shot.order || 1);
  const sorted = [...ep.shots].sort((a, b) => a.order - b.order);
  const idx = sorted.findIndex((s) => s.id === shot.id);
  return idx >= 0 ? idx + 1 : Math.max(1, shot.order || 1);
}

// ---------- Batch 3 P2/P3 Performance Craft & D2/D3/D4 Deterministic Rules ----------

const ABSTRACT_EMOTION_TOKENS = [
  '悲伤',
  '哀伤',
  '伤心',
  '难过',
  '克制',
  '紧张',
  '焦虑',
  '犹豫',
  '愤怒',
  '暴怒',
  '平静',
  '冷静',
  '惊愕',
  '震惊',
  '恐惧',
  '害怕',
  '慌张',
  '冷漠',
  '痛苦',
  '绝望',
  '期待',
  '怀疑',
  '欣慰',
  '委屈',
  '无奈',
  '沉重',
  '疲惫',
  '专注',
  '警觉',
  '戒备',
  '笃定',
  '沉静',
  '凌厉',
  '果断',
  '稳定',
  '悬疑',
  '压迫',
  '决绝',
  '自然',
  'sad',
  'sadness',
  'restrained',
  'restraint',
  'tense',
  'tension',
  'nervous',
  'calm',
  'angry',
  'anger',
  'hesitant',
  'anxious',
  'anxiety',
  'sorrow',
  'melancholy',
  'stoic',
  'dramatic',
];

const ABSTRACT_EMOTION_CN_REGEX =
  /(?:悲伤|哀伤|伤心|难过|克制|紧张|焦虑|犹豫|愤怒|暴怒|平静|冷静|惊愕|震惊|恐惧|害怕|慌张|冷漠|痛苦|绝望|期待|怀疑|欣慰|委屈|无奈|沉重|疲惫|专注|警觉|戒备|笃定|沉静|凌厉|果断|悬疑|压迫|决绝)/;
const ABSTRACT_EMOTION_EN_REGEX =
  /\b(sad|sadness|restrained|restraint|tense|tension|nervous|nervousness|calm|calmly|angry|anger|hesitant|hesitation|anxious|anxiety|sorrow|melancholy|stoic|shocked|desperate)\b/i;

const MUSCLE_BODY_REGEX =
  /指节|手指|拇指|食指|中指|手掌|手背|手腕|手|前臂|肩|颈|喉结|喉|吞咽|咬肌|下颌|下巴|牙|眉|唇|嘴角|嘴唇|脸颊|额|脊背|背|胸口|胸|脚|脚步|迈步|站起|坐|俯身|前倾|侧身|转头|仰头|低头|抬|按|握|抓|捏|敲|摩挲|推|拉|拨|停|顿|僵|颤|收紧|垂落|松开|finger|hand|thumb|knuckle|wrist|shoulder|neck|throat|swallow|jaw|chin|brow|lip|mouth|chest|back|foot|step|grip|press|tap|freeze|stiffen|lean|turn/i;
const BREATH_REGEX =
  /呼吸|吸气|呼气|屏息|屏气|喘|气声|换气|胸腔|吐气|叹气|气息|breath|breathing|inhale|exhale|sigh|pant/i;
const EYE_TASK_REGEX =
  /视线|目光|眼|瞳孔|注视|盯|瞥|凝视|望向|看|垂眸|抬眸|眨|眼睑|余光|gaze|eye|eyeline|glance|blink|stare|look/i;

export const VAGUE_CAMERA_BUZZWORD_REGEX =
  /(?:电影感|电影级|大片感|史诗感|氛围感拉满|高级质感|大师级运镜|高端摄影机|专业摄影机|专业电影机|ARRI\s*Alexa|RED\s*(?:V-Raptor|Komodo)|Sony\s*Venice|cinematic(?:\s+(?:look|feel|shot|quality))?|8K\s*UHD|4K\s*RAW|ultra[\s-]*realistic|masterpiece)/i;
export const COMPOUND_CAMERA_MOVE_REGEX =
  /(?:边推边摇|边摇边推|边推边拉|推轨兼横摇|推拉结合|先推后摇|先摇后拉|先俯拍再拉远|复合运镜|环绕兼推|push[\s-]*in\s+and\s+pan|pan\s+while\s+(?:pushing|tilting|dolly)|dolly\s+and\s+tilt|zoom\s+and\s+pan)/i;

const NON_CHAR_SHOT_REGEX = /(?:无人物|纯物象|纯道具特写|空镜|no\s+character|no\s+person|empty\s+room)/i;
const MUSIC_DRIFT_REGEX =
  /(?:配乐|背景音乐|BGM|低鸣|弦乐|钢琴曲|大提琴|合成器长音|交响|鼓点|旋律|score|soundtrack|bgm|background\s+music|low\s+drone|synth\s+pad|strings)/i;
const MUSIC_NEGATION_REGEX =
  /(?:无配乐|无背景音乐|无\s*BGM|禁用配乐|零配乐|no\s+music|no\s+score|non_diegetic_music:\s*N\/A)/i;

export function formatPerformanceFromBeat(beat: PerformanceBeat): string {
  return [
    `动作链：${beat.actionChain.trim()}`,
    `眼任务：${beat.eyeTask.trim()}`,
    `呼吸：${beat.breath.trim()}`,
  ].join('；');
}

export function isCharacterShot(project: Project, shot: Shot): boolean {
  const linked = getLinkedAssets(project, shot);
  if (linked.some((a) => a.type === 'character' || a.type === 'wardrobe')) {
    return true;
  }
  const combined = `${shot.performance} ${shot.performanceBeat?.actionChain ?? ''} ${shot.composition} ${shot.subjectPlacement}`;
  if (NON_CHAR_SHOT_REGEX.test(combined)) {
    return false;
  }
  return (project.characterProfiles ?? []).some(
    (cp) => cp.name.trim() && `${shot.action} ${shot.performance} ${shot.title}`.includes(cp.name.trim())
  );
}

export function isPureAdjectivePerformance(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (NON_CHAR_SHOT_REGEX.test(trimmed)) return false;

  let stripped = trimmed.replace(
    /(?:保持|维持|显得|透出|略带|带有|充满|十分|非常|极其|有些|神情|表情|态度|情绪|内心|状态|中|地|的|[、，,。；;与和及而\s])+/g,
    ' '
  );
  for (const tok of ABSTRACT_EMOTION_TOKENS) {
    stripped = stripped.split(tok).join(' ');
  }
  const residual = stripped.replace(/\s+/g, '');
  if (residual.length <= 1) return true;

  const hasPhysicalCue =
    MUSCLE_BODY_REGEX.test(trimmed) || BREATH_REGEX.test(trimmed) || EYE_TASK_REGEX.test(trimmed);
  return !hasPhysicalCue && (ABSTRACT_EMOTION_CN_REGEX.test(trimmed) || ABSTRACT_EMOTION_EN_REGEX.test(trimmed));
}

export function detectUnexpandedAbstractEmotionInText(text: string): string | null {
  const stripped = text
    .replace(/<d>[\s\S]*?<\/d>/g, '')
    .replace(/["“「『][^"”」』]*["”」』]/g, '');
  const cn = stripped.match(ABSTRACT_EMOTION_CN_REGEX);
  if (cn) return cn[0];
  const en = stripped.match(ABSTRACT_EMOTION_EN_REGEX);
  if (en) return en[0];
  return null;
}

export interface PerformanceCraftViolation {
  code:
    | 'p2_pure_adjective'
    | 'p3_missing_three_piece'
    | 'p3_abstract_emotion_leak'
    | 'p3_missing_p1_traceability';
  message: string;
}

export function validateShotPerformanceCraft(
  project: Project,
  shot: Shot
): PerformanceCraftViolation[] {
  const violations: PerformanceCraftViolation[] = [];
  const charShot = isCharacterShot(project, shot);
  const beat = shot.performanceBeat;
  const beatCoreText = beat
    ? `${beat.actionChain} ${beat.eyeTask} ${beat.breath}`.trim()
    : '';
  const combinedPerf = `${beatCoreText} ${shot.performance}`.trim();

  if (!charShot) {
    if (!combinedPerf) {
      violations.push({
        code: 'p2_pure_adjective',
        message: `镜头 ${shot.code} 表演说明为空；非人物镜须明确写清「纯物象/无人物」调度或物理状态。`,
      });
    }
    return violations;
  }

  // P2: No standalone pure adjective in performance or structured beat subfields
  const beatPureAdj =
    beat &&
    (isPureAdjectivePerformance(beat.actionChain) ||
      !beat.eyeTask?.trim() ||
      !beat.breath?.trim());
  if (isPureAdjectivePerformance(shot.performance) && !beatCoreText) {
    violations.push({
      code: 'p2_pure_adjective',
      message: `P2 拦截：镜头 ${shot.code} 表演字段「${shot.performance || '空'}」为纯形容词或空值，禁止单独充当表演；须先定结构化表演节拍（动作链+眼任务+呼吸）再推导景别运镜。`,
    });
  } else if (beat && beatPureAdj) {
    violations.push({
      code: 'p2_pure_adjective',
      message: `P2 拦截：镜头 ${shot.code} 的 performanceBeat 存在纯形容词或缺失动作链/眼任务/呼吸。`,
    });
  }

  // P3: Three-piece expansion (muscle/body + breath + eyeline) & zero raw abstract emotions
  const missingPieces: string[] = [];
  if (!MUSCLE_BODY_REGEX.test(`${beat?.actionChain ?? ''} ${shot.performance}`)) {
    missingPieces.push('肌肉/肢体动作');
  }
  if (!BREATH_REGEX.test(`${beat?.breath ?? ''} ${shot.performance}`)) {
    missingPieces.push('呼吸节律');
  }
  if (!EYE_TASK_REGEX.test(`${beat?.eyeTask ?? ''} ${shot.performance}`)) {
    missingPieces.push('视线/眼任务');
  }
  if (missingPieces.length > 0) {
    violations.push({
      code: 'p3_missing_three_piece',
      message: `P3 拦截：镜头 ${shot.code} 表演未展开为肌肉/呼吸/视线三件套（缺：${missingPieces.join('、')}），请回拆镜层补齐，禁止在编译层现编。`,
    });
  }

  const leakSource = beat ? `${beat.actionChain} ${beat.eyeTask} ${beat.breath}` : shot.performance;
  const emotionLeak = detectUnexpandedAbstractEmotionInText(leakSource);
  if (emotionLeak) {
    violations.push({
      code: 'p3_abstract_emotion_leak',
      message: `P3 拦截：镜头 ${shot.code} 表演正文含未转译抽象情绪词「${emotionLeak}」，禁止直达成词，请改写为肌肉/呼吸/视线动作。`,
    });
  }

  // P3 -> P1 traceability to CharacterProfile.performanceBaseline
  const linkedChars = getLinkedAssets(project, shot).filter(
    (a) => a.type === 'character' || a.type === 'wardrobe'
  );
  for (const chAsset of linkedChars) {
    const profile = (project.characterProfiles ?? []).find(
      (cp) =>
        cp.linkedAssetId === chAsset.id ||
        chAsset.name.includes(cp.name) ||
        cp.name.includes(chAsset.name)
    );
    const pb = profile?.performanceBaseline;
    if (!profile || !pb) continue;
    const refOk = Boolean(
      beat?.baselineSourceRef?.trim() &&
        (beat.baselineSourceRef.includes(profile.name) ||
          beat.baselineSourceRef.includes(profile.id) ||
          beat.baselineSourceRef.length >= 4)
    );
    const baselineBlob = `${pb.rhythm} ${pb.voiceTexture} ${pb.habitualAction} ${pb.emotionExternalization}`;
    const tokens = baselineBlob
      .split(/[\s，,。；;、/：:（）()]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2);
    const shotCorpus = `${combinedPerf} ${shot.action} ${shot.dialogue ?? ''} ${shot.continuityNotes}`;
    const hasTokenOverlap = tokens.some((tok) => {
      if (shotCorpus.includes(tok)) return true;
      for (let i = 0; i <= tok.length - 2; i += 1) {
        const sub = tok.slice(i, i + 2);
        if (!['时候', '动作', '情绪', '方式', '节奏', '习惯', '自己', '对方', '没有', '更加'].includes(sub) && shotCorpus.includes(sub)) {
          return true;
        }
      }
      return false;
    });
    if (!refOk && !hasTokenOverlap) {
      violations.push({
        code: 'p3_missing_p1_traceability',
        message: `P3/P1 拦截：镜头 ${shot.code} 对角色「${profile.name}」的表演未溯源至筹备期 P1 表演基线（请在 performanceBeat.baselineSourceRef 标注或体现其节奏/习惯动作/情绪外化基线）。`,
      });
    }
  }

  return violations;
}

export function extractKelvinTokens(text: string): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(/\b(\d{3,4})\s*K\b/gi)) {
    const token = `${m[1]}K`;
    if (!found.includes(token)) found.push(token);
  }
  return found;
}

export function resolveGlobalCraftLocks(
  project: Project,
  episode?: Episode,
  cartridge?: SkillCartridge | null
): GlobalCraftLocks {
  if (episode?.structureLock?.locked && episode.structureLock.lockedCraftLocks) {
    return episode.structureLock.lockedCraftLocks;
  }
  if (project.visualConstitution?.globalLocks) {
    return project.visualConstitution.globalLocks;
  }
  const soul = resolveCartridgeSoul(cartridge ?? project.pinnedCartridgeSnapshot);
  const audioRule = soul.aestheticDna.defaultAudioRule || '';
  const musicPolicy = /无配乐|无背景音乐|无\s*BGM|N\/A/i.test(audioRule) ? 'none_na' : 'arc_locked';
  const colorTempQuota = extractKelvinTokens(project.visualConstitution?.colorTempSpec || '');
  return {
    musicPolicy,
    musicDefaultCue: 'N/A',
    lightingBaseline:
      project.visualConstitution?.lightingRules?.trim() ||
      project.routingSheet?.lightingDirection?.trim() ||
      '物理实景光源',
    colorTempQuota,
  };
}

export function resolveShotMusicCue(locks: GlobalCraftLocks, sceneId: string): string {
  if (locks.musicPolicy === 'none_na') {
    return locks.musicDefaultCue?.trim() || 'N/A';
  }
  const matched = locks.musicArcRules?.find((r) => r.sceneId === sceneId);
  if (matched?.musicCue?.trim()) return matched.musicCue.trim();
  return locks.musicDefaultCue?.trim() || 'N/A';
}

export interface GlobalLockViolation {
  kind: 'music_drift' | 'colortemp_drift' | 'lighting_drift';
  message: string;
}

export function validateGlobalCraftLocks(
  project: Project,
  episode: Episode | undefined,
  shot: Shot,
  cartridge?: SkillCartridge | null
): GlobalLockViolation[] {
  const violations: GlobalLockViolation[] = [];
  const locks = resolveGlobalCraftLocks(project, episode, cartridge);
  const expectedMusicCue = resolveShotMusicCue(locks, shot.sceneId);
  const scene = episode?.scenes.find((s) => s.id === shot.sceneId);

  // 1. Music strategy drift
  const audioCheckText = [shot.audioNotes ?? '', shot.editTransition ?? ''].join(' ');
  const cleanedAudio = audioCheckText.replace(
    /(?:无配乐|无背景音乐|无\s*BGM|禁用配乐|零配乐|no\s+music|no\s+score)/gi,
    ''
  );
  const activePv = getActivePromptVersion(shot);
  const h3Text = activePv?.providerPromptsEn?.minimax_h3?.prompt ?? '';
  const h3MusicMatch = h3Text.match(/^non_diegetic_music:\s*(.+)$/im);

  if (expectedMusicCue.toUpperCase() === 'N/A') {
    if (MUSIC_DRIFT_REGEX.test(cleanedAudio) && !MUSIC_NEGATION_REGEX.test(cleanedAudio)) {
      violations.push({
        kind: 'music_drift',
        message: `D2 锁定表拦截：镜头 ${shot.code} 擅自引入锁定表外配乐/低鸣（全局锁定音乐策略为「${expectedMusicCue}」）。`,
      });
    } else if (h3MusicMatch && h3MusicMatch[1].trim().toUpperCase() !== 'N/A') {
      violations.push({
        kind: 'music_drift',
        message: `D2 锁定表拦截：镜头 ${shot.code} H3 non_diegetic_music 写为「${h3MusicMatch[1].trim()}」，违背全局锁定「N/A」。`,
      });
    }
  } else if (h3MusicMatch) {
    const val = h3MusicMatch[1].trim();
    if (val.toUpperCase() === 'N/A' || !val.toLowerCase().includes(expectedMusicCue.toLowerCase())) {
      violations.push({
        kind: 'music_drift',
        message: `D2 锁定表拦截：镜头 ${shot.code} H3 non_diegetic_music「${val}」与结构层锁定弧线「${expectedMusicCue}」不一致。`,
      });
    }
  }

  // 2. Color temperature quota drift
  if (locks.colorTempQuota.length > 0) {
    const allowedSet = new Set(locks.colorTempQuota.map((k) => k.toUpperCase()));
    const kelvinsFound = extractKelvinTokens(
      `${shot.lighting} ${shot.colorPalette} ${shot.visualStyle} ${h3Text}`
    );
    const drifted = kelvinsFound.filter((k) => !allowedSet.has(k.toUpperCase()));
    if (drifted.length > 0) {
      violations.push({
        kind: 'colortemp_drift',
        message: `D2 锁定表拦截：镜头 ${shot.code} 出现配额外漂移色温「${drifted.join('、')}」（全局允许配额：${locks.colorTempQuota.join(' / ')}）。`,
      });
    }
  }

  // 3. Lighting baseline drift
  const baseline = locks.lightingBaseline || '';
  const baselineAllowsStudioOrNeon = /棚拍|柔光箱|霓虹|舞台|日光|晴朗/.test(baseline);
  if (!baselineAllowsStudioOrNeon && !scene?.declaredVariation?.trim()) {
    const badLighting = shot.lighting.match(
      /(?:棚拍均匀平光|棚拍柔光箱|赛博霓虹|荧光紫|舞台追光|烈日直射|正午强光)/
    );
    if (badLighting) {
      violations.push({
        kind: 'lighting_drift',
        message: `D2 锁定表拦截：镜头 ${shot.code} 光位「${badLighting[0]}」偏离全局光位基线（${baseline}）且所属场次未声明变奏。`,
      });
    }
  }

  return violations;
}

export function resolveCartridgeClicheBlacklist(
  cartridge?: SkillCartridge | null,
  project?: Project
): ClicheBlacklistEntry[] {
  return (
    cartridge?.clicheImageryBlacklist ??
    project?.pinnedCartridgeSnapshot?.clicheImageryBlacklist ??
    []
  );
}

export interface ClicheImageryHit {
  entry: ClicheBlacklistEntry;
  matchedTerm: string;
  fieldLocation: string;
  imageryReplacementHint: string;
}

export function detectClicheImageryHits(
  project: Project,
  shot: Shot,
  cartridge?: SkillCartridge | null
): ClicheImageryHit[] {
  const blacklist = resolveCartridgeClicheBlacklist(cartridge, project);
  if (blacklist.length === 0) return [];

  const activePv = getActivePromptVersion(shot);
  const fieldsToScan: Array<[string, string]> = [
    ['title', shot.title],
    ['narrativePurpose', shot.narrativePurpose],
    ['action', shot.action],
    ['performance', shot.performance],
    ['performanceBeat', `${shot.performanceBeat?.actionChain ?? ''} ${shot.performanceBeat?.eyeTask ?? ''} ${shot.performanceBeat?.breath ?? ''}`],
    ['composition', shot.composition],
    ['inPoint', shot.inPoint],
    ['outPoint', shot.outPoint],
    ['audioNotes', shot.audioNotes ?? ''],
    ['continuityNotes', shot.continuityNotes],
    ['masterPrompt', activePv?.masterPrompt ?? ''],
    ['minimaxH3PromptEn', activePv?.providerPromptsEn?.minimax_h3?.prompt ?? ''],
  ];

  const motifs = (project.story?.imagerySystem?.coreMotifs ?? []).filter(Boolean);
  const imageryHint =
    motifs.length > 0
      ? `请以本片 imagerySystem「${project.story?.imagerySystem?.systemName ?? '已建立意象体系'}」的物理意象（${motifs.join(' / ')}）内部解决`
      : '请改用本片已确立的物理道具与声画意象解决';

  const hits: ClicheImageryHit[] = [];
  const seenIds = new Set<string>();

  for (const entry of blacklist) {
    const terms = [entry.term, ...(entry.aliases ?? [])].map((t) => t.trim()).filter(Boolean);
    for (const [loc, text] of fieldsToScan) {
      if (!text.trim()) continue;
      let matchedTerm = terms.find((t) => text.toLowerCase().includes(t.toLowerCase()));
      if (!matchedTerm && entry.id === 'cliche-heartbeat-sync') {
        const hbMatch = text.match(
          /(?:心跳.{0,10}(?:同频|重合|同步)|(?:同频|重合|同步).{0,10}心跳|heartbeat.{0,14}(?:sync|match|align|merge))/i
        );
        if (hbMatch) matchedTerm = hbMatch[0];
      }
      if (matchedTerm && !seenIds.has(entry.id)) {
        seenIds.add(entry.id);
        hits.push({
          entry,
          matchedTerm,
          fieldLocation: loc,
          imageryReplacementHint: `${entry.reason}（${imageryHint}）`,
        });
        break;
      }
    }
  }

  return hits;
}

export interface LensGrammarViolation {
  kind:
    | 'invalid_fov'
    | 'vague_equipment'
    | 'compound_movement'
    | 'adjacent_same_scale';
  message: string;
}

export function validateLensGrammar(
  shot: Shot,
  prevShotInScene?: Shot,
  cartridge?: SkillCartridge | null
): LensGrammarViolation[] {
  const violations: LensGrammarViolation[] = [];

  if (shot.fovDeg !== undefined) {
    if (!VALID_FOV_SET.has(shot.fovDeg)) {
      violations.push({
        kind: 'invalid_fov',
        message: `D4 拦截：镜头 ${shot.code} fovDeg=${shot.fovDeg}° 不在离散 FOV 档位（84°/63°/47°/29°/18°/12°）内。`,
      });
    } else {
      const allowed = ALLOWED_FOV_BY_SCALE[shot.shotScale];
      if (allowed && !allowed.includes(shot.fovDeg)) {
        violations.push({
          kind: 'invalid_fov',
          message: `D4 拦截：镜头 ${shot.code} 景别 ${shot.shotScale} 与 FOV ${shot.fovDeg}° 阶梯矛盾（允许：${allowed.map((d) => `${d}°`).join('/')}）。`,
        });
      }
    }
  }

  const lensText = `${shot.visualStyle} ${shot.cameraPosition} ${shot.cameraAngle} ${shot.composition}`;
  const buzzMatch = lensText.match(VAGUE_CAMERA_BUZZWORD_REGEX);
  if (buzzMatch) {
    violations.push({
      kind: 'vague_equipment',
      message: `D4 拦截：镜头 ${shot.code} 含有空泛器材/玄学形容词「${buzzMatch[0]}」，须改用离散 FOV 度数与物理机距。`,
    });
  }

  const moveText = `${shot.cameraPosition} ${shot.cameraAngle} ${shot.cameraMovement} ${shot.composition} ${shot.action} ${shot.visualStyle}`;
  const compoundMatch = moveText.match(COMPOUND_CAMERA_MOVE_REGEX);
  if (compoundMatch) {
    violations.push({
      kind: 'compound_movement',
      message: `D4 拦截：镜头 ${shot.code} 出现复合多运镜描述「${compoundMatch[0]}」，每镜仅允许单一核心运镜。`,
    });
  }

  if (!cartridge?.allowAdjacentSameScale && prevShotInScene) {
    if (prevShotInScene.shotScale === shot.shotScale) {
      violations.push({
        kind: 'adjacent_same_scale',
        message: `D4 拦截：镜头 ${shot.code} 与同场前镜 ${prevShotInScene.code} 出现非法连续同景别（${prevShotInScene.shotScale} → ${shot.shotScale}）。`,
      });
    }
  }

  return violations;
}

/**
 * Deterministic Master Prompt Compiler (PRD 3.5 + Batch 3 D1/D2/D4/P3).
 * Identical shot fields + linked assets + visual constitution => identical Master Prompt & sourceHash.
 */
export function compileShotPrompt(
  project: Project,
  episode: Episode,
  shot: Shot,
  cartridge: SkillCartridge | null
): CompiledPromptOutput {
  const scene = episode.scenes.find((s) => s.id === shot.sceneId);
  const assets = getLinkedAssets(project, shot);
  const soul = resolveCartridgeSoul(cartridge);
  const locks = resolveGlobalCraftLocks(project, episode, cartridge);
  const lockedMusicCue = resolveShotMusicCue(locks, shot.sceneId);
  const fovDeg = resolveShotFovDeg(shot);
  const shotOrder = resolveShotOrderIndex(project, episode, shot);

  const assetLines = assets.map((asset) => {
    const stateOverride =
      shot.assetStates?.[asset.id]?.trim() || shot.assetStates?.[asset.name]?.trim();
    const effective = getEffectiveAssetVisualDescription(asset, stateOverride);
    const detailText = effective.lines.slice(0, 4).join('，');
    return `${asset.name}（${asset.code}${effective.isFactGrounded ? ' · 事实表' : ''}，${detailText || asset.summary}）`;
  });

  // Pull cartridge-specified extension fields into the compiled prompt so each cartridge's soul shapes output
  const schemaLabelByKey = new Map(
    (cartridge?.schema.fields ?? []).map((f) => [f.key, f.label])
  );
  const soulDirectiveParts: string[] = [];
  for (const key of soul.promptRecipe.includeProjectExtensionKeys) {
    const val = project.typeExtensions?.[key]?.trim();
    if (val) soulDirectiveParts.push(`${schemaLabelByKey.get(key) ?? key}：${val}`);
  }
  for (const key of soul.promptRecipe.includeEpisodeExtensionKeys) {
    const val = episode.typeExtensions?.[key]?.trim();
    if (val) soulDirectiveParts.push(`${schemaLabelByKey.get(key) ?? key}：${val}`);
  }
  for (const key of soul.promptRecipe.includeShotExtensionKeys) {
    const val = shot.typeExtensions?.[key]?.trim();
    if (val) soulDirectiveParts.push(`${schemaLabelByKey.get(key) ?? key}：${val}`);
  }

  const audioParts = [
    shot.dialogue?.trim() ? `对白/口型：「${shot.dialogue.trim()}」` : '',
    shot.audioNotes?.trim() ? `声效设计：${shot.audioNotes.trim()}` : '',
    `非写实配乐锁定（D2）：${lockedMusicCue}`,
  ].filter(Boolean);

  // P2/P3: Compile performance strictly from physical beat / expanded fields without inventing or passing raw abstract emotion
  const performanceCompiledText = shot.performanceBeat
    ? `${formatPerformanceFromBeat(shot.performanceBeat)}${
        shot.performanceBeat.baselineSourceRef?.trim()
          ? `（P1基线溯源：${shot.performanceBeat.baselineSourceRef.trim()}）`
          : ''
      }`
    : shot.performance;

  const lensSpecStr = `${fovDeg}° 离散FOV · ${shot.shotScale}${
    shot.lensDistanceNote?.trim() ? `（${shot.lensDistanceNote.trim()}）` : ''
  }`;

  const parts = [
    soul.promptRecipe.stylePrefix ? `【风格锚点】${soul.promptRecipe.stylePrefix}。` : '',
    `【表演节拍与动作 · Shot ${shotOrder}】${performanceCompiledText}；画面动作：${shot.action}；视线方向：${shot.eyelineDirection}。`,
    `【景别与机位（由节拍推导）】${lensSpecStr}，${shot.cameraPosition}，${shot.cameraAngle}，单一运镜：${shot.cameraMovement}。`,
    `【场景与空间】${scene ? `${scene.title}（${scene.intExt} · ${scene.timeOfDay} · ${scene.weather}）` : '待绑定场景'}；空间关系：${shot.spatialRelation}；构图与主体位置：${shot.composition}，${shot.subjectPlacement}。`,
    `【声音与对白】${audioParts.join('；')}。`,
    soulDirectiveParts.length > 0 ? `【创作重点】${soulDirectiveParts.join('；')}。` : '',
    assetLines.length > 0 ? `【锁定视觉资产】${assetLines.join('；')}。` : '',
    `【光影与全局锁定表（D2）】光线：${shot.lighting}；光位基线：${locks.lightingBaseline}；色彩：${shot.colorPalette}；色温配额：${locks.colorTempQuota.join(' / ') || project.visualConstitution.colorTempSpec}；光比 ${project.visualConstitution.lightingRatio}；画幅：${project.aspectRatio}。`,
  ].filter(Boolean);

  const masterPrompt = parts.join('\n');
  const negativeDerived = deriveNegativeConstraints(project, shot, cartridge);

  const ledgerById = new Map((episode.stateLedger ?? []).map((e) => [e.id, e]));
  const resolvedLedgerNotes = (shot.stateLedgerRefs ?? [])
    .map((id) => ledgerById.get(id))
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
    .map((entry) => `[台账 ${entry.id}] ${entry.subjectLabel}: ${entry.currentState}`);

  const continuityConstraints = [
    `轴线约束：${shot.axisSide}，视线保持${shot.eyelineDirection}`,
    shot.continuityNotes ? `衔接事实：${shot.continuityNotes}` : '',
    resolvedLedgerNotes.length > 0 ? `状态线台账：${resolvedLedgerNotes.join('；')}` : '',
    project.visualConstitution.continuityRules
      ? `视觉宪法连续性：${project.visualConstitution.continuityRules}`
      : '',
  ]
    .filter(Boolean)
    .join('；');

  // Include ALL compiled inputs in sourceHash so any upstream mutation marks prompt stale
  const hashBasis = JSON.stringify({
    aspectRatio: project.aspectRatio,
    shotOrder,
    fovDeg,
    globalLocks: locks,
    activeVetoes: project.routingSheet.activeVetoes,
    cartridgeSoul: {
      stylePrefix: soul.promptRecipe.stylePrefix,
      mediumStyle: soul.aestheticDna.mediumStyle,
      soulDirectives: soulDirectiveParts,
    },
    vc: {
      lightingRatio: project.visualConstitution.lightingRatio,
      colorTempSpec: project.visualConstitution.colorTempSpec,
      colorScript: project.visualConstitution.colorScript,
      focalLengthSpec: project.visualConstitution.focalLengthSpec,
      continuityRules: project.visualConstitution.continuityRules,
    },
    scene: scene
      ? {
          title: scene.title,
          intExt: scene.intExt,
          timeOfDay: scene.timeOfDay,
          weather: scene.weather,
          spatialLayout: scene.spatialLayout ?? '',
          lightingNote: scene.lightingNote ?? '',
        }
      : null,
    shot: {
      durationSec: shot.durationSec,
      visualStyle: shot.visualStyle,
      inPoint: shot.inPoint ?? '',
      outPoint: shot.outPoint ?? '',
      shotScale: shot.shotScale,
      fovDeg,
      lensDistanceNote: shot.lensDistanceNote ?? '',
      cameraPosition: shot.cameraPosition,
      cameraAngle: shot.cameraAngle,
      cameraMovement: shot.cameraMovement,
      composition: shot.composition,
      subjectPlacement: shot.subjectPlacement,
      performanceBeat: shot.performanceBeat ?? null,
      action: shot.action,
      performance: shot.performance,
      emotion: shot.emotion,
      spatialRelation: shot.spatialRelation,
      axisSide: shot.axisSide,
      eyelineDirection: shot.eyelineDirection,
      lighting: shot.lighting,
      colorPalette: shot.colorPalette,
      continuityNotes: shot.continuityNotes,
      dialogue: shot.dialogue ?? '',
      audioNotes: shot.audioNotes ?? '',
      linkedAssetIds: shot.linkedAssetIds,
      assetStates: shot.assetStates ?? {},
      ...(resolvedLedgerNotes.length > 0 ? { stateLedgerNotes: resolvedLedgerNotes } : {}),
      manualNegativeAdditions: shot.manualNegativeAdditions ?? '',
    },
    assets: assets.map((a) => ({
      id: a.id,
      code: a.code,
      name: a.name,
      summary: a.summary,
      type: a.type,
      status: a.status,
      attributes: a.attributes,
      visualFacts: a.visualFacts ?? null,
      stateVariants: a.stateVariants ?? [],
      subParts: a.subParts ?? [],
    })),
  });

  return {
    masterPrompt,
    negativeConstraints: negativeDerived.joined,
    negativeItems: negativeDerived.items,
    continuityConstraints,
    sourceHash: computeDeterministicHash(hashBasis),
  };
}

export function isPromptStale(
  project: Project,
  episode: Episode,
  shot: Shot,
  cartridge: SkillCartridge | null
): { stale: boolean; currentHash: string; promptHash: string } {
  const compiled = compileShotPrompt(project, episode, shot, cartridge);
  const active = getActivePromptVersion(shot);
  const promptHash = active?.sourceHash || 'MISSING';
  return {
    stale: !active || promptHash !== compiled.sourceHash,
    currentHash: compiled.sourceHash,
    promptHash,
  };
}

/**
 * Deterministic CLIP Delivery Grouping Algorithm (PRD 3.5 Dual-Track Grouping).
 * Orthogonal to narrativeGroupId: packs consecutive shots in the same scene & axis
 * without exceeding cartridge/provider maxClipSec.
 */
export function computeClipDeliveryGroups(
  shots: Shot[],
  maxClipSec: number,
  episode?: Episode
): ClipDeliveryGroup[] {
  const sceneOrder = new Map((episode?.scenes ?? []).map((sc, idx) => [sc.id, sc.order ?? idx + 1]));
  const sorted = [...shots].sort((a, b) => {
    if (a.sceneId !== b.sceneId) {
      const oa = sceneOrder.get(a.sceneId);
      const ob = sceneOrder.get(b.sceneId);
      if (oa !== undefined && ob !== undefined && oa !== ob) return oa - ob;
      return a.sceneId.localeCompare(b.sceneId);
    }
    return a.order - b.order;
  });

  const groups: ClipDeliveryGroup[] = [];
  let current: ClipDeliveryGroup | null = null;
  let lastAxis = '';

  for (const shot of sorted) {
    const canMerge =
      current &&
      current.sceneId === shot.sceneId &&
      lastAxis === shot.axisSide &&
      current.totalDurationSec + shot.durationSec <= maxClipSec;

    if (canMerge && current) {
      current.shotIds.push(shot.id);
      current.shotCodes.push(shot.code);
      current.totalDurationSec += shot.durationSec;
    } else {
      current = {
        groupId: `CLIP-${String(groups.length + 1).padStart(2, '0')}`,
        sceneId: shot.sceneId,
        shotIds: [shot.id],
        shotCodes: [shot.code],
        totalDurationSec: shot.durationSec,
        reason: `同场景 ${shot.sceneId} · ${shot.axisSide} · 时长 ≤ ${maxClipSec}s 连续交付块`,
      };
      groups.push(current);
      lastAxis = shot.axisSide;
    }
  }

  return groups;
}

export interface PromptDiffLine {
  type: 'same' | 'added' | 'removed';
  text: string;
}

export function computePromptDiff(oldText: string, newText: string): PromptDiffLine[] {
  const oldLines = oldText.split('\n');
  const newLines = newText.split('\n');
  const result: PromptDiffLine[] = [];
  const maxLen = Math.max(oldLines.length, newLines.length);
  for (let i = 0; i < maxLen; i += 1) {
    const a = oldLines[i];
    const b = newLines[i];
    if (a === b && a !== undefined) {
      result.push({ type: 'same', text: a });
    } else {
      if (a !== undefined) result.push({ type: 'removed', text: a });
      if (b !== undefined) result.push({ type: 'added', text: b });
    }
  }
  return result;
}

// ---------- Strict Non-Silent Provider Adapter Registry (PRD 3.5) ----------

export const AGE_RISK_REGEX = /\b(boy|girl|child|young|teen|kid)\b|男孩|女孩|少年|少女|小孩|年轻/i;
export const DEFENSIVE_BODY_REGEX = /\b(never|no\s+\w+|not\s+\w+|exactly)\b|禁止|不要|避免/i;
export const HOMOGRAPH_RISK_REGEX = /\b(tearing|shoot|bolt|draw|snap)\b/i;
export const LIP_PRESS_REGEX = /抿嘴|双唇压成一线|\bAU\s*2[34]\b/i;
export const ILLUMINATION_VERB_REGEX = /照亮|打亮|映亮|洒在脸上|illuminates?|lights\s+up/i;
export const NON_DIALOGUE_QUOTE_REGEX = /["“「『][^"”」』]{2,}["”」』]/;

function mapCameraMovementToEn(movement: Shot['cameraMovement']): string {
  const map: Record<Shot['cameraMovement'], string> = {
    固定机位: 'Static Shot',
    缓慢推轨: 'Push In with small amplitude at slow speed',
    缓慢拉轨: 'Pull Out with small amplitude at slow speed',
    横摇: 'Pan horizontally at steady speed',
    纵摇: 'Tilt vertically at steady speed',
    手持跟拍: 'Handheld Tracking Shot with natural breathing motion',
    侧移跟拍: 'Truck Tracking Shot smoothly following subject',
    升降俯拍: 'Pedestal Up into high-angle framing',
  };
  return map[movement] ?? 'Static Shot';
}

export function hasUntranslatedH3Chinese(text: string): boolean {
  const stripped = text
    .replace(/<d\b[^>]*>[\s\S]*?<\/d>/gi, '')
    .replace(/["“「『][^"”」』]*["”」』]/g, '');
  return /[\u4e00-\u9fa5]/.test(stripped);
}

export const MINIMAX_H3_TRANSLATE_SYSTEM_PROMPT = [
  'You are an expert MiniMax H3 (Hailuo / FreeVideo) multimodal video prompt compiler following the official H3 Ref2VA and Base (I2VA/T2VA) prompt writing guides.',
  'Convert each input shot into a 100% pure, idiomatic English MiniMax H3 prompt:',
  '1. For mode "Ref2VA", output EXACTLY these 6 headings on their own lines separated by one blank line, in order: subject_definitions:, summary:, retention_analysis:, detailed_description:, overall_soundscape:, non_diegetic_music:.',
  '2. For mode "I2VA" or "T2VA", output EXACTLY these 3 headings on their own lines separated by one blank line, in order: integrated_multimodal_description:, overall_soundscape:, non_diegetic_music:.',
  '3. ZERO Chinese/CJK characters are allowed anywhere in the output except inside <d>[Chinese] ...</d> spoken dialogue or "..." visible on-screen text. Transliterate Chinese person names (e.g., 林晚 -> Lin Wan) and translate ALL location names, prop names, scene titles, camera positions, discrete FOV specs (84°/63°/47°/29°/18°/12°), physical performance beats (muscle + breath + gaze), lighting, colors, and soundscape into concrete English.',
  '4. Keep ONLY spoken dialogue verbatim in its original language inside <d>[Chinese] ...</d>, NEVER emit an empty <d>[Chinese] </d> tag, and keep visible on-screen text verbatim inside double quotes "...".',
  '5. In Ref2VA subject_definitions:, write pure descriptive English sentences tailored STRICTLY to each asset type: "<Subject N> is the ... in <Picture N>, with/featuring ...". For character assets, state a COMPLETE identity checklist from visualFacts/attributes/summary: face shape, skin tone, eyes (size, shape, iris color, eyelids), eyebrows, nose, lips, hairstyle/hair color, and specific clothing pieces — NEVER omit eyes, eyebrows, or skin tone — without the studio backdrop. For location assets, describe spatial layout and fixtures (NEVER mention facial features/hair/outfit or "natural lighting reference only"). For prop assets, describe physical form, material, color, and key details (NEVER mention facial features/hair/outfit/studio backdrop). NEVER include internal asset codes like (PRP-01)/(LOC-01) or imperative instructions ("Use the ...").',
  '6. In Ref2VA summary:, start with "[reference generation]", explicitly state the clip duration (matching durationSec, 4-15s), reference EVERY active <Subject N>, and ensure the summary matches the exact actions and character relationships in detailed_description (never contradict the body, e.g., never call an arriving character "waiting"). In retention_analysis:, write "<Subject N> (appears in [Shot 1]): fully_preserved - <concrete retained features>" listing the actual visual features preserved.',
  '7. In Ref2VA detailed_description:, write 1-2 English sentences establishing the overall visual style (medium, discrete FOV, lighting/color feel) BEFORE [Shot 1], then start the next line with [Shot 1] (ALWAYS [Shot 1] with NO timestamp for a standalone single-shot prompt). Explicitly state camera behavior inside [Shot 1] (even for a locked frame: "The camera holds a static shot..."). Actively insert EVERY defined <Subject N> tag (INCLUDING location/entrance/counter subjects — never replace a location tag with plain text!) at its first clear appearance AND explicitly restate each subject\'s key visual anchors (face/eyes/hair/clothing, architectural landmarks, or prop materials/colors) inside the shot frame.',
  '8. Dialogue & speaker IDs (STRICT FORMAT): Every spoken line MUST be embedded inline at the exact chronological action beat where it occurs — NEVER dump dialogue turns in a batch at the end of the shot, and NEVER place "After the final line..." before the dialogue. Use the exact H3 syntax "<Subject N> (Sx) <action/delivery> says, <d>[Chinese] exact line</d>" with (S1), (S2), ... assigned from speakerMap in order of first vocal event and placed OUTSIDE <d>. Match the exact number of spoken turns in shot.dialogue with zero empty <d> tags.',
  '9. Length, factual fidelity & prose quality: target 350-500 English words for detailed_description even for a single shot (150-250 words is TOO SHORT; expand spatial depth, foreground/midground/background layout, visual anchor restatements, materials, lighting direction/kelvin/falloff, camera motion type+amplitude+speed, and inline synchronized sound). NEVER invent unscripted clock times, numbers, props, or causal actions not present in the input shot. Ensure every physical state change has a visibly distinct start state and end state. NEVER add an orphan trailing paragraph after [Shot 1] summarizing ambience (all single-shot text belongs inside [Shot 1]). NEVER emit storyboard-table field syntax ("Axis: A-side", "Eyeline: gazing downward"), and omit eyeline or mouth-at-rest descriptions when no person appears (hasCharacters is false).',
  '10. Strict 3-way audio separation: dialogue, singing, and diegetic music (e.g., in-shop radio/broadcast/speaker audible inside the scene) belong INSIDE detailed_description with their physical source clearly named; overall_soundscape: summarizes ONLY ambient sound, physical foley, and non-verbal human sounds (1-4 sentences, no dialogue or diegetic music); non_diegetic_music: is audience-only score (instrumentation, tempo, dynamics) or N/A copied strictly from lockedMusicCue.',
  '11. NEVER emit raw abstract emotion labels (sad/tense/restrained/calm/angry); translate performance into physical muscle, breath, and eye tasks. NEVER emit vague gear buzzwords (cinematic/ARRI/RED/8K); use the exact discrete FOV degree provided. H3 single-clip duration is 4-15 seconds.',
  '12. Return strictly a JSON object { "items": [{ "shotId": "...", "prompt": "..." }] } with no markdown fences.',
].join('\n');

export const MINIMAX_H3_SHOT_FIELD_RULE = [
  '铁律 5（同步直出纯英文 MiniMax H3 Prompt 字段 minimaxH3PromptEn，严格遵循 H3 Ref2VA/Base 官方指南）：每个镜头在确定表演节拍与景别运镜后，同步生成 minimaxH3PromptEn 字符串（编译器将对其结构、subject_definitions、独立单镜镜号 [Shot 1] 与音乐锁定做确定性校对）：',
  '- 若 linkedAssetIds.length >= 2（Ref2VA），严格按顺序输出 6 段（空行分隔）：subject_definitions:、summary:（以 [reference generation] 开头并写明时长秒数）、retention_analysis:（单镜独立生成一律写 appears in [Shot 1]，并列出具体保留特征，禁写 appearance and key features 套话）、detailed_description:、overall_soundscape:、non_diegetic_music:（严格遵守全球锁定表，无配乐填 N/A）；若 linkedAssetIds.length <= 1，输出 3 段：integrated_multimodal_description:（以 [Shot 1] 开头）、overall_soundscape:、non_diegetic_music:。',
  '- Ref2VA 硬规范：① subject_definitions 按主体类型分流写纯描述句（人物必须落完整五官清单：脸型、肤色、眼睛大小形状瞳色眼睑、眉毛、鼻、唇、发型发色与服装单品，绝不可漏眼睛/眉毛/肤色；场景只写空间布局与陈设；道具只写形态/材质/色彩，绝不可给场景或道具套人物脸发服装/棚拍背景尾句），禁混入 (PRP-01)/(LOC-01) 内部编号与 Use the... 指令句；② summary 必须引用已定义 <Subject N> 标签且与正文动作关系严格一致，不得自创剧本未写的时间数字或因果动作；③ detailed_description 必须在 [Shot 1] 之前先写 1–2 句英文风格总起，再另起一行以 [Shot 1] 开头（独立单镜必为 [Shot 1] 且无时间戳，不得在 [Shot 1] 后另起孤立声景段），镜头内必须写明摄影机行为（静止机位也须明写 holds a static shot）；④ 正文必须在首次清晰出现处回引每一个 <Subject N>（尤其不可漏掉场景环境标签）并复述其核心外观/材质特征；⑤ 生成类 detailed_description 目标篇幅 350–500 英文词（单镜头不自动构成写短的理由），单条时长 4–15 秒，物理状态变化须首尾状态明确拉开；⑥ 禁写 Axis: A-side / Eyeline: ... 等分镜表字段式写法，无人物镜头不写视线与嘴唇闭合。',
  '- 声音三层严格分离：对白、歌唱与画内音乐（如店内广播/收音机/电视声）写在 detailed_description 中并标明发声源；overall_soundscape 仅写环境音与物理拟音（1–4 句，不重复对白与画内音乐）；non_diegetic_music 仅写观众独享配乐（写明乐器/速度/动态）或 N/A。',
  '- 除 <d>[Chinese] ...</d> 对白和 "..." 画面文字外，其余内容必须 100% 为地道英文；禁止抽象情绪词直达成词（须为肌肉/呼吸/视线三件套英文描述），禁止空泛器材词（须写离散 FOV 如 47 deg FOV）。',
  '- 对白嵌入、时序与说话人编号（硬性）：每轮对白必须按实际播放顺序嵌入对应动作节拍处（严禁把全部对白堆在镜头末尾，严禁输出空 <d>[Chinese] </d>），按官方句形写为「<Subject N> (Sx)＋动作/语气＋says, <d>[Chinese] 该轮台词</d>」：说话人识别短语、(Sx) 编号、动作与语气一律放在 <d> 之外，<d> 内只放该轮台词本身（与同响应 dialogue 字段对应行逐字一致，绝不带人名前缀）；Sx 必须取自上下文 speakerMap（按全片首次开口顺序钉死，跨场跨镜不变，未开口者无号）；dialogue 字段本身仍按剧本格式逐行写「人名：台词」。',
].join('\n');

function mapAxisSideToEn(axisSide: Shot['axisSide']): string {
  if (axisSide.includes('B侧')) return 'B-side (reverse axis)';
  if (axisSide.includes('中性')) return 'neutral axis';
  return 'A-side (standard axis)';
}

function mapEyelineToEn(eyeline: Shot['eyelineDirection']): string {
  const map: Record<Shot['eyelineDirection'], string> = {
    向画面右侧: 'looking toward frame right',
    向画面左侧: 'looking toward frame left',
    直视镜头: 'looking directly into the camera',
    向下凝视: 'gazing downward',
    向上仰望: 'looking upward',
  };
  return map[eyeline] ?? eyeline;
}

function resolveShotScene(project: Project, shot: Shot) {
  for (const ep of project.episodes ?? []) {
    const sc = ep.scenes.find((s) => s.id === shot.sceneId);
    if (sc) return sc;
  }
  return undefined;
}

function resolveShotEpisode(project: Project, shot: Shot): Episode | undefined {
  return (project.episodes ?? []).find(
    (ep) => ep.shots.some((s) => s.id === shot.id) || ep.scenes.some((sc) => sc.id === shot.sceneId)
  );
}

interface ParsedH3Sections {
  subjectDescriptions: Map<number, string>;
  retentionNotes: Map<number, string>;
  summary?: string;
  body?: string;
  overallSoundscape?: string;
}

const H3_REF2VA_HEADINGS = [
  'subject_definitions:',
  'summary:',
  'retention_analysis:',
  'detailed_description:',
  'overall_soundscape:',
  'non_diegetic_music:',
] as const;

const H3_SIMPLE_HEADINGS = [
  'integrated_multimodal_description:',
  'overall_soundscape:',
  'non_diegetic_music:',
] as const;

function parseH3RawSections(raw: string): ParsedH3Sections {
  const result: ParsedH3Sections = {
    subjectDescriptions: new Map(),
    retentionNotes: new Map(),
  };
  const headingRegex =
    /^[#*\s]*(subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music)\*{0,2}:[*\s]*(.*)$/i;
  let currentKey = '';
  const buffers: Record<string, string[]> = {};

  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(headingRegex);
    if (m) {
      currentKey = m[1].toLowerCase();
      buffers[currentKey] = [];
      if (m[2]?.trim()) buffers[currentKey].push(m[2].trim());
    } else if (currentKey) {
      buffers[currentKey].push(line);
    }
  }

  const cleanBlock = (key: string): string | undefined => {
    const joined = (buffers[key] ?? []).join('\n').trim();
    return joined || undefined;
  };

  const subjText = cleanBlock('subject_definitions');
  if (subjText) {
    for (const line of subjText.split(/\r?\n/)) {
      const m = line.match(/<Subject\s+(\d+)>\s*(?:is|:|-)?\s*(.+)$/i);
      if (!m) continue;
      const idx = Number(m[1]);
      let desc = m[2].trim();
      desc = desc
        .replace(/^(?:use\s+the\s+|use\s+)/i, '')
        .replace(/Extract only facial features[\s\S]*$/i, '')
        .replace(/,?\s*providing facial features, hair, and outfit appearance[\s\S]*$/i, '')
        .replace(/,?\s*providing the garment silhouette[\s\S]*$/i, '')
        .replace(/Spatial layout and natural lighting reference only\.?/i, '')
        .replace(/,?\s*providing the spatial layout and architectural environment\.?/i, '')
        .replace(/\s*\([A-Z]+-\d+\)\s*/g, ' ')
        .replace(/\s*(?:from|in)\s+<Picture\s+\d+>\.?/gi, '')
        .replace(/[.。,\s]+$/, '')
        .trim();
      if (idx >= 1 && desc && !/[\u4e00-\u9fa5]/.test(desc)) {
        result.subjectDescriptions.set(idx, desc);
      }
    }
  }

  const retText = cleanBlock('retention_analysis');
  if (retText) {
    for (const line of retText.split(/\r?\n/)) {
      const m = line.match(
        /<Subject\s+(\d+)>\s*(?:\([^)]*\))?\s*:\s*(?:fully_preserved|partially_preserved|attribute_transfer|weak_reference)\s*-\s*(.+)$/i
      );
      if (!m) continue;
      const idx = Number(m[1]);
      const note = m[2].trim();
      if (
        idx >= 1 &&
        note &&
        !/[\u4e00-\u9fa5]/.test(note) &&
        !/^appearance and key features from <Picture \d+>\.?$/i.test(note)
      ) {
        result.retentionNotes.set(idx, note.endsWith('.') ? note : `${note}.`);
      }
    }
  }

  result.summary = cleanBlock('summary');
  result.body = cleanBlock('detailed_description') ?? cleanBlock('integrated_multimodal_description');
  result.overallSoundscape = cleanBlock('overall_soundscape');
  return result;
}

/**
 * D1 Deterministic MiniMax H3 Compiler:
 * Compiler deterministically injects subject_definitions template, [Shot N] order,
 * 6-section / 3-section structure, discrete FOV, and D2 non_diegetic_music lock.
 * LLM only supplies pure-English narrative content.
 */
export interface DialogueTurn {
  speaker: string | null;
  text: string;
}

// D1: shot.dialogue is stored in script format ("Name: line" per turn).
// The <d> payload must contain ONLY the spoken words (H3 guide: speaker
// identity, ID, action and delivery live OUTSIDE <d>), so turns are parsed
// here and the speaker label is stripped from the injected text. The label
// is kept on the turn for speaker-map and leak-check use.
export function parseDialogueTurns(dialogue: string): DialogueTurn[] {
  const turns: DialogueTurn[] = [];
  for (const rawLine of (dialogue ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = line.match(
      /^([A-Za-z][A-Za-z0-9 ._-]{0,20}|[^\s：:，。！？；、…—「」『』（）()]{1,12})(?:[（(][^）)]{1,16}[）)])?[：:]\s*(.*)$/
    );
    if (m) {
      const spoken = m[2].trim();
      if (spoken) turns.push({ speaker: m[1].trim(), text: spoken });
      continue;
    }
    if (turns.length > 0) {
      const cur = turns[turns.length - 1];
      cur.text = cur.text ? `${cur.text}\n${line}` : line;
    } else {
      turns.push({ speaker: null, text: line });
    }
  }
  return turns.filter((t) => t.text.trim().length > 0);
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// D1: project-level speaker IDs per the H3 guide — every vocal source gets a
// stable (S1), (S2), ... in order of its FIRST vocal event in the locked
// literary script, reused across all scenes and shots. A qualified label
// found in the script (e.g. a recorded voice of a character) is a distinct
// vocal source and gets its own ID.
export function buildSpeakerMapFromScript(
  scriptText: string,
  characterNames: string[]
): { speaker: string; speakerId: string }[] {
  const found: { speaker: string; index: number }[] = [];
  const seen = new Set<string>();
  for (const name of characterNames) {
    if (!name?.trim()) continue;
    const re = new RegExp(
      `(?:^|[\n。；！？])\\s*([^\\s：:，。！？；、]{0,6}${escapeRegExp(name.trim())})[：:]`,
      'gm'
    );
    let mm: RegExpExecArray | null;
    while ((mm = re.exec(scriptText ?? '')) !== null) {
      const label = mm[1].trim();
      if (label && !seen.has(label)) {
        seen.add(label);
        found.push({ speaker: label, index: mm.index });
      }
    }
  }
  found.sort((a, b) => a.index - b.index);
  return found.map((f, i) => ({ speaker: f.speaker, speakerId: `S${i + 1}` }));
}

export function compileMinimaxH3Prompt(params: {
  project: Project;
  episode?: Episode;
  shot: Shot;
  cartridge?: SkillCartridge | null;
  rawLlmH3Prompt?: string;
  shotOrderOverride?: number;
}): string {
  const { project, shot, cartridge, rawLlmH3Prompt } = params;
  const episode = params.episode ?? resolveShotEpisode(project, shot);
  const scene = resolveShotScene(project, shot);
  const assets = getLinkedAssets(project, shot);
  const singleAsset = assets.length === 1 ? assets[0] : undefined;
  const isTurnaroundOnly = Boolean(
    singleAsset &&
      (isCharacterTurnaroundAssetType(singleAsset.type) ||
        singleAsset.referenceAuthority === 'character_sheet_ignore_studio_bg')
  );
  const mode = assets.length >= 2 ? 'Ref2VA' : assets.length === 1 ? 'I2VA' : 'T2VA';
  // H3 Ref2VA/Base spec 5.1: every standalone single-shot prompt opens with [Shot 1] (no timestamp).
  const h3ShotNum = 1;
  const fovDeg = resolveShotFovDeg(shot);
  const durationFormatted = shot.durationSec.toFixed(2);
  const locks = resolveGlobalCraftLocks(project, episode, cartridge);
  const nonDiegeticMusic = resolveShotMusicCue(locks, shot.sceneId);
  const parsed = rawLlmH3Prompt?.trim() ? parseH3RawSections(rawLlmH3Prompt.trim()) : null;
  const hasCharacters =
    isCharacterShot(project, shot) ||
    assets.some((a) => a.type === 'character') ||
    Boolean(shot.dialogue?.trim());

  const replaceAssetNamesWithSubjects = (text: string): string => {
    if (!text) return text;
    const pairs = assets
      .flatMap((a, idx) => {
        const tag = `<Subject ${idx + 1}>`;
        const entries: { token: string; tag: string; isCode?: boolean }[] = [];
        const fullName = a.name?.trim();
        if (fullName) {
          entries.push({ token: fullName, tag });
          const coreName = fullName.replace(/[（(][^）)]*[）)]/g, '').trim();
          if (coreName.length >= 2 && coreName !== fullName) {
            entries.push({ token: coreName, tag });
          }
        }
        if (a.code?.trim()) {
          entries.push({ token: `(${a.code.trim()})`, tag, isCode: true });
          entries.push({ token: a.code.trim(), tag, isCode: true });
        }
        return entries;
      })
      .sort((a, b) => b.token.length - a.token.length);
    let out = text;
    for (const { token, tag, isCode } of pairs) {
      if (!out.includes(token)) continue;
      if (isCode) {
        // Strip redundant "(PRP-01)" when right next to its <Subject N>, otherwise replace with <Subject N>
        out = out.replace(new RegExp(`${escapeRegExp(tag)}\\s*${escapeRegExp(token)}`, 'g'), tag);
        out = out.replace(new RegExp(`\\b${escapeRegExp(token)}\\b`, 'g'), tag);
        out = out.split(token).join(tag);
      } else if (/^[A-Za-z0-9 _-]+$/.test(token)) {
        out = out.replace(new RegExp(`\\b${escapeRegExp(token)}\\b`, 'g'), tag);
      } else {
        out = out.split(token).join(tag);
      }
    }
    return out;
  };

  const motionEn = mapCameraMovementToEn(shot.cameraMovement);
  const axisEn = mapAxisSideToEn(shot.axisSide);
  const eyelineEn = mapEyelineToEn(shot.eyelineDirection);
  const perfText = shot.performanceBeat
    ? `${shot.performanceBeat.actionChain}; ${shot.performanceBeat.eyeTask}; ${shot.performanceBeat.breath}`
    : shot.performance;
  const dialogueTurns = parseDialogueTurns(shot.dialogue ?? '');
  const dialogueEn = dialogueTurns.length
    ? ` Spoken dialogue: ${dialogueTurns.map((t) => `<d>[Chinese] ${t.text}</d>`).join(' ')}.`
    : '';
  const soundscape =
    parsed?.overallSoundscape ||
    'Natural ambient room tone and subtle physical foley strictly aligned to the on-screen action timeline.';

  const stripLeadingShotTag = (body: string): string =>
    body.replace(/^(?:\[Shot\s+\d+\]\s*)+/i, '').trim();

  const splitRef2vaStyleAndShotBody = (
    rawBody: string,
    defaultStyle: string
  ): { styleLead: string; shotBody: string } => {
    const trimmed = rawBody.trim();
    const shotTagMatch = trimmed.match(/\[Shot\s+\d+\]\s*/i);
    if (!shotTagMatch || shotTagMatch.index === undefined) {
      return { styleLead: defaultStyle, shotBody: trimmed };
    }
    const beforeTag = trimmed.slice(0, shotTagMatch.index).trim();
    const afterTag = trimmed.slice(shotTagMatch.index + shotTagMatch[0].length).trim();
    return {
      styleLead: beforeTag.length >= 12 ? beforeTag : defaultStyle,
      shotBody: afterTag,
    };
  };

  const stripInlineDialogue = (body: string): string =>
    body
      .replace(/\s*\bspoken\s+dialogue\s*:\s*<d>[\s\S]*?<\/d>\.?/gi, '')
      .replace(/\s*<d>[\s\S]*?<\/d>\.?/gi, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\s+([.,;!?])/g, '$1')
      .trim();

  const stripEmptyDialogueTags = (body: string): string =>
    body
      .replace(/\s*(?:<Subject\s+\d+>\s*(?:\(S\d+\)\s*)?)?(?:says|asks|replies|whispers|speaks)[:,]?\s*<d>\s*(?:\[[^\]]+\])?\s*<\/d>\.?/gi, '')
      .replace(/\s*<d>\s*(?:\[[^\]]+\])?\s*<\/d>\.?/gi, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\s+([.,;!?])/g, '$1')
      .trim();

  // D1 dialogue placement, per turn: content always comes from shot.dialogue
  // (speaker labels stripped); each turn takes the position of the model's
  // own <d> anchor, matched in order. Turns beyond the available anchors are
  // inserted right after the last anchor; surplus anchors are removed; with
  // no anchors at all the turns are appended at the end (flagged by
  // validateH3PromptCompliance as dialogue_position_fallback).
  const injectDialogueTurns = (body: string): string => {
    const cleanedBody = stripEmptyDialogueTags(body);
    // Preserve non-empty inline <d> dialogue already present in body when shot.dialogue is empty.
    if (!dialogueTurns.length) return cleanedBody;
    const segments = dialogueTurns.map((t) => `<d>[Chinese] ${t.text}</d>`);
    const anchorRe =
      /(?:<Subject\s+\d+>\s*(?:\(S\d+\)\s*)?(?:says|asks|replies|whispers|speaks)[:,]?\s*)?(?:\bspoken\s+dialogue\s*:\s*)?<d>[\s\S]*?<\/d>\.?/gi;
    const matches = [...cleanedBody.matchAll(anchorRe)];
    if (!matches.length) {
      return `${stripInlineDialogue(cleanedBody)}${dialogueEn}`.trim();
    }
    let out = '';
    let cursor = 0;
    matches.forEach((m, i) => {
      out += cleanedBody.slice(cursor, m.index);
      if (i < segments.length) {
        const leadInMatch = m[0].match(
          /^((?:<Subject\s+\d+>\s*(?:\(S\d+\)\s*)?(?:says|asks|replies|whispers|speaks)[:,]?\s*)?(?:\bspoken\s+dialogue\s*:\s*)?)<d>/i
        );
        const prefix = leadInMatch?.[1] ?? '';
        out += `${prefix}${segments[i]}`;
        if (i === matches.length - 1 && segments.length > matches.length) {
          out += ` ${segments.slice(matches.length).join(' ')}`;
        }
      }
      cursor = (m.index ?? 0) + m[0].length;
    });
    out += cleanedBody.slice(cursor);
    return out.replace(/[ \t]{2,}/g, ' ').replace(/\s+([.,;!?])/g, '$1').trim();
  };

  if (mode === 'Ref2VA') {
    const subjectDefs = assets.map((a, idx) => {
      const slotNum = idx + 1;
      // Route role note strictly by asset type so location/prop assets NEVER inherit character turnaround boilerplate.
      const roleNote =
        a.type === 'character'
          ? ', providing facial features, hair, and outfit appearance without the neutral studio backdrop'
          : a.type === 'wardrobe'
            ? ', providing the garment silhouette, fabric texture, and color without the neutral studio backdrop'
            : a.type === 'location'
              ? ', providing the spatial layout and architectural environment'
              : '';
      const llmDesc = parsed?.subjectDescriptions.get(slotNum);
      if (llmDesc) {
        return `<Subject ${slotNum}> is ${llmDesc} in <Picture ${slotNum}>${roleNote}.`;
      }
      const enRoleMap: Record<Asset['type'], string> = {
        character: 'the character subject',
        location: 'the location setting',
        prop: 'the key prop',
        wardrobe: 'the costume garment',
        visual_ref: 'the visual reference',
      };
      const hasCjkName = /[\u4e00-\u9fa5]/.test(a.name || '');
      const cleanSummary = a.summary?.trim();
      const safeSummary = cleanSummary && !/[\u4e00-\u9fa5]/.test(cleanSummary) ? `, ${cleanSummary}` : '';
      if (parsed && hasCjkName) {
        return `<Subject ${slotNum}> is ${enRoleMap[a.type] ?? 'the subject'} in <Picture ${slotNum}>${safeSummary}${roleNote}.`;
      }
      const desc = cleanSummary ? `, ${cleanSummary}` : '';
      return `<Subject ${slotNum}> is ${a.name} in <Picture ${slotNum}>${desc}${roleNote}.`;
    });

    const retentionLines = assets.map((a, idx) => {
      const slotNum = idx + 1;
      const llmRetention = parsed?.retentionNotes.get(slotNum);
      if (llmRetention) {
        return `<Subject ${slotNum}> (appears in [Shot ${h3ShotNum}]): fully_preserved - ${llmRetention}`;
      }
      const llmDesc = parsed?.subjectDescriptions.get(slotNum);
      if (llmDesc) {
        return `<Subject ${slotNum}> (appears in [Shot ${h3ShotNum}]): fully_preserved - retains ${llmDesc} from <Picture ${slotNum}>.`;
      }
      const roleFallback =
        a.type === 'character'
          ? 'facial features, hairstyle, and wardrobe'
          : a.type === 'location'
            ? 'spatial layout, fixtures, and environmental surfaces'
            : a.type === 'wardrobe'
              ? 'garment cut, color, and fabric texture'
              : 'physical form, materials, and surface details';
      return `<Subject ${slotNum}> (appears in [Shot ${h3ShotNum}]): fully_preserved - retains ${roleFallback} from <Picture ${slotNum}>.`;
    });

    const sceneLabelEn =
      scene?.title && !/[\u4e00-\u9fa5]/.test(scene.title) ? ` in ${scene.title}` : '';
    const rawSummary = parsed?.summary
      ?.replace(/^\[Ref2VA\]/i, '[reference generation]')
      .replace(/\bcinematic\b/gi, `${fovDeg} deg FOV`)
      .replace(/\s+/g, ' ')
      .trim();
    const baseSummary = rawSummary
      ? rawSummary.startsWith('[')
        ? rawSummary
        : `[reference generation] ${rawSummary}`
      : `[reference generation] A ${durationFormatted}s live-action ${fovDeg} deg FOV ${shot.shotScale} shot${sceneLabelEn} featuring ${assets.map((_a, i) => `<Subject ${i + 1}>`).join(' and ')} with continuous spatial alignment.`;
    // Ref2VA spec 3: summary must use the defined <Subject N> labels.
    const summaryText = /<Subject\s+\d+>/i.test(baseSummary)
      ? baseSummary
      : `${baseSummary.replace(/\.?\s*$/, '')}, featuring ${assets.map((_a, i) => `<Subject ${i + 1}>`).join(', ')}.`;

    const defaultStyleLead = `The target video uses a live-action physical photography style captured with ${fovDeg} deg FOV optical framing and grounded natural color rendition.`;

    // Deterministically ensure EVERY defined <Subject N> (especially location subjects
    // that LLMs often translate to plain English like "the shopping mall entrance")
    // is explicitly referenced inside [Shot 1].
    const anchorMissingSubjectsInShotBody = (rawShotBody: string): string => {
      let body = rawShotBody.trim();
      // For standalone single-shot prompts, collapse orphan trailing paragraphs into [Shot 1]
      // so no unowned soundscape block dangles outside [Shot 1].
      if (!/\[Shot\s+2\]/i.test(body)) {
        body = body.replace(/\r?\n+/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
      }

      // First pass: for any missing location subject whose head noun phrase appears in body,
      // attach its <Subject N> tag directly in place (e.g. "<Subject 3>, the shopping mall entrance").
      for (let idx = 0; idx < assets.length; idx += 1) {
        const tag = `<Subject ${idx + 1}>`;
        if (body.includes(tag) || assets[idx].type !== 'location') continue;
        const llmDesc = parsed?.subjectDescriptions.get(idx + 1);
        if (!llmDesc) continue;
        const headPhrase = llmDesc
          .split(/[,.;]|\s+(?:with|featuring|showing|where|including)\s+/i)[0]
          ?.trim();
        if (headPhrase && headPhrase.length >= 6) {
          const phraseRe = new RegExp(`\\b${escapeRegExp(headPhrase)}\\b`, 'i');
          if (phraseRe.test(body)) {
            body = body.replace(phraseRe, (matched) => `${tag}, ${matched}`);
          }
        }
      }

      // Second pass: prepend any still-missing <Subject N> cleanly to the opening of [Shot 1].
      const missingTags = assets
        .map((a, idx) => ({ tag: `<Subject ${idx + 1}>`, type: a.type }))
        .filter(({ tag }) => !body.includes(tag));
      if (missingTags.length > 0) {
        const locTags = missingTags.filter((m) => m.type === 'location').map((m) => m.tag);
        const otherTags = missingTags.filter((m) => m.type !== 'location').map((m) => m.tag);
        const leadParts: string[] = [];
        if (locTags.length > 0) leadParts.push(`Set within ${locTags.join(' and ')}`);
        if (otherTags.length > 0) leadParts.push(`featuring ${otherTags.join(' and ')}`);
        if (leadParts.length > 0) {
          const lowerStart = /^(?:A|An|The|In|At|From|Inside|Outside)\s/.test(body)
            ? `${body.charAt(0).toLowerCase()}${body.slice(1)}`
            : body;
          body = `${leadParts.join(', ')}, ${lowerStart}`;
        }
      }
      return body;
    };

    const buildFallbackBody = (): string => {
      const spatialText = replaceAssetNamesWithSubjects(shot.spatialRelation);
      const actionText = replaceAssetNamesWithSubjects(shot.action);
      const perfReplaced = replaceAssetNamesWithSubjects(perfText);
      const baseParts = [
        `A ${shot.shotScale} frame (${shot.cameraAngle}, ${shot.cameraPosition}) captures the scene with the camera executing a ${motionEn} while remaining on the ${axisEn}.`,
        spatialText ? `${spatialText}.` : '',
        actionText ? `${actionText}.` : '',
        perfReplaced ? `${perfReplaced}.` : '',
        hasCharacters ? `The on-screen gaze is directed ${eyelineEn}.` : '',
        dialogueEn.trim(),
        hasCharacters ? 'All non-speaking figures keep their lips closed and at rest.' : '',
        shot.lighting || shot.colorPalette
          ? `The frame is lit with ${[shot.lighting, shot.colorPalette].filter(Boolean).join(' and ')}.`
          : '',
      ].filter(Boolean);
      return anchorMissingSubjectsInShotBody(baseParts.join(' '));
    };

    const { styleLead, shotBody } = parsed?.body
      ? (() => {
          const split = splitRef2vaStyleAndShotBody(
            replaceAssetNamesWithSubjects(parsed.body),
            defaultStyleLead
          );
          return {
            styleLead: split.styleLead,
            shotBody: anchorMissingSubjectsInShotBody(injectDialogueTurns(split.shotBody)),
          };
        })()
      : { styleLead: defaultStyleLead, shotBody: buildFallbackBody() };

    return [
      'subject_definitions:',
      ...subjectDefs,
      '',
      `summary: ${summaryText}`,
      '',
      'retention_analysis:',
      ...retentionLines,
      '',
      'detailed_description:',
      styleLead,
      `[Shot ${h3ShotNum}] ${shotBody}`,
      '',
      `overall_soundscape: ${soundscape}`,
      '',
      `non_diegetic_music: ${nonDiegeticMusic}`,
    ].join('\n');
  }

  const leadRef =
    mode === 'I2VA' && !isTurnaroundOnly
      ? 'Starting from <Picture 1>, '
      : mode === 'I2VA'
      ? 'Using the character appearance from <Picture 1> (ignoring the neutral studio backdrop), '
      : '';
  const activePv = getActivePromptVersion(shot);
  const restClause = hasCharacters ? ' All non-speaking figures keep their lips closed and at rest.' : '';
  const fallbackBody = `${leadRef}Live-action physical photography, ${fovDeg} deg FOV ${shot.shotScale} shot (${shot.cameraPosition}, ${shot.cameraAngle}). ${motionEn}. Framing: ${shot.composition}, ${shot.subjectPlacement}. Action & performance: ${shot.action}; ${perfText}.${dialogueEn}${restClause} Lighting: ${shot.lighting}; palette: ${shot.colorPalette}. Continuity: ${activePv?.continuityConstraints || 'Maintain consistent wardrobe, hands, and eyeline'}.`;
  const bodyCore = parsed?.body
    ? injectDialogueTurns(stripLeadingShotTag(replaceAssetNamesWithSubjects(parsed.body)))
    : fallbackBody;

  return [
    `integrated_multimodal_description: [Shot ${h3ShotNum}] ${bodyCore}`,
    '',
    `overall_soundscape: ${soundscape}`,
    '',
    `non_diegetic_music: ${nonDiegeticMusic}`,
  ].join('\n');
}

export interface H3ComplianceIssue {
  kind:
    | 'structure_drift'
    | 'shot_number_mismatch'
    | 'style_opening_missing'
    | 'summary_missing_subjects'
    | 'orphan_paragraph_in_description'
    | 'subject_not_referenced_in_body'
    | 'subject_role_mismatch'
    | 'duration_out_of_range'
    | 'description_word_count'
    | 'dialogue_missing'
    | 'empty_dialogue_tag'
    | 'speaker_id_missing'
    | 'dialogue_clumped'
    | 'dialogue_position_fallback'
    | 'dialogue_speaker_label_leak'
    | 'subject_template_mismatch'
    | 'music_lock_mismatch'
    | 'untranslated_chinese'
    | 'abstract_emotion_leak'
    | 'vague_equipment';
  severity?: 'error' | 'warning';
  message: string;
}

function countEnglishWords(text: string): number {
  const withoutDialogue = text.replace(/<d>[\s\S]*?<\/d>/gi, ' ');
  const tokens = withoutDialogue.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g);
  return tokens ? tokens.length : 0;
}

export function validateH3PromptCompliance(
  project: Project,
  episode: Episode | undefined,
  shot: Shot,
  promptText: string,
  cartridge?: SkillCartridge | null
): H3ComplianceIssue[] {
  const issues: H3ComplianceIssue[] = [];
  const assets = getLinkedAssets(project, shot);
  const mode = assets.length >= 2 ? 'Ref2VA' : assets.length === 1 ? 'I2VA' : 'T2VA';
  const locks = resolveGlobalCraftLocks(project, episode, cartridge);
  const expectedMusic = resolveShotMusicCue(locks, shot.sceneId);

  const expectedHeadings = mode === 'Ref2VA' ? H3_REF2VA_HEADINGS : H3_SIMPLE_HEADINGS;
  const foundHeadings: string[] = [];
  for (const line of promptText.split(/\r?\n/)) {
    const m = line.match(
      /^(subject_definitions:|summary:|retention_analysis:|detailed_description:|integrated_multimodal_description:|overall_soundscape:|non_diegetic_music:)/i
    );
    if (m) foundHeadings.push(m[1].toLowerCase());
  }
  const headingsMatch =
    foundHeadings.length === expectedHeadings.length &&
    expectedHeadings.every((h, idx) => foundHeadings[idx] === h);
  if (!headingsMatch) {
    issues.push({
      kind: 'structure_drift',
      severity: 'error',
      message: `D1 拦截：镜头 ${shot.code} H3 段落结构不符合 ${mode} 规范（应严格为 ${expectedHeadings.join(' → ')}）。`,
    });
  }

  const descBlock =
    promptText.match(
      /(?:detailed_description|integrated_multimodal_description):([\s\S]*?)\n\noverall_soundscape:/i
    )?.[1] ?? '';
  const trimmedDesc = descBlock.trim();

  // H3 spec 5.1: standalone single-shot prompt must open with [Shot 1] (no timestamp).
  const firstShotMatch = trimmedDesc.match(/\[Shot\s+(\d+)\]/i);
  if (!firstShotMatch || Number(firstShotMatch[1]) !== 1) {
    issues.push({
      kind: 'shot_number_mismatch',
      severity: 'error',
      message: `D1 拦截：镜头 ${shot.code} 独立 H3 提示词首镜必须为 [Shot 1]，实际为 ${firstShotMatch ? `[Shot ${firstShotMatch[1]}]` : '缺失'}。`,
    });
  }

  if (mode === 'Ref2VA') {
    // H3 Ref2VA spec 5.2: 1-2 English sentences of style opening must appear BEFORE [Shot 1].
    if (firstShotMatch && firstShotMatch.index !== undefined) {
      const beforeFirstShot = trimmedDesc.slice(0, firstShotMatch.index).trim();
      if (countEnglishWords(beforeFirstShot) < 4) {
        issues.push({
          kind: 'style_opening_missing',
          severity: 'error',
          message: `D1 拦截：镜头 ${shot.code} Ref2VA detailed_description 缺少位于 [Shot 1] 之前的风格总起句（须在第一镜前写 1–2 句英文风格说明）。`,
        });
      }
    }

    const subjDefBlock =
      promptText.match(/subject_definitions:([\s\S]*?)\n\nsummary:/i)?.[1] ?? '';
    for (let i = 1; i <= assets.length; i += 1) {
      if (!subjDefBlock.includes(`<Subject ${i}>`) || !subjDefBlock.includes(`<Picture ${i}>`)) {
        issues.push({
          kind: 'subject_template_mismatch',
          severity: 'error',
          message: `D1 拦截：镜头 ${shot.code} subject_definitions 缺失确定性编号 <Subject ${i}> / <Picture ${i}>。`,
        });
        break;
      }
    }

    // H3 Ref2VA: non-character assets (location/prop) must never receive character facial/hair/outfit template text.
    const subjLines = subjDefBlock.split(/\r?\n/);
    assets.forEach((asset, idx) => {
      if (asset.type === 'character' || asset.type === 'wardrobe') return;
      const line = subjLines.find((l) => l.includes(`<Subject ${idx + 1}>`)) ?? '';
      if (/\b(?:facial features|hair|outfit appearance|neutral studio backdrop)\b/i.test(line)) {
        issues.push({
          kind: 'subject_role_mismatch',
          severity: 'error',
          message: `D1 拦截：镜头 ${shot.code} <Subject ${idx + 1}>（${asset.type}）定义误套了人物脸发服装/棚拍背景模板。`,
        });
      }
    });

    // H3 Ref2VA spec 5.2/5.3: every defined <Subject N> must be referenced inside detailed_description.
    const missingBodySubjects: string[] = [];
    for (let i = 1; i <= assets.length; i += 1) {
      if (!trimmedDesc.includes(`<Subject ${i}>`)) {
        missingBodySubjects.push(`<Subject ${i}>`);
      }
    }
    if (missingBodySubjects.length > 0) {
      issues.push({
        kind: 'subject_not_referenced_in_body',
        severity: 'error',
        message: `D1 拦截：镜头 ${shot.code} detailed_description 未回引主体标签 ${missingBodySubjects.join('、')}（Ref2VA 要求在正文首次出现和作用处插入对应 <Subject N>）。`,
      });
    }

    const retMatch = promptText.match(/retention_analysis:([\s\S]*?)\n\ndetailed_description:/i);
    if (retMatch && (!retMatch[1].includes('[Shot 1]') || /\[Shot\s+(?!1\b)\d+\]/i.test(retMatch[1]))) {
      issues.push({
        kind: 'shot_number_mismatch',
        severity: 'error',
        message: `D1 拦截：镜头 ${shot.code} retention_analysis 未对齐独立首镜编号 [Shot 1]。`,
      });
    }

    // H3 Ref2VA spec 3: summary must reference defined <Subject N> labels.
    const summaryBlock =
      promptText.match(/summary:([\s\S]*?)\n\nretention_analysis:/i)?.[1] ?? '';
    if (!/<Subject\s+\d+>/i.test(summaryBlock)) {
      issues.push({
        kind: 'summary_missing_subjects',
        severity: 'error',
        message: `D1 拦截：镜头 ${shot.code} Ref2VA summary 未引用任何 <Subject N> 主体标签。`,
      });
    }

    // H3 Ref2VA: detect orphan paragraph after [Shot 1] that does not belong to any [Shot N].
    if (firstShotMatch && firstShotMatch.index !== undefined) {
      const afterFirstShot = trimmedDesc.slice(firstShotMatch.index);
      const extraParagraphs = afterFirstShot.split(/\r?\n\s*\r?\n+/).slice(1);
      if (extraParagraphs.some((p) => p.trim().length > 0 && !/^\[Shot\s+\d+\]/i.test(p.trim()))) {
        issues.push({
          kind: 'orphan_paragraph_in_description',
          severity: 'warning',
          message: `H3 结构提示：镜头 ${shot.code} detailed_description 在 [Shot 1] 后存在无归属的孤立段落（同步声应写入镜头内，勿与 overall_soundscape 重复）。`,
        });
      }
    }

    // H3 Ref2VA spec 5.2: generation tasks target 350-500 English words in detailed_description.
    const dialogueTurnCount = parseDialogueTurns(shot.dialogue ?? '').length;
    const descWords = countEnglishWords(trimmedDesc);
    if (dialogueTurnCount < 3 && descWords < 350) {
      issues.push({
        kind: 'description_word_count',
        severity: 'warning',
        message: `H3 篇幅提示：镜头 ${shot.code} detailed_description 仅约 ${descWords} 词，低于 Ref2VA 生成类 350–500 英文词建议区间（单镜头不自动构成写短的理由）。`,
      });
    }
  }

  // H3 single-clip duration range: 4-15 seconds.
  if (shot.durationSec < 4 || shot.durationSec > 15) {
    issues.push({
      kind: 'duration_out_of_range',
      severity: 'error',
      message: `D1 拦截：镜头 ${shot.code} 时长 ${shot.durationSec.toFixed(2)}s 超出 H3 单条生成 4–15 秒规范区间。`,
    });
  }

  const musicMatch = promptText.match(/^non_diegetic_music:\s*(.+)$/im);
  const actualMusic = musicMatch?.[1]?.trim() ?? '';
  if (actualMusic.toLowerCase() !== expectedMusic.toLowerCase()) {
    issues.push({
      kind: 'music_lock_mismatch',
      severity: 'error',
      message: `D2/D1 拦截：镜头 ${shot.code} non_diegetic_music 为「${actualMusic || '空'}」，应锁定为「${expectedMusic}」。`,
    });
  }

  if (hasUntranslatedH3Chinese(promptText)) {
    issues.push({
      kind: 'untranslated_chinese',
      severity: 'error',
      message: `D1 拦截：镜头 ${shot.code} H3 英文词存在未翻译中文残留。`,
    });
  }

  // Empty <d>[Chinese] </d> tag check
  if (/<d>\s*(?:\[[^\]]+\])?\s*<\/d>/i.test(descBlock)) {
    issues.push({
      kind: 'empty_dialogue_tag',
      severity: 'error',
      message: `D1 拦截：镜头 ${shot.code} H3 词正文存在空的 <d> 对白标签。`,
    });
  }

  const dBlocks = descBlock.match(/<d>[\s\S]*?<\/d>/gi) ?? [];
  if (shot.dialogue?.trim() && dBlocks.length === 0) {
    issues.push({
      kind: 'dialogue_missing',
      severity: 'error',
      message: `D1 拦截：镜头 ${shot.code} 存在对白字段但 H3 词正文缺失 <d> 对白注入。`,
    });
  }

  // H3 spec 5.4 / 4.4: spoken dialogue requires stable (S1)/(S2) speaker IDs OUTSIDE <d>.
  if (dBlocks.length > 0) {
    const descOutsideDialogue = descBlock.replace(/<d>[\s\S]*?<\/d>/gi, ' ');
    if (!/\(S\d+(?:,\s*S\d+)*\)/.test(descOutsideDialogue)) {
      issues.push({
        kind: 'speaker_id_missing',
        severity: 'error',
        message: `D1 拦截：镜头 ${shot.code} 正文含 <d> 对白但缺失说话人编号 (S1)/(S2)（须写在 <d> 之外，如 <Subject N> (S1) says, <d>...</d>）。`,
      });
    }
    if (/<\/d>\s*[.,;!?]?\s*<d>/i.test(descBlock)) {
      issues.push({
        kind: 'dialogue_clumped',
        severity: 'warning',
        message: `H3 对白时序提示：镜头 ${shot.code} 多条 <d> 对白连续堆叠，应按播放顺序分别嵌入对应动作与说话人节拍处。`,
      });
    }
  }

  const dlgAnchor = descBlock.match(/<d>[\s\S]*?<\/d>/i);
  if (shot.dialogue?.trim() && dlgAnchor && dlgAnchor.index !== undefined) {
    const afterDlg = descBlock
      .slice(dlgAnchor.index + dlgAnchor[0].length)
      .replace(/[\s.。]+$/u, '')
      .trim();
    const speakerNames = new Set<string>();
    (project.characterProfiles ?? []).forEach((cp) => {
      if (cp.name?.trim()) speakerNames.add(cp.name.trim());
    });
    parseDialogueTurns(shot.dialogue ?? '').forEach((t) => {
      if (t.speaker) speakerNames.add(t.speaker);
    });
    const labelLeaked = dBlocks.some((b) => {
      const inner = b.replace(/^<d>\[[^\]]*\]\s*/i, '');
      return [...speakerNames].some((n) =>
        new RegExp(`(^|[\n])\\s*${escapeRegExp(n)}[：:]`).test(inner)
      );
    });
    if (labelLeaked) {
      issues.push({
        kind: 'dialogue_speaker_label_leak',
        severity: 'error',
        message: `D1 拦截：镜头 ${shot.code} 的 <d> 对白内残留说话人名前缀（人名只许出现在 <d> 外的说话人短语中，进 <d> 会被视频模型念出来）。`,
      });
    }
    if (afterDlg.length === 0 && (shot.durationSec ?? 0) >= 12) {
      issues.push({
        kind: 'dialogue_position_fallback',
        severity: 'warning',
        message: `D1 提示：镜头 ${shot.code} 对白位于正文尾部（无锚点兜底放置，或对白本身即收尾拍），开口时序请人工确认。`,
      });
    }
  }
  const leak = detectUnexpandedAbstractEmotionInText(descBlock);
  if (leak) {
    issues.push({
      kind: 'abstract_emotion_leak',
      severity: 'error',
      message: `P3 拦截：镜头 ${shot.code} H3 词正文含未展开抽象情绪词「${leak}」，禁止抽象情绪直达 H3 词。`,
    });
  }

  const buzz = descBlock.match(VAGUE_CAMERA_BUZZWORD_REGEX);
  if (buzz) {
    issues.push({
      kind: 'vague_equipment',
      severity: 'error',
      message: `D4 拦截：镜头 ${shot.code} H3 词含空泛器材词「${buzz[0]}」。`,
    });
  }

  return issues;
}

export const VIDEO_PROVIDER_ADAPTERS: VideoProviderAdapter[] = [
  {
    config: {
      id: 'universal',
      name: 'Universal 标准模型无关规范',
      vendor: 'Open Production Spec v1.1',
      status: 'standard',
      supportedAspectRatios: ['16:9', '2.39:1', '9:16', '4:3'],
      maxDurationSec: 30,
      promptFormatNote: '无损标准格式，保留全部主提示词、负面约束与连续性锁定，适合作为归档事实源。',
      supportsNegativePrompt: true,
      supportsChineseNative: true,
      supportsReferenceImages: true,
    },
    adaptPrompt({ project, shot, promptVersion }) {
      const warnings: string[] = [];
      if (promptVersion.isManualOverride) {
        warnings.push('本版本包含人工改稿，已优先于自动编译结果交付。');
      }
      if (!promptVersion.masterPrompt.trim()) {
        warnings.push('主提示词为空，无法交付外部生成通道。');
      }
      return {
        providerId: 'universal',
        providerName: 'Universal 标准模型无关规范',
        adaptedPrompt: `${promptVersion.masterPrompt}\n\n[连续性锚点] ${promptVersion.continuityConstraints || '保持资产与轴线连贯'}`,
        adaptedNegative: promptVersion.negativeConstraints,
        parameters: {
          aspectRatio: project.aspectRatio,
          durationSec: shot.durationSec,
          shotScale: shot.shotScale,
          cameraMovement: shot.cameraMovement,
        },
        warnings,
      };
    },
  },
  {
    config: {
      id: 'seedance_2_5',
      name: 'Seedance 2.5 / 即梦 · V8 五段式',
      vendor: 'ByteDance Seedance / Jimeng Compiler',
      status: 'prompt_compiler',
      supportedAspectRatios: ['16:9', '2.39:1', '9:16', '4:3'],
      maxDurationSec: 30,
      promptFormatNote:
        '按 V8 五段式结构编译：STYLE LOCK + {{Image N}} 锚定 + 空间站位 + 连续整数秒 CLIP + 声音与 NEGATIVE；强场景参考自动启用光源权威块。',
      supportsNegativePrompt: true,
      supportsChineseNative: true,
      supportsReferenceImages: true,
    },
    adaptPrompt({ project, shot, promptVersion, cartridge }) {
      const warnings: string[] = [];
      const scene = resolveShotScene(project, shot);
      const assets = getLinkedAssets(project, shot);
      const soul = resolveCartridgeSoul(cartridge ?? project.pinnedCartridgeSnapshot);
      const masterSceneRef = assets.find(
        (a) => a.type === 'location' && a.referenceAuthority === 'lighting_and_color_master'
      );

      const shotBodyText = `${shot.action} ${shot.performance}`;
      if (shot.durationSec > 30) {
        warnings.push(`镜头时长 ${shot.durationSec}s 超出 Seedance 2.5 单条上限（30s），请拆条为 ≤15s/30s。`);
      }
      if (AGE_RISK_REGEX.test(`${promptVersion.masterPrompt} ${shotBodyText}`)) {
        warnings.push('检测到中/英文年龄词（boy/girl/young/少年/女孩等），Seedance 风控易拒稿，建议替换为体型、服装与磨损特征。');
      }
      if (DEFENSIVE_BODY_REGEX.test(promptVersion.masterPrompt)) {
        warnings.push('主提示词正文含防御否定词（never/no/not/禁止/不要），Seedance 字面执行易反向召唤，请直接改写为正向视觉描述。');
      }
      if (HOMOGRAPH_RISK_REGEX.test(`${shotBodyText} ${shot.visualStyle}`)) {
        warnings.push('检测到英文同形多义词（tearing/shoot/bolt/draw/snap），Seedance 易取错第二含义，建议拆解为具体肢体或物体位移。');
      }
      if (LIP_PRESS_REGEX.test(shotBodyText)) {
        warnings.push('检测到“抿嘴/AU23/AU24”描写，亚洲角色易生成夸张唇周皱纹，建议改为喉结吞咽、下颌绷紧或视线移开。');
      }
      if (NON_DIALOGUE_QUOTE_REGEX.test(shotBodyText)) {
        warnings.push('动作/表演字段包含引号文本，Seedance 语音分支可能将非台词引号误读出声，潜台词请改写为可见动作。');
      }
      if (masterSceneRef && ILLUMINATION_VERB_REGEX.test(shotBodyText)) {
        warnings.push('强场景参考图已接管光源权威块，请遵循正文“光沉默律”移除照明动词（照亮/打亮/映亮等），防止人脸被额外打亮。');
      }

      const lightingBlock = masterSceneRef
        ? [
            `⑤ 物理照明锁定（光源权威块 · 绑定 ${masterSceneRef.name}）：`,
            `  ① 画面里所有的光只来自场景参考「${masterSceneRef.name}」，没有任何额外光源；`,
            `  ② 严格按该场景参考的影调、亮度、色彩和明暗比例执行；`,
            `  ③ 人物身上的光、脸上的光、地面的反光，都只是该参考光影落在人物身上的结果；`,
            `  ④ 没有白光，没有顶光，没有冷白色光，没有棚拍光，没有人物专属的光；`,
            `  ⑤ 发光道具只是光源本身，不产生额外照明；`,
            `  ⑥ 画面亮度不高于该场景参考（正文执行光沉默律）。`,
          ].join('\n')
        : `⑤ 物理照明锁定：Practical Light only——${shot.lighting || scene?.lightingNote || project.visualConstitution.lightingRules}`;

      const anchorLines = assets.map((asset, idx) => {
        const slot = `{{Image ${idx + 1}}}`;
        if (asset.type === 'location') {
          return `${slot} 仅提供场景「${asset.name}」的空间结构与光照参考——机位由正文定义（camera angle defined by the shot text only）。`;
        }
        if (
          isCharacterTurnaroundAssetType(asset.type) ||
          asset.referenceAuthority === 'character_sheet_ignore_studio_bg'
        ) {
          return `${slot} 仅提供「${asset.name}」的面部、发型与服装定妆参考（左大特写+中无头正面+右背面三视图 character sheet），图里的棚拍灰底与柔光一律忽略，不进入画面。`;
        }
        return `${slot} 仅提供「${asset.name}」（${asset.code}）的外观与材质锚定，以该图为准严格保持一致。`;
      });

      const locks = resolveGlobalCraftLocks(project, resolveShotEpisode(project, shot), cartridge);
      const lockedMusicCue = resolveShotMusicCue(locks, shot.sceneId);
      const fovDeg = resolveShotFovDeg(shot);
      const framingText = [shot.composition, shot.subjectPlacement].filter(Boolean).join('，');
      const perfSeedanceText = shot.performanceBeat
        ? formatPerformanceFromBeat(shot.performanceBeat)
        : shot.performance;
      const hasCharacterAsset = assets.some((a) => a.type === 'character');
      const hasExplicitMouthRest = /嘴唇|闭合|lips at rest/i.test(shotBodyText);
      const seedanceDialogueTurns = parseDialogueTurns(shot.dialogue ?? '');
      const seedanceDialogueFormatted = seedanceDialogueTurns
        .map((t) => (t.speaker ? `${t.speaker}说「${t.text}」` : `「${t.text}」`))
        .join('；');
      const dialogueLine = seedanceDialogueFormatted
        ? `对白与口型同步：${seedanceDialogueFormatted}，情绪与面部肌肉同步（仅开口者发声，其余人物嘴唇自然闭合静止）。`
        : hasCharacterAsset && !hasExplicitMouthRest
        ? '静息口型锁定：未开口角色嘴唇自然闭合静止。'
        : '';
      const audioLines = [
        `环境音层：${scene?.weather || '室内'}自然环境底噪全程连续`,
        shot.audioNotes?.trim()
          ? `关键音效层：${shot.audioNotes.trim()}`
          : '关键音效层：仅在物理接触完成瞬间触发对应写实音效',
        seedanceDialogueFormatted ? `人声对白层：${seedanceDialogueFormatted}，清晰贴耳` : '',
        `非写实配乐锁定（D2）：${lockedMusicCue}`,
        `声音规范：${soul.aestheticDna.defaultAudioRule}`,
      ].filter(Boolean);

      const adaptedPrompt = [
        '[STYLE LOCK]',
        `① 一句话风格锁定：${soul.promptRecipe.stylePrefix ? `${soul.promptRecipe.stylePrefix} · ` : ''}${scene ? `${scene.title}·${scene.timeOfDay}·${scene.weather}` : project.title}——${shot.visualStyle || project.visualConstitution.visualGrammar}`,
        `② 色调与色温配额：${shot.colorPalette || project.visualConstitution.colorScript}（配额：${locks.colorTempQuota.join(' / ') || project.visualConstitution.colorTempSpec}）`,
        `③ 质感：${soul.aestheticDna.mediumStyle}`,
        `④ 摄影技术锁定：${soul.aestheticDna.cinemaTechLockEn}（${fovDeg}° 离散FOV）`,
        lightingBlock,
        `⑥ 运动物理锁定：${soul.aestheticDna.motionPhysics}`,
        `⑦ 主体声明：仅出现本镜锁定主体（${assets.map((a) => a.name).join('、') || '见正文'}），保持材质与轮廓严格一致`,
        '',
        '[参考图锚定]',
        ...(anchorLines.length > 0 ? anchorLines : ['（未绑定参考图，当前为纯文生 T2V 模式）']),
        '',
        '[空间与站位声明]',
        `${scene?.spatialLayout || shot.spatialRelation} · 轴线：${shot.axisSide} · 视线：${shot.eyelineDirection} · ${promptVersion.continuityConstraints || '保持跨镜站位与道具连续'}`,
        '',
        `CLIP — ${shot.code} ${shot.title}（单镜独立生成 · ${shot.durationSec}s · ${shot.narrativeGroupId || 'single_shot'}）`,
        `Shot ${resolveShotOrderIndex(project, resolveShotEpisode(project, shot), shot)}（${fovDeg}° FOV·${shot.shotScale}·${shot.cameraPosition}·${shot.cameraAngle}·${shot.cameraMovement}）`,
        `【0s-${shot.durationSec}s】${framingText}。${shot.action}；${perfSeedanceText}。${dialogueLine}`,
        `末态：${shot.outPoint || '动作自然落稳，保持当前朝向与视线。'}`,
        '',
        '[BGM & 声音设计]',
        ...audioLines,
        ...(promptVersion.negativeConstraints.trim() ? ['', '[NEGATIVE]', promptVersion.negativeConstraints] : []),
      ].join('\n');

      return {
        providerId: 'seedance_2_5',
        providerName: 'Seedance 2.5 / 即梦 · V8 五段式',
        adaptedPrompt,
        adaptedNegative: promptVersion.negativeConstraints,
        parameters: {
          aspectRatio: project.aspectRatio,
          durationSec: Math.min(shot.durationSec, 30),
          fovDeg,
          referenceCount: assets.length,
          lightAuthorityMode: Boolean(masterSceneRef),
          clipGroupId: shot.narrativeGroupId || 'single_shot',
        },
        warnings,
      };
    },
  },
  {
    config: {
      id: 'minimax_h3',
      name: 'MiniMax H3 · 多模态英文结构',
      vendor: 'MiniMax H3 Multimodal Compiler',
      status: 'prompt_compiler',
      supportedAspectRatios: ['16:9', '2.39:1', '9:16'],
      maxDurationSec: 15,
      promptFormatNote:
        '按 MiniMax H3 官方规范输出纯英文结构（T2VA/I2VA/Ref2VA），不混入尾部对照噪声；界面支持一键中英双栏对照。',
      supportsNegativePrompt: false,
      supportsChineseNative: false,
      supportsReferenceImages: true,
    },
    adaptPrompt({ project, shot, promptVersion, cartridge }) {
      const warnings: string[] = [];
      const negItems = promptVersion.negativeConstraints
        .split(/[；;。\n,，]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (negItems.length > 0) {
        warnings.push(`本镜负面约束未随 H3 词交付：${negItems.length} 条`);
      }
      const episode = resolveShotEpisode(project, shot);
      const assets = getLinkedAssets(project, shot);
      const durationFormatted = shot.durationSec.toFixed(2);
      const mode = assets.length >= 2 ? 'Ref2VA' : assets.length === 1 ? 'I2VA' : 'T2VA';
      const shotOrder = resolveShotOrderIndex(project, episode, shot);
      const fovDeg = resolveShotFovDeg(shot);

      if (shot.durationSec < 4 || shot.durationSec > 15) {
        warnings.push(`MiniMax H3 支持 4–15 秒，当前镜头时长为 ${shot.durationSec}s，建议调整时长或拆镜。`);
      }

      const perfMirror = shot.performanceBeat
        ? formatPerformanceFromBeat(shot.performanceBeat)
        : shot.performance;
      const chineseMirror = [
        `=== 中文对照版（${mode} · ${durationFormatted}s · ${fovDeg}° FOV）===`,
        assets.length > 0
          ? `主体映射：\n${assets
              .map(
                (a, idx) =>
                  `<Subject ${idx + 1}> = ${a.name}（${a.code}，来自 <Picture ${idx + 1}>）${a.summary?.trim() ? `：${a.summary.trim()}` : ''}`
              )
              .join('\n')}`
          : '',
        `[Shot ${shotOrder}] 实拍光学质感，${fovDeg}° FOV · ${shot.shotScale}，机位：${shot.cameraPosition}（${shot.cameraAngle}），运镜：${shot.cameraMovement}。`,
        `画面与站位：${shot.composition}，${shot.subjectPlacement}；空间关系：${shot.spatialRelation}；轴线：${shot.axisSide}；视线：${shot.eyelineDirection}。`,
        `表演与动作：${perfMirror}；${shot.action}。`,
        shot.dialogue ? `台词：${shot.dialogue}` : '',
        `光影与色彩：${shot.lighting}；${shot.colorPalette}。`,
        shot.audioNotes ? `音效：${shot.audioNotes}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      const cachedEn = promptVersion.providerPromptsEn?.minimax_h3;
      const rawCached =
        cachedEn?.prompt?.trim() && cachedEn.sourceHash === promptVersion.sourceHash
          ? cachedEn.prompt.trim()
          : undefined;

      // D1: Compiler always injects deterministic subject_definitions template, [Shot 1], 6/3 structure & D2 music lock
      const adaptedPrompt = compileMinimaxH3Prompt({
        project,
        episode,
        shot,
        cartridge: cartridge ?? project.pinnedCartridgeSnapshot,
        rawLlmH3Prompt: rawCached,
      });

      if (hasUntranslatedH3Chinese(adaptedPrompt)) {
        warnings.push('正文仍含中文分镜字段，重新拆镜或提交出片时将自动补全纯英文 H3 提示词。');
      }
      for (const issue of validateH3PromptCompliance(
        project,
        episode,
        shot,
        adaptedPrompt,
        cartridge ?? project.pinnedCartridgeSnapshot
      )) {
        if (
          issue.kind === 'subject_not_referenced_in_body' ||
          issue.kind === 'subject_role_mismatch' ||
          issue.kind === 'summary_missing_subjects' ||
          issue.kind === 'orphan_paragraph_in_description' ||
          issue.kind === 'speaker_id_missing' ||
          issue.kind === 'empty_dialogue_tag' ||
          issue.kind === 'dialogue_clumped' ||
          issue.kind === 'description_word_count' ||
          issue.kind === 'style_opening_missing'
        ) {
          warnings.push(issue.message);
        }
      }

      return {
        providerId: 'minimax_h3',
        providerName: 'MiniMax H3 · 多模态英文结构',
        adaptedPrompt,
        adaptedNegative: '（MiniMax H3 不使用独立负面词栏，请确保正文为纯正向视觉描述）',
        chinesePrompt: chineseMirror,
        parameters: {
          mode,
          shotOrder,
          fovDeg,
          durationSec: durationFormatted,
          aspectRatio: project.aspectRatio,
          referenceCount: assets.length,
        },
        warnings,
      };
    },
  },
  {
    config: {
      id: 'first_frame_still',
      name: '首帧静态生图 · 定格瞬间编译器',
      vendor: 'First-Frame Keyframe Compiler',
      status: 'prompt_compiler',
      supportedAspectRatios: ['16:9', '2.39:1', '9:16', '4:3'],
      maxDurationSec: 1,
      promptFormatNote:
        '专用于 I2V/FL2V 首帧静态图生成：锁定固定地标、景别机位、前中后景、身体朝向与视线及道具定格姿势，去除连续过程感。',
      supportsNegativePrompt: true,
      supportsChineseNative: true,
      supportsReferenceImages: true,
    },
    adaptPrompt({ project, shot, promptVersion }) {
      const warnings: string[] = [];
      const scene = resolveShotScene(project, shot);
      const assets = getLinkedAssets(project, shot);
      if (/(随后|然后|接着|转身走向|跑出)/.test(shot.action)) {
        warnings.push('镜头动作含连续过程词（随后/然后/跑出），生首帧图时请仅保留动作起点定格瞬间。');
      }

      const adaptedPrompt = [
        `【静态定格首帧 · ${shot.code}】`,
        `画幅与风格：${project.aspectRatio}，实拍电影剧照，${shot.visualStyle || project.visualConstitution.visualGrammar}。`,
        `场景与固定地标：${scene ? `${scene.title}（${scene.intExt}·${scene.timeOfDay}·${scene.weather}）` : ''}，${scene?.spatialLayout || shot.spatialRelation}。`,
        `机位与构图：${shot.shotScale}，${shot.cameraPosition}，${shot.cameraAngle}；${shot.composition}；主体位置：${shot.subjectPlacement}。`,
        `人物定格姿态：动作起拍瞬间（${shot.inPoint || '首帧静止定格'}），身体与视线：${shot.eyelineDirection}，状态：${shot.performance}。`,
        `锁定资产：${assets.map((a) => `${a.name}（${a.code}）`).join('、') || '见正文'}。`,
        `光色与质感：${shot.lighting}，${shot.colorPalette}，真实光学景深，暗部保留纹理。`,
        `连续性锁定：${promptVersion.continuityConstraints || '保持地标、服装与道具初始位置准确'}。`,
      ].join('\n');

      return {
        providerId: 'first_frame_still',
        providerName: '首帧静态生图 · 定格瞬间编译器',
        adaptedPrompt,
        adaptedNegative: promptVersion.negativeConstraints,
        parameters: {
          aspectRatio: project.aspectRatio,
          frameType: 'keyframe_still',
          referenceCount: assets.length,
        },
        warnings,
      };
    },
  },
  {
    config: {
      id: 'mock_cinema_gen_v1',
      name: 'CinemaGen Adapter（Mock 通道）',
      vendor: 'Provider Adapter Interface v1.1',
      status: 'ready_mock',
      supportedAspectRatios: ['16:9', '2.39:1', '9:16'],
      maxDurationSec: 10,
      promptFormatNote: '转换为 [CAMERA]/[FRAME]/[CONTINUITY] 分段格式；不支持 4:3 画幅且要求单段 ≤10s，任何舍弃均显式进入 warnings。',
      supportsNegativePrompt: true,
      supportsChineseNative: false,
      supportsReferenceImages: true,
    },
    adaptPrompt({ project, shot, promptVersion }) {
      const warnings: string[] = [];
      if (promptVersion.isManualOverride) {
        warnings.push('人工改稿版本已生效，适配层直接透传人工定稿内容。');
      }
      if (!this.config.supportsChineseNative && /[\u4e00-\u9fa5]/.test(promptVersion.masterPrompt)) {
        warnings.push('中文提示词尚未翻译为英文，目标模型原生对英文遵循度更高（未静默改写原文）。');
      }
      if (shot.durationSec > 10) {
        warnings.push(`镜头时长 ${shot.durationSec}s 超出 CinemaGen 单段上限（10s），已截断参数为 10s。`);
      }
      if (!this.config.supportedAspectRatios.includes(project.aspectRatio)) {
        warnings.push(`不支持 ${project.aspectRatio} 画幅，参数已回退为 16:9（请在后期遮幅）。`);
      }

      const adaptedPrompt = [
        `[CAMERA] ${shot.shotScale} | ${shot.cameraAngle} | ${shot.cameraMovement}`,
        `[FRAME] ${promptVersion.masterPrompt}`,
        `[CONTINUITY] ${promptVersion.continuityConstraints}`,
        `[OPTICS] Aspect ${project.aspectRatio === '4:3' ? '16:9' : project.aspectRatio}, ${Math.min(shot.durationSec, 10)}s`,
      ].join('\n');

      return {
        providerId: this.config.id,
        providerName: this.config.name,
        adaptedPrompt,
        adaptedNegative: promptVersion.negativeConstraints,
        parameters: {
          aspect_ratio: project.aspectRatio === '4:3' ? '16:9' : project.aspectRatio,
          duration: Math.min(shot.durationSec, 10),
          motion_level: shot.cameraMovement === '固定机位' ? 'low' : 'medium',
          reference_lock: true,
        },
        warnings,
      };
    },
  },
  {
    config: {
      id: 'mock_motion_flow_v2',
      name: 'MotionFlow Adapter（Mock 通道）',
      vendor: 'Provider Adapter Interface v1.1',
      status: 'ready_mock',
      supportedAspectRatios: ['16:9', '9:16', '4:3'],
      maxDurationSec: 8,
      promptFormatNote: '无独立 negative_prompt 参数栏，单段上限 8s 且不支持 2.39:1，所有降级与未交付项均逐条记入 warnings。',
      supportsNegativePrompt: false,
      supportsChineseNative: true,
      supportsReferenceImages: true,
    },
    adaptPrompt({ project, shot, promptVersion }) {
      const warnings: string[] = [];
      if (promptVersion.isManualOverride) {
        warnings.push('采用人工改稿生效版本。');
      }
      if (promptVersion.negativeConstraints.trim()) {
        warnings.push('目标通道不支持独立负面参数字段，负面约束未单独交付（已附注至提示词末尾，效果弱于独立字段）。');
      }
      if (shot.durationSec > 8) {
        warnings.push(`镜头时长 ${shot.durationSec}s 超出 MotionFlow 8s 上限，已截断为 8s。`);
      }
      if (project.aspectRatio === '2.39:1') {
        warnings.push('不支持 2.39:1 变形宽银幕，已回退为 16:9 输出。');
      }

      const adaptedPrompt = [
        `Sequence (${shot.inPoint} → ${shot.outPoint}): ${promptVersion.masterPrompt}`,
        `Continuity: ${promptVersion.continuityConstraints}`,
        promptVersion.negativeConstraints ? `Avoid: ${promptVersion.negativeConstraints}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      return {
        providerId: this.config.id,
        providerName: this.config.name,
        adaptedPrompt,
        adaptedNegative: '（未单独交付：已降级内联至主词末尾，详见 warnings）',
        parameters: {
          frame_ratio: project.aspectRatio === '2.39:1' ? '16:9' : project.aspectRatio,
          clip_seconds: Math.min(shot.durationSec, 8),
          camera_track: shot.cameraMovement,
        },
        warnings,
      };
    },
  },
];

export function getProviderAdapter(providerId: string): VideoProviderAdapter {
  return (
    VIDEO_PROVIDER_ADAPTERS.find((a) => a.config.id === providerId) ??
    VIDEO_PROVIDER_ADAPTERS[0]
  );
}

export function createMockGenerationJob(
  project: Project,
  episodeId: string,
  shot: Shot,
  providerId: string,
  adaptation: ProviderPromptAdaptation
): MockGenerationJob {
  return {
    id: `JOB-${Date.now().toString(36).toUpperCase()}`,
    projectId: project.id,
    episodeId,
    shotId: shot.id,
    shotCode: shot.code,
    providerId,
    providerName: adaptation.providerName,
    promptVersion: shot.activePromptVersion,
    adaptedPrompt: adaptation.adaptedPrompt,
    warnings: adaptation.warnings,
    status: 'validated_mock',
    createdAt: new Date().toISOString(),
  };
}

/**
 * Compiles a multi-shot CLIP delivery group into a single continuous time-coded video prompt
 * (e.g. 【0s-4s】Shot 1 ... 【4s-9s】Shot 2 ...) driven by the active cartridge's Soul.
 */
export function compileClipGroupPrompt(
  project: Project,
  episode: Episode,
  group: ClipDeliveryGroup,
  cartridge: SkillCartridge | null,
  options?: { mode?: 'timecode' | 'state_chain' }
): string {
  const mode = options?.mode ?? 'timecode';
  const soul = resolveCartridgeSoul(cartridge ?? project.pinnedCartridgeSnapshot);
  const groupShots = group.shotIds
    .map((id) => episode.shots.find((s) => s.id === id))
    .filter((s): s is Shot => Boolean(s));
  if (groupShots.length === 0) return '';

  const scene = episode.scenes.find((s) => s.id === group.sceneId);
  const uniqueAssetIds = Array.from(new Set(groupShots.flatMap((s) => s.linkedAssetIds)));
  const assets = uniqueAssetIds
    .map((id) => (project.assets ?? []).find((a) => a.id === id))
    .filter((a): a is Asset => Boolean(a));

  const anchorLines = assets.map((asset, idx) => {
    const slot = `{{Image ${idx + 1}}}`;
    if (asset.type === 'location') {
      return `${slot}：仅提供场景「${asset.name}」的空间层次与光照参考——机位由正文定义（camera angle defined by the shot text only）。`;
    }
    if (
      isCharacterTurnaroundAssetType(asset.type) ||
      asset.referenceAuthority === 'character_sheet_ignore_studio_bg'
    ) {
      return `${slot}：仅提供「${asset.name}」（${asset.code}）定妆参考（左大特写+中无头正面+右背面三视图），图内棚拍灰底与柔光一律忽略。`;
    }
    return `${slot}：仅提供「${asset.name}」（${asset.code}，${asset.summary}）外观与材质锚定。`;
  });

  const firstShot = groupShots[0];
  const lastShot = groupShots[groupShots.length - 1];
  const geoLines = [
    `空间主轴与地标（镜头视角）：${scene?.spatialLayout || firstShot.spatialRelation}`,
    `180° 轴线锁定：${firstShot.axisSide} · 默认视线：${firstShot.eyelineDirection}`,
    `光源与色温锚定：${scene?.lightingNote || firstShot.lighting}`,
  ];
  const handoffLine = `首秒定场：${firstShot.inPoint || '首帧先定全员站位与主光方向'} → 本条末态交接：${lastShot.outPoint || '动作自然落稳，保持当前朝向与视线'}`;

  let cursor = 0;
  const timelineBlocks = groupShots.map((sh, idx) => {
    const start = Math.round(cursor);
    cursor += sh.durationSec;
    const end = Math.max(start + 1, Math.round(cursor));
    const turns = parseDialogueTurns(sh.dialogue ?? '');
    const dialogueStr = turns
      .map((t) => (t.speaker ? `${t.speaker}说「${t.text}」` : `「${t.text}」`))
      .join('；');
    const dialoguePart = dialogueStr ? ` 对白：${dialogueStr}` : '';
    const audioPart = sh.audioNotes?.trim() ? ` 音效：${sh.audioNotes.trim()}` : '';
    const bodyCore = `${sh.composition}，${sh.subjectPlacement}。${sh.action}；${sh.performance}。${dialoguePart}${audioPart}`;
    if (mode === 'state_chain') {
      return [
        `Shot ${idx + 1} [${sh.code}]（${sh.shotScale} · ${sh.cameraPosition} · ${sh.cameraMovement}）`,
        `起始：${sh.inPoint || '承接上一拍自然起势'} · ${bodyCore}`,
        `末态：${sh.outPoint || '动作自然落稳'}（转场：${sh.editTransition || 'HARD CUT'}）`,
      ].join('\n');
    }
    return [
      `Shot ${idx + 1} [${sh.code}]（${sh.shotScale} · ${sh.cameraPosition} · ${sh.cameraMovement}）`,
      `【${start}s-${end}s】${bodyCore}`,
      `衔接出点：${sh.outPoint || '动作自然落稳'}（转场：${sh.editTransition || 'HARD CUT'}）`,
    ].join('\n');
  });

  const negativeFloor = Array.from(
    new Set([
      ...soul.aestheticDna.extraNegativeConstraints,
      'subtitles, captions, on-screen text, watermarks（无字幕文字水印）',
      'characters looking at the camera（人物不看镜头）',
    ])
  );

  return [
    `[CLIP 多镜连续时间轴 · ${group.groupId} · 共 ${group.totalDurationSec}s · ${mode === 'state_chain' ? '状态链精细版' : '时间码结构版'}]`,
    `风格与质感：${soul.promptRecipe.stylePrefix ? `${soul.promptRecipe.stylePrefix} · ` : ''}${soul.aestheticDna.mediumStyle}`,
    `摄影锁定：${soul.aestheticDna.cinemaTechLockEn}`,
    `物理运动锁定：${soul.aestheticDna.motionPhysics}`,
    `场景与轴线：${scene ? `${scene.title}（${scene.intExt}·${scene.timeOfDay}·${scene.weather}）` : group.sceneId} · ${group.reason}`,
    ...(anchorLines.length > 0 ? ['', '[参考图锚定]', ...anchorLines] : []),
    '',
    '[GEO 场景地板锁]',
    ...geoLines,
    '',
    '[空间终局与首尾交接]',
    handoffLine,
    '',
    '[时间轴分镜]',
    timelineBlocks.join('\n\n'),
    '',
    `[声音规范] ${soul.aestheticDna.defaultAudioRule}`,
    '',
    '[NEGATIVE]',
    negativeFloor.join('；'),
  ].join('\n');
}
