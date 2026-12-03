import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

export type LocalNodeEngine = "muse" | "comfyui";

export type ComfyMediaConfig = {
  defaultImageEngine: LocalNodeEngine;
  defaultVideoEngine: LocalNodeEngine;
  comfyuiUrl: string;
  comfyuiDir: string;
  comfyuiAutoLaunch: boolean;
  comfyuiActiveWorkflows: Record<string, string>;
};

export type ComfyStatus = {
  running: boolean;
  managedByUs: boolean;
  url: string;
  comfyDir: string;
  detectedDir?: string;
  vramTotalMb?: number;
  vramFreeMb?: number;
  freevideoActive: boolean;
  nodeCount: number;
  extraModelPaths: string[];
  message: string;
};

type ComfyStateSnapshot = {
  config: ComfyMediaConfig;
  status: ComfyStatus;
  workflowCount: number;
  nodeEngines: Record<string, LocalNodeEngine>;
};

async function fetchComfySnapshot(): Promise<ComfyStateSnapshot> {
  const [statusRes, configRes, wfRes, neRes] = await Promise.all([
    fetch("/comfyui/status"),
    fetch("/comfyui/config"),
    fetch("/comfyui/workflows"),
    fetch("/node-engines").catch(() => null),
  ]);
  if (!statusRes.ok || !configRes.ok || !wfRes.ok) {
    throw new Error("获取 ComfyUI 状态失败");
  }
  const status = (await statusRes.json()) as ComfyStatus;
  const config = (await configRes.json()) as ComfyMediaConfig;
  const wfJson = (await wfRes.json()) as { workflows?: unknown[] };
  const neJson = neRes && neRes.ok
    ? ((await neRes.json().catch(() => ({}))) as { nodeEngines?: Record<string, LocalNodeEngine> })
    : {};
  return {
    config,
    status,
    workflowCount: Array.isArray(wfJson.workflows) ? wfJson.workflows.length : 0,
    nodeEngines: neJson.nodeEngines ?? {},
  };
}

export function useComfyStatus() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["comfy-status"],
    queryFn: fetchComfySnapshot,
    staleTime: 10_000,
  });

  const snapshot = query.data ?? null;
  const config = snapshot?.config ?? null;
  const status = snapshot?.status ?? null;
  const workflowCount = snapshot?.workflowCount ?? 0;

  const ready =
    workflowCount > 0 &&
    (Boolean(status?.running) ||
      (Boolean(config?.comfyuiAutoLaunch) &&
        Boolean(status?.detectedDir || status?.comfyDir)));

  const isLocalMode =
    config?.defaultImageEngine === "comfyui" &&
    config?.defaultVideoEngine === "comfyui";

  const refresh = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ["comfy-status"] });
  }, [queryClient]);

  const setLocalMode = useCallback(
    async (local: boolean) => {
      const res = await fetch("/comfyui/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          defaultImageEngine: local ? "comfyui" : "muse",
          defaultVideoEngine: local ? "comfyui" : "muse",
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      const nextConfig = (await res.json()) as ComfyMediaConfig;
      queryClient.setQueryData<ComfyStateSnapshot | undefined>(
        ["comfy-status"],
        (prev) => (prev ? { ...prev, config: nextConfig } : prev),
      );
      await queryClient.invalidateQueries({ queryKey: ["comfy-status"] });
      return nextConfig;
    },
    [queryClient],
  );

  const nodeEngines = snapshot?.nodeEngines ?? {};

  const effectiveEngineFor = useCallback(
    (nodeId: string, defaultEngine: LocalNodeEngine = "muse"): LocalNodeEngine => {
      const explicit = nodeEngines[nodeId];
      if (explicit === "comfyui" || explicit === "muse") return explicit;
      return defaultEngine;
    },
    [nodeEngines],
  );

  const setNodeEngine = useCallback(
    async (nodeId: string, engine: LocalNodeEngine) => {
      queryClient.setQueryData<ComfyStateSnapshot | undefined>(
        ["comfy-status"],
        (prev) => (prev ? { ...prev, nodeEngines: { ...prev.nodeEngines, [nodeId]: engine } } : prev),
      );
      const res = await fetch("/node-engines", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nodeId, engine }),
      });
      if (!res.ok) {
        await queryClient.invalidateQueries({ queryKey: ["comfy-status"] });
      }
    },
    [queryClient],
  );

  return {
    config,
    status,
    workflowCount,
    ready,
    isLocalMode,
    nodeEngines,
    effectiveEngineFor,
    setNodeEngine,
    refresh,
    setLocalMode,
  };
}

export function buildNodeEngineOptions(params: {
  mode: "image" | "video" | "text" | "audio";
  comfyLocalMode: boolean;
  comfyReady: boolean;
  effectiveEngine: LocalNodeEngine;
}): { value: string; label: string; disabled?: boolean }[] {
  const { mode, comfyLocalMode, comfyReady, effectiveEngine } = params;

  const labelFor = (eng: LocalNodeEngine): string => {
    if (eng === "comfyui") {
      return comfyLocalMode ? "本地生成 (ComfyUI · 默认)" : "本地生成 (ComfyUI)";
    }
    return "Muse 桥（默认）";
  };

  if (comfyLocalMode && (mode === "image" || mode === "video")) {
    const opts: { value: string; label: string; disabled?: boolean }[] = [
      { value: "comfyui", label: labelFor("comfyui") },
    ];
    if (effectiveEngine !== "comfyui") {
      opts.unshift({ value: effectiveEngine, label: labelFor(effectiveEngine) });
    }
    return opts;
  }

  const opts: { value: string; label: string; disabled?: boolean }[] = [
    { value: "muse", label: "Muse 桥（默认）" },
  ];
  if ((mode === "image" || mode === "video") && (comfyReady || effectiveEngine === "comfyui")) {
    opts.push({ value: "comfyui", label: labelFor("comfyui") });
  }
  return opts;
}
