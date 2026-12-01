import type {
  Asset,
  Episode,
  EpisodeStructureLock,
  ExpositionVetoRecord,
  Project,
  Scene,
  SceneDurationAllocation,
  Shot,
  SkillCartridge,
  StateLedgerEntry,
} from '../types/studio';
import { formatLocationSpatialBaseline } from './assetVisionEngine';
import { resolveGlobalCraftLocks } from './compileEngine';

export interface LiteraryScriptSceneBlock {
  order: number;
  heading: string;
  body: string;
}

export interface LiteraryFidelityIssue {
  id: string;
  kind:
    | 'missing_literary_script'
    | 'scene_structure_mismatch'
    | 'scene_out_of_script'
    | 'asset_out_of_script'
    | 'prop_out_of_script'
    | 'dialogue_out_of_script';
  fieldPath: string;
  targetType: 'episode' | 'scene' | 'shot';
  targetId: string;
  targetLabel: string;
  detail: string;
  suggestedFix: string;
}

export interface StateLedgerIssue {
  id: string;
  kind:
    | 'missing_provenance'
    | 'location_mismatch'
    | 'shot_location_mismatch'
    | 'state_unregistered'
    | 'unknown_ledger_ref'
    | 'shot_missing_ledger_ref'
    | 'unclosed_state_line'
    | 'whitespace_missing_reason';
  severity: 'critical' | 'warning';
  fieldPath: string;
  targetType: 'episode' | 'scene' | 'shot';
  targetId: string;
  targetLabel: string;
  detail: string;
  suggestedFix: string;
  ledgerEntryId?: string;
}

export interface StructureReconciliationResult {
  hasLock: boolean;
  totalTargetSec: number;
  totalActualSec: number;
  deviationSec: number;
  deviationRatio: number;
  signedDeviationPct: number;
  tolerancePct: number;
  withinTolerance: boolean;
  twistAnchorMatched: boolean;
  twistAnchorDetail?: string;
  sceneDrifts: Array<{
    sceneId: string;
    sceneTitle: string;
    allocatedSec: number;
    actualSec: number;
    deviationPct: number;
  }>;
}

export interface ExpositionVetoViolation {
  id: string;
  targetType: 'scene' | 'shot';
  targetId: string;
  targetLabel: string;
  fieldPath: string;
  quoteText: string;
  audiovisualEvidence: string;
  overlapTokens: string[];
  detail: string;
}

const DIALOGUE_STOPWORDS = new Set([
  '我们',
  '你们',
  '他们',
  '她们',
  '它们',
  '这个',
  '那个',
  '这些',
  '那些',
  '什么',
  '怎么',
  '为什么',
  '哪里',
  '这里',
  '那里',
  '现在',
  '刚才',
  '已经',
  '还是',
  '但是',
  '因为',
  '所以',
  '如果',
  '可以',
  '不能',
  '不会',
  '没有',
  '不是',
  '就是',
  '这样',
  '那样',
  '一下',
  '一直',
  '其实',
  '原来',
  '好像',
  '难道',
  '必须',
  '应该',
  '自己',
  '别人',
  '看看',
  '听听',
  '说道',
  '开口',
]);

const LOCATION_ENTITY_NOUNS = [
  '走廊',
  '电梯',
  '天台',
  '地下室',
  '咖啡馆',
  '咖啡厅',
  '餐厅',
  '病房',
  '医院',
  '车库',
  '码头',
  '客厅',
  '卧室',
  '卫生间',
  '楼道',
  '办公室',
  '酒吧',
  '街道',
  '车站',
  '公园',
  '厨房',
  '书房',
  '仓库',
  '旅馆',
  '超市',
  '地铁站',
  '广场',
  '小巷',
  '巷口',
  '电话亭',
  '钟表铺',
  '广播站',
  '控制室',
  '直播间',
];

const PROP_ENTITY_NOUNS = [
  '手电筒',
  '手枪',
  '匕首',
  '钥匙',
  '手机',
  '戒指',
  '钱包',
  '雨伞',
  '透明伞',
  '怀表',
  '挂钟',
  '磁带',
  '耳机',
  '电脑',
  '笔记本',
  '录音机',
  '开盘机',
  '酒杯',
  '咖啡杯',
  '信封',
  '相框',
  '汽车',
  '自行车',
  '香烟',
  '打火机',
  '药瓶',
  '文件袋',
  '报纸',
  '护照',
  '行李箱',
];

const EXPOSITION_MARKER_REGEX =
  /(这盘|这卷|这块|这枚|意味着|也就是说|换句话说|听到了吗|你看得出|其实这是|原来这是|上面写着|正在倒转|正在逆向|已经湿透|已经被|划破了|划裂了|停在了)/;

// ---------- S1: Writers' Room Literary Script Fidelity ----------

/**
 * S1: Resolves the authoritative faithful script strictly from `project.story.literaryScript`.
 * Multi-episode scripts split by `## 第 N 集` / `## EP-0N` headings select the active episode block.
 */
const CN_NUM_MAP: Record<string, number> = {
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};

function parseEpisodeHeadingNum(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) return String(Number(trimmed));
  if (CN_NUM_MAP[trimmed]) return String(CN_NUM_MAP[trimmed]);
  if (trimmed.startsWith('十')) {
    const rest = trimmed.slice(1);
    return String(10 + (CN_NUM_MAP[rest] ?? 0));
  }
  return undefined;
}

export function resolveEpisodeLiterarySource(project: Project, episode?: Episode): string {
  const full = project.story?.literaryScript?.trim() ?? '';
  if (!full) return '';
  if (!episode) return full;

  const epHeadingRegex = /^#{0,4}\s*(?:第\s*([0-9一二三四五六七八九十]+)\s*集|EP-?0?(\d+))[^\n]*$/gim;
  const matches = Array.from(full.matchAll(epHeadingRegex));
  if (matches.length === 0) return full;

  const targetNum = String(episode.order || Number(episode.id.replace(/\D/g, '')) || 1);
  for (let i = 0; i < matches.length; i += 1) {
    const m = matches[i];
    const epNum = parseEpisodeHeadingNum(m[1]) || (m[2] ? String(Number(m[2])) : undefined);
    if (epNum === targetNum) {
      const start = m.index ?? 0;
      const end = i + 1 < matches.length ? matches[i + 1].index ?? full.length : full.length;
      return full.slice(start, end).trim();
    }
  }
  return episode.inputScript?.trim() || full;
}

/**
 * Extracts explicit scene heading blocks from a literary script (`## 第一场 ...`, `SC-01 ...`).
 */
export function extractLiteraryScriptScenes(literarySource: string): LiteraryScriptSceneBlock[] {
  const text = literarySource.trim();
  if (!text) return [];
  const headingRegex =
    /^(?:#{1,4}\s*)?(?:第\s*[一二三四五六七八九十百\d]+\s*[场幕]|SC-\d+|场次\s*\d+)[^\n]*$/gim;
  const matches = Array.from(text.matchAll(headingRegex));
  if (matches.length === 0) return [];

  return matches.map((m, idx) => {
    const start = m.index ?? 0;
    const headingEnd = start + m[0].length;
    const nextStart = idx + 1 < matches.length ? matches[idx + 1].index ?? text.length : text.length;
    return {
      order: idx + 1,
      heading: m[0].replace(/^#{1,4}\s*/, '').trim(),
      body: text.slice(headingEnd, nextStart).trim(),
    };
  });
}

function extractCoreNameTokens(name: string): string[] {
  const cleaned = name
    .replace(/（[^）]*）/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/^(?:CHR|LOC|PRP|WRD)-\d+\s*/i, '')
    .trim();
  const parts = cleaned
    .split(/[·・\-—/\s,，、]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  if (cleaned.length >= 2 && !parts.includes(cleaned)) {
    parts.unshift(cleaned);
  }
  return Array.from(new Set(parts));
}

function hasAnchorInSource(source: string, candidateName: string): boolean {
  if (!candidateName.trim()) return true;
  if (source.includes(candidateName.trim())) return true;
  const tokens = extractCoreNameTokens(candidateName);
  for (const tok of tokens) {
    if (source.includes(tok)) return true;
    // Allow 2-char suffix/stem matches (e.g. "旧气象广播站控制室" vs "旧广播站控制室")
    if (tok.length >= 4) {
      for (let i = 0; i <= tok.length - 3; i += 1) {
        const sub = tok.slice(i, i + 3);
        if (source.includes(sub)) return true;
      }
    }
  }
  return false;
}

function collectGroundedAssetLexicon(project: Project): string {
  const chunks: string[] = [];
  for (const a of project.assets) {
    if (a.visualFacts) {
      chunks.push(...(a.visualFacts.verifiedDescriptors ?? []));
      if (a.visualFacts.locationFacts) {
        chunks.push(
          a.visualFacts.locationFacts.leftRightAnchors,
          a.visualFacts.locationFacts.doorWindowPositions,
          a.visualFacts.locationFacts.furnitureOrientation
        );
      }
      if (a.visualFacts.characterFacts) {
        chunks.push(
          a.visualFacts.characterFacts.outfitCutAndColor,
          a.visualFacts.characterFacts.hairStyleAndColor
        );
      }
      if (a.visualFacts.propFacts) {
        chunks.push(a.visualFacts.propFacts.actualColorFinish, a.visualFacts.propFacts.surfaceText);
      }
    }
    for (const sp of a.subParts ?? []) {
      chunks.push(sp.name, sp.visualSpec);
    }
    for (const sv of a.stateVariants ?? []) {
      chunks.push(sv.stateName, sv.visualFacts);
    }
  }
  return chunks.filter(Boolean).join(' ');
}

/**
 * S1: Verifies that scene breakdown & shots remain strictly faithful to `project.story.literaryScript`
 * with zero out-of-script scenes, locations, props, characters, or dialogue.
 */
export function verifyLiteraryScriptFidelity(
  project: Project,
  episode: Episode
): LiteraryFidelityIssue[] {
  const issues: LiteraryFidelityIssue[] = [];
  const fullLiterary = project.story?.literaryScript?.trim() ?? '';
  if (!fullLiterary) {
    return issues;
  }

  const epLiterary = resolveEpisodeLiterarySource(project, episode);
  const literaryScenes = extractLiteraryScriptScenes(epLiterary);
  const assetById = new Map(project.assets.map((a) => [a.id, a]));
  const groundedLexicon = collectGroundedAssetLexicon(project);

  // 1. Scene structure parity with literaryScript
  if (literaryScenes.length > 0 && episode.scenes.length > 0 && episode.scenes.length !== literaryScenes.length) {
    issues.push({
      id: `s1-struct-${episode.id}`,
      kind: 'scene_structure_mismatch',
      fieldPath: `${episode.id}.scenes`,
      targetType: 'episode',
      targetId: episode.id,
      targetLabel: `${episode.id} · ${episode.title}`,
      detail: `S1 拆场场次数（${episode.scenes.length} 场）与编剧定版稿场次结构（${literaryScenes.length} 场）不一致。`,
      suggestedFix: `按编剧定版稿场次结构重新拆场或合并/补齐至 ${literaryScenes.length} 场。`,
    });
  }

  // 2. Out-of-script scene locations & referenced assets
  for (let i = 0; i < episode.scenes.length; i += 1) {
    const sc = episode.scenes[i];
    const boundLoc = sc.locationAssetId ? assetById.get(sc.locationAssetId) : undefined;
    const correspondingScriptBlock = literaryScenes[i]
      ? `${literaryScenes[i].heading}\n${literaryScenes[i].body}`
      : epLiterary;

    if (boundLoc && !hasAnchorInSource(epLiterary, boundLoc.name) && !hasAnchorInSource(fullLiterary, boundLoc.name)) {
      issues.push({
        id: `s1-scene-loc-${episode.id}-${sc.id}`,
        kind: 'scene_out_of_script',
        fieldPath: `${episode.id}.scenes.${sc.id}.locationAssetId`,
        targetType: 'scene',
        targetId: sc.id,
        targetLabel: `${episode.id} / ${sc.id} · ${sc.title}`,
        detail: `场次 ${sc.id} 绑定的场景资产「${boundLoc.name}」未在编剧定版稿中出现（S1 禁止拆场新增定版稿外场景）。`,
        suggestedFix: '更换为编剧定版稿中存在的场景资产，或先回编剧层修订定版稿。',
      });
    }

    const sceneText = `${sc.title} ${sc.scriptSegment}`;
    if (literaryScenes.length === episode.scenes.length && literaryScenes[i]) {
      const block = literaryScenes[i];
      const blockText = `${block.heading} ${block.body}`;
      if (block.body.length >= 10) {
        const sceneTokens = extractContentTokens(`${sc.title} ${sc.scriptSegment} ${boundLoc?.name ?? ''}`);
        const matchedBlock = sceneTokens.some((tok) => blockText.includes(tok));
        if (!matchedBlock) {
          issues.push({
            id: `s1-scene-align-${episode.id}-${sc.id}`,
            kind: 'scene_out_of_script',
            fieldPath: `${episode.id}.scenes.${sc.id}.scriptSegment`,
            targetType: 'scene',
            targetId: sc.id,
            targetLabel: `${episode.id} / ${sc.id} · ${sc.title}`,
            detail: `场次 ${sc.id} 内容与编剧定版稿对应场次「${block.heading}」无共同实体或情节锚点（S1）。`,
            suggestedFix: `将 ${sc.id} 对齐回编剧定版稿「${block.heading}」。`,
          });
        }
      }
    }

    for (const quoteMatch of sc.scriptSegment.matchAll(/[「“『]([^」”』]{4,})[」”』]/g)) {
      const qTokens = extractContentTokens(quoteMatch[1]);
      if (qTokens.length >= 2 && !qTokens.some((tok) => fullLiterary.includes(tok))) {
        issues.push({
          id: `s1-scene-dialogue-${episode.id}-${sc.id}`,
          kind: 'dialogue_out_of_script',
          fieldPath: `${episode.id}.scenes.${sc.id}.scriptSegment`,
          targetType: 'scene',
          targetId: sc.id,
          targetLabel: `${episode.id} / ${sc.id} · ${sc.title}`,
          detail: `场次 ${sc.id} 出现了定版稿外新增对白「${quoteMatch[1]}」（S1 严禁新增定版稿外台词）。`,
          suggestedFix: '删除定版稿外新增台词，严格忠于编剧定版稿。',
        });
        break;
      }
    }

    for (const locNoun of LOCATION_ENTITY_NOUNS) {
      if (
        sceneText.includes(locNoun) &&
        !epLiterary.includes(locNoun) &&
        !fullLiterary.includes(locNoun) &&
        !(boundLoc && hasAnchorInSource(epLiterary, boundLoc.name) && boundLoc.name.includes(locNoun))
      ) {
        issues.push({
          id: `s1-loc-noun-${episode.id}-${sc.id}-${locNoun}`,
          kind: 'scene_out_of_script',
          fieldPath: `${episode.id}.scenes.${sc.id}.title`,
          targetType: 'scene',
          targetId: sc.id,
          targetLabel: `${episode.id} / ${sc.id} · ${sc.title}`,
          detail: `场次 ${sc.id} 出现定版稿外场景实体「${locNoun}」，违反 S1 零新增实体准则。`,
          suggestedFix: `删除定版稿外场景「${locNoun}」，严格按定版稿场次合并回原有空间。`,
        });
        break;
      }
    }

    for (const refId of sc.referencedAssetIds) {
      const ast = assetById.get(refId);
      if (!ast || ast.type === 'location') continue;
      if (!hasAnchorInSource(fullLiterary, ast.name)) {
        issues.push({
          id: `s1-scene-asset-${episode.id}-${sc.id}-${ast.id}`,
          kind: 'asset_out_of_script',
          fieldPath: `${episode.id}.scenes.${sc.id}.referencedAssetIds`,
          targetType: 'scene',
          targetId: sc.id,
          targetLabel: `${episode.id} / ${sc.id} · ${sc.title}`,
          detail: `场次 ${sc.id} 引用了定版稿中未出现的主体/道具「${ast.code} ${ast.name}」。`,
          suggestedFix: '移除定版稿外资产引用，仅保留编剧定版稿明确出场的人物与道具。',
        });
      }
    }

    for (const propNoun of PROP_ENTITY_NOUNS) {
      if (
        sc.scriptSegment.includes(propNoun) &&
        !correspondingScriptBlock.includes(propNoun) &&
        !fullLiterary.includes(propNoun) &&
        !groundedLexicon.includes(propNoun)
      ) {
        issues.push({
          id: `s1-scene-prop-${episode.id}-${sc.id}-${propNoun}`,
          kind: 'prop_out_of_script',
          fieldPath: `${episode.id}.scenes.${sc.id}.scriptSegment`,
          targetType: 'scene',
          targetId: sc.id,
          targetLabel: `${episode.id} / ${sc.id} · ${sc.title}`,
          detail: `场次 ${sc.id} 剧本段落新增了定版稿外道具「${propNoun}」。`,
          suggestedFix: `从 ${sc.id} scriptSegment 中删去定版稿外道具「${propNoun}」。`,
        });
        break;
      }
    }
  }

  // 3. Out-of-script props, assets, and dialogue in Shots
  const literaryHasExplicitQuotes = /[「“『][^」”』]{2,}[」”』]|(?:^|\n)[^：\n]{1,10}[：:]/.test(
    fullLiterary
  );
  for (const shot of episode.shots) {
    for (const assetId of shot.linkedAssetIds) {
      const ast = assetById.get(assetId);
      if (!ast) continue;
      if (!hasAnchorInSource(fullLiterary, ast.name)) {
        issues.push({
          id: `s1-shot-asset-${episode.id}-${shot.id}-${ast.id}`,
          kind: 'asset_out_of_script',
          fieldPath: `${episode.id}.shots.${shot.code}.linkedAssetIds`,
          targetType: 'shot',
          targetId: shot.id,
          targetLabel: `${episode.id} / ${shot.code}`,
          detail: `镜头 ${shot.code} 关联了定版稿外实体「${ast.code} ${ast.name}」。`,
          suggestedFix: '移除该定版稿外资产引用，严格忠于编剧定版稿。',
        });
      }
    }

    const shotText = `${shot.title} ${shot.action}`;
    for (const propNoun of PROP_ENTITY_NOUNS) {
      if (
        shotText.includes(propNoun) &&
        !fullLiterary.includes(propNoun) &&
        !groundedLexicon.includes(propNoun)
      ) {
        issues.push({
          id: `s1-shot-prop-${episode.id}-${shot.id}-${propNoun}`,
          kind: 'prop_out_of_script',
          fieldPath: `${episode.id}.shots.${shot.code}.action`,
          targetType: 'shot',
          targetId: shot.id,
          targetLabel: `${episode.id} / ${shot.code}`,
          detail: `镜头 ${shot.code} 新增了编剧定版稿中不存在的道具「${propNoun}」。`,
          suggestedFix: `移除「${propNoun}」或仅描写定版稿与已定版资产中的实体。`,
        });
        break;
      }
    }

    const dialogueText = shot.dialogue?.trim() ?? '';
    if (dialogueText.length >= 4) {
      const dTokens = extractContentTokens(dialogueText);
      const anyOverlap = dTokens.some((tok) => fullLiterary.includes(tok));
      if (!anyOverlap && (literaryHasExplicitQuotes || dTokens.length >= 2)) {
        issues.push({
          id: `s1-shot-dialogue-${episode.id}-${shot.id}`,
          kind: 'dialogue_out_of_script',
          fieldPath: `${episode.id}.shots.${shot.code}.dialogue`,
          targetType: 'shot',
          targetId: shot.id,
          targetLabel: `${episode.id} / ${shot.code}`,
          detail: `镜头 ${shot.code} 对白「${dialogueText}」在编剧定版稿中无出处（S1 不得新增定版稿外台词）。`,
          suggestedFix: '删去定版稿外自造台词，改为动作/声音呈现或严格引用定版稿对白。',
        });
      }
    }
  }

  return issues;
}

// ---------- S2 & S4: Structured State Ledger & Design White Space ----------

function findSceneBoundsForAsset(episode: Episode, assetId: string): { first?: string; last?: string } {
  let first: string | undefined;
  let last: string | undefined;
  const orderedScenes = [...episode.scenes].sort((a, b) => a.order - b.order);
  for (const sc of orderedScenes) {
    const inScene =
      sc.locationAssetId === assetId ||
      sc.referencedAssetIds.includes(assetId) ||
      episode.shots.some((sh) => sh.sceneId === sc.id && sh.linkedAssetIds.includes(assetId));
    if (inScene) {
      if (!first) first = sc.id;
      last = sc.id;
    }
  }
  return { first, last };
}

/**
 * S2: Synchronizes an episode's structured State Ledger covering:
 * - location_binding (A5)
 * - lighting_state
 * - prop_state (A4)
 * - wardrobe_accessory (A4/A6)
 * Preserves existing human-edited `resolvedInSceneId` and S4 `designWhiteSpace` registrations.
 */
export function syncEpisodeStateLedger(project: Project, episode: Episode): StateLedgerEntry[] {
  const existingById = new Map((episode.stateLedger ?? []).map((e) => [e.id, e]));
  const assetById = new Map(project.assets.map((a) => [a.id, a]));
  const orderedScenes = [...episode.scenes].sort((a, b) => a.order - b.order);
  const orderedShots = [...episode.shots].sort((a, b) => a.order - b.order);
  const entries: StateLedgerEntry[] = [];
  const addedIds = new Set<string>();

  for (const sc of orderedScenes) {
    const locId = `SL-LOC-${sc.id}`;
    const boundLoc = sc.locationAssetId ? assetById.get(sc.locationAssetId) : undefined;
    const prevLoc = existingById.get(locId);
    const baselineDesc = boundLoc
      ? `${boundLoc.code} ${boundLoc.name}${
          boundLoc.visualFacts?.locationFacts
            ? `（${formatLocationSpatialBaseline(boundLoc)}）`
            : ''
        }`
      : '未绑定定版场景资产';

    entries.push({
      id: locId,
      category: 'location_binding',
      subjectId: sc.id,
      subjectLabel: `${sc.id} · 场景资产绑定`,
      initialState: baselineDesc,
      currentState: sc.spatialLayout.trim() || baselineDesc,
      locationAssetId: sc.locationAssetId,
      introducedInSceneId: sc.id,
      resolvedInSceneId: prevLoc?.resolvedInSceneId ?? sc.id,
      sourceRef: boundLoc
        ? `${episode.id} / ${sc.id} / ${boundLoc.code}（A5）`
        : `${episode.id} / ${sc.id} / 未绑定`,
      ...(prevLoc?.designWhiteSpace ? { designWhiteSpace: prevLoc.designWhiteSpace } : {}),
      ...(prevLoc?.designWhiteSpaceReason
        ? { designWhiteSpaceReason: prevLoc.designWhiteSpaceReason }
        : {}),
    });
    addedIds.add(locId);

    const lightId = `SL-LGT-${sc.id}`;
    const prevLight = existingById.get(lightId);
    const sceneShots = orderedShots.filter((sh) => sh.sceneId === sc.id);
    const lastShotLight = sceneShots.at(-1)?.lighting?.trim();
    const initLight =
      sc.lightingNote.trim() ||
      project.routingSheet?.lightingDirection ||
      project.visualConstitution?.lightingRules ||
      '主光基线';

    entries.push({
      id: lightId,
      category: 'lighting_state',
      subjectId: sc.id,
      subjectLabel: `${sc.id} · 灯光状态`,
      initialState: initLight,
      currentState: lastShotLight || initLight,
      introducedInSceneId: sc.id,
      resolvedInSceneId: prevLight?.resolvedInSceneId ?? sc.id,
      sourceRef: `${episode.id} / ${sc.id} / 灯光与视觉宪法`,
      ...(prevLight?.designWhiteSpace ? { designWhiteSpace: prevLight.designWhiteSpace } : {}),
      ...(prevLight?.designWhiteSpaceReason
        ? { designWhiteSpaceReason: prevLight.designWhiteSpaceReason }
        : {}),
    });
    addedIds.add(lightId);
  }

  // Prop & Character wearable/wardrobe state lines
  const candidateAssetIds = new Set<string>([
    ...episode.castAssetIds,
    ...orderedScenes.flatMap((sc) => sc.referencedAssetIds),
    ...orderedShots.flatMap((sh) => sh.linkedAssetIds),
  ]);

  for (const asset of project.assets) {
    if (asset.type !== 'prop' && asset.type !== 'character' && asset.type !== 'wardrobe') continue;
    if (!candidateAssetIds.has(asset.id)) continue;

    const category = asset.type === 'prop' ? 'prop_state' : 'wardrobe_accessory';
    const prefix = asset.type === 'prop' ? 'SL-PRP' : 'SL-WRB';
    const entryId = `${prefix}-${asset.id}`;
    const prev = existingById.get(entryId);
    const bounds = findSceneBoundsForAsset(episode, asset.id);
    const firstSceneId = prev?.introducedInSceneId || bounds.first || orderedScenes[0]?.id || 'EP';
    const observedStates = orderedShots
      .map((sh) => ({
        sceneId: sh.sceneId,
        state: sh.assetStates?.[asset.id]?.trim() || sh.assetStates?.[asset.name]?.trim(),
      }))
      .filter((x): x is { sceneId: string; state: string } => Boolean(x.state));

    const firstVariant = asset.stateVariants?.[0];
    const initialState =
      prev?.initialState ||
      firstVariant?.stateName ||
      (asset.subParts?.length
        ? `${asset.name}（${asset.subParts.map((sp) => sp.name).join('、')}）基线`
        : '常态基线');
    const latestObserved = observedStates.at(-1);
    const currentState = latestObserved?.state || prev?.currentState || initialState;
    const matchedVariant = (asset.stateVariants ?? []).find(
      (sv) => sv.stateName.trim() === currentState.trim()
    );

    const hasOpenMutation = currentState !== initialState;
    const defaultResolved = hasOpenMutation ? undefined : bounds.last || firstSceneId;

    entries.push({
      id: entryId,
      category,
      subjectId: asset.id,
      subjectLabel:
        asset.type === 'prop'
          ? `${asset.code} ${asset.name}（道具状态）`
          : `${asset.code} ${asset.name}（穿戴与造型）`,
      initialState,
      currentState,
      ...(matchedVariant ? { stateVariantId: matchedVariant.id } : {}),
      introducedInSceneId: firstSceneId,
      resolvedInSceneId: prev?.resolvedInSceneId ?? defaultResolved,
      sourceRef:
        matchedVariant?.sourceRef ||
        firstVariant?.sourceRef ||
        `${asset.code} / ${asset.visualFacts ? 'A2事实表与A4变体表' : '资产档案'}`,
      ...(prev?.designWhiteSpace ? { designWhiteSpace: prev.designWhiteSpace } : {}),
      ...(prev?.designWhiteSpaceReason
        ? { designWhiteSpaceReason: prev.designWhiteSpaceReason }
        : {}),
    });
    addedIds.add(entryId);
  }

  // Keep any manually registered custom state lines (including S4 design white-space lines)
  for (const prev of episode.stateLedger ?? []) {
    if (!addedIds.has(prev.id)) {
      entries.push(prev);
    }
  }

  return entries;
}

/**
 * Resolves valid StateLedgerEntry IDs matching a shot's scene and linked assets.
 */
export function resolveDefaultShotLedgerRefs(
  episode: Episode,
  sceneId: string,
  linkedAssetIds: string[]
): string[] {
  const ledger = episode.stateLedger ?? [];
  if (ledger.length === 0) return [];
  const linkedSet = new Set(linkedAssetIds);
  return ledger
    .filter(
      (entry) =>
        (entry.category === 'location_binding' && entry.subjectId === sceneId) ||
        (entry.category === 'lighting_state' && entry.subjectId === sceneId) ||
        ((entry.category === 'prop_state' || entry.category === 'wardrobe_accessory') &&
          linkedSet.has(entry.subjectId))
    )
    .map((e) => e.id);
}

/**
 * S4: Marks an unclosed state ledger entry as intentional "设计留白" with mandatory rationale.
 */
export function markStateLineAsDesignWhiteSpace(
  ledger: StateLedgerEntry[],
  entryId: string,
  reason: string
): StateLedgerEntry[] {
  const cleanReason = reason.trim();
  if (!cleanReason) {
    throw new Error('登记 S4「设计留白」必须填写明确的创作理由。');
  }
  return ledger.map((entry) =>
    entry.id === entryId
      ? {
          ...entry,
          resolvedInSceneId: undefined,
          designWhiteSpace: true,
          designWhiteSpaceReason: cleanReason,
        }
      : entry
  );
}

/**
 * S2 & S4: Validates state ledger provenance, location binding alignment (A5),
 * A4 state-variant linkage, shot ledger references, and S4 white-space exemptions.
 */
export function validateStateLedgerCompliance(
  project: Project,
  episode: Episode
): StateLedgerIssue[] {
  const issues: StateLedgerIssue[] = [];
  const assetById = new Map(project.assets.map((a) => [a.id, a]));
  const sceneById = new Map(episode.scenes.map((s) => [s.id, s]));
  const ledger = episode.stateLedger ?? [];
  const ledgerById = new Map(ledger.map((e) => [e.id, e]));

  for (const entry of ledger) {
    if (!entry.sourceRef?.trim()) {
      issues.push({
        id: `s2-prov-${episode.id}-${entry.id}`,
        kind: 'missing_provenance',
        severity: 'critical',
        fieldPath: `${episode.id}.stateLedger.${entry.id}.sourceRef`,
        targetType: 'episode',
        targetId: episode.id,
        targetLabel: `${episode.id} / ${entry.subjectLabel}`,
        detail: `状态线「${entry.subjectLabel}」缺少出处 sourceRef，全片状态线必须逐条可追溯（S2）。`,
        suggestedFix: '补充该台账条目的 sourceRef 出处（场景/资产/A4变体表引用）。',
        ledgerEntryId: entry.id,
      });
    }

    if (entry.category === 'location_binding') {
      const sc = sceneById.get(entry.subjectId);
      const boundLoc = entry.locationAssetId ? assetById.get(entry.locationAssetId) : undefined;
      if (!entry.locationAssetId?.trim() || !boundLoc || boundLoc.type !== 'location') {
        issues.push({
          id: `s2-loc-empty-${episode.id}-${entry.id}`,
          kind: 'location_mismatch',
          severity: 'critical',
          fieldPath: `${episode.id}.stateLedger.${entry.id}.locationAssetId`,
          targetType: 'scene',
          targetId: sc?.id ?? episode.id,
          targetLabel: `${episode.id} / ${entry.subjectLabel}`,
          detail: `状态线台账「${entry.subjectLabel}」的 locationAssetId 为空或非有效场景资产（S2/A5）。`,
          suggestedFix: '为对应场次绑定有效的已定版场景资产并同步状态线台账。',
          ledgerEntryId: entry.id,
        });
      } else if (sc && sc.locationAssetId && sc.locationAssetId !== entry.locationAssetId) {
        issues.push({
          id: `s2-loc-misalign-${episode.id}-${entry.id}`,
          kind: 'location_mismatch',
          severity: 'critical',
          fieldPath: `${episode.id}.stateLedger.${entry.id}.locationAssetId`,
          targetType: 'scene',
          targetId: sc.id,
          targetLabel: `${episode.id} / ${sc.id}`,
          detail: `台账场景资产（${entry.locationAssetId}）与场次 ${sc.id} 绑定场景资产（${sc.locationAssetId}）错位（S2）。`,
          suggestedFix: '刷新状态线台账使场次与台账的 locationAssetId 严格一致。',
          ledgerEntryId: entry.id,
        });
      }
    }

    if (entry.category === 'prop_state' || entry.category === 'wardrobe_accessory') {
      const asset = assetById.get(entry.subjectId);
      const variants = asset?.stateVariants ?? [];
      if (
        asset &&
        variants.length > 0 &&
        entry.currentState.trim() &&
        !/^(?:常态基线|基线常态|常态)$/.test(entry.currentState.trim()) &&
        !entry.currentState.includes('基线')
      ) {
        const matched = variants.some((v) => v.stateName.trim() === entry.currentState.trim());
        if (!matched) {
          issues.push({
            id: `s2-var-${episode.id}-${entry.id}`,
            kind: 'state_unregistered',
            severity: 'critical',
            fieldPath: `${episode.id}.stateLedger.${entry.id}.currentState`,
            targetType: 'episode',
            targetId: episode.id,
            targetLabel: `${episode.id} / ${entry.subjectLabel}`,
            detail: `台账状态「${entry.currentState}」未在资产 ${asset.code} 的 A4 状态变体表中登记（S2/A4）。`,
            suggestedFix: '将该状态切换为已登记的 A4 变体名，或返回资产中心补登记。',
            ledgerEntryId: entry.id,
          });
        }
      }
    }

    // S4: Design white-space quota & exemption
    if (entry.designWhiteSpace && !entry.designWhiteSpaceReason?.trim()) {
      issues.push({
        id: `s4-noreason-${episode.id}-${entry.id}`,
        kind: 'whitespace_missing_reason',
        severity: 'critical',
        fieldPath: `${episode.id}.stateLedger.${entry.id}.designWhiteSpaceReason`,
        targetType: 'episode',
        targetId: episode.id,
        targetLabel: `${episode.id} / ${entry.subjectLabel}`,
        detail: `台账「${entry.subjectLabel}」已标记为「设计留白」，但缺少理由说明（S4）。`,
        suggestedFix: '补充该未闭环设计留白的创作理由。',
        ledgerEntryId: entry.id,
      });
    } else if (
      !entry.resolvedInSceneId?.trim() &&
      !entry.designWhiteSpace &&
      (entry.category === 'prop_state' ||
        entry.category === 'wardrobe_accessory' ||
        entry.category === 'lighting_state')
    ) {
      issues.push({
        id: `s2-unclosed-${episode.id}-${entry.id}`,
        kind: 'unclosed_state_line',
        severity: 'warning',
        fieldPath: `${episode.id}.stateLedger.${entry.id}.resolvedInSceneId`,
        targetType: 'episode',
        targetId: episode.id,
        targetLabel: `${episode.id} / ${entry.subjectLabel}`,
        detail: `状态线「${entry.subjectLabel}」（${entry.initialState} → ${entry.currentState}）尚未登记回收场次，且未标记为「设计留白」（S2/S4）。`,
        suggestedFix: '在台账中填写回收场次 resolvedInSceneId，或将其显式登记为「设计留白（附理由）」。',
        ledgerEntryId: entry.id,
      });
    }
  }

  // Shot-level checks: location misalignment & ledger refs
  for (const shot of episode.shots) {
    const sc = sceneById.get(shot.sceneId);
    if (sc?.locationAssetId) {
      const wrongLoc = shot.linkedAssetIds.find((id) => {
        const a = assetById.get(id);
        return a && a.type === 'location' && a.id !== sc.locationAssetId;
      });
      if (wrongLoc) {
        issues.push({
          id: `s2-shot-loc-${episode.id}-${shot.id}`,
          kind: 'shot_location_mismatch',
          severity: 'critical',
          fieldPath: `${episode.id}.shots.${shot.code}.linkedAssetIds`,
          targetType: 'shot',
          targetId: shot.id,
          targetLabel: `${episode.id} / ${shot.code}`,
          detail: `镜头 ${shot.code} 关联了场景资产 ${wrongLoc}，与所属场次 ${sc.id} 绑定的 ${sc.locationAssetId} 错位（S2）。`,
          suggestedFix: `将镜头关联场景资产统一为 ${sc.locationAssetId}。`,
        });
      }
    }

    if (ledger.length > 0) {
      const refs = shot.stateLedgerRefs ?? [];
      for (const refId of refs) {
        if (!ledgerById.has(refId)) {
          issues.push({
            id: `s2-badref-${episode.id}-${shot.id}-${refId}`,
            kind: 'unknown_ledger_ref',
            severity: 'critical',
            fieldPath: `${episode.id}.shots.${shot.code}.stateLedgerRefs`,
            targetType: 'shot',
            targetId: shot.id,
            targetLabel: `${episode.id} / ${shot.code}`,
            detail: `镜头 ${shot.code} 引用了台账中不存在的条目「${refId}」（S2）。`,
            suggestedFix: '清除无效台账引用并按所属场次与资产重新同步 stateLedgerRefs。',
          });
        }
      }
      if (refs.length === 0) {
        issues.push({
          id: `s2-noref-${episode.id}-${shot.id}`,
          kind: 'shot_missing_ledger_ref',
          severity: 'critical',
          fieldPath: `${episode.id}.shots.${shot.code}.stateLedgerRefs`,
          targetType: 'shot',
          targetId: shot.id,
          targetLabel: `${episode.id} / ${shot.code}`,
          detail: `镜头 ${shot.code} 未引用本集《状态线台账》（stateLedgerRefs 为空），禁止脱离台账临场记忆（S2）。`,
          suggestedFix: '为该镜头关联所属场次与出镜道具/人物的状态线台账引用。',
        });
      }
    }
  }

  return issues;
}

// ---------- S3: Locked Duration, Scene Ratio, Twist Anchor & ±5% Reconciliation ----------

export function formatSecToTimestamp(totalSec: number): string {
  const clamped = Math.max(0, Math.round(totalSec));
  const mm = Math.floor(clamped / 60);
  const ss = clamped % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

export function parseTimestampsInText(text: string): number[] {
  const found: number[] = [];
  for (const m of text.matchAll(/\b(\d{1,2}):([0-5]\d)\b/g)) {
    found.push(Number(m[1]) * 60 + Number(m[2]));
  }
  for (const m of text.matchAll(/(?:第\s*)?(\d+(?:\.\d+)?)\s*(?:秒|s\b)/gi)) {
    const val = Math.round(Number(m[1]));
    if (Number.isFinite(val) && !found.includes(val)) {
      found.push(val);
    }
  }
  return found;
}

/**
 * S3: Deterministically calculates & locks total duration, per-scene duration allocations,
 * target shot counts, and twist anchor position from cartridge budget + project.targetDurationSec.
 */
export function computeLockedEpisodeStructurePlan(
  project: Project,
  episode: Episode,
  cartridge: SkillCartridge | null,
  now = new Date().toISOString()
): EpisodeStructureLock {
  const rawTarget = Math.max(
    15,
    Math.round(project.targetDurationSec || cartridge?.budget.calibratedMaxDurationSec || 60)
  );
  const calibratedCap = cartridge?.budget.calibratedMaxDurationSec;
  const lockedTotalDurationSec = calibratedCap ? Math.min(rawTarget, calibratedCap) : rawTarget;

  const orderedScenes = [...episode.scenes].sort((a, b) => a.order - b.order);
  const n = orderedScenes.length;

  const avgShotsPerMin = cartridge
    ? (cartridge.budget.maxShotsPerMinuteDialogue + cartridge.budget.maxShotsPerMinuteAction) / 2
    : 14;

  const sceneAllocations: SceneDurationAllocation[] = [];
  let twistAnchorSceneId: string | undefined;
  let twistAnchorTimeSec: number | undefined;
  let twistAnchorLabel: string | undefined;

  if (n > 0) {
    // Structural dramatic weight curve (opening setup / escalation-twist / climax-resolution)
    const rawWeights = orderedScenes.map((sc, idx) => {
      const posRatio = n === 1 ? 0.5 : idx / (n - 1);
      const curveWeight =
        n === 1 ? 1 : posRatio >= 0.4 && posRatio <= 0.75 ? 1.2 : posRatio > 0.75 ? 1.05 : 0.9;
      const textWeight = Math.min(1.25, Math.max(0.85, (sc.scriptSegment?.trim().length || 40) / 60));
      return curveWeight * 0.7 + textWeight * 0.3;
    });
    const weightSum = rawWeights.reduce((acc, w) => acc + w, 0) || 1;
    const minPerScene = Math.min(8, Math.max(4, Math.floor(lockedTotalDurationSec / (n * 2))));

    const allocations = rawWeights.map((w) =>
      Math.max(minPerScene, Math.round((w / weightSum) * lockedTotalDurationSec))
    );
    const allocatedSum = allocations.reduce((acc, v) => acc + v, 0);
    const diff = lockedTotalDurationSec - allocatedSum;
    const adjustIdx = n === 1 ? 0 : Math.min(n - 1, Math.floor(n * 0.55));
    allocations[adjustIdx] = Math.max(minPerScene, allocations[adjustIdx] + diff);

    // Twist anchor lands near structural inflection (~55%-65% depending on scene count)
    const inflectionRatio = n === 1 ? 0.65 : n === 2 ? 0.55 : 0.6;
    twistAnchorTimeSec = Math.max(
      1,
      Math.min(lockedTotalDurationSec - 1, Math.round(lockedTotalDurationSec * inflectionRatio))
    );

    let cursor = 0;
    orderedScenes.forEach((sc, idx) => {
      const sec = allocations[idx];
      const startSec = cursor;
      const endSec = cursor + sec;
      cursor = endSec;
      if (!twistAnchorSceneId && twistAnchorTimeSec! >= startSec && twistAnchorTimeSec! <= endSec) {
        twistAnchorSceneId = sc.id;
      }
      sceneAllocations.push({
        sceneId: sc.id,
        sceneTitle: sc.title,
        allocatedSec: sec,
        ratioPct: Math.round((sec / lockedTotalDurationSec) * 1000) / 10,
        targetShotCount: Math.max(1, Math.round((sec / 60) * avgShotsPerMin * 0.85)),
        minSec: Math.round(sec * 0.95),
        maxSec: Math.round(sec * 1.05),
      });
    });

    if (!twistAnchorSceneId) {
      twistAnchorSceneId = orderedScenes[adjustIdx].id;
    }
    twistAnchorLabel = `${formatSecToTimestamp(twistAnchorTimeSec)}（${twistAnchorSceneId}）`;
  }

  return {
    locked: true,
    lockedAt: now,
    cartridgeId: cartridge?.manifest.id ?? project.cartridgeId,
    lockedTotalDurationSec,
    tolerancePct: 5,
    twistAnchorSceneId,
    twistAnchorTimeSec,
    twistAnchorLabel,
    sceneAllocations,
    lockedCraftLocks: resolveGlobalCraftLocks(project, episode, cartridge),
  };
}

export function applyStructureLockToEpisode(
  episode: Episode,
  lock: EpisodeStructureLock
): Episode {
  const allocMap = new Map(lock.sceneAllocations.map((a) => [a.sceneId, a]));
  return {
    ...episode,
    structureLock: lock,
    scenes: episode.scenes.map((sc) => {
      const alloc = allocMap.get(sc.id);
      return {
        ...sc,
        allocatedDurationSec: alloc?.allocatedSec ?? sc.allocatedDurationSec,
        isTwistAnchorScene: lock.twistAnchorSceneId === sc.id,
      };
    }),
  };
}

/**
 * Shared structural finalizer (S2 + S3): computes & locks total duration, scene ratios,
 * twist anchor position, and synchronizes the structured State Ledger.
 */
export function finalizeEpisodeStructureAndLedger(
  project: Project,
  episode: Episode,
  cartridge: SkillCartridge | null,
  now = new Date().toISOString()
): Episode {
  const lock = computeLockedEpisodeStructurePlan(project, episode, cartridge, now);
  const lockedEp = applyStructureLockToEpisode(episode, lock);
  const syncedLedger = syncEpisodeStateLedger(project, lockedEp);
  const hasTwistField = cartridge?.schema.fields.some(
    (f) => f.level === 'episode' && f.key === 'twistAnchor'
  );
  const existingTwist = lockedEp.typeExtensions?.twistAnchor?.trim() ?? '';
  const nextExtensions = { ...lockedEp.typeExtensions };
  if (hasTwistField && lock.twistAnchorLabel && !existingTwist) {
    nextExtensions.twistAnchor = `${lock.twistAnchorLabel} 核心反转落点`;
  }
  return {
    ...lockedEp,
    stateLedger: syncedLedger,
    typeExtensions: nextExtensions,
  };
}

/**
 * S3: Reconciles actual storyboard shot durations & twist anchor timeline against the locked structure plan.
 * Rejects any total duration deviation exceeding ±5% or twist anchor drift.
 */
export function reconcileEpisodeStructureDuration(
  project: Project,
  episode: Episode,
  cartridge: SkillCartridge | null
): StructureReconciliationResult {
  const lock = episode.structureLock;
  const hasLock = Boolean(lock?.locked);
  const totalTargetSec = hasLock
    ? lock!.lockedTotalDurationSec
    : Math.max(
        15,
        Math.round(
          cartridge?.budget.calibratedMaxDurationSec
            ? Math.min(project.targetDurationSec, cartridge.budget.calibratedMaxDurationSec)
            : project.targetDurationSec || 60
        )
      );
  const tolerancePct = lock?.tolerancePct ?? 5;
  const totalActualSec = episode.shots.reduce(
    (sum, sh) => sum + (Number.isFinite(sh.durationSec) ? sh.durationSec : 0),
    0
  );
  const deviationSec = totalActualSec - totalTargetSec;
  const deviationRatio = totalTargetSec > 0 ? Math.abs(deviationSec) / totalTargetSec : 0;
  const signedDeviationPct =
    totalTargetSec > 0 ? Math.round((deviationSec / totalTargetSec) * 1000) / 10 : 0;
  const withinTolerance = deviationRatio <= tolerancePct / 100;

  const sceneDrifts: StructureReconciliationResult['sceneDrifts'] = [];
  if (hasLock && lock) {
    const byScene = new Map<string, number>();
    for (const sh of episode.shots) {
      byScene.set(sh.sceneId, (byScene.get(sh.sceneId) ?? 0) + (sh.durationSec || 0));
    }
    for (const alloc of lock.sceneAllocations) {
      const actual = byScene.get(alloc.sceneId) ?? 0;
      if (actual > 0 && alloc.allocatedSec > 0) {
        const pct = Math.round(((actual - alloc.allocatedSec) / alloc.allocatedSec) * 1000) / 10;
        if (Math.abs(pct) > 15) {
          sceneDrifts.push({
            sceneId: alloc.sceneId,
            sceneTitle: alloc.sceneTitle ?? alloc.sceneId,
            allocatedSec: alloc.allocatedSec,
            actualSec: actual,
            deviationPct: pct,
          });
        }
      }
    }
  }

  let twistAnchorMatched = true;
  let twistAnchorDetail: string | undefined;
  if (hasLock && lock?.twistAnchorTimeSec !== undefined && lock.twistAnchorSceneId) {
    const tolSec = Math.max(3, Math.round(totalTargetSec * (tolerancePct / 100)));
    const twistExt = episode.typeExtensions?.twistAnchor?.trim() ?? '';
    if (twistExt) {
      const timestamps = parseTimestampsInText(twistExt);
      if (timestamps.length > 0) {
        const anyClose = timestamps.some(
          (ts) => Math.abs(ts - lock.twistAnchorTimeSec!) <= tolSec
        );
        if (!anyClose) {
          twistAnchorMatched = false;
          twistAnchorDetail = `分集反转锚点时间（${timestamps
            .map(formatSecToTimestamp)
            .join('、')}）与结构层锁定落点（${lock.twistAnchorLabel}，允许误差 ±${tolSec}s）不一致。`;
        }
      }
    }

    if (twistAnchorMatched && episode.shots.length > 0) {
      const orderedScenes = [...episode.scenes].sort((a, b) => a.order - b.order);
      const allScenesHaveShots =
        orderedScenes.length > 0 &&
        orderedScenes.every((sc) => episode.shots.some((sh) => sh.sceneId === sc.id));
      if (allScenesHaveShots) {
        let cursor = 0;
        let twistStart = 0;
        let twistEnd = 0;
        for (const sc of orderedScenes) {
          const scSec = episode.shots
            .filter((sh) => sh.sceneId === sc.id)
            .reduce((s, sh) => s + (sh.durationSec || 0), 0);
          if (sc.id === lock.twistAnchorSceneId) {
            twistStart = cursor;
            twistEnd = cursor + scSec;
            break;
          }
          cursor += scSec;
        }
        if (
          lock.twistAnchorTimeSec < twistStart - tolSec ||
          lock.twistAnchorTimeSec > twistEnd + tolSec
        ) {
          twistAnchorMatched = false;
          twistAnchorDetail = `反转场次 ${lock.twistAnchorSceneId} 实际累计时间窗（${formatSecToTimestamp(
            twistStart
          )}–${formatSecToTimestamp(twistEnd)}）偏离锁定反转落点 ${lock.twistAnchorLabel}。`;
        }
      }
    }
  }

  return {
    hasLock,
    totalTargetSec,
    totalActualSec,
    deviationSec,
    deviationRatio,
    signedDeviationPct,
    tolerancePct,
    withinTolerance,
    twistAnchorMatched,
    twistAnchorDetail,
    sceneDrifts,
  };
}

// ---------- S5: Exposition Veto (Show Don't Tell via Dialogue Pruning) ----------

function extractContentTokens(text: string): string[] {
  const tokens: string[] = [];
  const rawMatches = text.match(/[\u4e00-\u9fa5]{2,}|[A-Za-z0-9:_-]{2,}/g) ?? [];
  for (const chunk of rawMatches) {
    if (chunk.length <= 4) {
      if (!DIALOGUE_STOPWORDS.has(chunk)) tokens.push(chunk);
    } else {
      if (/^[\u4e00-\u9fa5]+$/.test(chunk)) {
        for (let i = 0; i <= chunk.length - 2; i += 2) {
          const bi = chunk.slice(i, i + 2);
          if (!DIALOGUE_STOPWORDS.has(bi)) tokens.push(bi);
        }
        if (chunk.length % 2 === 1) {
          const tail = chunk.slice(-2);
          if (!DIALOGUE_STOPWORDS.has(tail)) tokens.push(tail);
        }
      } else {
        tokens.push(chunk);
      }
    }
  }
  return Array.from(new Set(tokens));
}

function findSpokenOverlapWithEvidence(
  spokenText: string,
  evidenceText: string
): string[] {
  const spoken = spokenText.trim();
  const evidence = evidenceText.trim();
  if (!spoken || !evidence) return [];

  const spokenTokens = extractContentTokens(spoken);
  const hits = spokenTokens.filter((tok) => evidence.includes(tok));
  if (hits.length === 0) return [];

  const uniqueConcepts: string[] = [];
  for (const h of hits) {
    if (!uniqueConcepts.some((u) => u.includes(h) || h.includes(u))) {
      uniqueConcepts.push(h);
    }
  }
  const overlapRatio = hits.length / Math.max(1, spokenTokens.length);
  // Require explicit exposition phrasing with >=2 overlapping concepts, or heavy (>=3 concepts & >=45%) restatement
  // so normal narrative dialogue referencing on-screen people/props is never stripped.
  if (uniqueConcepts.length >= 3 && overlapRatio >= 0.45) {
    return uniqueConcepts;
  }
  if (uniqueConcepts.length >= 2 && EXPOSITION_MARKER_REGEX.test(spoken)) {
    return uniqueConcepts;
  }
  return [];
}

/**
 * S5: Automatically deletes redundant exposition dialogue lines from a scene's `scriptSegment`
 * when the same information is already evidenced by visual description or audio cues in that scene.
 */
export function pruneExpositionDialogueInSceneSegment(
  sceneId: string,
  scriptSegment: string,
  extraEvidenceContext = ''
): { cleanedScriptSegment: string; vetoes: ExpositionVetoRecord[] } {
  const text = scriptSegment.trim();
  if (!text) return { cleanedScriptSegment: scriptSegment, vetoes: [] };

  const quoteRegex = /(?:[^，。；;\n]{0,8}(?:说|道|喊|问道|低声说|解释道|宣布)[：:\s]*)?[「“『]([^」”』]{3,})[」”』]/g;
  const nonQuoteEvidence = `${text.replace(quoteRegex, ' ')} ${extraEvidenceContext}`.trim();
  const vetoes: ExpositionVetoRecord[] = [];

  let cleaned = text.replace(quoteRegex, (fullMatch, innerQuote: string) => {
    const overlap = findSpokenOverlapWithEvidence(innerQuote, nonQuoteEvidence);
    if (overlap.length > 0) {
      vetoes.push({
        sceneId,
        removedLine: fullMatch.trim(),
        audiovisualEvidence: nonQuoteEvidence.slice(0, 120),
        reason: `S5 解说否决：对白复述了已由声画实证的信息（重合锚点：${overlap.slice(0, 4).join('、')}）`,
      });
      return '';
    }
    return fullMatch;
  });

  if (vetoes.length > 0) {
    cleaned = cleaned
      .replace(/[，、；;]{2,}/g, '，')
      .replace(/\s*\n\s*\n+/g, '\n')
      .replace(/^[，。；;\s]+|[，；;\s]+$/g, '')
      .trim();
    return {
      cleanedScriptSegment: cleaned || '[对白已依 S5 解说否决删除，保留声画实证动作]',
      vetoes,
    };
  }

  return { cleanedScriptSegment: text, vetoes };
}

/**
 * S4: Summarizes intentional unclosed design white-space quota across the whole project.
 */
export function summarizeDesignWhiteSpaceQuota(project: Project): {
  totalWhiteSpaceCount: number;
  allReasonsProvided: boolean;
  entries: Array<{ episodeId: string; entry: StateLedgerEntry }>;
} {
  const entries: Array<{ episodeId: string; entry: StateLedgerEntry }> = [];
  for (const ep of project.episodes) {
    for (const entry of ep.stateLedger ?? []) {
      if (entry.designWhiteSpace) {
        entries.push({ episodeId: ep.id, entry });
      }
    }
  }
  return {
    totalWhiteSpaceCount: entries.length,
    allReasonsProvided: entries.every((x) => Boolean(x.entry.designWhiteSpaceReason?.trim())),
    entries,
  };
}

/**
 * S5: Detects whether a shot's dialogue line merely restates audiovisual evidence in action/audioNotes/scene.
 */
export function findShotExpositionOverlap(
  dialogue: string,
  action: string,
  audioNotes?: string,
  _sceneScriptSegment?: string
): string[] {
  const cleanDialogue = dialogue.trim();
  if (!cleanDialogue) return [];
  const avEvidence = [action, audioNotes].filter(Boolean).join(' ');
  return findSpokenOverlapWithEvidence(cleanDialogue, avEvidence);
}

/**
 * S5: Detects exposition dialogue lines that restate information already presented by visuals or audio.
 */
export function detectExpositionVetoViolations(
  project: Project,
  episode: Episode
): ExpositionVetoViolation[] {
  const violations: ExpositionVetoViolation[] = [];

  for (const sc of episode.scenes) {
    const quoteRegex = /[「“『]([^」”』]{3,})[」”』]/g;
    const nonQuoteContext = [
      sc.scriptSegment.replace(quoteRegex, ' '),
      sc.lightingNote,
      sc.spatialLayout,
    ]
      .filter(Boolean)
      .join(' ');

    for (const match of sc.scriptSegment.matchAll(quoteRegex)) {
      const inner = match[1];
      const overlap = findSpokenOverlapWithEvidence(inner, nonQuoteContext);
      if (overlap.length > 0) {
        violations.push({
          id: `s5-scene-${episode.id}-${sc.id}-${inner.slice(0, 10)}`,
          targetType: 'scene',
          targetId: sc.id,
          targetLabel: `${episode.id} / ${sc.id} · ${sc.title}`,
          fieldPath: `${episode.id}.scenes.${sc.id}.scriptSegment`,
          quoteText: match[0],
          audiovisualEvidence: nonQuoteContext.slice(0, 100),
          overlapTokens: overlap,
          detail: `场次 ${sc.id} 对白「${inner}」复述了画面/声音已实证呈现的信息（${overlap
            .slice(0, 4)
            .join('、')}），违反 S5 解说否决。`,
        });
      }
    }
  }

  const sceneMap = new Map(episode.scenes.map((s) => [s.id, s]));
  for (const shot of episode.shots) {
    const dialogue = shot.dialogue?.trim() ?? '';
    if (!dialogue) continue;
    const sc = sceneMap.get(shot.sceneId);
    const avEvidence = [
      shot.action,
      shot.audioNotes,
      shot.continuityNotes,
      sc?.scriptSegment?.replace(/[「“『][^」”』]{3,}[」”』]/g, ' '),
    ]
      .filter(Boolean)
      .join(' ');

    const overlap = findSpokenOverlapWithEvidence(dialogue, avEvidence);
    if (overlap.length > 0) {
      violations.push({
        id: `s5-shot-${episode.id}-${shot.id}`,
        targetType: 'shot',
        targetId: shot.id,
        targetLabel: `${episode.id} / ${shot.code}`,
        fieldPath: `${episode.id}.shots.${shot.code}.dialogue`,
        quoteText: dialogue,
        audiovisualEvidence: avEvidence.slice(0, 100),
        overlapTokens: overlap,
        detail: `镜头 ${shot.code} 台词「${dialogue}」复述了已由画面或音效实证的信息（${overlap
          .slice(0, 4)
          .join('、')}），须按 S5 解说否决删除。`,
      });
    }
  }

  return violations;
}
