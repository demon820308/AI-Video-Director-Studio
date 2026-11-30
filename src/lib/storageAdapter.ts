import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';
import type { Project } from '../types/studio';

export const PROJECTS_STORAGE_KEY = 'ai_video_director_studio_v1';
export const SKILLS_STORAGE_KEY = 'ai_video_director_skills_v1';

export interface ImportedAssetResult {
  storageKey: string;
  assetUrl: string;
  localPath?: string;
  sha256?: string;
  deduplicated?: boolean;
}

interface RustImportedAsset {
  storageKey: string;
  fileName: string;
  localPath: string;
  sha256: string;
  deduplicated: boolean;
}

function joinWorkspacePath(workspaceDir: string, storageKey: string): string {
  const sep = workspaceDir.includes('\\') ? '\\' : '/';
  const base = workspaceDir.replace(/[\\/]+$/, '');
  const rel = storageKey.replace(/^[\\/]+/, '').replace(/[\\/]+/g, sep);
  return `${base}${sep}${rel}`;
}

export function resolveAssetUrl(
  storageKey: string,
  workspaceDir: string,
  toSrc: (filePath: string) => string = convertFileSrc
): string {
  return toSrc(joinWorkspacePath(workspaceDir, storageKey));
}

export function hydrateProjectAssetUrls(
  project: Project,
  workspaceDir: string | null,
  toSrc: (filePath: string) => string = convertFileSrc
): Project {
  if (!workspaceDir) return project;
  let changed = false;

  const assets = project.assets.map((asset) => {
    let nextAsset = asset;
    if (asset.referenceStorageKey && !asset.referenceStorageKey.startsWith('local:')) {
      const resolved = resolveAssetUrl(asset.referenceStorageKey, workspaceDir, toSrc);
      if (resolved !== asset.referenceImageUrl) {
        nextAsset = { ...nextAsset, referenceImageUrl: resolved };
        changed = true;
      }
    }

    const attachments = asset.attachments.map((att) => {
      if (att.storageKey && !att.storageKey.startsWith('local:')) {
        const resolved = resolveAssetUrl(att.storageKey, workspaceDir, toSrc);
        if (resolved !== att.url) {
          changed = true;
          return { ...att, url: resolved };
        }
      }
      return att;
    });

    if (attachments.some((att, i) => att !== asset.attachments[i])) {
      nextAsset = { ...nextAsset, attachments };
    }
    return nextAsset;
  });

  const episodes = (project.episodes ?? []).map((ep) => {
    let epChanged = false;
    const shots = (ep.shots ?? []).map((shot) => {
      let nextShot = shot;
      if (shot.keyframeStorageKey && !shot.keyframeStorageKey.startsWith('local:')) {
        const resolved = resolveAssetUrl(shot.keyframeStorageKey, workspaceDir, toSrc);
        if (resolved !== shot.keyframeUrl) {
          nextShot = { ...nextShot, keyframeUrl: resolved };
          epChanged = true;
          changed = true;
        }
      }
      return nextShot;
    });
    const takes = (ep.takes ?? []).map((tk) => {
      if (tk.storageKey && !tk.storageKey.startsWith('local:')) {
        const resolved = resolveAssetUrl(tk.storageKey, workspaceDir, toSrc);
        if (resolved !== tk.videoUrl || resolved !== tk.previewUrl) {
          epChanged = true;
          changed = true;
          return {
            ...tk,
            ...(tk.kind === 'video' ? { videoUrl: resolved } : { previewUrl: resolved }),
          };
        }
      }
      return tk;
    });
    return epChanged ? { ...ep, shots, takes } : ep;
  });

  return changed ? { ...project, assets, episodes } : project;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result) {
        resolve(reader.result);
      } else {
        reject(new Error('读取图片文件失败'));
      }
    };
    reader.onerror = () => reject(new Error('读取图片文件失败'));
    reader.readAsDataURL(file);
  });
}

export const storageAdapter = {
  isDesktop(): boolean {
    return isTauri();
  },

  async getWorkspaceDir(): Promise<string | null> {
    if (!isTauri()) return null;
    return invoke<string>('get_workspace_dir');
  },

  async setWorkspaceDir(dir: string, migrate = false): Promise<string | null> {
    if (!isTauri()) return null;
    return invoke<string>('set_workspace_dir', { dir, migrate });
  },

  loadProjectsSync(): Project[] | null {
    try {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem(PROJECTS_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) && parsed.length > 0 ? (parsed as Project[]) : null;
    } catch {
      return null;
    }
  },

  saveProjectsLocal(projects: Project[]): void {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(projects));
    } catch {
      // ignore storage quota edge cases in browser fallback
    }
  },

  async listProjects(): Promise<Project[]> {
    if (isTauri()) {
      return invoke<Project[]>('list_projects');
    }
    return this.loadProjectsSync() ?? [];
  },

  async saveProject(project: Project): Promise<void> {
    if (isTauri()) {
      await invoke('save_project', { project });
      return;
    }
    const existing = this.loadProjectsSync() ?? [];
    const idx = existing.findIndex((p) => p.id === project.id);
    const next = idx >= 0 ? existing.map((p) => (p.id === project.id ? project : p)) : [project, ...existing];
    this.saveProjectsLocal(next);
  },

  async deleteProject(projectId: string): Promise<void> {
    if (isTauri()) {
      await invoke('delete_project', { projectId });
      return;
    }
    const existing = this.loadProjectsSync() ?? [];
    this.saveProjectsLocal(existing.filter((p) => p.id !== projectId));
  },

  async importAssetFile(projectId: string, file: File): Promise<ImportedAssetResult> {
    if (isTauri()) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const res = await invoke<RustImportedAsset>('import_asset_file', bytes, {
        headers: {
          'x-project-id': encodeURIComponent(projectId),
          'x-file-name': encodeURIComponent(file.name),
        },
      });
      return {
        storageKey: res.storageKey,
        assetUrl: convertFileSrc(res.localPath),
        localPath: res.localPath,
        sha256: res.sha256,
        deduplicated: res.deduplicated,
      };
    }

    const dataUrl = await readFileAsDataUrl(file);
    return {
      storageKey: `local:${file.name}:${file.size}`,
      assetUrl: dataUrl,
    };
  },

  async deleteAssetFile(projectId: string, storageKey: string): Promise<void> {
    if (!isTauri() || !storageKey || storageKey.startsWith('local:')) {
      return;
    }
    await invoke('delete_asset_file', { projectId, storageKey });
  },
};
