import { useCallback, useEffect, useMemo, useState } from 'react';
const kilnLogo = '/prism.svg';
import { invokeCommand, isTauriRuntime, listenEvent } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import type {
  CatalogModel,
  ComfyInstallProgressEvent,
  ComfyUiStatus,
  DetectedEngine,
  DownloadProgressEvent,
  EngineInstallProgressEvent,
  HardwareTelemetry,
  LocalModelRecord,
  VoiceInstallProgressEvent,
  VoiceStatus,
} from '../../types/kiln';

const ONBOARDING_STORAGE_KEY = 'kiln.onboarding_completed';

const HIGH_VRAM_PREFERRED_IDS = [
  'qwen3-14b-abliterated',
  'gemma-3-12b-abliterated',
  'qwen3-coder-8b',
  'llama-3.1-8b-abliterated',
  'mistral-nemo-12b',
  'gemma-3-12b',
];

const MID_VRAM_PREFERRED_IDS = [
  'qwen3-4b-abliterated',
  'llama-3.2-3b-abliterated',
  'qwen3-4b',
  'gemma-3-4b-vision',
  'qwen3-coder-8b',
  'llama-3.1-8b-abliterated',
];

const LOW_VRAM_PREFERRED_IDS = [
  'qwen3-1.7b',
  'llama-3.2-3b-abliterated',
  'qwen3-4b',
  'gemma-3-4b-vision',
];

function pickByPriority(
  catalog: CatalogModel[],
  preferredIds: string[],
  predicate: (model: CatalogModel) => boolean,
  fallbackSort: (a: CatalogModel, b: CatalogModel) => number,
  limit = 3,
): CatalogModel[] {
  const byId = new Map<string, CatalogModel>();
  for (const model of catalog) {
    byId.set(model.id, model);
  }

  const picked: CatalogModel[] = [];
  const seen = new Set<string>();

  for (const id of preferredIds) {
    const candidate = byId.get(id);
    if (candidate && predicate(candidate) && !seen.has(candidate.id)) {
      picked.push(candidate);
      seen.add(candidate.id);
      if (picked.length >= limit) {
        return picked;
      }
    }
  }

  const remaining = catalog
    .filter((m) => !seen.has(m.id) && predicate(m))
    .sort(fallbackSort);

  for (const candidate of remaining) {
    picked.push(candidate);
    seen.add(candidate.id);
    if (picked.length >= limit) {
      return picked;
    }
  }

  if (picked.length < limit) {
    const anyRemaining = catalog
      .filter((m) => !seen.has(m.id))
      .sort((a, b) => a.sizeMb - b.sizeMb);
    for (const candidate of anyRemaining) {
      picked.push(candidate);
      seen.add(candidate.id);
      if (picked.length >= limit) {
        break;
      }
    }
  }

  return picked;
}

export function pickRecommendedStarterModels(
  catalog: CatalogModel[],
  vramTotalMb: number,
  ramTotalMb: number,
): CatalogModel[] {
  if (catalog.length === 0) {
    return [];
  }

  const vramGb = vramTotalMb / 1024;
  const ramGb = ramTotalMb / 1024;

  // High VRAM (>= 12 GB): recommend 8B-14B models that fit cleanly in VRAM.
  if (vramGb >= 12) {
    const maxSizeMb = Math.max(vramTotalMb * 0.85, 10240);
    return pickByPriority(
      catalog,
      HIGH_VRAM_PREFERRED_IDS,
      (m) => m.sizeMb >= 4500 && m.sizeMb <= maxSizeMb && m.fitStatus !== 'tooLarge',
      (a, b) => b.sizeMb - a.sizeMb,
      3,
    );
  }

  // Mid VRAM (4-11 GB): recommend 3B-8B models that fit VRAM.
  if (vramGb >= 4) {
    const maxSizeMb = Math.max(vramTotalMb * 0.9, 5200);
    return pickByPriority(
      catalog,
      MID_VRAM_PREFERRED_IDS,
      (m) =>
        (m.fitStatus === 'fitsVram' || m.sizeMb <= maxSizeMb) &&
        m.sizeMb >= 1900 &&
        m.sizeMb <= maxSizeMb,
      (a, b) => {
        const fitDiff = Number(b.fitStatus === 'fitsVram') - Number(a.fitStatus === 'fitsVram');
        if (fitDiff !== 0) return fitDiff;
        return b.sizeMb - a.sizeMb;
      },
      3,
    );
  }

  // Low VRAM (< 4 GB) or CPU-only: recommend smallest models <= 3.5 GB.
  const cpuMaxSizeMb = ramGb > 0 && ramGb < 8 ? 2200 : 3584;
  return pickByPriority(
    catalog,
    LOW_VRAM_PREFERRED_IDS,
    (m) => m.sizeMb <= cpuMaxSizeMb,
    (a, b) => a.sizeMb - b.sizeMb,
    3,
  );
}

function formatSizeMb(sizeMb: number): string {
  if (sizeMb >= 1024) {
    return `${(sizeMb / 1024).toFixed(1)} GB`;
  }
  return `${Math.round(sizeMb)} MB`;
}

function formatBytesProgress(downloadedBytes: number, totalBytes: number): string {
  const fmt = (bytes: number) => {
    const mb = bytes / (1024 * 1024);
    if (mb >= 1024) {
      return `${(mb / 1024).toFixed(2)} GB`;
    }
    return `${Math.round(mb)} MB`;
  };
  if (totalBytes > 0) {
    return `${fmt(downloadedBytes)} / ${fmt(totalBytes)}`;
  }
  if (downloadedBytes > 0) {
    return fmt(downloadedBytes);
  }
  return 'Starting...';
}

function persistOnboardingCompletedLocal(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ONBOARDING_STORAGE_KEY, 'true');
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

function CheckIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.5 8.5l3 3 6-6.5" />
    </svg>
  );
}

const STEP_LABELS: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: 'Welcome',
  1: 'Step 1 of 4 · Engine',
  2: 'Step 2 of 4 · Starter Model',
  3: 'Step 3 of 4 · Studio & Voice (Optional)',
  4: 'Step 4 of 4 · Ready',
};

export function OnboardingWizard() {
  const telemetry = useAppStore((s) => s.telemetry);
  const setTelemetry = useAppStore((s) => s.setTelemetry);
  const engines = useAppStore((s) => s.engines);
  const setEngines = useAppStore((s) => s.setEngines);
  const catalogModels = useAppStore((s) => s.catalogModels);
  const setCatalogModels = useAppStore((s) => s.setCatalogModels);
  const localModels = useAppStore((s) => s.localModels);
  const setLocalModels = useAppStore((s) => s.setLocalModels);
  const activeModel = useAppStore((s) => s.activeModel);
  const setActiveModel = useAppStore((s) => s.setActiveModel);
  const comfyStatus = useAppStore((s) => s.comfyStatus);
  const setComfyStatus = useAppStore((s) => s.setComfyStatus);
  const voiceStatus = useAppStore((s) => s.voiceStatus);
  const setVoiceStatus = useAppStore((s) => s.setVoiceStatus);
  const setOnboardingOpen = useAppStore((s) => s.setOnboardingOpen);

  const [step, setStep] = useState<0 | 1 | 2 | 3 | 4>(0);
  const [showOtherEngines, setShowOtherEngines] = useState(false);
  const [rescanningEngines, setRescanningEngines] = useState(false);
  const [installingEngine, setInstallingEngine] = useState(false);
  const [engineInstallProgress, setEngineInstallProgress] =
    useState<EngineInstallProgressEvent | null>(null);
  const [engineError, setEngineError] = useState<string | null>(null);

  const [downloads, setDownloads] = useState<Record<string, DownloadProgressEvent>>({});
  const [activeDownloadId, setActiveDownloadId] = useState<string | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);

  const [installingComfy, setInstallingComfy] = useState(false);
  const [comfyProgress, setComfyProgress] = useState<ComfyInstallProgressEvent | null>(null);
  const [comfyError, setComfyError] = useState<string | null>(null);

  const [installingVoice, setInstallingVoice] = useState(false);
  const [voiceProgress, setVoiceProgress] = useState<VoiceInstallProgressEvent | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const [finishing, setFinishing] = useState(false);

  const refreshSystemState = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const [hw, detected, catalog, installed, comfy, voice] = await Promise.all([
      invokeCommand<HardwareTelemetry>('get_hardware_telemetry').catch(() => null),
      invokeCommand<DetectedEngine[]>('detect_engines').catch(() => null),
      invokeCommand<CatalogModel[]>('get_model_catalog').catch(() => null),
      invokeCommand<LocalModelRecord[]>('db_list_local_models').catch(() => null),
      invokeCommand<ComfyUiStatus>('comfy_get_status').catch(() => null),
      invokeCommand<VoiceStatus>('voice_get_status').catch(() => null),
    ]);

    if (hw) {
      const current = useAppStore.getState().telemetry;
      setTelemetry({
        ...current,
        gpuName: hw.gpuName ?? (hw.cpuName ? `CPU (${hw.cpuName})` : 'CPU Only'),
        vramUsedMb: hw.vramUsedMb ?? 0,
        vramTotalMb: hw.vramTotalMb ?? 0,
        ramUsedMb: hw.ramUsedMb,
        ramTotalMb: hw.ramTotalMb,
      });
    }
    if (Array.isArray(detected)) setEngines(detected);
    if (Array.isArray(catalog)) setCatalogModels(catalog);
    if (Array.isArray(installed)) setLocalModels(installed);
    if (comfy) setComfyStatus(comfy);
    if (voice) setVoiceStatus(voice);
  }, [
    setCatalogModels,
    setComfyStatus,
    setEngines,
    setLocalModels,
    setTelemetry,
    setVoiceStatus,
  ]);

  useEffect(() => {
    void refreshSystemState();
  }, [refreshSystemState]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const unlisteners: Array<() => void> = [];

    const register = async <T,>(eventName: string, handler: (payload: T) => void) => {
      const unlisten = await listenEvent<T>(eventName, handler);
      if (!active) {
        unlisten();
        return;
      }
      unlisteners.push(unlisten);
    };

    const setup = async () => {
      await Promise.all([
        register<EngineInstallProgressEvent>('engine-install-progress', (ev) => {
          if (!active) return;
          setEngineInstallProgress(ev);
          if (ev.stage === 'completed') {
            setInstallingEngine(false);
            void refreshSystemState();
          }
        }),
        register<DownloadProgressEvent>('download-progress', (ev) => {
          if (!active) return;
          setDownloads((prev) => ({ ...prev, [ev.id]: ev }));
          if (ev.status === 'completed' || ev.status === 'cancelled') {
            setActiveDownloadId((curr) => (curr === ev.id ? null : curr));
            void invokeCommand<LocalModelRecord[]>('db_list_local_models')
              .then((list) => {
                if (active && Array.isArray(list)) {
                  setLocalModels(list);
                }
              })
              .catch(() => {});
          }
        }),
        register<ComfyInstallProgressEvent>('comfy-install-progress', (ev) => {
          if (active) setComfyProgress(ev);
        }),
        register<VoiceInstallProgressEvent>('voice-install-progress', (ev) => {
          if (active) setVoiceProgress(ev);
        }),
      ]);
    };

    void setup();
    return () => {
      active = false;
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, [refreshSystemState, setLocalModels]);

  const kilnEngine = useMemo(
    () => engines.find((e) => e.kind === 'kilnEngine') ?? null,
    [engines],
  );
  const kilnEngineReady =
    kilnEngine?.status === 'running' || kilnEngine?.status === 'stopped';
  const otherEngines = useMemo(
    () => engines.filter((e) => e.kind !== 'kilnEngine'),
    [engines],
  );
  const anyEngineReady =
    kilnEngineReady || engines.some((e) => e.status === 'running');

  const ollamaModels = useMemo(() => {
    const ollama = engines.find((e) => e.kind === 'ollama');
    return new Set(ollama?.models ?? []);
  }, [engines]);

  const installedIds = useMemo(
    () => new Set(localModels.map((m) => m.id)),
    [localModels],
  );

  const recommendedModels = useMemo(
    () =>
      pickRecommendedStarterModels(
        catalogModels,
        telemetry.vramTotalMb,
        telemetry.ramTotalMb ?? 0,
      ),
    [catalogModels, telemetry.ramTotalMb, telemetry.vramTotalMb],
  );

  const comfyInstalled =
    comfyStatus?.status === 'managedRunning' ||
    comfyStatus?.status === 'externalRunning' ||
    comfyStatus?.status === 'installedStopped';

  const voiceInstalled = voiceStatus?.installed === true;

  const hardwarePillText = useMemo(() => {
    const parts: string[] = [];
    if (telemetry.vramTotalMb > 0) {
      parts.push(telemetry.gpuName || 'Detected GPU');
      parts.push(`${(telemetry.vramTotalMb / 1024).toFixed(1)} GB VRAM`);
    } else {
      parts.push(
        telemetry.gpuName && telemetry.gpuName !== 'Detecting GPU'
          ? telemetry.gpuName
          : 'CPU Only',
      );
    }
    if (telemetry.ramTotalMb && telemetry.ramTotalMb > 0) {
      parts.push(`${(telemetry.ramTotalMb / 1024).toFixed(1)} GB RAM`);
    }
    return parts.join(' · ');
  }, [telemetry.gpuName, telemetry.ramTotalMb, telemetry.vramTotalMb]);

  const starterSubtitle = useMemo(() => {
    const ramGb =
      telemetry.ramTotalMb && telemetry.ramTotalMb > 0
        ? (telemetry.ramTotalMb / 1024).toFixed(1)
        : null;
    if (telemetry.vramTotalMb > 0) {
      const vramGb = (telemetry.vramTotalMb / 1024).toFixed(1);
      return ramGb
        ? `Recommended for your ${vramGb} GB GPU and ${ramGb} GB RAM`
        : `Recommended for your ${vramGb} GB GPU`;
    }
    return ramGb
      ? `Recommended for your CPU-only machine (${ramGb} GB RAM)`
      : 'Recommended lightweight models for CPU-only inference';
  }, [telemetry.ramTotalMb, telemetry.vramTotalMb]);

  const markOnboardingCompleted = async () => {
    persistOnboardingCompletedLocal();
    if (isTauriRuntime()) {
      await invokeCommand<void>('db_set_setting', {
        key: 'onboarding_completed',
        value: 'true',
      }).catch(() => {});
    }
  };

  const handleSkipSetup = async () => {
    await markOnboardingCompleted();
    setOnboardingOpen(false);
  };

  const handleInstallKilnEngine = async () => {
    setEngineError(null);
    if (!isTauriRuntime()) {
      setEngineError('Installing Kiln Engine requires the Kiln desktop app.');
      return;
    }
    setInstallingEngine(true);
    setEngineInstallProgress({
      stage: 'starting',
      downloadedBytes: 0,
      totalBytes: 0,
      percent: 0,
      status: 'Preparing Kiln Engine download...',
    });
    try {
      await invokeCommand<string>('install_kiln_engine');
      const detected = await invokeCommand<DetectedEngine[]>('detect_engines').catch(() => null);
      if (Array.isArray(detected)) {
        setEngines(detected);
      }
    } catch (err) {
      setEngineError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingEngine(false);
    }
  };

  const handleRescanEngines = async () => {
    setEngineError(null);
    if (!isTauriRuntime()) return;
    setRescanningEngines(true);
    try {
      const detected = await invokeCommand<DetectedEngine[]>('detect_engines');
      if (Array.isArray(detected)) {
        setEngines(detected);
      }
    } catch (err) {
      setEngineError(err instanceof Error ? err.message : String(err));
    } finally {
      setRescanningEngines(false);
    }
  };

  const handleDownloadModel = async (model: CatalogModel) => {
    setModelError(null);
    if (!isTauriRuntime()) {
      setModelError('Downloading models requires the Kiln desktop app.');
      return;
    }
    setActiveDownloadId(model.id);
    setDownloads((prev) => ({
      ...prev,
      [model.id]: {
        id: model.id,
        downloadedBytes: 0,
        totalBytes: model.sizeMb * 1024 * 1024,
        percent: 0,
        status: 'starting',
      },
    }));
    try {
      await invokeCommand<LocalModelRecord>('download_gguf_model', { catalogId: model.id });
      const installed = await invokeCommand<LocalModelRecord[]>('db_list_local_models').catch(
        () => null,
      );
      if (Array.isArray(installed)) {
        setLocalModels(installed);
      }
    } catch (err) {
      setDownloads((prev) => {
        const next = { ...prev };
        delete next[model.id];
        return next;
      });
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.toLowerCase().includes('cancelled')) {
        setModelError(msg);
      }
    } finally {
      setActiveDownloadId((curr) => (curr === model.id ? null : curr));
    }
  };

  const handleCancelDownload = async (catalogId: string) => {
    if (!isTauriRuntime()) return;
    try {
      await invokeCommand('cancel_model_download', { catalogId });
    } catch (err) {
      setModelError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleInstallComfy = async () => {
    setComfyError(null);
    if (!isTauriRuntime()) {
      setComfyError('Installing ComfyUI Portable requires the Kiln desktop app.');
      return;
    }
    setInstallingComfy(true);
    setComfyProgress({
      stage: 'starting',
      downloadedBytes: 0,
      totalBytes: 0,
      percent: 0,
      status: 'Preparing ComfyUI Portable download...',
    });
    try {
      const updated = await invokeCommand<ComfyUiStatus>('comfy_install_portable');
      setComfyStatus(updated);
    } catch (err) {
      setComfyError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingComfy(false);
    }
  };

  const handleInstallVoice = async () => {
    setVoiceError(null);
    if (!isTauriRuntime()) {
      setVoiceError('Installing local voice runtimes requires the Kiln desktop app.');
      return;
    }
    setInstallingVoice(true);
    setVoiceProgress({
      stage: 'starting',
      percent: 2,
      status: 'Preparing Whisper STT and Piper TTS...',
    });
    try {
      const updated = await invokeCommand<VoiceStatus>('voice_install_runtime');
      setVoiceStatus(updated);
    } catch (err) {
      setVoiceError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingVoice(false);
    }
  };

  const handleFinish = async () => {
    setFinishing(true);
    try {
      await markOnboardingCompleted();

      if (isTauriRuntime() && !activeModel && localModels.length > 0 && kilnEngineReady) {
        const firstLocal = localModels[0];
        try {
          const started = await invokeCommand<DetectedEngine>('load_local_gguf', {
            modelId: firstLocal.id,
          });
          setActiveModel({
            id: firstLocal.id,
            name: firstLocal.name,
            engine: 'kilnEngine',
            baseUrl: started.baseUrl,
            local: true,
            uncensored: firstLocal.isUncensored,
            supportsVision: firstLocal.supportsVision,
          });
          const refreshed = await invokeCommand<DetectedEngine[]>('detect_engines').catch(
            () => null,
          );
          if (Array.isArray(refreshed)) {
            setEngines(refreshed);
          }
        } catch {
          // Do not block closing the wizard if auto-load fails; user can load from the top rail.
        }
      }
    } finally {
      setFinishing(false);
      setOnboardingOpen(false);
    }
  };

  return (
    <div
      data-testid="onboarding-wizard"
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(24, 23, 21, 0.56)' }}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-[580px] flex-col overflow-hidden rounded-[var(--radius-md)] border"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-strong)',
          boxShadow: 'var(--shadow-popover)',
          color: 'var(--text-primary)',
        }}
      >
        {step > 0 && (
          <div
            className="flex items-center justify-between border-b px-6 py-3.5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex items-center gap-2.5">
              <img
                src={kilnLogo}
                alt="Kiln"
                width={22}
                height={22}
                className="h-[22px] w-[22px] rounded-[5px] object-cover"
              />
              <span
                className="text-xs font-semibold"
                style={{ color: 'var(--text-primary)' }}
              >
                {STEP_LABELS[step]}
              </span>
            </div>

            <div className="flex items-center gap-1.5" aria-hidden="true">
              {([1, 2, 3, 4] as const).map((dot) => (
                <span
                  key={dot}
                  className="h-2 w-2 rounded-full transition-colors"
                  style={{
                    backgroundColor:
                      dot <= step ? 'var(--accent)' : 'var(--border-strong)',
                  }}
                />
              ))}
            </div>
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-6 py-6">
          {step === 0 && (
            <div className="flex flex-col items-center py-4 text-center">
              <img
                src={kilnLogo}
                alt="Kiln"
                width={44}
                height={44}
                className="h-[44px] w-[44px] rounded-[8px] object-cover"
              />
              <h1
                id="onboarding-title"
                className="mt-4 text-2xl font-semibold tracking-tight"
                style={{ color: 'var(--text-primary)' }}
              >
                Kiln
              </h1>
              <p
                className="mt-2 max-w-[420px] text-sm leading-relaxed"
                style={{ color: 'var(--text-secondary)' }}
              >
                Private, local AI studio that runs 100% on your machine. No account, no limits.
              </p>

              <div
                data-testid="onboarding-hardware-pill"
                className="font-mono-telemetry mt-5 inline-flex items-center gap-2 rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: 'var(--status-ok)' }}
                  aria-hidden="true"
                />
                <span>{hardwarePillText}</span>
              </div>

              <div className="mt-7 flex flex-col items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="min-w-[180px] rounded-[var(--radius-sm)] px-5 py-2.5 text-sm font-semibold transition-colors"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: 'var(--accent-fg)',
                  }}
                >
                  Get Started
                </button>
                <button
                  type="button"
                  onClick={() => void handleSkipSetup()}
                  className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  Skip setup
                </button>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="flex flex-col gap-4">
              <div>
                <h2
                  id="onboarding-title"
                  className="text-lg font-semibold tracking-tight"
                  style={{ color: 'var(--text-primary)' }}
                >
                  Set up your local inference engine
                </h2>
                <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  Kiln Engine runs GGUF models directly on your GPU or CPU with zero external dependencies.
                </p>
              </div>

              <div
                className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                      Kiln Engine (llama-server)
                    </h3>
                    <p className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                      Built-in local runtime for chat, coding agents, and vision models.
                    </p>
                  </div>

                  {kilnEngineReady ? (
                    <span
                      className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-semibold"
                      style={{
                        backgroundColor: 'var(--diff-add-bg)',
                        color: 'var(--status-ok)',
                      }}
                    >
                      <CheckIcon />
                      Ready on your machine
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={installingEngine}
                      onClick={() => void handleInstallKilnEngine()}
                      className="rounded-[var(--radius-sm)] px-3.5 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
                      style={{
                        backgroundColor: 'var(--accent)',
                        color: 'var(--accent-fg)',
                      }}
                    >
                      {installingEngine ? 'Installing Kiln Engine...' : 'Install Kiln Engine'}
                    </button>
                  )}
                </div>

                {installingEngine && engineInstallProgress && (
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span style={{ color: 'var(--text-secondary)' }}>
                        {engineInstallProgress.status}
                      </span>
                      <span
                        className="font-mono-telemetry"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {Math.round(engineInstallProgress.percent)}%
                      </span>
                    </div>
                    <div
                      className="h-1.5 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: 'var(--bg-surface-hover)' }}
                    >
                      <div
                        className="h-full transition-all"
                        style={{
                          width: `${Math.min(100, Math.max(0, engineInstallProgress.percent))}%`,
                          backgroundColor: 'var(--accent)',
                        }}
                      />
                    </div>
                  </div>
                )}

                {engineError && (
                  <p
                    role="alert"
                    className="rounded-[var(--radius-sm)] px-2.5 py-1.5 text-xs"
                    style={{
                      backgroundColor: 'var(--diff-del-bg)',
                      color: 'var(--diff-del-text)',
                    }}
                  >
                    {engineError}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  aria-expanded={showOtherEngines}
                  onClick={() => setShowOtherEngines((prev) => !prev)}
                  className="self-start text-xs font-medium underline-offset-2 hover:underline"
                  style={{ color: 'var(--accent-link)' }}
                >
                  Use another engine (Ollama, LM Studio...)
                </button>

                {showOtherEngines && (
                  <div
                    className="flex flex-col gap-2.5 rounded-[var(--radius-md)] border p-3.5"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className="text-xs font-semibold"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        Detected External Engines
                      </span>
                      <button
                        type="button"
                        disabled={rescanningEngines}
                        onClick={() => void handleRescanEngines()}
                        className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-60"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {rescanningEngines ? 'Scanning...' : 'Rescan'}
                      </button>
                    </div>

                    {otherEngines.length === 0 ? (
                      <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                        No external engines detected yet. Start Ollama, LM Studio, or llama.cpp and click Rescan.
                      </p>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        {otherEngines.map((eng) => (
                          <div
                            key={eng.kind}
                            className="flex items-center justify-between rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor: 'var(--border-subtle)',
                            }}
                          >
                            <span style={{ color: 'var(--text-primary)' }}>{eng.name}</span>
                            <span
                              className="font-mono-telemetry text-[11px]"
                              style={{
                                color:
                                  eng.status === 'running'
                                    ? 'var(--status-ok)'
                                    : 'var(--text-muted)',
                              }}
                            >
                              {eng.status === 'running'
                                ? `Running (${eng.models.length} models)`
                                : eng.status}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="flex flex-col gap-4">
              <div>
                <h2
                  id="onboarding-title"
                  className="text-lg font-semibold tracking-tight"
                  style={{ color: 'var(--text-primary)' }}
                >
                  Choose a starter chat model
                </h2>
                <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  {starterSubtitle}
                </p>
              </div>

              {modelError && (
                <p
                  role="alert"
                  className="rounded-[var(--radius-sm)] px-3 py-2 text-xs"
                  style={{
                    backgroundColor: 'var(--diff-del-bg)',
                    color: 'var(--diff-del-text)',
                  }}
                >
                  {modelError}
                </p>
              )}

              {recommendedModels.length === 0 ? (
                <div
                  className="rounded-[var(--radius-md)] border p-4 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  No catalog models loaded yet. You can download any GGUF model later from the Models tab.
                </div>
              ) : (
                <div className="flex flex-col gap-2.5">
                  {recommendedModels.map((model) => {
                    const isInstalled =
                      installedIds.has(model.id) || ollamaModels.has(model.ollamaTag);
                    const dl = downloads[model.id];
                    const isDownloading =
                      dl !== undefined &&
                      dl.status !== 'completed' &&
                      dl.status !== 'cancelled';

                    return (
                      <div
                        key={model.id}
                        className="flex flex-col gap-2.5 rounded-[var(--radius-md)] border p-3.5"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3
                                className="text-sm font-semibold"
                                style={{ color: 'var(--text-primary)' }}
                              >
                                {model.name}
                              </h3>
                              <span
                                className="font-mono-telemetry rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[10px]"
                                style={{
                                  backgroundColor: 'var(--bg-canvas)',
                                  borderColor: 'var(--border-subtle)',
                                  color: 'var(--text-secondary)',
                                }}
                              >
                                {formatSizeMb(model.sizeMb)}
                              </span>
                              {model.isUncensored && (
                                <span
                                  className="rounded-[var(--radius-sm)] px-1.5 py-0.5 text-[10px] font-semibold"
                                  style={{
                                    backgroundColor: 'var(--accent-soft)',
                                    color: 'var(--accent-link)',
                                  }}
                                >
                                  Uncensored
                                </span>
                              )}
                              {model.supportsVision && (
                                <span
                                  className="rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[10px]"
                                  style={{
                                    borderColor: 'var(--border-subtle)',
                                    color: 'var(--text-secondary)',
                                  }}
                                >
                                  Vision
                                </span>
                              )}
                            </div>
                            <p
                              className="mt-1 text-xs leading-relaxed"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              {model.description}
                            </p>
                          </div>

                          <div className="shrink-0">
                            {isInstalled ? (
                              <span
                                className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-semibold"
                                style={{
                                  backgroundColor: 'var(--diff-add-bg)',
                                  color: 'var(--status-ok)',
                                }}
                              >
                                <CheckIcon />
                                Installed
                              </span>
                            ) : isDownloading ? (
                              <button
                                type="button"
                                onClick={() => void handleCancelDownload(model.id)}
                                className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                                style={{
                                  backgroundColor: 'var(--bg-canvas)',
                                  borderColor: 'var(--border-subtle)',
                                  color: 'var(--text-primary)',
                                }}
                              >
                                Cancel
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={activeDownloadId !== null}
                                onClick={() => void handleDownloadModel(model)}
                                className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50"
                                style={{
                                  backgroundColor: 'var(--accent)',
                                  color: 'var(--accent-fg)',
                                }}
                              >
                                Download
                              </button>
                            )}
                          </div>
                        </div>

                        {isDownloading && dl && (
                          <div className="flex flex-col gap-1">
                            <div className="font-mono-telemetry flex items-center justify-between text-[11px]">
                              <span style={{ color: 'var(--text-secondary)' }}>
                                {formatBytesProgress(dl.downloadedBytes, dl.totalBytes)}
                              </span>
                              <span style={{ color: 'var(--text-secondary)' }}>
                                {Math.round(dl.percent)}%
                              </span>
                            </div>
                            <div
                              className="h-1.5 w-full overflow-hidden rounded-full"
                              style={{ backgroundColor: 'var(--bg-surface-hover)' }}
                            >
                              <div
                                className="h-full transition-all"
                                style={{
                                  width: `${Math.min(100, Math.max(0, dl.percent))}%`,
                                  backgroundColor: 'var(--accent)',
                                }}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {step === 3 && (
            <div className="flex flex-col gap-4">
              <div>
                <h2
                  id="onboarding-title"
                  className="text-lg font-semibold tracking-tight"
                  style={{ color: 'var(--text-primary)' }}
                >
                  Media Studio & Local Voice
                </h2>
                <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  Both modules are completely optional. Install them now or anytime later from Studio or Voice.
                </p>
              </div>

              <div
                className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                      Media Studio (ComfyUI Portable)
                    </h3>
                    <p className="mt-0.5 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                      Generate images, video, music, and 3D assets locally.{' '}
                      {telemetry.vramTotalMb >= 6144
                        ? `Your ${(telemetry.vramTotalMb / 1024).toFixed(1)} GB GPU is ready for local workflows.`
                        : telemetry.vramTotalMb > 0
                          ? `Detected ${(telemetry.vramTotalMb / 1024).toFixed(1)} GB VRAM. Low-VRAM mode will be used automatically.`
                          : 'No dedicated GPU detected. Generation will run on CPU and take longer.'}
                    </p>
                  </div>

                  <div className="shrink-0">
                    {comfyInstalled ? (
                      <span
                        className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-semibold"
                        style={{
                          backgroundColor: 'var(--diff-add-bg)',
                          color: 'var(--status-ok)',
                        }}
                      >
                        <CheckIcon />
                        Ready
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={installingComfy}
                        onClick={() => void handleInstallComfy()}
                        className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-semibold transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-60"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-strong)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {installingComfy ? 'Installing...' : 'Install ComfyUI Portable'}
                      </button>
                    )}
                  </div>
                </div>

                {installingComfy && comfyProgress && (
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between text-xs">
                      <span style={{ color: 'var(--text-secondary)' }}>{comfyProgress.status}</span>
                      <span
                        className="font-mono-telemetry"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {Math.round(comfyProgress.percent)}%
                      </span>
                    </div>
                    <div
                      className="h-1.5 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: 'var(--bg-surface-hover)' }}
                    >
                      <div
                        className="h-full transition-all"
                        style={{
                          width: `${Math.min(100, Math.max(0, comfyProgress.percent))}%`,
                          backgroundColor: 'var(--accent)',
                        }}
                      />
                    </div>
                  </div>
                )}

                {comfyError && (
                  <p
                    role="alert"
                    className="rounded-[var(--radius-sm)] px-2.5 py-1.5 text-xs"
                    style={{
                      backgroundColor: 'var(--diff-del-bg)',
                      color: 'var(--diff-del-text)',
                    }}
                  >
                    {comfyError}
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
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                      Local Voice (Whisper STT + Piper TTS)
                    </h3>
                    <p className="mt-0.5 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                      Offline speech dictation and natural neural read-aloud voices with zero cloud audio.
                    </p>
                  </div>

                  <div className="shrink-0">
                    {voiceInstalled ? (
                      <span
                        className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-semibold"
                        style={{
                          backgroundColor: 'var(--diff-add-bg)',
                          color: 'var(--status-ok)',
                        }}
                      >
                        <CheckIcon />
                        Ready
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={installingVoice}
                        onClick={() => void handleInstallVoice()}
                        className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-semibold transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-60"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-strong)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {installingVoice ? 'Installing...' : 'Install Local Voice'}
                      </button>
                    )}
                  </div>
                </div>

                {installingVoice && voiceProgress && (
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between text-xs">
                      <span style={{ color: 'var(--text-secondary)' }}>{voiceProgress.status}</span>
                      <span
                        className="font-mono-telemetry"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {Math.round(voiceProgress.percent)}%
                      </span>
                    </div>
                    <div
                      className="h-1.5 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: 'var(--bg-surface-hover)' }}
                    >
                      <div
                        className="h-full transition-all"
                        style={{
                          width: `${Math.min(100, Math.max(0, voiceProgress.percent))}%`,
                          backgroundColor: 'var(--accent)',
                        }}
                      />
                    </div>
                  </div>
                )}

                {voiceError && (
                  <p
                    role="alert"
                    className="rounded-[var(--radius-sm)] px-2.5 py-1.5 text-xs"
                    style={{
                      backgroundColor: 'var(--diff-del-bg)',
                      color: 'var(--diff-del-text)',
                    }}
                  >
                    {voiceError}
                  </p>
                )}
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="flex flex-col gap-4">
              <div>
                <h2
                  id="onboarding-title"
                  className="text-lg font-semibold tracking-tight"
                  style={{ color: 'var(--text-primary)' }}
                >
                  You are ready to use Kiln
                </h2>
                <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  Here is a quick summary of your local studio setup. You can re-run this wizard anytime in Settings.
                </p>
              </div>

              <div
                className="flex flex-col divide-y rounded-[var(--radius-md)] border"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div
                  className="flex items-center justify-between px-4 py-3 text-xs"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                    Inference Engine
                  </span>
                  <span
                    className="inline-flex items-center gap-1 font-medium"
                    style={{
                      color: anyEngineReady ? 'var(--status-ok)' : 'var(--text-muted)',
                    }}
                  >
                    {anyEngineReady && <CheckIcon />}
                    {kilnEngineReady
                      ? 'Kiln Engine ready'
                      : anyEngineReady
                        ? 'External engine running'
                        : 'Not installed yet'}
                  </span>
                </div>

                <div
                  className="flex items-center justify-between px-4 py-3 text-xs"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                    Starter Chat Model
                  </span>
                  <span
                    className="inline-flex items-center gap-1 font-medium"
                    style={{
                      color: localModels.length > 0 ? 'var(--status-ok)' : 'var(--text-muted)',
                    }}
                  >
                    {localModels.length > 0 && <CheckIcon />}
                    {localModels.length > 0
                      ? localModels.length === 1
                        ? localModels[0].name
                        : `${localModels.length} models installed`
                      : 'Skipped for now'}
                  </span>
                </div>

                <div
                  className="flex items-center justify-between px-4 py-3 text-xs"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                    Media Studio (ComfyUI)
                  </span>
                  <span
                    className="inline-flex items-center gap-1 font-medium"
                    style={{
                      color: comfyInstalled ? 'var(--status-ok)' : 'var(--text-muted)',
                    }}
                  >
                    {comfyInstalled && <CheckIcon />}
                    {comfyInstalled ? 'Installed' : 'Optional (install later)'}
                  </span>
                </div>

                <div
                  className="flex items-center justify-between px-4 py-3 text-xs"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                    Local Voice (Whisper + Piper)
                  </span>
                  <span
                    className="inline-flex items-center gap-1 font-medium"
                    style={{
                      color: voiceInstalled ? 'var(--status-ok)' : 'var(--text-muted)',
                    }}
                  >
                    {voiceInstalled && <CheckIcon />}
                    {voiceInstalled ? 'Installed' : 'Optional (install later)'}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>

        {step > 0 && (
          <div
            className="flex items-center justify-between border-t px-6 py-3.5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <button
              type="button"
              onClick={() => setStep((prev) => (prev > 0 ? ((prev - 1) as 0 | 1 | 2 | 3 | 4) : 0))}
              className="rounded-[var(--radius-sm)] border px-3.5 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              Back
            </button>

            <div className="flex items-center gap-2">
              {step === 2 && (
                <button
                  type="button"
                  onClick={() => setStep(3)}
                  className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Skip for now
                </button>
              )}

              {step < 4 ? (
                <button
                  type="button"
                  onClick={() => setStep((prev) => ((prev + 1) as 0 | 1 | 2 | 3 | 4))}
                  className="rounded-[var(--radius-sm)] px-4 py-1.5 text-xs font-semibold transition-colors"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: 'var(--accent-fg)',
                  }}
                >
                  Continue
                </button>
              ) : (
                <button
                  type="button"
                  disabled={finishing}
                  onClick={() => void handleFinish()}
                  className="rounded-[var(--radius-sm)] px-4 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: 'var(--accent-fg)',
                  }}
                >
                  {finishing ? 'Starting Kiln...' : 'Start Using Kiln'}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
