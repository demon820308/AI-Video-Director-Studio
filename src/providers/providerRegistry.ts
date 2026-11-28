import type { MockGenerationJob, Project, ProviderAdapterConfig, Shot } from '../types/studio';

export interface ProviderPromptAdaptation {
  providerId: string;
  providerName: string;
  adaptedPrompt: string;
  adaptedNegative: string;
  parameters: Record<string, string | number | boolean>;
  warnings: string[];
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
        adaptedNegative: negativeConstraints,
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
        adaptedNegative: negativeConstraints,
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
        negativeConstraints ? `Avoid strictly: ${negativeConstraints}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      return {
        providerId: 'mock_motion_flow_v2',
        providerName: 'MotionFlow Adapter（Mock 预留接口）',
        adaptedPrompt,
        adaptedNegative: '（该 Provider 已将负面约束合并进主提示词末尾）',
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
