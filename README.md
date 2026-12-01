<div align="center">
  <img src="logo-9cam4wm0.png" alt="AI Video Director Studio Logo" width="120" />
  <h1>AI Video Director Studio</h1>
  <p><strong>模型无关、卡带可插拔、全流程门禁治理的 AI 视频导演工作站</strong></p>
  <p>Web（Express + Vite + React 19）· Desktop（Tauri 2 + Rust + YoYo-Canvas + ComfyUI）</p>
</div>

---

## 为什么做这个项目？

常规 AI 视频工作流常见三大失控：**提示词靠模型即兴发挥**、**跨场次/跨镜头人物与空间连贯性断裂**、**不同模型/视频引擎适配语法各自为政**。

**AI Video Director Studio（AVDS）** 采用 **「机器管加工，卡带管类型」** 的工程架构：

- **确定性机器骨架**负责结构契约、四维路由裁决、编剧品味门、资产视觉事实表、状态线台账、确定性编译与多道 QA 拦截；
- **类型卡带（Cartridge）**封装剧情电影、竖屏短剧、商业广告等不同题材的字段扩展、预算密度、编剧口味、专家红线与俗套黑名单；
- **全流程硬门禁**：从「一句创作种子」到「可执行视频提示词交付包」，每一步产物须通过对应门禁才可向下流转，告别盲写与抽卡。

---

## 系统架构与 12 阶段管线（图解）

### 总体技术架构

```mermaid
flowchart TB
  UI["前端工作台 (React 19 + Tailwind v4)<br/>极简流水线 / 专业导演台 / 卡带工坊"]
  Machine["确定性机器骨架 (src/machine/)<br/>路由裁决 · 编剧门 · 视觉事实表 · 状态台账 · 编译器 · QA"]
  Cartridge["类型卡带层 (src/packages/)<br/>剧情电影 / 竖屏短剧 / 商业广告 + 共魂底座"]

  UI --> Machine
  Cartridge --> Machine

  subgraph WebTrack ["Web 轨 (tsx server.ts)"]
    Auth["本地令牌鉴权 + SSRF 防护"]
    Gateway["三协议结构化网关 (Gemini / OpenAI / Anthropic)"]
    Auth --> Gateway
  end

  subgraph DesktopTrack ["Tauri 桌面轨 (src-tauri/)"]
    Bridge["desktopLlmBridge.ts"]
    RustLLM["llm.rs (DPAPI 密钥加密 + AGY 守护进程)"]
    ComfyProxy["comfy_proxy.rs"]
    CanvasSidecar["YoYo-Canvas Bun Sidecar (canvas/)<br/>ComfyUI / YoYo桥 / AGY / Gemini Web"]
    Bridge --> RustLLM
    ComfyProxy --> CanvasSidecar
  end

  Machine -->|"Web 模式 /api/*"| WebTrack
  Machine -->|"Desktop 模式 invoke()"| DesktopTrack
```

### 两期 12 阶段生产管线与质量门

```mermaid
flowchart LR
  subgraph Prep ["筹备期（项目级 · 执行一次）"]
    S1["1. 插带/立项"] --> S2["2. 路由与定调"]
    S2 --> S3["3. 编剧定版与视觉宪法<br/>(品味四门 W1-W4)"]
    S3 --> S4["4. 资产建制与图定版门<br/>(视觉事实表 A1-A6)"]
    S4 --> S5["5. 开机总门<br/>(Greenlight Gate)"]
  end

  subgraph Shoot ["拍摄期（分集级 · 按集循环）"]
    S6["6. 拆场与状态台账<br/>(忠于定版稿 S1-S5)"] --> S7["7. 表演节拍先行分镜<br/>(P2 + 断点续跑)"]
    S7 --> S8["8. 确定性成词与 H3 编译<br/>(D1-D4 / P3)"]
    S8 --> S9["9. 毛片审片<br/>(Dailies Review)"]
    S9 --> S10["10. 杀青场记与洁净交片"]
  end

  S5 -->|"全绿放行"| S6
```

---

## 视觉资产与工作流效果示例（内置演示项目《雨夜电台》）

仓库内置三套完整示例项目（《雨夜电台》《静止钟表铺》《雾隐长街》），开箱即可体验完整筹备定版、资产图定版门、分镜与 H3 编译输出：

| 角色定妆基准（`CHR-01` 林深） | 角色定妆基准（`CHR-02` 苏晚） | 核心场景（`LOC-01` 广播控制室） | 核心道具（`PRP-01` 00:20 磁带） |
| :---: | :---: | :---: | :---: |
| <img src="src/assets/images/char_lin_shen_1795843986569.jpg" width="180" alt="CHR-01 林深" /> | <img src="src/assets/images/char_su_wan_1795843988200.jpg" width="180" alt="CHR-02 苏晚" /> | <img src="src/assets/images/loc_radio_booth_1795843989710.jpg" width="180" alt="LOC-01 控制室" /> | <img src="src/assets/images/prop_tape_reel_1795843992293.jpg" width="180" alt="PRP-01 铝盘磁带" /> |

> 在资产定版环节（A1–A6），每张定版参考图会回写为结构化**视觉事实表**并登记合法**状态变体表**；下游拆场与拆镜强制继承场景左右方位与轴线基准，避免人物穿搭漂移或机位左右穿帮。

---

## 核心功能亮点

1. **双模式工作台**
   - **极简模式（`SimpleStudioView`）**：三步流（输入种子 → 资产定版 → 一键批量拆镜并编译导出），内置断点续跑。
   - **专业导演台**：完整呈现 12 阶段状态、开机总门、解冻审计日志、俯视调度坐标（Blocking）、记忆场记单与卡带工坊。
2. **编剧部定版三件套与品味四门（W1–W5 / P1）**
   - 从一句话种子产出**文学剧本定版稿**、**视觉宪法**与**人物小传**。
   - 强制核验：一句话主题、单一不打架的核心意象体系、角色「无用细节」与四维表演基线（节奏/声线/习惯动作/情绪外化）、留白清单与增删主题理由。
3. **三套内置官方卡带 + 卡带工坊（`CartridgeWorkshopWorkspace`）**
   - 支持模板新建、官方带克隆、元规格校验、沙盒自动试装与发布门，版本钉死保护在产项目。

| 官方卡带 | 适用题材 | 推荐场数 / 单集预算 | 专属结构字段与特色门禁 |
|---|---|---|---|
| **剧情电影标准包** (`skill-drama-package`) | 电影感强情节短片 | 3–6 场 / 180s | `coreImagery`、`twistAnchor`、俗套意象黑名单、电影克制派编剧口味 |
| **竖屏精品短剧包** (`skill-short-drama-package`) | 9:16 连载短剧 | 2–4 场 / 75s | 前 3 秒钩子 `openingHook3s`、集末卡点 `episodeCliffhanger`、跨集场记继承 |
| **商业广告片包** (`skill-commercial-package`) | 品牌 TVC / 产品片 | 2–5 场 / 60s | 核心卖点 `coreSellingPoint`、物理证明 `productProof`、品牌落版 `brandEndcard` |

4. **结构台账与确定性工艺编译（S1–S5 / D1–D4 / P2–P3）**
   - **拆场忠于定版稿**：状态线台账追踪道具/佩戴/灯光/场景绑定，支持登记「设计留白」不闭环配额，总时长偏差超 `±5%` 自动拦截。
   - **表演节拍先行 + H3 确定性编译**：先定动作链/眼任务/呼吸再推景别运镜，禁用纯形容词表演；编译器确定性注入离散 FOV（`84°/63°/47°/29°/18°/12°`）、`<Subject N>` 与 MiniMax H3 英文分段结构，并支持纯英文批翻译缓存。
5. **多模型网关与 ComfyUI 本地底座**
   - **Web 轨**：支持 Gemini SDK、OpenAI 兼容接口（DeepSeek / Qwen / OpenAI）、Anthropic 兼容接口（MiniMax / Claude），分阶段 `max_tokens >= 16384`、默认 180s 超时与空响应拦截重试。
   - **桌面轨**：支持 `agy` CLI 常驻守护进程 + 多厂商 Profile，并经 Rust 薄代理直连 `canvas/` sidecar 托管 **ComfyUI**（工作流导入、节点级字段绑定、VRAM 释放、本地/HTTPS/SSH 连接）。

---

## 快速开始

### 环境要求
- **Bun** `>= 1.2`（推荐，运行测试与 sidecar）或 Node.js `>= 20`
- 如需构建/运行桌面端：**Rust** 工具链（Cargo）与 **Tauri 2** 系统依赖

### 1. 安装依赖

```bash
bun install
```

### 2. 配置模型环境变量（Web 模式）

复制模板并填写任意已开通的模型密钥：

```bash
cp .env.example .env
```

常用变量说明（详见 [`.env.example`](.env.example)）：

| 变量名 | 用途 | 默认值 / 说明 |
|---|---|---|
| `GEMINI_API_KEY` | 内置 Gemini 通道密钥（仅服务端读取） | 必填（若使用内置 Gemini） |
| `OPENAI_API_KEY` / `OPENAI_BASE_URL` / `OPENAI_MODEL` | OpenAI 兼容协议默认配置 | `https://api.openai.com/v1` / `gpt-4.1` |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_BASE_URL` / `ANTHROPIC_MODEL` | Anthropic 兼容协议（含 MiniMax） | `https://api.anthropic.com` / `claude-sonnet-4-5` |
| `ANTHROPIC_MAX_TOKENS_{PREP,SCENES,SHOTS}` | 分阶段输出上限（流水线最小 `16384`） | `16384` |
| `LLM_TIMEOUT_MS` | 上游模型请求超时（毫秒） | `180000` |
| `AVDS_API_TOKEN` | LLM 路由访问令牌（公网/脚本调用必配） | 留空时本机回环自动启用本地会话 Cookie |

### 3. 启动运行

```bash
# Web 开发模式（Express + Vite HMR，默认 http://127.0.0.1:3000）
bun run dev

# Web 生产构建与启动
bun run build
bun run start

# Tauri 桌面端开发（拉起前端 + Rust 桌面壳 + Canvas/ComfyUI 集成）
bun run tauri:dev
```

> **提示**：打开应用后在左侧进入 **「专家与机器设置」**，Web 模式可在「AI 推理模型接入」填入第三方兼容 URL/Key 并一键测通；桌面模式默认支持本机 `agy` CLI 免 Key 登录，也可切换配置多套厂商 Profile 或绑定本地 ComfyUI 工作流。

---

## 工程目录与测试命令

```text
AI-Video-Director-Studio/
├── server.ts                  # Express 服务入口与本地鉴权中间件
├── server/                    # 多模型网关（llmGateway.ts）及网关单测
├── src/
│   ├── machine/               # 确定性核心引擎（编剧契约/视觉事实/结构台账/编译器/QA/门禁）
│   ├── packages/              # 共魂底座与 3 套官方卡带
│   ├── components/            # 导演台各工作区与设置面板 UI
│   ├── lib/                   # 桌面 LLM 客户端、存储适配与画布客户端
│   ├── data/                  # 内置 3 套完整种子演示项目
│   └── types/studio.ts        # 全仓单一类型真相源
├── canvas/                    # 内嵌 YoYo-Canvas 子项目与 ComfyUI/Bridge 执行底座
└── src-tauri/                 # Tauri 2 Rust 桌面后端（DPAPI 密钥保护 / AGY / ComfyUI 代理）
```

### 常用工程验证命令

```bash
# 运行核心引擎、客户端库与网关单元测试（57 用例）
bun run test

# TypeScript 全仓类型检查
bun run lint

# Vite 生产包构建校验
bun run build

# Rust 桌面端单元测试（含 DPAPI 密钥落盘与迁移测试）
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

---

## 安全边界说明

- **本地鉴权与防暴露**：`server.ts` 默认仅监听 `127.0.0.1`，除 `/api/health` 与 `/api/auth/session` 外所有 `/api/*` 模型路由均受鉴权保护；如需开放局域网或云端部署（`HOST=0.0.0.0`），请务必设置强随机 `AVDS_API_TOKEN`。
- **密钥不落明文**：桌面端在 Windows 上通过系统 **DPAPI（`CryptProtectData`）** 加密存储 `llm-config.json`（非 Windows 使用随机主密钥流加密 + MAC 校验）；Web 端 `localStorage` 不存储任何明文 `apiKey`。
- **SSRF 拦截**：自定义 `baseUrl` 仅允许公网 HTTPS，禁止内网 IP、云元数据地址与 HTTP 重定向绕过。

---

## 相关文档

- 主产品需求文档：[PRD.md](PRD.md)
- 内嵌画布子项目文档：[canvas/PRD.md](canvas/PRD.md) · [canvas/README.md](canvas/README.md)
