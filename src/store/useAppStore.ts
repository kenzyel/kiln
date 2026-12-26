import { create } from 'zustand';
import type {
  ActiveModelInfo,
  AgentSettingsSubSection,
  ApiModelOption,
  ArtifactContent,
  BenchmarkPresetId,
  BenchmarkRunRecord,
  CatalogModel,
  ComfyUiStatus,
  CompareSlotState,
  DetectedEngine,
  DocumentRecord,
  FileTreeNode,
  HfGgufFile,
  LocalApiStatus,
  LocalLoraFile,
  LocalModelRecord,
  MessageRecord,
  ModelFilter,
  ModelsCategory,
  ModuleTab,
  OpenFileTab,
  PendingDiff,
  PersonaRecord,
  SettingsCategory,
  SettingsSection,
  StudioCharacterRecord,
  StudioGalleryFilter,
  StudioGenerationRecord,
  StudioLane,
  TelemetrySnapshot,
  ThemeMode,
  ThreadRecord,
  ThreadTokenUsage,
  VoiceStatus,
  VoiceTranscriptTurn,
} from '../types/kiln';

const THEME_STORAGE_KEY = 'kiln.theme';

export function normalizeRelPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

function readInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') {
    return 'dark';
  }
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'dark' || stored === 'light') {
      return stored;
    }
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return 'dark';
}

function applyTheme(theme: ThemeMode): void {
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', theme);
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage persistence errors.
    }
  }
}

export interface AppState {
  activeTab: ModuleTab;
  setActiveTab: (tab: ModuleTab) => void;
  sidebarOpen: boolean;
  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;
  theme: ThemeMode;
  toggleTheme: () => void;
  setTheme: (theme: ThemeMode) => void;
  onboardingOpen: boolean;
  setOnboardingOpen: (open: boolean) => void;
  activeModel: ActiveModelInfo | null;
  setActiveModel: (model: ActiveModelInfo | null) => void;
  telemetry: TelemetrySnapshot;
  setTelemetry: (telemetry: TelemetrySnapshot) => void;
  modelFilter: ModelFilter;
  setModelFilter: (filter: ModelFilter) => void;
  modelsCategory: ModelsCategory;
  setModelsCategory: (category: ModelsCategory) => void;
  engines: DetectedEngine[];
  setEngines: (engines: DetectedEngine[]) => void;
  catalogModels: CatalogModel[];
  setCatalogModels: (models: CatalogModel[]) => void;
  localModels: LocalModelRecord[];
  hfTransfer: {file: HfGgufFile; stage:'downloading'|'error'|'done'|'cancelled'; message?:string} | null;
  setLocalModels: (models: LocalModelRecord[]) => void;
  apiModels: ApiModelOption[];
  setApiModels: (models: ApiModelOption[]) => void;
  threadTokenUsage: Record<string, ThreadTokenUsage>;
  recordThreadTokenUsage: (threadId: string, usage: ThreadTokenUsage) => void;
  threads: ThreadRecord[];
  setThreads: (threads: ThreadRecord[]) => void;
  activeThreadId: string | null;
  setActiveThreadId: (id: string | null) => void;
  personas: PersonaRecord[];
  setPersonas: (personas: PersonaRecord[]) => void;
  activePersonaId: string | null;
  setActivePersonaId: (id: string | null) => void;
  messagesByThread: Record<string, MessageRecord[]>;
  setThreadMessages: (threadId: string, messages: MessageRecord[]) => void;
  documentsByThread: Record<string, DocumentRecord[]>;
  setThreadDocuments: (threadId: string, docs: DocumentRecord[]) => void;
  activeArtifact: ArtifactContent | null;
  setActiveArtifact: (artifact: ArtifactContent | null) => void;
  streamingThreadId: string | null;
  setStreamingThreadId: (threadId: string | null) => void;
  streamingThinking: string;
  streamingContent: string;
  appendStreamingDelta: (thinkingDelta: string, contentDelta: string) => void;
  resetStreamingBuffers: () => void;
  chatContextLength: number;
  setChatContextLength: (length: number) => void;
  chatThinkingEnabled: boolean;
  setChatThinkingEnabled: (enabled: boolean) => void;
  chatTemperature: number;
  setChatTemperature: (temperature: number) => void;
  chatTopP: number;
  setChatTopP: (topP: number) => void;
  chatWebSearchEnabled: boolean;
  setChatWebSearchEnabled: (enabled: boolean) => void;
  chatJobThreadId: string | null;
  chatShortcut: 'persona' | 'memory' | 'model' | 'documents' | null;
  chatAgentMode: boolean;
  setChatAgentMode: (enabled: boolean) => void;
  chatMemoryEnabled: boolean;
  setChatMemoryEnabled: (enabled: boolean) => void;
  activeWorkspace: string | null;
  setActiveWorkspace: (workspace: string | null) => void;
  workspaceFiles: FileTreeNode[];
  setWorkspaceFiles: (files: FileTreeNode[]) => void;
  openFiles: OpenFileTab[];
  activeFilePath: string | null;
  setActiveFilePath: (path: string | null) => void;
  openFile: (file: { path: string; name: string; content: string }) => void;
  updateFileContent: (path: string, content: string) => void;
  markFileSaved: (path: string, savedContent?: string) => void;
  discardFileChanges: (path: string) => void;
  closeFile: (path: string) => void;
  renameOpenFile: (oldPath: string, newPath: string, newName: string) => void;
  closeFilesUnderPath: (targetPath: string) => void;
  editorTargetLine: { path: string; line: number; seq: number } | null;
  jumpToEditorLine: (path: string, line: number) => void;
  pendingDiff: PendingDiff | null;
  setPendingDiff: (diff: PendingDiff | null) => void;
  activeGitDiff: { path: string; diff: string } | null;
  setActiveGitDiff: (diff: { path: string; diff: string } | null) => void;
  codeAgentPaneOpen: boolean;
  setCodeAgentPaneOpen: (open: boolean) => void;
  toggleCodeAgentPane: () => void;
  agentPromptAttachment: { path: string; nonce: number } | null;
  attachFileToAgent: (path: string) => void;
  clearAgentPromptAttachment: () => void;
  resolvedPermissions: Record<string, 'approved' | 'rejected'>;
  markPermissionResolved: (requestId: string, status: 'approved' | 'rejected') => void;
  settingsCategory: SettingsCategory;
  setSettingsCategory: (category: SettingsCategory) => void;
  settingsSection: SettingsSection;
  setSettingsSection: (section: SettingsSection) => void;
  agentSubSection: AgentSettingsSubSection;
  setAgentSubSection: (subSection: AgentSettingsSubSection) => void;
  localApiStatus: LocalApiStatus;
  setLocalApiStatus: (status: LocalApiStatus) => void;
  selectedMediaId: string | null;
  activeStudioLane: StudioLane;
  setActiveStudioLane: (lane: StudioLane) => void;
  studioGalleryFilter: StudioGalleryFilter;
  setStudioGalleryFilter: (filter: StudioGalleryFilter) => void;
  comfyStatus: ComfyUiStatus | null;
  setComfyStatus: (status: ComfyUiStatus | null) => void;
  studioGenerations: StudioGenerationRecord[];
  setStudioGenerations: (generations: StudioGenerationRecord[]) => void;
  studioCharacters: StudioCharacterRecord[];
  setStudioCharacters: (characters: StudioCharacterRecord[]) => void;
  localLoras: LocalLoraFile[];
  setLocalLoras: (loras: LocalLoraFile[]) => void;
  mediaDrawerOpen: boolean;
  setMediaDrawerOpen: (open: boolean) => void;
  studioBusy: boolean;
  setStudioBusy: (busy: boolean) => void;
  compareSequentialVramSafe: boolean;
  setCompareSequentialVramSafe: (safe: boolean) => void;
  activeCompareRunId: string | null;
  setActiveCompareRunId: (runId: string | null) => void;
  compareSlots: { a: CompareSlotState; b: CompareSlotState };
  setCompareSlot: (slot: 'a' | 'b', updater: (prev: CompareSlotState) => CompareSlotState) => void;
  resetCompareOutputs: () => void;
  benchmarkPreset: BenchmarkPresetId;
  setBenchmarkPreset: (preset: BenchmarkPresetId) => void;
  benchmarkRuns: BenchmarkRunRecord[];
  setBenchmarkRuns: (runs: BenchmarkRunRecord[]) => void;
  voiceStatus: VoiceStatus | null;
  setVoiceStatus: (status: VoiceStatus | null) => void;
  voiceUseBrowserSpeech: boolean;
  setVoiceUseBrowserSpeech: (enabled: boolean) => void;
  voiceSelectedProfile: string;
  setVoiceSelectedProfile: (voiceId: string) => void;
  voiceTranscript: VoiceTranscriptTurn[];
  appendVoiceTurn: (turn: VoiceTranscriptTurn) => void;
  clearVoiceTranscript: () => void;
}

function emptyCompareSlot(modelKey = ''): CompareSlotState {
  return {
    modelKey,
    thinking: '',
    content: '',
    ttftMs: null,
    tokensPerSec: null,
    totalTokens: 0,
    done: false,
    running: false,
    error: null,
  };
}

export const useAppStore = create<AppState>((set) => ({
  activeTab: 'chat',
  setActiveTab: (activeTab) => set({ activeTab }),
  sidebarOpen: true,
  toggleSidebar: () => set((state) => ({ sidebarOpen: !state.sidebarOpen })),
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  theme: readInitialTheme(),
  toggleTheme: () =>
    set((state) => {
      const next: ThemeMode = state.theme === 'light' ? 'dark' : 'light';
      applyTheme(next);
      return { theme: next };
    }),
  setTheme: (theme) => {
    applyTheme(theme);
    set({ theme });
  },
  onboardingOpen: false,
  setOnboardingOpen: (onboardingOpen) => set({ onboardingOpen }),
  activeModel: null,
  setActiveModel: (activeModel) => set({ activeModel }),
  telemetry: {
    engineStatus: 'Idle',
    gpuName: 'Detecting GPU',
    vramUsedMb: 0,
    vramTotalMb: 0,
    ramUsedMb: 0,
    ramTotalMb: 0,
    tokensPerSec: null,
    offlineMode: true,
  },
  setTelemetry: (telemetry) => set({ telemetry }),
  modelFilter: 'all',
  setModelFilter: (modelFilter) => set({ modelFilter }),
  modelsCategory: 'chat',
  setModelsCategory: (modelsCategory) => set({ modelsCategory }),
  engines: [],
  setEngines: (engines) => set({ engines }),
  catalogModels: [],
  setCatalogModels: (catalogModels) => set({ catalogModels }),
  localModels: [],
  hfTransfer: null,
  setLocalModels: (localModels) => set({ localModels }),
  apiModels: [],
  setApiModels: (apiModels) => set({ apiModels }),
  threadTokenUsage: {},
  recordThreadTokenUsage: (threadId, usage) =>
    set((state) => ({
      threadTokenUsage: { ...state.threadTokenUsage, [threadId]: usage },
    })),
  threads: [],
  setThreads: (threads) => set({ threads }),
  activeThreadId: null,
  setActiveThreadId: (activeThreadId) => set({ activeThreadId }),
  personas: [],
  setPersonas: (personas) => set({ personas }),
  activePersonaId: null,
  setActivePersonaId: (activePersonaId) => set({ activePersonaId }),
  messagesByThread: {},
  setThreadMessages: (threadId, messages) =>
    set((state) => ({
      messagesByThread: { ...state.messagesByThread, [threadId]: messages },
    })),
  documentsByThread: {},
  setThreadDocuments: (threadId, docs) =>
    set((state) => ({
      documentsByThread: { ...state.documentsByThread, [threadId]: docs },
    })),
  activeArtifact: null,
  setActiveArtifact: (activeArtifact) => set({ activeArtifact }),
  streamingThreadId: null,
  setStreamingThreadId: (streamingThreadId) => set({ streamingThreadId }),
  streamingThinking: '',
  streamingContent: '',
  appendStreamingDelta: (thinkingDelta, contentDelta) =>
    set((state) => ({
      streamingThinking: state.streamingThinking + thinkingDelta,
      streamingContent: state.streamingContent + contentDelta,
    })),
  resetStreamingBuffers: () => set({ streamingThinking: '', streamingContent: '' }),
  chatContextLength: 32768,
  setChatContextLength: (chatContextLength) => set({ chatContextLength }),
  chatThinkingEnabled: false,
  setChatThinkingEnabled: (chatThinkingEnabled) => set({ chatThinkingEnabled }),
  chatTemperature: 0.7,
  setChatTemperature: (chatTemperature) => set({ chatTemperature }),
  chatTopP: 0.9,
  setChatTopP: (chatTopP) => set({ chatTopP }),
  chatWebSearchEnabled: false,
  setChatWebSearchEnabled: (chatWebSearchEnabled) => set({ chatWebSearchEnabled }),
  chatJobThreadId: null,
  chatShortcut: null,
  chatAgentMode: false,
  setChatAgentMode: (chatAgentMode) => set({ chatAgentMode }),
  chatMemoryEnabled: true,
  setChatMemoryEnabled: (chatMemoryEnabled) => set({ chatMemoryEnabled }),
  activeWorkspace: null,
  setActiveWorkspace: (activeWorkspace) =>
    set((state) => {
      if (state.activeWorkspace === activeWorkspace) {
        return { activeWorkspace };
      }
      return {
        activeWorkspace,
        workspaceFiles: [],
        openFiles: [],
        activeFilePath: null,
        pendingDiff: null,
        activeGitDiff: null,
        editorTargetLine: null,
      };
    }),
  workspaceFiles: [],
  setWorkspaceFiles: (workspaceFiles) => set({ workspaceFiles }),
  openFiles: [],
  activeFilePath: null,
  setActiveFilePath: (activeFilePath) =>
    set({ activeFilePath: activeFilePath ? normalizeRelPath(activeFilePath) : null }),
  openFile: ({ path, name, content }) =>
    set((state) => {
      const normalized = normalizeRelPath(path);
      const existing = state.openFiles.find((f) => normalizeRelPath(f.path) === normalized);
      if (existing) {
        return { activeFilePath: existing.path };
      }
      return {
        openFiles: [
          ...state.openFiles,
          { path: normalized, name, content, savedContent: content, isDirty: false },
        ],
        activeFilePath: normalized,
      };
    }),
  updateFileContent: (path, content) =>
    set((state) => {
      const normalized = normalizeRelPath(path);
      return {
        openFiles: state.openFiles.map((f) =>
          normalizeRelPath(f.path) === normalized
            ? { ...f, content, isDirty: content !== f.savedContent }
            : f,
        ),
      };
    }),
  markFileSaved: (path, savedContent) =>
    set((state) => {
      const normalized = normalizeRelPath(path);
      return {
        openFiles: state.openFiles.map((f) => {
          if (normalizeRelPath(f.path) !== normalized) return f;
          const nextSaved = savedContent ?? f.content;
          return { ...f, content: nextSaved, savedContent: nextSaved, isDirty: false };
        }),
      };
    }),
  discardFileChanges: (path) =>
    set((state) => {
      const normalized = normalizeRelPath(path);
      return {
        openFiles: state.openFiles.map((f) =>
          normalizeRelPath(f.path) === normalized
            ? { ...f, content: f.savedContent, isDirty: false }
            : f,
        ),
      };
    }),
  closeFile: (path) =>
    set((state) => {
      const normalized = normalizeRelPath(path);
      const remaining = state.openFiles.filter((f) => normalizeRelPath(f.path) !== normalized);
      const nextActive =
        state.activeFilePath && normalizeRelPath(state.activeFilePath) === normalized
          ? (remaining[remaining.length - 1]?.path ?? null)
          : state.activeFilePath;
      return { openFiles: remaining, activeFilePath: nextActive };
    }),
  renameOpenFile: (oldPath, newPath, newName) =>
    set((state) => {
      const oldNorm = normalizeRelPath(oldPath);
      const newNorm = normalizeRelPath(newPath);
      const oldPrefix = `${oldNorm}/`;
      const renamePath = (p: string): string => {
        const norm = normalizeRelPath(p);
        if (norm === oldNorm) return newNorm;
        if (norm.startsWith(oldPrefix)) return `${newNorm}${norm.slice(oldNorm.length)}`;
        return p;
      };
      const openFiles = state.openFiles.map((f) => {
        const norm = normalizeRelPath(f.path);
        if (norm === oldNorm) {
          return { ...f, path: newNorm, name: newName };
        }
        if (norm.startsWith(oldPrefix)) {
          return { ...f, path: `${newNorm}${norm.slice(oldNorm.length)}` };
        }
        return f;
      });
      const activeFilePath = state.activeFilePath ? renamePath(state.activeFilePath) : null;
      return { openFiles, activeFilePath };
    }),
  closeFilesUnderPath: (targetPath) =>
    set((state) => {
      const targetNorm = normalizeRelPath(targetPath);
      const prefix = `${targetNorm}/`;
      const matches = (p: string) => {
        const norm = normalizeRelPath(p);
        return norm === targetNorm || norm.startsWith(prefix);
      };
      const remaining = state.openFiles.filter((f) => !matches(f.path));
      const nextActive =
        state.activeFilePath && matches(state.activeFilePath)
          ? (remaining[remaining.length - 1]?.path ?? null)
          : state.activeFilePath;
      return { openFiles: remaining, activeFilePath: nextActive };
    }),
  editorTargetLine: null,
  jumpToEditorLine: (path, line) =>
    set((state) => ({
      editorTargetLine: {
        path: normalizeRelPath(path),
        line: Math.max(1, Math.floor(line)),
        seq: (state.editorTargetLine?.seq ?? 0) + 1,
      },
    })),
  pendingDiff: null,
  setPendingDiff: (pendingDiff) =>
    set((state) => ({
      pendingDiff,
      activeGitDiff: pendingDiff ? null : state.activeGitDiff,
    })),
  activeGitDiff: null,
  setActiveGitDiff: (activeGitDiff) => set({ activeGitDiff }),
  codeAgentPaneOpen: true,
  setCodeAgentPaneOpen: (codeAgentPaneOpen) => set({ codeAgentPaneOpen }),
  toggleCodeAgentPane: () => set((state) => ({ codeAgentPaneOpen: !state.codeAgentPaneOpen })),
  agentPromptAttachment: null,
  attachFileToAgent: (path) =>
    set({
      agentPromptAttachment: { path: normalizeRelPath(path), nonce: Date.now() },
      codeAgentPaneOpen: true,
    }),
  clearAgentPromptAttachment: () => set({ agentPromptAttachment: null }),
  resolvedPermissions: {},
  markPermissionResolved: (requestId, status) =>
    set((state) => ({
      resolvedPermissions: { ...state.resolvedPermissions, [requestId]: status },
    })),
  settingsCategory: 'general',
  setSettingsCategory: (settingsCategory) =>
    set({
      settingsCategory,
      settingsSection: settingsCategory === 'data' ? 'privacy' : settingsCategory,
    }),
  settingsSection: 'general',
  setSettingsSection: (settingsSection) =>
    set({
      settingsSection,
      settingsCategory: settingsSection === 'privacy' ? 'data' : settingsSection,
    }),
  agentSubSection: 'overview',
  setAgentSubSection: (agentSubSection) => set({ agentSubSection }),
  localApiStatus: {
    running: false,
    port: 11435,
    token: 'kiln-local-token',
    baseUrl: 'http://127.0.0.1:11435/v1',
  },
  setLocalApiStatus: (localApiStatus) => set({ localApiStatus }),
  selectedMediaId: null,
  activeStudioLane: 'image',
  setActiveStudioLane: (activeStudioLane) => set({ activeStudioLane }),
  studioGalleryFilter: 'all',
  setStudioGalleryFilter: (studioGalleryFilter) => set({ studioGalleryFilter }),
  comfyStatus: null,
  setComfyStatus: (comfyStatus) => set({ comfyStatus }),
  studioGenerations: [],
  setStudioGenerations: (studioGenerations) => set({ studioGenerations }),
  studioCharacters: [],
  setStudioCharacters: (studioCharacters) => set({ studioCharacters }),
  localLoras: [],
  setLocalLoras: (localLoras) => set({ localLoras }),
  mediaDrawerOpen: false,
  setMediaDrawerOpen: (mediaDrawerOpen) => set({ mediaDrawerOpen }),
  studioBusy: false,
  setStudioBusy: (studioBusy) => set({ studioBusy }),
  compareSequentialVramSafe: true,
  setCompareSequentialVramSafe: (compareSequentialVramSafe) => set({ compareSequentialVramSafe }),
  activeCompareRunId: null,
  setActiveCompareRunId: (activeCompareRunId) => set({ activeCompareRunId }),
  compareSlots: { a: emptyCompareSlot(), b: emptyCompareSlot() },
  setCompareSlot: (slot, updater) =>
    set((state) => ({
      compareSlots: {
        ...state.compareSlots,
        [slot]: updater(state.compareSlots[slot]),
      },
    })),
  resetCompareOutputs: () =>
    set((state) => ({
      compareSlots: {
        a: emptyCompareSlot(state.compareSlots.a.modelKey),
        b: emptyCompareSlot(state.compareSlots.b.modelKey),
      },
    })),
  benchmarkPreset: 'reasoning',
  setBenchmarkPreset: (benchmarkPreset) => set({ benchmarkPreset }),
  benchmarkRuns: [],
  setBenchmarkRuns: (benchmarkRuns) => set({ benchmarkRuns }),
  voiceStatus: null,
  setVoiceStatus: (voiceStatus) => set({ voiceStatus }),
  voiceUseBrowserSpeech: false,
  setVoiceUseBrowserSpeech: (voiceUseBrowserSpeech) => set({ voiceUseBrowserSpeech }),
  voiceSelectedProfile: 'alba',
  setVoiceSelectedProfile: (voiceSelectedProfile) => set({ voiceSelectedProfile }),
  voiceTranscript: [],
  appendVoiceTurn: (turn) =>
    set((state) => ({
      voiceTranscript: [...state.voiceTranscript, turn],
    })),
  clearVoiceTranscript: () => set({ voiceTranscript: [] }),
}));
