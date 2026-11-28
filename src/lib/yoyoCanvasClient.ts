import { invoke, isTauri } from '@tauri-apps/api/core';
import type {
  Asset,
  CanvasBinding,
  DeliverableItem,
  Project,
  Shot,
  ShotTake,
} from '../types/studio';
import { getActivePromptVersion, synthesizeAssetImagePrompt } from '../engine/promptEngine';
import { getProviderAdapter } from '../providers/providerRegistry';
import { resolveAssetUrl } from './storageAdapter';

export interface CanvasConfig {
  canvasUrl: string;
  canvasDir: string;
  autoLaunch: boolean;
}

export interface CanvasStatus {
  running: boolean;
  app: string | null;
  url: string;
  canvasDir: string;
  dirExists: boolean;
  lastError: string | null;
}

export interface CanvasNodeWire {
  id: string;
  projectId: string;
  seq: number | null;
  type: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  content: string;
  prompt: string;
  status: string;
  hidden: boolean;
  groupId: string | null;
  color: string | null;
  freeResize?: boolean;
  fontSize?: number | null;
  genStatus: 'idle' | 'queued' | 'working' | 'done' | 'failed';
  genError: string | null;
  genRatio: string | null;
  genSize: string | null;
  genDuration: number | null;
  genKind: string | null;
  genMode: string | null;
  mediaBlobKey: string | null;
  mediaUrl: string | null;
  mimeType: string | null;
  filePath: string | null;
  posterUrl?: string | null;
}

export interface CanvasEdgeWire {
  id: string;
  projectId: string;
  fromNodeId: string;
  toNodeId: string;
}

export interface CanvasProjectSummary {
  id: string;
  name: string;
  nodeCount: number;
  workspaceDir: string;
  updatedAt: string;
}

export interface CanvasQueueStats {
  queued: number;
  working: number;
  failed: number;
  done: number;
}

export interface CanvasCandidate {
  nodeId: string;
  seq?: number | null;
  title: string;
  filePath: string | null;
  mediaUrl: string | null;
  genSize: string | null;
  genDuration: number | null;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Matches `[CHR-02] ...`, `CHR-02.png`, `CHR-02 #2`, etc. without matching `CHR-020`. */
export function matchesCanvasNodeCode(title: string, code: string): boolean {
  const trimmed = title.trim();
  if (!trimmed || !code) return false;
  const escaped = escapeRegExp(code.trim());
  const bracketRe = new RegExp(`^\\[${escaped}\\]`, 'i');
  if (bracketRe.test(trimmed)) return true;
  const bareRe = new RegExp(`^${escaped}(?:$|[^0-9A-Za-z])`, 'i');
  return bareRe.test(trimmed);
}

export interface CanvasSyncReport {
  project: Project;
  canvasProjectId: string;
  createdNodes: number;
  updatedNodes: number;
  createdEdges: number;
  promptConflicts: Array<{ nodeId: string; title: string; canvasPrompt: string }>;
}

export interface CanvasPullResult {
  project: Project;
  queueStats: CanvasQueueStats;
  assetCandidates: Record<string, CanvasCandidate[]>;
  generatingShotIds: string[];
  importedAssetsCount: number;
  importedShotsCount: number;
}

function hashText(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

export function normalizeCanvasRatio(ratio: string): string {
  if (ratio === '2.39:1') return '21:9';
  return ratio || '16:9';
}

function joinWinPath(base: string, ...parts: string[]): string {
  const sep = base.includes('\\') ? '\\' : '/';
  const cleanBase = base.replace(/[\\/]+$/, '');
  return [cleanBase, ...parts.map((p) => p.replace(/^[\\/]+|[\\/]+$/g, ''))].join(sep);
}

function newId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export const yoyoCanvasClient = {
  isSupported(): boolean {
    return isTauri();
  },

  async getConfig(): Promise<CanvasConfig> {
    if (!isTauri()) {
      return { canvasUrl: 'http://127.0.0.1:3737', canvasDir: '', autoLaunch: false };
    }
    return invoke<CanvasConfig>('get_canvas_config');
  },

  async saveConfig(config: CanvasConfig): Promise<CanvasConfig> {
    return invoke<CanvasConfig>('save_canvas_config', { config });
  },

  async getStatus(): Promise<CanvasStatus> {
    if (!isTauri()) {
      return {
        running: false,
        app: null,
        url: 'http://127.0.0.1:3737',
        canvasDir: '',
        dirExists: false,
        lastError: '仅在桌面端应用可用',
      };
    }
    return invoke<CanvasStatus>('get_canvas_status');
  },

  async ensureRunning(): Promise<CanvasStatus> {
    return invoke<CanvasStatus>('ensure_canvas_running');
  },

  async action<T = unknown>(action: string, args: Record<string, unknown> = {}): Promise<T> {
    return invoke<T>('yoyo_canvas_action', { action, args });
  },

  async listProjects(): Promise<CanvasProjectSummary[]> {
    const res = await this.action<{ projects: CanvasProjectSummary[] }>('listProjects', {});
    return res.projects ?? [];
  },

  async getProject(canvasProjectId: string): Promise<{
    project: { id: string; name: string; workspaceDir: string; viewport: { x: number; y: number; zoom: number } } | null;
    nodes: CanvasNodeWire[];
    edges: CanvasEdgeWire[];
  }> {
    return this.action('getProject', { id: canvasProjectId });
  },

  async importFileToStudio(projectId: string, canvasFilePath: string): Promise<{
    storageKey: string;
    fileName: string;
    localPath: string;
  }> {
    return invoke('import_canvas_file_to_workspace', { projectId, canvasFilePath });
  },

  /**
   * Ensures a Studio project is bound to a YoYo Canvas project and incrementally
   * merges Asset (left column) and Shot (right column) nodes + reference edges,
   * preserving all manually added Canvas nodes, masks, frames, and sibling cards.
   */
  async syncProjectToCanvas(
    project: Project,
    workspaceDir: string | null,
    options: { overwriteModifiedPrompts?: boolean } = {}
  ): Promise<CanvasSyncReport> {
    await this.ensureRunning();

    let binding: CanvasBinding = project.canvasBinding
      ? {
          canvasProjectId: project.canvasBinding.canvasProjectId,
          canvasWorkspaceDir: project.canvasBinding.canvasWorkspaceDir,
          assetNodeMap: { ...project.canvasBinding.assetNodeMap },
          shotNodeMap: { ...project.canvasBinding.shotNodeMap },
          lastSyncedPromptHash: { ...(project.canvasBinding.lastSyncedPromptHash ?? {}) },
          lastSyncedAt: project.canvasBinding.lastSyncedAt,
        }
      : {
          canvasProjectId: '',
          assetNodeMap: {},
          shotNodeMap: {},
          lastSyncedPromptHash: {},
        };

    let existingGraph = binding.canvasProjectId
      ? await this.getProject(binding.canvasProjectId).catch(() => null)
      : null;

    if (!existingGraph?.project) {
      const targetDir = workspaceDir
        ? joinWinPath(workspaceDir, 'projects', project.id, 'canvas')
        : undefined;
      const created = await this.action<{ id: string; workspaceDir: string }>('createProject', {
        name: project.title,
        ...(targetDir ? { workspaceDir: targetDir } : {}),
      });
      binding = {
        canvasProjectId: created.id,
        canvasWorkspaceDir: created.workspaceDir,
        assetNodeMap: {},
        shotNodeMap: {},
        lastSyncedPromptHash: {},
      };
      existingGraph = await this.getProject(created.id);
    }

    const existingNodes = existingGraph?.nodes ?? [];
    const existingEdges = existingGraph?.edges ?? [];
    const knownNodeIds = existingNodes.map((n) => n.id);
    const nodeById = new Map<string, CanvasNodeWire>(existingNodes.map((n) => [n.id, n]));

    let createdNodes = 0;
    let updatedNodes = 0;
    let createdEdges = 0;
    const promptConflicts: Array<{ nodeId: string; title: string; canvasPrompt: string }> = [];
    const mediaUploads: Array<{ nodeId: string; storageKey: string; fileName: string }> = [];
    const nextHashes: Record<string, string> = { ...(binding.lastSyncedPromptHash ?? {}) };
    const nextAssetMediaKeys: Record<string, string> = {
      ...(binding.lastSyncedAssetMediaKey ?? {}),
    };

    // 0. Prune stale Studio-managed asset/shot nodes that no longer exist in the project
    // (leaves user-created freeform canvas nodes untouched)
    const validAssetIds = new Set(project.assets.map((a) => a.id));
    const validShotIds = new Set(project.shots.map((s) => s.id));
    const prunedNodeIds = new Set<string>();

    for (const [assetId, nodeId] of Object.entries(binding.assetNodeMap)) {
      if (!validAssetIds.has(assetId)) {
        nodeById.delete(nodeId);
        delete binding.assetNodeMap[assetId];
        delete nextHashes[nodeId];
        delete nextAssetMediaKeys[nodeId];
        prunedNodeIds.add(nodeId);
      }
    }
    for (const [shotId, nodeId] of Object.entries(binding.shotNodeMap)) {
      if (!validShotIds.has(shotId)) {
        nodeById.delete(nodeId);
        delete binding.shotNodeMap[shotId];
        delete nextHashes[nodeId];
        prunedNodeIds.add(nodeId);
      }
    }

    // 1. Sync Assets (Left column: x=80, 2-col grid)
    project.assets.forEach((asset, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const targetTitle = `[${asset.code}] ${asset.name}`;
      const desiredPrompt = asset.imagePrompt?.trim() || synthesizeAssetImagePrompt(project, asset);
      const desiredHash = hashText(desiredPrompt);
      const ratio = asset.type === 'character' ? '16:9' : normalizeCanvasRatio(project.aspectRatio);

      const mappedId = binding.assetNodeMap[asset.id];
      const existing = mappedId ? nodeById.get(mappedId) : undefined;

      if (existing) {
        const prevHash = nextHashes[existing.id];
        const canvasEdited =
          prevHash !== undefined &&
          existing.prompt.trim() !== '' &&
          hashText(existing.prompt) !== prevHash &&
          hashText(existing.prompt) !== desiredHash;

        let nextPrompt = existing.prompt;
        if (canvasEdited && !options.overwriteModifiedPrompts) {
          promptConflicts.push({
            nodeId: existing.id,
            title: existing.title,
            canvasPrompt: existing.prompt,
          });
        } else {
          nextPrompt = desiredPrompt;
          nextHashes[existing.id] = desiredHash;
        }

        const nextRatio =
          asset.type === 'character' ? '16:9' : existing.genRatio || ratio;
        if (
          existing.title !== targetTitle ||
          existing.prompt !== nextPrompt ||
          existing.genRatio !== nextRatio
        ) {
          nodeById.set(existing.id, {
            ...existing,
            title: targetTitle,
            prompt: nextPrompt,
            genRatio: nextRatio,
          });
          updatedNodes += 1;
        }
        const prevMediaKey = nextAssetMediaKeys[existing.id];
        const mediaChanged =
          Boolean(asset.referenceStorageKey) &&
          !asset.referenceStorageKey!.startsWith('local:') &&
          (!existing.mediaBlobKey || prevMediaKey !== asset.referenceStorageKey);
        if (mediaChanged && asset.referenceStorageKey) {
          mediaUploads.push({
            nodeId: existing.id,
            storageKey: asset.referenceStorageKey,
            fileName: `${asset.code}.png`,
          });
          nextAssetMediaKeys[existing.id] = asset.referenceStorageKey;
        }
      } else {
        const nodeId = newId();
        binding.assetNodeMap[asset.id] = nodeId;
        nextHashes[nodeId] = desiredHash;
        nodeById.set(nodeId, {
          id: nodeId,
          projectId: binding.canvasProjectId,
          seq: null,
          type: 'image',
          title: targetTitle,
          x: 80 + col * 290,
          y: 80 + row * 340,
          width: asset.type === 'character' ? 320 : 250,
          height: 180,
          content: '',
          prompt: desiredPrompt,
          status: 'idle',
          hidden: false,
          groupId: null,
          color: null,
          genStatus: 'idle',
          genError: null,
          genRatio: ratio,
          genSize: null,
          genDuration: null,
          genKind: 'image',
          genMode: null,
          mediaBlobKey: null,
          mediaUrl: null,
          mimeType: null,
          filePath: null,
        });
        createdNodes += 1;
        if (asset.referenceStorageKey && !asset.referenceStorageKey.startsWith('local:')) {
          mediaUploads.push({
            nodeId,
            storageKey: asset.referenceStorageKey,
            fileName: `${asset.code}.png`,
          });
          nextAssetMediaKeys[nodeId] = asset.referenceStorageKey;
        }
      }
    });

    // 2. Sync Shots (Right column: x=760)
    const adapter = getProviderAdapter('universal');
    project.shots.forEach((shot, idx) => {
      const targetTitle = `[${shot.code}] ${shot.title}`;
      const activeVer = getActivePromptVersion(shot);
      const adapted = adapter.adaptPrompt({
        project,
        shot,
        masterPrompt: activeVer?.masterPrompt ?? shot.action,
        negativeConstraints: '',
        continuityConstraints: activeVer?.continuityConstraints ?? '',
      });
      const desiredPrompt = adapted.adaptedPrompt;
      const desiredHash = hashText(desiredPrompt);
      const ratio = normalizeCanvasRatio(project.aspectRatio);
      const duration = Math.max(1, Math.min(30, Math.round(shot.durationSec || 5)));

      const mappedId = binding.shotNodeMap[shot.id];
      const existing = mappedId ? nodeById.get(mappedId) : undefined;

      if (existing) {
        const prevHash = nextHashes[existing.id];
        const canvasEdited =
          prevHash !== undefined &&
          existing.prompt.trim() !== '' &&
          hashText(existing.prompt) !== prevHash &&
          hashText(existing.prompt) !== desiredHash;

        let nextPrompt = existing.prompt;
        if (canvasEdited && !options.overwriteModifiedPrompts) {
          promptConflicts.push({
            nodeId: existing.id,
            title: existing.title,
            canvasPrompt: existing.prompt,
          });
        } else {
          nextPrompt = desiredPrompt;
          nextHashes[existing.id] = desiredHash;
        }

        if (
          existing.title !== targetTitle ||
          existing.prompt !== nextPrompt ||
          existing.genDuration !== duration
        ) {
          nodeById.set(existing.id, {
            ...existing,
            title: targetTitle,
            prompt: nextPrompt,
            genDuration: duration,
            genRatio: existing.genRatio || ratio,
          });
          updatedNodes += 1;
        }
      } else {
        const nodeId = newId();
        binding.shotNodeMap[shot.id] = nodeId;
        nextHashes[nodeId] = desiredHash;
        nodeById.set(nodeId, {
          id: nodeId,
          projectId: binding.canvasProjectId,
          seq: null,
          type: 'video',
          title: targetTitle,
          x: 780,
          y: 80 + idx * 270,
          width: 380,
          height: 220,
          content: '',
          prompt: desiredPrompt,
          status: 'idle',
          hidden: false,
          groupId: null,
          color: null,
          genStatus: 'idle',
          genError: null,
          genRatio: ratio,
          genSize: null,
          genDuration: duration,
          genKind: 'video',
          genMode: null,
          mediaBlobKey: null,
          mediaUrl: null,
          mimeType: null,
          filePath: null,
        });
        createdNodes += 1;
      }
    });

    // 3. Reconcile reference edges (asset -> shot)
    // Preserve edges involving freeform nodes; rebuild managed asset -> managed shot edges cleanly
    const managedAssetNodeIds = new Set(Object.values(binding.assetNodeMap));
    const managedShotNodeIds = new Set(Object.values(binding.shotNodeMap));
    const edgeList: CanvasEdgeWire[] = existingEdges.filter((e) => {
      if (prunedNodeIds.has(e.fromNodeId) || prunedNodeIds.has(e.toNodeId)) return false;
      if (!nodeById.has(e.fromNodeId) || !nodeById.has(e.toNodeId)) return false;
      if (managedAssetNodeIds.has(e.fromNodeId) && managedShotNodeIds.has(e.toNodeId)) {
        return false;
      }
      return true;
    });
    const edgeSet = new Set(edgeList.map((e) => `${e.fromNodeId}->${e.toNodeId}`));

    for (const shot of project.shots) {
      const shotNodeId = binding.shotNodeMap[shot.id];
      if (!shotNodeId) continue;
      for (const assetId of shot.linkedAssetIds) {
        const assetNodeId = binding.assetNodeMap[assetId];
        if (!assetNodeId) continue;
        const key = `${assetNodeId}->${shotNodeId}`;
        if (!edgeSet.has(key)) {
          edgeSet.add(key);
          edgeList.push({
            id: newId(),
            projectId: binding.canvasProjectId,
            fromNodeId: assetNodeId,
            toNodeId: shotNodeId,
          });
          createdEdges += 1;
        }
      }
    }

    const mergedNodes = Array.from(nodeById.values());
    await this.action('saveGraph', {
      projectId: binding.canvasProjectId,
      viewport: existingGraph?.project?.viewport ?? { x: 0, y: 0, zoom: 0.85 },
      nodes: mergedNodes.map((n) => ({
        id: n.id,
        seq: n.seq,
        type: n.type,
        title: n.title,
        x: n.x,
        y: n.y,
        width: n.width,
        height: n.height,
        content: n.content,
        prompt: n.prompt,
        status: n.status,
        hidden: n.hidden,
        groupId: n.groupId,
        color: n.color,
        freeResize: Boolean(n.freeResize),
        fontSize: n.fontSize ?? null,
        genRatio: n.genRatio,
        genDuration: n.genDuration,
        genMode: n.genMode,
      })),
      edges: edgeList.map((e) => ({
        id: e.id,
        fromNodeId: e.fromNodeId,
        toNodeId: e.toNodeId,
      })),
      explicitClear: false,
      knownNodeIds,
    });

    // 4. Mirror any Studio-uploaded reference images into newly created/empty Canvas nodes
    for (const up of mediaUploads) {
      try {
        await invoke('yoyo_replace_node_media_from_workspace', {
          projectId: project.id,
          storageKey: up.storageKey,
          nodeId: up.nodeId,
          fileName: up.fileName,
        });
      } catch {
        // Best-effort upload; don't block graph sync
      }
    }

    const nextBinding: CanvasBinding = {
      ...binding,
      lastSyncedPromptHash: nextHashes,
      lastSyncedAssetMediaKey: nextAssetMediaKeys,
      lastSyncedAt: new Date().toISOString(),
    };

    return {
      project: { ...project, canvasBinding: nextBinding },
      canvasProjectId: binding.canvasProjectId,
      createdNodes,
      updatedNodes,
      createdEdges,
      promptConflicts,
    };
  },

  /**
   * Pulls Canvas node statuses, multi-card asset candidates, and video takes
   * back into the Studio Project.
   */
  async pullCanvasResults(
    project: Project,
    workspaceDir: string | null,
    options?: { replaceAssetIds?: Set<string> }
  ): Promise<CanvasPullResult> {
    const binding = project.canvasBinding;
    if (!binding?.canvasProjectId) {
      return {
        project,
        queueStats: { queued: 0, working: 0, failed: 0, done: 0 },
        assetCandidates: {},
        generatingShotIds: [],
        importedAssetsCount: 0,
        importedShotsCount: 0,
      };
    }

    const graph = await this.getProject(binding.canvasProjectId);
    if (!graph.project) {
      return {
        project,
        queueStats: { queued: 0, working: 0, failed: 0, done: 0 },
        assetCandidates: {},
        generatingShotIds: [],
        importedAssetsCount: 0,
        importedShotsCount: 0,
      };
    }

    const queueStats: CanvasQueueStats = { queued: 0, working: 0, failed: 0, done: 0 };
    for (const n of graph.nodes) {
      if (n.genStatus === 'queued') queueStats.queued += 1;
      else if (n.genStatus === 'working') queueStats.working += 1;
      else if (n.genStatus === 'failed') queueStats.failed += 1;
      else if (n.genStatus === 'done') queueStats.done += 1;
    }

    const assetCandidates: Record<string, CanvasCandidate[]> = {};
    let importedAssetsCount = 0;
    let importedShotsCount = 0;
    const nowIso = new Date().toISOString();

    const allPrimaryAssetNodes = new Set(Object.values(binding.assetNodeMap));
    const outgoingByNode = new Map<string, Set<string>>();
    for (const edge of graph.edges) {
      let set = outgoingByNode.get(edge.fromNodeId);
      if (!set) {
        set = new Set();
        outgoingByNode.set(edge.fromNodeId, set);
      }
      set.add(edge.toNodeId);
    }

    const nextAssets: Asset[] = [];
    for (const asset of project.assets) {
      const primaryId = binding.assetNodeMap[asset.id];
      const derivedIds = primaryId ? outgoingByNode.get(primaryId) ?? new Set<string>() : new Set<string>();
      const matchingNodes = graph.nodes.filter(
        (n) =>
          n.type === 'image' &&
          Boolean(n.filePath || n.mediaBlobKey) &&
          (n.id === primaryId ||
            ((n.id === primaryId || !allPrimaryAssetNodes.has(n.id)) &&
              (matchesCanvasNodeCode(n.title, asset.code) || derivedIds.has(n.id))))
      );

      assetCandidates[asset.id] = matchingNodes.map((n) => ({
        nodeId: n.id,
        seq: n.seq,
        title: n.title,
        filePath: n.filePath,
        mediaUrl: n.mediaUrl,
        genSize: n.genSize,
        genDuration: n.genDuration,
      }));

      // Auto-fill if Studio asset has no reference image yet, or when explicitly regenerated
      const newestWithFile = [...matchingNodes].reverse().find((n) => n.filePath);
      const shouldReplace = Boolean(options?.replaceAssetIds?.has(asset.id));
      if ((shouldReplace || (!asset.referenceStorageKey && !asset.referenceImageUrl)) && newestWithFile?.filePath) {
        try {
          const imp = await this.importFileToStudio(project.id, newestWithFile.filePath);
          const url = workspaceDir
            ? resolveAssetUrl(imp.storageKey, workspaceDir)
            : newestWithFile.mediaUrl || '';
          importedAssetsCount += 1;
          nextAssets.push({
            ...asset,
            referenceImageUrl: url,
            referenceStorageKey: imp.storageKey,
            updatedAt: nowIso,
          });
          continue;
        } catch {
          // ignore transient file read error
        }
      }
      nextAssets.push(asset);
    }

    const nextShots: Shot[] = [];
    const generatingShotIds: string[] = [];
    for (const shot of project.shots) {
      const primaryId = binding.shotNodeMap[shot.id];
      const allShotVideos = graph.nodes.filter(
        (n) => n.type === 'video' && (n.id === primaryId || matchesCanvasNodeCode(n.title, shot.code))
      );
      if (allShotVideos.some((n) => n.genStatus === 'queued' || n.genStatus === 'working')) {
        generatingShotIds.push(shot.id);
      }
      const matchingVideos = allShotVideos.filter((n) => Boolean(n.filePath || n.mediaBlobKey));

      const prevTakeMap = new Map((shot.takes ?? []).map((t) => [t.nodeId, t]));
      const takes: ShotTake[] = matchingVideos.map((n) => {
        const existingTake = prevTakeMap.get(n.id);
        return {
          nodeId: n.id,
          title: n.title,
          videoUrl: existingTake?.videoUrl ?? (n.mediaUrl || undefined),
          storageKey: existingTake?.storageKey,
          canvasFilePath: n.filePath || existingTake?.canvasFilePath,
          genSize: n.genSize || existingTake?.genSize,
          durationSec: n.genDuration ?? existingTake?.durationSec,
          createdAt: existingTake?.createdAt ?? nowIso,
        };
      });

      let updatedShot: Shot = { ...shot, takes };
      const chosenId = shot.selectedTakeNodeId;
      const targetNode =
        (chosenId ? matchingVideos.find((n) => n.id === chosenId) : undefined) ??
        [...matchingVideos].reverse().find((n) => n.filePath);

      if (
        targetNode?.filePath &&
        (!shot.generatedVideoStorageKey ||
          (chosenId && chosenId === targetNode.id && !prevTakeMap.get(chosenId)?.storageKey))
      ) {
        try {
          const imp = await this.importFileToStudio(project.id, targetNode.filePath);
          const url = workspaceDir
            ? resolveAssetUrl(imp.storageKey, workspaceDir)
            : targetNode.mediaUrl || '';
          importedShotsCount += 1;
          updatedShot = {
            ...updatedShot,
            selectedTakeNodeId: targetNode.id,
            generatedVideoUrl: url,
            generatedVideoStorageKey: imp.storageKey,
            takes: takes.map((t) =>
              t.nodeId === targetNode.id ? { ...t, storageKey: imp.storageKey, videoUrl: url } : t
            ),
          };
        } catch {
          // ignore
        }
      }
      nextShots.push(updatedShot);
    }

    return {
      project: {
        ...project,
        assets: nextAssets,
        shots: nextShots,
      },
      queueStats,
      assetCandidates,
      generatingShotIds,
      importedAssetsCount,
      importedShotsCount,
    };
  },

  async adoptAssetCandidate(
    project: Project,
    assetId: string,
    candidate: CanvasCandidate,
    workspaceDir: string | null,
    bumpVersion = true
  ): Promise<Project> {
    if (!candidate.filePath) {
      throw new Error('该画布节点尚未生成落盘文件');
    }
    const imp = await this.importFileToStudio(project.id, candidate.filePath);
    const url = workspaceDir ? resolveAssetUrl(imp.storageKey, workspaceDir) : candidate.mediaUrl || '';
    const nowIso = new Date().toISOString();

    const nextBinding = project.canvasBinding
      ? {
          ...project.canvasBinding,
          assetNodeMap: {
            ...project.canvasBinding.assetNodeMap,
            [assetId]: candidate.nodeId,
          },
        }
      : undefined;

    // Rewire downstream shot nodes in Canvas if bound
    if (nextBinding) {
      try {
        const graph = await this.getProject(nextBinding.canvasProjectId);
        if (graph.project) {
          const oldPrimary = project.canvasBinding?.assetNodeMap[assetId];
          const shotNodeIds = new Set(
            project.shots
              .filter((sh) => sh.linkedAssetIds.includes(assetId))
              .map((sh) => nextBinding.shotNodeMap[sh.id])
              .filter((id): id is string => Boolean(id))
          );
          if (shotNodeIds.size > 0 && oldPrimary && oldPrimary !== candidate.nodeId) {
            const nextEdges = graph.edges.filter(
              (e) => !(e.fromNodeId === oldPrimary && shotNodeIds.has(e.toNodeId))
            );
            const existingKeys = new Set(nextEdges.map((e) => `${e.fromNodeId}->${e.toNodeId}`));
            for (const sid of shotNodeIds) {
              if (!existingKeys.has(`${candidate.nodeId}->${sid}`)) {
                nextEdges.push({
                  id: newId(),
                  projectId: nextBinding.canvasProjectId,
                  fromNodeId: candidate.nodeId,
                  toNodeId: sid,
                });
              }
            }
            await this.action('saveGraph', {
              projectId: nextBinding.canvasProjectId,
              viewport: graph.project.viewport,
              nodes: graph.nodes.map((n) => ({
                id: n.id,
                seq: n.seq,
                type: n.type,
                title: n.title,
                x: n.x,
                y: n.y,
                width: n.width,
                height: n.height,
                content: n.content,
                prompt: n.prompt,
                status: n.status,
                hidden: n.hidden,
                groupId: n.groupId,
                color: n.color,
                freeResize: Boolean(n.freeResize),
                fontSize: n.fontSize ?? null,
                genRatio: n.genRatio,
                genDuration: n.genDuration,
                genMode: n.genMode,
              })),
              edges: nextEdges.map((e) => ({
                id: e.id,
                fromNodeId: e.fromNodeId,
                toNodeId: e.toNodeId,
              })),
              explicitClear: false,
              knownNodeIds: graph.nodes.map((n) => n.id),
            });
          }
        }
      } catch {
        // Non-fatal rewiring error
      }
    }

    return {
      ...project,
      canvasBinding: nextBinding,
      assets: project.assets.map((a) =>
        a.id === assetId
          ? {
              ...a,
              version: bumpVersion ? a.version + 1 : a.version,
              status: '已锁定',
              referenceImageUrl: url,
              referenceStorageKey: imp.storageKey,
              attachments: [
                {
                  id: `att-${Date.now().toString(36)}`,
                  name: `${a.code}-v${bumpVersion ? a.version + 1 : a.version}.png`,
                  url,
                  storageKey: imp.storageKey,
                  kind: 'image',
                  uploadedAt: nowIso,
                },
                ...a.attachments,
              ],
              updatedAt: nowIso,
            }
          : a
      ),
    };
  },

  async mergeFinalVideo(
    project: Project,
    workspaceDir: string | null,
    orderedNodeIds: string[],
    title = '全片粗剪成片'
  ): Promise<{ project: Project; deliverable: DeliverableItem }> {
    const binding = project.canvasBinding;
    if (!binding?.canvasProjectId) {
      throw new Error('请先同步项目到画布并生成分镜视频');
    }
    if (orderedNodeIds.length < 2) {
      throw new Error('至少需要 2 个已出片的分镜视频才能合成成片');
    }
    const merged = await this.action<{
      status: 'done' | 'failed';
      resultNodeId: string | null;
      error: string | null;
    }>('mergeVideos', {
      projectId: binding.canvasProjectId,
      nodeIds: orderedNodeIds,
    });
    if (merged.status !== 'done' || !merged.resultNodeId) {
      throw new Error(merged.error || '合成全片失败');
    }
    const graph = await this.getProject(binding.canvasProjectId);
    const resultNode = graph.nodes.find((n) => n.id === merged.resultNodeId);
    let storageKey: string | undefined;
    let videoUrl = resultNode?.mediaUrl || undefined;
    if (resultNode?.filePath) {
      const imp = await this.importFileToStudio(project.id, resultNode.filePath);
      storageKey = imp.storageKey;
      if (workspaceDir) {
        videoUrl = resolveAssetUrl(imp.storageKey, workspaceDir);
      }
    }
    const nextVersion = (project.deliverables?.length ?? 0) + 1;
    const deliverable: DeliverableItem = {
      id: `deliv-${Date.now().toString(36)}`,
      version: nextVersion,
      title: `${title} v${nextVersion}`,
      canvasNodeId: merged.resultNodeId,
      videoUrl,
      storageKey,
      canvasFilePath: resultNode?.filePath || undefined,
      genSize: resultNode?.genSize || undefined,
      durationSec: resultNode?.genDuration ?? undefined,
      shotIds: project.shots.map((s) => s.id),
      createdAt: new Date().toISOString(),
    };
    return {
      project: {
        ...project,
        deliverables: [deliverable, ...(project.deliverables ?? [])],
      },
      deliverable,
    };
  },
};
