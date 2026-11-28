import type {
  Asset,
  AssetType,
  AxisSide,
  CameraMovement,
  CharacterRelation,
  EyelineDirection,
  Project,
  ProjectBible,
  Scene,
  ScreenPosition,
  Shot,
  ShotScale,
  StoryBeat,
} from '../types/studio';
import { synthesizeAssetImagePrompt, synthesizeMasterPrompt } from './promptEngine';
import { parseJsonObject } from '../lib/llmClient';

export type StudioGenerationKind = 'bible' | 'story_scenes' | 'assets' | 'storyboard_shots';

export interface GeneratedBiblePayload {
  coreTheme: string;
  toneAndPacing: string;
  visualGrammar: string;
  colorScript: string;
  lightingRules: string;
  cameraRules: string;
  continuityRules: string;
  keyDecisions: Array<{
    topic: string;
    decision: string;
    rationale: string;
  }>;
}

export interface GeneratedStoryScenesPayload {
  logline: string;
  themeStatement: string;
  relations: Array<{
    from: string;
    to: string;
    relationship: string;
    tension: string;
  }>;
  beats: Array<{
    act: '第一幕' | '第二幕' | '第三幕';
    title: string;
    summary: string;
  }>;
  scenes: Array<{
    title: string;
    intExt: '内景' | '外景' | '内外景';
    timeOfDay: string;
    weather: string;
    lightingNote: string;
    dramaticGoal: string;
    spatialLayout: string;
    screenMap?: Record<string, ScreenPosition>;
    scriptSegment: string;
  }>;
}

export interface GeneratedAssetsPayload {
  assets: Array<{
    name: string;
    type: AssetType;
    summary: string;
    shortAnchor?: string;
    imagePrompt: string;
    tags: string[];
    attributes: Record<string, string>;
  }>;
}

export interface GeneratedShotsPayload {
  shots: Array<{
    title: string;
    narrativePurpose: string;
    shotScale: ShotScale;
    cameraPosition: string;
    cameraAngle: string;
    cameraMovement: CameraMovement;
    composition: string;
    subjectPlacement: string;
    action: string;
    performance: string;
    emotion: string;
    spatialRelation: string;
    handScreenMapping?: string;
    axisSide: AxisSide;
    eyelineDirection: EyelineDirection;
    lighting: string;
    colorPalette: string;
    editTransition: string;
    continuityNotes: string;
    durationSec: number;
    dialogue?: string;
    ambience?: string;
    sfx?: string;
    linkedAssetNames: string[];
    assetStates?: Record<string, string>;
    normalizationWarnings?: string[];
  }>;
}

export type StudioGenerationPreview =
  | { kind: 'bible'; data: GeneratedBiblePayload }
  | { kind: 'story_scenes'; data: GeneratedStoryScenesPayload }
  | { kind: 'assets'; data: GeneratedAssetsPayload }
  | { kind: 'storyboard_shots'; sceneId: string; sceneTitle: string; data: GeneratedShotsPayload };

const VALID_ACTS = new Set<StoryBeat['act']>(['第一幕', '第二幕', '第三幕']);
const VALID_INT_EXT = new Set<Scene['intExt']>(['内景', '外景', '内外景']);
const VALID_ASSET_TYPES = new Set<AssetType>(['character', 'location', 'prop', 'wardrobe', 'visual_ref']);
const VALID_SCALES = new Set<ShotScale>(['EWS', 'WS', 'MS', 'MCU', 'CU', 'ECU']);
const VALID_MOVEMENTS = new Set<CameraMovement>([
  '固定机位',
  '缓慢推轨',
  '缓慢拉轨',
  '横摇',
  '纵摇',
  '手持跟拍',
  '侧移跟拍',
  '升降俯拍',
]);
const VALID_AXIS = new Set<AxisSide>(['A侧（标准轴线内）', 'B侧（跨轴反转）', '中性轴线']);
const VALID_EYELINE = new Set<EyelineDirection>([
  '向画面右侧',
  '向画面左侧',
  '双人对视',
  '直视镜头',
  '向下凝视',
  '向上仰望',
  '无人物',
]);
const VALID_SCREEN_POS = new Set<ScreenPosition>(['画左', '画中', '画右']);

function normalizeScreenPosition(raw: unknown): ScreenPosition | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (VALID_SCREEN_POS.has(s as ScreenPosition)) return s as ScreenPosition;
  if (/左/.test(s)) return '画左';
  if (/右/.test(s)) return '画右';
  if (/中/.test(s)) return '画中';
  return null;
}

function normalizeScreenMap(raw: unknown): Record<string, ScreenPosition> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const result: Record<string, ScreenPosition> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const name = k.trim();
    const pos = normalizeScreenPosition(v);
    if (name && pos) result[name] = pos;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function isSameLocationScene(a: Scene, b: Scene): boolean {
  if (a.locationAssetId && b.locationAssetId) return a.locationAssetId === b.locationAssetId;
  const ta = a.title.trim();
  const tb = b.title.trim();
  return Boolean(ta && tb && (ta === tb || ta.includes(tb) || tb.includes(ta)));
}

export function resolveEffectiveScreenMap(
  project: Project,
  scene?: Scene
): Record<string, ScreenPosition> | undefined {
  if (!scene) return undefined;
  if (scene.screenMap && Object.keys(scene.screenMap).length > 0) return scene.screenMap;
  const earlier = [...project.scenes]
    .filter((s) => s.order < scene.order && isSameLocationScene(s, scene) && s.screenMap)
    .sort((a, b) => b.order - a.order);
  return earlier[0]?.screenMap;
}

function summarizeAssetKeySpec(asset: Asset): string {
  const attrParts = Object.entries(asset.attributes ?? {})
    .filter(([, v]) => Boolean(v?.trim()))
    .slice(0, 3)
    .map(([k, v]) => `${k}:${v.trim()}`);
  const raw = attrParts.length > 0 ? attrParts.join('；') : asset.summary;
  return raw.length > 90 ? `${raw.slice(0, 90)}…` : raw;
}

function collectPriorLocationShots(project: Project, targetScene?: Scene) {
  if (!targetScene) return [];
  const sameLocIds = new Set(
    project.scenes
      .filter((s) => s.order <= targetScene.order && isSameLocationScene(s, targetScene))
      .map((s) => s.id)
  );
  const sceneOrder = new Map(project.scenes.map((s) => [s.id, s.order]));
  return project.shots
    .filter((sh) => sameLocIds.has(sh.sceneId))
    .sort((a, b) => {
      const sa = sceneOrder.get(a.sceneId) ?? 0;
      const sb = sceneOrder.get(b.sceneId) ?? 0;
      return sa !== sb ? sa - sb : a.order - b.order;
    })
    .slice(-3)
    .map((sh) => ({
      code: sh.code,
      subjectPlacement: sh.subjectPlacement,
      axisSide: sh.axisSide,
      eyelineDirection: sh.eyelineDirection,
      outPoint: sh.outPoint,
      continuityNotes: sh.continuityNotes,
    }));
}

const ASSET_CODE_PREFIX: Record<AssetType, string> = {
  character: 'CHR',
  location: 'LOC',
  prop: 'PRP',
  wardrobe: 'WRD',
  visual_ref: 'VRF',
};

export const STUDIO_GENERATION_SCHEMAS: Record<StudioGenerationKind, Record<string, unknown>> = {
  bible: {
    type: 'object',
    properties: {
      coreTheme: { type: 'string' },
      toneAndPacing: { type: 'string' },
      visualGrammar: { type: 'string' },
      colorScript: { type: 'string' },
      lightingRules: { type: 'string' },
      cameraRules: { type: 'string' },
      continuityRules: { type: 'string' },
      keyDecisions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            topic: { type: 'string' },
            decision: { type: 'string' },
            rationale: { type: 'string' },
          },
          required: ['topic', 'decision', 'rationale'],
        },
      },
    },
    required: [
      'coreTheme',
      'toneAndPacing',
      'visualGrammar',
      'colorScript',
      'lightingRules',
      'cameraRules',
      'continuityRules',
      'keyDecisions',
    ],
  },
  story_scenes: {
    type: 'object',
    properties: {
      logline: { type: 'string' },
      themeStatement: { type: 'string' },
      relations: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            from: { type: 'string' },
            to: { type: 'string' },
            relationship: { type: 'string' },
            tension: { type: 'string' },
          },
          required: ['from', 'to', 'relationship', 'tension'],
        },
      },
      beats: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            act: { type: 'string' },
            title: { type: 'string' },
            summary: { type: 'string' },
          },
          required: ['act', 'title', 'summary'],
        },
      },
      scenes: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            intExt: { type: 'string' },
            timeOfDay: { type: 'string' },
            weather: { type: 'string' },
            lightingNote: { type: 'string' },
            dramaticGoal: { type: 'string' },
            spatialLayout: { type: 'string' },
            screenMap: { type: 'object' },
            scriptSegment: { type: 'string' },
          },
          required: ['title', 'intExt', 'timeOfDay', 'dramaticGoal', 'spatialLayout', 'scriptSegment'],
        },
      },
    },
    required: ['logline', 'themeStatement', 'beats', 'scenes'],
  },
  assets: {
    type: 'object',
    properties: {
      assets: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            type: { type: 'string' },
            summary: { type: 'string' },
            shortAnchor: { type: 'string' },
            imagePrompt: { type: 'string' },
            tags: { type: 'array', items: { type: 'string' } },
            attributes: { type: 'object' },
          },
          required: ['name', 'type', 'summary', 'imagePrompt'],
        },
      },
    },
    required: ['assets'],
  },
  storyboard_shots: {
    type: 'object',
    properties: {
      shots: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            narrativePurpose: { type: 'string' },
            shotScale: { type: 'string' },
            cameraPosition: { type: 'string' },
            cameraAngle: { type: 'string' },
            cameraMovement: { type: 'string' },
            composition: { type: 'string' },
            subjectPlacement: { type: 'string' },
            action: { type: 'string' },
            performance: { type: 'string' },
            emotion: { type: 'string' },
            spatialRelation: { type: 'string' },
            handScreenMapping: { type: 'string' },
            axisSide: { type: 'string' },
            eyelineDirection: { type: 'string' },
            lighting: { type: 'string' },
            colorPalette: { type: 'string' },
            editTransition: { type: 'string' },
            continuityNotes: { type: 'string' },
            durationSec: { type: 'number' },
            dialogue: { type: 'string' },
            ambience: { type: 'string' },
            sfx: { type: 'string' },
            linkedAssetNames: { type: 'array', items: { type: 'string' } },
            assetStates: { type: 'object' },
          },
          required: ['title', 'shotScale', 'cameraMovement', 'action', 'durationSec', 'linkedAssetNames'],
        },
      },
    },
    required: ['shots'],
  },
};

export function computeSceneCountBudget(targetDurationSec: number): { min: number; max: number } {
  const sec = Number.isFinite(targetDurationSec) && targetDurationSec > 0 ? targetDurationSec : 60;
  if (sec <= 30) return { min: 1, max: 3 };
  if (sec <= 60) return { min: 2, max: 4 };
  if (sec <= 180) return { min: 3, max: 6 };
  const min = Math.min(8, Math.max(4, Math.floor(sec / 45)));
  const max = Math.min(12, Math.max(min + 2, Math.ceil(sec / 30)));
  return { min, max };
}

export function buildStoryContextGuide(project: Project): string {
  const sec = Math.max(5, Math.round(project.targetDurationSec || 60));
  const maxClip = getMaxClipDurationSec(project);
  const genre = (project.genre || '创意短片').trim();

  let durationGuide: string;
  if (sec <= 30) {
    durationGuide = `超短体量（${sec}s，单镜上限 ${maxClip}s）：容量仅够讲透「1 个瞬间切口 + 1 次视觉落点或微反转」，出场角色控制在 1-2 人，零寒暄开场即入戏，对白极简（0-2 句），严禁铺摊庞大世界观或多支线。`;
  } else if (sec <= 60) {
    durationGuide = `短片体量（${sec}s，单镜上限 ${maxClip}s）：容量适合「前 3-5 秒强视觉钩子 + 1 轮核心阻碍交锋 + 结尾反转或情绪落锤」，出场角色控制在 1-3 人，删去一切过场废戏。`;
  } else if (sec <= 180) {
    durationGuide = `标准短片体量（${sec}s，单镜上限 ${maxClip}s）：容量适合完整起承转合三幕弧线（建置处境→阻碍升级→中段转折→高潮抉择与余韵），核心角色控制在 2-4 人。`;
  } else {
    durationGuide = `中长叙事体量（${sec}s，单镜上限 ${maxClip}s）：可展开多场次递进博弈、伏笔铺垫与完整人物弧光转折，确保每场戏都有实质性的局势变化。`;
  }

  let genreGuide: string;
  if (/广告|产品|宣传|品牌|商业|TVC/i.test(genre)) {
    genreGuide = `类型策略（${genre}）：克制生硬抓马冲突，聚焦核心器物/产品的材质微距、使用仪式感、光影流转与品牌情绪落点，少对白重感官。`;
  } else if (/治愈|日常|文艺|Vlog|生活|散文/i.test(genre)) {
    genreGuide = `类型策略（${genre}）：生活流细节驱动，从真实日常小事切入，用烟火气动作、停顿与克制眼神传递温度，禁狗血反转与说教口号。`;
  } else if (/悬疑|科幻|惊悚|犯罪|推理|探案/i.test(genre)) {
    genreGuide = `类型策略（${genre}）：信息差与认知错位驱动，在前场埋设反常物理细节（错位道具、被打断的动作），后段揭晓合乎线索的反转或留白余悸。`;
  } else if (/爽剧|短剧|逆袭|复仇|甜宠|霸总|狗血/i.test(genre)) {
    genreGuide = `类型策略（${genre}）：前 3 秒直接亮出身份反差或利益冲突，15 秒一换挡，地位（Status）翻转干脆利落，对白短促直给。`;
  } else if (/动作|武侠|战斗|奇幻|仙侠/i.test(genre)) {
    genreGuide = `类型策略（${genre}）：少嘴炮多视觉博弈，围绕空间地形与器物设计清晰的攻防节拍与力量感反差。`;
  } else {
    genreGuide = `类型策略（${genre}）：围绕明确的人物目标与阻碍（Objective vs Obstacle）展开，情绪落在具体物件与动作上，设计至少一次预期违背或关系转折。`;
  }

  const aspectGuide =
    project.aspectRatio === '9:16'
      ? '画幅适配（9:16 竖屏）：构图与调度侧重单/双人近距离纵深对峙与紧凑动线，减少横向松散站位。'
      : `画幅适配（${project.aspectRatio} 横屏）：善用环境空间纵深、前景遮挡层次与左右站位张力。`;

  return `${durationGuide}\n${genreGuide}\n${aspectGuide}\n视觉风格锚定：${project.visualStyle}`;
}

const UNSUPPORTED_BINARY_EXT = /\.(docx?|pdf|pages|wps|odt|rtf|xlsx?|pptx?|zip|rar|7z)$/i;

export function decodeScriptBytes(bytes: Uint8Array, fileName = ''): { title: string; content: string } {
  if (UNSUPPORTED_BINARY_EXT.test(fileName)) {
    throw new Error('暂不支持直接解析 Word/PDF 二进制文件，请另存为 .txt / .md / .fountain 纯文本，或直接复制粘贴剧本正文。');
  }
  // Guard ZIP/DOCX (PK\x03\x04), PDF (%PDF), Legacy Office (\xD0\xCF\x11\xE0), or NUL-heavy binary files
  if (
    bytes.length >= 4 &&
    ((bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) ||
      (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0))
  ) {
    throw new Error('检测到二进制文档（如 docx/pdf），请另存为 .txt 或 .md 纯文本剧本后再上传。');
  }
  const sampleLen = Math.min(bytes.length, 2048);
  for (let i = 0; i < sampleLen; i++) {
    if (bytes[i] === 0) {
      throw new Error('该文件不是纯文本剧本，请上传 UTF-8 / GBK 编码的 .txt、.md 或 .fountain 文件。');
    }
  }

  let text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  if (text.includes('\uFFFD')) {
    try {
      text = new TextDecoder('gb18030').decode(bytes);
    } catch {
      // keep utf-8 fallback if gb18030 is unavailable
    }
  }
  const content = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!content) {
    throw new Error('上传的剧本文件内容为空。');
  }
  const baseTitle = fileName
    .replace(/^.*[\\/]/, '')
    .replace(/\.[^.]+$/, '')
    .trim();
  return { title: baseTitle, content };
}

export async function readUploadedScriptFile(file: File): Promise<{ title: string; content: string }> {
  const buf = await file.arrayBuffer();
  return decodeScriptBytes(new Uint8Array(buf), file.name);
}

export function summarizeScriptSynopsis(scriptText: string, maxLen = 180): string {
  const compact = scriptText
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^(?:#+|---+|\*\*\*+)$/.test(l))
    .slice(0, 6)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return compact.length > maxLen ? `${compact.slice(0, maxLen)}…` : compact;
}

const SCENE_HEADER_PATTERNS: RegExp[] = [
  /^(?:#{1,4}\s*)?(?:【|\[)?(?:SC[-_\s]?\d+|第\s*[一二三四五六七八九十百零\d]+\s*[场幕]|场次\s*\d+)(?:】|\])?[\s:：·.\-—]*(.*)$/i,
  /^(?:#{1,4}\s*)?(?:INT\.\/EXT\.|I\/E\.|INT\.|EXT\.)\s*(.+)$/i,
  /^(?:#{1,4}\s*)?\d+\s*[-.]\s*\d+\s+(.+)$/,
];

function inferHeaderMeta(headerRest: string, rawLine: string): {
  title: string;
  intExt: Scene['intExt'];
  timeOfDay: string;
  weather: string;
} {
  const combined = `${rawLine} ${headerRest}`;
  const intExt: Scene['intExt'] =
    /内外景|INT\.\/EXT\.|I\/E\./i.test(combined)
      ? '内外景'
      : /外景|\bEXT\.|(?:^|[\s·/|-])外(?:$|[\s·/|-])/i.test(combined)
      ? '外景'
      : '内景';
  const timeMatch = combined.match(/(清晨|早晨|上午|正午|中午|午后|下午|傍晚|黄昏|入夜|深夜|午夜|黎明|凌晨|雨夜|日|夜)/);
  const weatherMatch = combined.match(/(暴雨|大雨|小雨|雨夜|雨|暴雪|雪|浓雾|薄雾|雾|阴|晴)/);
  const cleanedTitle = headerRest
    .replace(/\b(INT\.\/EXT\.|I\/E\.|INT\.|EXT\.)\b/gi, '')
    .replace(/(内外景|内景|外景)/g, '')
    .replace(/^[\s:：·.\-—/]+|[\s:：·.\-—/]+$/g, '')
    .trim();
  return {
    title: cleanedTitle || rawLine.replace(/^[#\s【\[]+|[】\]]+$/g, '').trim() || '剧本场次',
    intExt,
    timeOfDay: timeMatch?.[1] ?? '夜',
    weather: weatherMatch?.[1] === '雨夜' ? '雨' : weatherMatch?.[1] ?? '待定',
  };
}

export function parseScenesFromScriptDraft(scriptText: string, defaultLighting = ''): Scene[] {
  const normalized = scriptText.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];

  const lines = normalized.split('\n');
  const rawBlocks: Array<{ headerLine: string; rest: string; bodyLines: string[] }> = [];
  let current: { headerLine: string; rest: string; bodyLines: string[] } | null = null;
  const leadingLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    let matchedRest: string | null = null;
    if (trimmed.length > 0 && trimmed.length <= 80) {
      for (const re of SCENE_HEADER_PATTERNS) {
        const m = trimmed.match(re);
        if (m) {
          matchedRest = m[1] ?? '';
          break;
        }
      }
    }
    if (matchedRest !== null) {
      if (current) rawBlocks.push(current);
      current = { headerLine: trimmed, rest: matchedRest, bodyLines: [] };
    } else if (current) {
      current.bodyLines.push(line);
    } else {
      leadingLines.push(line);
    }
  }
  if (current) rawBlocks.push(current);

  if (rawBlocks.length >= 2 || (rawBlocks.length === 1 && leadingLines.join('').trim().length === 0)) {
    return rawBlocks.slice(0, 24).map((blk, idx) => {
      const meta = inferHeaderMeta(blk.rest, blk.headerLine);
      const body = blk.bodyLines.join('\n').trim();
      return {
        id: `SC-${String(idx + 1).padStart(2, '0')}`,
        order: idx + 1,
        title: meta.title,
        locationAssetId: '',
        intExt: meta.intExt,
        timeOfDay: meta.timeOfDay,
        weather: meta.weather,
        lightingNote: defaultLighting || '遵循 Project Bible 初始光线规则',
        dramaticGoal: '按原剧本推进本场叙事与动作。',
        spatialLayout: '待结合拆场或分镜补充空间方位。',
        scriptSegment: body || blk.headerLine,
        referencedAssetIds: [],
      };
    });
  }

  return [
    {
      id: 'SC-01',
      order: 1,
      title: '开场主场景',
      locationAssetId: '',
      intExt: '内景',
      timeOfDay: '夜',
      weather: '待定',
      lightingNote: defaultLighting || '遵循 Project Bible 初始光线规则',
      dramaticGoal: '建立主角处境与开场悬念。',
      spatialLayout: '待在拆场与分镜阶段细化空间方位。',
      scriptSegment: normalized,
      referencedAssetIds: [],
    },
  ];
}

export function hasUploadedScriptDraft(project: Pick<Project, 'synopsis' | 'story'>): boolean {
  const draft = project.story?.scriptDraft?.trim() ?? '';
  if (!draft) return false;
  const syn = project.synopsis?.trim() ?? '';
  if (draft === syn || draft === `SC-01 · 开场场景\n${syn}`) return false;
  return true;
}

export function computeSceneShotBudget(
  project: Project,
  targetScene?: Scene
): {
  targetTotalSec: number;
  usedOtherScenesSec: number;
  remainingSec: number;
  sceneBudgetSec: number;
  minShots: number;
  maxShots: number;
} {
  const maxClipSec = getMaxClipDurationSec(project);
  const targetTotalSec = Math.max(5, Math.round(project.targetDurationSec || 60));
  const usedOtherScenesSec = project.shots
    .filter((sh) => sh.sceneId !== targetScene?.id)
    .reduce((sum, sh) => sum + (sh.durationSec || 0), 0);
  const scenesWithShots = new Set(project.shots.map((sh) => sh.sceneId));
  const remainingScenesCount = Math.max(
    1,
    project.scenes.filter((s) => s.id === targetScene?.id || !scenesWithShots.has(s.id)).length
  );
  const remainingSec = Math.max(3, targetTotalSec - usedOtherScenesSec);
  const sceneBudgetSec = Math.max(3, Math.round(remainingSec / remainingScenesCount));
  const typicalShotSec = Math.min(maxClipSec, sceneBudgetSec <= 10 ? 4 : 5);
  const idealShots = Math.max(1, Math.round(sceneBudgetSec / typicalShotSec));
  const minShots = Math.max(1, idealShots - 1);
  const maxShots = Math.max(1, Math.min(6, idealShots));

  return {
    targetTotalSec,
    usedOtherScenesSec,
    remainingSec,
    sceneBudgetSec,
    minShots,
    maxShots,
  };
}

export function buildStudioGenerationPrompt(
  kind: StudioGenerationKind,
  project: Project,
  scene?: Scene
): { systemInstruction: string; prompt: string } {
  if (kind === 'bible') {
    const useScript = hasUploadedScriptDraft(project);
    const contextGuide = buildStoryContextGuide(project);
    const scriptExcerpt = useScript
      ? `\n自有剧本原文（节选，以原剧本设定为准）：\n${project.story.scriptDraft.trim().slice(0, 6000)}`
      : '';
    return {
      systemInstruction:
        '你是资深电影导演与视觉总监。请综合考虑项目的影片类型、目标总时长、单镜上限、画幅比例与视觉风格（若附带自有剧本则严格忠于原剧本设定；若无自有剧本则围绕创意定立美学、摄影、布光、色彩与连续性原则，不要在剧本尚未写出前抢先编造过多零散具体道具，以免与后续拆场剧本冲突），生成可直接落地的 Project Bible 创作总纲。严格输出纯中文 JSON，不要用 Markdown 代码块包裹。',
      prompt: `项目名称：${project.title}
题材类型：${project.genre}
画幅与目标时长：${project.aspectRatio} · ${project.targetDurationSec} 秒（单镜上限 ${getMaxClipDurationSec(project)} 秒）
视觉风格：${project.visualStyle}
体量与类型综合基准：
${contextGuide}
核心梗概：${project.synopsis}${scriptExcerpt}

请输出 JSON：
{
  "coreTheme": "一句话核心主题",
  "toneAndPacing": "基调与剪辑节奏规范",
  "visualGrammar": "景别阶梯与构图语法",
  "colorScript": "主色/辅色/高光色温色彩脚本",
  "lightingRules": "自然光源动机与光线统一规范",
  "cameraRules": "焦段与运镜约束（适合 AI 视频生成稳定性）",
  "continuityRules": "角色服装、道具与轴线连续性铁律",
  "keyDecisions": [
    { "topic": "决策主题", "decision": "具体方案", "rationale": "导演依据" }
  ]
}`,
    };
  }

  if (kind === 'story_scenes') {
    const useScript = hasUploadedScriptDraft(project);
    const sceneBudget = computeSceneCountBudget(project.targetDurationSec);
    const contextGuide = buildStoryContextGuide(project);
    if (useScript) {
      return {
        systemInstruction:
          '你是资深电影统筹与剧本拆场导演。用户已上传自有剧本，请严守「原文即法律」铁律：忠实拆解原剧本的三幕节拍、人物关系与实体拍摄场次，严禁篡改原剧情走向、人物关系或删改关键台词；同时结合影片类型、画幅与视觉风格补齐每场的光源色温、空间布局与画面站位。若原剧本已有场次划分请逐场对应拆出；若无显式场头则按时空转换与目标时长自然切分（最多 12 场）。每场的 scriptSegment 必须保留原剧本该场的完整动作描写与台词原文，供下游分镜直接拍摄。严格输出纯中文 JSON，不要用 Markdown 代码块包裹。',
        prompt: `项目名称：${project.title}
题材类型：${project.genre}
画幅与目标时长：${project.aspectRatio} · ${project.targetDurationSec} 秒
体量与类型综合基准：
${contextGuide}
创作总纲（Bible）：${JSON.stringify({
          coreTheme: project.bible.coreTheme,
          toneAndPacing: project.bible.toneAndPacing,
          lightingRules: project.bible.lightingRules,
        })}
用户上传自有剧本全文（唯一剧情事实源）：
${project.story.scriptDraft.trim().slice(0, 16000)}

请输出 JSON，act 只能取 "第一幕" | "第二幕" | "第三幕"，intExt 只能取 "内景" | "外景" | "内外景"：
{
  "logline": "忠于原剧本的一句话梗概",
  "themeStatement": "原剧本核心主题与人物动机",
  "relations": [
    { "from": "角色A", "to": "角色B", "relationship": "关系", "tension": "戏剧张力" }
  ],
  "beats": [
    { "act": "第一幕", "title": "节拍标题", "summary": "原剧本对应具体事件与动作" }
  ],
  "scenes": [
    {
      "title": "场次地点/标题",
      "intExt": "内景",
      "timeOfDay": "夜 23:30",
      "weather": "晴 / 雨 / 雾等",
      "lightingNote": "本场光源与色温",
      "dramaticGoal": "本场戏剧目标",
      "spatialLayout": "固定地标、出入口与空间方位",
      "screenMap": { "角色名": "画左 | 画中 | 画右（同地点后续场次无换位时保持与前场一致）" },
      "scriptSegment": "完整保留原剧本中归属本场的动作描写与对白原文"
    }
  ]
}`,
      };
    }

    const perSceneSec = Math.max(8, Math.round(project.targetDurationSec / Math.max(1, sceneBudget.max)));
    const maxDialogueCharsPerScene = Math.max(18, Math.round(perSceneSec * 2.8));

    return {
      systemInstruction:
        `你是资深电影编剧与故事导演。当前用户未上传现成剧本，仅提供了核心创意与故事梗概，请结合「题材类型、目标总时长、画幅比例与视觉风格」综合考量，围绕用户创意大胆自由发挥创作（严格控制在 ${sceneBudget.min}-${sceneBudget.max} 场以精准匹配 ${project.targetDurationSec} 秒全片容量）：
1. 量体裁衣控容量：严格按目标总时长决定人物数量、事件复杂度与对白密度（每场预算约 ${perSceneSec} 秒，单场 scriptSegment 对白总字数严格控制在 ${maxDialogueCharsPerScene} 字以内、核心可见动作控制在 2-4 个，避免下游分镜被迫在 3-5 秒内硬塞大量动作与长台词）；
2. 贴合题材拒绝套路：按本片题材类型选择匹配的叙事驱动力（悬疑重线索反转、商业宣传重器物感官仪式、治愈重日常微互动、短剧重开场钩子与地位翻转），严禁千篇一律的网文套话与机械复述梗概；
3. 情绪落在物件与可见动作上：让角色有明确目标与手里活计/关键道具，用可见物理行为与精炼潜台词对白写实每场的 scriptSegment，供下游分镜直接拍摄。
严格输出纯中文 JSON，不要用 Markdown 代码块包裹。`,
      prompt: `项目名称：${project.title}
题材类型：${project.genre}
画幅与目标时长：${project.aspectRatio} · ${project.targetDurationSec} 秒（建议拆解 ${sceneBudget.min}-${sceneBudget.max} 场）
体量与类型综合创作基准：
${contextGuide}
核心创意与故事梗概（请以此为灵感种子自由发挥扩写完整好戏）：${project.synopsis}
创作总纲（Bible）：${JSON.stringify({
        coreTheme: project.bible.coreTheme,
        toneAndPacing: project.bible.toneAndPacing,
        lightingRules: project.bible.lightingRules,
      })}

请输出 JSON，act 只能取 "第一幕" | "第二幕" | "第三幕"，intExt 只能取 "内景" | "外景" | "内外景"：
{
  "logline": "扩写后有悬念与反差的一句话梗概",
  "themeStatement": "主题陈述与人物深层动机/赌注",
  "relations": [
    { "from": "角色A", "to": "角色B", "relationship": "关系", "tension": "核心利益或情感对立张力" }
  ],
  "beats": [
    { "act": "第一幕", "title": "节拍标题", "summary": "具体冲突事件、钩子或反转动作" }
  ],
  "scenes": [
    {
      "title": "场次地点/标题",
      "intExt": "内景",
      "timeOfDay": "夜 23:30",
      "weather": "晴 / 雨 / 雾等",
      "lightingNote": "本场光源与色温",
      "dramaticGoal": "本场角色目标、阻碍与转折点",
      "spatialLayout": "固定地标、出入口与空间方位",
      "screenMap": { "角色名": "画左 | 画中 | 画右（同地点后续场次无换位时保持与前场一致）" },
      "scriptSegment": "自由发挥扩写后的完整本场剧本（含具体物理动作、道具交互与精炼对白）"
    }
  ]
}`,
    };
  }

  if (kind === 'assets') {
    const hasScriptScenes = project.scenes.some((s) => Boolean(s.scriptSegment?.trim()));
    return {
      systemInstruction:
        '你是电影美术指导与视觉资产总监。请以现有场次剧本（scriptSegment）为唯一剧情与道具事实源，从中提取关键角色、核心场景与重要道具资产，写清材质、轮廓、服装与可辨识视觉锚点。铁律：1) 人物（character）必须「一项一人」，道具（prop）必须「一物一档」，绝不把两件不同道具（如钥匙与收据）合并为同一资产；2) 角色常服直接写在 character 资产中，wardrobe 仅用于剧情中途穿脱或换装的单品（如中段才穿上的围裙），严禁与 character 常服重复建档；3) 人物生图提示词严格遵循 yoyo-lira-nohead v2 规范写成流畅纯正向散文（一整张 16:9 宽幅棚拍照片、同一片地面、同一面完整连续 #8a8a8a 中性灰幕布、定向侧光；左近景平视正脸证件肖像 + 中 3/4 高度幽灵模特隐形穿着者从领口到鞋履全身 + 右从头到脚背面全身；全篇禁止出现“分割线/砍头/无文字/不/不要”等负向词）。严格输出纯中文 JSON，不要用 Markdown 代码块包裹。',
      prompt: `项目名称：${project.title}
视觉风格：${project.visualStyle}
${hasScriptScenes ? '事实源约束：以下场次剧本为唯一剧情与道具事实源，严禁引入剧本中未出现的道具。' : `连续性规则：${project.bible.continuityRules}`}
现有场次：${JSON.stringify(
        project.scenes.map((s) => ({
          id: s.id,
          title: s.title,
          intExt: s.intExt,
          timeOfDay: s.timeOfDay,
          spatialLayout: s.spatialLayout,
          scriptSegment: s.scriptSegment,
        }))
      )}

请提取 4-8 个核心资产，type 只能取 "character" | "location" | "prop" | "wardrobe" | "visual_ref"。
注意：
1. 人物（character）「一项一人」，道具（prop）「一物一档」，不合并多件道具；wardrobe 仅用于中途穿脱/换装单品，不与 character 常服重复；
2. 每个资产必须提供 shortAnchor（≤30字纯正向短视觉锚点，不含否定词，供分镜 Prompt 直接引用不截断）；
3. 为每个资产生成可直接复制到生图模型使用的纯正向散文 imagePrompt（禁用关键词堆砌与任何“无/禁止/不要/不呈”负向词）：
   - character（人物）：一整张 16:9 宽幅真人棚拍照片，同一真人连续三次站立在同一片地面上、背靠同一面完整连续的平直中性灰（#8a8a8a）幕布，采用柔和定向侧光。左格为平视正脸近景证件肖像（头正、头发静止对称、中性表情）；中格为约 3/4 高度的隐形穿着者正面全身（幽灵模特质感，肩部上方留出灰底，领口保持穿着时的闭合环形且内侧带柔和阴影，双臂自然垂于身侧，完整呈现从领口到裤装鞋履的全身穿搭）；右格为从头到脚的背面全身直立（保留头部展示背面发型与从肩背到鞋履的全身服装）；
   - location（场景）：3/4 斜对角无人空镜构图，留出中央动作走廊与固定地标；
   - prop（道具）：#8a8a8a 纯灰底定向侧光微距产品特写。
输出 JSON：
{
  "assets": [
    {
      "name": "资产名称",
      "type": "character",
      "summary": "一句高密度视觉识别摘要（含颜色/材质/轮廓）",
      "shortAnchor": "≤30字精炼视觉锚点（纯正向，无否定词）",
      "imagePrompt": "可直接用于 AI 生图的完整提示词（含主体、材质、光线、构图与画风，不含多余解释）",
      "tags": ["标签1", "标签2"],
      "attributes": { "外观特征": "...", "服装": "..." }
    }
  ]
}`,
    };
  }

  const targetScene = scene ?? project.scenes[0];
  const maxClipSec = getMaxClipDurationSec(project);
  const shotBudget = computeSceneShotBudget(project, targetScene);
  const effectiveScreenMap = resolveEffectiveScreenMap(project, targetScene);
  const priorShots = collectPriorLocationShots(project, targetScene);
  const assetSpecs = project.assets.map((a) => ({
    code: a.code,
    name: a.name,
    type: a.type,
    keySpec: summarizeAssetKeySpec(a),
  }));

  return {
    systemInstruction:
      `你是电影分镜导演与摄影指导。请为指定场次拆解 ${shotBudget.minShots}-${shotBudget.maxShots} 个连贯分镜，且本场所有镜头 durationSec 之和严格贴近本场时长预算（约 ${shotBudget.sceneBudgetSec} 秒，严禁超支成过多碎镜）。确保单镜只执行单一核心运镜、严格遵守画面站位表与 180° 轴线一致。每镜时长（durationSec）严格控制在 1~${maxClipSec} 秒以内；若动作较长必须拆成多个连续短镜。
写作铁律：
1. 正文（action/performance/composition/lighting）只写正向可见物理状态，严禁使用“不/没有/未/不要/禁止/避免”等否定表达；
2. 动作与语速原子化：3-5 秒单镜只安排 1 个核心可见动作（最多不超过 2 个连续小动作），单镜对白有效字数不超过 durationSec × 3.5 字，严禁把一整段戏硬塞进单个短镜；
3. 凡在 action/performance 中描写说话、发问、作答或嘴唇轻动，必须在 dialogue 填写实际台词；无台词镜头严禁写开口或嘴唇微动；
4. 禁止要求画面出现可读汉字、日期或手机屏幕文字细节，改用光影与构图暗示；
5. 空镜或无主体人物镜头 eyelineDirection 必须填 "无人物"；双人面对面同框镜头优先填 "双人对视"；linkedAssetNames 只填本镜画面内实际可见的资产，不强塞不可见的道具或未穿戴的衣物；
6. 若某资产在本镜的状态与默认不同（如空杯、未上桌、收拢雨伞、围裙搭在膝上），必须在 assetStates 中写明 { "资产名": "本镜实际状态" }；
7. handScreenMapping 仅在手部特写或明确递物镜头填写，且直接用画面方位（如“一只手从画右伸入”）描述，普通中景/全景留空。
严格输出纯中文 JSON，不要用 Markdown 代码块包裹。`,
    prompt: `项目名称：${project.title}（画幅 ${project.aspectRatio}，风格：${project.visualStyle}）
全片目标时长：${shotBudget.targetTotalSec} 秒（其他场次已占 ${shotBudget.usedOtherScenesSec} 秒，本场时长预算约 ${shotBudget.sceneBudgetSec} 秒，严格生成 ${shotBudget.minShots}-${shotBudget.maxShots} 镜，镜头时长总和贴近 ${shotBudget.sceneBudgetSec} 秒）
单镜时长上限：${maxClipSec} 秒（每个镜头 durationSec 必须 <= ${maxClipSec}）
摄影与光线规范：${project.bible.cameraRules}；${project.bible.lightingRules}
目标场次（${targetScene?.id ?? 'SC-01'}）：${JSON.stringify(targetScene ?? {})}
${effectiveScreenMap ? `本场锁定画面站位表（硬约束，subjectPlacement 与视线必须严格匹配，禁止左右互换）：${JSON.stringify(effectiveScreenMap)}` : ''}
${priorShots.length > 0 ? `同地点前序尾部镜头（承接站位、视线与道具连续状态）：${JSON.stringify(priorShots)}` : ''}
可用资产与关键规格（严格遵守材质、颜色与持有位置，严禁编造矛盾材质或口袋位置）：${JSON.stringify(assetSpecs)}
注意：linkedAssetNames 仅填写本镜画面中实际可见的角色、场景或道具的准确名称（至少 1 项）；状态变化道具请写入 assetStates。

请输出 JSON，shotScale 取值 "EWS"|"WS"|"MS"|"MCU"|"CU"|"ECU"，cameraMovement 取值 "固定机位"|"缓慢推轨"|"缓慢拉轨"|"横摇"|"纵摇"|"手持跟拍"|"侧移跟拍"|"升降俯拍"，axisSide 取值 "A侧（标准轴线内）"|"B侧（跨轴反转）"|"中性轴线"，eyelineDirection 取值 "向画面右侧"|"向画面左侧"|"双人对视"|"直视镜头"|"向下凝视"|"向上仰望"|"无人物"：
{
  "shots": [
    {
      "title": "镜头标题",
      "narrativePurpose": "叙事目的",
      "shotScale": "MS",
      "cameraPosition": "机位位置",
      "cameraAngle": "机位高度/角度",
      "cameraMovement": "固定机位",
      "composition": "构图规则",
      "subjectPlacement": "主体在画面左/中/右位置",
      "action": "可见物理动作描述",
      "performance": "表演细节与微动作",
      "emotion": "情绪状态",
      "spatialRelation": "人物与环境空间关系",
      "handScreenMapping": "仅手部特写/递物镜填写画面方位，否则留空",
      "axisSide": "A侧（标准轴线内）",
      "eyelineDirection": "双人对视",
      "lighting": "本镜光源方向与色温",
      "colorPalette": "色彩搭配",
      "editTransition": "切点衔接",
      "continuityNotes": "连戏注意",
      "durationSec": ${Math.min(4, maxClipSec)},
      "dialogue": "台词（无则留空）",
      "ambience": "环境音",
      "sfx": "音效",
      "linkedAssetNames": ["关联资产名称"],
      "assetStates": { "状态变化的资产名": "本镜实际状态（如：两只洗净空杯）" }
    }
  ]
}`,
  };
}

export function getMaxClipDurationSec(project: Pick<Project, 'maxClipDurationSec'>): number {
  const raw = project.maxClipDurationSec;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.min(30, Math.max(2, Math.round(raw)));
  }
  return 8;
}

function cleanStr(v: unknown, fallback = ''): string {
  return typeof v === 'string' && v.trim() ? v.trim() : fallback;
}

export function normalizeGeneratedBible(raw: unknown, project: Project): GeneratedBiblePayload {
  const root = parseJsonObject<Record<string, unknown>>(raw) ?? {};
  const decisionsRaw = Array.isArray(root.keyDecisions) ? root.keyDecisions : [];
  return {
    coreTheme: cleanStr(root.coreTheme, project.bible.coreTheme),
    toneAndPacing: cleanStr(root.toneAndPacing, project.bible.toneAndPacing),
    visualGrammar: cleanStr(root.visualGrammar, project.bible.visualGrammar),
    colorScript: cleanStr(root.colorScript, project.bible.colorScript),
    lightingRules: cleanStr(root.lightingRules, project.bible.lightingRules),
    cameraRules: cleanStr(root.cameraRules, project.bible.cameraRules),
    continuityRules: cleanStr(root.continuityRules, project.bible.continuityRules),
    keyDecisions: decisionsRaw
      .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
      .map((d) => ({
        topic: cleanStr(d.topic, '关键创作决策'),
        decision: cleanStr(d.decision),
        rationale: cleanStr(d.rationale, '导演 AI 辅助提案'),
      }))
      .filter((d) => d.decision),
  };
}

export function normalizeGeneratedStoryScenes(
  raw: unknown,
  project: Project
): GeneratedStoryScenesPayload {
  const root = parseJsonObject<Record<string, unknown>>(raw) ?? {};
  const relationsRaw = Array.isArray(root.relations) ? root.relations : [];
  const beatsRaw = Array.isArray(root.beats) ? root.beats : [];
  const scenesRaw = Array.isArray(root.scenes) ? root.scenes : [];

  return {
    logline: cleanStr(root.logline, project.story.logline || project.synopsis),
    themeStatement: cleanStr(root.themeStatement, project.story.themeStatement),
    relations: relationsRaw
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
      .map((r) => ({
        from: cleanStr(r.from),
        to: cleanStr(r.to),
        relationship: cleanStr(r.relationship, '关联'),
        tension: cleanStr(r.tension, '待细化'),
      }))
      .filter((r) => r.from && r.to),
    beats: beatsRaw
      .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === 'object'))
      .map((b) => ({
        act: VALID_ACTS.has(b.act as StoryBeat['act']) ? (b.act as StoryBeat['act']) : '第一幕',
        title: cleanStr(b.title, '关键节拍'),
        summary: cleanStr(b.summary),
      }))
      .filter((b) => b.summary || b.title),
    scenes: scenesRaw
      .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
      .map((s, idx) => ({
        title: cleanStr(s.title, `场次 ${idx + 1}`),
        intExt: VALID_INT_EXT.has(s.intExt as Scene['intExt']) ? (s.intExt as Scene['intExt']) : '内景',
        timeOfDay: cleanStr(s.timeOfDay, '夜'),
        weather: cleanStr(s.weather, '晴'),
        lightingNote: cleanStr(s.lightingNote, project.bible.lightingRules),
        dramaticGoal: cleanStr(s.dramaticGoal, '推进核心戏剧冲突'),
        spatialLayout: cleanStr(s.spatialLayout, '待补充固定地标与空间方位'),
        screenMap: normalizeScreenMap(s.screenMap),
        scriptSegment: cleanStr(s.scriptSegment),
      })),
  };
}

export function normalizeGeneratedAssets(raw: unknown, project?: Project): GeneratedAssetsPayload {
  const root = parseJsonObject<Record<string, unknown>>(raw) ?? {};
  const assetsRaw = Array.isArray(root.assets) ? root.assets : [];

  return {
    assets: assetsRaw
      .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
      .map((a) => {
        const type = VALID_ASSET_TYPES.has(a.type as AssetType)
          ? (a.type as AssetType)
          : 'prop';
        const attrs: Record<string, string> = {};
        if (a.attributes && typeof a.attributes === 'object' && !Array.isArray(a.attributes)) {
          for (const [k, v] of Object.entries(a.attributes as Record<string, unknown>)) {
            if (typeof v === 'string' && v.trim()) attrs[k] = v.trim();
          }
        }
        const name = cleanStr(a.name);
        const summary = cleanStr(a.summary);
        const shortAnchor = cleanStr(a.shortAnchor);
        const rawImagePrompt = cleanStr(a.imagePrompt);
        const imagePrompt =
          rawImagePrompt ||
          (project
            ? synthesizeAssetImagePrompt(project, { name, type, summary, attributes: attrs })
            : `${name}：${summary}`);
        return {
          name,
          type,
          summary,
          ...(shortAnchor ? { shortAnchor } : {}),
          imagePrompt,
          tags: Array.isArray(a.tags)
            ? a.tags.filter((t): t is string => typeof t === 'string' && Boolean(t.trim()))
            : [],
          attributes: attrs,
        };
      })
      .filter((a) => a.name && a.summary),
  };
}

export function normalizeGeneratedShots(raw: unknown, project: Project): GeneratedShotsPayload {
  const root = parseJsonObject<Record<string, unknown>>(raw) ?? {};
  const shotsRaw = Array.isArray(root.shots) ? root.shots : [];
  const maxClipSec = getMaxClipDurationSec(project);

  return {
    shots: shotsRaw
      .filter((sh): sh is Record<string, unknown> => Boolean(sh && typeof sh === 'object'))
      .map((sh, idx) => {
        const warnings: string[] = [];
        const rawScale = sh.shotScale;
        const shotScale = VALID_SCALES.has(rawScale as ShotScale)
          ? (rawScale as ShotScale)
          : (rawScale !== undefined && warnings.push(`shotScale 非法值「${String(rawScale)}」已回退为 MS`), 'MS');
        const rawMove = sh.cameraMovement;
        const cameraMovement = VALID_MOVEMENTS.has(rawMove as CameraMovement)
          ? (rawMove as CameraMovement)
          : (rawMove !== undefined && warnings.push(`cameraMovement 非法值「${String(rawMove)}」已回退为固定机位`), '固定机位');
        const rawAxis = sh.axisSide;
        const axisSide = VALID_AXIS.has(rawAxis as AxisSide)
          ? (rawAxis as AxisSide)
          : (rawAxis !== undefined && warnings.push(`axisSide 非法值「${String(rawAxis)}」已回退为 A侧`), 'A侧（标准轴线内）');
        const rawEyeline = sh.eyelineDirection;
        const eyelineDirection = VALID_EYELINE.has(rawEyeline as EyelineDirection)
          ? (rawEyeline as EyelineDirection)
          : (rawEyeline !== undefined && warnings.push(`eyelineDirection 非法值「${String(rawEyeline)}」已回退为向画面右侧`), '向画面右侧');

        return {
          title: cleanStr(sh.title, `镜头 ${idx + 1}`),
          narrativePurpose: cleanStr(sh.narrativePurpose, '推进本场叙事'),
          shotScale,
          cameraPosition: cleanStr(sh.cameraPosition, '标准平视机位'),
          cameraAngle: cleanStr(sh.cameraAngle, '平视'),
          cameraMovement,
          composition: cleanStr(sh.composition, '三分法平衡构图'),
          subjectPlacement: cleanStr(sh.subjectPlacement, '画面中心偏左'),
          action: cleanStr(sh.action, '人物执行核心可见动作'),
          performance: cleanStr(sh.performance, '克制自然微表情'),
          emotion: cleanStr(sh.emotion, '专注'),
          spatialRelation: cleanStr(sh.spatialRelation, '与前景/背景地标保持清晰纵深'),
          handScreenMapping: cleanStr(sh.handScreenMapping, ''),
          axisSide,
          eyelineDirection,
          lighting: cleanStr(sh.lighting, project.bible.lightingRules),
          colorPalette: cleanStr(sh.colorPalette, project.bible.colorScript),
          editTransition: cleanStr(sh.editTransition, '硬切'),
          continuityNotes: cleanStr(sh.continuityNotes, '保持上镜服装与视线衔接'),
          durationSec:
            typeof sh.durationSec === 'number' && Number.isFinite(sh.durationSec) && sh.durationSec > 0
              ? Math.min(maxClipSec, Math.max(1, Math.round(sh.durationSec)))
              : Math.min(4, maxClipSec),
          dialogue: cleanStr(sh.dialogue),
          ambience: cleanStr(sh.ambience),
          sfx: cleanStr(sh.sfx),
          linkedAssetNames: Array.isArray(sh.linkedAssetNames)
            ? sh.linkedAssetNames.filter((n): n is string => typeof n === 'string' && Boolean(n.trim()))
            : [],
          assetStates:
            sh.assetStates && typeof sh.assetStates === 'object' && !Array.isArray(sh.assetStates)
              ? Object.fromEntries(
                  Object.entries(sh.assetStates as Record<string, unknown>)
                    .filter(([, v]) => typeof v === 'string' && v.trim())
                    .map(([k, v]) => [k.trim(), (v as string).trim()])
                    .filter(([k]) => Boolean(k))
                )
              : undefined,
          normalizationWarnings: warnings.length > 0 ? warnings : undefined,
        };
      }),
  };
}

export function resolveShotLinkedAssetIds(
  assets: Asset[],
  linkedAssetNames: string[],
  shotText: string,
  sceneLocationAssetId?: string
): string[] {
  const normalizedNames = linkedAssetNames
    .map((n) => n.trim().toLowerCase())
    .filter(Boolean);

  const matched = assets
    .filter((a) => {
      const nameLower = a.name.trim().toLowerCase();
      const codeLower = a.code.trim().toLowerCase();
      return normalizedNames.some(
        (n) =>
          (nameLower && (nameLower.includes(n) || n.includes(nameLower))) ||
          (codeLower && (codeLower === n || n.includes(codeLower)))
      );
    })
    .map((a) => a.id);

  // Fallback: when the LLM omits linkedAssetNames or uses mismatched phrasing,
  // scan shot text for asset names/codes and include the scene's location asset.
  if (matched.length === 0) {
    const textLower = shotText.toLowerCase();
    for (const a of assets) {
      const nameLower = a.name.trim().toLowerCase();
      const codeLower = a.code.trim().toLowerCase();
      if ((nameLower && textLower.includes(nameLower)) || (codeLower && textLower.includes(codeLower))) {
        matched.push(a.id);
      }
    }
  }

  if (sceneLocationAssetId && assets.some((a) => a.id === sceneLocationAssetId) && !matched.includes(sceneLocationAssetId)) {
    matched.push(sceneLocationAssetId);
  }

  return Array.from(new Set(matched));
}

export function applyGeneratedPreviewToProject(
  prev: Project,
  preview: StudioGenerationPreview,
  replaceEmptyShell = true
): Project {
  const now = new Date().toISOString();

  if (preview.kind === 'bible') {
    const d = preview.data;
    const newDecisions = d.keyDecisions.map((kd, i) => ({
      id: `dec-ai-${Date.now().toString(36)}-${i}`,
      topic: kd.topic,
      decision: kd.decision,
      rationale: kd.rationale,
      status: '待决策' as const,
      owner: '创作者',
      updatedAt: now,
    }));
    const nextBible: ProjectBible = {
      coreTheme: d.coreTheme,
      toneAndPacing: d.toneAndPacing,
      visualGrammar: d.visualGrammar,
      colorScript: d.colorScript,
      lightingRules: d.lightingRules,
      cameraRules: d.cameraRules,
      continuityRules: d.continuityRules,
      keyDecisions: [...newDecisions, ...prev.bible.keyDecisions],
    };
    return {
      ...prev,
      stage: prev.stage === 'brief_clarification' || prev.stage === 'creative_input' ? 'project_bible' : prev.stage,
      bible: nextBible,
    };
  }

  if (preview.kind === 'story_scenes') {
    const d = preview.data;
    const isUnshotDraft = replaceEmptyShell && prev.shots.length === 0;

    const baseScenes = isUnshotDraft ? [] : prev.scenes;
    const startOrder = baseScenes.length + 1;
    const createdScenes: Scene[] = d.scenes.map((sc, idx) => ({
      id: `SC-${String(startOrder + idx).padStart(2, '0')}`,
      order: startOrder + idx,
      title: sc.title,
      locationAssetId: '',
      intExt: sc.intExt,
      timeOfDay: sc.timeOfDay,
      weather: sc.weather,
      lightingNote: sc.lightingNote,
      dramaticGoal: sc.dramaticGoal,
      spatialLayout: sc.spatialLayout,
      screenMap: sc.screenMap,
      scriptSegment: sc.scriptSegment,
      referencedAssetIds: [],
    }));

    const relations: CharacterRelation[] = d.relations.map((r, i) => ({
      id: `rel-ai-${Date.now().toString(36)}-${i}`,
      ...r,
    }));
    const beats: StoryBeat[] = d.beats.map((b, i) => ({
      id: `beat-ai-${Date.now().toString(36)}-${i}`,
      ...b,
    }));

    const preserveUserScript = hasUploadedScriptDraft(prev);

    return {
      ...prev,
      stage: 'scene_breakdown',
      story: {
        ...prev.story,
        logline: d.logline,
        themeStatement: d.themeStatement,
        relations: relations.length > 0 ? relations : prev.story.relations,
        beats: beats.length > 0 ? beats : prev.story.beats,
        scriptDraft: preserveUserScript
          ? prev.story.scriptDraft
          : createdScenes.map((s) => `${s.id} · ${s.title}\n${s.scriptSegment}`).join('\n\n'),
      },
      scenes: [...baseScenes, ...createdScenes],
    };
  }

  if (preview.kind === 'assets') {
    const existingNames = new Set(prev.assets.map((a) => a.name.trim().toLowerCase()));
    const nextAssets = [...prev.assets];
    const hasLocationMaster = nextAssets.some(
      (a) => a.type === 'location' && a.referenceAuthority === 'lighting_and_color_master'
    );
    let assignedLocationMaster = hasLocationMaster;
    for (const item of preview.data.assets) {
      if (existingNames.has(item.name.trim().toLowerCase())) continue;
      const countOfType = nextAssets.filter((a) => a.type === item.type).length + 1;
      let referenceAuthority: Asset['referenceAuthority'];
      if (item.type === 'character') {
        referenceAuthority = 'character_sheet_ignore_studio_bg';
      } else if (item.type === 'location') {
        referenceAuthority = assignedLocationMaster ? 'structure_only' : 'lighting_and_color_master';
        assignedLocationMaster = true;
      } else {
        referenceAuthority = 'appearance_only';
      }
      nextAssets.push({
        id: `ast-ai-${Date.now().toString(36)}-${nextAssets.length}`,
        code: `${ASSET_CODE_PREFIX[item.type]}-${String(countOfType).padStart(2, '0')}`,
        name: item.name,
        type: item.type,
        version: 1,
        status: '草稿',
        tags: item.tags,
        summary: item.summary,
        ...(item.shortAnchor ? { shortAnchor: item.shortAnchor } : {}),
        referenceAuthority,
        imagePrompt:
          item.imagePrompt ||
          synthesizeAssetImagePrompt(prev, {
            name: item.name,
            type: item.type,
            summary: item.summary,
            attributes: item.attributes,
          }),
        attributes: item.attributes,
        attachments: [],
        updatedAt: now,
      });
      existingNames.add(item.name.trim().toLowerCase());
    }

    const locationAssets = nextAssets.filter((a) => a.type === 'location');
    const findBestLocationId = (sc: Scene): string => {
      if (sc.locationAssetId) return sc.locationAssetId;
      const direct = locationAssets.find(
        (loc) => sc.title.includes(loc.name) || loc.name.includes(sc.title)
      );
      if (direct) return direct.id;
      const sceneCorpus = `${sc.title} ${sc.spatialLayout}`;
      const byTagOrOverlap = locationAssets.find((loc) => {
        if (loc.tags.some((t) => t.length >= 2 && sceneCorpus.includes(t))) return true;
        // Check 2-char Chinese noun overlap between scene title and location name
        const tokens = loc.name.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
        return tokens.some((tok) => {
          for (let i = 0; i <= tok.length - 2; i += 1) {
            if (sc.title.includes(tok.slice(i, i + 2))) return true;
          }
          return false;
        });
      });
      if (byTagOrOverlap) return byTagOrOverlap.id;
      return locationAssets.length === 1 ? locationAssets[0].id : '';
    };
    const updatedScenes = prev.scenes.map((sc) => {
      const matchedLocation = findBestLocationId(sc);
      const mentionedIds = nextAssets
        .filter((a) => sc.scriptSegment.includes(a.name) || sc.title.includes(a.name))
        .map((a) => a.id);
      return {
        ...sc,
        locationAssetId: matchedLocation,
        referencedAssetIds: Array.from(new Set([...sc.referencedAssetIds, ...mentionedIds])),
      };
    });

    return {
      ...prev,
      stage: 'asset_building',
      assets: nextAssets,
      scenes: updatedScenes,
    };
  }

  // storyboard_shots
  const sceneId = preview.sceneId;
  const targetScene = prev.scenes.find((sc) => sc.id === sceneId);
  const otherSceneShots = replaceEmptyShell
    ? prev.shots.filter((s) => s.sceneId !== sceneId)
    : prev.shots;
  const baseForBudget: Project = { ...prev, shots: otherSceneShots };
  const shotBudget = computeSceneShotBudget(baseForBudget, targetScene);
  const existingInScene = replaceEmptyShell
    ? 0
    : prev.shots.filter((s) => s.sceneId === sceneId).length;
  const boundedRawShots = preview.data.shots.slice(0, shotBudget.maxShots);
  const createdShots: Shot[] = boundedRawShots.map((sh, idx) => {
    const order = existingInScene + idx + 1;
    const scenePrefix = sceneId.replace(/^SC-?/i, 'S');
    const shotText = [sh.title, sh.action, sh.performance, sh.dialogue, sh.spatialRelation]
      .filter(Boolean)
      .join(' ');
    const linkedIds = resolveShotLinkedAssetIds(
      prev.assets,
      sh.linkedAssetNames,
      shotText,
      targetScene?.locationAssetId
    );
    const resolvedAssetStates: Record<string, string> = {};
    if (sh.assetStates) {
      for (const [rawKey, stateVal] of Object.entries(sh.assetStates)) {
        const keyLower = rawKey.trim().toLowerCase();
        const found = prev.assets.find((a) => {
          const n = a.name.trim().toLowerCase();
          const c = a.code.trim().toLowerCase();
          return (n && (n.includes(keyLower) || keyLower.includes(n))) || (c && c === keyLower);
        });
        if (found && stateVal.trim()) {
          resolvedAssetStates[found.id] = stateVal.trim();
        }
      }
    }

    const draftShot: Shot = {
      id: `shot-ai-${Date.now().toString(36)}-${idx}`,
      code: `${scenePrefix}-SH${String(order).padStart(2, '0')}`,
      sceneId,
      order,
      title: sh.title,
      narrativePurpose: sh.narrativePurpose,
      shotScale: sh.shotScale,
      cameraPosition: sh.cameraPosition,
      cameraAngle: sh.cameraAngle,
      cameraMovement: sh.cameraMovement,
      composition: sh.composition,
      subjectPlacement: sh.subjectPlacement,
      action: sh.action,
      performance: sh.performance,
      emotion: sh.emotion,
      spatialRelation: sh.spatialRelation,
      handScreenMapping: sh.handScreenMapping || undefined,
      axisSide: sh.axisSide,
      eyelineDirection: sh.eyelineDirection,
      lighting: sh.lighting,
      colorPalette: sh.colorPalette,
      visualStyle: prev.visualStyle,
      inPoint: '承接上一镜动作收尾',
      outPoint: '衔接下一镜切点',
      durationSec: sh.durationSec,
      editTransition: sh.editTransition,
      continuityNotes: sh.continuityNotes,
      audioPlan:
        sh.dialogue || sh.ambience || sh.sfx
          ? { dialogue: sh.dialogue, ambience: sh.ambience, sfx: sh.sfx, musicPolicy: 'none' }
          : undefined,
      linkedAssetIds: linkedIds,
      ...(Object.keys(resolvedAssetStates).length > 0 ? { assetStates: resolvedAssetStates } : {}),
      status: '规划中',
      blocking: {
        cameraX: 50,
        cameraY: 82,
        subjectX: 50,
        subjectY: 42,
        axisAngleDeg: 0,
      },
      promptVersions: [],
      activePromptVersion: 1,
      normalizationWarnings: sh.normalizationWarnings,
    };

    const compiled = synthesizeMasterPrompt(prev, draftShot);
    return {
      ...draftShot,
      promptVersions: [
        {
          id: `pv-${draftShot.id}-v1`,
          version: 1,
          createdAt: now,
          author: 'AI 分镜初始化',
          note: '根据分镜规格与关联资产自动合成',
          masterPrompt: compiled.masterPrompt,
          negativeConstraints: compiled.negativeConstraints,
          continuityConstraints: compiled.continuityConstraints,
          sourceHash: compiled.sourceHash,
        },
      ],
    };
  });

  return {
    ...prev,
    stage: 'shot_planning',
    shots: [...otherSceneShots, ...createdShots],
  };
}
