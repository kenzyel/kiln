import { Appearance } from './Appearance';
import { useEffect, useState, type ChangeEvent } from 'react';
import { invokeCommand, isTauriRuntime } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import type {
  ChatBackupRestoreSummary,
  ChatImportSource,
  ChatImportSummary,
  DetectedEngine,
  GpuDeviceOption,
  SettingsCategory,
  SettingsSection,
  ThreadRecord,
} from '../../types/kiln';
import { AgentSettingsPanel } from './AgentSettingsPanel';
import { AiBackendsPanel } from './AiBackendsPanel';
import { LocalApiPanel } from './LocalApiPanel';
import { McpServersPanel } from './McpServersPanel';
import { RemoteAccessPanel } from './RemoteAccessPanel';

const CONTEXT_LENGTH_OPTIONS: { value: string; label: string }[] = [
  { value: '4096', label: '4K (4,096 tokens)' },
  { value: '8192', label: '8K (8,192 tokens)' },
  { value: '16384', label: '16K (16,384 tokens)' },
  { value: '32768', label: '32K (32,768 tokens)' },
  { value: '65536', label: '64K (65,536 tokens)' },
  { value: '131072', label: '128K (131,072 tokens)' },
  { value: '262144', label: '256K (262,144 tokens)' },
];

const FALLBACK_GPU_DEVICES: GpuDeviceOption[] = [
  { id: 'auto', label: 'Auto (Best Available)', vramTotalMb: null },
  { id: 'cpu', label: 'CPU Only', vramTotalMb: null },
];

export const SETTINGS_CATEGORIES: { id: SettingsCategory; label: string; subtitle: string }[] = [
  {
    id: 'general',
    label: 'General',
    subtitle: 'Generation defaults, GPU selection, chat backup, timeouts, and optional API keys.',
  },
  {
    id: 'backends',
    label: 'AI Backends',
    subtitle: 'Manage local and custom providers, model storage, Hugging Face and CivitAI tokens, Kiln Engine tuning, and ComfyUI node packs.',
  },
  {
    id: 'appearance',
    label: 'Appearance',
    subtitle: 'Choose a theme, accent and motion style for your workspace.',
  },
  {
    id: 'engines',
    label: 'Engines & Local API',
    subtitle: 'Inspect local inference engines and manage the optional OpenAI-compatible API.',
  },
  {
    id: 'remote',
    label: 'Voice & Remote',
    subtitle: 'Configure local speech dictation, read-aloud TTS, and phone remote access permissions.',
  },
  {
    id: 'agent',
    label: 'Agent',
    subtitle: 'Configure personas, memory, permissions, watchers, skills, allowed commands, and search.',
  },
  {
    id: 'mcp',
    label: 'MCP Servers',
    subtitle: 'Configure local stdio Model Context Protocol servers for the Code agent.',
  },
  {
    id: 'data',
    label: 'Data & Privacy',
    subtitle: 'Export conversations, inspect local SQLite storage, or clear chat history.',
  },
];

export function SettingsView() {
  const settingsCategory = useAppStore((s) => s.settingsCategory);
  const settingsSection = useAppStore((s) => s.settingsSection);
  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen);
  const setOnboardingOpen = useAppStore((s) => s.setOnboardingOpen);
  const personas = useAppStore((s) => s.personas);
  const activePersonaId = useAppStore((s) => s.activePersonaId);
  const setActivePersonaId = useAppStore((s) => s.setActivePersonaId);
  const activeWorkspace = useAppStore((s) => s.activeWorkspace);
  const engines = useAppStore((s) => s.engines);
  const setEngines = useAppStore((s) => s.setEngines);
  const setThreads = useAppStore((s) => s.setThreads);
  const setActiveThreadId = useAppStore((s) => s.setActiveThreadId);
  const chatTemperature = useAppStore((s) => s.chatTemperature);
  const setChatTemperature = useAppStore((s) => s.setChatTemperature);
  const chatTopP = useAppStore((s) => s.chatTopP);
  const setChatTopP = useAppStore((s) => s.setChatTopP);
  const chatContextLength = useAppStore((s) => s.chatContextLength);
  const setChatContextLength = useAppStore((s) => s.setChatContextLength);

  const [scanningEngines, setScanningEngines] = useState(false);
  const [engineError, setEngineError] = useState<string | null>(null);

  const [defaultTemperature, setDefaultTemperature] = useState(String(chatTemperature));
  const [defaultTopP, setDefaultTopP] = useState(String(chatTopP));
  const [defaultContextLength, setDefaultContextLength] = useState(String(chatContextLength));
  const [defaultSystemPrompt, setDefaultSystemPrompt] = useState('');
  const [genDefaultsBusy, setGenDefaultsBusy] = useState(false);
  const [genDefaultsStatus, setGenDefaultsStatus] = useState<string | null>(null);
  const [genDefaultsError, setGenDefaultsError] = useState<string | null>(null);

  const [gpuDevices, setGpuDevices] = useState<GpuDeviceOption[]>(FALLBACK_GPU_DEVICES);
  const [preferredGpu, setPreferredGpu] = useState('auto');
  const [gpuStatus, setGpuStatus] = useState<string | null>(null);
  const [gpuError, setGpuError] = useState<string | null>(null);

  const [backupBusy, setBackupBusy] = useState(false);
  const [backupStatus, setBackupStatus] = useState<string | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);

  const [chatTimeoutSec, setChatTimeoutSec] = useState('120');
  const [mediaTimeoutSec, setMediaTimeoutSec] = useState('600');
  const [timeoutsBusy, setTimeoutsBusy] = useState(false);
  const [timeoutsStatus, setTimeoutsStatus] = useState<string | null>(null);
  const [timeoutsError, setTimeoutsError] = useState<string | null>(null);

  const [apiKeyOpenai, setApiKeyOpenai] = useState('');
  const [apiKeyAnthropic, setApiKeyAnthropic] = useState('');
  const [apiKeyGemini, setApiKeyGemini] = useState('');
  const [apiKeyOpenrouter, setApiKeyOpenrouter] = useState('');
  const [apiKeysBusy, setApiKeysBusy] = useState(false);
  const [apiKeysStatus, setApiKeysStatus] = useState<string | null>(null);
  const [apiKeysError, setApiKeysError] = useState<string | null>(null);

  const [exportPath, setExportPath] = useState('kiln-chats-export.json');
  const [dataStatus, setDataStatus] = useState<string | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [dataBusy, setDataBusy] = useState(false);

  const [importSource, setImportSource] = useState<ChatImportSource>('auto');
  const [importingChats, setImportingChats] = useState(false);
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const [studioStorageDir, setStudioStorageDir] = useState('');
  const [studioStorageStatus, setStudioStorageStatus] = useState<string | null>(null);
  const [studioStorageError, setStudioStorageError] = useState<string | null>(null);
  const [studioStorageBusy, setStudioStorageBusy] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void invokeCommand<string>('studio_get_storage_dir')
      .then((dir) => setStudioStorageDir(dir))
      .catch(() => {
        // Ignore if studio storage dir is unavailable in preview.
      });
  }, []);

  const handleSaveStudioStorageDir = async () => {
    setStudioStorageError(null);
    setStudioStorageStatus(null);
    const trimmed = studioStorageDir.trim();
    if (!trimmed) {
      setStudioStorageError('Please enter a valid Studio storage directory path.');
      return;
    }
    setStudioStorageBusy(true);
    try {
      if (isTauriRuntime()) {
        const saved = await invokeCommand<string>('studio_set_storage_dir', { path: trimmed });
        setStudioStorageDir(saved);
        setStudioStorageStatus(`Studio storage directory updated to ${saved}.`);
      } else {
        setStudioStorageStatus(`Studio storage directory set to ${trimmed}.`);
      }
    } catch (err) {
      setStudioStorageError(err instanceof Error ? err.message : String(err));
    } finally {
      setStudioStorageBusy(false);
    }
  };

  const effectiveSection: SettingsSection =
    settingsSection !== 'general'
      ? settingsSection
      : settingsCategory === 'data'
        ? 'privacy'
        : settingsCategory;

  const activeCategoryKey: SettingsCategory =
    effectiveSection === 'privacy' ? 'data' : effectiveSection;

  const activeMeta =
    SETTINGS_CATEGORIES.find((c) => c.id === activeCategoryKey) ?? SETTINGS_CATEGORIES[0];

  useEffect(() => {
    if (!isTauriRuntime() || effectiveSection !== 'general') return;
    let cancelled = false;

    const loadGeneralSettings = async () => {
      try {
        const [
          temp,
          topP,
          ctxLen,
          sysPrompt,
          gpuPref,
          chatTimeout,
          mediaTimeout,
          openaiKey,
          anthropicKey,
          geminiKey,
          openrouterKey,
          detectedGpus,
        ] = await Promise.all([
          invokeCommand<string | null>('db_get_setting', { key: 'default_temperature' }).catch(() => null),
          invokeCommand<string | null>('db_get_setting', { key: 'default_top_p' }).catch(() => null),
          invokeCommand<string | null>('db_get_setting', { key: 'default_context_length' }).catch(() => null),
          invokeCommand<string | null>('db_get_setting', { key: 'default_system_prompt' }).catch(() => null),
          invokeCommand<string | null>('db_get_setting', { key: 'preferred_gpu_device' }).catch(() => null),
          invokeCommand<string | null>('db_get_setting', { key: 'chat_reply_timeout_sec' }).catch(() => null),
          invokeCommand<string | null>('db_get_setting', { key: 'media_generation_timeout_sec' }).catch(() => null),
          invokeCommand<string | null>('db_get_setting', { key: 'api_key_openai' }).catch(() => null),
          invokeCommand<string | null>('db_get_setting', { key: 'api_key_anthropic' }).catch(() => null),
          invokeCommand<string | null>('db_get_setting', { key: 'api_key_gemini' }).catch(() => null),
          invokeCommand<string | null>('db_get_setting', { key: 'api_key_openrouter' }).catch(() => null),
          invokeCommand<GpuDeviceOption[]>('list_gpu_devices').catch(() => null),
        ]);

        if (cancelled) return;

        if (temp !== null && temp !== '') {
          setDefaultTemperature(temp);
          const parsed = Number(temp);
          if (Number.isFinite(parsed)) setChatTemperature(parsed);
        }
        if (topP !== null && topP !== '') {
          setDefaultTopP(topP);
          const parsed = Number(topP);
          if (Number.isFinite(parsed)) setChatTopP(parsed);
        }
        if (ctxLen !== null && ctxLen !== '') {
          setDefaultContextLength(ctxLen);
          const parsed = Number(ctxLen);
          if (Number.isFinite(parsed) && parsed > 0) setChatContextLength(parsed);
        }
        if (sysPrompt !== null) setDefaultSystemPrompt(sysPrompt);
        if (gpuPref !== null && gpuPref !== '') setPreferredGpu(gpuPref);
        if (chatTimeout !== null && chatTimeout !== '') setChatTimeoutSec(chatTimeout);
        if (mediaTimeout !== null && mediaTimeout !== '') setMediaTimeoutSec(mediaTimeout);
        if (openaiKey !== null) setApiKeyOpenai(openaiKey);
        if (anthropicKey !== null) setApiKeyAnthropic(anthropicKey);
        if (geminiKey !== null) setApiKeyGemini(geminiKey);
        if (openrouterKey !== null) setApiKeyOpenrouter(openrouterKey);
        if (Array.isArray(detectedGpus) && detectedGpus.length > 0) {
          setGpuDevices(detectedGpus);
        }
      } catch {
        // Ignore initialization errors when running in preview or partial mocks.
      }
    };

    void loadGeneralSettings();
    return () => {
      cancelled = true;
    };
  }, [effectiveSection, setChatContextLength, setChatTemperature, setChatTopP]);

  const handleSaveGenerationDefaults = async () => {
    setGenDefaultsError(null);
    setGenDefaultsStatus(null);
    const parsedTemp = Number(defaultTemperature);
    const parsedTopP = Number(defaultTopP);
    const parsedCtx = Number(defaultContextLength);

    if (!Number.isFinite(parsedTemp) || parsedTemp < 0 || parsedTemp > 2) {
      setGenDefaultsError('Default temperature must be a number between 0 and 2.');
      return;
    }
    if (!Number.isFinite(parsedTopP) || parsedTopP < 0 || parsedTopP > 1) {
      setGenDefaultsError('Default Top P must be a number between 0 and 1.');
      return;
    }
    if (!Number.isFinite(parsedCtx) || parsedCtx < 1024) {
      setGenDefaultsError('Default context length must be at least 1,024 tokens.');
      return;
    }

    setGenDefaultsBusy(true);
    try {
      const tempValue = String(parsedTemp);
      const topPValue = String(parsedTopP);
      const ctxValue = String(Math.round(parsedCtx));
      if (isTauriRuntime()) {
        await Promise.all([
          invokeCommand<void>('db_set_setting', { key: 'default_temperature', value: tempValue }),
          invokeCommand<void>('db_set_setting', { key: 'default_top_p', value: topPValue }),
          invokeCommand<void>('db_set_setting', { key: 'default_context_length', value: ctxValue }),
          invokeCommand<void>('db_set_setting', {
            key: 'default_system_prompt',
            value: defaultSystemPrompt,
          }),
        ]);
      }
      setChatTemperature(parsedTemp);
      setChatTopP(parsedTopP);
      setChatContextLength(Math.round(parsedCtx));
      setGenDefaultsStatus('Generation defaults saved and synced to Chat.');
    } catch (err) {
      setGenDefaultsError(err instanceof Error ? err.message : String(err));
    } finally {
      setGenDefaultsBusy(false);
    }
  };

  const handlePreferredGpuChange = async (nextGpu: string) => {
    setPreferredGpu(nextGpu);
    setGpuError(null);
    setGpuStatus(null);
    try {
      if (isTauriRuntime()) {
        await invokeCommand<void>('db_set_setting', {
          key: 'preferred_gpu_device',
          value: nextGpu,
        });
      }
      const chosen = gpuDevices.find((d) => d.id === nextGpu);
      setGpuStatus(`Preferred compute device set to ${chosen?.label ?? nextGpu}.`);
    } catch (err) {
      setGpuError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExportChatBackup = async () => {
    setBackupError(null);
    setBackupStatus(null);
    setBackupBusy(true);
    try {
      const jsonText = isTauriRuntime()
        ? await invokeCommand<string>('db_export_chat_backup')
        : JSON.stringify(
            { version: 1, exportedAt: Date.now(), app: 'Kiln', threads: [], messages: [] },
            null,
            2,
          );
      const dateStamp = new Date().toISOString().slice(0, 10);
      const filename = `kiln-chat-backup-${dateStamp}.json`;

      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const blob = new Blob([jsonText], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);
        if (typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(url);
        }
      }
      setBackupStatus(`Downloaded ${filename}.`);
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : String(err));
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRestoreChatBackupFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setBackupError(null);
    setBackupStatus(null);
    setBackupBusy(true);
    try {
      const jsonText = await file.text();
      if (!isTauriRuntime()) {
        setBackupError('Restoring a chat backup requires the Kiln desktop runtime.');
        return;
      }
      const summary = await invokeCommand<ChatBackupRestoreSummary>('db_restore_chat_backup', {
        jsonText,
      });
      const updatedThreads = await invokeCommand<ThreadRecord[]>('db_list_threads');
      if (Array.isArray(updatedThreads)) {
        setThreads(updatedThreads);
      }
      const threadWord = summary.threadsRestored === 1 ? 'thread' : 'threads';
      const msgWord = summary.messagesRestored === 1 ? 'message' : 'messages';
      const skippedSuffix = summary.skipped > 0 ? ` (${summary.skipped} skipped)` : '';
      setBackupStatus(
        `Restored ${summary.threadsRestored} ${threadWord} and ${summary.messagesRestored} ${msgWord}${skippedSuffix}.`,
      );
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : String(err));
    } finally {
      setBackupBusy(false);
    }
  };

  const handleSaveTimeouts = async () => {
    setTimeoutsError(null);
    setTimeoutsStatus(null);
    const parsedChat = Number(chatTimeoutSec);
    const parsedMedia = Number(mediaTimeoutSec);
    if (!Number.isFinite(parsedChat) || parsedChat < 10 || parsedChat > 3600) {
      setTimeoutsError('Chat reply timeout must be between 10 and 3600 seconds.');
      return;
    }
    if (!Number.isFinite(parsedMedia) || parsedMedia < 30 || parsedMedia > 7200) {
      setTimeoutsError('Image / Video generation timeout must be between 30 and 7200 seconds.');
      return;
    }

    setTimeoutsBusy(true);
    try {
      const chatVal = String(Math.round(parsedChat));
      const mediaVal = String(Math.round(parsedMedia));
      if (isTauriRuntime()) {
        await Promise.all([
          invokeCommand<void>('db_set_setting', { key: 'chat_reply_timeout_sec', value: chatVal }),
          invokeCommand<void>('db_set_setting', {
            key: 'media_generation_timeout_sec',
            value: mediaVal,
          }),
        ]);
      }
      setTimeoutsStatus('Timeout settings saved.');
    } catch (err) {
      setTimeoutsError(err instanceof Error ? err.message : String(err));
    } finally {
      setTimeoutsBusy(false);
    }
  };

  const handleSaveApiKeys = async () => {
    setApiKeysError(null);
    setApiKeysStatus(null);
    setApiKeysBusy(true);
    try {
      if (isTauriRuntime()) {
        await Promise.all([
          invokeCommand<void>('db_set_setting', { key: 'api_key_openai', value: apiKeyOpenai.trim() }),
          invokeCommand<void>('db_set_setting', {
            key: 'api_key_anthropic',
            value: apiKeyAnthropic.trim(),
          }),
          invokeCommand<void>('db_set_setting', { key: 'api_key_gemini', value: apiKeyGemini.trim() }),
          invokeCommand<void>('db_set_setting', {
            key: 'api_key_openrouter',
            value: apiKeyOpenrouter.trim(),
          }),
        ]);
        const updatedApiModels = await invokeCommand<import('../../types/kiln').ApiModelOption[]>(
          'list_api_models',
        ).catch(() => []);
        if (Array.isArray(updatedApiModels)) {
          useAppStore.getState().setApiModels(updatedApiModels);
        }
      }
      setApiKeysStatus('Optional API keys saved locally in SQLite.');
    } catch (err) {
      setApiKeysError(err instanceof Error ? err.message : String(err));
    } finally {
      setApiKeysBusy(false);
    }
  };

  const handleClearApiKeys = async () => {
    setApiKeysError(null);
    setApiKeysStatus(null);
    setApiKeysBusy(true);
    try {
      setApiKeyOpenai('');
      setApiKeyAnthropic('');
      setApiKeyGemini('');
      setApiKeyOpenrouter('');
      if (isTauriRuntime()) {
        await Promise.all([
          invokeCommand<void>('db_set_setting', { key: 'api_key_openai', value: '' }),
          invokeCommand<void>('db_set_setting', { key: 'api_key_anthropic', value: '' }),
          invokeCommand<void>('db_set_setting', { key: 'api_key_gemini', value: '' }),
          invokeCommand<void>('db_set_setting', { key: 'api_key_openrouter', value: '' }),
        ]);
        const updatedApiModels = await invokeCommand<import('../../types/kiln').ApiModelOption[]>(
          'list_api_models',
        ).catch(() => []);
        if (Array.isArray(updatedApiModels)) {
          useAppStore.getState().setApiModels(updatedApiModels);
        }
      }
      setApiKeysStatus('All optional API keys cleared.');
    } catch (err) {
      setApiKeysError(err instanceof Error ? err.message : String(err));
    } finally {
      setApiKeysBusy(false);
    }
  };

  const handleRescanEngines = async () => {
    setEngineError(null);
    setScanningEngines(true);
    try {
      if (isTauriRuntime()) {
        const detected = await invokeCommand<DetectedEngine[]>('detect_engines');
        setEngines(detected);
      }
    } catch (err) {
      setEngineError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanningEngines(false);
    }
  };

  const handleImportChatsFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setImportError(null);
    setImportStatus(null);
    setImportingChats(true);
    try {
      const jsonText = await file.text();
      if (!isTauriRuntime()) {
        setImportError('Importing chats requires the Kiln desktop runtime.');
        return;
      }
      const summary = await invokeCommand<ChatImportSummary>('import_chats_json', {
        jsonText,
        sourceHint: importSource === 'auto' ? null : importSource,
      });
      const updatedThreads = await invokeCommand<ThreadRecord[]>('db_list_threads');
      if (Array.isArray(updatedThreads)) {
        setThreads(updatedThreads);
      }
      const threadWord = summary.threadsImported === 1 ? 'thread' : 'threads';
      const msgWord = summary.messagesImported === 1 ? 'message' : 'messages';
      const skippedSuffix = summary.skipped > 0 ? ` (${summary.skipped} skipped)` : '';
      setImportStatus(
        `Imported ${summary.threadsImported} ${threadWord} (${summary.messagesImported} ${msgWord}) from ${summary.source}${skippedSuffix}`,
      );
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportingChats(false);
    }
  };

  const handleExportChats = async () => {
    setDataError(null);
    setDataStatus(null);
    const trimmed = exportPath.trim();
    if (!trimmed) {
      setDataError('Please enter a destination file path.');
      return;
    }
    setDataBusy(true);
    try {
      if (isTauriRuntime()) {
        const count = await invokeCommand<number>('export_all_chats_json', { path: trimmed });
        setDataStatus(`Exported ${count} thread(s) to ${trimmed}.`);
      } else {
        setDataStatus(`Export preview ready for ${trimmed} (desktop runtime required to write).`);
      }
    } catch (err) {
      setDataError(err instanceof Error ? err.message : String(err));
    } finally {
      setDataBusy(false);
    }
  };

  const handleOpenDataFolder = async () => {
    setDataError(null);
    setDataStatus(null);
    setDataBusy(true);
    try {
      if (isTauriRuntime()) {
        const folder = await invokeCommand<string>('open_data_folder');
        setDataStatus(`Opened local data folder: ${folder}`);
      } else {
        setDataStatus('Local data folder is available in the Kiln desktop app.');
      }
    } catch (err) {
      setDataError(err instanceof Error ? err.message : String(err));
    } finally {
      setDataBusy(false);
    }
  };

  const handleClearHistory = async () => {
    setDataError(null);
    setDataStatus(null);
    setDataBusy(true);
    try {
      if (isTauriRuntime()) {
        await invokeCommand<void>('clear_all_history');
      }
      setThreads([]);
      setActiveThreadId(null);
      setConfirmClear(false);
      setDataStatus('All local chat history has been cleared.');
    } catch (err) {
      setDataError(err instanceof Error ? err.message : String(err));
    } finally {
      setDataBusy(false);
    }
  };

  return (
    <section
      id="panel-settings"
      role="tabpanel"
      aria-labelledby="tab-settings"
      data-testid="workspace-settings"
      className="mx-auto flex max-w-[780px] flex-col gap-6 px-6 py-8"
    >
      <div className="flex flex-col gap-1">
        <div className="eyebrow">KILN &nbsp; / &nbsp; SETTINGS</div>
        <h1
          className="text-xl font-semibold tracking-tight"
          style={{ color: 'var(--text-primary)' }}
        >
          {activeMeta.label}
        </h1>
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          {activeMeta.subtitle}
        </p>
      </div>

      {effectiveSection === 'general' && (
        <div className="flex flex-col gap-4">
          <div
            className="flex flex-col gap-2 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              Local-First Execution
            </h2>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              Kiln runs inference, SQLite storage, document indexing, and agent tools locally on
              your machine. No telemetry or chat history leaves your device.
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
              <span
                className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px]"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                Workspace: {activeWorkspace ?? 'None selected'}
              </span>
            </div>
          </div>

          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex flex-col gap-1">
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Onboarding Setup
              </h2>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                Re-run the guided 4-step setup wizard to install or verify Kiln Engine, starter chat models, Media Studio, and Local Voice.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOnboardingOpen(true)}
              className="rounded-[var(--radius-sm)] px-3.5 py-1.5 text-xs font-semibold transition-colors"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-fg)',
              }}
            >
              Run Setup Wizard
            </button>
          </div>

          <div
            className="flex flex-col gap-2 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <label
              htmlFor="default-persona-select"
              className="text-sm font-semibold"
              style={{ color: 'var(--text-primary)' }}
            >
              Default Chat Persona
            </label>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Applied to new chat threads created from the sidebar.
            </p>
            <select
              id="default-persona-select"
              value={activePersonaId ?? ''}
              onChange={(e) => setActivePersonaId(e.target.value || null)}
              className="mt-1 max-w-sm rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="">None (model default)</option>
              {personas.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div
            className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Generation Defaults
              </h2>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Default sampling parameters, context window, and system prompt applied to Chat.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="default-temperature-input"
                  className="text-xs font-medium"
                  style={{ color: 'var(--text-primary)' }}
                >
                  Default Temperature
                </label>
                <input
                  id="default-temperature-input"
                  type="number"
                  min={0}
                  max={2}
                  step={0.05}
                  value={defaultTemperature}
                  onChange={(e) => setDefaultTemperature(e.target.value)}
                  className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="default-top-p-input"
                  className="text-xs font-medium"
                  style={{ color: 'var(--text-primary)' }}
                >
                  Default Top P
                </label>
                <input
                  id="default-top-p-input"
                  type="number"
                  min={0}
                  max={1}
                  step={0.05}
                  value={defaultTopP}
                  onChange={(e) => setDefaultTopP(e.target.value)}
                  className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="default-context-length-select"
                  className="text-xs font-medium"
                  style={{ color: 'var(--text-primary)' }}
                >
                  Default Context Length
                </label>
                <select
                  id="default-context-length-select"
                  value={defaultContextLength}
                  onChange={(e) => setDefaultContextLength(e.target.value)}
                  className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {CONTEXT_LENGTH_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="default-system-prompt-input"
                className="text-xs font-medium"
                style={{ color: 'var(--text-primary)' }}
              >
                Default System Prompt
              </label>
              <textarea
                id="default-system-prompt-input"
                rows={3}
                value={defaultSystemPrompt}
                onChange={(e) => setDefaultSystemPrompt(e.target.value)}
                placeholder="Optional default instructions applied when no persona is selected."
                className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={genDefaultsBusy}
                onClick={() => void handleSaveGenerationDefaults()}
                className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                Save Generation Defaults
              </button>
            </div>
            {genDefaultsStatus && (
              <p role="status" className="text-xs" style={{ color: 'var(--status-ok)' }}>
                {genDefaultsStatus}
              </p>
            )}
            {genDefaultsError && (
              <p role="alert" className="text-xs" style={{ color: 'var(--status-err)' }}>
                {genDefaultsError}
              </p>
            )}
          </div>

          <div
            className="flex flex-col gap-2.5 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Hardware (GPU Picker)
              </h2>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Select which detected GPU or CPU device Kiln should prefer for local inference.
              </p>
            </div>
            <div className="flex flex-col gap-1">
              <label
                htmlFor="preferred-gpu-select"
                className="text-xs font-medium"
                style={{ color: 'var(--text-primary)' }}
              >
                Preferred Compute Device
              </label>
              <select
                id="preferred-gpu-select"
                value={preferredGpu}
                onChange={(e) => void handlePreferredGpuChange(e.target.value)}
                className="max-w-md rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                {gpuDevices.map((dev) => (
                  <option key={dev.id} value={dev.id}>
                    {dev.label}
                  </option>
                ))}
              </select>
            </div>
            {gpuStatus && (
              <p role="status" className="text-xs" style={{ color: 'var(--status-ok)' }}>
                {gpuStatus}
              </p>
            )}
            {gpuError && (
              <p role="alert" className="text-xs" style={{ color: 'var(--status-err)' }}>
                {gpuError}
              </p>
            )}
          </div>

          <div
            className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Chat Backup
              </h2>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Export all local threads and messages to a versioned JSON backup, or restore
                missing chats without overwriting existing history.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={backupBusy}
                onClick={() => void handleExportChatBackup()}
                className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                Export All Chats (JSON)
              </button>
              <div className="flex flex-1 flex-wrap items-center gap-2">
                <label
                  htmlFor="restore-chat-backup-input"
                  className="text-xs font-medium"
                  style={{ color: 'var(--text-primary)' }}
                >
                  Restore from Backup
                </label>
                <input
                  id="restore-chat-backup-input"
                  type="file"
                  accept=".json,application/json"
                  disabled={backupBusy}
                  onChange={(e) => void handleRestoreChatBackupFile(e)}
                  className="min-w-[200px] flex-1 rounded-[var(--radius-sm)] border px-2 py-1 text-xs file:mr-2.5 file:rounded-[var(--radius-sm)] file:border-0 file:px-2.5 file:py-1 file:text-xs file:font-semibold"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
            </div>
            {backupStatus && (
              <p role="status" className="text-xs" style={{ color: 'var(--status-ok)' }}>
                {backupStatus}
              </p>
            )}
            {backupError && (
              <p role="alert" className="text-xs" style={{ color: 'var(--status-err)' }}>
                {backupError}
              </p>
            )}
          </div>

          <div
            className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Timeouts
              </h2>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Configure maximum wait times for local chat replies and Studio media jobs.
              </p>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="chat-reply-timeout-input"
                  className="text-xs font-medium"
                  style={{ color: 'var(--text-primary)' }}
                >
                  Chat Reply Timeout (seconds)
                </label>
                <input
                  id="chat-reply-timeout-input"
                  type="number"
                  min={10}
                  max={3600}
                  value={chatTimeoutSec}
                  onChange={(e) => setChatTimeoutSec(e.target.value)}
                  className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="media-generation-timeout-input"
                  className="text-xs font-medium"
                  style={{ color: 'var(--text-primary)' }}
                >
                  Image / Video Generation Timeout (seconds)
                </label>
                <input
                  id="media-generation-timeout-input"
                  type="number"
                  min={30}
                  max={7200}
                  value={mediaTimeoutSec}
                  onChange={(e) => setMediaTimeoutSec(e.target.value)}
                  className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={timeoutsBusy}
                onClick={() => void handleSaveTimeouts()}
                className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                Save Timeouts
              </button>
            </div>
            {timeoutsStatus && (
              <p role="status" className="text-xs" style={{ color: 'var(--status-ok)' }}>
                {timeoutsStatus}
              </p>
            )}
            {timeoutsError && (
              <p role="alert" className="text-xs" style={{ color: 'var(--status-err)' }}>
                {timeoutsError}
              </p>
            )}
          </div>

          <div
            className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Optional External API Keys
              </h2>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                100% optional. Kiln runs fully locally without any API keys or accounts. Keys are
                stored only in your local SQLite database and are never sent anywhere unless you
                explicitly choose an external provider.
              </p>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="api-key-openai-input"
                  className="text-xs font-medium"
                  style={{ color: 'var(--text-primary)' }}
                >
                  OpenAI API Key
                </label>
                <input
                  id="api-key-openai-input"
                  type="password"
                  autoComplete="off"
                  value={apiKeyOpenai}
                  onChange={(e) => setApiKeyOpenai(e.target.value)}
                  placeholder="sk-..."
                  className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="api-key-anthropic-input"
                  className="text-xs font-medium"
                  style={{ color: 'var(--text-primary)' }}
                >
                  Anthropic API Key
                </label>
                <input
                  id="api-key-anthropic-input"
                  type="password"
                  autoComplete="off"
                  value={apiKeyAnthropic}
                  onChange={(e) => setApiKeyAnthropic(e.target.value)}
                  placeholder="sk-ant-..."
                  className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="api-key-gemini-input"
                  className="text-xs font-medium"
                  style={{ color: 'var(--text-primary)' }}
                >
                  Gemini API Key
                </label>
                <input
                  id="api-key-gemini-input"
                  type="password"
                  autoComplete="off"
                  value={apiKeyGemini}
                  onChange={(e) => setApiKeyGemini(e.target.value)}
                  placeholder="AIza..."
                  className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="api-key-openrouter-input"
                  className="text-xs font-medium"
                  style={{ color: 'var(--text-primary)' }}
                >
                  OpenRouter API Key
                </label>
                <input
                  id="api-key-openrouter-input"
                  type="password"
                  autoComplete="off"
                  value={apiKeyOpenrouter}
                  onChange={(e) => setApiKeyOpenrouter(e.target.value)}
                  placeholder="sk-or-..."
                  className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={apiKeysBusy}
                onClick={() => void handleSaveApiKeys()}
                className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                Save API Keys
              </button>
              <button
                type="button"
                disabled={apiKeysBusy}
                onClick={() => void handleClearApiKeys()}
                className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                Clear Keys
              </button>
            </div>
            {apiKeysStatus && (
              <p role="status" className="text-xs" style={{ color: 'var(--status-ok)' }}>
                {apiKeysStatus}
              </p>
            )}
            {apiKeysError && (
              <p role="alert" className="text-xs" style={{ color: 'var(--status-err)' }}>
                {apiKeysError}
              </p>
            )}
          </div>

          <div
            className="flex flex-col gap-2.5 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <label
              htmlFor="studio-storage-dir-input"
              className="text-sm font-semibold"
              style={{ color: 'var(--text-primary)' }}
            >
              Studio Storage Directory
            </label>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Folder where Kiln stores portable ComfyUI, downloaded media models, trained character
              LoRAs, and generated outputs.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id="studio-storage-dir-input"
                type="text"
                value={studioStorageDir}
                onChange={(e) => setStudioStorageDir(e.target.value)}
                placeholder="Default AppData Kiln directory"
                className="font-mono-telemetry min-w-[240px] flex-1 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
              <button
                type="button"
                disabled={studioStorageBusy}
                onClick={() => void handleSaveStudioStorageDir()}
                className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                Save Directory
              </button>
            </div>
            {studioStorageStatus && (
              <p role="status" className="text-xs" style={{ color: 'var(--status-ok)' }}>
                {studioStorageStatus}
              </p>
            )}
            {studioStorageError && (
              <p role="alert" className="text-xs" style={{ color: 'var(--status-err)' }}>
                {studioStorageError}
              </p>
            )}
          </div>
        </div>
      )}

      {effectiveSection === 'backends' && <AiBackendsPanel />}

      {effectiveSection === 'appearance' && (
        <div className="flex flex-col gap-4">
          <Appearance />

          <div
            className="flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Contextual Sidebar
              </h2>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Toggle the left sidebar visibility (shortcut: Ctrl+B).
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSidebarOpen(!sidebarOpen)}
              className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              {sidebarOpen ? 'Hide Sidebar' : 'Show Sidebar'}
            </button>
          </div>
        </div>
      )}

      {effectiveSection === 'engines' && (
        <div className="flex flex-col gap-5">
          <div
            className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Detected Local Engines
                </h2>
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  Kiln Engine, Ollama, LM Studio, and local OpenAI-compatible endpoints.
                </p>
              </div>
              <button
                type="button"
                disabled={scanningEngines}
                onClick={() => void handleRescanEngines()}
                className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                {scanningEngines ? 'Scanning...' : 'Rescan Engines'}
              </button>
            </div>

            {engineError && (
              <p
                role="alert"
                className="rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--diff-del-bg)',
                  borderColor: 'var(--status-err)',
                  color: 'var(--diff-del-text)',
                }}
              >
                {engineError}
              </p>
            )}

            {engines.length === 0 ? (
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                No engines detected yet. Click Rescan Engines or visit the Models tab.
              </p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {engines.map((eng) => (
                  <li
                    key={`${eng.kind}-${eng.baseUrl}`}
                    className="flex items-center justify-between rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex flex-col">
                      <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                        {eng.name}
                      </span>
                      <span
                        className="font-mono-telemetry text-[11px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {eng.baseUrl}
                      </span>
                    </div>
                    <span
                      className="font-mono-telemetry text-[11px]"
                      style={{
                        color:
                          eng.status === 'running' ? 'var(--status-ok)' : 'var(--text-muted)',
                      }}
                    >
                      {eng.status === 'running' ? `running (${eng.models.length})` : eng.status}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <LocalApiPanel />
        </div>
      )}

      {effectiveSection === 'remote' && <RemoteAccessPanel />}

      {effectiveSection === 'agent' && <AgentSettingsPanel />}

      {effectiveSection === 'mcp' && <McpServersPanel />}

      {effectiveSection === 'privacy' && (
        <div className="flex flex-col gap-4">
          {dataStatus && (
            <p
              role="status"
              className="rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
              style={{
                backgroundColor: 'var(--diff-add-bg)',
                borderColor: 'var(--status-ok)',
                color: 'var(--diff-add-text)',
              }}
            >
              {dataStatus}
            </p>
          )}

          {dataError && (
            <p
              role="alert"
              className="rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
              style={{
                backgroundColor: 'var(--diff-del-bg)',
                borderColor: 'var(--status-err)',
                color: 'var(--diff-del-text)',
              }}
            >
              {dataError}
            </p>
          )}

          <div
            className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Import Chats
              </h2>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Import conversations from ChatGPT, Claude, or Gemini JSON exports into local SQLite
                storage.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Import source"
                value={importSource}
                disabled={importingChats}
                onChange={(e) => setImportSource(e.target.value as ChatImportSource)}
                className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="auto">Auto-detect</option>
                <option value="chatgpt">ChatGPT</option>
                <option value="claude">Claude</option>
                <option value="gemini">Gemini</option>
              </select>
              <input
                type="file"
                accept=".json,application/json"
                aria-label="Import chats JSON file"
                disabled={importingChats}
                onChange={(e) => void handleImportChatsFile(e)}
                className="min-w-[220px] flex-1 rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs file:mr-2.5 file:rounded-[var(--radius-sm)] file:border-0 file:px-2.5 file:py-1 file:text-xs file:font-semibold"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>
            {importingChats && (
              <p role="status" className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Importing conversations...
              </p>
            )}
            {importStatus && (
              <p
                role="status"
                className="rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--diff-add-bg)',
                  borderColor: 'var(--status-ok)',
                  color: 'var(--diff-add-text)',
                }}
              >
                {importStatus}
              </p>
            )}
            {importError && (
              <p
                role="alert"
                className="rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--diff-del-bg)',
                  borderColor: 'var(--status-err)',
                  color: 'var(--diff-del-text)',
                }}
              >
                {importError}
              </p>
            )}
          </div>

          <div
            className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Export All Chats (JSON)
              </h2>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Write all local threads and messages to a portable JSON file.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                aria-label="Export JSON path"
                value={exportPath}
                onChange={(e) => setExportPath(e.target.value)}
                className="font-mono-telemetry min-w-[240px] flex-1 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
              <button
                type="button"
                disabled={dataBusy}
                onClick={() => void handleExportChats()}
                className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                Export JSON
              </button>
            </div>
          </div>

          <div
            className="flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Local Data Folder
              </h2>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Open the folder containing Kiln SQLite database and downloaded models.
              </p>
            </div>
            <button
              type="button"
              disabled={dataBusy}
              onClick={() => void handleOpenDataFolder()}
              className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              Open Data Folder
            </button>
          </div>

          <div
            className="flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Clear All Chat History
              </h2>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Permanently deletes all local chat threads, messages, and indexed document chunks.
              </p>
            </div>
            {confirmClear ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={dataBusy}
                  onClick={() => void handleClearHistory()}
                  className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
                  style={{
                    backgroundColor: 'var(--status-err)',
                    borderColor: 'var(--status-err)',
                    color: '#FFFFFF',
                  }}
                >
                  Confirm Delete
                </button>
                <button
                  type="button"
                  disabled={dataBusy}
                  onClick={() => setConfirmClear(false)}
                  className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={dataBusy}
                onClick={() => setConfirmClear(true)}
                className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--status-err)',
                  color: 'var(--status-err)',
                }}
              >
                Clear All History
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
