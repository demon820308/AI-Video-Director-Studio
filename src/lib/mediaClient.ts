import { invoke, isTauri } from '@tauri-apps/api/core';
import type {
  BridgeProfilePublic,
  BridgeStatus,
  GeminiWebStatus,
  MediaConfig,
  MediaEngineId,
  MediaGenerationJob,
} from '../types/studio';
import { formatTauriError } from './llmClient';

export const DEFAULT_MEDIA_CONFIG: MediaConfig = {
  defaultImageEngine: 'muse',
  defaultVideoEngine: 'muse',
  agyImageModel: '',
  geminiWebEnabled: true,
};

export interface MediaGenSubmitInput {
  projectId: string;
  targetType: 'asset' | 'shot';
  targetId: string;
  kind: 'image' | 'video';
  engine: MediaEngineId;
  prompt: string;
  ratio?: string;
  durationSec?: number;
  refStorageKeys?: string[];
  refTitles?: string[];
}

function assertDesktop(): void {
  if (!isTauri()) {
    throw new Error('本地媒体生成（Muse 云端桥 / Gemini 网页版 / Agy）仅在桌面端应用中可用。');
  }
}

export const mediaClient = {
  isSupported(): boolean {
    return isTauri();
  },

  async getConfig(): Promise<MediaConfig> {
    if (!isTauri()) return DEFAULT_MEDIA_CONFIG;
    return invoke<MediaConfig>('get_media_config');
  },

  async saveConfig(config: MediaConfig): Promise<MediaConfig> {
    assertDesktop();
    return invoke<MediaConfig>('save_media_config', { config });
  },

  async getBridgeStatus(): Promise<BridgeStatus> {
    assertDesktop();
    return invoke<BridgeStatus>('get_bridge_status');
  },

  async createBridgeProfile(label: string): Promise<{ profile: BridgeProfilePublic; token: string }> {
    assertDesktop();
    return invoke<{ profile: BridgeProfilePublic; token: string }>('create_bridge_profile', { label });
  },

  async activateBridgeProfile(profileId: string): Promise<BridgeStatus> {
    assertDesktop();
    return invoke<BridgeStatus>('activate_bridge_profile', { profileId });
  },

  async deleteBridgeProfile(profileId: string): Promise<BridgeStatus> {
    assertDesktop();
    return invoke<BridgeStatus>('delete_bridge_profile', { profileId });
  },

  async importBridgeJson(pathOrJson: string): Promise<BridgeStatus> {
    assertDesktop();
    return invoke<BridgeStatus>('import_bridge_json', { pathOrJson });
  },

  async getGeminiWebStatus(refresh = false): Promise<GeminiWebStatus> {
    assertDesktop();
    return invoke<GeminiWebStatus>('get_gemini_web_status', { refresh });
  },

  async startGeminiWebLogin(): Promise<{ ok: boolean; loggedIn: boolean; message: string }> {
    assertDesktop();
    return invoke<{ ok: boolean; loggedIn: boolean; message: string }>('start_gemini_web_login');
  },

  async submitGeneration(req: MediaGenSubmitInput): Promise<MediaGenerationJob> {
    assertDesktop();
    try {
      return await invoke<MediaGenerationJob>('submit_media_generation', { req });
    } catch (err) {
      throw new Error(formatTauriError(err, '提交媒体生成任务失败'));
    }
  },

  async listJobs(projectId?: string): Promise<MediaGenerationJob[]> {
    if (!isTauri()) return [];
    return invoke<MediaGenerationJob[]>('list_media_jobs', { projectId: projectId ?? null });
  },

  async cancelJob(jobId: string): Promise<boolean> {
    assertDesktop();
    return invoke<boolean>('cancel_media_job', { jobId });
  },
};
