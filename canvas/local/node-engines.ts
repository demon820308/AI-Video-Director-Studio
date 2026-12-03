import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { LocalNodeEngine } from "@hatch/space-sdk";
import { DATA_DIR } from "./config";

const NODE_ENGINES_PATH = resolve(DATA_DIR, "node-engines.json");

export function loadNodeEngines(): Record<string, LocalNodeEngine> {
  try {
    if (existsSync(NODE_ENGINES_PATH)) {
      const raw = JSON.parse(readFileSync(NODE_ENGINES_PATH, "utf8")) as Record<string, unknown>;
      const out: Record<string, LocalNodeEngine> = {};
      for (const [k, v] of Object.entries(raw ?? {})) {
        if (v === "muse" || v === "comfyui") out[k] = v;
      }
      return out;
    }
  } catch {
    // ignore corrupt cache
  }
  return {};
}

function saveNodeEngines(map: Record<string, LocalNodeEngine>): void {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(NODE_ENGINES_PATH, JSON.stringify(map, null, 2));
}

export function getNodeEngine(
  nodeId: string,
  defaultEngine: LocalNodeEngine = "muse",
): LocalNodeEngine {
  return loadNodeEngines()[nodeId] ?? defaultEngine;
}

export function setNodeEngine(nodeId: string, engine: LocalNodeEngine): Record<string, LocalNodeEngine> {
  const map = loadNodeEngines();
  map[nodeId] = engine;
  saveNodeEngines(map);
  return map;
}

export function copyNodeEngine(fromNodeId: string, toNodeId: string): void {
  const map = loadNodeEngines();
  const engine = map[fromNodeId];
  if (engine) {
    map[toNodeId] = engine;
    saveNodeEngines(map);
  }
}

export async function handleNodeEngines(req: Request, url: URL): Promise<Response> {
  if (req.method === "GET" && url.pathname === "/node-engines") {
    return Response.json({ nodeEngines: loadNodeEngines() });
  }
  if (req.method === "POST" && url.pathname === "/node-engines") {
    const body = (await req.json().catch(() => null)) as
      | { nodeId?: string; engine?: string }
      | null;
    if (!body?.nodeId || (body.engine !== "muse" && body.engine !== "comfyui")) {
      return Response.json({ error: "无效的节点引擎参数" }, { status: 400 });
    }
    const nodeEngines = setNodeEngine(body.nodeId, body.engine);
    return Response.json({ ok: true, nodeEngines });
  }
  return Response.json({ error: "not_found" }, { status: 404 });
}
