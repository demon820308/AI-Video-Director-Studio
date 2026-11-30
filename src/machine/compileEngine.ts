import type {
  Asset,
  Episode,
  MockGenerationJob,
  Project,
  PromptVersion,
  ProviderAdapterConfig,
  Shot,
  SkillCartridge,
} from '../types/studio';
import { resolveCartridgeSoul } from '../packages/baseSouls';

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
  return shot.linkedAssetIds
    .map((id) => project.assets.find((a) => a.id === id))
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

/**
 * Deterministic Master Prompt Compiler (PRD 3.5).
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

  const assetLines = assets.map((asset) => {
    const stateOverride =
      shot.assetStates?.[asset.id]?.trim() || shot.assetStates?.[asset.name]?.trim();
    if (stateOverride) {
      return `${asset.name}（${asset.code}，本镜状态：${stateOverride}）`;
    }
    const keyAttrs = Object.entries(asset.attributes)
      .filter(([, val]) => Boolean(val?.trim()))
      .slice(0, 3)
      .map(([k, v]) => `${k}：${v}`)
      .join('，');
    return `${asset.name}（${asset.code}，${keyAttrs || asset.summary}）`;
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
  ].filter(Boolean);

  const parts = [
    soul.promptRecipe.stylePrefix ? `【风格锚点】${soul.promptRecipe.stylePrefix}。` : '',
    `【景别与机位】${shot.shotScale}，${shot.cameraPosition}，${shot.cameraAngle}，运镜：${shot.cameraMovement}。`,
    `【场景与空间】${scene ? `${scene.title}（${scene.intExt} · ${scene.timeOfDay} · ${scene.weather}）` : '待绑定场景'}；空间关系：${shot.spatialRelation}；构图与主体位置：${shot.composition}，${shot.subjectPlacement}。`,
    `【主体动作与表演】${shot.action}；表演细节：${shot.performance}；情绪基调：${shot.emotion}；视线方向：${shot.eyelineDirection}。`,
    audioParts.length > 0 ? `【声音与对白】${audioParts.join('；')}。` : '',
    soulDirectiveParts.length > 0 ? `【创作重点】${soulDirectiveParts.join('；')}。` : '',
    assetLines.length > 0 ? `【锁定视觉资产】${assetLines.join('；')}。` : '',
    `【光影与摄影规范】光线：${shot.lighting}；色彩：${shot.colorPalette}；光学档位：光比 ${project.visualConstitution.lightingRatio} / 色温 ${project.visualConstitution.colorTempSpec} / 焦段 ${project.visualConstitution.focalLengthSpec}；画幅：${project.aspectRatio}。`,
  ].filter(Boolean);

  const masterPrompt = parts.join('\n');
  const negativeDerived = deriveNegativeConstraints(project, shot, cartridge);

  const continuityConstraints = [
    `轴线约束：${shot.axisSide}，视线保持${shot.eyelineDirection}`,
    shot.continuityNotes ? `衔接事实：${shot.continuityNotes}` : '',
    project.visualConstitution.continuityRules
      ? `视觉宪法连续性：${project.visualConstitution.continuityRules}`
      : '',
  ]
    .filter(Boolean)
    .join('；');

  // Include ALL compiled inputs in sourceHash so any upstream mutation marks prompt stale
  const hashBasis = JSON.stringify({
    aspectRatio: project.aspectRatio,
    cartridgeSoul: {
      stylePrefix: soul.promptRecipe.stylePrefix,
      mediumStyle: soul.aestheticDna.mediumStyle,
      soulDirectives: soulDirectiveParts,
    },
    vc: {
      lightingRatio: project.visualConstitution.lightingRatio,
      colorTempSpec: project.visualConstitution.colorTempSpec,
      focalLengthSpec: project.visualConstitution.focalLengthSpec,
      continuityRules: project.visualConstitution.continuityRules,
    },
    scene: scene
      ? {
          title: scene.title,
          intExt: scene.intExt,
          timeOfDay: scene.timeOfDay,
          weather: scene.weather,
        }
      : null,
    shot: {
      shotScale: shot.shotScale,
      cameraPosition: shot.cameraPosition,
      cameraAngle: shot.cameraAngle,
      cameraMovement: shot.cameraMovement,
      composition: shot.composition,
      subjectPlacement: shot.subjectPlacement,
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
      manualNegativeAdditions: shot.manualNegativeAdditions ?? '',
    },
    assets: assets.map((a) => ({ id: a.id, version: a.version, attributes: a.attributes })),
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
  maxClipSec: number
): ClipDeliveryGroup[] {
  const sorted = [...shots].sort((a, b) => {
    if (a.sceneId !== b.sceneId) return a.sceneId.localeCompare(b.sceneId);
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
    .replace(/<d>[\s\S]*?<\/d>/g, '')
    .replace(/["“「『][^"”」』]*["”」』]/g, '');
  return /[\u4e00-\u9fa5]/.test(stripped);
}

export const MINIMAX_H3_TRANSLATE_SYSTEM_PROMPT = [
  'You are an expert MiniMax H3 (Hailuo / FreeVideo) multimodal video prompt compiler.',
  'Convert each input shot into a 100% pure, idiomatic English MiniMax H3 prompt strictly matching the official h3-prompt-writing contract:',
  '1. For mode "Ref2VA", output EXACTLY these 6 headings on their own lines separated by one blank line, in order: subject_definitions:, summary:, retention_analysis:, detailed_description:, overall_soundscape:, non_diegetic_music:.',
  '2. For mode "I2VA" or "T2VA", output EXACTLY these 3 headings on their own lines separated by one blank line, in order: integrated_multimodal_description:, overall_soundscape:, non_diegetic_music:.',
  '3. ZERO Chinese/CJK characters are allowed anywhere in the output except inside <d>[Chinese] ...</d> spoken dialogue or "..." visible on-screen text. Transliterate Chinese person names (e.g., 陈默 -> Chen Mo) and translate ALL location names, prop names, scene titles, camera positions, lens specs, actions, expressions, lighting, colors, and soundscape into natural cinematic English.',
  '4. Keep ONLY spoken dialogue verbatim in its original language inside <d>[Chinese] ...</d> (with speaker IDs like (S1), (S2)) and visible on-screen text verbatim inside double quotes "...".',
  '5. In Ref2VA, preserve <Subject N> and <Picture N> numbering, include any turnaround-sheet extraction notes inside subject_definitions:, and actively refer to subjects as <Subject 1>, <Subject 2>, etc. inside detailed_description: instead of raw names.',
  '6. Start detailed_description (or integrated_multimodal_description) with [Shot 1]. Use positive visual phrasing instead of negation words (e.g., "everyone else listens with lips closed and at rest", "plain unmarked surfaces"). Keep non_diegetic_music as N/A unless music is requested.',
  '7. Return strictly a JSON object { "items": [{ "shotId": "...", "prompt": "..." }] } with no markdown fences.',
].join('\n');

export const MINIMAX_H3_SHOT_FIELD_RULE = [
  '铁律 5（同步直出纯英文 MiniMax H3 Prompt 字段 minimaxH3PromptEn）：每个镜头除中文字段外，必须同时生成 minimaxH3PromptEn 字符串：',
  '- 若 linkedAssetIds.length >= 2（Ref2VA），严格按顺序输出 6 段（空行分隔）：subject_definitions:、summary:、retention_analysis:、detailed_description:、overall_soundscape:、non_diegetic_music:（无音乐填 N/A）；若 linkedAssetIds.length <= 1，输出 3 段：integrated_multimodal_description:、overall_soundscape:、non_diegetic_music:。',
  '- 除 <d>[Chinese] ...</d> 对白和 "..." 画面文字外，其余视觉/人名(音译)/场景/道具/运镜/光色/音效必须 100% 使用地道英文，不得夹杂任何汉字；角色与道具按 linkedAssetIds 顺序编为 <Subject 1>.. 和 <Picture 1>..，并在 detailed_description 中直接使用 <Subject N> 指代主体；角色/服装三视图资产须在 subject_definitions 说明仅提取五官发型与穿搭、忽略中性灰背景与三视图拼版；正文以 [Shot 1] 开头并用正向描述替代否定词。',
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
  for (const ep of project.episodes) {
    const sc = ep.scenes.find((s) => s.id === shot.sceneId);
    if (sc) return sc;
  }
  return undefined;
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

      const framingText = [shot.composition, shot.subjectPlacement].filter(Boolean).join('，');
      const hasCharacterAsset = assets.some((a) => a.type === 'character');
      const hasExplicitMouthRest = /嘴唇|闭合|lips at rest/i.test(shotBodyText);
      const dialogueLine = shot.dialogue?.trim()
        ? `对白与口型同步：角色自然开口说出「${shot.dialogue.trim()}」，情绪与面部肌肉同步（仅开口者发声，其余人物嘴唇自然闭合静止）。`
        : hasCharacterAsset && !hasExplicitMouthRest
        ? '静息口型锁定：未开口角色嘴唇自然闭合静止。'
        : '';
      const audioLines = [
        `环境音层：${scene?.weather || '室内'}自然环境底噪全程连续`,
        shot.audioNotes?.trim()
          ? `关键音效层：${shot.audioNotes.trim()}`
          : '关键音效层：仅在物理接触完成瞬间触发对应写实音效',
        shot.dialogue?.trim() ? `人声对白层：「${shot.dialogue.trim()}」清晰贴耳` : '',
        `声音规范：${soul.aestheticDna.defaultAudioRule}`,
      ].filter(Boolean);

      const adaptedPrompt = [
        '[STYLE LOCK]',
        `① 一句话风格锁定：${soul.promptRecipe.stylePrefix ? `${soul.promptRecipe.stylePrefix} · ` : ''}${scene ? `${scene.title}·${scene.timeOfDay}·${scene.weather}` : project.title}——${shot.visualStyle || project.visualConstitution.visualGrammar}`,
        `② 色调：${shot.colorPalette || project.visualConstitution.colorScript}`,
        `③ 质感：${soul.aestheticDna.mediumStyle}`,
        `④ 摄影技术锁定：${soul.aestheticDna.cinemaTechLockEn}`,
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
        `Shot 1（${shot.shotScale}·${shot.cameraPosition}·${shot.cameraAngle}·${shot.cameraMovement}）`,
        `【0s-${shot.durationSec}s】${framingText}。${shot.action}；${shot.performance}。${dialogueLine}`,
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
    adaptPrompt({ project, shot, promptVersion }) {
      const warnings: string[] = [];
      const negItems = promptVersion.negativeConstraints
        .split(/[；;。\n,，]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (negItems.length > 0) {
        warnings.push(`本镜负面约束未随 H3 词交付：${negItems.length} 条`);
      }
      const scene = resolveShotScene(project, shot);
      const assets = getLinkedAssets(project, shot);
      const durationFormatted = shot.durationSec.toFixed(2);
      const motionEn = mapCameraMovementToEn(shot.cameraMovement);
      const mode = assets.length >= 2 ? 'Ref2VA' : assets.length === 1 ? 'I2VA' : 'T2VA';

      if (shot.durationSec < 4 || shot.durationSec > 15) {
        warnings.push(`MiniMax H3 支持 4–15 秒，当前镜头时长为 ${shot.durationSec}s，建议调整时长或拆镜。`);
      }

      const replaceAssetNamesWithSubjects = (text: string): string => {
        if (!text) return text;
        const pairs = assets
          .map((a, idx) => ({ name: a.name?.trim(), tag: `<Subject ${idx + 1}>` }))
          .filter((p): p is { name: string; tag: string } => Boolean(p.name))
          .sort((a, b) => b.name.length - a.name.length);
        let out = text;
        for (const { name, tag } of pairs) {
          if (out.includes(name)) {
            out = out.split(name).join(tag);
          }
        }
        return out;
      };

      const chineseMirror = [
        `=== 中文对照版（${mode} · ${durationFormatted}s）===`,
        assets.length > 0
          ? `主体映射：\n${assets
              .map(
                (a, idx) =>
                  `<Subject ${idx + 1}> = ${a.name}（${a.code}，来自 <Picture ${idx + 1}>）${a.summary?.trim() ? `：${a.summary.trim()}` : ''}`
              )
              .join('\n')}`
          : '',
        `[Shot 1] 实拍电影质感，${shot.shotScale}，机位：${shot.cameraPosition}（${shot.cameraAngle}），运镜：${shot.cameraMovement}。`,
        `画面与站位：${shot.composition}，${shot.subjectPlacement}；空间关系：${shot.spatialRelation}；轴线：${shot.axisSide}；视线：${shot.eyelineDirection}。`,
        `动作与表演：${shot.action}；${shot.performance}。`,
        shot.dialogue ? `台词：${shot.dialogue}` : '',
        `光影与色彩：${shot.lighting}；${shot.colorPalette}。`,
        shot.audioNotes ? `音效：${shot.audioNotes}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      const cachedEn = promptVersion.providerPromptsEn?.minimax_h3;
      let adaptedPrompt = '';

      if (cachedEn?.prompt?.trim() && cachedEn.sourceHash === promptVersion.sourceHash) {
        adaptedPrompt = cachedEn.prompt.trim();
      } else if (mode === 'Ref2VA') {
        const subjectDefs = assets.map((a, idx) => {
          const cleanSummary = a.summary?.trim();
          const roleNote =
            isCharacterTurnaroundAssetType(a.type) ||
            a.referenceAuthority === 'character_sheet_ignore_studio_bg'
              ? ' Extract only facial features, hair, and full outfit from this multi-view turnaround sheet; ignore the neutral grey studio backdrop and panel layout.'
              : a.type === 'location'
                ? ' Spatial layout and natural lighting reference only.'
                : '';
          const desc = cleanSummary ? `, ${cleanSummary}` : '';
          return `<Subject ${idx + 1}> is ${a.name} (${a.code}) from <Picture ${idx + 1}>${desc}.${roleNote}`;
        });
        const retentionLines = assets.map(
          (a, idx) =>
            `<Subject ${idx + 1}> (appears in [Shot 1]): fully_preserved - appearance and key features from <Picture ${idx + 1}>.`
        );
        const boundSpatial = replaceAssetNamesWithSubjects(shot.spatialRelation);
        const boundAction = replaceAssetNamesWithSubjects(shot.action);
        const boundPerf = replaceAssetNamesWithSubjects(shot.performance);
        const sceneLabelEn =
          scene?.title && !/[\u4e00-\u9fa5]/.test(scene.title) ? ` in ${scene.title}` : '';
        const axisEn = mapAxisSideToEn(shot.axisSide);
        const eyelineEn = mapEyelineToEn(shot.eyelineDirection);
        adaptedPrompt = [
          'subject_definitions:',
          ...subjectDefs,
          '',
          `summary: [reference generation] A ${durationFormatted}s live-action cinematic ${shot.shotScale} shot${sceneLabelEn} preserving all referenced subjects and spatial continuity.`,
          '',
          'retention_analysis:',
          ...retentionLines,
          '',
          `detailed_description: [Shot 1] Live-action, cinematic, ${shot.shotScale} framing (${shot.cameraAngle}, ${shot.cameraPosition}). ${motionEn}. Spatial layout: ${boundSpatial}; axis: ${axisEn}; eyeline: ${eyelineEn}. Action and performance: ${boundAction}; ${boundPerf}. Everyone else listens with lips closed and at rest. Lighting and grade: ${shot.lighting}; ${shot.colorPalette}.`,
          '',
          'overall_soundscape: Natural ambient room tone and subtle physical foley strictly aligned to the on-screen action timeline.',
          '',
          'non_diegetic_music: N/A',
        ].join('\n');
      } else {
        const leadRef = mode === 'I2VA' ? 'Starting from <Picture 1>, ' : '';
        adaptedPrompt = [
          `integrated_multimodal_description: [Shot 1] ${leadRef}Live-action, cinematic, ${shot.shotScale} shot (${shot.cameraPosition}, ${shot.cameraAngle}). ${motionEn}. Framing: ${shot.composition}, ${shot.subjectPlacement}. Action & performance: ${shot.action}; ${shot.performance}. Everyone else listens with lips closed and at rest. Lighting: ${shot.lighting}; palette: ${shot.colorPalette}. Continuity: ${promptVersion.continuityConstraints || 'Maintain consistent wardrobe, hands, and eyeline'}.`,
          '',
          'overall_soundscape: Natural ambient room tone and subtle physical foley strictly aligned to the on-screen action timeline.',
          '',
          'non_diegetic_music: N/A',
        ].join('\n');
      }

      if (hasUntranslatedH3Chinese(adaptedPrompt)) {
        warnings.push('正文仍含中文分镜字段，重新拆镜或提交出片时将自动补全纯英文 H3 提示词。');
      }

      return {
        providerId: 'minimax_h3',
        providerName: 'MiniMax H3 · 多模态英文结构',
        adaptedPrompt,
        adaptedNegative: '（MiniMax H3 不使用独立负面词栏，请确保正文为纯正向视觉描述）',
        chinesePrompt: chineseMirror,
        parameters: {
          mode,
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
    .map((id) => project.assets.find((a) => a.id === id))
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
    const start = cursor;
    const end = cursor + sh.durationSec;
    cursor = end;
    const dialoguePart = sh.dialogue?.trim() ? ` 对白：「${sh.dialogue.trim()}」` : '';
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
