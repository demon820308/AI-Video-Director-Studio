import { invoke, isTauri } from '@tauri-apps/api/core';
import type {
  BridgeProfilePublic,
  BridgeStatus,
  ComfyConnectionsSnapshot,
  ComfyConnectionTarget,
  ComfySlotBindings,
  ComfyStatus,
  ComfyWorkflowProfile,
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
  comfyuiUrl: 'http://127.0.0.1:8188',
  comfyuiDir: '',
  comfyuiAutoLaunch: true,
  comfyuiActiveWorkflows: {},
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

  async getComfyuiStatus(): Promise<ComfyStatus> {
    assertDesktop();
    return invoke<ComfyStatus>('get_comfyui_status');
  },

  async ensureComfyuiRunning(): Promise<ComfyStatus> {
    assertDesktop();
    return invoke<ComfyStatus>('ensure_comfyui_running_cmd');
  },

  async listComfyuiWorkflows(): Promise<ComfyWorkflowProfile[]> {
    assertDesktop();
    return invoke<ComfyWorkflowProfile[]>('list_comfyui_workflows');
  },

  async importComfyuiWorkflow(
    name: string,
    capability: string,
    workflowJson: string,
  ): Promise<ComfyWorkflowProfile> {
    assertDesktop();
    return invoke<ComfyWorkflowProfile>('import_comfyui_workflow', {
      name,
      capability,
      workflowJson,
    });
  },

  async rescanComfyuiWorkflow(workflowId: string): Promise<ComfyWorkflowProfile> {
    assertDesktop();
    return invoke<ComfyWorkflowProfile>('rescan_comfyui_workflow', { workflowId });
  },

  async saveComfyuiWorkflowBinding(
    workflowId: string,
    capability: string,
    bindings: ComfySlotBindings,
    modelOverrides: Record<string, string>,
  ): Promise<ComfyWorkflowProfile> {
    assertDesktop();
    return invoke<ComfyWorkflowProfile>('save_comfyui_workflow_binding', {
      workflowId,
      capability,
      bindings,
      modelOverrides,
    });
  },

  async deleteComfyuiWorkflow(workflowId: string): Promise<boolean> {
    assertDesktop();
    return invoke<boolean>('delete_comfyui_workflow', { workflowId });
  },

  async freeComfyuiVram(): Promise<boolean> {
    assertDesktop();
    return invoke<boolean>('free_comfyui_vram');
  },

  async listRemoteComfyuiWorkflows(): Promise<string[]> {
    assertDesktop();
    return invoke<string[]>('list_remote_comfyui_workflows');
  },

  async importRemoteComfyuiWorkflow(
    filename: string,
    capability: string,
  ): Promise<ComfyWorkflowProfile> {
    assertDesktop();
    return invoke<ComfyWorkflowProfile>('import_remote_comfyui_workflow', {
      filename,
      capability,
    });
  },

  async getComfyuiConnections(): Promise<ComfyConnectionsSnapshot> {
    assertDesktop();
    return invoke<ComfyConnectionsSnapshot>('get_comfyui_connections');
  },

  async connectComfyuiTarget(
    target: ComfyConnectionTarget | { profileId: string },
  ): Promise<ComfyConnectionsSnapshot> {
    assertDesktop();
    return invoke<ComfyConnectionsSnapshot>('connect_comfyui_target', { target });
  },

  async configureComfyuiTarget(
    target: ComfyConnectionTarget,
  ): Promise<ComfyConnectionsSnapshot> {
    assertDesktop();
    return invoke<ComfyConnectionsSnapshot>('configure_comfyui_target', { target });
  },

  async startRemoteComfyuiService(
    target: Extract<ComfyConnectionTarget, { kind: 'ssh' }>,
  ): Promise<ComfyConnectionsSnapshot> {
    assertDesktop();
    return invoke<ComfyConnectionsSnapshot>('start_remote_comfyui_service', { target });
  },

  async deleteComfyuiConnection(profileId: string): Promise<ComfyConnectionsSnapshot> {
    assertDesktop();
    return invoke<ComfyConnectionsSnapshot>('delete_comfyui_connection', { profileId });
  },
};
