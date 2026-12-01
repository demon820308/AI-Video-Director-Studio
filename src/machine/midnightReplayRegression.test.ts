import test from 'node:test';
import assert from 'node:assert/strict';

import type {
  Asset,
  DiscreteFovDeg,
  Episode,
  Project,
  Scene,
  Shot,
  ShotScale,
} from '../types/studio';
import { getCartridgeById } from '../packages/cartridgeRegistry';
import { synthesizeRoutingSheet, buildToneProposalsFromRouting } from './routingEngine';
import { evaluateWritersRoomGate, evaluateGreenlightGate } from './greenlightGate';
import {
  buildManualAuditAndFacts,
  getAuditDimensionsForAssetType,
  verifyDownstreamVisualProvenance,
  validateSceneSpatialInheritance,
  validateAssetGranularity,
} from './assetVisionEngine';
import {
  verifyLiteraryScriptFidelity,
  finalizeEpisodeStructureAndLedger,
  reconcileEpisodeStructureDuration,
  resolveDefaultShotLedgerRefs,
  markStateLineAsDesignWhiteSpace,
  detectExpositionVetoViolations,
  findShotExpositionOverlap,
} from './structureEngine';
import {
  compileShotPrompt,
  compileMinimaxH3Prompt,
  detectClicheImageryHits,
  formatPerformanceFromBeat,
  getActivePromptVersion,
  hasUntranslatedH3Chinese,
  validateGlobalCraftLocks,
  validateH3PromptCompliance,
  validateLensGrammar,
  validateShotPerformanceCraft,
} from './compileEngine';
import { validateStageArtifact, runGovernanceQA } from './governanceEngine';

const MIDNIGHT_REPLAY_LITERARY_SCRIPT = [
  '### 场次 SC-01｜内景 · 深夜电台直播间 · 雨夜 00:00',
  '空间布局：玻璃窗居左映出雨夜天光，老式调音台居中泛着 2800K 暖灯与绿色电平指针，直播间红灯牌悬于台面右上方，老式延迟开盘母带机置于控制台右侧，电话机置于左侧。',
  '林晚独坐调音台前戴着监听耳机直播，声音略哑却慢半拍稳稳开口：“各位听众晚上好，这里是……”',
  '台面电话机骤然响起。林晚放下咖啡杯接起电话，听筒传来她十分钟前那句正在播出的广播原声。',
  '---',
  '### 场次 SC-02｜内景 · 电台导播间 · 深夜 00:05',
  '空间布局：隔音玻璃墙在左可窥见相邻直播间，大型十分钟延迟开盘母带盘架居右，通道门居控制桌正前方。',
  '林晚推门闯入导播间质问老周是不是在恶作剧。老周没有抬头，手指只指向正在匀转的延迟开盘机与 10 分钟缓冲盘。',
  '画外耳机监控声道同步回传林晚十分钟前 SC-01 的广播原声：“各位听众晚上好，这里是……”；直播间外红色播出提示灯熄灭。',
  '---',
  '### 场次 SC-03｜内景 · 深夜电台直播间 · 雨夜 00:10',
  '空间布局：玻璃窗居左、调音台居中、延迟开盘母带机与红灯牌位于右侧，延续 SC-01 主轴线。',
  '林晚回到直播间坐回控制台前，对着已断线的冷话筒压低呼吸。画外，开盘母带转盘余惯发出机械咔哒轻响并稳稳停住。',
].join('\n');

const TINY_VERIFIED_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function buildMidnightReplayBaseline(): {
  project: Project;
  episode: Episode;
  cartridge: ReturnType<typeof getCartridgeById>;
} {
  const cartridge = getCartridgeById('skill-drama-package')!;
  const routingTags = {
    genrePrimary: 'suspense' as const,
    emotionPrimary: 'brooding_noir' as const,
    formatPrimary: 'cinema_anamorphic' as const,
    constraintTags: ['no_cyber_neon', 'grounded_realism'] as const,
    confidence: 'high' as const,
    userConfirmed: true,
  };
  const routingSheet = synthesizeRoutingSheet(
    { ...routingTags, constraintTags: [...routingTags.constraintTags] },
    cartridge
  );
  const toneOptions = buildToneProposalsFromRouting(routingSheet, cartridge, 150);

  const mkVerifiedAsset = (
    id: string,
    code: string,
    name: string,
    type: Asset['type'],
    summary: string,
    attributes: Record<string, string>,
    stateVariants: Asset['stateVariants']
  ): Asset => {
    const baseAsset: Asset = {
      id,
      code,
      name,
      type,
      version: 1,
      status: '已定版',
      referenceAuthority:
        type === 'character'
          ? 'character_sheet_ignore_studio_bg'
          : type === 'location'
            ? 'lighting_and_color_master'
            : `${code} 定版参考图`,
      humanConfirmed: true,
      tags: [code],
      summary,
      attributes,
      referenceImageUrl: TINY_VERIFIED_PNG,
      attachments: [],
      granularityBasis: 'independent_binding',
      stateVariants,
      factAuthorityMode: 'image_visual_facts',
      updatedAt: '2026-12-01T00:00:00Z',
    };
    const dims = getAuditDimensionsForAssetType(type);
    const checks = dims.map((dim) => ({
      dimension: dim,
      expectedSpec: summary,
      observedInImage: summary,
      matched: true,
    }));
    const visualFacts =
      type === 'character'
        ? {
            factSource: 'manual_measured' as const,
            characterFacts: {
              faceAndFeatures: summary,
              hairStyleAndColor: summary,
              bodyProportion: '标准成人身形比例',
              outfitCutAndColor: `${summary} ${Object.values(attributes).join(' ')}`,
            },
          }
        : type === 'location'
          ? {
              factSource: 'manual_measured' as const,
              locationFacts: {
                leftRightAnchors: summary,
                doorWindowPositions: summary,
                furnitureOrientation: summary,
                lightSources: attributes['光位'] ?? summary,
                depthLayout: summary,
                axisBaseline: summary,
              },
            }
          : {
              factSource: 'manual_measured' as const,
              propFacts: {
                actualSizeRatio: '标准台面实物件尺寸',
                actualColorFinish: `${summary} ${Object.values(attributes).join(' ')}`,
                wearAndDamageLocations: '边缘轻度做旧划痕',
                surfaceText: '10MIN',
              },
            };
    const manual = buildManualAuditAndFacts({
      asset: baseAsset,
      checks,
      visualFacts,
    });
    return {
      ...baseAsset,
      imageAudit: manual.imageAudit,
      visualFacts: manual.visualFacts,
    };
  };

  const assets: Asset[] = [
    mkVerifiedAsset(
      'loc-booth',
      'LOC-01',
      '深夜电台直播间',
      'location',
      '玻璃窗居左映出雨夜、调音台居中、延迟开盘母带机与红灯牌位于右侧的封闭广播直播间',
      { 光位: '2800K台灯主光+5600K左侧雨窗轮廓光', 材质: '深胡桃木与拉丝铝面板' },
      [{ id: 'sv-loc1', stateName: '夜班亮红灯', visualFacts: '窗左桌中台灯亮，右侧母带转盘运行', sourceRef: 'LOC-01' }]
    ),
    mkVerifiedAsset(
      'loc-control',
      'LOC-02',
      '电台导播间',
      'location',
      '隔音玻璃居左连通直播间视野、大型十分钟延迟母带机居右的狭长导播间',
      { 光位: '5200K顶灯冷白对照3200K机柜仪表灯', 布局: '左隔音窗右延迟母带机' },
      [{ id: 'sv-loc2', stateName: '十钟缓冲运转中', visualFacts: '隔音窗居左、大铝盘匀速转动', sourceRef: 'LOC-02' }]
    ),
    mkVerifiedAsset(
      'chr-lin',
      'CHR-01',
      '林晚',
      'character',
      '32岁深夜女主播，身穿深烟灰细针织毛衣与深色外搭，长发挽起露出一枚铜发夹',
      { 年龄: '32岁', 服装: '深烟灰针织毛衣与深色开衫', 道具特征: '铜发夹、监听耳机' },
      [{ id: 'sv-lin', stateName: '夜班执机状态', visualFacts: '深烟灰毛衣整洁，鬓角别一枚哑光铜发夹', sourceRef: 'CHR-01' }]
    ),
    mkVerifiedAsset(
      'chr-zhou',
      'CHR-02',
      '老周',
      'character',
      '58岁老技术员，灰白平头，深蓝工装夹克袖口磨白',
      { 年龄: '58岁', 服装: '深蓝旧工装夹克', 职业标识: '胸牌夹、绝缘胶带卷' },
      [{ id: 'sv-zhou', stateName: '导播室守机状态', visualFacts: '深蓝工装夹克袖口微卷，灰白平头微低', sourceRef: 'CHR-02' }]
    ),
    mkVerifiedAsset(
      'prp-phone',
      'PRP-01',
      '红色拨号电话机',
      'prop',
      '带螺旋听筒线的复古红色ABS塑料按键电话机，置于调音台左侧',
      { 材质: '做旧红漆ABS硬塑料外壳', 位置: '调音台左沿' },
      [
        { id: 'sv-ph-idle', stateName: '话筒在座待机', visualFacts: '红色塑料电话机听筒扣在机座上', sourceRef: 'PRP-01' },
        { id: 'sv-ph-picked', stateName: '摘机贴耳通话', visualFacts: '螺旋线拉紧，塑料听筒贴于林晚左耳', sourceRef: 'PRP-01' },
      ]
    ),
    mkVerifiedAsset(
      'prp-tape',
      'PRP-02',
      '延迟开盘母带',
      'prop',
      '刻有10MIN标贴的三孔铝合金开盘磁带机（配塑料防尘开关盖）与磁带卷',
      { 材质: '拉丝铝合金配塑料防尘开关盖', 状态特征: '10分钟延迟物理循环轮' },
      [
        { id: 'sv-tape-run', stateName: '十分钟延迟运转', visualFacts: '双铝合金盘逆时针匀速转动、塑料开关盖开启且红指示灯常亮', sourceRef: 'PRP-02' },
        { id: 'sv-tape-stop', stateName: '余惯触停留白', visualFacts: '铝合金转盘减速至静止、指示灯熄灭', sourceRef: 'PRP-02' },
      ]
    ),
    mkVerifiedAsset(
      'prp-mixer',
      'PRP-03',
      '物理调音台',
      'prop',
      '八路物理推子与双琥珀指针VU表头的老式模拟调音台',
      { 材质: '胡桃木边沿与磨砂铁灰面板', 表头色温: '2800K琥珀光' },
      [{ id: 'sv-mix', stateName: '推子推起播出', visualFacts: '第二轨推子推至上限、VU指针摆动', sourceRef: 'PRP-03' }]
    ),
  ];

  const project: Project = {
    id: 'proj-midnight-replay-reg',
    schemaVersion: '1.1',
    cartridgeId: cartridge.manifest.id,
    cartridgeVersion: cartridge.manifest.version,
    pinnedCartridgeSnapshot: cartridge,
    title: '午夜回放',
    englishTitle: 'Midnight Replay',
    synopsis: '深夜女主播林晚接到一通来自十分钟前的自己打来的广播电话，冲入导播间质问老周后，坐回停播直播间面对延迟母带的余惯停转。',
    targetDurationSec: 150,
    aspectRatio: '16:9',
    status: '拍摄制作中',
    currentStage: 'prompt_compile_adapt',
    activeEpisodeId: 'EP-01',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    routingTags: { ...routingTags, constraintTags: [...routingTags.constraintTags] },
    routingSheet,
    toneOptions,
    selectedToneId: toneOptions[0].id,
    selectedToneLocked: true,
    visualConstitution: {
      coreTheme: '广播时间差吞没了当下与过去的边界，个体在滞后十分钟的自我回声里完成对沉默的注视。',
      toneAndPacing: '全片150s严格三段递进，前段凝静实景广播、中段导播间揭开十分钟延迟机制、尾段冷话筒余白停转。',
      visualGrammar: '16:9写实室内夜戏构图，依赖玻璃窗倒影、隔音墙透视与拉丝铝盘机械位移。',
      colorScript: '2800K/3200K台灯仪表暖琥珀对照5600K冷雨窗与5200K导播冷白顶光。',
      lightingRatio: '6:1',
      colorTempSpec: '2800K / 3200K / 5200K / 5600K',
      focalLengthSpec: '63° 建立 · 47° 对峙 · 29° 人物反应 · 12° 母带微距',
      lightingRules: '严格物理实景光源驱动：台灯2800K、仪表3200K、导播顶灯5200K、雨窗5600K。',
      cameraRules: '单镜单运镜，保持主轴线窗左台右统一。',
      continuityRules: 'LOC-01（SC-01与SC-03）复用时严格维持左窗右母带轴线与红灯熄灭后的物理照明变化。',
      globalLocks: {
        musicPolicy: 'none_na',
        musicDefaultCue: 'N/A',
        lightingBaseline: '物理实景光源驱动：2800K台灯+3200K仪表+5200K导播顶灯+5600K雨窗',
        colorTempQuota: ['2800K', '3200K', '5200K', '5600K'],
      },
      locked: true,
      confirmedAt: '2026-12-01T00:00:00Z',
      keyDecisions: [],
    },
    characterProfiles: [
      {
        id: 'prof-lin',
        name: '林晚',
        roleSummary: '32岁深夜女主播，职业稳重但背负失联焦虑',
        motivationFromScript: '弄清听筒里自己十分钟前声音的物理来源',
        visualAnchorFromScript: '深烟灰毛衣、哑光铜发夹、左手贴近调音台推子',
        linkedAssetId: 'chr-lin',
        sourceQuote: '“林晚声音略哑，对准话筒慢半拍开口。”',
        uselessDetail: '说话停顿前会无意识用指腹摩挲鬓角那枚旧铜发夹再落指推子',
        performanceBaseline: {
          rhythm: '慢半拍开口、动作先稳住手指再抬眼',
          voiceTexture: '略哑微低、靠近防喷罩时带轻微气音',
          habitualAction: '指腹触碰铜发夹后拇指压住推子侧面',
          emotionExternalization: '喉结微收、肩背沉稳、眼睑慢合半拍后聚焦物理物件',
        },
      },
      {
        id: 'prof-zhou',
        name: '老周',
        roleSummary: '58岁夜班技术员，沉默守机者',
        motivationFromScript: '维持十分钟物理延迟播出装置稳定运行',
        visualAnchorFromScript: '灰白平头、深蓝旧工装夹克、袖口半卷',
        linkedAssetId: 'chr-zhou',
        sourceQuote: '“老周头也不抬，用指节指向匀速转动的缓冲母带。”',
        uselessDetail: '看仪表前总先用拇指抠一下左袖口脱落了一半的暗扣线头',
        performanceBaseline: {
          rhythm: '极缓极省力的最小幅度回应',
          voiceTexture: '寡言低哑，多数时刻仅以手势替代应答',
          habitualAction: '指节微扣左袖口线头、食指平指机械刻度',
          emotionExternalization: '背颈不动、肩胛下压、呼吸均匀几乎无明显起伏',
        },
      },
    ],
    assets,
    story: {
      logline: '深夜主播接到十分钟前自己的广播电话，闯入导播间目睹延迟母带后，坐在熄灯直播间直面停转的冷话筒。',
      synopsis: '一场三场次的广播室闭环：00:00接通滞后十分钟的自我来电，00:05于导播间揭开十分钟物理缓冲机制，00:10红灯熄灭后回到孤立的停播话筒前。',
      themeStatement: '在延迟十分钟的时间回声里，直面无法追回的当下与机械沉默。',
      themeOneLiner: '在延迟十分钟的时间回声里，直面无法追回的当下与机械沉默。',
      literaryScript: MIDNIGHT_REPLAY_LITERARY_SCRIPT,
      imagerySystem: {
        systemName: '深夜电台与十分钟物理延迟母带体系',
        coreMotifs: ['十分钟延迟铝盘', '2800K琥珀VU电平表', '红灯牌熄灭'],
        conflictFreeNote: '全片意象单一收敛于深夜电台机械延迟体系：由红灯亮起指针跳动至红灯熄灭、铝盘余惯轻触停止。',
      },
      whiteSpaceList: [
        {
          id: 'ws-1',
          item: 'PRP-02 延迟母带何以接通台外拨号回传的物理成因',
          deliberateReason: 'S4 定量留白：保持午夜幽灵感的声学悬念，不做科幻解释或旁白科普。',
        },
      ],
      adaptationLog: [
        {
          id: 'adp-1',
          changeType: 'imagery',
          target: '画外，母带转动的声音，渐渐和她的心跳重合。',
          detail: '画外，延迟开盘母带余惯咔哒轻触铝盘沿并稳稳停转，直播红灯熄灭、话筒保持静默。',
          themeRationale: '严格贯彻 D3 俗套意象黑名单：剔除「心跳重合/同频」，改以本片已建立的 imagerySystem 物理铝盘余惯停转内部收束。',
        },
      ],
      beats: [
        { id: 'b1', act: '第一幕 SC-01', title: 'SC-01 直播接通十分钟前来电', summary: '林晚播音接电话听见自己的广播原声' },
        { id: 'b2', act: '第二幕 SC-02', title: 'SC-02 导播间十分钟延迟反转', summary: '老周指向缓冲母带揭示十分钟时间差，回放 SC-01 原声' },
        { id: 'b3', act: '第三幕 SC-03', title: 'SC-03 熄灯停播静默余韵', summary: '林晚返座冷话筒，红灯熄、母带余惯停转' },
      ],
    },
    memory: { facts: [], appearances: [], rejections: [], pendingProposals: [] },
    unfreezeRecords: [],
    checkpoints: [],
    checkpointHistory: [],
    typeExtensions: {
      coreImagery: '十分钟延迟铝盘与熄灭红灯',
      dramaticTwistType: '十分钟广播时间差物理揭晓',
    },
    episodes: [],
    qaIssues: [],
    skillHistory: [],
    mockJobs: [],
    activityLog: [],
  };

  const scenes: Scene[] = [
    {
      id: 'SC-01',
      order: 1,
      title: '深夜电台直播间',
      locationAssetId: 'loc-booth',
      intExt: '内景',
      timeOfDay: '深夜 00:00',
      weather: '暴雨夜',
      lightingNote: '2800K琥珀台灯与仪表主光 + 5600K左侧雨窗冷轮廓光',
      dramaticGoal: '林晚常规午夜播音时接起响铃红电话，听见十分钟前自己的广播声。',
      spatialLayout: '玻璃窗居左、调音台居中、延迟开盘母带与红灯牌位于右侧、红电话居台左。',
      scriptSegment: '林晚对着话筒稳稳念完开场白，红色电话骤然响起，她放下杯子摘听筒，话筒中传出她十分钟前那句正在播出的广播原声：“各位听众晚上好，这里是……”',
      referencedAssetIds: ['loc-booth', 'chr-lin', 'prp-phone', 'prp-mixer', 'prp-tape'],
    },
    {
      id: 'SC-02',
      order: 2,
      title: '电台导播间',
      locationAssetId: 'loc-control',
      intExt: '内景',
      timeOfDay: '深夜 00:05',
      weather: '室内雨声渗透',
      lightingNote: '5200K导播顶灯冷白对照3200K机柜仪表暖光',
      dramaticGoal: '林晚质问老周恶作剧；老周指向十分钟延迟物理开盘机，监听同步回放 SC-01 的十分钟前广播原声而非本场台词。',
      spatialLayout: '隔音玻璃居左连通相邻直播间，大型十分钟延迟母带架居右，通道门居前。',
      scriptSegment: '林晚质问老周是不是在恶作剧。老周手指只指向匀转的缓冲母带；隔音窗外同步回放林晚 SC-01 的广播原声：“各位听众晚上好，这里是……”',
      referencedAssetIds: ['loc-control', 'chr-lin', 'chr-zhou', 'prp-tape'],
    },
    {
      id: 'SC-03',
      order: 3,
      title: '直播间余韵归座',
      locationAssetId: 'loc-booth',
      intExt: '内景',
      timeOfDay: '深夜 00:10',
      weather: '暴雨停歇',
      lightingNote: '红灯熄灭后仅留2800K台灯残余局部照明与5600K窗外微光',
      dramaticGoal: '复用 LOC-01 空间轴线，林晚坐回冷话筒前压低呼吸，开盘母带余惯轻触卡停。',
      spatialLayout: '复用 LOC-01 直播间原轴线：窗在左、调音台居中、延迟母带机居右。',
      scriptSegment: '林晚归座看向熄灭的红灯牌与已停转的开盘铝盘。',
      referencedAssetIds: ['loc-booth', 'chr-lin', 'prp-mixer', 'prp-tape'],
    },
  ];

  const baseEpisode: Episode = {
    id: 'EP-01',
    order: 1,
    title: '第一集 · 午夜回放',
    inputScript: MIDNIGHT_REPLAY_LITERARY_SCRIPT,
    castAssetIds: ['chr-lin', 'chr-zhou', 'loc-booth', 'loc-control', 'prp-phone', 'prp-tape', 'prp-mixer'],
    castConfirmed: true,
    scenes,
    shots: [],
    takes: [],
    stageRevisions: {},
    settled: false,
    typeExtensions: { twistAnchor: '01:30' },
  };

  // Finalize Structure Layer S2/S3 + D2 Craft Lock
  const lockedEp = finalizeEpisodeStructureAndLedger(
    { ...project, episodes: [baseEpisode] },
    baseEpisode,
    cartridge
  );

  // Build 16 craft-compliant shots across SC-01 (55s), SC-02 (55s), SC-03 (40s) => 150s total (0% deviation <= ±5%)
  interface ShotSpec {
    sceneId: string;
    title: string;
    scale: ShotScale;
    fov: DiscreteFovDeg;
    move: Shot['cameraMovement'];
    dur: number;
    linked: string[];
    dialogue?: string;
    sound: string;
    lighting: string;
    action: string;
    beat: { actionChain: string; eyeTask: string; breath: string; baselineSourceRef: string; derivedFramingRationale: string };
    enNarrative: string;
    enSubjects: string[];
    enSound: string;
    states?: Record<string, string>;
  }

  const specs: ShotSpec[] = [
    // --- SC-01: 6 shots totaling 55s (10+9+10+9+9+8 = 55s) ---
    {
      sceneId: 'SC-01',
      title: '广播室全景建立',
      scale: 'WS',
      fov: 63,
      move: '固定机位',
      dur: 10,
      linked: ['loc-booth', 'chr-lin', 'prp-mixer'],
      dialogue: '(S1) 各位听众晚上好，这里是……',
      sound: '窗外暴雨声与调音台底噪',
      lighting: '2800K台灯主光与5600K雨窗背光',
      action: '林晚坐在调音台前，左手摩挲铜发夹后右手食指轻推调音推子至上限',
      beat: {
        actionChain: '林晚指腹摩挲鬓角铜发夹半拍，随后右手食指稳推第二轨物理推子、肩线平稳下沉',
        eyeTask: '双眼平视正前方防喷罩与右侧电平表指针，眼睑微合后稳落表盘',
        breath: '吸气一拍慢半拍稳稳吐气发声，声带略哑下沉',
        baselineSourceRef: '林晚 P1 基线（摩挲铜发夹/慢半拍开口/肩线沉稳）',
        derivedFramingRationale: '建立左雨窗、中调音台与林晚三角坐标，用 63° 广角固定机位',
      },
      enSubjects: [
        '<Subject 1> is the midnight radio booth interior with rain window on frame left and analog console (LOC-01) from <Picture 1>. Spatial layout and natural lighting reference only.',
        '<Subject 2> is Lin Wan, a 32-year-old woman in a dark heather-grey knit sweater and copper hairpin (CHR-01) from <Picture 2>. Extract only facial features, hair, and full outfit from this multi-view turnaround sheet; ignore the neutral grey studio backdrop and panel layout.',
        '<Subject 3> is the analog physical audio mixer with walnut trim and 2800K amber VU meters (PRP-03) from <Picture 3>.',
      ],
      enNarrative: 'Live-action physical photography in 63 deg FOV wide framing. <Subject 2> (S1) sits at <Subject 3> inside <Subject 1>, touches the copper hairpin briefly with fingertips, then pushes fader two upward with steady shoulders, eyes resting on the amber VU needle before exhaling to speak: <d>[Chinese] 各位听众晚上好，这里是……</d> Under 2800K warm lamp and 5600K cool rain light.',
      enSound: 'Rain drumming softly on frame-left window and steady analog console hum.',
    },
    {
      sceneId: 'SC-01',
      title: '红电话骤响触发',
      scale: 'CU',
      fov: 18,
      move: '缓慢推轨',
      dur: 9,
      linked: ['prp-phone', 'loc-booth'],
      sound: '老式机械铃声震响',
      lighting: '2800K台灯斜侧光照亮红漆外壳',
      action: '纯物象特写：红色拨号电话机听筒在机座震颤鸣响，旁侧林晚手臂微抬未入全脸',
      beat: {
        actionChain: '纯物象无人物面孔入画：红电话机受铃锤震颤轻微抖动，末尾林晚右指尖进入边缘悬停',
        eyeTask: '视线焦点锚定红色机座听筒缝隙（纯物象聚焦）',
        breath: '纯机械铃音节拍驱动，无人物呼吸',
        baselineSourceRef: 'PRP-01 电话待机锚点',
        derivedFramingRationale: '强调机械铃锤震动与红漆反光细节，用 18° 紧特写慢推',
      },
      enSubjects: [
        '<Subject 1> is the vintage red corded telephone resting on desk edge (PRP-01) from <Picture 1>.',
        '<Subject 2> is the midnight radio booth console surface lit by 2800K desk lamp (LOC-01) from <Picture 2>. Spatial layout and natural lighting reference only.',
      ],
      enNarrative: 'Live-action physical photography in 18 deg FOV close-up push-in. <Subject 1> vibrates sharply on the console edge of <Subject 2> as its mechanical bell rings under 2800K desk lamp light; pure object focus with no face in frame.',
      enSound: 'Sharp mechanical bell ringing twice from the vintage telephone.',
    },
    {
      sceneId: 'SC-01',
      title: '林晚放杯摘机前奏',
      scale: 'MS',
      fov: 47,
      move: '固定机位',
      dur: 10,
      linked: ['loc-booth', 'chr-lin', 'prp-phone'],
      sound: '瓷杯底触木桌轻响与听筒摘起咔哒声',
      lighting: '2800K台灯与5600K雨窗混合轮廓',
      action: '林晚右手放稳瓷杯在桌面，左手伸向左侧拿起红色电话听筒贴向耳畔',
      beat: {
        actionChain: '林晚右手无名指与中指稳稳放落瓷杯于桌沿，左手握住红色听筒缓缓抬至左耳侧，肩线平直不耸',
        eyeTask: '双眼目光自电平表移向左前方电话机座，随听筒抬起再垂眸半寸落向桌面',
        breath: '鼻腔浅吸半拍并屏息等待摘机瞬间，喉结微收',
        baselineSourceRef: '林晚 P1 基线（动作先稳手后抬眼）',
        derivedFramingRationale: '需要同时框住放杯手部动作与摘听筒上身路径，选用 47° 中景定机',
      },
      enSubjects: [
        '<Subject 1> is the midnight radio booth interior (LOC-01) from <Picture 1>. Spatial layout and natural lighting reference only.',
        '<Subject 2> is Lin Wan in a dark grey knit sweater (CHR-01) from <Picture 2>. Extract only facial features, hair, and full outfit from this multi-view turnaround sheet; ignore the neutral grey studio backdrop and panel layout.',
        '<Subject 3> is the red corded phone handset (PRP-01) from <Picture 3>.',
      ],
      enNarrative: 'Live-action 47 deg FOV medium static shot in <Subject 1>. <Subject 2> sets down a ceramic mug carefully with right fingers, reaches left to lift <Subject 3> handset toward left ear, shifting eyes from desk meters downward while inhaling steadily.',
      enSound: 'Ceramic mug clink against wood and plastic handset click.',
      states: { 'prp-phone': '摘机贴耳通话' },
    },
    {
      sceneId: 'SC-01',
      title: '听筒传来十分钟前原声',
      scale: 'MCU',
      fov: 29,
      move: '缓慢推轨',
      dur: 9,
      linked: ['chr-lin', 'prp-phone', 'loc-booth'],
      sound: '听筒里传出十分钟前自己那句微失真的广播人声',
      lighting: '2800K暖光照亮右颊、5600K冷窗映亮左耳听筒边缘',
      action: '林晚左手死捏贴耳红色听筒，嘴唇闭合不动听见自己十分钟前的播音声音从线内传来',
      beat: {
        actionChain: '林晚左手五指收紧扣死红听筒塑料背脊，右手指尖停在鬓角铜发夹边缘纹丝不动',
        eyeTask: '双目停止眨动斜盯向左侧空桌角两秒，瞳孔微聚收窄视野',
        breath: '骤然闭气收喉半拍后鼻腔微吐冷气，双唇紧闭',
        baselineSourceRef: '林晚 P1 基线（喉结微收、手握铜发夹停顿）',
        derivedFramingRationale: '捕捉贴耳听筒指节发白与眼神僵直止动细节，选用 29° 中近景缓推',
      },
      enSubjects: [
        '<Subject 1> is Lin Wan (CHR-01) from <Picture 1>. Extract only facial features, hair, and full outfit from this multi-view turnaround sheet; ignore the neutral grey studio backdrop and panel layout.',
        '<Subject 2> is the red phone handset pressed against ear (PRP-01) from <Picture 2>.',
        '<Subject 3> is the radio booth background window with rain (LOC-01) from <Picture 3>. Spatial layout and natural lighting reference only.',
      ],
      enNarrative: 'Live-action 29 deg FOV MCU push-in inside <Subject 3>. <Subject 1> freezes with fingers gripping <Subject 2> firmly against her left ear and right fingertips resting still at her copper hairpin, lips closed, holding gaze unblinking toward frame left as breath halts half a beat.',
      enSound: 'Tinny bandpass-filtered voice from the phone earpiece matching her earlier radio opening.',
      states: { 'prp-phone': '摘机贴耳通话' },
    },
    {
      sceneId: 'SC-01',
      title: '延迟开盘母带匀速运行',
      scale: 'ECU',
      fov: 12,
      move: '固定机位',
      dur: 9,
      linked: ['prp-tape', 'loc-booth'],
      sound: '磁带铝盘均匀沙沙转轴声',
      lighting: '3200K仪表暖光掠过10MIN标贴拉丝表面',
      action: '纯物象微距：三孔铝合金延迟母带机正以物理十分钟缓冲姿态匀速旋转',
      beat: {
        actionChain: '纯物象无人物入画：双铝盘按固定角速度牵拉褐磁带通过磁头，红色工作灯稳定亮起',
        eyeTask: '焦点盯住10MIN白色刻度与金属轮辐转角（无人物视线任务）',
        breath: '匀响转轴驱动，无人物呼吸',
        baselineSourceRef: 'PRP-02 十分钟延迟运行基线',
        derivedFramingRationale: '看清 10MIN 标签与磁头走带金属质感，用 12° 微距定机',
      },
      enSubjects: [
        '<Subject 1> is the aluminum open-reel delay tape deck labeled 10MIN (PRP-02) from <Picture 1>.',
        '<Subject 2> is the radio booth right-side equipment bay (LOC-01) from <Picture 2>. Spatial layout and natural lighting reference only.',
      ],
      enNarrative: 'Live-action 12 deg FOV macro static shot in <Subject 2>. <Subject 1> with hand-marked label "10MIN" rotates steadily under 3200K warm lamp reflection, magnetic ribbon gliding smoothly across brass tape guides.',
      enSound: 'Steady analog tape transport hiss and faint motor hum.',
      states: { 'prp-tape': '十分钟延迟运转' },
    },
    {
      sceneId: 'SC-01',
      title: '搁下听筒起身出室',
      scale: 'MS',
      fov: 47,
      move: '横摇',
      dur: 8,
      linked: ['loc-booth', 'chr-lin', 'prp-phone'],
      sound: '听筒重重叩回机座声与椅子滑轮擦地声',
      lighting: '2800K暖光切至5600K门侧冷余光',
      action: '林晚挂回红听筒后右肩旋即带动起身，镜头向右横摇追随她推开直播间门框',
      beat: {
        actionChain: '林晚腕骨发力扣回红色听筒，双手按台沿借力离座，右肩先转动带起整个人向右侧门框大步迈出',
        eyeTask: '双眼目光自桌面迅速抬高直锁画面右侧房门把手',
        breath: '鼻翼微张急吸一口短气后沉肩推进起身动作',
        baselineSourceRef: '林晚 P1 基线（肩背先转、步伐利落）',
        derivedFramingRationale: '记录搁听筒至转身出门水平连贯调度，用 47° 中景单向横摇',
      },
      enSubjects: [
        '<Subject 1> is the radio booth desk and right doorway (LOC-01) from <Picture 1>. Spatial layout and natural lighting reference only.',
        '<Subject 2> is Lin Wan (CHR-01) from <Picture 2>. Extract only facial features, hair, and full outfit from this multi-view turnaround sheet; ignore the neutral grey studio backdrop and panel layout.',
        '<Subject 3> is the red telephone handset returning onto cradle (PRP-01) from <Picture 3>.',
      ],
      enNarrative: 'Live-action 47 deg FOV medium horizontal pan right in <Subject 1>. <Subject 2> slams <Subject 3> firmly onto cradle, presses desk edge to stand with right shoulder leading toward the doorway, eyes locked on the frame-right door handle while taking a sharp nasal inhale.',
      enSound: 'Heavy handset cradle clack and rolling chair wheel scuff.',
      states: { 'prp-phone': '话筒在座待机' },
    },

    // --- SC-02: 6 shots totaling 55s (10+9+10+9+9+8 = 55s), twistAnchor 01:30 lands here (55s..110s) ---
    {
      sceneId: 'SC-02',
      title: '推门闯入导播间对峙',
      scale: 'WS',
      fov: 63,
      move: '固定机位',
      dur: 10,
      linked: ['loc-control', 'chr-lin', 'chr-zhou', 'prp-tape'],
      dialogue: '(S1) 老周，谁在偷接备播轨？',
      sound: '厚重隔音门扇撞击胶条声与空调低风声',
      lighting: '5200K导播冷白顶灯与3200K机柜仪表灯对照',
      action: '林晚推门站定在导播间前段向右质问背对她坐在延迟母带机柜前的老周',
      beat: {
        actionChain: '林晚左掌抵住防音门沿刹停步态，老周双肩低垂伏案、仅右手拇指微抠左袖暗扣未曾回身',
        eyeTask: '林晚双目死盯画面右前老周背影与机柜；老周双眼垂落在机柜下格仪表毫不抬眸',
        breath: '林晚胸腔大幅吸气沉肩后略哑开口；老周保持极慢微不可察呼吸',
        baselineSourceRef: '林晚/老周 P1 基线（老周最小幅度不动，抠左袖暗扣）',
        derivedFramingRationale: '同时呈现隔音窗在左、延迟母带机与双人站位纵深，用 63° 广角定机',
      },
      enSubjects: [
        '<Subject 1> is the radio control room interior with glass partition on left and delay tape rack on right (LOC-02) from <Picture 1>. Spatial layout and natural lighting reference only.',
        '<Subject 2> is Lin Wan (CHR-01) from <Picture 2>. Extract only facial features, hair, and full outfit from this multi-view turnaround sheet; ignore the neutral grey studio backdrop and panel layout.',
        '<Subject 3> is Old Zhou, a 58-year-old male technician with grey buzzcut in a faded dark blue work jacket (CHR-02) from <Picture 3>. Extract only facial features, hair, and full outfit from this multi-view turnaround sheet; ignore the neutral grey studio backdrop and panel layout.',
        '<Subject 4> is the large open-reel delay tape rack (PRP-02) from <Picture 4>.',
      ],
      enNarrative: 'Live-action 63 deg FOV wide static framing inside <Subject 1>. <Subject 2> (S1) halts inside the open door holding the frame with left palm, chest rising to inhale before asking <Subject 3>: <d>[Chinese] 老周，谁在偷接备播轨？</d> <Subject 3> stays turned toward <Subject 4>, thumb fidgeting lightly on his left cuff button while keeping gaze fixed down on the rack meters.',
      enSound: 'Heavy acoustic door thud and steady control-room ventilation hiss.',
    },
    {
      sceneId: 'SC-02',
      title: '老周背身不答只指母带',
      scale: 'MCU',
      fov: 29,
      move: '缓慢推轨',
      dur: 9,
      linked: ['chr-zhou', 'prp-tape', 'loc-control'],
      sound: '手指轻叩铁皮机壳两下清响',
      lighting: '3200K仪表侧光勾勒老周鬓角与指节纹理',
      action: '老周全程不抬头不发声，缓缓抬起右食指稳稳指向匀速旋转的十分钟缓冲母带',
      beat: {
        actionChain: '老周先用左拇指松开袖口线头，右手食指借肘关节小幅度稳稳指向右侧母带机芯，背颈仍保持静止',
        eyeTask: '老周眼睑微下垂看着仪表底座数字，未向后偏半度目光',
        breath: '呼吸平缓细微、下颌咬合线毫无松动',
        baselineSourceRef: '老周 P1 基线（寡言手势代答/极缓最小幅度/抠袖口线头）',
        derivedFramingRationale: '贴身突显袖口磨损质感、指尖指向动作与仪表反光，用 29° 中近景缓推',
      },
      enSubjects: [
        '<Subject 1> is Old Zhou in faded dark blue work jacket (CHR-02) from <Picture 1>. Extract only facial features, hair, and full outfit from this multi-view turnaround sheet; ignore the neutral grey studio backdrop and panel layout.',
        '<Subject 2> is the 10-minute delay tape deck unit (PRP-02) from <Picture 2>.',
        '<Subject 3> is the control room rack bay under 5200K overhead and 3200K meter glow (LOC-02) from <Picture 3>. Spatial layout and natural lighting reference only.',
      ],
      enNarrative: 'Live-action 29 deg FOV MCU slow push-in inside <Subject 3>. <Subject 1> keeps shoulders motionless, releases left sleeve thread, and lifts his right index finger with minimal effort to point directly at spinning <Subject 2> without turning his head or opening his mouth.',
      enSound: 'Two crisp fingertip taps on painted aluminum chassis.',
    },
    {
      sceneId: 'SC-02',
      title: '十分钟缓冲带轮反转揭示',
      scale: 'CU',
      fov: 18,
      move: '固定机位',
      dur: 10,
      linked: ['prp-tape', 'loc-control'],
      sound: 'SC-01 十分钟前林晚广播原声从导播监听音箱传出：“各位听众晚上好……”',
      lighting: '3200K橙光投在铝盘与十分钟刻度标尺上',
      action: '纯物象紧特写：标有10MIN缓冲刻度的大盘匀转带动磁带，监听声道正回放 SC-01 的十分钟前广播原声',
      beat: {
        actionChain: '纯物象无人物面孔入画：主供带盘、十秒缓冲导轮与收带盘串联形成物理十分钟延时环路匀速运动',
        eyeTask: '镜头焦点由导轮转向收带盘上的白色10MIN标贴（无人物视线任务）',
        breath: '物理走带节奏稳定驱动，无人物呼吸',
        baselineSourceRef: 'PRP-02 十分钟缓冲延迟核心反转锚点',
        derivedFramingRationale: '直观解释“十分钟前声音为何重现”的纯物理机关，用 18° 特写定机',
      },
      enSubjects: [
        '<Subject 1> is the large 10-minute delay tape transport assembly labeled "10MIN DELAY" (PRP-02) from <Picture 1>.',
        '<Subject 2> is the control room machine rack (LOC-02) from <Picture 2>. Spatial layout and natural lighting reference only.',
      ],
      enNarrative: 'Live-action 18 deg FOV close-up static shot in <Subject 2>. Two polished aluminum reels of <Subject 1> labeled "10MIN DELAY" feed tape across three aluminum guide rollers as control-room monitor speakers (S2) replay her broadcast opening line from ten minutes earlier: <d>[Chinese] 各位听众晚上好，这里是……</d>',
      enSound: 'Monitor speaker replaying earlier SC-01 radio voice softly over reel friction.',
      states: { 'prp-tape': '十分钟延迟运转' },
    },
    {
      sceneId: 'SC-02',
      title: '隔音窗回望空荡直播台',
      scale: 'MS',
      fov: 47,
      move: '缓慢推轨',
      dur: 9,
      linked: ['chr-lin', 'loc-control'],
      sound: '隔音玻璃里外声音瞬间被抽空般的静音感',
      lighting: '5200K导播冷白面光，隔音玻璃内远端直播台红灯恰在此时灭掉',
      action: '林晚跨前半步贴近左侧隔音玻璃往里看，红灯牌当面熄灭成冷暗玻璃轮廓',
      beat: {
        actionChain: '林晚右肩向前贴近隔音玻璃三寸，手指轻贴冷玻璃边缘随即缩回握成半拳垂在身侧',
        eyeTask: '双眼穿透玻璃死盯隔壁空无一人的直播座椅，眼睑全程半睁止眨',
        breath: '屏气将近两秒，直到红灯暗灭才缓慢放轻一口浅呼',
        baselineSourceRef: '林晚 P1 基线（缩指握拳、慢合眼睑聚焦实物）',
        derivedFramingRationale: '借由左隔音玻璃前中后透视展示“人在这里、直播红灯正熄”的错位感，用 47° 中景缓推',
      },
      enSubjects: [
        '<Subject 1> is Lin Wan (CHR-01) from <Picture 1>. Extract only facial features, hair, and full outfit from this multi-view turnaround sheet; ignore the neutral grey studio backdrop and panel layout.',
        '<Subject 2> is the control-room acoustic glass wall overlooking the darkened booth desk where the red on-air lamp cuts off (LOC-02) from <Picture 2>. Spatial layout and natural lighting reference only.',
      ],
      enNarrative: 'Live-action 47 deg FOV medium push-in at <Subject 2>. <Subject 1> steps near the acoustic window, presses fingertips lightly on glass then curls hand loosely by hip, staring motionless through the partition as the distant red on-air lamp extinguishes, lips closed and breath slowly releasing.',
      enSound: 'Faint electrical relay click as the on-air lamp cuts out.',
    },
    {
      sceneId: 'SC-02',
      title: '老周静默合拢开关盖',
      scale: 'MCU',
      fov: 29,
      move: '固定机位',
      dur: 9,
      linked: ['chr-zhou', 'loc-control', 'prp-tape'],
      sound: '金属防尘盖啪嗒合拢轻响',
      lighting: '5200K冷白光照在老周皱纹分明的手背上',
      action: '老周低头伸出右掌轻轻合上延迟母带开关防尘盖，肩背依然沉低不语',
      beat: {
        actionChain: '老周右手食中二指平推塑料防尘盖合拢至卡扣响，随后双手安稳收回旧蓝工装口袋旁',
        eyeTask: '眼睑垂落看定防尘盖咔哒落位后保持低垂',
        breath: '深而匀的长呼气一次，胸腔未动',
        baselineSourceRef: '老周 P1 基线（极缓最小动作幅度、手定后不再动）',
        derivedFramingRationale: '表现老周对机械周期结束的平静处理，用 29° 中近景定机',
      },
      enSubjects: [
        '<Subject 1> is Old Zhou (CHR-02) from <Picture 1>. Extract only facial features, hair, and full outfit from this multi-view turnaround sheet; ignore the neutral grey studio backdrop and panel layout.',
        '<Subject 2> is the control-room rack environment (LOC-02) from <Picture 2>. Spatial layout and natural lighting reference only.',
        '<Subject 3> is the aluminum delay tape deck dust switch cover (PRP-02) from <Picture 3>.',
      ],
      enNarrative: 'Live-action 29 deg FOV MCU static shot in <Subject 2>. <Subject 1> lowers eyes cleanly and slides the protective switch cover over <Subject 3> until it clicks, lowering weathered hands smoothly with quiet even breathing and lips shut.',
      enSound: 'Soft plastic dust-cover click over tape transport hum.',
    },
    {
      sceneId: 'SC-02',
      title: '林晚转身退回直播室门廊',
      scale: 'MS',
      fov: 47,
      move: '缓慢拉轨',
      dur: 8,
      linked: ['loc-control', 'chr-lin'],
      sound: '胶底鞋踏在橡胶地板的缓沉脚步声',
      lighting: '5200K冷白顶光逐步拉开门框剪影',
      action: '林晚松开紧攥的右手，一步步朝后方直播间通道口回身退去',
      beat: {
        actionChain: '林晚右手五指缓缓松开，脖颈先回直半度再转右肩朝来时门框平稳迈步退出',
        eyeTask: '目光自隔音窗回收落向前方地板线三步处',
        breath: '吸气一拍慢落胸肩，呼吸平稳收声',
        baselineSourceRef: '林晚 P1 基线（肩线缓放、动作节拍偏慢半拍）',
        derivedFramingRationale: '拉开空间抽离感，护送人物退出导播间转场至 SC-03，用 47° 中景缓慢拉轨',
      },
      enSubjects: [
        '<Subject 1> is the dimly lit control room doorway toward the studio corridor (LOC-02) from <Picture 1>. Spatial layout and natural lighting reference only.',
        '<Subject 2> is Lin Wan (CHR-01) from <Picture 2>. Extract only facial features, hair, and full outfit from this multi-view turnaround sheet; ignore the neutral grey studio backdrop and panel layout.',
      ],
      enNarrative: 'Live-action 47 deg FOV medium pull-out in <Subject 1>. <Subject 2> relaxes curled fingers, levels her neck before turning right shoulder toward the studio exit, gaze dropping to floor guide lines while inhaling steadily.',
      enSound: 'Slow rubber-soled footsteps retreating along vinyl flooring.',
    },

    // --- SC-03: 4 shots totaling 40s (11+10+10+9 = 40s), LOC-01 reused cleanly ---
    {
      sceneId: 'SC-03',
      title: '冷暗直播室孤座归位',
      scale: 'WS',
      fov: 63,
      move: '固定机位',
      dur: 11,
      linked: ['loc-booth', 'chr-lin', 'prp-mixer'],
      sound: '雨停后空旷屋脊滴水单声回响',
      lighting: '红灯熄灭后的2800K台灯局部微光与5600K冷窗底光',
      action: '严格复用 LOC-01 左窗右母带轴线：林晚推门重回停播直播间坐回控制台前',
      beat: {
        actionChain: '林晚走至调音台前慢半拍落座，左手平放于木台沿、右手背搭在静止的调音推子旁侧',
        eyeTask: '双眼平视正前方已经灭灯的黑哑防喷罩，眼皮保持微抬不闪烁',
        breath: '长而轻的呼气缓缓放尽胸腔余气，肩膀微微下沉落位',
        baselineSourceRef: '林晚 P1 基线（落指木沿、慢半拍沉肩呼吸）',
        derivedFramingRationale: '与 SC-01 第 1 镜同构轴线对照“红灯已熄、雨停孤坐”的前后反差，用 63° 广角定机',
      },
      enSubjects: [
        '<Subject 1> is the midnight radio booth studio interior matching SC-01 axis with unlit on-air lamp (LOC-01) from <Picture 1>. Spatial layout and natural lighting reference only.',
        '<Subject 2> is Lin Wan (CHR-01) from <Picture 2>. Extract only facial features, hair, and full outfit from this multi-view turnaround sheet; ignore the neutral grey studio backdrop and panel layout.',
        '<Subject 3> is the quiet audio console with idle VU meters (PRP-03) from <Picture 3>.',
      ],
      enNarrative: 'Live-action 63 deg FOV wide static shot matching SC-01 geometry inside <Subject 1>. <Subject 2> returns slowly into her chair behind <Subject 3>, rests left palm flat along wooden trim and right knuckles beside unlit faders, eyes held on the dark mic filter with a long quiet exhale.',
      enSound: 'Single roof water drop outside quiet window and dead microphone silence.',
    },
    {
      sceneId: 'SC-03',
      title: '林晚贴近冷话筒微喘停语',
      scale: 'MCU',
      fov: 29,
      move: '缓慢推轨',
      dur: 10,
      linked: ['chr-lin', 'prp-mixer', 'loc-booth'],
      sound: '极为轻细的鼻息掠过防喷网摩擦气流声',
      lighting: '2800K单盏台灯照亮右侧半张脸颊与铜发夹反光',
      action: '林晚抬起右手摩挲铜发夹半寸后定住，贴近冷话筒半寸却合唇不发一字',
      beat: {
        actionChain: '林晚右手指腹轻触鬓边铜发夹停定，手指回落合握推子边缘不动；双唇微微抿合未张口',
        eyeTask: '双眼先盯住已灭零的琥珀电平表针两秒，再稳稳抬眸直视正前防喷罩',
        breath: '吸气一顿后缓缓由鼻腔释出极为均匀的气流，喉部肌肉松放',
        baselineSourceRef: '林晚 P1 基线（摩挲铜发夹/靠近防喷罩微弱气音）',
        derivedFramingRationale: '贴面呈现未开口气息与发夹反光微动作，选用 29° 中近景缓推',
      },
      enSubjects: [
        '<Subject 1> is Lin Wan (CHR-01) from <Picture 1>. Extract only facial features, hair, and full outfit from this multi-view turnaround sheet; ignore the neutral grey studio backdrop and panel layout.',
        '<Subject 2> is the walnut console and zeroed VU meter needles (PRP-03) from <Picture 2>.',
        '<Subject 3> is the midnight booth interior (LOC-01) from <Picture 3>. Spatial layout and natural lighting reference only.',
      ],
      enNarrative: 'Live-action 29 deg FOV MCU slow push-in inside <Subject 3>. <Subject 1> raises fingertips to touch the copper hairpin then settles them onto the silent edge of <Subject 2>, gazes at zeroed meter needles before meeting the unlit mic mesh with closed lips and soft steady nasal breath.',
      enSound: 'Micro-airbrush hiss of quiet breathing across dead microphone mesh.',
    },
    {
      sceneId: 'SC-03',
      title: '延时铝盘余惯轻触停止',
      scale: 'ECU',
      fov: 12,
      move: '固定机位',
      dur: 10,
      linked: ['prp-tape', 'loc-booth'],
      sound: '金属铝盘最后半圈余惯滑行咔哒轻响后彻底停声',
      lighting: '2800K台灯斜照铝盘刮痕随转速放缓逐寸停格，红工作灯随之暗灭',
      action: '纯物象微距收尾：延迟开盘铝盘以本片物理母带停转余惯收束，金属转盘减速咔哒咬合至静止',
      beat: {
        actionChain: '纯物象无人物面孔入画：铝合金三孔转盘余惯转完最后三十度弧线并咔哒咬合刹车卡爪停住，红色小指示灯完全熄灭',
        eyeTask: '视觉焦点死锁三孔铝盘10MIN标签停止瞬间的位置角度（无人物视线任务）',
        breath: '由高速降为零的物理机械节拍驱动，无人物呼吸',
        baselineSourceRef: 'PRP-02 + imagerySystem 十分钟延迟铝盘与红灯熄灭内部物理收束锚点',
        derivedFramingRationale: '用物理铝盘最后一格停转代替抽象情绪比喻，选用 12° 微距定机',
      },
      enSubjects: [
        '<Subject 1> is the aluminum open-reel delay tape deck coming to rest (PRP-02) from <Picture 1>.',
        '<Subject 2> is the shadowed console bay inside radio booth (LOC-01) from <Picture 2>. Spatial layout and natural lighting reference only.',
      ],
      enNarrative: 'Live-action 12 deg FOV macro static shot in <Subject 2>. Three-hole aluminum reel of <Subject 1> decelerates evenly across its final arc until brake pawl clicks gently against the metal hub and red indicator lamp fades completely off.',
      enSound: 'Decelerating tape reel hum ending in one soft mechanical brake click.',
      states: { 'prp-tape': '余惯触停留白' },
    },
    {
      sceneId: 'SC-03',
      title: '暗场余韵双层窗影收尾',
      scale: 'WS',
      fov: 84,
      move: '缓慢拉轨',
      dur: 9,
      linked: ['loc-booth', 'chr-lin', 'prp-tape'],
      sound: '室内绝对物理寂静与极远处雨檐残滴',
      lighting: '2800K微弱台灯余光包裹控制台中心，5600K雨窗占满左半暗部',
      action: '大广角缓缓拉远，左窗映出林晚独坐静默身影与右台停转铝盘构成整片视觉余白',
      beat: {
        actionChain: '林晚保持双手平放台面纹丝不动，头微微低垂一度面对冷话筒，身体姿态凝固如初',
        eyeTask: '视线落回桌面对准静止调音推子零刻度线，不再移动',
        breath: '极轻极平稳的匀速呼吸，胸肩轮廓安静不晃',
        baselineSourceRef: '林晚 P1 基线 + imagerySystem（铝盘静置、台灯孤点）终场定帧',
        derivedFramingRationale: '84° 超广角慢拉建立人、冷话筒、停转母带与雨窗的完整冷寂留白',
      },
      enSubjects: [
        '<Subject 1> is the entire darkened midnight radio booth interior (LOC-01) from <Picture 1>. Spatial layout and natural lighting reference only.',
        '<Subject 2> is Lin Wan seated motionless behind desk (CHR-01) from <Picture 2>. Extract only facial features, hair, and full outfit from this multi-view turnaround sheet; ignore the neutral grey studio backdrop and panel layout.',
        '<Subject 3> is the halted open-reel delay tape deck on desk right (PRP-02) from <Picture 3>.',
      ],
      enNarrative: 'Live-action 84 deg FOV wide pull-out across <Subject 1>. <Subject 2> sits still behind console with hands flat on wooden edge and chin lowered slightly toward dead microphone, motionless beside stopped <Subject 3> while frame-left rain window reflects faint 5600K twilight blue and 2800K desk lamp holds center focus.',
      enSound: 'Quiet studio room tone with one distant raindrop off window sill.',
      states: { 'prp-tape': '余惯触停留白' },
    },
  ];

  // Mark PRP-02 as S4 design white-space (delayed phone origin intentionally unclosed)
  const whiteSpaceLedger = markStateLineAsDesignWhiteSpace(
    lockedEp.stateLedger ?? [],
    'SL-PRP-prp-tape',
    'S4 定量留白：10分钟延迟母带如何接入电话线不在片内解释，以余惯停转保留悬念'
  );
  const epWithLedger: Episode = {
    ...lockedEp,
    stateLedger: whiteSpaceLedger,
  };

  // Assemble all 16 shots with inverted performanceBeat-before-framing & deterministic H3 compilation
  const epDraftShots: Shot[] = specs.map((sp, idx) => {
    const order = idx + 1;
    const scNum = sp.sceneId.replace(/\D/g, '') || '01';
    const shot: Shot = {
      id: `sh-mr-${order}`,
      code: `S${scNum.padStart(2, '0')}-SH${String(order).padStart(2, '0')}`,
      sceneId: sp.sceneId,
      order,
      title: sp.title,
      narrativeGroupId: `NG-${sp.sceneId}`,
      narrativePurpose: `${sp.sceneId} 第 ${order} 镜推进`,
      performanceBeat: sp.beat,
      performance: formatPerformanceFromBeat(sp.beat),
      action: sp.action,
      emotion: '物理节拍精准定拍',
      shotScale: sp.scale,
      fovDeg: sp.fov,
      cameraPosition: sp.sceneId === 'SC-02' ? '导播间 A 侧标准机位' : '直播间 A 侧标准机位',
      cameraAngle: '平视',
      cameraMovement: sp.move,
      composition: `${sp.fov}° 离散焦段 ${sp.scale} 物理构图`,
      subjectPlacement: '遵循左窗右机位基准',
      spatialRelation:
        sp.sceneId === 'SC-02'
          ? '隔音玻璃在左、延迟母带在右、通道门居前，严格保持 A 侧'
          : '玻璃窗居左、调音台居中、延迟母带机居右，严格保持 A 侧',
      axisSide: 'A侧（标准轴线内）',
      eyelineDirection: sp.sceneId === 'SC-02' ? '向画面右侧' : '向画面左侧',
      lighting: sp.lighting,
      colorPalette: '2800K/3200K 暖琥珀对照 5200K/5600K 冷灰蓝',
      visualStyle: `${sp.fov}° 离散FOV 实拍光学镜头，自然浅景深`,
      inPoint: '首帧动作起拍定格姿态可见',
      outPoint: '末帧动作落定清晰姿态可见',
      durationSec: sp.dur,
      editTransition: '自然声画同步切入',
      continuityNotes: '严格锁定服装、铜发夹与铝盘 10MIN 标贴一致',
      ...(sp.dialogue ? { dialogue: sp.dialogue } : {}),
      audioNotes: sp.sound,
      linkedAssetIds: sp.linked,
      ...(sp.states ? { assetStates: sp.states } : {}),
      stateLedgerRefs: resolveDefaultShotLedgerRefs(epWithLedger, sp.sceneId, sp.linked),
      status: '已定版',
      blocking: { cameraX: 50, cameraY: 76, subjectX: 50, subjectY: 42, axisAngleDeg: 0 },
      promptVersions: [],
      activePromptVersion: 1,
    };
    return shot;
  });

  const epCompiledShots: Shot[] = epDraftShots.map((sh, idx) => {
    const sp = specs[idx];
    const projForCompile: Project = { ...project, episodes: [{ ...epWithLedger, shots: epDraftShots }] };
    const compiled = compileShotPrompt(projForCompile, epWithLedger, sh, cartridge);
    const rawLlm = [
      'subject_definitions:',
      ...sp.enSubjects,
      '',
      `summary: [reference generation] A ${sh.durationSec.toFixed(2)}s live-action ${sp.fov} deg FOV ${sp.scale} shot.`,
      '',
      `detailed_description: [Shot 1] ${sp.enNarrative}`, // Intentionally pass [Shot 1] to verify D1 deterministically rewrites to [Shot ${idx+1}]!
      '',
      `overall_soundscape: ${sp.enSound}`,
      '',
      'non_diegetic_music: drifting low synth pad', // Intentionally pass drifted music to verify D1 locks to N/A!
    ].join('\n');
    const h3En = compileMinimaxH3Prompt({
      project: projForCompile,
      episode: epWithLedger,
      shot: sh,
      cartridge,
      rawLlmH3Prompt: rawLlm,
      shotOrderOverride: idx + 1,
    });
    return {
      ...sh,
      promptVersions: [
        {
          id: `pv-${sh.id}-v1`,
          version: 1,
          createdAt: '2026-12-01T00:00:00Z',
          author: '确定性编译器',
          note: '午夜回放全链路参照线回归编译',
          sourceHash: compiled.sourceHash,
          isManualOverride: false,
          masterPrompt: compiled.masterPrompt,
          negativeConstraints: compiled.negativeConstraints,
          continuityConstraints: compiled.continuityConstraints,
          providerPromptsEn: {
            minimax_h3: {
              prompt: h3En,
              sourceHash: compiled.sourceHash,
            },
          },
        },
      ],
    };
  });

  const finalEpisode: Episode = { ...epWithLedger, shots: epCompiledShots };
  const finalProject: Project = { ...project, episodes: [finalEpisode] };
  return { project: finalProject, episode: finalEpisode, cartridge };
}

test('Midnight Replay Reference Regression: Full W1-W5/P1 -> A1-A6 -> S1-S5 -> D1-D4/P2-P3 End-to-End Fidelity & Layer Exit Gates', () => {
  const { project, episode, cartridge } = buildMidnightReplayBaseline();

  // ---------------- Layer 1 (W1-W5 + P1 + D2 initial lock) ----------------
  assert.equal(evaluateWritersRoomGate(project).passed, true);
  assert.equal(evaluateGreenlightGate(project).passed, true);
  assert.equal(project.visualConstitution.globalLocks?.musicDefaultCue, 'N/A');
  assert.deepEqual(project.visualConstitution.globalLocks?.colorTempQuota, [
    '2800K',
    '3200K',
    '5200K',
    '5600K',
  ]);

  // Breaking W3/P1 (missing uselessDetail / performanceBaseline) MUST block Writers Room gate
  const brokenWritersProj: Project = {
    ...project,
    characterProfiles: project.characterProfiles.map((cp, i) =>
      i === 0 ? { ...cp, uselessDetail: '', performanceBaseline: undefined } : cp
    ),
  };
  assert.equal(evaluateWritersRoomGate(brokenWritersProj).passed, false);

  // ---------------- Layer 1.5 (Assets A1-A6 + LOC-01 Reuse) ----------------
  assert.equal(verifyDownstreamVisualProvenance(project, episode).length, 0);
  assert.equal(validateSceneSpatialInheritance(project, episode).length, 0);
  assert.equal(validateAssetGranularity(project, cartridge).length, 0);

  // ---------------- Layer 2 (Structure S1-S5 + Delayed Replay Logic) ----------------
  assert.equal(episode.scenes.length, 3);
  assert.equal(episode.scenes[0].locationAssetId, 'loc-booth');
  assert.equal(episode.scenes[2].locationAssetId, 'loc-booth');
  assert.equal(episode.structureLock?.lockedTotalDurationSec, 150);
  assert.equal(episode.structureLock?.lockedCraftLocks?.musicDefaultCue, 'N/A');
  assert.equal(verifyLiteraryScriptFidelity(project, episode).length, 0);

  // Reject hallucinated 4th "走廊" scene (observed regression in pre-fix benchmark!)
  const corridorHallucinatedEp: Episode = {
    ...episode,
    scenes: [
      ...episode.scenes.slice(0, 2),
      {
        id: 'SC-HALLUCINATED',
        order: 3,
        title: '长走廊追逐',
        locationAssetId: 'loc-corridor',
        intExt: '内景',
        timeOfDay: '深夜',
        weather: '夜',
        lightingNote: '荧光灯',
        dramaticGoal: '擅自拆出走廊过渡场',
        spatialLayout: '长走廊',
        scriptSegment: '林晚在走廊跑过安全出口指示牌。',
        referencedAssetIds: [],
      },
      { ...episode.scenes[2], order: 4 },
    ],
  };
  const fidelityErrs = verifyLiteraryScriptFidelity(project, corridorHallucinatedEp);
  assert.ok(fidelityErrs.some((i) => i.kind === 'scene_out_of_script' || i.kind === 'scene_structure_mismatch'));

  // 10-minute delayed broadcast logic check: SC-02 replays SC-01 line, NOT SC-02 dialogue
  const sc01Line = '各位听众晚上好';
  const sc02Soundscape = episode.shots
    .filter((s) => s.sceneId === 'SC-02')
    .map((s) => `${s.audioNotes} ${getActivePromptVersion(s)?.providerPromptsEn?.minimax_h3?.prompt ?? ''}`)
    .join('\n');
  assert.ok(sc02Soundscape.includes(sc01Line));
  assert.ok(!sc02Soundscape.includes('你刚才在播什么鬼把戏') && !sc02Soundscape.includes('老周，你在播什么鬼把戏'));

  // S5 exposition veto catches spoken dialogue repeating silent screen evidence
  assert.equal(detectExpositionVetoViolations(project, episode).length, 0);
  assert.ok(
    findShotExpositionOverlap(
      '红灯牌熄灭了，铝盘彻底停转了',
      '直播红灯牌突然熄灭，开盘铝盘彻底停转'
    ).length > 0
  );

  // ---------------- Layer 3 (Duration ±5% + D1-D4 + P2/P3 Exit Gates) ----------------
  const recon = reconcileEpisodeStructureDuration(project, episode, cartridge);
  assert.equal(recon.totalTargetSec, 150);
  assert.equal(recon.totalActualSec, 150);
  assert.ok(Math.abs(recon.signedDeviationPct) <= 5);
  assert.equal(recon.withinTolerance, true);

  assert.deepEqual(validateStageArtifact(project, 'director_storyboard', episode), []);
  assert.deepEqual(validateStageArtifact(project, 'prompt_compile_adapt', episode), []);
  assert.equal(runGovernanceQA(project, cartridge).filter((q) => q.severity === 'critical').length, 0);

  // Check D1 isomorphism & standalone [Shot 1] + style lead across ALL 16 shots
  episode.shots.forEach((sh) => {
    const pv = getActivePromptVersion(sh);
    assert.ok(pv);
    const h3 = pv!.providerPromptsEn?.minimax_h3?.prompt ?? '';
    assert.equal(
      validateH3PromptCompliance(project, episode, sh, h3, cartridge).filter((i) => i.severity !== 'warning').length,
      0
    );
    assert.ok(h3.includes('[Shot 1]'), `Shot ${sh.code} missing [Shot 1]`);
    assert.ok(h3.endsWith('non_diegetic_music: N/A'));
    assert.equal(hasUntranslatedH3Chinese(h3), false);
    assert.equal(detectClicheImageryHits(project, sh, cartridge).length, 0);
    assert.equal(validateShotPerformanceCraft(project, sh).length, 0);
    assert.equal(validateGlobalCraftLocks(project, episode, sh, cartridge).length, 0);
  });

  // ---------------- Negative Exit-Gate Interceptions ----------------
  const s16 = episode.shots[15];

  // D3: Raw ending cliché ("渐渐和她的心跳重合") MUST be intercepted and block craft exit gate
  const clichéProj: Project = {
    ...project,
    episodes: [
      {
        ...episode,
        shots: episode.shots.map((sh, i) =>
          i === 14
            ? { ...sh, action: '画外，母带转动的声音，渐渐和她的心跳重合。' }
            : sh
        ),
      },
    ],
  };
  assert.ok(
    validateStageArtifact(clichéProj, 'director_storyboard', clichéProj.episodes[0]).some((e) =>
      e.message.includes('D3 俗套意象黑名单')
    )
  );
  assert.ok(
    validateStageArtifact(clichéProj, 'prompt_compile_adapt', clichéProj.episodes[0]).some((e) =>
      e.message.includes('D3 俗套意象黑名单')
    )
  );

  // P2/P3: Pure adjective ("悲伤克制") or unexpanded H3 ("sad expression") MUST block progression
  const pureAdjProj: Project = {
    ...project,
    episodes: [
      {
        ...episode,
        shots: episode.shots.map((sh, i) =>
          i === 3
            ? {
                ...sh,
                performanceBeat: { actionChain: '神情悲伤', eyeTask: '', breath: '' },
                performance: '悲伤克制',
              }
            : sh
        ),
      },
    ],
  };
  assert.ok(
    validateStageArtifact(pureAdjProj, 'director_storyboard', pureAdjProj.episodes[0]).some((e) =>
      e.message.includes('P2 拦截')
    )
  );
  const leakyH3 = getActivePromptVersion(episode.shots[3])!
    .providerPromptsEn!.minimax_h3.prompt.replace('gaze', 'sad expression gaze');
  assert.ok(
    validateH3PromptCompliance(project, episode, episode.shots[3], leakyH3, cartridge).some((e) =>
      e.kind === 'abstract_emotion_leak'
    )
  );

  // D1: Wrong [Shot N] (e.g. [Shot 7] instead of standalone [Shot 1]) MUST block prompt_compile_adapt
  const driftedH3Ep: Episode = {
    ...episode,
    shots: episode.shots.map((sh, i) => {
      if (i !== 6) return sh;
      const pv = getActivePromptVersion(sh)!;
      const broken = pv.providerPromptsEn!.minimax_h3.prompt.replaceAll('[Shot 1]', '[Shot 7]');
      return {
        ...sh,
        promptVersions: [
          {
            ...pv,
            providerPromptsEn: { minimax_h3: { prompt: broken, sourceHash: pv.sourceHash } },
          },
        ],
      };
    }),
  };
  assert.ok(
    validateStageArtifact({ ...project, episodes: [driftedH3Ep] }, 'prompt_compile_adapt', driftedH3Ep).some(
      (e) => e.message.includes('[Shot 1]')
    )
  );

  // D2: Unauthorized BGM & off-quota 4300K MUST block director_storyboard & prompt_compile_adapt
  const driftedLockEp: Episode = {
    ...episode,
    shots: episode.shots.map((sh, i) =>
      i === 4 ? { ...sh, lighting: '4300K 未知杂光', audioNotes: '低鸣BGM大提琴起势' } : sh
    ),
  };
  const lockGateErrs = validateStageArtifact({ ...project, episodes: [driftedLockEp] }, 'director_storyboard', driftedLockEp);
  assert.ok(lockGateErrs.some((e) => e.message.includes('D2 锁定表拦截') && e.fieldPath.endsWith('.audioNotes')));
  assert.ok(lockGateErrs.some((e) => e.message.includes('D2 锁定表拦截') && e.fieldPath.endsWith('.lighting')));

  // D4: Buzzword ("电影感"), illegal FOV (40°), compound move, consecutive same scale MUST fail validateLensGrammar
  const badScaleEp: Episode = {
    ...episode,
    shots: episode.shots.map((sh, i) =>
      i === 2
        ? {
            ...sh,
            shotScale: episode.shots[1].shotScale, // CU -> CU consecutive!
            fovDeg: 40 as unknown as Shot['fovDeg'],
            visualStyle: 'ARRI Alexa 电影感',
            action: `${sh.action}，镜头边推边摇`,
          }
        : sh
    ),
  };
  const d4Errs = validateStageArtifact({ ...project, episodes: [badScaleEp] }, 'director_storyboard', badScaleEp);
  assert.ok(d4Errs.some((e) => e.message.includes('D4 拦截') && e.fieldPath.endsWith('.shotScale')));
  assert.ok(d4Errs.some((e) => e.message.includes('D4 拦截') && e.fieldPath.endsWith('.fovDeg')));
  assert.ok(validateLensGrammar(badScaleEp.shots[2], badScaleEp.shots[1], cartridge).length >= 3);
  assert.ok(s16.code === 'S03-SH16');
});
