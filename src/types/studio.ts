export type WorkspaceView =
  | 'projects'
  | 'overview'
  | 'assets'
  | 'story'
  | 'storyboard'
  | 'prompts'
  | 'qa'
  | 'settings';

export type ProjectStatus = '构思中' | '制作中' | 'QA 审查中' | '已定稿';

export type ProductionStage =
  | 'creative_input'
  | 'brief_clarification'
  | 'director_analysis'
  | 'project_bible'
  | 'asset_building'
  | 'scene_breakdown'
  | 'storyboard_specs'
  | 'spatial_staging'
  | 'shot_planning'
  | 'cinematography_prompt'
  | 'qa_confirmation'
  | 'export_delivery';

export interface ProductionStageMeta {
  id: ProductionStage;
  index: number;
  label: string;
  shortLabel: string;
}

export const PRODUCTION_STAGES: ProductionStageMeta[] = [
  { id: 'creative_input', index: 1, label: '创意输入', shortLabel: '创意' },
  { id: 'brief_clarification', index: 2, label: '项目建立与需求澄清', shortLabel: '立项' },
  { id: 'director_analysis', index: 3, label: '故事开发 / 导演分析', shortLabel: '导演' },
  { id: 'project_bible', index: 4, label: 'Project Bible 建立', shortLabel: 'Bible' },
  { id: 'asset_building', index: 5, label: '角色、场景、道具资产建立', shortLabel: '资产' },
  { id: 'scene_breakdown', index: 6, label: '故事拆场', shortLabel: '拆场' },
  { id: 'storyboard_specs', index: 7, label: '分镜与镜头规格', shortLabel: '分镜' },
  { id: 'spatial_staging', index: 8, label: '空间调度与连续性检查', shortLabel: '调度' },
  { id: 'shot_planning', index: 9, label: '镜头语言与剪辑规划', shortLabel: '镜头' },
  { id: 'cinematography_prompt', index: 10, label: '电影摄影与 Prompt 编写', shortLabel: 'Prompt' },
  { id: 'qa_confirmation', index: 11, label: 'QA 与人工确认', shortLabel: 'QA' },
  { id: 'export_delivery', index: 12, label: '导出制作包', shortLabel: '交付' },
];

export type AssetType = 'character' | 'location' | 'prop' | 'wardrobe' | 'visual_ref';

export type AssetStatus = '草稿' | '审核中' | '已锁定';

export interface AssetAttachment {
  id: string;
  name: string;
  url: string;
  storageKey?: string;
  kind: 'image' | 'document';
  uploadedAt: string;
}

export type ReferenceAuthority =
  | 'lighting_and_color_master'
  | 'structure_only'
  | 'appearance_only'
  | 'character_sheet_ignore_studio_bg';

export interface Asset {
  id: string;
  code: string;
  name: string;
  type: AssetType;
  version: number;
  status: AssetStatus;
  tags: string[];
  summary: string;
  shortAnchor?: string;
  imagePrompt?: string;
  attributes: Record<string, string>;
  referenceImageUrl?: string;
  referenceStorageKey?: string;
  referenceAuthority?: ReferenceAuthority;
  stateTag?: string;
  attachments: AssetAttachment[];
  updatedAt: string;
}

export interface KeyDecision {
  id: string;
  topic: string;
  decision: string;
  rationale: string;
  status: '待决策' | '已锁定';
  owner: string;
  updatedAt: string;
}

export interface ProjectBible {
  coreTheme: string;
  toneAndPacing: string;
  visualGrammar: string;
  colorScript: string;
  lightingRules: string;
  cameraRules: string;
  continuityRules: string;
  keyDecisions: KeyDecision[];
}

export interface CharacterRelation {
  id: string;
  from: string;
  to: string;
  relationship: string;
  tension: string;
}

export interface StoryBeat {
  id: string;
  act: '第一幕' | '第二幕' | '第三幕';
  title: string;
  summary: string;
}

export interface StoryData {
  logline: string;
  synopsis: string;
  themeStatement: string;
  relations: CharacterRelation[];
  beats: StoryBeat[];
  scriptDraft: string;
}

export type ScreenPosition = '画左' | '画中' | '画右';

export interface Scene {
  id: string; // Stable ID e.g. SC-01
  order: number;
  title: string;
  locationAssetId: string;
  intExt: '内景' | '外景' | '内外景';
  timeOfDay: string;
  weather: string;
  lightingNote: string;
  dramaticGoal: string;
  spatialLayout: string;
  screenMap?: Record<string, ScreenPosition>;
  scriptSegment: string;
  referencedAssetIds: string[];
}

export type ShotScale = 'EWS' | 'WS' | 'MS' | 'MCU' | 'CU' | 'ECU';
export type CameraMovement =
  | '固定机位'
  | '缓慢推轨'
  | '缓慢拉轨'
  | '横摇'
  | '纵摇'
  | '手持跟拍'
  | '侧移跟拍'
  | '升降俯拍';

export type AxisSide = 'A侧（标准轴线内）' | 'B侧（跨轴反转）' | '中性轴线';
export type EyelineDirection =
  | '向画面右侧'
  | '向画面左侧'
  | '双人对视'
  | '直视镜头'
  | '向下凝视'
  | '向上仰望'
  | '无人物';
export type ShotStatus = '规划中' | '待审' | '已锁定';

export interface BlockingDiagramData {
  cameraX: number; // 0-100
  cameraY: number; // 0-100
  subjectX: number; // 0-100
  subjectY: number; // 0-100
  secondaryX?: number;
  secondaryY?: number;
  axisAngleDeg: number; // 0-180
}

export interface PromptVersion {
  id: string;
  version: number;
  createdAt: string;
  author: string;
  note: string;
  masterPrompt: string;
  negativeConstraints: string;
  continuityConstraints: string;
  sourceHash?: string;
}

export interface ShotAudioPlan {
  dialogue?: string;
  ambience?: string;
  sfx?: string;
  musicPolicy?: 'none' | 'diegetic' | 'score';
}

export interface Shot {
  id: string;
  code: string; // e.g. S01-SH01
  sceneId: string; // references Scene.id
  clipGroupId?: string; // optional: group 1-4 shots into a single 15s/30s CLIP
  order: number;
  title: string;
  narrativePurpose: string;
  shotScale: ShotScale;
  cameraPosition: string;
  cameraAngle: string;
  cameraMovement: CameraMovement;
  composition: string;
  subjectPlacement: string;
  action: string;
  performance: string;
  emotion: string;
  spatialRelation: string;
  handScreenMapping?: string;
  axisSide: AxisSide;
  eyelineDirection: EyelineDirection;
  lighting: string;
  colorPalette: string;
  visualStyle: string;
  inPoint: string;
  outPoint: string;
  durationSec: number;
  editTransition: string;
  continuityNotes: string;
  audioPlan?: ShotAudioPlan;
  linkedAssetIds: string[];
  assetStates?: Record<string, string>;
  status: ShotStatus;
  blocking: BlockingDiagramData;
  promptVersions: PromptVersion[];
  activePromptVersion: number;
  previewImageUrl?: string;
  previewImageStorageKey?: string;
  generatedVideoUrl?: string;
  generatedVideoStorageKey?: string;
  takes?: ShotTake[];
  selectedTakeNodeId?: string;
  normalizationWarnings?: string[];
}

export interface ShotTake {
  nodeId: string;
  title: string;
  videoUrl?: string;
  storageKey?: string;
  canvasFilePath?: string;
  genSize?: string;
  durationSec?: number;
  createdAt: string;
}

export interface DeliverableItem {
  id: string;
  version: number;
  title: string;
  canvasNodeId?: string;
  videoUrl?: string;
  storageKey?: string;
  canvasFilePath?: string;
  genSize?: string;
  durationSec?: number;
  shotIds: string[];
  createdAt: string;
}

export interface CanvasBinding {
  canvasProjectId: string;
  canvasWorkspaceDir?: string;
  assetNodeMap: Record<string, string>;
  shotNodeMap: Record<string, string>;
  lastSyncedPromptHash?: Record<string, string>;
  lastSyncedAssetMediaKey?: Record<string, string>;
  lastSyncedAt?: string;
}

export type QACategory =
  | 'missing_asset_ref'
  | 'character_wardrobe_conflict'
  | 'scene_spatial_conflict'
  | 'action_continuity_break'
  | 'axis_eyeline_issue'
  | 'shot_contradiction'
  | 'prompt_incomplete'
  | 'unresolved_decision'
  | 'model_risk_lexicon'
  | 'density_and_ref_conflict';

export type QASeverity = 'high' | 'warning' | 'info';

export interface QAFixPayload {
  type:
    | 'lock_decision'
    | 'align_axis'
    | 'sync_shot_lighting'
    | 'link_scene_location'
    | 'normalize_wardrobe'
    | 'fix_shot_contradiction'
    | 'rebuild_prompt';
  targetId: string;
  patchSummary: string;
  value?: string;
}

export interface QAIssue {
  id: string;
  source: 'rule_engine' | 'ai_review';
  category: QACategory;
  severity: QASeverity;
  title: string;
  targetType: 'project' | 'asset' | 'scene' | 'shot' | 'decision' | 'prompt';
  targetId: string;
  targetLabel: string;
  evidence: string;
  suggestedFix: string;
  status: 'open' | 'acknowledged' | 'resolved';
  fixPayload?: QAFixPayload;
}

export type SkillId = 'director' | 'asset' | 'staging' | 'shot' | 'cinematography';

export interface SkillDefinition {
  id: SkillId;
  name: string;
  englishName: string;
  version: string;
  enabled: boolean;
  stageScope: string;
  inputContract: string[];
  outputContract: string[];
  description: string;
  systemPrompt: string;
}

export interface SkillRecommendation {
  title: string;
  detail: string;
  targetField?: string;
  suggestedValue?: string;
}

export interface SkillProposal {
  skillId: SkillId;
  skillName: string;
  mode: 'gemini' | 'local_engine';
  summary: string;
  rationale: string;
  recommendations: SkillRecommendation[];
  continuityWarnings: string[];
  createdAt: string;
}

export interface SkillExecutionRecord {
  id: string;
  skillId: SkillId;
  skillName: string;
  mode: 'gemini' | 'local_engine';
  targetLabel: string;
  summary: string;
  applied: boolean;
  executedAt: string;
}

export interface ProviderAdapterConfig {
  id: string;
  name: string;
  vendor: string;
  status: 'ready_mock' | 'standard' | 'prompt_compiler' | 'disabled';
  supportedAspectRatios: string[];
  maxDurationSec: number;
  promptFormatNote: string;
  supportsNegativePrompt: boolean;
  supportsReferenceImages: boolean;
}

export interface MockGenerationJob {
  id: string;
  projectId: string;
  shotId: string;
  shotCode: string;
  providerId: string;
  providerName: string;
  promptVersion: number;
  adaptedPrompt: string;
  status: 'queued_mock' | 'validated_mock';
  createdAt: string;
}

export type MediaEngineId = 'muse' | 'gemini-web' | 'agy';

export interface MediaConfig {
  defaultImageEngine: MediaEngineId;
  defaultVideoEngine: 'muse';
  agyImageModel: string;
  geminiWebEnabled: boolean;
}

export interface BridgeProfilePublic {
  id: string;
  label: string;
  tokenPreview: string;
  isActive: boolean;
  createdAt: number;
  everConnectedAt: number | null;
  lastSeenAt: number | null;
}

export interface BridgeStatus {
  port: number;
  listening: boolean;
  listenError: string | null;
  activeProfileId: string | null;
  profiles: BridgeProfilePublic[];
  tunnelHostname: string | null;
}

export interface GeminiWebStatus {
  browserFound: boolean;
  browserName: string | null;
  browserPath: string | null;
  loggedIn: boolean;
  lastError: string | null;
}

export interface MediaGenerationJob {
  jobId: string;
  projectId: string;
  targetType: 'asset' | 'shot';
  targetId: string;
  kind: 'image' | 'video';
  engine: MediaEngineId;
  bridgeKind: string | null;
  status: 'queued' | 'claimed' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  prompt: string;
  ratio: string;
  durationSec: number | null;
  refPaths: string[];
  refTitles: string[];
  outputStorageKey: string | null;
  outputFileName: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ActivityLogEntry {
  id: string;
  timestamp: string;
  actor: string;
  category: 'project' | 'asset' | 'scene' | 'shot' | 'prompt' | 'skill' | 'qa' | 'export' | 'provider';
  summary: string;
}

export interface Project {
  id: string;
  title: string;
  englishTitle: string;
  synopsis: string;
  genre: string;
  targetDurationSec: number;
  maxClipDurationSec?: number;
  aspectRatio: '16:9' | '2.39:1' | '9:16' | '4:3';
  visualStyle: string;
  status: ProjectStatus;
  stage: ProductionStage;
  updatedAt: string;
  createdAt: string;
  bible: ProjectBible;
  story: StoryData;
  assets: Asset[];
  scenes: Scene[];
  shots: Shot[];
  qaIssues: QAIssue[];
  skillHistory: SkillExecutionRecord[];
  mockJobs: MockGenerationJob[];
  activityLog: ActivityLogEntry[];
  canvasBinding?: CanvasBinding;
  deliverables?: DeliverableItem[];
}
