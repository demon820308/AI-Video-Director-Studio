# AI Video Director Studio — 产品需求文档（PRD v2.0 · 对齐实现版）

> **状态**：已定版并对齐仓库实现（HEAD `0173849` 后续文档同步）  
> **架构总纲**：**机器管加工，卡带管类型**。生成能力严格受控于逐层质量门，防止下游漂移、编造与格式失控。

---

## 1. 产品定位与核心原则

**AI Video Director Studio（AVDS）** 是面向 AI 视频创作者与导演的**模型无关、类型可插拔**创作与制作管理工作站，提供 **Web（Express + Vite + React 19）** 与 **Tauri 2 桌面端（Rust + YoYo-Canvas Bun Sidecar + ComfyUI）** 双形态运行。

### 1.1 已裁定架构原则
1. **卡带物理形态（已裁定就实现）**：卡带采用 **TypeScript 结构化对象（`SkillCartridge`）+ 浏览器 `localStorage` 用户收纳包（`STORAGE_KEY_USER_POUCH`）** 实现，不再使用磁盘文件夹 + 散装 `.json` / `.md` 扫描加载。官方卡带位于 [src/packages/](src/packages/)，用户自建/克隆卡带通过项目 JSON 导出/导入流转，项目立项插带时深拷贝为不可变快照（`pinnedCartridgeSnapshot`）。
2. **无 LLM 配置停摆原则（已裁定）**：剧情与分镜 AI 生成流水线**不设弱智降级模式**。未配置有效 LLM 密钥或登录态时，AI 生成接口显式停摆并返回结构化错误，明确指出缺失的配置项（如 `GEMINI_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `agy CLI`）与精确设置入口（「专家与机器设置」）。离线确定性编译、规则 QA、工坊校验与开机门仍可独立运行。

---

## 2. 系统总体架构

### 2.1 核心分层

| 层级 | 目录 / 模块 | 核心职责 |
|---|---|---|
| **表现与工作区** | `src/App.tsx`、`src/components/` | 极简流水线（`SimpleStudioView`）与专业导演台（项目列表、筹备与开机门、资产中心、拆场、分镜、提示词、QA 中心、记忆场记单、卡带工坊、用户指南、机器设置） |
| **确定性机器骨架** | `src/machine/` | 12 阶段清单、四维路由裁决、编剧定版门与开机总门、资产视觉事实表与图定版门、结构台账与时长对账、确定性提示词编译、多道 QA 治理与审片、场记单记忆、卡带工坊引擎 |
| **类型卡带层** | `src/packages/` | `baseSouls.ts` 共魂底座 + 3 套官方卡带（剧情电影 / 竖屏短剧 / 商业广告） |
| **LLM 双轨网关** | `server/llmGateway.ts` + `server.ts`（Web）<br>`desktopLlmBridge.ts` + `src-tauri/src/llm.rs`（桌面） | 统一结构化 JSON 调用、分阶段 `max_tokens`（≥16384）与超时（默认 180s）、空响应拦截、Web 本地令牌鉴权、桌面 DPAPI / 流加密密钥保护、AGY 常驻守护进程 |
| **媒体与画布底座** | `src-tauri/src/comfy_proxy.rs` + `canvas/` | YoYo-Canvas Bun Sidecar 统一托管 ComfyUI（FreeVideo 底座）、YoYo桥、AGY 生图与 Gemini Web 无头通道 |

---

## 3. 卡带架构与路由优先序

### 3.1 卡带六件套契约（`SkillCartridge`）
每套卡带由以下强类型字段组成，受 `cartridgeWorkshopEngine.ts:validateCartridgeMetaSpec` 校验：
- `manifest`：ID、名称、语义化版本、来源（`official` / `user`）、发布态（`published`）。
- `schema`：挂载到 `project` / `episode` / `scene` / `shot` 四级 `typeExtensions` 的类型专属字段，以及**粒度判据**（A6）。
- `routing`：四维标签选项（`genreDim` / `emotionDim` / `formatDim` / `constraintDim`）。
- `budget`：校准最大时长、推荐场数上下限、镜头密度、负面约束上限、CLIP 最大时长、时长偏差 Warn/Critical 阈值、AI 草案待校准标记（`calibrationStatus`）。
- `qaRules`：类型专属 QA 检查规则与**俗套意象黑名单**（D3）。
- `experts`：阶段专家定义，含机器锁定 `redline`（加载时强制用官方/已发布版回填防篡改）与用户可编辑 `method`（含编剧品味），配合写入白名单（`PROTECTED_STRUCTURAL_FIELDS` 15 项结构字段永不可写）。
- `soul`（可选继承层）：通过 `extendsSoulIds` 继承 `baseSouls.ts` 的导演提示词、美学基因、工作流模块开关与成词配方。

### 3.2 四维路由裁决铁律（`ROUTING_PRECEDENCE`）
1. **光线** 听从 **情绪维**（`emotionDim`）
2. **拍摄/运镜** 听从 **形式维**（`formatDim`）
3. **景别与节奏** 听从 **题材维**（`genreDim`）
4. **约束维**（`constraintDim`）拥有 **绝对一票否决权**（`activeVetoes`）

---

## 4. 两期 12 阶段生产管线与五道质量门

单一真相源定义于 [pipelineManifest.ts](src/machine/pipelineManifest.ts)：

### 4.1 筹备期（项目级，1–7 步，执行一次）
1. `cartridge_insert`（插带钉版本 / 裸机拦截）
2. `project_setup`（立项元数据与创作种子输入）
3. `routing`（四维标签路由与低置信度人工裁定）
4. `tone_direction`（定调三案对比与人工锁定 · **Gated**）
5. `visual_constitution`（**编剧部定版三件套 + 视觉宪法** · **Gated**）
6. `asset_production`（**资产建制 + 图定版门 + 视觉事实表 + 状态变体表** · **Gated**）
7. `greenlight_gate`（**开机总门** · **Gated**）

### 4.2 拍摄期（分集级，8–12 步，按集循环）
8. `episode_intake_breakdown`（**拆场 + 状态线台账 + 时长/反转锁定 + 解说否决** · **Gated**）
9. `director_storyboard`（**表演节拍先行分镜 + 逐场断点续跑**）
10. `prompt_compile_adapt`（**确定性编译 + H3 模板/镜号注入 + 俗套黑名单检查**）
11. `dailies_review`（毛片回流审片与超 3 次升级人工 · **Gated**）
12. `episode_settle_deliver`（杀青场记抽取与洁净生产包导出 · **Gated**）

---

## 5. 五层创作与工艺治理规范（全量落地）

### 5.1 第一批 · 编剧层（W1–W5 + P1）
- **定位升格（W1）**：筹备期以用户「种子」（一句话梗概、大纲或剧本）为输入，输出三件定版物：**文学剧本定版稿（`story.literaryScript`）**、**视觉宪法与意象留白**、**人物小传（`characterProfiles`）**。
- **主题授权与记账（W2）**：允许围绕核心主题增删情节、合并人物、新造意象与改写对白，但每处增删必须记入 `story.adaptationLog` 并附指向主题的 `themeRationale`。`want`/`need`/`arc` 在种子未提及时保持留空，禁止杜撰履历。
- **品味四门（W3/W4/P1）**：`evaluateWritersRoomGate` 强制检验 ① 一句话主题（≤120 字）、② 单一不打架的 `imagerySystem`、③ 主要人物至少一处「无用细节」（`uselessDetail`）与四维表演基线（`rhythm` / `voiceTexture` / `habitualAction` / `emotionExternalization`）、④ `whiteSpaceList` 至少一处「本可解释、决定不解释」留白。
- **卡带编剧品味（W5）**：各官方卡带在 `experts` 与 `soul.directorPrompts.prep` 声明各自编剧口味与主题边界红线。

### 5.2 第 1.5 批 · 资产层（A1–A6）
- **图定版门（A1）**：资产参考图生成后与文字规格逐项比对（角色看脸型/发型/服装、场景看结构/光源、道具看材质/尺寸/磨损），偏离则拦截；定版后以图与实测事实表为事实源。
- **视觉事实表与多模态直喂（A2/A3）**：定版图回写结构化视觉事实表，下游描述须可溯源；配置视觉模型时可选直喂原图作 grounding，纯文本模型走事实表主路线过同一验收门。
- **状态变体表与空间基准（A4/A5/A6）**：关键资产在资产层预登记合法状态集；场景左右参照、门位与轴线基准一次定版供拆场继承；按粒度判据区分独立资产与子部件。

### 5.3 第二批 · 结构层（S1–S5）
- **忠于定版稿（S1）**：拆场与拆镜只对 `story.literaryScript` 负责，拦截定版稿外新增实体。
- **状态线台账与不闭环配额（S2/S4）**：建立道具/佩戴/灯光/场景绑定台账，逐镜引用，场景绑定为空或错位即失败；允许登记「设计留白」不闭环项，QA 不误判为缺陷。
- **时长/反转锁定与解说否决（S3/S5）**：结构层锁定总时长、场配比与反转落点，拆镜交卷总时长偏差须 `<= ±5%`；剔除已被声画实证的对白复述句。

### 5.4 第三批 · 修饰层（D1–D4 + P2/P3）
- **表演节拍先行与落词（P2/P3）**：拆镜先定动作链/眼任务/呼吸节拍再定景别运镜，禁止纯形容词充当表演字段；编译期校验抽象情绪已展开为肌肉/呼吸/视线三件套。
- **确定性工艺（D1–D4）**：H3 `subject_definitions` 与 `[Shot N]` 由编译器确定性注入（D1）；全局音乐/光位/色温锁定表防逐镜漂移（D2）；俗套意象黑名单编译期拦截（D3）；离散 FOV 档位、景别递进与单镜单运镜模板化（D4）。

---

## 6. 安全与工程非功能基线

- **Web 本地鉴权**：`server.ts` 除 `/api/health` 与 `/api/auth/session` 外所有 LLM 路由强制鉴权（`AVDS_API_TOKEN` 或回环同源 `HttpOnly; SameSite=Strict` 会话 Cookie），未授权请求返回 `401`。
- **SSRF 防护**：`validateSafePublicBaseUrl` 禁止内网/回环/元数据地址与 `redirect` 跳转；内置 Gemini 通道仅认服务端 `GEMINI_API_KEY`。
- **密钥静态安全**：桌面端 `src-tauri/src/llm.rs` 使用 Windows DPAPI（非 Windows 为随机主密钥流加密 + MAC）落盘，磁盘不存明文密钥；浏览器端 `llmClient.ts` 与 `App.tsx` 均不向 `localStorage` 写入明文 `apiKey`。
- **可验证基线**：任何改版须通过 `bun run test`、`bun run lint`、`bun run build`、`cargo test --manifest-path src-tauri/Cargo.toml --lib` 及《午夜回放》参照线回归测试。
