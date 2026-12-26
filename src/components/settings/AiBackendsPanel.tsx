import { useCallback, useEffect, useState } from 'react';
import { invokeCommand, isTauriRuntime } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import type {
  ComfyStatusKind,
  ComfyUiNodePackStatus,
  ComfyUiStatus,
  CustomAiProvider,
  DetectedEngine,
  StorageInfo,
  UnusedModelEntry,
} from '../../types/kiln';

const DEFAULT_LOCAL_ENGINES: DetectedEngine[] = [
  {
    kind: 'kilnEngine',
    name: 'Kiln Engine',
    baseUrl: 'http://127.0.0.1:0/v1',
    status: 'stopped',
    models: [],
  },
  {
    kind: 'ollama',
    name: 'Ollama',
    baseUrl: 'http://127.0.0.1:11434',
    status: 'offline',
    models: [],
  },
  {
    kind: 'lmStudio',
    name: 'LM Studio',
    baseUrl: 'http://127.0.0.1:1234/v1',
    status: 'offline',
    models: [],
  },
  {
    kind: 'llamaCpp',
    name: 'llama.cpp',
    baseUrl: 'http://127.0.0.1:8080/v1',
    status: 'offline',
    models: [],
  },
];

const FALLBACK_NODE_PACKS: ComfyUiNodePackStatus[] = [
  {
    id: 'ComfyUI-GGUF',
    name: 'ComfyUI-GGUF',
    description: 'Load quantized GGUF diffusion models (Flux, Wan, SD3.5).',
    installed: false,
    path: '',
  },
  {
    id: 'ComfyUI-VideoHelperSuite',
    name: 'ComfyUI-VideoHelperSuite',
    description: 'Export generated video frames to MP4, WebM, and GIF.',
    installed: false,
    path: '',
  },
  {
    id: 'ComfyUI-AnimateDiff-Evolved',
    name: 'ComfyUI-AnimateDiff-Evolved',
    description: 'Motion modules and animation sampling for video workflows.',
    installed: false,
    path: '',
  },
  {
    id: 'ComfyUI-IPAdapter_plus',
    name: 'ComfyUI-IPAdapter_plus',
    description: 'Image prompt conditioning and style/face reference transfer.',
    installed: false,
    path: '',
  },
  {
    id: 'ComfyUI-RMBG',
    name: 'ComfyUI-RMBG',
    description: 'Local background removal and subject masking.',
    installed: false,
    path: '',
  },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function comfyStatusLabel(status?: ComfyStatusKind): string {
  if (status === 'managedRunning') return 'Managed Running';
  if (status === 'externalRunning') return 'External Running';
  if (status === 'installedStopped') return 'Installed (Stopped)';
  return 'Not Installed';
}

function comfyStatusColor(status?: ComfyStatusKind): string {
  if (status === 'managedRunning' || status === 'externalRunning') return 'var(--status-ok)';
  if (status === 'installedStopped') return 'var(--status-warn)';
  return 'var(--text-muted)';
}

export function AiBackendsPanel() {
  const engines = useAppStore((s) => s.engines);
  const setEngines = useAppStore((s) => s.setEngines);
  const comfyStatus = useAppStore((s) => s.comfyStatus);
  const setComfyStatus = useAppStore((s) => s.setComfyStatus);

  const [loading, setLoading] = useState(false);

  // Custom providers state
  const [customProviders, setCustomProviders] = useState<CustomAiProvider[]>([]);
  const [showAddProvider, setShowAddProvider] = useState(false);
  const [providerName, setProviderName] = useState('');
  const [providerBaseUrl, setProviderBaseUrl] = useState('');
  const [providerApiKey, setProviderApiKey] = useState('');
  const [providerBusy, setProviderBusy] = useState(false);
  const [providerStatus, setProviderStatus] = useState<string | null>(null);
  const [providerError, setProviderError] = useState<string | null>(null);

  // Storage & unused models state
  const [storageInfo, setStorageInfo] = useState<StorageInfo>({
    modelsDir: 'Default AppData/Kiln/models',
    mediaDir: 'Default AppData/Kiln',
    totalModelsBytes: 0,
    customModelsDir: '',
  });
  const [customModelsDirDraft, setCustomModelsDirDraft] = useState('');
  const [unusedModels, setUnusedModels] = useState<UnusedModelEntry[]>([]);
  const [storageBusy, setStorageBusy] = useState(false);
  const [storageStatus, setStorageStatus] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);

  // Tokens state
  const [hfToken, setHfToken] = useState('');
  const [civitaiKey, setCivitaiKey] = useState('');
  const [tokensBusy, setTokensBusy] = useState(false);
  const [tokensStatus, setTokensStatus] = useState<string | null>(null);
  const [tokensError, setTokensError] = useState<string | null>(null);

  // Kiln Engine expert tuning state
  const [gpuLayers, setGpuLayers] = useState('-1');
  const [threads, setThreads] = useState('0');
  const [ctxSize, setCtxSize] = useState('8192');
  const [flashAttn, setFlashAttn] = useState(true);
  const [expertBusy, setExpertBusy] = useState(false);
  const [expertStatus, setExpertStatus] = useState<string | null>(null);
  const [expertError, setExpertError] = useState<string | null>(null);

  // ComfyUI node packs state
  const [nodePacks, setNodePacks] = useState<ComfyUiNodePackStatus[]>(FALLBACK_NODE_PACKS);
  const [comfyBusy, setComfyBusy] = useState(false);
  const [comfyError, setComfyError] = useState<string | null>(null);

  const loadAllBackendData = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setLoading(true);
    try {
      const [
        providersRes,
        storageRes,
        unusedRes,
        hfRes,
        civitaiRes,
        gpuLayersRes,
        threadsRes,
        ctxSizeRes,
        flashAttnRes,
        comfyStatusRes,
        packsRes,
      ] = await Promise.all([
        invokeCommand<CustomAiProvider[]>('list_custom_providers').catch(() => null),
        invokeCommand<StorageInfo>('get_storage_info').catch(() => null),
        invokeCommand<UnusedModelEntry[]>('list_unused_models').catch(() => null),
        invokeCommand<string | null>('db_get_setting', { key: 'huggingface_token' }).catch(() => null),
        invokeCommand<string | null>('db_get_setting', { key: 'civitai_api_key' }).catch(() => null),
        invokeCommand<string | null>('db_get_setting', { key: 'kiln_engine_gpu_layers' }).catch(() => null),
        invokeCommand<string | null>('db_get_setting', { key: 'kiln_engine_threads' }).catch(() => null),
        invokeCommand<string | null>('db_get_setting', { key: 'kiln_engine_ctx_size' }).catch(() => null),
        invokeCommand<string | null>('db_get_setting', { key: 'kiln_engine_flash_attn' }).catch(() => null),
        invokeCommand<ComfyUiStatus>('comfy_get_status').catch(() => null),
        invokeCommand<ComfyUiNodePackStatus[]>('list_comfyui_node_packs').catch(() => null),
      ]);

      if (Array.isArray(providersRes)) setCustomProviders(providersRes);
      if (storageRes) {
        setStorageInfo(storageRes);
        setCustomModelsDirDraft(storageRes.customModelsDir ?? '');
      }
      if (Array.isArray(unusedRes)) setUnusedModels(unusedRes);
      if (hfRes !== null) setHfToken(hfRes);
      if (civitaiRes !== null) setCivitaiKey(civitaiRes);
      if (gpuLayersRes !== null && gpuLayersRes !== '') setGpuLayers(gpuLayersRes);
      if (threadsRes !== null && threadsRes !== '') setThreads(threadsRes);
      if (ctxSizeRes !== null && ctxSizeRes !== '') setCtxSize(ctxSizeRes);
      if (flashAttnRes !== null && flashAttnRes !== '') {
        const lower = flashAttnRes.trim().toLowerCase();
        setFlashAttn(!(lower === 'false' || lower === '0' || lower === 'off'));
      }
      if (comfyStatusRes) setComfyStatus(comfyStatusRes);
      if (Array.isArray(packsRes) && packsRes.length > 0) setNodePacks(packsRes);
    } finally {
      setLoading(false);
    }
  }, [setComfyStatus]);

  useEffect(() => {
    void loadAllBackendData();
  }, [loadAllBackendData]);

  const localEngines = engines.length > 0
    ? engines.filter((e) => e.kind !== 'custom')
    : DEFAULT_LOCAL_ENGINES;

  const handleRescanEngines = async () => {
    setProviderError(null);
    setProviderBusy(true);
    try {
      if (isTauriRuntime()) {
        const detected = await invokeCommand<DetectedEngine[]>('detect_engines');
        if (Array.isArray(detected)) setEngines(detected);
      }
      setProviderStatus('Rescanned local inference engines.');
    } catch (err) {
      setProviderError(err instanceof Error ? err.message : String(err));
    } finally {
      setProviderBusy(false);
    }
  };

  const handleInstallKilnEngine = async () => {
    setProviderError(null);
    setProviderStatus('Downloading and installing Kiln Engine (llama-server)...');
    setProviderBusy(true);
    try {
      if (isTauriRuntime()) {
        await invokeCommand<string>('install_kiln_engine');
        const detected = await invokeCommand<DetectedEngine[]>('detect_engines');
        if (Array.isArray(detected)) setEngines(detected);
      }
      setProviderStatus('Kiln Engine (llama-server) installed and ready.');
    } catch (err) {
      setProviderStatus(null);
      setProviderError(err instanceof Error ? err.message : String(err));
    } finally {
      setProviderBusy(false);
    }
  };

  const handleAddProvider = async () => {
    setProviderError(null);
    setProviderStatus(null);
    const trimmedName = providerName.trim();
    const trimmedUrl = providerBaseUrl.trim();
    const lowerUrl = trimmedUrl.toLowerCase();

    if (!trimmedName) {
      setProviderError('Provider name is required.');
      return;
    }
    if (!lowerUrl.startsWith('http://') && !lowerUrl.startsWith('https://')) {
      setProviderError('Base URL must start with http:// or https://.');
      return;
    }

    setProviderBusy(true);
    try {
      let saved: CustomAiProvider;
      if (isTauriRuntime()) {
        saved = await invokeCommand<CustomAiProvider>('save_custom_provider', {
          provider: {
            id: null,
            name: trimmedName,
            baseUrl: trimmedUrl,
            apiKey: providerApiKey.trim() || null,
            enabled: true,
          },
        });
      } else {
        saved = {
          id: `provider-${Date.now()}`,
          name: trimmedName,
          baseUrl: trimmedUrl,
          apiKey: providerApiKey.trim() || null,
          enabled: true,
        };
      }
      setCustomProviders((prev) => [...prev.filter((p) => p.id !== saved.id), saved]);
      setProviderName('');
      setProviderBaseUrl('');
      setProviderApiKey('');
      setShowAddProvider(false);
      setProviderStatus(`Added provider ${saved.name}.`);
    } catch (err) {
      setProviderError(err instanceof Error ? err.message : String(err));
    } finally {
      setProviderBusy(false);
    }
  };

  const handleDeleteProvider = async (id: string, name: string) => {
    setProviderError(null);
    setProviderStatus(null);
    setProviderBusy(true);
    try {
      if (isTauriRuntime()) {
        await invokeCommand<void>('delete_custom_provider', { id });
      }
      setCustomProviders((prev) => prev.filter((p) => p.id !== id));
      setProviderStatus(`Removed provider ${name}.`);
    } catch (err) {
      setProviderError(err instanceof Error ? err.message : String(err));
    } finally {
      setProviderBusy(false);
    }
  };

  const handleSaveModelsDir = async () => {
    setStorageError(null);
    setStorageStatus(null);
    setStorageBusy(true);
    try {
      const trimmed = customModelsDirDraft.trim();
      if (isTauriRuntime()) {
        await invokeCommand<void>('db_set_setting', {
          key: 'storage_models_dir',
          value: trimmed,
        });
        const updated = await invokeCommand<StorageInfo>('get_storage_info').catch(() => null);
        if (updated) setStorageInfo(updated);
      } else {
        setStorageInfo((prev) => ({
          ...prev,
          customModelsDir: trimmed,
          modelsDir: trimmed || prev.modelsDir,
        }));
      }
      setStorageStatus(
        trimmed
          ? `Models storage path set to ${trimmed}.`
          : 'Models storage path reset to default AppData folder.',
      );
    } catch (err) {
      setStorageError(err instanceof Error ? err.message : String(err));
    } finally {
      setStorageBusy(false);
    }
  };

  const handleRemoveUnusedModel = async (model: UnusedModelEntry) => {
    setStorageError(null);
    setStorageStatus(null);
    setStorageBusy(true);
    try {
      if (isTauriRuntime()) {
        await invokeCommand<void>('delete_installed_model', { modelId: model.id });
        const [refreshedModels, refreshedStorage] = await Promise.all([
          invokeCommand<UnusedModelEntry[]>('list_unused_models').catch(() => null),
          invokeCommand<StorageInfo>('get_storage_info').catch(() => null),
        ]);
        if (Array.isArray(refreshedModels)) setUnusedModels(refreshedModels);
        if (refreshedStorage) setStorageInfo(refreshedStorage);
      } else {
        setUnusedModels((prev) => prev.filter((m) => m.id !== model.id));
      }
      setStorageStatus(`Removed ${model.name} (${formatBytes(model.sizeBytes)}).`);
    } catch (err) {
      setStorageError(err instanceof Error ? err.message : String(err));
    } finally {
      setStorageBusy(false);
    }
  };

  const handleSaveTokens = async () => {
    setTokensError(null);
    setTokensStatus(null);
    setTokensBusy(true);
    try {
      if (isTauriRuntime()) {
        await Promise.all([
          invokeCommand<void>('db_set_setting', {
            key: 'huggingface_token',
            value: hfToken.trim(),
          }),
          invokeCommand<void>('db_set_setting', {
            key: 'civitai_api_key',
            value: civitaiKey.trim(),
          }),
        ]);
      }
      setTokensStatus('Hugging Face token and CivitAI API key saved locally in SQLite.');
    } catch (err) {
      setTokensError(err instanceof Error ? err.message : String(err));
    } finally {
      setTokensBusy(false);
    }
  };

  const handleClearTokens = async () => {
    setTokensError(null);
    setTokensStatus(null);
    setTokensBusy(true);
    try {
      setHfToken('');
      setCivitaiKey('');
      if (isTauriRuntime()) {
        await Promise.all([
          invokeCommand<void>('db_set_setting', { key: 'huggingface_token', value: '' }),
          invokeCommand<void>('db_set_setting', { key: 'civitai_api_key', value: '' }),
        ]);
      }
      setTokensStatus('Cleared Hugging Face token and CivitAI API key.');
    } catch (err) {
      setTokensError(err instanceof Error ? err.message : String(err));
    } finally {
      setTokensBusy(false);
    }
  };

  const handleSaveExpertSettings = async () => {
    setExpertError(null);
    setExpertStatus(null);

    const parsedLayers = Number(gpuLayers);
    const parsedThreads = Number(threads);
    const parsedCtx = Number(ctxSize);

    if (!Number.isInteger(parsedLayers) || parsedLayers < -1 || parsedLayers > 99) {
      setExpertError('GPU Offload Layers must be an integer between -1 (auto) and 99.');
      return;
    }
    if (!Number.isInteger(parsedThreads) || parsedThreads < 0 || parsedThreads > 256) {
      setExpertError('CPU Threads must be an integer between 0 (auto) and 256.');
      return;
    }
    if (!Number.isInteger(parsedCtx) || parsedCtx < 2048 || parsedCtx > 262144) {
      setExpertError('Context Size must be between 2048 and 262144 tokens.');
      return;
    }

    setExpertBusy(true);
    try {
      if (isTauriRuntime()) {
        await Promise.all([
          invokeCommand<void>('db_set_setting', {
            key: 'kiln_engine_gpu_layers',
            value: String(parsedLayers),
          }),
          invokeCommand<void>('db_set_setting', {
            key: 'kiln_engine_threads',
            value: String(parsedThreads),
          }),
          invokeCommand<void>('db_set_setting', {
            key: 'kiln_engine_ctx_size',
            value: String(parsedCtx),
          }),
          invokeCommand<void>('db_set_setting', {
            key: 'kiln_engine_flash_attn',
            value: flashAttn ? 'true' : 'false',
          }),
        ]);
      }
      setExpertStatus('Kiln Engine expert settings saved. Applied on next model load.');
    } catch (err) {
      setExpertError(err instanceof Error ? err.message : String(err));
    } finally {
      setExpertBusy(false);
    }
  };

  const handleRefreshComfy = async () => {
    setComfyError(null);
    setComfyBusy(true);
    try {
      if (isTauriRuntime()) {
        const [statusRes, packsRes] = await Promise.all([
          invokeCommand<ComfyUiStatus>('comfy_get_status'),
          invokeCommand<ComfyUiNodePackStatus[]>('list_comfyui_node_packs'),
        ]);
        if (statusRes) setComfyStatus(statusRes);
        if (Array.isArray(packsRes)) setNodePacks(packsRes);
      }
    } catch (err) {
      setComfyError(err instanceof Error ? err.message : String(err));
    } finally {
      setComfyBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-5" data-testid="ai-backends-panel">
      {loading && (
        <p role="status" className="text-xs" style={{ color: 'var(--text-secondary)' }}>
          Loading AI backend settings...
        </p>
      )}

      {/* 1. Providers */}
      <div
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              Providers
            </h2>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Active local inference engines and custom OpenAI-compatible endpoints.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={providerBusy}
              onClick={() => void handleRescanEngines()}
              className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-60"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              Rescan
            </button>
            <button
              type="button"
              onClick={() => {
                setShowAddProvider((prev) => !prev);
                setProviderError(null);
              }}
              aria-expanded={showAddProvider}
              className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-fg)',
              }}
            >
              + Add Provider
            </button>
          </div>
        </div>

        <ul className="flex flex-col gap-1.5" aria-label="Local engines">
          {localEngines.map((eng) => (
            <li
              key={`${eng.kind}-${eng.name}`}
              className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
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
              <div className="flex items-center gap-2">
                {eng.kind === 'kilnEngine' && eng.status === 'notInstalled' && (
                  <button
                    type="button"
                    disabled={providerBusy}
                    onClick={() => void handleInstallKilnEngine()}
                    className="rounded-[var(--radius-sm)] px-2.5 py-1 text-[11px] font-semibold transition-colors disabled:opacity-60"
                    style={{
                      backgroundColor: 'var(--accent)',
                      color: 'var(--accent-fg)',
                    }}
                  >
                    {providerBusy ? 'Installing...' : 'Install Engine'}
                  </button>
                )}
                <span
                  className="font-mono-telemetry text-[11px]"
                  style={{
                    color: eng.status === 'running' ? 'var(--status-ok)' : 'var(--text-muted)',
                  }}
                >
                  {eng.status === 'running' ? `running (${eng.models.length})` : eng.status}
                </span>
              </div>
            </li>
          ))}
        </ul>

        {customProviders.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <h3
              className="text-[11px] font-semibold tracking-wider uppercase"
              style={{ color: 'var(--text-muted)' }}
            >
              Custom OpenAI-Compatible Providers
            </h3>
            <ul className="flex flex-col gap-1.5" aria-label="Custom providers">
              {customProviders.map((prov) => (
                <li
                  key={prov.id}
                  className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                      {prov.name}
                    </span>
                    <span
                      className="font-mono-telemetry truncate text-[11px]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {prov.baseUrl}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={providerBusy}
                    onClick={() => void handleDeleteProvider(prov.id, prov.name)}
                    aria-label={`Delete ${prov.name}`}
                    className="rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-60"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--status-err)',
                    }}
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {showAddProvider && (
          <div
            className="flex flex-col gap-3 rounded-[var(--radius-sm)] border p-3"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-strong)',
            }}
          >
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="custom-provider-name"
                  className="text-xs font-medium"
                  style={{ color: 'var(--text-primary)' }}
                >
                  Provider Name
                </label>
                <input
                  id="custom-provider-name"
                  type="text"
                  value={providerName}
                  onChange={(e) => setProviderName(e.target.value)}
                  placeholder="vLLM Local"
                  className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="custom-provider-url"
                  className="text-xs font-medium"
                  style={{ color: 'var(--text-primary)' }}
                >
                  Base URL
                </label>
                <input
                  id="custom-provider-url"
                  type="url"
                  value={providerBaseUrl}
                  onChange={(e) => setProviderBaseUrl(e.target.value)}
                  placeholder="http://localhost:8000/v1"
                  className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="custom-provider-api-key"
                className="text-xs font-medium"
                style={{ color: 'var(--text-primary)' }}
              >
                API Key (Optional)
              </label>
              <input
                id="custom-provider-api-key"
                type="password"
                autoComplete="off"
                value={providerApiKey}
                onChange={(e) => setProviderApiKey(e.target.value)}
                placeholder="Optional bearer key"
                className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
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
                disabled={providerBusy}
                onClick={() => void handleAddProvider()}
                className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                Save Provider
              </button>
              <button
                type="button"
                onClick={() => setShowAddProvider(false)}
                className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {providerStatus && (
          <p role="status" className="text-xs" style={{ color: 'var(--status-ok)' }}>
            {providerStatus}
          </p>
        )}
        {providerError && (
          <p role="alert" className="text-xs" style={{ color: 'var(--status-err)' }}>
            {providerError}
          </p>
        )}
      </div>

      {/* 2. Unused Models & Storage */}
      <div
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              Unused Models &amp; Storage
            </h2>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Inspect disk usage for Kiln-managed GGUF downloads or override the models directory.
            </p>
          </div>
          <span
            className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            Total: {formatBytes(storageInfo.totalModelsBytes)}
          </span>
        </div>

        <div className="flex flex-col gap-1 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span style={{ color: 'var(--text-secondary)' }}>Active Models Directory:</span>
            <span
              className="font-mono-telemetry break-all text-[11px]"
              style={{ color: 'var(--text-primary)' }}
            >
              {storageInfo.modelsDir}
            </span>
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <label
            htmlFor="storage-models-dir-input"
            className="text-xs font-medium"
            style={{ color: 'var(--text-primary)' }}
          >
            Custom Models Storage Path (Optional)
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              id="storage-models-dir-input"
              type="text"
              value={customModelsDirDraft}
              onChange={(e) => setCustomModelsDirDraft(e.target.value)}
              placeholder="Leave blank for default AppData models folder"
              className="font-mono-telemetry min-w-[220px] flex-1 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <button
              type="button"
              disabled={storageBusy}
              onClick={() => void handleSaveModelsDir()}
              className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-fg)',
              }}
            >
              Save Path
            </button>
          </div>
        </div>

        {unusedModels.length === 0 ? (
          <p
            className="rounded-[var(--radius-sm)] border px-3 py-2.5 text-xs"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
          >
            No managed GGUF models downloaded yet. Externally imported GGUF files are never
            deleted.
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5" aria-label="Downloaded models">
            {unusedModels.map((model) => (
              <li
                key={model.id}
                className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex min-w-0 flex-col">
                  <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                    {model.name}
                  </span>
                  <span
                    className="font-mono-telemetry truncate text-[11px]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {model.filePath}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2.5">
                  <span
                    className="font-mono-telemetry text-[11px]"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {formatBytes(model.sizeBytes)}
                  </span>
                  <button
                    type="button"
                    disabled={storageBusy}
                    onClick={() => void handleRemoveUnusedModel(model)}
                    aria-label={`Remove ${model.name}`}
                    className="rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-60"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--status-err)',
                    }}
                  >
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {storageStatus && (
          <p role="status" className="text-xs" style={{ color: 'var(--status-ok)' }}>
            {storageStatus}
          </p>
        )}
        {storageError && (
          <p role="alert" className="text-xs" style={{ color: 'var(--status-err)' }}>
            {storageError}
          </p>
        )}
      </div>

      {/* 3. CivitAI API Key & Hugging Face Token */}
      <div
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div>
          <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            CivitAI API Key &amp; Hugging Face Token
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Used for gated Hugging Face models and CivitAI LoRA downloads. Stored locally in
            SQLite and sent only to Hugging Face or CivitAI when downloading.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label
              htmlFor="hf-token-input"
              className="text-xs font-medium"
              style={{ color: 'var(--text-primary)' }}
            >
              Hugging Face Token
            </label>
            <input
              id="hf-token-input"
              type="password"
              autoComplete="off"
              value={hfToken}
              onChange={(e) => setHfToken(e.target.value)}
              placeholder="hf_..."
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
              htmlFor="civitai-api-key-input"
              className="text-xs font-medium"
              style={{ color: 'var(--text-primary)' }}
            >
              CivitAI API Key
            </label>
            <input
              id="civitai-api-key-input"
              type="password"
              autoComplete="off"
              value={civitaiKey}
              onChange={(e) => setCivitaiKey(e.target.value)}
              placeholder="CivitAI API key"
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
            disabled={tokensBusy}
            onClick={() => void handleSaveTokens()}
            className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
            style={{
              backgroundColor: 'var(--accent)',
              color: 'var(--accent-fg)',
            }}
          >
            Save Tokens
          </button>
          <button
            type="button"
            disabled={tokensBusy}
            onClick={() => void handleClearTokens()}
            className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            Clear Tokens
          </button>
        </div>

        {tokensStatus && (
          <p role="status" className="text-xs" style={{ color: 'var(--status-ok)' }}>
            {tokensStatus}
          </p>
        )}
        {tokensError && (
          <p role="alert" className="text-xs" style={{ color: 'var(--status-err)' }}>
            {tokensError}
          </p>
        )}
      </div>

      {/* 4. Kiln Engine (Expert) */}
      <div
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div>
          <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            Kiln Engine (Expert)
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Fine-tune llama-server launch flags for GPU offload, CPU threads, context size, and
            Flash Attention.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-1">
            <label
              htmlFor="kiln-gpu-layers-input"
              className="text-xs font-medium"
              style={{ color: 'var(--text-primary)' }}
            >
              GPU Offload Layers (-ngl)
            </label>
            <input
              id="kiln-gpu-layers-input"
              type="number"
              min={-1}
              max={99}
              step={1}
              value={gpuLayers}
              onChange={(e) => setGpuLayers(e.target.value)}
              className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              -1 = auto/all, 0 = CPU only
            </span>
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="kiln-threads-input"
              className="text-xs font-medium"
              style={{ color: 'var(--text-primary)' }}
            >
              CPU Threads (-t)
            </label>
            <input
              id="kiln-threads-input"
              type="number"
              min={0}
              max={256}
              step={1}
              value={threads}
              onChange={(e) => setThreads(e.target.value)}
              className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              0 = automatic
            </span>
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="kiln-ctx-size-input"
              className="text-xs font-medium"
              style={{ color: 'var(--text-primary)' }}
            >
              Context Size (-c)
            </label>
            <input
              id="kiln-ctx-size-input"
              type="number"
              min={2048}
              max={262144}
              step={1024}
              value={ctxSize}
              onChange={(e) => setCtxSize(e.target.value)}
              className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              2048 to 262144 tokens
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-2.5">
            <button
              id="kiln-flash-attn-toggle"
              type="button"
              role="switch"
              aria-checked={flashAttn}
              aria-label="Flash Attention"
              onClick={() => setFlashAttn((prev) => !prev)}
              className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
              style={{
                backgroundColor: flashAttn ? 'var(--accent)' : 'var(--bg-canvas)',
                borderColor: flashAttn ? 'var(--accent)' : 'var(--border-subtle)',
                color: flashAttn ? 'var(--accent-fg)' : 'var(--text-primary)',
              }}
            >
              Flash Attention: {flashAttn ? 'On' : 'Off'}
            </button>
          </div>

          <button
            type="button"
            disabled={expertBusy}
            onClick={() => void handleSaveExpertSettings()}
            className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
            style={{
              backgroundColor: 'var(--accent)',
              color: 'var(--accent-fg)',
            }}
          >
            Save Engine Tuning
          </button>
        </div>

        {expertStatus && (
          <p role="status" className="text-xs" style={{ color: 'var(--status-ok)' }}>
            {expertStatus}
          </p>
        )}
        {expertError && (
          <p role="alert" className="text-xs" style={{ color: 'var(--status-err)' }}>
            {expertError}
          </p>
        )}
      </div>

      {/* 5. ComfyUI (Image & Video) & Node Packs */}
      <div
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              ComfyUI (Image &amp; Video) &amp; Node Packs
            </h2>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Local ComfyUI runtime status and installed custom_nodes packs.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span
              className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px]"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: comfyStatusColor(comfyStatus?.status),
              }}
            >
              {comfyStatusLabel(comfyStatus?.status)}
            </span>
            <button
              type="button"
              disabled={comfyBusy}
              onClick={() => void handleRefreshComfy()}
              className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-60"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              Refresh
            </button>
          </div>
        </div>

        {comfyStatus && (
          <div className="flex flex-wrap items-center gap-3 text-[11px]">
            <span className="font-mono-telemetry" style={{ color: 'var(--text-muted)' }}>
              Endpoint: {comfyStatus.baseUrl}
            </span>
            {comfyStatus.installDir && (
              <span className="font-mono-telemetry break-all" style={{ color: 'var(--text-muted)' }}>
                Dir: {comfyStatus.installDir}
              </span>
            )}
          </div>
        )}

        <ul className="flex flex-col gap-1.5" aria-label="ComfyUI custom node packs">
          {nodePacks.map((pack) => (
            <li
              key={pack.id}
              className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="flex min-w-0 flex-col">
                <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                  {pack.name}
                </span>
                <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                  {pack.description}
                </span>
              </div>
              <span
                className="font-mono-telemetry shrink-0 rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: pack.installed ? 'var(--status-ok)' : 'var(--border-subtle)',
                  color: pack.installed ? 'var(--status-ok)' : 'var(--text-muted)',
                }}
              >
                {pack.installed ? 'Installed' : 'Not installed'}
              </span>
            </li>
          ))}
        </ul>

        {comfyError && (
          <p role="alert" className="text-xs" style={{ color: 'var(--status-err)' }}>
            {comfyError}
          </p>
        )}
      </div>
    </div>
  );
}
