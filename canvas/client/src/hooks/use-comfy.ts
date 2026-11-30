import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

export type ComfyMediaConfig = {
  defaultImageEngine: "muse" | "gemini-web" | "agy" | "comfyui";
  defaultVideoEngine: "muse" | "comfyui";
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
};

async function fetchComfySnapshot(): Promise<ComfyStateSnapshot> {
  const [statusRes, configRes, wfRes] = await Promise.all([
    fetch("/comfyui/status"),
    fetch("/comfyui/config"),
    fetch("/comfyui/workflows"),
  ]);
  if (!statusRes.ok || !configRes.ok || !wfRes.ok) {
    throw new Error("获取 ComfyUI 状态失败");
  }
  const status = (await statusRes.json()) as ComfyStatus;
  const config = (await configRes.json()) as ComfyMediaConfig;
  const wfJson = (await wfRes.json()) as { workflows?: unknown[] };
  return {
    config,
    status,
    workflowCount: Array.isArray(wfJson.workflows) ? wfJson.workflows.length : 0,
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

  return {
    config,
    status,
    workflowCount,
    ready,
    isLocalMode,
    refresh,
    setLocalMode,
  };
}

export function buildNodeEngineOptions(params: {
  mode: "image" | "video" | "text" | "audio";
  comfyLocalMode: boolean;
  comfyReady: boolean;
  agyReady: boolean;
  agyShortModelName: string;
  geminiWebReady: boolean;
  effectiveEngine: "muse" | "agy" | "gemini-web" | "comfyui";
}): { value: string; label: string; disabled?: boolean }[] {
  const {
    mode,
    comfyLocalMode,
    comfyReady,
    agyReady,
    agyShortModelName,
    geminiWebReady,
    effectiveEngine,
  } = params;

  const labelFor = (eng: string): string => {
    if (eng === "comfyui") {
      return comfyLocalMode ? "本地生成 (ComfyUI · 默认)" : "本地生成 (ComfyUI)";
    }
    if (eng === "agy") {
      return mode === "image"
        ? `Nano Banana · AGY${!comfyLocalMode && !geminiWebReady && agyReady ? "（默认）" : ""}`
        : agyReady
          ? `${agyShortModelName} · AGY`
          : "AGY";
    }
    if (eng === "gemini-web") {
      return `Gemini 网页版 (Pro)${!comfyLocalMode && geminiWebReady ? "（默认）" : ""}`;
    }
    return mode === "image" && !comfyLocalMode && (agyReady || geminiWebReady)
      ? "Muse 桥"
      : "Muse 桥（默认）";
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

  if (mode === "video") {
    const opts: { value: string; label: string; disabled?: boolean }[] = [
      { value: "muse", label: "Muse 桥（默认）" },
    ];
    if (comfyReady || effectiveEngine === "comfyui") {
      opts.push({ value: "comfyui", label: labelFor("comfyui") });
    }
    return opts;
  }

  const opts: { value: string; label: string; disabled?: boolean }[] = [
    { value: "muse", label: labelFor("muse") },
    {
      value: "agy",
      label: `${labelFor("agy")}${!agyReady ? "（未就绪）" : ""}`,
      disabled: !agyReady,
    },
  ];
  if (mode === "image") {
    opts.push({
      value: "gemini-web",
      label: `Gemini 网页版 (Pro)${geminiWebReady ? "（默认）" : "（需登录）"}`,
      disabled: !geminiWebReady,
    });
    if (comfyReady || effectiveEngine === "comfyui") {
      opts.push({ value: "comfyui", label: labelFor("comfyui") });
    }
  }
  return opts;
}
