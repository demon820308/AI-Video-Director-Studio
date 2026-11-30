// [yoyo-local] ComfyUI 多端连接与启停管理：
//   - 连接形态：本机 loopback、远程 HTTPS、原生 SSH 隧道（StrictHostKeyChecking=yes + 15s 自动恢复）
//   - 远端探测与启动：通过 SSH 探测 GPU/内存与 systemd --user 服务状态，支持一键拉起远端 Linux 服务
//   - 本机零配置探测：保留 Windows Portable / venv 自动扫盘探测与进程树安全生命周期管理

import { type ChildProcess, execFile as execFileCallback, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);

export type ConnectionTarget =
  | { kind: "ssh"; name: string; host: string; port: number; service?: string }
  | { kind: "url"; name: string; url: string };

export type ServiceState =
  | "unverified"
  | "connecting"
  | "starting"
  | "connected"
  | "service_unavailable"
  | "disconnected"
  | "recovering";

export type RemoteDeviceStatus = {
  connection: "connected" | "ssh_unavailable" | "unreachable";
  checkedAt: string;
  system: { name: string | null; platform: string | null; availableMemoryMiB: number | null };
  gpu: {
    state: "available" | "busy" | "unavailable";
    devices: Array<{
      id: string;
      name: string;
      totalMiB: number;
      usedMiB: number;
      freeMiB: number;
      utilization: number;
    }>;
    processes: Array<{ pid: number; name: string; usedMiB: number }>;
    processesKnown: boolean;
  };
  service: "running" | "stopped" | "starting" | "failed" | "unknown" | "unconfigured";
  startup: { allowed: boolean; reason: string | null };
  diagnostics: string[];
};

export type ConnectionProfileView = {
  id: string;
  target: ConnectionTarget;
  serviceState: ServiceState;
  device: RemoteDeviceStatus | null;
  error: string | null;
};

export type ComfyConnectionsSnapshot = {
  activeProfileId: string;
  name: string;
  address: string;
  kind: "ssh" | "url";
  state: ServiceState;
  error: string | null;
  profiles: ConnectionProfileView[];
};

class ConnectionFailure extends Error {
  constructor(
    message: string,
    readonly state: ServiceState,
  ) {
    super(message);
  }
}

type StoredProfile = { id: string; target: ConnectionTarget };
type Tunnel = { endpoint: string; close: () => Promise<void>; closed: Promise<void> };

export type RemoteExecute = (
  file: string,
  args: string[],
) => Promise<{ stdout: string; stderr: string }>;

const targetKey = (target: ConnectionTarget) =>
  target.kind === "ssh" ? `ssh:${target.host}:${target.port}` : `url:${target.url}`;

export function isLoopbackUrl(urlString: string): boolean {
  try {
    const url = new URL(urlString);
    return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

export function remoteServiceName(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9_.@-]+\.service$/.test(value) ||
    value.startsWith("-")
  ) {
    throw new Error("请填写服务器上已配置的 Linux 用户服务名（以 .service 结尾），不是启动命令");
  }
  return value;
}

export function parseConnectionTarget(input: unknown): ConnectionTarget {
  if (!input || typeof input !== "object") throw new Error("请填写生成服务地址");
  const value = input as Record<string, unknown>;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  if (name.length > 100) throw new Error("设备名称不能超过 100 个字");
  if (value.kind === "ssh") {
    const host = typeof value.host === "string" ? value.host.trim() : "";
    if (
      !host ||
      host.length > 255 ||
      host.startsWith("-") ||
      !/^[\p{L}\p{N}_.@:[\]%+-]+$/u.test(host)
    ) {
      throw new Error("请输入 IP、user@host 或已配置的 SSH 名称，不要填写命令");
    }
    const rawPort = value.port === undefined || value.port === null || value.port === "" ? 8188 : Number(value.port);
    if (!Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535) {
      throw new Error("ComfyUI 端口需要是 1–65535 的整数");
    }
    return {
      kind: "ssh",
      name: name || host,
      host,
      port: rawPort,
      ...(typeof value.service === "string" && value.service.trim()
        ? { service: remoteServiceName(value.service.trim()) }
        : {}),
    };
  }
  if (value.kind !== "url" || typeof value.url !== "string") throw new Error("连接方式无效");
  let url: URL;
  try {
    url = new URL(value.url.trim());
  } catch {
    throw new Error("服务地址格式无效，请输入完整的 http://127.0.0.1:8188 或 https://... 地址");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" && !(local && url.protocol === "http:"))
  ) {
    throw new Error("远程地址请使用 HTTPS，或选择 SSH 隧道；不要在地址中放置密码或查询参数");
  }
  return { kind: "url", name: name || (local ? "本机 ComfyUI" : url.host), url: url.href.replace(/\/+$/, "") };
}

export async function verifyComfy(
  endpoint: string,
  signal: AbortSignal,
): Promise<{ vramTotalMb?: number; vramFreeMb?: number }> {
  const probe = () => fetch(`${endpoint}/system_stats`, { signal, redirect: "error" });
  let response: Response;
  try {
    response = await probe();
  } catch (error) {
    const cause = error instanceof Error ? error.cause : undefined;
    const code = cause && typeof cause === "object" && "code" in cause ? cause.code : null;
    if (signal.aborted || (code !== "ECONNRESET" && code !== "UND_ERR_SOCKET")) throw error;
    response = await probe();
  }
  if (!response.ok) throw new Error(`ComfyUI 未响应（HTTP ${response.status}）`);
  const payload = (await response.json()) as {
    system?: unknown;
    devices?: Array<{ vram_total?: number; vram_free?: number }>;
  };
  if (!payload.system || !Array.isArray(payload.devices)) {
    throw new Error("此地址不是可识别的 ComfyUI 服务");
  }
  const dev = payload.devices[0];
  return {
    vramTotalMb: typeof dev?.vram_total === "number" ? Math.round(dev.vram_total / 1024 / 1024) : undefined,
    vramFreeMb: typeof dev?.vram_free === "number" ? Math.round(dev.vram_free / 1024 / 1024) : undefined,
  };
}

export async function openComfyTunnel(
  target: Extract<ConnectionTarget, { kind: "ssh" }>,
  signal: AbortSignal,
): Promise<Tunnel> {
  const port = await new Promise<number>((resolvePort, reject) => {
    const listener = createServer();
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => {
      const address = listener.address();
      listener.close((error) =>
        error ? reject(error) : resolvePort(typeof address === "object" && address ? address.port : 0),
      );
    });
  });
  signal.throwIfAborted();
  const endpoint = `http://127.0.0.1:${port}`;
  const child = spawn(
    "ssh",
    [
      "-N",
      "-v",
      "-n",
      "-o",
      "BatchMode=yes",
      "-o",
      "StrictHostKeyChecking=yes",
      "-o",
      "ControlMaster=no",
      "-o",
      "ControlPath=none",
      "-o",
      "ControlPersist=no",
      "-o",
      "ForkAfterAuthentication=no",
      "-o",
      "ExitOnForwardFailure=yes",
      "-o",
      "ConnectTimeout=10",
      "-o",
      "ServerAliveInterval=15",
      "-o",
      "ServerAliveCountMax=3",
      "-L",
      `127.0.0.1:${port}:127.0.0.1:${target.port}`,
      target.host,
    ],
    { stdio: ["ignore", "ignore", "pipe"], windowsHide: true },
  );
  let failure = "";
  let listening = false;
  let exited = false;
  child.stderr.on("data", (data: Buffer) => {
    failure = (failure + data.toString()).slice(-4096);
    if (failure.includes(`Local forwarding listening on 127.0.0.1 port ${port}`)) listening = true;
  });
  const closed = new Promise<void>((resolveClosed) => {
    const done = () => {
      exited = true;
      resolveClosed();
    };
    child.once("error", (error) => {
      failure = error.message;
      done();
    });
    child.once("close", done);
  });
  const close = async () => {
    if (exited) return;
    child.kill("SIGTERM");
    const timer = setTimeout(() => {
      if (!exited) child.kill("SIGKILL");
    }, 2000);
    timer.unref();
    await closed;
    clearTimeout(timer);
  };
  const abort = () => {
    void close();
  };
  signal.addEventListener("abort", abort, { once: true });
  void closed.then(() => signal.removeEventListener("abort", abort));
  try {
    const deadline = Date.now() + 20_000;
    while (!exited && Date.now() < deadline) {
      signal.throwIfAborted();
      try {
        if (!listening) throw new Error("SSH 尚未建立本地转发");
        await verifyComfy(endpoint, AbortSignal.any([signal, AbortSignal.timeout(1000)]));
        if (exited) break;
        return { endpoint, close, closed };
      } catch {
        signal.throwIfAborted();
      }
      await delay(150, undefined, { signal });
    }
    if (/host key verification|identification has changed/i.test(failure)) {
      throw new Error("SSH 设备身份未获信任或发生变化。请先在终端核实服务器指纹（known_hosts）；不会跳过安全检查。");
    }
    if (/permission denied|authentication failed/i.test(failure)) {
      throw new Error("SSH 身份验证失败，请检查用户名和系统 SSH 密钥（BatchMode 免密配置）。");
    }
    if (/ENOENT/i.test(failure)) {
      throw new Error("未找到系统 SSH 客户端；Windows 请安装 OpenSSH 客户端。");
    }
    if (listening && /connect failed: Connection refused/i.test(failure)) {
      throw new ConnectionFailure(
        "SSH 设备可达，但 ComfyUI 服务未就绪。可以启动已配置的服务，或检查服务端口。",
        "service_unavailable",
      );
    }
    throw new Error(
      `无法连接 ${target.host} 的 ComfyUI（端口 ${target.port}）。请确认 SSH 可用且服务器已启动 ComfyUI。`,
    );
  } catch (error) {
    await close();
    throw error;
  }
}

// ---------- Remote SSH Inspection & systemd Service Control ----------

export const runRemoteCommand: RemoteExecute = async (file, args) => {
  const result = await execFile(file, args, {
    timeout: 12_000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  return { stdout: result.stdout, stderr: result.stderr };
};

export function sshExecutor(host: string, run: RemoteExecute = runRemoteCommand): RemoteExecute {
  if (!host || host.startsWith("-") || !/^[\p{L}\p{N}_.@:[\]%+-]+$/u.test(host)) {
    throw new Error("SSH 设备地址无效");
  }
  return (file, args) =>
    run("ssh", [
      "-n",
      "-o",
      "BatchMode=yes",
      "-o",
      "StrictHostKeyChecking=yes",
      "-o",
      "ConnectTimeout=8",
      host,
      [file, ...args].map((part) => `'${part.replaceAll("'", "'\\''")}'`).join(" "),
    ]);
}

function parseGpuRows(output: string): RemoteDeviceStatus["gpu"]["devices"] {
  return output
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(",").map((part) => part.trim());
      const [totalMiB, usedMiB, freeMiB, utilization] = parts.slice(-4).map(Number);
      const id = parts[0] ?? "";
      const name = parts.slice(1, -4).join(", ");
      if (
        !name ||
        !id ||
        parts.slice(-4).some((value) => !value) ||
        [totalMiB, usedMiB, freeMiB, utilization].some(
          (value) => value === undefined || !Number.isFinite(value) || value < 0,
        ) ||
        !totalMiB ||
        (utilization ?? 101) > 100 ||
        (freeMiB ?? Infinity) > totalMiB ||
        (usedMiB ?? Infinity) > totalMiB
      ) {
        throw new Error("GPU 指标格式无法识别");
      }
      return {
        id,
        name,
        totalMiB,
        usedMiB: usedMiB as number,
        freeMiB: freeMiB as number,
        utilization: utilization as number,
      };
    });
}

function startupDecision(status: RemoteDeviceStatus): RemoteDeviceStatus["startup"] {
  const reason =
    status.connection !== "connected"
      ? "先连接设备"
      : status.service === "unconfigured"
        ? "尚未配置启动服务名"
        : status.system.platform !== "Linux"
          ? "仅支持远端 Linux systemd --user 启动"
          : status.service !== "stopped"
            ? status.service === "running"
              ? "服务已经运行"
              : status.service === "starting"
                ? "服务正在启动"
                : "服务状态待确认"
            : status.gpu.state === "unavailable"
              ? "GPU 状态读取失败"
              : status.gpu.devices.length !== 1
                ? "多 GPU 启动尚需指定设备"
                : status.gpu.state === "busy"
                  ? "GPU 资源不足，稍后重试"
                  : status.system.availableMemoryMiB === null
                    ? "内存状态读取失败"
                    : status.system.availableMemoryMiB < 6144
                      ? "可用内存不足"
                      : null;
  return { allowed: reason === null, reason };
}

export async function inspectRemoteDevice(
  host: string,
  service?: string,
  run?: RemoteExecute,
): Promise<RemoteDeviceStatus> {
  const remote = sshExecutor(host, run);
  const status: RemoteDeviceStatus = {
    connection: "connected",
    checkedAt: new Date().toISOString(),
    system: { name: null, platform: null, availableMemoryMiB: null },
    gpu: { state: "unavailable", devices: [], processes: [], processesKnown: false },
    service: service ? "unknown" : "unconfigured",
    startup: { allowed: false, reason: null },
    diagnostics: [],
  };
  try {
    await remote("echo", ["yoyo-device-probe"]);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "SSH 检查失败";
    status.connection =
      /permission denied|host key|identification has changed|authentication|connection refused|ENOENT/i.test(
        detail,
      )
        ? "ssh_unavailable"
        : "unreachable";
    status.diagnostics.push(detail);
    status.startup = startupDecision(status);
    return status;
  }
  const read = async (file: string, args: string[]) => {
    try {
      return (await remote(file, args)).stdout.trim();
    } catch (error) {
      status.diagnostics.push(error instanceof Error ? error.message : `${file} 读取失败`);
      return null;
    }
  };
  const [name, platform, memory, gpu, processes, serviceState] = await Promise.all([
    read("hostname", []),
    read("uname", ["-s"]),
    read("cat", ["/proc/meminfo"]),
    read("nvidia-smi", [
      "--query-gpu=uuid,name,memory.total,memory.used,memory.free,utilization.gpu",
      "--format=csv,noheader,nounits",
    ]),
    read("nvidia-smi", [
      "--query-compute-apps=pid,process_name,used_memory",
      "--format=csv,noheader,nounits",
    ]),
    service && /^[A-Za-z0-9_.@-]+\.service$/.test(service) && !service.startsWith("-")
      ? read("systemctl", [
          "--user",
          "show",
          service,
          "--property=LoadState,ActiveState,SubState",
          "--no-pager",
        ])
      : Promise.resolve(null),
  ]);
  status.system.name = name;
  status.system.platform = platform;
  const available = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(memory ?? "");
  status.system.availableMemoryMiB = available ? Number(available[1]) / 1024 : null;
  if (gpu !== null) {
    try {
      status.gpu.devices = parseGpuRows(gpu);
      status.gpu.state = status.gpu.devices.some(
        (device) => device.freeMiB < 4096 || device.utilization > 85,
      )
        ? "busy"
        : "available";
    } catch (error) {
      status.diagnostics.push(error instanceof Error ? error.message : "GPU 状态读取失败");
    }
  }
  if (processes !== null) {
    status.gpu.processesKnown = true;
    for (const row of processes.split(/\r?\n/).filter(Boolean)) {
      const parts = row.split(",").map((value) => value.trim());
      const pid = Number(parts[0]);
      const usedMiB = Number(parts.at(-1));
      if (parts.length < 3 || !Number.isFinite(pid) || !Number.isFinite(usedMiB)) {
        status.gpu.processesKnown = false;
        continue;
      }
      const existing = status.gpu.processes.find((process) => process.pid === pid);
      if (existing) existing.usedMiB += usedMiB;
      else status.gpu.processes.push({ pid, name: parts.slice(1, -1).join(", "), usedMiB });
    }
  }
  if (serviceState?.includes("LoadState=loaded")) {
    const active = /^ActiveState=(.+)$/m.exec(serviceState)?.[1];
    status.service =
      active === "inactive"
        ? "stopped"
        : active === "active"
          ? "running"
          : active === "activating"
            ? "starting"
            : active === "failed"
              ? "failed"
              : "unknown";
  }
  status.startup = startupDecision(status);
  status.checkedAt = new Date().toISOString();
  return status;
}

export async function startRemoteComfy<T>(
  host: string,
  serviceInput: unknown,
  connect: () => Promise<T>,
  run: RemoteExecute = runRemoteCommand,
): Promise<T> {
  const service = remoteServiceName(serviceInput);
  const remote = sshExecutor(host, run);
  const loaded = (await remote("systemctl", ["--user", "show", service, "--property=LoadState", "--no-pager"])).stdout;
  if (!loaded.includes("LoadState=loaded")) {
    throw new Error(`远端服务 ${service} 未找到或未加载`);
  }
  const device = await inspectRemoteDevice(host, service, run);
  if (!device.startup.allowed) throw new Error(device.startup.reason ?? "暂时不能启动服务");
  await remote("systemctl", ["--user", "start", service]);
  try {
    return await connect();
  } catch (error) {
    await remote("systemctl", ["--user", "stop", service]).catch(() => {});
    throw error;
  }
}

// ---------- Local Auto-Discovery & Managed Process Lifecycle ----------

export function resolveComfyLaunchPaths(
  dir: string,
): { python: string; mainPy: string; cwd: string; isPortable: boolean } | null {
  const root = dir.trim();
  if (!root || !existsSync(root)) return null;
  for (const base of [root, join(root, "ComfyUI")]) {
    const embeddedPy = join(base, "python_embeded", "python.exe");
    const portableMain = join(base, "ComfyUI", "main.py");
    if (existsSync(embeddedPy) && existsSync(portableMain)) {
      return { python: embeddedPy, mainPy: portableMain, cwd: base, isPortable: true };
    }
  }
  const directMain = join(root, "main.py");
  if (existsSync(directMain)) {
    const pyCandidates = [
      join(root, "venv", "Scripts", "python.exe"),
      join(root, ".venv", "Scripts", "python.exe"),
      join(root, "venv", "bin", "python"),
      join(root, ".venv", "bin", "python"),
    ];
    const py = pyCandidates.find((p) => existsSync(p)) ?? "python";
    return { python: py, mainPy: directMain, cwd: root, isPortable: false };
  }
  return null;
}

export function discoverComfyDir(configured: string): string | undefined {
  if (configured.trim() && resolveComfyLaunchPaths(configured)) {
    return configured.trim();
  }
  const candidates: string[] = [];
  const envDir = process.env.COMFYUI_DIR?.trim();
  if (envDir) candidates.push(envDir);
  const home = homedir();
  if (home) {
    candidates.push(
      join(home, "Desktop", "ComfyUI_windows_portable"),
      join(home, "ComfyUI_windows_portable"),
      join(home, "ComfyUI"),
    );
  }
  for (const drive of ["C", "D", "E", "G", "K"]) {
    candidates.push(
      `${drive}:\\ComfyUI_windows_portable`,
      `${drive}:\\ComfyUI\\ComfyUI`,
      `${drive}:\\ComfyUI`,
    );
  }
  return candidates.find((c) => resolveComfyLaunchPaths(c) !== null);
}

export function readExtraModelPaths(dir?: string): string[] {
  if (!dir) return [];
  const yamlPath = existsSync(join(dir, "ComfyUI", "extra_model_paths.yaml"))
    ? join(dir, "ComfyUI", "extra_model_paths.yaml")
    : join(dir, "extra_model_paths.yaml");
  if (!existsSync(yamlPath)) return [];
  try {
    const raw = readFileSync(yamlPath, "utf8");
    const paths: string[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*base_path\s*:\s*(.+)$/);
      if (m?.[1]) paths.push(m[1].trim().replace(/^["']|["']$/g, ""));
    }
    return paths;
  } catch {
    return [];
  }
}

export class LocalComfyProcessManager {
  private ownedChild: ChildProcess | null = null;
  private ownedPid: number | null = null;

  get isManagedRunning(): boolean {
    return (
      this.ownedChild !== null &&
      this.ownedChild.exitCode === null &&
      this.ownedChild.signalCode === null
    );
  }

  async start(configuredDir: string, localUrl: string): Promise<void> {
    if (this.isManagedRunning) return;
    const dir = discoverComfyDir(configuredDir);
    if (!dir) {
      throw new Error("未检测到 ComfyUI 目录，请先填写 ComfyUI 根目录（支持 Portable 便携版或标准目录）");
    }
    const launch = resolveComfyLaunchPaths(dir);
    if (!launch) {
      throw new Error(`目录 ${dir} 下未找到 main.py`);
    }
    let port = "8188";
    try {
      port = new URL(localUrl).port || "8188";
    } catch {
      port = "8188";
    }
    const launchArgs: string[] = [];
    if (launch.isPortable) launchArgs.push("-s");
    launchArgs.push(launch.mainPy);
    if (launch.isPortable) launchArgs.push("--windows-standalone-build");
    launchArgs.push("--listen", "127.0.0.1", "--port", port);

    const child = spawn(launch.python, launchArgs, {
      cwd: launch.cwd,
      detached: process.platform !== "win32",
      stdio: "ignore",
      windowsHide: true,
    });
    child.once("error", () => {});
    if (!child.pid) throw new Error("本地 ComfyUI 启动未返回进程 PID");
    this.ownedChild = child;
    this.ownedPid = child.pid;
    const clearIfSame = () => {
      if (this.ownedChild === child) {
        this.ownedChild = null;
        this.ownedPid = null;
      }
    };
    child.once("exit", clearIfSame);
    child.once("error", clearIfSame);
    child.unref();

    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      if (!this.isManagedRunning) {
        throw new Error("本地 ComfyUI 启动进程意外退出，请检查 ComfyUI 控制台环境与依赖");
      }
      try {
        await verifyComfy(localUrl, AbortSignal.timeout(2000));
        return;
      } catch {
        // still booting
      }
      await delay(800);
    }
    throw new Error("等待 ComfyUI 启动超时（45s），请检查本机环境或显卡驱动");
  }

  async stop(): Promise<void> {
    const pid = this.ownedPid;
    const child = this.ownedChild;
    if (!pid || !child || child.exitCode !== null || child.signalCode !== null) {
      this.ownedChild = null;
      this.ownedPid = null;
      return;
    }
    this.ownedChild = null;
    this.ownedPid = null;
    if (process.platform === "win32") {
      await execFile("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
        timeout: 8000,
        windowsHide: true,
      }).catch(() => {});
      return;
    }
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // already dead
      }
    }
  }
}

// ---------- ComfyConnectionManager ----------

export class ComfyConnectionManager {
  private profiles: StoredProfile[] = [];
  private activeProfileId = "local";
  private readonly tunnels = new Map<string, Tunnel>();
  private readonly errors = new Map<string, string>();
  private readonly states = new Map<string, ServiceState>();
  private readonly devices = new Map<string, RemoteDeviceStatus>();
  private readonly inspections = new Map<string, Promise<void>>();
  private readonly connecting = new Set<string>();
  private readonly lifetime = new AbortController();
  private restoring: Promise<void> | null = null;
  private restoreAbort: AbortController | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private editing = false;
  private mutationTail: Promise<unknown> = Promise.resolve();
  private readonly path: string;

  constructor(
    cfgDir: string,
    private readonly getDefaultLocalUrl: () => string,
    private readonly isBusy: () => boolean,
    private readonly runtime: {
      openTunnel: typeof openComfyTunnel;
      verify: typeof verifyComfy;
      inspectDevice: typeof inspectRemoteDevice;
    } = {
      openTunnel: openComfyTunnel,
      verify: verifyComfy,
      inspectDevice: inspectRemoteDevice,
    },
  ) {
    this.path = resolve(cfgDir, "comfy-connections.json");
    this.loadFromDisk();
  }

  private loadFromDisk() {
    try {
      if (existsSync(this.path)) {
        const payload = JSON.parse(readFileSync(this.path, "utf8")) as {
          version?: number;
          activeProfileId?: string;
          profiles?: Array<{ id?: string; target?: unknown }>;
        };
        if (payload.version === 1 && Array.isArray(payload.profiles)) {
          this.profiles = payload.profiles
            .filter((item) => typeof item.id === "string" && item.id.trim())
            .map((item) => ({
              id: item.id!,
              target: parseConnectionTarget(item.target),
            }));
          if (
            typeof payload.activeProfileId === "string" &&
            this.profiles.some((p) => p.id === payload.activeProfileId)
          ) {
            this.activeProfileId = payload.activeProfileId;
          }
        }
      }
    } catch {
      // Keep default fallback when stored file is unreadable.
    }
    this.ensureDefaultLocalProfile();
  }

  private ensureDefaultLocalProfile() {
    if (this.profiles.length === 0) {
      this.profiles.push({
        id: "local",
        target: parseConnectionTarget({
          kind: "url",
          name: "本机 ComfyUI",
          url: this.getDefaultLocalUrl(),
        }),
      });
      this.activeProfileId = "local";
    } else if (!this.profiles.some((p) => p.id === this.activeProfileId)) {
      this.activeProfileId = this.profiles[0]!.id;
    }
  }

  private async persist() {
    mkdirSync(dirname(this.path), { recursive: true });
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.${randomUUID()}.tmp`;
    await writeFile(
      tmp,
      JSON.stringify({ version: 1, activeProfileId: this.activeProfileId, profiles: this.profiles }, null, 2),
      { mode: 0o600 },
    );
    await rename(tmp, this.path);
  }

  syncLocalUrl(rawUrl: string) {
    try {
      const parsed = parseConnectionTarget({ kind: "url", name: "本机 ComfyUI", url: rawUrl });
      const localProf = this.profiles.find((p) => p.id === "local");
      if (localProf) {
        localProf.target = parsed;
      } else {
        this.profiles.unshift({ id: "local", target: parsed });
      }
      if (this.activeProfileId === "local") {
        this.errors.delete("local");
      }
      void this.persist().catch(() => {});
    } catch {
      // ignore invalid legacy URL patch during partial edits
    }
  }

  activeProfile(): StoredProfile {
    this.ensureDefaultLocalProfile();
    return (
      this.profiles.find((p) => p.id === this.activeProfileId) ??
      this.profiles[0]!
    );
  }

  /** Returns the usable HTTP endpoint (tunnel endpoint for SSH, or direct URL). */
  effectiveEndpoint(): string | null {
    const active = this.activeProfile();
    if (active.target.kind === "url") return active.target.url;
    return this.tunnels.get(active.id)?.endpoint ?? null;
  }

  isLocalLoopbackActive(): boolean {
    const active = this.activeProfile();
    return active.target.kind === "url" && isLoopbackUrl(active.target.url);
  }

  snapshot(): ComfyConnectionsSnapshot {
    const active = this.activeProfile();
    return {
      activeProfileId: active.id,
      name: active.target.name,
      address:
        active.target.kind === "ssh"
          ? `${active.target.host}:${active.target.port}`
          : active.target.url,
      kind: active.target.kind,
      state: this.states.get(active.id) ?? "unverified",
      error: this.errors.get(active.id) ?? null,
      profiles: this.profiles.map((item) => ({
        id: item.id,
        target: item.target,
        serviceState: this.states.get(item.id) ?? "unverified",
        device: this.devices.get(item.id) ?? null,
        error: this.errors.get(item.id) ?? null,
      })),
    };
  }

  async inspectSelectedDevice() {
    const active = this.activeProfile();
    if (active.target.kind === "ssh") {
      await this.inspectDevice(active);
    }
  }

  private async inspectDevice(profile: StoredProfile, force = false) {
    if (profile.target.kind !== "ssh") return;
    const pending = this.inspections.get(profile.id);
    if (pending) return pending;
    const prior = this.devices.get(profile.id);
    if (!force && prior && Date.now() - Date.parse(prior.checkedAt) < 10_000) return;
    const target = profile.target;
    const inspection = this.runtime
      .inspectDevice(target.host, target.service)
      .then((device) => {
        if (this.lifetime.signal.aborted) return;
        const current = this.profiles.find((p) => p.id === profile.id);
        if (!current || current.target !== target) return;
        this.devices.set(profile.id, device);
      })
      .finally(() => this.inspections.delete(profile.id));
    this.inspections.set(profile.id, inspection);
    await inspection;
  }

  private installTunnel(profile: StoredProfile, tunnel: Tunnel) {
    this.tunnels.set(profile.id, tunnel);
    this.errors.delete(profile.id);
    this.states.set(profile.id, "connected");
    void tunnel.closed.then(() => {
      if (this.tunnels.get(profile.id) !== tunnel) return;
      this.tunnels.delete(profile.id);
      this.errors.set(profile.id, "SSH 隧道已断开，正在等待恢复");
      this.states.set(profile.id, "disconnected");
    });
  }

  private assertDistinctTarget(target: ConnectionTarget, ignoreId?: string) {
    if (target.kind !== "ssh") return;
    const conflict = this.profiles.find((item) => {
      if (item.id === ignoreId || item.target.kind !== "ssh") return false;
      return (
        item.target.host === target.host &&
        item.target.port !== target.port &&
        !(item.target.service && target.service && item.target.service !== target.service)
      );
    });
    if (conflict) {
      throw new Error(
        `此 SSH 设备已保存为“${conflict.target.name}”。请编辑原设备的服务端口；同机独立服务需配置不同的服务名。`,
      );
    }
  }

  async mutate<T>(fn: () => Promise<T>): Promise<T> {
    this.editing = true;
    this.restoreAbort?.abort();
    const run = this.mutationTail.then(fn, fn);
    this.mutationTail = run.then(
      () => undefined,
      () => undefined,
    );
    try {
      return await run;
    } finally {
      this.editing = false;
    }
  }

  assertIdle() {
    if (this.isBusy()) {
      throw new Error("仍有 ComfyUI 生成任务正在进行中，请等待完成或取消后再切换设备。");
    }
  }

  isCurrentTarget(input: unknown): boolean {
    const active = this.activeProfile();
    if (input && typeof input === "object" && "profileId" in input) {
      return (input as { profileId?: unknown }).profileId === active.id;
    }
    const target = parseConnectionTarget(input);
    return targetKey(active.target) === targetKey(target);
  }

  recordFailure(profileId: string, error: unknown) {
    this.errors.set(profileId, error instanceof Error ? error.message : "连接未完成");
    this.states.set(profileId, error instanceof ConnectionFailure ? error.state : "disconnected");
  }

  async releaseInactive() {
    for (const [id, tunnel] of [...this.tunnels]) {
      if (id === this.activeProfileId) continue;
      this.tunnels.delete(id);
      await tunnel.close();
    }
  }

  async configure(input: unknown): Promise<StoredProfile> {
    const target = parseConnectionTarget(input);
    this.assertDistinctTarget(target);
    let profile = this.profiles.find((item) => targetKey(item.target) === targetKey(target));
    if (!profile && target.kind === "url") {
      const owned = [...this.tunnels].find(([, tunnel]) => tunnel.endpoint === target.url);
      if (owned) profile = this.profiles.find((item) => item.id === owned[0]);
    }
    if (!profile) {
      profile = {
        id: target.kind === "url" && isLoopbackUrl(target.url) && !this.profiles.some((p) => p.id === "local")
          ? "local"
          : `conn-${randomUUID().slice(0, 8)}`,
        target,
      };
      this.profiles.push(profile);
    } else {
      profile.target = target;
    }
    this.activeProfileId = profile.id;
    await this.persist();
    await this.releaseInactive();
    return profile;
  }

  async connect(input: unknown): Promise<ComfyConnectionsSnapshot> {
    return this.mutate(async () => {
      if (input && typeof input === "object" && "profileId" in input && typeof (input as { profileId?: unknown }).profileId === "string") {
        const pid = (input as { profileId: string }).profileId;
        const found = this.profiles.find((p) => p.id === pid);
        if (!found) throw new Error("未找到指定的连接配置");
        if (pid !== this.activeProfileId) this.assertIdle();
        return this.connectInternal(found.target, found);
      }
      if (!this.isCurrentTarget(input)) this.assertIdle();
      const target = parseConnectionTarget(input);
      this.assertDistinctTarget(target);
      if (target.kind === "url") {
        const owned = [...this.tunnels].find(([, tunnel]) => tunnel.endpoint === target.url);
        const ownedProf = owned && this.profiles.find((item) => item.id === owned[0]);
        if (ownedProf) return this.connectInternal(ownedProf.target, ownedProf);
      }
      const existing = this.profiles.find((item) => targetKey(item.target) === targetKey(target));
      return this.connectInternal(target, existing);
    });
  }

  private async connectInternal(
    target: ConnectionTarget,
    existing?: StoredProfile,
  ): Promise<ComfyConnectionsSnapshot> {
    if (existing) {
      await this.inspectDevice(existing);
      const device = this.devices.get(existing.id);
      if (device && device.connection !== "connected") {
        throw new Error(device.connection === "ssh_unavailable" ? "SSH 连接不可用" : "设备暂时无法连接");
      }
      if (this.connecting.has(existing.id)) {
        throw new Error("此连接正在恢复，请稍候重试");
      }
      const existingTunnel = this.tunnels.get(existing.id);
      if (existingTunnel) {
        try {
          await this.runtime.verify(
            existingTunnel.endpoint,
            AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(5000)]),
          );
        } catch (error) {
          this.recordFailure(existing.id, error);
          throw error;
        }
        existing.target = target;
        this.activeProfileId = existing.id;
        await this.persist();
        await this.releaseInactive();
        this.states.set(existing.id, "connected");
        this.errors.delete(existing.id);
        return this.snapshot();
      }
      this.connecting.add(existing.id);
      this.states.set(existing.id, "connecting");
    }

    let connectingId = existing?.id;
    const tunnel =
      target.kind === "ssh"
        ? await this.runtime.openTunnel(target, this.lifetime.signal).catch((error: unknown) => {
            if (existing) {
              this.connecting.delete(existing.id);
              this.recordFailure(existing.id, error);
            }
            throw error;
          })
        : null;

    try {
      if (target.kind === "url") {
        await this.runtime.verify(
          target.url,
          AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(5000)]),
        );
      }
      const profile: StoredProfile = existing ?? {
        id: `conn-${randomUUID().slice(0, 8)}`,
        target,
      };
      connectingId = profile.id;
      this.connecting.add(profile.id);
      if (!existing) {
        this.profiles.push(profile);
      } else {
        existing.target = target;
      }
      this.activeProfileId = profile.id;
      await this.persist();
      if (tunnel) this.installTunnel(profile, tunnel);
      await this.releaseInactive();
      this.errors.delete(profile.id);
      this.states.set(profile.id, "connected");
      return this.snapshot();
    } catch (error) {
      await tunnel?.close();
      if (existing) this.recordFailure(existing.id, error);
      throw error;
    } finally {
      if (connectingId) this.connecting.delete(connectingId);
    }
  }

  async configureAndBestEffortConnect(input: unknown): Promise<ComfyConnectionsSnapshot> {
    return this.mutate(async () => {
      if (!this.isCurrentTarget(input)) this.assertIdle();
      const profile = await this.configure(input);
      try {
        await this.connectInternal(profile.target, profile);
      } catch (error) {
        this.recordFailure(profile.id, error);
      }
      return this.snapshot();
    });
  }

  async startRemoteService(input: unknown): Promise<ComfyConnectionsSnapshot> {
    return this.mutate(async () => {
      const target = parseConnectionTarget(input);
      if (target.kind !== "ssh" || !target.service) throw new Error("请先配置远程启动服务名（*.service）");
      if (!this.isCurrentTarget(target)) this.assertIdle();
      const profile = await this.configure(target);
      await this.inspectDevice(profile, true);
      const device = this.devices.get(profile.id);
      if (device && !device.startup.allowed) {
        throw new Error(device.startup.reason ?? "暂时不能启动服务");
      }
      this.states.set(profile.id, "starting");
      try {
        return await startRemoteComfy(target.host, target.service, () =>
          this.connectInternal(target, profile),
        );
      } catch (error) {
        this.recordFailure(profile.id, error);
        throw error;
      }
    });
  }

  async edit(profileId: string, input: unknown): Promise<ComfyConnectionsSnapshot> {
    return this.mutate(async () => {
      const existing = this.profiles.find((p) => p.id === profileId);
      if (!existing) throw new Error("未找到指定的设备");
      const target = parseConnectionTarget(input);
      this.assertDistinctTarget(target, profileId);
      if (profileId === this.activeProfileId && targetKey(existing.target) !== targetKey(target)) {
        this.assertIdle();
      }
      const changedEndpoint = targetKey(existing.target) !== targetKey(target);
      existing.target = target;
      await this.persist();
      if (changedEndpoint) {
        const tunnel = this.tunnels.get(profileId);
        if (tunnel) {
          this.tunnels.delete(profileId);
          await tunnel.close();
        }
        this.devices.delete(profileId);
        this.errors.delete(profileId);
        this.states.set(profileId, "unverified");
      }
      return this.snapshot();
    });
  }

  async remove(profileId: string): Promise<ComfyConnectionsSnapshot> {
    return this.mutate(async () => {
      if (profileId === "local") {
        throw new Error("默认本机配置不可删除，可编辑其地址");
      }
      const existing = this.profiles.find((p) => p.id === profileId);
      if (!existing) throw new Error("未找到指定的设备");
      if (profileId === this.activeProfileId) {
        this.assertIdle();
      }
      const tunnel = this.tunnels.get(profileId);
      if (tunnel) {
        this.tunnels.delete(profileId);
        await tunnel.close();
      }
      this.profiles = this.profiles.filter((p) => p.id !== profileId);
      this.devices.delete(profileId);
      this.errors.delete(profileId);
      this.states.delete(profileId);
      if (this.activeProfileId === profileId) {
        this.ensureDefaultLocalProfile();
      }
      await this.persist();
      return this.snapshot();
    });
  }

  /** Ensures active endpoint is reachable (re-opening SSH tunnel if needed). */
  async ensureActiveEndpoint(): Promise<string> {
    const active = this.activeProfile();
    if (active.target.kind === "url") return active.target.url;
    const existing = this.tunnels.get(active.id);
    if (existing) return existing.endpoint;
    await this.connect({ profileId: active.id });
    const endpoint = this.tunnels.get(active.id)?.endpoint;
    if (!endpoint) throw new Error("SSH 隧道未建立，无法连接远程 ComfyUI");
    return endpoint;
  }

  markConnected(profileId: string) {
    this.errors.delete(profileId);
    this.states.set(profileId, "connected");
  }

  markDisconnected(profileId: string, reason?: string) {
    if (reason) this.errors.set(profileId, reason);
    this.states.set(profileId, "disconnected");
  }

  startRecoveryLoop() {
    if (this.timer) return;
    const restore = async () => {
      if (this.editing) return;
      const profile = this.activeProfile();
      if (
        this.lifetime.signal.aborted ||
        profile.target.kind !== "ssh" ||
        this.connecting.has(profile.id)
      ) {
        return;
      }
      this.connecting.add(profile.id);
      const installed = this.tunnels.get(profile.id);
      const attempt = new AbortController();
      this.restoreAbort = attempt;
      try {
        await this.inspectDevice(profile);
        const device = this.devices.get(profile.id);
        if (device && device.connection !== "connected") {
          throw new Error("设备暂时无法连接");
        }
        if (installed) {
          await this.runtime.verify(
            installed.endpoint,
            AbortSignal.any([this.lifetime.signal, attempt.signal, AbortSignal.timeout(5000)]),
          );
          this.errors.delete(profile.id);
          this.states.set(profile.id, "connected");
          return;
        }
        this.states.set(profile.id, "recovering");
        const tunnel = await this.runtime.openTunnel(
          profile.target,
          AbortSignal.any([this.lifetime.signal, attempt.signal]),
        );
        if (profile.id === this.activeProfileId) {
          this.installTunnel(profile, tunnel);
        } else {
          await tunnel.close();
        }
      } catch (error) {
        if (!attempt.signal.aborted) {
          if (installed) await installed.close();
          this.recordFailure(profile.id, error);
        }
      } finally {
        if (this.restoreAbort === attempt) this.restoreAbort = undefined;
        this.connecting.delete(profile.id);
      }
    };
    const schedule = () => {
      if (this.lifetime.signal.aborted) return;
      this.restoring = restore().finally(() => {
        if (this.lifetime.signal.aborted) return;
        this.timer = setTimeout(schedule, 15_000);
        this.timer.unref();
      });
    };
    this.timer = setTimeout(schedule, 15_000);
    this.timer.unref();
  }

  async close() {
    this.lifetime.abort();
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.restoring;
    await Promise.allSettled(this.inspections.values());
    await Promise.all([...this.tunnels.values()].map((tunnel) => tunnel.close()));
    this.tunnels.clear();
  }
}
