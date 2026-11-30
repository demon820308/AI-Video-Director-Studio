export type WorkspaceView =
  | 'projects'
  | 'prep'
  | 'assets'
  | 'memory'
  | 'episodes'
  | 'storyboard'
  | 'prompts'
  | 'qa'
  | 'workshop'
  | 'guide'
  | 'settings';

export type ProjectStatus = '筹备中' | '待过开机门' | '拍摄制作中' | '审查中' | '已交片';

export type ProductionPhase = 'prep' | 'shooting';
export type StageLevel = 'project' | 'episode';
export type CheckpointPolicy = 'none' | 'auto' | 'gated';

export type PipelineStageId =
  | 'cartridge_insert'
  | 'project_setup'
  | 'routing'
  | 'tone_direction'
  | 'visual_constitution'
  | 'asset_production'
  | 'greenlight_gate'
  | 'episode_intake_breakdown'
  | 'director_storyboard'
  | 'prompt_compile_adapt'
  | 'dailies_review'
  | 'episode_settle_deliver';

export interface PipelineStageDefinition {
  id: PipelineStageId;
  index: number;
  phase: ProductionPhase;
  level: StageLevel;
  label: string;
  shortLabel: string;
  checkpointPolicy: CheckpointPolicy;
  requiresHumanGate: boolean;
  inputs: string[];
  outputs: string[];
  reviewFocus: string;
  successCriteria: string;
  allowedSkillIds: string[];
  maxRevisions: number;
}

// ---------- Cartridge (Skill Package) Physical 5-Piece Contracts ----------

export type CartridgeSource = 'official' | 'user';

export interface CartridgeManifest {
  id: string;
  name: string;
  englishName: string;
  version: string;
  source: CartridgeSource;
  published: boolean;
  clonedFromId?: string;
  family: string;
  description: string;
  recommendedSpec: string;
  supportsMultiEpisode: boolean;
  attribution: string;
  updatedAt?: string;
}

export interface CartridgeSchemaField {
  key: string;
  label: string;
  level: 'project' | 'episode' | 'scene' | 'shot';
  fieldType: 'text' | 'textarea' | 'select';
  placeholder?: string;
  options?: string[];
  required?: boolean;
  writableBySkill?: boolean;
}

export interface CartridgeRoutingOption {
  value: string;
  label: string;
  lightingTendency?: string;
  cameraTendency?: string;
  scalePacingTendency?: string;
  vetoConstraint?: string;
}

export interface CartridgeRoutingTable {
  genreDim: CartridgeRoutingOption[];
  emotionDim: CartridgeRoutingOption[];
  formatDim: CartridgeRoutingOption[];
  constraintDim: CartridgeRoutingOption[];
}

export interface CartridgeBudgetConfig {
  calibratedMaxDurationSec: number;
  recommendedScenesMin: number;
  recommendedScenesMax: number;
  maxShotsPerMinuteDialogue: number;
  maxShotsPerMinuteAction: number;
  durationDeviationWarnPct: number;
  durationDeviationCriticalPct: number;
  negativeConstraintMaxCount: number;
  defaultClipMaxSec: number;
  /** PRD 5.5: AI-drafted budget numbers MUST be flagged pending_calibration until validated */
  calibrationStatus?: 'calibrated' | 'pending_calibration';
}

export type QASeverity = 'critical' | 'warning' | 'suggestion';

export interface CartridgeQARuleSpec {
  id: string;
  category: string;
  severity: QASeverity;
  title: string;
  description: string;
  checkType:
    | 'missing_asset_ref'
    | 'wardrobe_conflict'
    | 'scene_lighting_conflict'
    | 'axis_eyeline_flip'
    | 'action_continuity_break'
    | 'shot_spec_contradiction'
    | 'prompt_stale_or_incomplete'
    | 'negative_overload'
    | 'undeclared_variation'
    | 'duration_budget_deviation'
    | 'memory_audit'
    | 'dailies_unreviewed_or_rejected'
    | 'required_extension_field'
    | 'adjacent_scale_repeat'
    | 'prompt_hygiene_risk'
    | 'physics_density_overload';
  targetFieldKey?: string;
  targetFieldLevel?: 'project' | 'episode';
}

export interface CartridgeExpertSpec {
  id: string;
  name: string;
  englishName: string;
  version: string;
  enabled: boolean;
  stageScope: string;
  description: string;
  inputContract: string[];
  outputContract: string[];
  writableFields: string[];
  /** Machine-locked rules; overwritten from official cartridge on load */
  redline: string;
  /** User-editable creative/method instructions */
  method: string;
}

export interface CartridgeWorkflowModules {
  /** Whether Prep Greenlight Gate is shown as strict gate vs soft advisory */
  enablePrepGate: boolean;
  /** Whether cross-episode Memory & Continuity Ledger is shown in sidebar */
  enableMemoryLedger: boolean;
  /** Whether multi-episode switcher is active */
  enableMultiEpisode: boolean;
  /** Whether separate Scene Breakdown view is emphasized */
  enableSceneBreakdown: boolean;
}

export interface CartridgeSoul {
  /** Base soul IDs inherited before this cartridge's own overrides (shared soul + unique soul) */
  extendsSoulIds?: string[];
  /** Workflow switches so light formats (e.g. commercial) skip heavy multi-episode ceremony */
  workflowModules?: Partial<CartridgeWorkflowModules>;
  /** Creative director brain injected into LLM prep / scenes / shots generation */
  directorPrompts?: {
    prep?: string;
    scenes?: string;
    shots?: string;
    promptPolish?: string;
  };
  /** Visual & physical grammar replacing hardcoded host assumptions */
  aestheticDna?: {
    mediumStyle?: string;
    cinemaTechLockEn?: string;
    motionPhysics?: string;
    defaultAudioRule?: string;
    extraNegativeConstraints?: string[];
  };
  /** Prompt compiler recipe: cartridge-specific fields, prefix, and default video adapter */
  promptRecipe?: {
    defaultProviderId?: string;
    stylePrefix?: string;
    includeProjectExtensionKeys?: string[];
    includeEpisodeExtensionKeys?: string[];
    includeShotExtensionKeys?: string[];
    enableClipTimelineGrouping?: boolean;
  };
}

export interface ResolvedCartridgeSoul {
  workflowModules: CartridgeWorkflowModules;
  directorPrompts: {
    prep: string;
    scenes: string;
    shots: string;
    promptPolish: string;
  };
  aestheticDna: {
    mediumStyle: string;
    cinemaTechLockEn: string;
    motionPhysics: string;
    defaultAudioRule: string;
    extraNegativeConstraints: string[];
  };
  promptRecipe: {
    defaultProviderId: string;
    stylePrefix: string;
    includeProjectExtensionKeys: string[];
    includeEpisodeExtensionKeys: string[];
    includeShotExtensionKeys: string[];
    enableClipTimelineGrouping: boolean;
  };
}

export interface SkillCartridge {
  manifest: CartridgeManifest;
  schema: {
    fields: CartridgeSchemaField[];
  };
  routing: CartridgeRoutingTable;
  budget: CartridgeBudgetConfig;
  qaRules: CartridgeQARuleSpec[];
  experts: CartridgeExpertSpec[];
  /** The creative & execution soul of this cartridge (optional for backward compatibility) */
  soul?: CartridgeSoul;
}

// ---------- 4-Dimensional Routing & Tone ----------

export interface RoutingTags {
  genrePrimary: string;
  genreSecondary?: string;
  emotionPrimary: string;
  emotionSecondary?: string;
  formatPrimary: string;
  constraintTags: string[];
  confidence: 'high' | 'low';
  userConfirmed: boolean;
}

export interface RoutingResolutionEntry {
  dimension: 'lighting' | 'cameraStyle' | 'scaleAndPacing' | 'veto';
  ruleLabel: string;
  winningSource: string;
  resolvedValue: string;
}

export interface RoutingSheet {
  generatedAt: string;
  tagsSnapshot: RoutingTags;
  lightingDirection: string;
  cameraDirection: string;
  scaleAndPacingDirection: string;
  activeVetoes: string[];
  resolutions: RoutingResolutionEntry[];
}

export interface MotifSystem {
  motifs: string[];
  imageryDirection: string;
}

export interface StylePlaybook {
  id: string;
  name: string;
  paletteHex: string[];
  lightingKeywords: string[];
  pacing: 'slow' | 'moderate' | 'fast';
  consistencyAnchors: string[];
  typographyNote?: string;
}

export interface IntakeBudgetEstimate {
  sceneRange: string;
  shotRange: string;
  llmCallRounds: number;
}

export interface ToneDirectionOption {
  id: string;
  title: string;
  summary: string;
  lightingKey: string;
  cameraKey: string;
  pacingKey: string;
  estimatedScenes: number;
  estimatedShots: number;
  motifSystem?: MotifSystem;
}

// ---------- Visual Constitution (Bible) & Character Profiles ----------

export interface KeyDecision {
  id: string;
  topic: string;
  decision: string;
  rationale: string;
  status: '待决策' | '已锁定';
  owner: string;
  updatedAt: string;
}

export interface VisualConstitution {
  coreTheme: string;
  toneAndPacing: string;
  visualGrammar: string;
  colorScript: string;
  lightingRatio: string;
  colorTempSpec: string;
  focalLengthSpec: string;
  lightingRules: string;
  cameraRules: string;
  continuityRules: string;
  motifSystem?: MotifSystem;
  locked: boolean;
  confirmedAt?: string;
  keyDecisions: KeyDecision[];
}

export interface CharacterProfile {
  id: string;
  name: string;
  roleSummary: string;
  motivationFromScript: string;
  visualAnchorFromScript: string;
  linkedAssetId?: string;
  sourceQuote: string;
  want?: string;
  need?: string;
  arc?: string;
  contradiction?: string;
}

// ---------- Assets ----------

export type AssetType = 'character' | 'location' | 'prop' | 'wardrobe' | 'visual_ref';
export type AssetStatus = '草稿' | '审核中' | '已定版';

export interface AssetAttachment {
  id: string;
  name: string;
  url: string;
  storageKey?: string;
  kind: 'image' | 'document';
  uploadedAt: string;
}

export interface Asset {
  id: string;
  code: string;
  name: string;
  type: AssetType;
  version: number;
  status: AssetStatus;
  /** Required alongside status==='已定版' & humanConfirmed for Greenlight Gate */
  referenceAuthority: string;
  humanConfirmed: boolean;
  tags: string[];
  summary: string;
  attributes: Record<string, string>;
  referenceImageUrl?: string;
  referenceStorageKey?: string;
  imagePrompt?: string;
  attachments: AssetAttachment[];
  staleReason?: string;
  updatedAt: string;
}

// ---------- Memory System & Continuity Sheet (PRD 3.3) ----------

export type MemoryCategory = 'identity' | 'spatial' | 'state' | 'decision';

export interface MemoryFact {
  id: string;
  category: MemoryCategory;
  subjectKey: string;
  subjectLabel: string;
  content: string;
  sourceRef: string; // Mandatory provenance e.g. "EP-01 / SC-01 / 人工确认"
  locked: boolean;
  episodeId?: string;
  archived?: boolean;
  createdAt: string;
}

export interface AppearanceRecord {
  id: string;
  episodeId: string;
  sceneId: string;
  assetId: string;
  assetName: string;
  stateSummary: string;
  sourceRef: string;
}

export interface RejectionRecord {
  id: string;
  targetArea: string;
  rejectedOption: string;
  reason: string;
  rejectedAt: string;
}

export interface MemoryProposal {
  id: string;
  category: MemoryCategory;
  subjectKey: string;
  subjectLabel: string;
  proposedContent: string;
  sourceRef: string;
  episodeId: string;
  conflictWithFactId?: string;
  conflictSummary?: string;
  status: 'pending' | 'accepted' | 'rejected';
  createdAt: string;
}

export interface ProjectMemory {
  facts: MemoryFact[];
  appearances: AppearanceRecord[];
  rejections: RejectionRecord[];
  pendingProposals: MemoryProposal[];
}

export interface ContinuitySheetItem {
  category: MemoryCategory | 'appearance';
  label: string;
  fact: string;
  sourceRef: string;
}

export interface ContinuitySheet {
  episodeId: string;
  generatedAt: string;
  castNames: string[];
  items: ContinuitySheetItem[];
  truncatedCount: number;
}

// ---------- Unfreeze Log & Checkpoints (PRD 3.4 & 3.6) ----------

export interface UnfreezeRecord {
  id: string;
  targetType: 'visual_constitution' | 'tone' | 'asset' | 'cartridge_swap';
  targetId: string;
  targetLabel: string;
  reason: string;
  impactedItems: string[];
  unfrozenAt: string;
}

export interface CheckpointRecord {
  id: string;
  level: StageLevel;
  episodeId?: string;
  stageId: PipelineStageId;
  status: 'in_progress' | 'completed' | 'needs_revision';
  artifactHash: string;
  completedUnits: string[];
  humanApproved: boolean;
  revisionCount: number;
  notes?: string;
  writtenAt: string;
}

// ---------- Episodes, Scenes, Shots, Takes, Prompts ----------

export interface Scene {
  id: string;
  order: number;
  title: string;
  locationAssetId: string;
  intExt: '内景' | '外景' | '内外景';
  timeOfDay: string;
  weather: string;
  lightingNote: string;
  dramaticGoal: string;
  spatialLayout: string;
  scriptSegment: string;
  referencedAssetIds: string[];
  /** 3.7: Scene-level variation must be explicitly declared to avoid QA drift alert */
  declaredVariation?: string;
  typeExtensions?: Record<string, string>;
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
export type EyelineDirection = '向画面右侧' | '向画面左侧' | '直视镜头' | '向下凝视' | '向上仰望';
export type ShotStatus = '规划中' | '待审' | '已定版';

export interface BlockingDiagramData {
  cameraX: number;
  cameraY: number;
  subjectX: number;
  subjectY: number;
  secondaryX?: number;
  secondaryY?: number;
  axisAngleDeg: number;
}

export interface PromptVersion {
  id: string;
  version: number;
  createdAt: string;
  author: string;
  note: string;
  sourceHash: string;
  isManualOverride: boolean;
  masterPrompt: string;
  negativeConstraints: string;
  continuityConstraints: string;
  /** Cached pure-English provider-specific prompts keyed by providerId */
  providerPromptsEn?: Record<string, { prompt: string; sourceHash: string }>;
}

export interface ShotTake {
  id: string;
  shotId: string;
  takeNumber: number;
  providerId: string;
  previewUrl?: string;
  videoUrl?: string;
  storageKey?: string;
  nodeId?: string;
  title?: string;
  canvasFilePath?: string;
  mediaBlobKey?: string;
  genSize?: string;
  durationSec?: number;
  kind?: 'image' | 'video';
  mediaNote: string;
  axisObserved: AxisSide;
  eyelineObserved: EyelineDirection;
  paletteAligned: boolean;
  assetConsistent: boolean;
  reviewStatus: 'pending' | 'approved' | 'rejected';
  rejectionReason?: string;
  reviewedAt?: string;
  createdAt: string;
}

export type NarrativeGroupType = 'montage' | 'progression' | 'causal' | 'contrast';

export interface Shot {
  id: string;
  code: string;
  sceneId: string;
  order: number;
  title: string;
  narrativeGroupId: string;
  narrativeGroupType?: NarrativeGroupType;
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
  linkedAssetIds: string[];
  assetStates?: Record<string, string>;
  status: ShotStatus;
  blocking: BlockingDiagramData;
  promptVersions: PromptVersion[];
  activePromptVersion: number;
  manualNegativeAdditions?: string;
  staleReason?: string;
  keyframeUrl?: string;
  keyframeStorageKey?: string;
  selectedTakeNodeId?: string;
  dialogue?: string;
  audioNotes?: string;
  typeExtensions?: Record<string, string>;
}

export interface Episode {
  id: string;
  order: number;
  title: string;
  inputScript: string;
  castAssetIds: string[];
  castConfirmed: boolean;
  continuitySheet?: ContinuitySheet;
  scenes: Scene[];
  shots: Shot[];
  takes: ShotTake[];
  stageRevisions: Partial<Record<PipelineStageId, number>>;
  settled: boolean;
  settledAt?: string;
  typeExtensions: Record<string, string>;
}

// ---------- Governance, QA, Skill Proposals & Providers ----------

export interface QAFixPayload {
  type:
    | 'lock_decision'
    | 'align_axis'
    | 'sync_shot_lighting'
    | 'link_scene_location'
    | 'normalize_wardrobe'
    | 'fix_shot_contradiction'
    | 'recompile_prompt'
    | 'declare_scene_variation';
  targetId: string;
  episodeId?: string;
  patchSummary: string;
  value?: string;
}

export interface QAIssue {
  id: string;
  ruleId: string;
  source: 'rule_engine' | 'cartridge_rule' | 'memory_audit' | 'dailies_review' | 'ai_review';
  category: string;
  severity: QASeverity;
  downgradedFromCritical?: boolean;
  title: string;
  fieldPath: string;
  targetType: 'project' | 'asset' | 'scene' | 'shot' | 'decision' | 'prompt' | 'memory' | 'take' | 'episode';
  targetId: string;
  episodeId?: string;
  targetLabel: string;
  evidence: string;
  suggestedFix: string;
  status: 'open' | 'acknowledged' | 'resolved';
  fixPayload?: QAFixPayload;
}

export interface SkillRecommendation {
  title: string;
  detail: string;
  targetField?: string;
  suggestedValue?: string;
}

export interface SkillProposal {
  skillId: string;
  skillName: string;
  cartridgeId: string;
  mode: 'gemini' | 'local_engine';
  summary: string;
  rationale: string;
  recommendations: SkillRecommendation[];
  continuityWarnings: string[];
  projectedInputKeys: string[];
  createdAt: string;
}

export interface SkillExecutionRecord {
  id: string;
  skillId: string;
  skillName: string;
  cartridgeId: string;
  mode: 'gemini' | 'local_engine';
  targetLabel: string;
  summary: string;
  appliedCount: number;
  skippedCount: number;
  skippedReasons: string[];
  executedAt: string;
}

export interface ProviderAdapterConfig {
  id: string;
  name: string;
  vendor: string;
  status: 'ready_mock' | 'standard' | 'prompt_compiler';
  supportedAspectRatios: string[];
  maxDurationSec: number;
  promptFormatNote: string;
  supportsNegativePrompt: boolean;
  supportsChineseNative: boolean;
  supportsReferenceImages: boolean;
}

export interface MockGenerationJob {
  id: string;
  projectId: string;
  episodeId: string;
  shotId: string;
  shotCode: string;
  providerId: string;
  providerName: string;
  promptVersion: number;
  adaptedPrompt: string;
  warnings: string[];
  status: 'validated_mock';
  createdAt: string;
}

export interface ActivityLogEntry {
  id: string;
  timestamp: string;
  actor: string;
  category:
    | 'project'
    | 'routing'
    | 'gate'
    | 'asset'
    | 'memory'
    | 'episode'
    | 'scene'
    | 'shot'
    | 'prompt'
    | 'dailies'
    | 'skill'
    | 'qa'
    | 'export'
    | 'provider';
  summary: string;
}

export interface StoryData {
  logline: string;
  synopsis: string;
  themeStatement: string;
  beats: { id: string; act: string; title: string; summary: string }[];
}

export interface StageReviewFinding {
  severity: 'critical' | 'suggestion' | 'investigation';
  field: string;
  message: string;
  proposedFix?: string;
}

export interface Project {
  id: string;
  schemaVersion: '1.1';
  /** null = Bare Machine Mode (PRD 6.1 Step 1) */
  cartridgeId: string | null;
  /** Pinned cartridge semver at insert time (PRD 5.1 & 5.7) */
  cartridgeVersion: string | null;
  /** Immutable snapshot of pinned cartridge so pouch edits/new versions NEVER affect in-production projects */
  pinnedCartridgeSnapshot?: SkillCartridge;
  title: string;
  englishTitle: string;
  synopsis: string;
  targetDurationSec: number;
  aspectRatio: '16:9' | '2.39:1' | '9:16' | '4:3';
  status: ProjectStatus;
  currentStage: PipelineStageId;
  activeEpisodeId: string;
  createdAt: string;
  updatedAt: string;

  // Project-level Prep & Governance artifacts
  routingTags: RoutingTags;
  routingSheet: RoutingSheet;
  toneOptions: ToneDirectionOption[];
  selectedToneId: string;
  selectedToneLocked: boolean;
  visualConstitution: VisualConstitution;
  characterProfiles: CharacterProfile[];
  assets: Asset[];
  story: StoryData;
  memory: ProjectMemory;
  unfreezeRecords: UnfreezeRecord[];
  checkpoints: CheckpointRecord[];
  checkpointHistory: CheckpointRecord[];
  typeExtensions: Record<string, string>;

  // Episode-level Shooting artifacts
  episodes: Episode[];

  // Audit & Execution Records
  qaIssues: QAIssue[];
  skillHistory: SkillExecutionRecord[];
  mockJobs: MockGenerationJob[];
  activityLog: ActivityLogEntry[];
  canvasBinding?: CanvasBinding;
  deliverables?: DeliverableItem[];
  /** User's preferred video provider adapter ID for prompt compilation & Canvas video sync */
  preferredProviderId?: string;
  stylePlaybook?: StylePlaybook;
  stageReviewEnabled?: boolean;
  reviewBudget?: number;
  reviewWallTimeMinutes?: number;
  stageReviewFindings?: StageReviewFinding[];
}

// ---------- Cartridge Pouch, Workshop & AI Drafting (PRD v1.2 / v1.3 Section 5) ----------

export type CartridgePieceKey =
  | 'manifest'
  | 'schema'
  | 'routing'
  | 'budget'
  | 'qa_rules'
  | 'experts';

export interface CartridgeValidationError {
  piece: CartridgePieceKey;
  fieldPath: string;
  message: string;
}

export interface SandboxTrialStep {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
  culpritPiece?: CartridgePieceKey;
}

export interface SandboxTrialReport {
  cartridgeId: string;
  version: string;
  passed: boolean;
  executedAt: string;
  steps: SandboxTrialStep[];
}

export interface MountPointGapReport {
  id: string;
  requestedCapability: string;
  missingMountPoint: string;
  explanation: string;
  reportedAt: string;
}

export type AICartridgeAssistMode =
  | 'full_draft'
  | 'derive_diff'
  | 'single_piece'
  | 'validation_explain'
  | 'trial_diagnose';

export interface AICartridgeChangeItem {
  id: string;
  piece: CartridgePieceKey;
  action: 'add' | 'modify' | 'remove';
  title: string;
  detail: string;
  /** Partial patch applied to cartridge when checked by user */
  patch?: Partial<SkillCartridge>;
}

export interface AICartridgeProposal {
  mode: AICartridgeAssistMode;
  source: 'gemini' | 'local_spec_engine';
  summary: string;
  clarifyingQuestions?: { id: string; question: string; placeholder: string }[];
  changes: AICartridgeChangeItem[];
  budgetPendingCalibration: boolean;
  mountPointGap?: MountPointGapReport;
  createdAt: string;
}

// ---------- AI-Driven Structured Production Generation Proposals (Proposal-Only) ----------

export interface AIPrepAssetDraft {
  code: string;
  name: string;
  type: AssetType;
  summary: string;
  referenceAuthority: string;
  tags: string[];
  attributes: { key: string; value: string }[];
}

export interface AIPrepProposal {
  summary: string;
  model: string;
  createdAt: string;
  routingRecommendation?: {
    genrePrimary: string;
    emotionPrimary: string;
    formatPrimary: string;
    constraintTags: string[];
    rationale: string;
  };
  visualConstitutionDraft?: {
    coreTheme: string;
    toneAndPacing: string;
    visualGrammar: string;
    colorScript: string;
    lightingRatio: string;
    colorTempSpec: string;
    focalLengthSpec: string;
    lightingRules: string;
    cameraRules: string;
    continuityRules: string;
  };
  projectExtensionsDraft?: { key: string; value: string }[];
  characterProfiles: {
    name: string;
    roleInStory: string;
    motivation: string;
    visualAnchor: string;
    sourceQuote: string;
    want?: string;
    need?: string;
    arc?: string;
    contradiction?: string;
  }[];
  assetsDraft: AIPrepAssetDraft[];
}

export interface AISceneDraft {
  id: string;
  title: string;
  locationAssetId: string;
  intExt: '内景' | '外景' | '内外景';
  timeOfDay: string;
  weather: string;
  lightingNote: string;
  dramaticGoal: string;
  spatialLayout: string;
  scriptSegment: string;
  referencedAssetIds: string[];
}

export interface AISceneBreakdownProposal {
  episodeId: string;
  summary: string;
  model: string;
  createdAt: string;
  recommendedCastAssetIds: string[];
  episodeExtensionsDraft?: { key: string; value: string }[];
  scenes: AISceneDraft[];
}

export interface AIShotDraft {
  title: string;
  narrativeGroupId: string;
  narrativeGroupType?: NarrativeGroupType;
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
  dialogue?: string;
  audioNotes?: string;
  linkedAssetIds: string[];
  assetStates?: Record<string, string>;
  blocking?: BlockingDiagramData;
  /** Pure-English MiniMax H3 prompt emitted directly during storyboard generation */
  minimaxH3PromptEn?: string;
  normalizationWarnings?: string[];
}

export interface AIShotStoryboardProposal {
  episodeId: string;
  sceneId: string;
  summary: string;
  model: string;
  createdAt: string;
  shots: AIShotDraft[];
}

export type AIProviderType = 'gemini' | 'openai' | 'anthropic';

export interface AIModelConfig {
  provider: AIProviderType;
  model: string;
  baseUrl?: string;
  /** Third-party BYOK key: held in React memory only, never persisted to localStorage */
  apiKey?: string;
}

export interface AIProviderStatusItem {
  id: AIProviderType;
  label: string;
  protocol: string;
  configured: boolean;
  defaultModel: string;
  defaultBaseUrl?: string;
  endpointHost: string;
  presetModels: string[];
  requiredEnvVar: string;
  optionalEnvVars: string[];
}

// ---------- Canvas & Local Media / ComfyUI ----------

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

export type MediaEngineId = 'muse' | 'gemini-web' | 'agy' | 'comfyui';

export interface MediaConfig {
  defaultImageEngine: MediaEngineId;
  defaultVideoEngine: 'muse' | 'comfyui';
  agyImageModel: string;
  geminiWebEnabled: boolean;
  comfyuiUrl: string;
  comfyuiDir: string;
  comfyuiAutoLaunch: boolean;
  comfyuiActiveWorkflows: Record<string, string>;
}

export type ComfyWorkflowCapability = 't2i' | 'i2i' | 'i2v' | 'fl2v';

export interface ComfyBindingTarget {
  nodeId: string;
  input: string;
  mode: 'placeholder' | 'title' | 'fallback' | 'manual';
  transform?: string;
}

export interface ComfySlotBindings {
  prompt?: ComfyBindingTarget;
  negative?: ComfyBindingTarget;
  seed?: ComfyBindingTarget;
  steps?: ComfyBindingTarget;
  width?: ComfyBindingTarget;
  height?: ComfyBindingTarget;
  ratio?: ComfyBindingTarget;
  duration?: ComfyBindingTarget;
  firstFrame?: ComfyBindingTarget;
  lastFrame?: ComfyBindingTarget;
  refImages?: ComfyBindingTarget[];
}

export interface ComfyModelFieldStatus {
  nodeId: string;
  classType: string;
  input: string;
  currentModel: string;
  exists: boolean;
  options: string[];
}

export interface ComfyNodeInputSummary {
  name: string;
  valuePreview: string;
  isLink: boolean;
  linkedFrom: string | null;
  valueType: 'string' | 'number' | 'boolean' | 'link' | 'unknown';
}

export interface ComfyNodeSummary {
  nodeId: string;
  classType: string;
  displayName: string;
  title: string | null;
  bgcolor: string | null;
  inputs: ComfyNodeInputSummary[];
  outputs: string[];
  downstream: string[];
}

export interface ComfyWorkflowProfile {
  id: string;
  name: string;
  capability: ComfyWorkflowCapability;
  source: 'builtin' | 'custom';
  bindings: ComfySlotBindings;
  modelOverrides: Record<string, string>;
  status: 'ready' | 'not_ready';
  issues: string[];
  missingNodes: string[];
  modelFields: ComfyModelFieldStatus[];
  nodes: ComfyNodeSummary[];
  lastDurationMs?: number | null;
  updatedAt: number;
}

export type ComfyConnectionTarget =
  | { kind: 'ssh'; name: string; host: string; port: number; service?: string }
  | { kind: 'url'; name: string; url: string };

export type ComfyServiceState =
  | 'unverified'
  | 'connecting'
  | 'starting'
  | 'connected'
  | 'service_unavailable'
  | 'disconnected'
  | 'recovering';

export interface ComfyRemoteDeviceStatus {
  connection: 'connected' | 'ssh_unavailable' | 'unreachable';
  checkedAt: string;
  system: { name: string | null; platform: string | null; availableMemoryMiB: number | null };
  gpu: {
    state: 'available' | 'busy' | 'unavailable';
    devices: Array<{
      id: string;
      name: string;
      totalMiB: number;
      usedMiB: number;
      freeMiB: number;
      utilization: number;
    }>;
  };
  service: 'running' | 'stopped' | 'starting' | 'failed' | 'unknown' | 'unconfigured';
  startup: { allowed: boolean; reason: string | null };
  diagnostics: string[];
}

export interface ComfyConnectionProfile {
  id: string;
  target: ComfyConnectionTarget;
  serviceState: ComfyServiceState;
  device: ComfyRemoteDeviceStatus | null;
  error: string | null;
}

export interface ComfyConnectionsSnapshot {
  activeProfileId: string;
  name: string;
  address: string;
  kind: 'ssh' | 'url';
  state: ComfyServiceState;
  error: string | null;
  profiles: ComfyConnectionProfile[];
}

export interface ComfyStatus {
  state: 'loading' | 'ready' | 'not_ready';
  url: string;
  comfyDir: string;
  detectedDir: string | null;
  running: boolean;
  managedByUs: boolean;
  vramTotalMb: number | null;
  vramFreeMb: number | null;
  objectInfoLoaded: boolean;
  nodeCount: number;
  freevideoActive?: boolean;
  extraModelPaths?: string[];
  message: string;
  connection?: ComfyConnectionsSnapshot;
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
  progress?: {
    phase: 'queued' | 'running' | 'collecting';
    label: string;
    detail: string;
    percent: number | null;
    nodeId: string | null;
    queueRemaining: number | null;
    updatedAt: string;
  } | null;
  createdAt: number;
  updatedAt: number;
}


