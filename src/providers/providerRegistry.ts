import type { Asset, MockGenerationJob, Project, ProviderAdapterConfig, Shot } from '../types/studio';
import { mergeCompositionAndPlacement, synthesizeMasterPrompt } from '../engine/promptEngine';

const AGE_RISK_REGEX = /\b(boy|girl|child|young|teen|kid)\b|男孩|女孩|少年|少女|小孩|年轻/i;
const DEFENSIVE_BODY_REGEX = /\b(never|no\s+\w+|not\s+\w+|exactly)\b|禁止|不要|避免/i;

function resolveLinkedAssets(project: Project, shot: Shot): Asset[] {
  return shot.linkedAssetIds
    .map((id) => project.assets.find((a) => a.id === id))
    .filter((a): a is Asset => Boolean(a));
}

function buildSeedanceAnchorLines(assets: Asset[], assetStates?: Record<string, string>): string[] {
  return assets.map((asset, idx) => {
    const slot = `{{Image ${idx + 1}}}`;
    const effectiveState = assetStates?.[asset.id]?.trim() || asset.stateTag?.trim();
    const stateSuffix = effectiveState ? `（当前状态以正文为准：${effectiveState}）` : '';
    if (asset.type === 'location') {
      return `${slot} 仅提供场景「${asset.name}」的空间结构与光照参考——机位由正文定义（camera angle defined by the shot text only）。`;
    }
    if (asset.referenceAuthority === 'character_sheet_ignore_studio_bg') {
      return `${slot} 仅提供「${asset.name}」的面部、发型与服装定妆参考（左大特写+中无头正面+右背面三视图 character sheet），图里的棚拍灰底与柔光一律忽略，不进入画面${stateSuffix}。`;
    }
    return `${slot} 仅提供「${asset.name}」（${asset.code}）的外观与材质锚定，以该图为准严格保持一致${stateSuffix}。`;
  });
}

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

export interface ProviderPromptAdaptation {
  providerId: string;
  providerName: string;
  adaptedPrompt: string;
  adaptedNegative: string;
  parameters: Record<string, string | number | boolean>;
  warnings: string[];
}

export interface MediaGenerationRequest {
  projectId: string;
  shotId: string;
  prompt: string;
  negativePrompt: string;
  aspectRatio: string;
  durationSec?: number;
  referenceImagePaths?: string[];
}

export interface MediaGenerationResult {
  jobId: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  outputPath?: string;
  outputUrl?: string;
  error?: string;
}

export interface VideoProviderAdapter {
  config: ProviderAdapterConfig;
  adaptPrompt: (input: {
    project: Project;
    shot: Shot;
    masterPrompt: string;
    negativeConstraints: string;
    continuityConstraints: string;
  }) => ProviderPromptAdaptation;
  /** Reserved interface for future image/video generation API integrations. */
  submitGeneration?: (req: MediaGenerationRequest) => Promise<MediaGenerationResult>;
}

export const VIDEO_PROVIDER_ADAPTERS: VideoProviderAdapter[] = [
  {
    config: {
      id: 'universal',
      name: 'Universal 标准模型无关规范',
      vendor: 'AI Video Director Studio Open Spec',
      status: 'standard',
      supportedAspectRatios: ['16:9', '2.39:1', '9:16', '4:3'],
      maxDurationSec: 30,
      promptFormatNote: '标准结构化自然语言格式，不依赖任何特定视频模型的私有标签，适合作为唯一事实源存档与导出。',
      supportsNegativePrompt: true,
      supportsReferenceImages: true,
    },
    adaptPrompt({ project, shot, masterPrompt, negativeConstraints, continuityConstraints }) {
      const warnings: string[] = [];
      if (!masterPrompt.trim()) {
        warnings.push('主提示词为空，请先合成或填写镜头 Prompt。');
      }
      return {
        providerId: 'universal',
        providerName: 'Universal 标准模型无关规范',
        adaptedPrompt: `${masterPrompt}\n\n[连续性锚点] ${continuityConstraints || '保持角色、服装与场景光线连贯'}`,
        adaptedNegative: '',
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
      supportsReferenceImages: true,
    },
    adaptPrompt({ project, shot, masterPrompt, negativeConstraints, continuityConstraints }) {
      const warnings: string[] = [];
      const scene = project.scenes.find((s) => s.id === shot.sceneId);
      const assets = resolveLinkedAssets(project, shot);
      const masterSceneRef = assets.find(
        (a) => a.type === 'location' && a.referenceAuthority === 'lighting_and_color_master'
      );

      if (shot.durationSec > 30) {
        warnings.push(`镜头时长 ${shot.durationSec}s 超出 Seedance 2.5 单条上限（30s），请拆条为 ≤15s/30s。`);
      }
      if (AGE_RISK_REGEX.test(`${masterPrompt} ${shot.action} ${shot.performance}`)) {
        warnings.push('检测到中/英文年龄词（boy/girl/young/少年/女孩等），Seedance 风控易拒稿，建议替换为体型、服装与磨损特征。');
      }
      if (DEFENSIVE_BODY_REGEX.test(masterPrompt)) {
        warnings.push('主提示词正文含防御否定词（never/no/not/禁止/不要），Seedance 字面执行易反向召唤，请直接改写为正向视觉描述。');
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
        : `⑤ 物理照明锁定：Practical Light only——${shot.lighting || scene?.lightingNote || project.bible.lightingRules}`;

      const anchorLines = buildSeedanceAnchorLines(assets, shot.assetStates);
      const musicPolicy = shot.audioPlan?.musicPolicy ?? 'none';
      const musicLine =
        musicPolicy === 'none'
          ? '无配乐：无音乐、无背景音乐、无 BGM、无配乐、无器乐、无旋律、无氛围铺底音。'
          : `配乐策略：${musicPolicy}`;
      const framingText = mergeCompositionAndPlacement(shot.composition, shot.subjectPlacement);

      if (
        masterPrompt.trim() &&
        masterPrompt.trim() !== synthesizeMasterPrompt(project, shot).masterPrompt.trim()
      ) {
        warnings.push('Seedance 2.5 五段式由结构化分镜字段编译；若需同步手工改写的主 Prompt，请直接修改分镜字段。');
      }

      const adaptedPrompt = [
        '[STYLE LOCK]',
        `① 一句话风格锁定：${scene ? `${scene.title}·${scene.timeOfDay}·${scene.weather}` : project.title}——${shot.visualStyle || project.visualStyle}`,
        `② 色调：${shot.colorPalette || project.bible.colorScript}`,
        '③ 质感：变形宽银幕·浅景深·细腻胶片颗粒·暗部保留真实纹理层次',
        '④ 电影质感锁定：Live action film photography, physical camera, shallow depth of field, 180-degree shutter angle, 24fps cinematic motion blur',
        lightingBlock,
        '⑥ 人物运动物理锁定：所有运动具备真实重量与惯性，fabric follows mass and air resistance',
        `⑦ 人物声明：仅出现本镜锁定角色（${assets.filter((a) => a.type === 'character').map((a) => a.name).join('、') || '见正文'}），自然真实人眼质感`,
        '',
        '[参考图锚定]',
        ...(anchorLines.length > 0 ? anchorLines : ['（未绑定参考图，当前为纯文生 T2V 模式）']),
        '',
        '[空间与站位声明]',
        `${scene?.spatialLayout || shot.spatialRelation} · 轴线：${shot.axisSide} · 视线：${shot.eyelineDirection}${shot.handScreenMapping ? ` · 左右手映射：${shot.handScreenMapping}` : ''} · ${continuityConstraints || '保持跨镜站位与道具连续'}`,
        '',
        `CLIP — ${shot.code} ${shot.title}（${shot.durationSec}s · 1镜）`,
        `Shot 1（${shot.shotScale}·${shot.cameraPosition}·${shot.cameraAngle}·${shot.cameraMovement}）`,
        `【0s-${shot.durationSec}s】${framingText}。${shot.action}；${shot.performance}${shot.audioPlan?.dialogue ? `。对白：${shot.audioPlan.dialogue}` : ''}。`,
        `末态：${shot.outPoint || '动作自然落稳，保持当前朝向与视线。'}`,
        '',
        '[BGM & 声音设计]',
        `环境音层：${shot.audioPlan?.ambience || `${scene?.weather || '室内'}自然环境底噪全程连续`}`,
        `关键音效层：${shot.audioPlan?.sfx || '仅在物理接触完成瞬间触发对应写实音效'}`,
        musicLine,
      ].join('\n');

      return {
        providerId: 'seedance_2_5',
        providerName: 'Seedance 2.5 / 即梦 · V8 五段式',
        adaptedPrompt,
        adaptedNegative: '',
        parameters: {
          aspectRatio: project.aspectRatio,
          durationSec: Math.min(shot.durationSec, 30),
          referenceCount: assets.length,
          lightAuthorityMode: Boolean(masterSceneRef),
          clipGroupId: shot.clipGroupId || 'single_shot',
        },
        warnings,
      };
    },
  },
  {
    config: {
      id: 'minimax_h3',
      name: 'MiniMax H3 · 多模态英文结构 + 中文对照',
      vendor: 'MiniMax H3 Multimodal Compiler',
      status: 'prompt_compiler',
      supportedAspectRatios: ['16:9', '2.39:1', '9:16'],
      maxDurationSec: 15,
      promptFormatNote:
        '按 MiniMax H3 官方规范输出英文结构版（T2VA/I2VA/Ref2VA，保留 <d> 原语言对白与两位小数时长）+ 中文核对对照版。',
      supportsNegativePrompt: false,
      supportsReferenceImages: true,
    },
    adaptPrompt({ project, shot, continuityConstraints }) {
      const warnings: string[] = [];
      const scene = project.scenes.find((s) => s.id === shot.sceneId);
      const assets = resolveLinkedAssets(project, shot);
      const durationFormatted = shot.durationSec.toFixed(2);
      const motionEn = mapCameraMovementToEn(shot.cameraMovement);
      const mode = assets.length >= 2 ? 'Ref2VA' : assets.length === 1 ? 'I2VA' : 'T2VA';

      if (shot.durationSec < 4 || shot.durationSec > 15) {
        warnings.push(`MiniMax H3 支持 4–15 秒，当前镜头时长为 ${shot.durationSec}s，建议调整时长或拆镜。`);
      }

      const dialogueEn = shot.audioPlan?.dialogue
        ? ` The speaking character (S1) says: <d>[Chinese] ${shot.audioPlan.dialogue}</d>`
        : ' All non-speaking characters keep their lips closed and at rest.';

      const soundscapeEn =
        shot.audioPlan?.ambience || shot.audioPlan?.sfx
          ? `${shot.audioPlan?.ambience || 'Natural room tone'}, synchronized with ${shot.audioPlan?.sfx || 'subtle physical movement foley'}.`
          : 'Natural ambient room tone and subtle physical foley strictly aligned to the on-screen action timeline.';

      const musicEn =
        (shot.audioPlan?.musicPolicy ?? 'none') === 'none'
          ? 'N/A'
          : 'Subtle cinematic underscore matching the emotional pacing.';

      let englishBlock = '';
      if (mode === 'Ref2VA') {
        const subjectDefs = assets.map(
          (a, idx) => `<Subject ${idx + 1}> is ${a.name} (${a.code}) from <Picture ${idx + 1}>, ${a.summary}.`
        );
        const retentionLines = assets.map(
          (a, idx) => `<Subject ${idx + 1}>: appearance and key features from <Picture ${idx + 1}> are fully preserved.`
        );
        englishBlock = [
          'subject_definitions:',
          ...subjectDefs,
          '',
          `summary: [reference generation] A ${durationFormatted}s live-action cinematic ${shot.shotScale} shot in ${scene?.title || 'the scene'} preserving all referenced subjects and spatial continuity.`,
          '',
          'retention_analysis:',
          ...retentionLines,
          '',
          `detailed_description: [Shot 1] Live-action, cinematic, ${shot.shotScale} framing (${shot.cameraAngle}, ${shot.cameraPosition}). ${motionEn}. Spatial layout: ${shot.spatialRelation}; axis: ${shot.axisSide}; eyeline: ${shot.eyelineDirection}. Action and performance: ${shot.action}; ${shot.performance}.${dialogueEn} Lighting and grade: ${shot.lighting}; ${shot.colorPalette}.`,
          '',
          `overall_soundscape: ${soundscapeEn}`,
          '',
          `non_diegetic_music: ${musicEn}`,
        ].join('\n');
      } else {
        const header =
          mode === 'I2VA'
            ? `For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.\n\n`
            : '';
        englishBlock = `${header}[Official English Spec · ${mode}]\nintegrated_multimodal_description: [Shot 1] Live-action, cinematic, ${shot.shotScale} shot (${shot.cameraPosition}, ${shot.cameraAngle}). ${motionEn}. Framing: ${shot.composition}, ${shot.subjectPlacement}. Action & performance: ${shot.action}; ${shot.performance}.${dialogueEn} Lighting: ${shot.lighting}; palette: ${shot.colorPalette}. Continuity: ${continuityConstraints || 'Maintain consistent wardrobe, hands, and eyeline'}.\n\noverall_soundscape: ${soundscapeEn}\n\nnon_diegetic_music: ${musicEn}`;
      }

      const chineseMirror = [
        `=== 中文核对对照版（${mode} · ${durationFormatted}s）===`,
        `[Shot 1] 实拍电影质感，${shot.shotScale}，机位：${shot.cameraPosition}（${shot.cameraAngle}），运镜：${shot.cameraMovement}。`,
        `画面与站位：${shot.composition}，${shot.subjectPlacement}；空间关系：${shot.spatialRelation}；轴线：${shot.axisSide}；视线：${shot.eyelineDirection}${shot.handScreenMapping ? `；左右手映射：${shot.handScreenMapping}` : ''}。`,
        `动作与表演：${shot.action}；${shot.performance}${shot.audioPlan?.dialogue ? `；对白：${shot.audioPlan.dialogue}` : '（无对白者嘴唇闭合静止）'}。`,
        `光影与色彩：${shot.lighting}；${shot.colorPalette}。`,
        `整体声场：${shot.audioPlan?.ambience || '自然环境声'} / ${shot.audioPlan?.sfx || '动作物理接触瞬态音与画面同序'}。`,
        `画外配乐：${(shot.audioPlan?.musicPolicy ?? 'none') === 'none' ? 'N/A（无配乐）' : '按情绪配乐'}。`,
      ].join('\n');

      return {
        providerId: 'minimax_h3',
        providerName: 'MiniMax H3 · 多模态英文结构 + 中文对照',
        adaptedPrompt: `${englishBlock}\n\n${chineseMirror}`,
        adaptedNegative: '（MiniMax H3 不使用独立负面词栏，请确保正文为纯正向视觉描述）',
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
        '专用于 I2V/FL2V 首帧静态图生成：锁定固定地标、景别机位、前中后景、身体朝向与视线、左右手及道具定格姿势，去除连续过程感。',
      supportsNegativePrompt: true,
      supportsReferenceImages: true,
    },
    adaptPrompt({ project, shot, negativeConstraints, continuityConstraints }) {
      const warnings: string[] = [];
      const scene = project.scenes.find((s) => s.id === shot.sceneId);
      const assets = resolveLinkedAssets(project, shot);
      if (/(随后|然后|接着|转身走向|跑出)/.test(shot.action)) {
        warnings.push('镜头动作含连续过程词（随后/然后/跑出），生首帧图时请仅保留动作起点定格瞬间。');
      }

      const adaptedPrompt = [
        `【静态定格首帧 · ${shot.code}】`,
        `画幅与风格：${project.aspectRatio}，实拍电影剧照，${shot.visualStyle || project.visualStyle}。`,
        `场景与固定地标：${scene ? `${scene.title}（${scene.intExt}·${scene.timeOfDay}·${scene.weather}）` : ''}，${scene?.spatialLayout || shot.spatialRelation}。`,
        `机位与构图：${shot.shotScale}，${shot.cameraPosition}，${shot.cameraAngle}；${shot.composition}；主体位置：${shot.subjectPlacement}。`,
        `人物定格姿态：动作起拍瞬间（${shot.inPoint || '首帧静止定格'}），身体与视线：${shot.eyelineDirection}，${shot.handScreenMapping ? `左右手与道具：${shot.handScreenMapping}，` : ''}状态：${shot.performance}。`,
        `锁定资产：${assets.map((a) => `${a.name}（${a.code}${a.stateTag ? `·${a.stateTag}` : ''}）`).join('、') || '见正文'}。`,
        `光色与质感：${shot.lighting}，${shot.colorPalette}，真实光学景深，暗部保留纹理。`,
        `连续性锁定：${continuityConstraints || '保持地标、服装与道具初始位置准确'}。`,
      ].join('\n');

      return {
        providerId: 'first_frame_still',
        providerName: '首帧静态生图 · 定格瞬间编译器',
        adaptedPrompt,
        adaptedNegative: '',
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
      name: 'CinemaGen Adapter（Mock 预留接口）',
      vendor: 'Provider Adapter Interface v1.0',
      status: 'ready_mock',
      supportedAspectRatios: ['16:9', '2.39:1', '9:16'],
      maxDurationSec: 10,
      promptFormatNote: '第一阶段 Mock 适配器：将通用镜头规格转换为 [CAMERA] + [SCENE] + [MOTION] 分段语法，绝不修改原始资产数据。',
      supportsNegativePrompt: true,
      supportsReferenceImages: true,
    },
    adaptPrompt({ project, shot, masterPrompt, negativeConstraints, continuityConstraints }) {
      const warnings: string[] = [];
      if (shot.durationSec > 10) {
        warnings.push(`镜头时长 ${shot.durationSec}s 超出该 Provider 单次上限（10s），建议拆分为两段或延长生成。`);
      }
      if (!['16:9', '2.39:1', '9:16'].includes(project.aspectRatio)) {
        warnings.push(`该 Provider 暂不支持 ${project.aspectRatio} 画幅，导出时将回退为 16:9 裁切。`);
      }
      const adaptedPrompt = [
        `[CAMERA] ${shot.shotScale} | ${shot.cameraAngle} | ${shot.cameraMovement}`,
        `[FRAME] ${masterPrompt}`,
        `[CONTINUITY] ${continuityConstraints || 'Lock wardrobe, lighting direction, and spatial eyeline.'}`,
        `[OPTICS] Aspect ${project.aspectRatio}, ${Math.min(shot.durationSec, 10)}s clip`,
      ].join('\n');

      return {
        providerId: 'mock_cinema_gen_v1',
        providerName: 'CinemaGen Adapter（Mock 预留接口）',
        adaptedPrompt,
        adaptedNegative: '',
        parameters: {
          aspect_ratio: project.aspectRatio === '4:3' ? '16:9' : project.aspectRatio,
          duration: Math.min(shot.durationSec, 10),
          motion_intensity: shot.cameraMovement === '固定机位' ? 'low' : 'medium',
          reference_lock: true,
        },
        warnings,
      };
    },
  },
  {
    config: {
      id: 'mock_motion_flow_v2',
      name: 'MotionFlow Adapter（Mock 预留接口）',
      vendor: 'Provider Adapter Interface v1.0',
      status: 'ready_mock',
      supportedAspectRatios: ['16:9', '9:16', '4:3'],
      maxDurationSec: 8,
      promptFormatNote: '第一阶段 Mock 适配器：强调时间轴动作起止状态（Start State → End State），并内联负面约束至叙事句尾。',
      supportsNegativePrompt: false,
      supportsReferenceImages: true,
    },
    adaptPrompt({ project, shot, masterPrompt, negativeConstraints, continuityConstraints }) {
      const warnings: string[] = [];
      if (shot.durationSec > 8) {
        warnings.push(`镜头时长 ${shot.durationSec}s 超出 MotionFlow 建议上限（8s），可能产生末帧漂移。`);
      }
      if (project.aspectRatio === '2.39:1') {
        warnings.push('MotionFlow 原生不支持 2.39:1 变形宽银幕，建议在 16:9 内预留上下遮幅构图。');
      }
      const adaptedPrompt = [
        `Sequence (${shot.inPoint} → ${shot.outPoint}): ${masterPrompt}`,
        `Action Beat: ${shot.action}（情绪：${shot.emotion}）`,
        `Continuity Lock: ${continuityConstraints || 'Maintain stable character face and costume'}`,
      ]
        .filter(Boolean)
        .join('\n');

      return {
        providerId: 'mock_motion_flow_v2',
        providerName: 'MotionFlow Adapter（Mock 预留接口）',
        adaptedPrompt,
        adaptedNegative: '',
        parameters: {
          frame_ratio: project.aspectRatio === '2.39:1' ? '16:9' : project.aspectRatio,
          clip_seconds: Math.min(shot.durationSec, 8),
          camera_track: shot.cameraMovement,
          inline_negative: true,
        },
        warnings,
      };
    },
  },
];

export function getProviderAdapter(providerId: string): VideoProviderAdapter {
  return (
    VIDEO_PROVIDER_ADAPTERS.find((adapter) => adapter.config.id === providerId) ??
    VIDEO_PROVIDER_ADAPTERS[0]
  );
}

export function createMockGenerationJob(
  project: Project,
  shot: Shot,
  providerId: string,
  adaptedPrompt: string
): MockGenerationJob {
  const adapter = getProviderAdapter(providerId);
  return {
    id: `JOB-${Date.now().toString(36).toUpperCase()}`,
    projectId: project.id,
    shotId: shot.id,
    shotCode: shot.code,
    providerId: adapter.config.id,
    providerName: adapter.config.name,
    promptVersion: shot.activePromptVersion,
    adaptedPrompt,
    status: 'validated_mock',
    createdAt: new Date().toISOString(),
  };
}

const PREFERRED_PROVIDER_STORAGE_KEY = 'avds_preferred_provider_id';

export function loadPreferredProviderId(): string {
  try {
    const saved = window.localStorage.getItem(PREFERRED_PROVIDER_STORAGE_KEY);
    if (saved && VIDEO_PROVIDER_ADAPTERS.some((a) => a.config.id === saved)) {
      return saved;
    }
  } catch {
    // ignore storage access errors
  }
  return 'universal';
}

export function savePreferredProviderId(providerId: string): void {
  try {
    window.localStorage.setItem(PREFERRED_PROVIDER_STORAGE_KEY, providerId);
  } catch {
    // ignore storage access errors
  }
}
