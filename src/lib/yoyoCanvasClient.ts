import { invoke, isTauri } from '@tauri-apps/api/core';
import type {
  Asset,
  CanvasBinding,
  DeliverableItem,
  Project,
  Shot,
  ShotTake,
  SkillCartridge,
} from '../types/studio';
import {
  getActivePromptVersion,
  getProviderAdapter,
  isCharacterTurnaroundAssetType,
  synthesizeAssetImagePrompt,
} from '../machine/compileEngine';
import { resolveCartridgeSoul } from '../packages/baseSouls';
import { applyAssetImageReplacement } from '../machine/assetVisionEngine';
import { resolveAssetUrl } from './storageAdapter';

function getActiveEpisode(project: Project) {
  return project.episodes.find((e) => e.id === project.activeEpisodeId) ?? project.episodes[0];
}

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

/**
 * Picks the newly landed candidate after an asset regeneration by ignoring
 * canvas node IDs that already held a file before generation started.
 */
export function pickRegeneratedAssetCandidate(
  candidates: CanvasCandidate[],
  knownFileNodeIdsBefore?: Set<string>
): CanvasCandidate | undefined {
  const withFile = candidates.filter((c) => Boolean(c.filePath));
  if (withFile.length === 0) return undefined;
  if (!knownFileNodeIdsBefore || knownFileNodeIdsBefore.size === 0) {
    return withFile[withFile.length - 1];
  }
  return [...withFile].reverse().find((c) => !knownFileNodeIdsBefore.has(c.nodeId));
}

function normalizeWorkspacePath(p: string): string {
  return p.trim().replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
}

/**
 * Reuses an existing Canvas project bound to the same Studio project canvas directory,
 * preferring non-empty projects and the most recently updated one.
 */
export function findReusableCanvasProject(
  projects: CanvasProjectSummary[],
  targetDir?: string
): CanvasProjectSummary | undefined {
  if (!targetDir?.trim()) return undefined;
  const normTarget = normalizeWorkspacePath(targetDir);
  const matches = projects.filter(
    (p) => p.workspaceDir && normalizeWorkspacePath(p.workspaceDir) === normTarget
  );
  if (matches.length === 0) return undefined;
  return [...matches].sort((a, b) => {
    const aHasNodes = a.nodeCount > 0 ? 1 : 0;
    const bHasNodes = b.nodeCount > 0 ? 1 : 0;
    if (aHasNodes !== bHasNodes) return bHasNodes - aHasNodes;
    return (b.updatedAt || '').localeCompare(a.updatedAt || '');
  })[0];
}

const syncInFlightByProjectId = new Map<string, Promise<CanvasSyncReport>>();
const lastKnownBindingByProjectId = new Map<string, CanvasBinding>();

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
  generatingAssetIds: string[];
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
    options: {
      overwriteModifiedPrompts?: boolean;
      providerId?: string;
      cartridge?: SkillCartridge | null;
    } = {}
  ): Promise<CanvasSyncReport> {
    // Serialize concurrent syncs for the same Studio project so two callers never create duplicate Canvas projects.
    const prevSync = syncInFlightByProjectId.get(project.id);
    const run = (async (): Promise<CanvasSyncReport> => {
      if (prevSync) {
        await prevSync.catch(() => undefined);
      }
      return this._syncProjectToCanvasInner(project, workspaceDir, options);
    })();
    syncInFlightByProjectId.set(project.id, run);
    try {
      return await run;
    } finally {
      if (syncInFlightByProjectId.get(project.id) === run) {
        syncInFlightByProjectId.delete(project.id);
      }
    }
  },

  async _syncProjectToCanvasInner(
    project: Project,
    workspaceDir: string | null,
    options: {
      overwriteModifiedPrompts?: boolean;
      providerId?: string;
      cartridge?: SkillCartridge | null;
    } = {}
  ): Promise<CanvasSyncReport> {
    await this.ensureRunning();

    const sourceBinding = project.canvasBinding ?? lastKnownBindingByProjectId.get(project.id);
    let binding: CanvasBinding = sourceBinding
      ? {
          canvasProjectId: sourceBinding.canvasProjectId,
          canvasWorkspaceDir: sourceBinding.canvasWorkspaceDir,
          assetNodeMap: { ...sourceBinding.assetNodeMap },
          shotNodeMap: { ...sourceBinding.shotNodeMap },
          lastSyncedPromptHash: { ...(sourceBinding.lastSyncedPromptHash ?? {}) },
          lastSyncedAssetMediaKey: { ...(sourceBinding.lastSyncedAssetMediaKey ?? {}) },
          lastSyncedAt: sourceBinding.lastSyncedAt,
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
      const existingList = targetDir ? await this.listProjects().catch(() => []) : [];
      const reusable = findReusableCanvasProject(existingList, targetDir);
      if (reusable) {
        binding = {
          canvasProjectId: reusable.id,
          canvasWorkspaceDir: reusable.workspaceDir,
          assetNodeMap: {},
          shotNodeMap: {},
          lastSyncedPromptHash: {},
        };
        existingGraph = await this.getProject(reusable.id).catch(() => null);
      }
      if (!existingGraph?.project) {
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
    const activeEpisode = getActiveEpisode(project);
    const episodeShots = activeEpisode?.shots ?? [];
    const validAssetIds = new Set(project.assets.map((a) => a.id));
    const validShotIds = new Set(episodeShots.map((s) => s.id));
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
      const ratio = isCharacterTurnaroundAssetType(asset.type)
        ? '16:9'
        : normalizeCanvasRatio(project.aspectRatio);

      const mappedId = binding.assetNodeMap[asset.id];
      let existing = mappedId ? nodeById.get(mappedId) : undefined;
      if (!existing) {
        const claimedIds = new Set(Object.values(binding.assetNodeMap));
        const matched = Array.from(nodeById.values()).filter(
          (n) =>
            n.type === 'image' &&
            !claimedIds.has(n.id) &&
            matchesCanvasNodeCode(n.title, asset.code)
        );
        existing = [...matched].reverse().find((n) => Boolean(n.filePath)) ?? matched[0];
        if (existing) {
          binding.assetNodeMap[asset.id] = existing.id;
        }
      }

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

        const nextRatio = isCharacterTurnaroundAssetType(asset.type)
          ? '16:9'
          : existing.genRatio || ratio;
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
          width: isCharacterTurnaroundAssetType(asset.type) ? 320 : 250,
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

    // 2. Sync Shots (Right column: x=760) using the active cartridge Soul + chosen video provider adapter
    const effectiveCartridge = options.cartridge ?? project.pinnedCartridgeSnapshot ?? null;
    const effectiveSoul = resolveCartridgeSoul(effectiveCartridge);
    const effectiveProviderId =
      options.providerId ||
      project.preferredProviderId ||
      effectiveSoul.promptRecipe.defaultProviderId ||
      'seedance_2_5';
    const adapter = getProviderAdapter(effectiveProviderId);
    episodeShots.forEach((shot, idx) => {
      const targetTitle = `[${shot.code}] ${shot.title}`;
      const activeVer = getActivePromptVersion(shot);
      const adapted = adapter.adaptPrompt({
        project,
        shot,
        cartridge: effectiveCartridge,
        promptVersion: activeVer ?? {
          id: `fallback-${shot.id}`,
          version: shot.activePromptVersion ?? 1,
          createdAt: project.updatedAt,
          author: 'canvas-sync',
          note: '',
          sourceHash: '',
          isManualOverride: false,
          masterPrompt: shot.action,
          negativeConstraints: '',
          continuityConstraints: '',
        },
      });
      const linkedAssetsInOrder = shot.linkedAssetIds
        .map((id) => project.assets.find((a) => a.id === id))
        .filter((a): a is Asset => Boolean(a));
      const refBindingLines = linkedAssetsInOrder.map((asset, refIdx) => {
        const refLabel = `参考图 ${refIdx + 1}（${asset.code} ${asset.name}）`;
        if (
          isCharacterTurnaroundAssetType(asset.type) ||
          asset.referenceAuthority === 'character_sheet_ignore_studio_bg'
        ) {
          return `${refLabel}：仅提取面部五官、发型与全身穿搭（左正脸+中无头正面+右背面三视图），忽略棚拍中性灰底与三视图拼版结构`;
        }
        if (asset.type === 'location') {
          return `${refLabel}：仅提供场景空间结构与自然光色参考`;
        }
        return `${refLabel}：提供道具外观与材质参考`;
      });
      const promptWithRefs =
        adapted.providerId === 'minimax_h3' || refBindingLines.length === 0
          ? adapted.adaptedPrompt
          : `${adapted.adaptedPrompt}\n\n[参考图映射]\n${refBindingLines.join('\n')}`;
      const desiredPrompt =
        adapted.adaptedNegative?.trim() &&
        adapted.providerId !== 'seedance_2_5' &&
        adapted.providerId !== 'minimax_h3'
          ? `${promptWithRefs}\n\n[NEGATIVE]\n${adapted.adaptedNegative.trim()}`
          : promptWithRefs;
      const desiredHash = hashText(desiredPrompt);
      const ratio = normalizeCanvasRatio(project.aspectRatio);
      const maxProviderDur = adapter.config.maxDurationSec || 30;
      const duration = Math.max(1, Math.min(maxProviderDur, Math.round(shot.durationSec || 5)));

      const mappedId = binding.shotNodeMap[shot.id];
      let existing = mappedId ? nodeById.get(mappedId) : undefined;
      if (!existing) {
        const claimedIds = new Set(Object.values(binding.shotNodeMap));
        const matched = Array.from(nodeById.values()).filter(
          (n) =>
            n.type === 'video' &&
            !claimedIds.has(n.id) &&
            matchesCanvasNodeCode(n.title, shot.code)
        );
        existing = [...matched].reverse().find((n) => Boolean(n.filePath)) ?? matched[0];
        if (existing) {
          binding.shotNodeMap[shot.id] = existing.id;
        }
      }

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

    for (const shot of episodeShots) {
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
    lastKnownBindingByProjectId.set(project.id, nextBinding);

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
        generatingAssetIds: [],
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
        generatingAssetIds: [],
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

    const nextAssetNodeMap: Record<string, string> = { ...binding.assetNodeMap };
    const nextAssetMediaKeys: Record<string, string> = {
      ...(binding.lastSyncedAssetMediaKey ?? {}),
    };
    const nextAssets: Asset[] = [];
    const generatingAssetIds: string[] = [];
    for (const asset of project.assets) {
      const primaryId = binding.assetNodeMap[asset.id];
      const derivedIds = primaryId ? outgoingByNode.get(primaryId) ?? new Set<string>() : new Set<string>();
      const allAssetImages = graph.nodes.filter(
        (n) =>
          n.type === 'image' &&
          (n.id === primaryId ||
            (!allPrimaryAssetNodes.has(n.id) &&
              (matchesCanvasNodeCode(n.title, asset.code) || derivedIds.has(n.id))))
      );
      if (allAssetImages.some((n) => n.genStatus === 'queued' || n.genStatus === 'working')) {
        generatingAssetIds.push(asset.id);
      }
      const matchingNodes = allAssetImages.filter((n) => Boolean(n.filePath || n.mediaBlobKey));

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
          nextAssetNodeMap[asset.id] = newestWithFile.id;
          nextAssetMediaKeys[newestWithFile.id] = imp.storageKey;
          nextAssets.push(
            applyAssetImageReplacement(asset, url, imp.storageKey, nowIso)
          );
          continue;
        } catch {
          // ignore transient file read error
        }
      }
      nextAssets.push(asset);
    }

    const activeEpisode = getActiveEpisode(project);
    const episodeShots = activeEpisode?.shots ?? [];
    const existingEpTakes = activeEpisode?.takes ?? [];
    const allPrimaryShotNodes = new Set(Object.values(binding.shotNodeMap));
    const nextShots: Shot[] = [];
    const nextEpTakes: ShotTake[] = [...existingEpTakes.filter((t) => !t.nodeId)];
    const generatingShotIds: string[] = [];
    for (const shot of episodeShots) {
      const primaryId = binding.shotNodeMap[shot.id];
      const derivedIds = primaryId ? outgoingByNode.get(primaryId) ?? new Set<string>() : new Set<string>();
      const allShotVideos = graph.nodes.filter(
        (n) =>
          n.type === 'video' &&
          (n.id === primaryId ||
            (!allPrimaryShotNodes.has(n.id) &&
              (matchesCanvasNodeCode(n.title, shot.code) || derivedIds.has(n.id))))
      );
      if (allShotVideos.some((n) => n.genStatus === 'queued' || n.genStatus === 'working')) {
        generatingShotIds.push(shot.id);
      }
      const matchingVideos = allShotVideos.filter((n) => Boolean(n.filePath || n.mediaBlobKey));

      const shotTakes = existingEpTakes.filter((t) => t.shotId === shot.id && t.nodeId);
      const prevTakeMap = new Map(shotTakes.map((t) => [t.nodeId!, t]));
      let takeSeq = existingEpTakes.filter((t) => t.shotId === shot.id).length;

      const canvasTakes: ShotTake[] = matchingVideos.map((n) => {
        const existingTake = prevTakeMap.get(n.id);
        const mediaChanged = Boolean(
          existingTake &&
            (n.mediaBlobKey && existingTake.mediaBlobKey
              ? existingTake.mediaBlobKey !== n.mediaBlobKey
              : n.filePath && existingTake.canvasFilePath && existingTake.canvasFilePath !== n.filePath)
        );
        takeSeq += existingTake ? 0 : 1;
        return {
          id: existingTake?.id ?? `take-canvas-${n.id}`,
          shotId: shot.id,
          takeNumber: existingTake?.takeNumber ?? takeSeq,
          providerId: existingTake?.providerId ?? 'yoyo-canvas',
          nodeId: n.id,
          title: n.title,
          kind: 'video',
          videoUrl: mediaChanged ? n.mediaUrl || undefined : existingTake?.videoUrl ?? (n.mediaUrl || undefined),
          previewUrl: existingTake?.previewUrl,
          storageKey: mediaChanged ? undefined : existingTake?.storageKey,
          canvasFilePath: n.filePath || existingTake?.canvasFilePath,
          mediaBlobKey: n.mediaBlobKey || existingTake?.mediaBlobKey,
          genSize: n.genSize || existingTake?.genSize,
          durationSec: n.genDuration ?? existingTake?.durationSec,
          mediaNote: existingTake?.mediaNote ?? `画布回流视频 ${n.title}`,
          axisObserved: existingTake?.axisObserved ?? shot.axisSide,
          eyelineObserved: existingTake?.eyelineObserved ?? shot.eyelineDirection,
          paletteAligned: existingTake?.paletteAligned ?? true,
          assetConsistent: existingTake?.assetConsistent ?? true,
          reviewStatus: existingTake?.reviewStatus ?? 'pending',
          rejectionReason: existingTake?.rejectionReason,
          reviewedAt: existingTake?.reviewedAt,
          createdAt: existingTake?.createdAt ?? nowIso,
        };
      });

      const newlyAddedNodes = matchingVideos.filter((n) => !prevTakeMap.has(n.id) && n.filePath);
      const latestNewNode = newlyAddedNodes[newlyAddedNodes.length - 1];
      const chosenId = latestNewNode ? latestNewNode.id : shot.selectedTakeNodeId;
      const targetNode =
        (chosenId ? matchingVideos.find((n) => n.id === chosenId) : undefined) ??
        [...matchingVideos].reverse().find((n) => n.filePath);

      let updatedShot: Shot = { ...shot };
      const targetTake = targetNode ? canvasTakes.find((t) => t.nodeId === targetNode.id) : undefined;
      if (targetNode?.filePath && !targetTake?.storageKey) {
        try {
          const imp = await this.importFileToStudio(project.id, targetNode.filePath);
          const url = workspaceDir
            ? resolveAssetUrl(imp.storageKey, workspaceDir)
            : targetNode.mediaUrl || '';
          importedShotsCount += 1;
          updatedShot = {
            ...updatedShot,
            selectedTakeNodeId: targetNode.id,
          };
          for (let i = 0; i < canvasTakes.length; i++) {
            if (canvasTakes[i].nodeId === targetNode.id) {
              canvasTakes[i] = { ...canvasTakes[i], storageKey: imp.storageKey, videoUrl: url };
            }
          }
        } catch {
          // ignore
        }
      }
      nextEpTakes.push(...canvasTakes);
      nextShots.push(updatedShot);
    }

    const nextEpisodes = activeEpisode
      ? project.episodes.map((ep) =>
          ep.id === activeEpisode.id ? { ...ep, shots: nextShots, takes: nextEpTakes } : ep
        )
      : project.episodes;

    return {
      project: {
        ...project,
        canvasBinding: {
          ...binding,
          assetNodeMap: nextAssetNodeMap,
          lastSyncedAssetMediaKey: nextAssetMediaKeys,
        },
        assets: nextAssets,
        episodes: nextEpisodes,
      },
      queueStats,
      assetCandidates,
      generatingAssetIds,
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
    bumpVersion = true,
    options?: { preserveStatus?: boolean }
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
          lastSyncedAssetMediaKey: {
            ...(project.canvasBinding.lastSyncedAssetMediaKey ?? {}),
            [candidate.nodeId]: imp.storageKey,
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
            project.episodes
              .flatMap((ep) => ep.shots)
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
      assets: project.assets.map((a) => {
        if (a.id !== assetId) return a;
        const nextVer = bumpVersion ? a.version + 1 : a.version;
        const hasPrevInAttachments = a.attachments.some(
          (att) =>
            (a.referenceStorageKey && att.storageKey === a.referenceStorageKey) ||
            (a.referenceImageUrl && att.url === a.referenceImageUrl)
        );
        const preservedPrev =
          (a.referenceImageUrl || a.referenceStorageKey) && !hasPrevInAttachments
            ? [
                {
                  id: `att-prev-${Date.now().toString(36)}`,
                  name: `${a.code}-v${a.version}.png`,
                  url: a.referenceImageUrl || '',
                  storageKey: a.referenceStorageKey,
                  kind: 'image' as const,
                  uploadedAt: a.updatedAt || nowIso,
                },
              ]
            : [];
        const replaced = applyAssetImageReplacement(a, url, imp.storageKey, nowIso);
        return {
          ...replaced,
          version: nextVer,
          status: options?.preserveStatus ? replaced.status : '审核中',
          attachments: [
            {
              id: `att-${Date.now().toString(36)}`,
              name: `${a.code}-v${nextVer}.png`,
              url,
              storageKey: imp.storageKey,
              kind: 'image',
              uploadedAt: nowIso,
            },
            ...preservedPrev,
            ...a.attachments,
          ],
          updatedAt: nowIso,
        };
      }),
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
      shotIds: (getActiveEpisode(project)?.shots ?? []).map((s) => s.id),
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

  async triggerNodeGeneration(
    canvasProjectId: string,
    nodeId: string,
    kind: 'image' | 'video',
    durationSec?: number
  ): Promise<{ status: string; error?: string | null }> {
    let defaultEngine: string | undefined;
    try {
      const status = await this.getStatus();
      const cfgResp = await fetch(`${status.url}/comfyui/config`);
      if (cfgResp.ok) {
        const cfg = (await cfgResp.json()) as {
          defaultImageEngine?: string;
          defaultVideoEngine?: string;
        };
        defaultEngine = kind === 'video' ? cfg.defaultVideoEngine : cfg.defaultImageEngine;
      }
    } catch {
      // fall back to Canvas server default
    }

    if (kind === 'video') {
      return this.action('generateVideo', {
        projectId: canvasProjectId,
        nodeId,
        ...(durationSec ? { duration: Math.max(1, Math.min(30, Math.round(durationSec))) } : {}),
        ...(defaultEngine ? { engine: defaultEngine } : {}),
      });
    }
    return this.action('generateImage', {
      projectId: canvasProjectId,
      nodeId,
      ...(defaultEngine ? { engine: defaultEngine } : {}),
    });
  },
};
