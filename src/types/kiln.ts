export type ModuleTab =
  | 'chat'
  | 'code'
  | 'studio'
  | 'voice'
  | 'compare'
  | 'benchmark'
  | 'models'
  | 'settings';

export type ThemeMode = 'light' | 'dark';

export type EngineKind = 'kilnEngine' | 'ollama' | 'lmStudio' | 'llamaCpp' | 'custom';

export type EngineStatus = 'running' | 'stopped' | 'notInstalled' | 'offline';

export interface ApiModelOption {
  id: string;
  name: string;
  provider: 'openai' | 'anthropic' | 'gemini' | 'openrouter';
  baseUrl: string;
  contextWindow: number;
  supportsVision: boolean;
  supportsTools: boolean;
}

export interface ThreadTokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ActiveModelInfo {
  id: string;
  name: string;
  engine:
    | 'kilnEngine'
    | 'ollama'
    | 'lmStudio'
    | 'llamacpp'
    | 'custom'
    | 'openai'
    | 'anthropic'
    | 'gemini'
    | 'openrouter';
  baseUrl?: string;
  local: boolean;
  uncensored?: boolean;
  supportsVision?: boolean;
  contextWindow?: number;
}

export type FitStatus = 'fitsVram' | 'partialOffload' | 'tooLarge';

export type ModelFilter = 'all' | 'installed' | 'uncensored' | 'coding' | 'vision' | 'fitsGpu';

export type ModelsCategory = 'chat' | 'image' | 'video' | 'loras';

export interface HfGgufFile {
  modelId: string;
  repoId: string;
  filename: string;
  quant: string;
  sizeBytes: number;
  downloadUrl: string;
}

export interface MemoryRecord {
  id: string;
  content: string;
  category: string;
  enabled: boolean;
  createdAt: number;
}

export interface AllowedCommandRecord {
  id: string;
  prefix: string;
  createdAt: number;
}

export interface AgentChangeRecord {
  id: string;
  workspacePath: string;
  filePath: string;
  summary: string;
  createdAt: number;
}

export interface WatcherRecord {
  id: string;
  name: string;
  prompt: string;
  workspacePath?: string | null;
  intervalMinutes: number;
  enabled: boolean;
  lastRunAt?: number | null;
  lastOutput?: string | null;
  createdAt: number;
}

export interface AgentSkillRecord {
  id: string;
  name: string;
  description: string;
  content: string;
  enabled: boolean;
  createdAt: number;
}

export interface DiscoveredGithubSkill {
  name: string;
  description: string;
  path: string;
  rawUrl: string;
  contentPreview: string;
}

export interface DiscoveredGithubMcp {
  name: string;
  packageName: string;
  command: string;
  args: string[];
  description: string;
}

export interface GithubRepoPreview {
  repoId: string;
  branch: string;
  skills: DiscoveredGithubSkill[];
  mcpPlugin: DiscoveredGithubMcp | null;
}

export interface SubAgentRecord {
  id: string;
  name: string;
  description: string;
  modelId?: string | null;
  systemPrompt: string;
  enabled: boolean;
  createdAt: number;
}

export interface BenchmarkRunRecord {
  id: string;
  modelId: string;
  engine: string;
  promptName: string;
  ttftMs: number;
  tokensPerSec: number;
  totalTokens: number;
  peakVramMb?: number | null;
  createdAt: number;
}

export type BenchmarkPresetId = 'reasoning' | 'coding' | 'summarization' | 'custom';

export interface CompareSlotState {
  modelKey: string;
  thinking: string;
  content: string;
  ttftMs: number | null;
  tokensPerSec: number | null;
  totalTokens: number;
  done: boolean;
  running: boolean;
  error: string | null;
}

export interface CompareDeltaEvent {
  runId: string;
  slot: 'a' | 'b';
  thinkingDelta: string;
  contentDelta: string;
  ttftMs?: number | null;
  tokensPerSec?: number | null;
  totalTokens: number;
  done: boolean;
  error?: string | null;
}

export interface HardwareTelemetry {
  cpuName: string;
  ramTotalMb: number;
  ramUsedMb: number;
  gpuName: string | null;
  vramTotalMb: number | null;
  vramUsedMb: number | null;
}

export interface GpuDeviceOption {
  id: string;
  label: string;
  vramTotalMb: number | null;
}

export interface ChatBackupRestoreSummary {
  threadsRestored: number;
  messagesRestored: number;
  skipped: number;
}

export interface TelemetrySnapshot {
  engineStatus: string;
  gpuName: string;
  vramUsedMb: number;
  vramTotalMb: number;
  ramUsedMb?: number;
  ramTotalMb?: number;
  tokensPerSec: number | null;
  offlineMode: boolean;
}

export interface DetectedEngine {
  kind: EngineKind;
  name: string;
  baseUrl: string;
  status: EngineStatus;
  models: string[];
}

export interface CustomAiProvider {
  id: string;
  name: string;
  baseUrl: string;
  apiKey?: string | null;
  enabled: boolean;
}

export interface UnusedModelEntry {
  id: string;
  name: string;
  filePath: string;
  sizeBytes: number;
  isExternal: boolean;
}

export interface StorageInfo {
  modelsDir: string;
  mediaDir: string;
  totalModelsBytes: number;
  customModelsDir: string;
}

export interface ComfyUiNodePackStatus {
  id: string;
  name: string;
  description: string;
  installed: boolean;
  path: string;
}

export interface CatalogModel {
  id: string;
  name: string;
  family: string;
  description: string;
  sizeMb: number;
  hfUrl: string;
  mmprojUrl?: string | null;
  ollamaTag: string;
  isUncensored: boolean;
  supportsVision: boolean;
  supportsNativeTools: boolean;
  tags: string[];
  fitStatus: FitStatus;
}

export interface LocalModelRecord {
  id: string;
  name: string;
  engine: string;
  filePath?: string | null;
  mmprojPath?: string | null;
  sizeBytes: number;
  supportsVision: boolean;
  supportsNativeTools: boolean;
  isUncensored: boolean;
  createdAt: number;
}

export interface DownloadProgressEvent {
  id: string;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  status: string;
}

export interface EngineInstallProgressEvent {
  stage: string;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  status: string;
}

export interface PersonaRecord {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  createdAt: number;
}

export interface ThreadRecord {
  id: string;
  title: string;
  mode: string;
  workspaceId?: string | null;
  modelId?: string | null;
  personaId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface MessageRecord {
  id: string;
  threadId: string;
  role: string;
  content: string;
  thinking?: string | null;
  attachmentsJson?: string | null;
  toolCallsJson?: string | null;
  tokensPerSec?: number | null;
  createdAt: number;
}

export interface DocumentRecord {
  id: string;
  threadId: string;
  filename: string;
  mimeType: string;
  charCount: number;
  createdAt: number;
}

export interface ChatDeltaEvent {
  threadId: string;
  thinkingDelta: string;
  contentDelta: string;
  tokensPerSec?: number | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  totalTokens?: number | null;
  done: boolean;
  error?: string | null;
}

export interface ArtifactContent {
  title: string;
  language: string;
  content: string;
}

export interface FileTreeNode {
  name: string;
  path: string;
  isDir: boolean;
  children?: FileTreeNode[] | null;
}

export interface WorkspaceSearchHit {
  path: string;
  lineNumber: number;
  lineText: string;
}

export interface WorkspaceGitChange {
  path: string;
  status: string;
}

export interface WorkspaceGitStatus {
  isRepo: boolean;
  branch: string;
  changes: WorkspaceGitChange[];
}

export interface GitCommitEntry {
  hash: string;
  relativeTime: string;
  message: string;
}

export interface DiffLine {
  kind: 'context' | 'add' | 'del';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface DiffHunk {
  id: number;
  oldStart: number;
  oldLen: number;
  newStart: number;
  newLen: number;
  lines: DiffLine[];
}

export interface OpenFileTab {
  path: string;
  name: string;
  content: string;
  savedContent: string;
  isDirty: boolean;
}

export interface PendingDiff {
  filePath: string;
  original: string;
  proposed: string;
  hunks: DiffHunk[];
  permissionRequestId?: string;
}

export type AgentMode = 'ask' | 'plan' | 'agent';

export type AgentStepStatus = 'pending' | 'in_progress' | 'done' | 'error';

export interface AgentStep {
  id: string;
  title: string;
  status: AgentStepStatus;
}

export type PermissionDecision =
  | { kind: 'approveAll' }
  | { kind: 'approveHunks'; hunkIds: number[] }
  | { kind: 'reject'; reason: string | null };

export interface PermissionRequestItem {
  runId: string;
  requestId: string;
  toolName: string;
  description: string;
  arguments: Record<string, unknown>;
  filePath: string | null;
  original: string | null;
  proposed: string | null;
  hunks: DiffHunk[] | null;
}

export type AgentEvent =
  | { kind: 'stepsUpdated'; runId: string; steps: AgentStep[] }
  | { kind: 'delta'; runId: string; thinkingDelta: string; contentDelta: string }
  | ({ kind: 'permissionRequest' } & PermissionRequestItem)
  | { kind: 'toolResult'; runId: string; toolCallId: string; toolName: string; ok: boolean; output: string }
  | { kind: 'commandOutput'; runId: string; toolCallId: string; line: string }
  | {
      kind: 'done';
      runId: string;
      finalContent: string;
      cancelled: boolean;
      promptTokens?: number | null;
      completionTokens?: number | null;
      totalTokens?: number | null;
    }
  | { kind: 'error'; runId: string; message: string };

export type SettingsCategory =
  | 'general'
  | 'backends'
  | 'appearance'
  | 'engines'
  | 'remote'
  | 'agent'
  | 'mcp'
  | 'data';

export type SettingsSection =
  | 'general'
  | 'backends'
  | 'appearance'
  | 'engines'
  | 'remote'
  | 'agent'
  | 'mcp'
  | 'privacy';

export type AgentSettingsSubSection =
  | 'overview'
  | 'personas'
  | 'memory'
  | 'permissions'
  | 'changes'
  | 'watchers'
  | 'skills'
  | 'allowedCommands'
  | 'subAgents'
  | 'searchProvider'
  | 'computerControl';

export interface ComputerControlStatus {
  enabled: boolean;
  allowedApps: string[];
  activeWindowTitle: string;
  blockedWindowsNote: string;
}

export interface ComputerScreenshotResult {
  width: number;
  height: number;
  activeWindowTitle: string;
  blocked: boolean;
  base64Png: string;
}

export type ComputerAction =
  | { kind: 'click'; x: number; y: number; button?: 'left' | 'right' | 'middle' }
  | { kind: 'doubleClick'; x: number; y: number }
  | { kind: 'move'; x: number; y: number }
  | { kind: 'scroll'; deltaY: number }
  | { kind: 'typeText'; text: string }
  | { kind: 'hotkey'; keys: string };

export interface LocalApiStatus {
  running: boolean;
  port: number;
  token: string;
  baseUrl: string;
}

export interface RemoteConnectedDevice {
  id: string;
  deviceName: string;
  pairedAt: number;
  lastSeenAt: number;
  remoteIp: string;
}

export interface RemotePermissionsConfig {
  filesystemAccess: boolean;
  downloadsAndInstalls: boolean;
  processControl: boolean;
  shellAndCodeExecution: boolean;
  createMedia: boolean;
}

export type RemoteCapability = 'chat' | 'webTools' | 'files' | 'terminal' | 'create';

export interface RemotePreferences {
  phoneTabName: string;
  shareNewChatsWithPhones: boolean;
  permissions: RemotePermissionsConfig;
  defaultPhoneCapabilities: RemoteCapability[];
}

export interface RemoteAccessStatus {
  running: boolean;
  port: number;
  lanUrl: string;
  tunnelUrl: string | null;
  tunnelRunning: boolean;
  cloudflaredAvailable: boolean;
  passcode: string;
  connectedDevices: RemoteConnectedDevice[];
}

export interface McpServerRecord {
  id: string;
  name: string;
  command: string;
  argsJson: string;
  envJson: string;
  enabled: boolean;
}

export interface McpToolSpec {
  server: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export type StudioLane = 'image' | 'video' | 'music' | 'model3d' | 'characters';

export type StudioGalleryFilter = 'all' | 'image' | 'video' | 'music' | '3d';

export type ComfyStatusKind =
  | 'externalRunning'
  | 'managedRunning'
  | 'installedStopped'
  | 'notInstalled';

export interface ComfyUiStatus {
  status: ComfyStatusKind;
  baseUrl: string;
  isManaged: boolean;
  installDir: string;
  vramMode: string;
}

export interface MediaArtifact {
  url: string;
  targetSubdir: string;
  filename: string;
  sizeMb: number;
}

export interface MediaCatalogEntry {
  id: string;
  name: string;
  lane: string;
  description: string;
  totalSizeMb: number;
  isUncensored: boolean;
  requiredNodes: string[];
  artifacts: MediaArtifact[];
  fitStatus: FitStatus;
  installed?: boolean;
}

export interface LocalLoraFile {
  filename: string;
  path: string;
  sizeMb: number;
}

export interface LoraPreview {
  id: string;
  name: string;
  description: string;
  baseModel: string;
  filename: string;
  sizeBytes: number;
  downloadUrl: string;
  source: string;
}

export interface LoraSelection {
  filename: string;
  strengthModel: number;
  strengthClip: number;
}

export interface StudioGenerationRecord {
  id: string;
  lane: string;
  prompt: string;
  negativePrompt?: string | null;
  modelName: string;
  lorasJson: string;
  paramsJson: string;
  outputPath: string;
  mimeType: string;
  seed?: number | null;
  createdAt: number;
}

export interface StudioCharacterRecord {
  id: string;
  name: string;
  triggerWord: string;
  baseModel: string;
  loraPath: string;
  sampleImagePath?: string | null;
  status: string;
  createdAt: number;
}

export interface StudioProgressEvent {
  jobId: string;
  step: number;
  maxSteps: number;
  status: string;
  previewDataUrl?: string | null;
}

export interface ComfyInstallProgressEvent {
  stage: string;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  status: string;
}

export interface MediaDownloadProgressEvent {
  id: string;
  artifactIndex: number;
  artifactCount: number;
  filename: string;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  status: string;
}

export interface CustomNodeLogEvent {
  nodeId: string;
  line: string;
  stream: string;
}

export interface CharacterTrainRequest {
  name: string;
  triggerWord: string;
  baseModel: string;
  datasetDir: string;
  steps: number;
  learningRate: number;
  networkDim?: number | null;
}

export interface CharacterTrainProgressEvent {
  characterId: string;
  step: number;
  totalSteps: number;
  status: string;
  message: string;
}

export interface WorkflowRequest {
  lane: StudioLane;
  submode: string;
  prompt: string;
  negativePrompt?: string | null;
  checkpoint: string;
  loras: LoraSelection[];
  width: number;
  height: number;
  steps: number;
  cfg: number;
  seed?: number | null;
  denoise?: number | null;
  inputImage?: string | null;
  maskImage?: string | null;
  durationSec?: number | null;
  fps?: number | null;
  frames?: number | null;
  endImage?: string | null;
  scenes?: string[] | null;
  customWorkflowJson?: string | null;
}

export interface VoiceProfile {
  id: string;
  name: string;
  accent: string;
  piperModel: string;
}

export interface VoiceStatus {
  installed: boolean;
  selectedVoice: string;
  availableVoices: VoiceProfile[];
  downloadSizeMb: number;
  spaceNeededMb: number;
  freeSpaceGb: number;
  installDir: string;
}

export interface VoiceInstallProgressEvent {
  stage: string;
  percent: number;
  status: string;
}

export interface VoiceTranscriptTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: number;
}

export type DictationEngine = 'faster-whisper' | 'parakeet' | 'external-http' | 'kiln-engine';

export type TtsEngine = 'voice' | 'piper-neural' | 'external-http' | 'kiln-engine';

export type TalkMode = 'hands-free' | 'push-to-talk';

export interface VoiceSpeechPreferences {
  dictationEngine: DictationEngine;
  ttsEngine: TtsEngine;
  talkMode: TalkMode;
  micThreshold: number;
  dontListenWhileSpeaking: boolean;
  enableReadAloud: boolean;
  selectedMicId: string;
  piperVoice: string;
}

export type ChatImportSource = 'auto' | 'chatgpt' | 'claude' | 'gemini';

export interface ChatImportSummary {
  source: string;
  threadsImported: number;
  messagesImported: number;
  skipped: number;
}
