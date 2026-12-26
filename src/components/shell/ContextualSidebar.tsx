import { ChatSidebar } from '../chat/ChatSidebar';
import { PrismIcon } from '../PrismIcon';
import { useMemo, useState, useRef, useEffect, type CSSProperties } from 'react';
import { invokeCommand, isTauriRuntime } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import type {
  ComfyStatusKind,
  ComfyUiStatus,
  ModelsCategory,
  ModuleTab,
} from '../../types/kiln';
import { FileExplorer } from '../code/FileExplorer';
import { BENCHMARK_PRESETS } from '../benchmark/BenchmarkView';
import { AGENT_SUB_SECTIONS } from '../settings/AgentSettingsPanel';
import { SETTINGS_CATEGORIES } from '../settings/SettingsView';
const STUDIO_GALLERY_FILTERS=[{id:'all',label:'Semua'},{id:'image',label:'Gambar'},{id:'video',label:'Video'},{id:'music',label:'Audio'},{id:'3d',label:'3D'}] as const;
import { DEFAULT_VOICE_PROFILES } from '../voice/VoiceView';

const SIDEBAR_COPY: Record<ModuleTab, { heading: string; description: string }> = {
  chat: {
    heading: 'Threads',
    description: 'No conversations yet. Local chat history will appear here.',
  },
  code: {
    heading: 'Workspace',
    description: 'No repository opened yet. File tree and active diffs will appear here.',
  },
  studio: {
    heading: 'Studio',
    description: 'Pengaturan dan koleksi lokal.',
  },
  voice: {
    heading: 'Local Voice',
    description: 'Local Whisper STT, Piper TTS, voice profiles, and browser speech controls.',
  },
  compare: {
    heading: 'Compare',
    description: 'Run two local models side by side with sequential 6 GB VRAM protection.',
  },
  benchmark: {
    heading: 'Benchmark',
    description: 'Measure TTFT, generation speed, token count, and peak VRAM locally.',
  },
  models: {
    heading: 'Models Hub',
    description: 'Browse chat, image, video models, LoRAs, and live hardware capacity.',
  },
  settings: {
    heading: 'Preferences',
    description: 'Appearance, local engine endpoints, and offline privacy controls.',
  },
};

const MODELS_CATEGORIES: ReadonlyArray<{ id: ModelsCategory; label: string }> = [
  { id: 'chat', label: 'Chat' },
  { id: 'image', label: 'Image' },
  { id: 'video', label: 'Video' },
  { id: 'loras', label: 'LoRAs' },
];

function formatGb(mb?: number): string {
  if (!mb || mb <= 0) return '0.0 GB';
  return `${(mb / 1024).toFixed(1)} GB`;
}

function usageBarColor(pct: number): string {
  if (pct >= 88) return 'var(--status-err)';
  if (pct >= 70) return 'var(--status-warn)';
  return 'var(--accent)';
}

function ModelsSidebarContent() {
  const modelsCategory = useAppStore((s) => s.modelsCategory);
  const setModelsCategory = useAppStore((s) => s.setModelsCategory);
  const telemetry = useAppStore((s) => s.telemetry);

  const vramPct =
    telemetry.vramTotalMb > 0
      ? Math.min(100, Math.round((telemetry.vramUsedMb / telemetry.vramTotalMb) * 100))
      : 0;
  const ramTotal = telemetry.ramTotalMb ?? 0;
  const ramUsed = telemetry.ramUsedMb ?? 0;
  const ramPct = ramTotal > 0 ? Math.min(100, Math.round((ramUsed / ramTotal) * 100)) : 0;

  return (
    <div className="flex flex-1 flex-col justify-between gap-4">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1" role="group" aria-label="Model categories">
          <h3
            className="mb-0.5 text-[11px] font-semibold tracking-wider uppercase"
            style={{ color: 'var(--text-muted)' }}
          >
            Categories
          </h3>
          {MODELS_CATEGORIES.map((category) => {
            const active = modelsCategory === category.id;
            return (
              <button
                key={category.id}
                type="button"
                aria-pressed={active}
                onClick={() => setModelsCategory(category.id)}
                className="flex items-center justify-between rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-xs font-medium transition-colors"
                style={{
                  backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                  color: active ? 'var(--accent-link)' : 'var(--text-secondary)',
                }}
              >
                <span className="nav-label"><PrismIcon name={category.id} />{category.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div
        data-testid="sidebar-hardware-bars"
        className="flex flex-col gap-2.5 rounded-[var(--radius-sm)] border p-2.5"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
              VRAM
            </span>
            <span className="font-mono-telemetry" style={{ color: 'var(--text-primary)' }}>
              {telemetry.vramTotalMb > 0
                ? `${formatGb(telemetry.vramUsedMb)} / ${formatGb(telemetry.vramTotalMb)}`
                : 'N/A'}
            </span>
          </div>
          <div
            className="h-1.5 w-full overflow-hidden rounded-full"
            style={{ backgroundColor: 'var(--bg-surface-hover)' }}
            role="progressbar"
            aria-label="VRAM usage"
            aria-valuenow={vramPct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className="h-full transition-all"
              style={{
                width: `${vramPct}%`,
                backgroundColor: usageBarColor(vramPct),
              }}
            />
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
              RAM
            </span>
            <span className="font-mono-telemetry" style={{ color: 'var(--text-primary)' }}>
              {ramTotal > 0 ? `${formatGb(ramUsed)} / ${formatGb(ramTotal)}` : 'N/A'}
            </span>
          </div>
          <div
            className="h-1.5 w-full overflow-hidden rounded-full"
            style={{ backgroundColor: 'var(--bg-surface-hover)' }}
            role="progressbar"
            aria-label="RAM usage"
            aria-valuenow={ramPct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className="h-full transition-all"
              style={{
                width: `${ramPct}%`,
                backgroundColor: usageBarColor(ramPct),
              }}
            />
          </div>
        </div>
        <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
          Models run 100% on your computer.
        </p>
      </div>
    </div>
  );
}

function comfyDotColor(status?: ComfyStatusKind): string {
  if (status === 'managedRunning' || status === 'externalRunning') return 'var(--status-ok)';
  if (status === 'installedStopped') return 'var(--status-warn)';
  return 'var(--text-muted)';
}

function comfyLabel(status?: ComfyStatusKind): string {
  if (status === 'managedRunning') return 'Managed Running';
  if (status === 'externalRunning') return 'External Running';
  if (status === 'installedStopped') return 'Stopped';
  return 'Not Installed';
}

function StudioSidebarContent() {
  const studioGalleryFilter = useAppStore((s) => s.studioGalleryFilter);
  const setStudioGalleryFilter = useAppStore((s) => s.setStudioGalleryFilter);
  const comfyStatus = useAppStore((s) => s.comfyStatus);
  const setComfyStatus = useAppStore((s) => s.setComfyStatus);
  const studioBusy=useAppStore(s=>s.studioBusy);
  const setMediaDrawerOpen = useAppStore((s) => s.setMediaDrawerOpen);

  const [runtimeBusy, setRuntimeBusy] = useState(false);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);

  const isRunning =
    comfyStatus?.status === 'managedRunning' || comfyStatus?.status === 'externalRunning';

  const handleQuickRuntimeAction = async () => {
    if (!isTauriRuntime()) return;
    setRuntimeBusy(true);
    setRuntimeError(null);
    try {
      if (comfyStatus?.status === 'managedRunning') {
        await invokeCommand<void>('comfy_stop');
        const next = await invokeCommand<ComfyUiStatus>('comfy_get_status');
        setComfyStatus(next);
      } else if (comfyStatus?.status === 'installedStopped') {
        const next = await invokeCommand<ComfyUiStatus>('comfy_start');
        setComfyStatus(next);
      } else {
        const next = await invokeCommand<ComfyUiStatus>('comfy_install_portable');
        setComfyStatus(next);
      }
    } catch (err) {
      setRuntimeError(err instanceof Error ? err.message : String(err));
    } finally {
      setRuntimeBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <details><summary className="cursor-pointer text-xs">Mesin lokal</summary>
      <div
        className="flex flex-col gap-2 rounded-[var(--radius-sm)] border p-2.5 text-xs"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-primary)' }}>
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: comfyDotColor(comfyStatus?.status) }}
              aria-hidden="true"
            />
            ComfyUI
          </span>
          <span className="font-mono-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
            {comfyLabel(comfyStatus?.status)}
          </span>
        </div>

        {runtimeError && (
          <p
            role="alert"
            className="rounded-[var(--radius-sm)] px-2 py-1 text-[11px]"
            style={{
              backgroundColor: 'var(--diff-del-bg)',
              color: 'var(--diff-del-text)',
            }}
          >
            {runtimeError}
          </p>
        )}

        {comfyStatus?.status !== 'externalRunning' && (
          <button
            type="button"
            disabled={runtimeBusy||studioBusy}
            onClick={() => void handleQuickRuntimeAction()}
            className="w-full rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium transition-colors"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            {isRunning
              ? 'Stop ComfyUI'
              : comfyStatus?.status === 'installedStopped'
                ? 'Start ComfyUI'
                : 'Install ComfyUI'}
          </button>
        )}
      </div>

      <button
        type="button"
        onClick={() => setMediaDrawerOpen(true)}
        className="w-full rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-semibold transition-colors"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--accent-link)',
        }}
      >
        Model media
      </button></details>

      <div className="flex flex-col gap-1" role="group" aria-label="Gallery history filter">
        <h3
          className="mb-0.5 text-[11px] font-semibold tracking-wider uppercase"
          style={{ color: 'var(--text-muted)' }}
        >
          Koleksi
        </h3>
        {STUDIO_GALLERY_FILTERS.map((filter) => {
          const active = studioGalleryFilter === filter.id;
          return (
            <button
              key={filter.id} data-sb-gallery-filter={filter.id}
              type="button"
              aria-pressed={active}
              onClick={() => setStudioGalleryFilter(filter.id)}
              className="flex items-center justify-between rounded-[var(--radius-sm)] px-2.5 py-1 text-left text-xs font-medium transition-colors"
              style={{
                backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                color: active ? 'var(--accent-link)' : 'var(--text-secondary)',
              }}
            >
              <span>{filter.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function SettingsSidebarContent() {
  const settingsCategory = useAppStore((s) => s.settingsCategory);
  const settingsSection = useAppStore((s) => s.settingsSection);
  const setSettingsCategory = useAppStore((s) => s.setSettingsCategory);
  const setSettingsSection = useAppStore((s) => s.setSettingsSection);
  const agentSubSection = useAppStore((s) => s.agentSubSection);
  const setAgentSubSection = useAppStore((s) => s.setAgentSubSection);

  const effectiveSection =
    settingsSection !== 'general'
      ? settingsSection
      : settingsCategory === 'data'
        ? 'privacy'
        : settingsCategory;

  const [agentExpanded, setAgentExpanded] = useState(effectiveSection === 'agent');
  const showAgentChildren = agentExpanded || effectiveSection === 'agent';

  return (
    <div className="flex flex-col gap-1" role="group" aria-label="Settings categories">
      {SETTINGS_CATEGORIES.map((category) => {
        if (category.id === 'agent') {
          const agentActive = effectiveSection === 'agent';
          return (
            <div key={category.id} className="flex flex-col gap-0.5">
              <button
                type="button"
                aria-pressed={agentActive && agentSubSection === 'overview'}
                aria-expanded={showAgentChildren}
                onClick={() => {
                  if (agentActive && agentSubSection === 'overview') {
                    setAgentExpanded((prev) => !prev);
                  } else {
                    setSettingsSection('agent');
                    setAgentSubSection('overview');
                    setAgentExpanded(true);
                  }
                }}
                className="flex items-center justify-between rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-xs font-medium transition-colors"
                style={{
                  backgroundColor:
                    agentActive && agentSubSection === 'overview'
                      ? 'var(--accent-soft)'
                      : 'transparent',
                  color: agentActive ? 'var(--accent-link)' : 'var(--text-secondary)',
                }}
              >
                <span className="nav-label"><PrismIcon name={category.id} />{category.label}</span>
                <svg
                  aria-hidden="true"
                  viewBox="0 0 16 16"
                  className={`h-3.5 w-3.5 shrink-0 transition-transform ${showAgentChildren ? 'rotate-90' : ''}`}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                >
                  <path d="M6 3.5L10.5 8L6 12.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>

              {showAgentChildren && (
                <div
                  className="ml-2.5 flex flex-col gap-0.5 border-l pl-2"
                  style={{ borderColor: 'var(--border-subtle)' }}
                  role="group"
                  aria-label="Agent settings sections"
                >
                  {AGENT_SUB_SECTIONS.map((sub) => {
                    const subActive = agentActive && agentSubSection === sub.id;
                    return (
                      <button
                        key={sub.id}
                        type="button"
                        aria-pressed={subActive}
                        onClick={() => {
                          setSettingsSection('agent');
                          setAgentSubSection(sub.id);
                          setAgentExpanded(true);
                        }}
                        className="rounded-[var(--radius-sm)] px-2 py-1 text-left text-[11px] font-medium transition-colors"
                        style={{
                          backgroundColor: subActive ? 'var(--accent-soft)' : 'transparent',
                          color: subActive ? 'var(--accent-link)' : 'var(--text-secondary)',
                        }}
                      >
                        {sub.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        }

        const active =
          (category.id === 'data' && effectiveSection === 'privacy') ||
          effectiveSection === category.id;

        return (
          <button
            key={category.id}
            type="button"
            aria-pressed={active}
            onClick={() => setSettingsCategory(category.id)}
            className="flex items-center justify-between rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-xs font-medium transition-colors"
            style={{
              backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
              color: active ? 'var(--accent-link)' : 'var(--text-secondary)',
            }}
          >
            <span className="nav-label"><PrismIcon name={category.id} />{category.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function VoiceSidebarContent() {
  const voiceStatus = useAppStore((s) => s.voiceStatus);
  const selectedVoiceId = useAppStore((s) => s.voiceSelectedProfile);
  const useBrowserSpeech = useAppStore((s) => s.voiceUseBrowserSpeech);
  const setUseBrowserSpeech = useAppStore((s) => s.setVoiceUseBrowserSpeech);
  const transcript = useAppStore((s) => s.voiceTranscript);
  const clearTranscript = useAppStore((s) => s.clearVoiceTranscript);

  const profiles =
    voiceStatus && voiceStatus.availableVoices.length > 0
      ? voiceStatus.availableVoices
      : DEFAULT_VOICE_PROFILES;
  const activeProfile =
    profiles.find((p) => p.id === selectedVoiceId) ?? profiles[0] ?? DEFAULT_VOICE_PROFILES[0];

  const runtimeLabel = voiceStatus?.installed
    ? 'Installed'
    : useBrowserSpeech
      ? 'Browser Speech'
      : 'Not Installed';
  const runtimeDot = voiceStatus?.installed
    ? 'var(--status-ok)'
    : useBrowserSpeech
      ? 'var(--accent)'
      : 'var(--text-muted)';

  return (
    <div className="flex flex-col gap-4">
      <div
        className="flex flex-col gap-2 rounded-[var(--radius-sm)] border p-2.5 text-xs"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
            Selected Voice
          </span>
          <span
            className="rounded px-1.5 py-0.5 text-[11px] font-semibold"
            style={{
              backgroundColor: 'var(--accent-soft)',
              color: 'var(--accent-link)',
            }}
          >
            {activeProfile.name}
          </span>
        </div>
        <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {activeProfile.accent}
        </p>
      </div>

      <div
        className="flex flex-col gap-2 rounded-[var(--radius-sm)] border p-2.5 text-xs"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-primary)' }}>
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: runtimeDot }}
              aria-hidden="true"
            />
            Voice Runtime
          </span>
          <span className="font-mono-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
            {runtimeLabel}
          </span>
        </div>

        <button
          type="button"
          aria-pressed={useBrowserSpeech}
          onClick={() => setUseBrowserSpeech(!useBrowserSpeech)}
          className="w-full rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-left text-xs font-medium transition-colors"
          style={{
            backgroundColor: useBrowserSpeech ? 'var(--accent-soft)' : 'var(--bg-surface)',
            borderColor: useBrowserSpeech ? 'var(--accent)' : 'var(--border-subtle)',
            color: useBrowserSpeech ? 'var(--accent-link)' : 'var(--text-primary)',
          }}
        >
          Browser Speech: {useBrowserSpeech ? 'On' : 'Off'}
        </button>
      </div>

      <button
        type="button"
        disabled={transcript.length === 0}
        onClick={clearTranscript}
        className="w-full rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-50"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-secondary)',
        }}
      >
        Clear Transcript
      </button>
    </div>
  );
}

function CompareSidebarContent() {
  const sequentialVramSafe = useAppStore((s) => s.compareSequentialVramSafe);
  const setSequentialVramSafe = useAppStore((s) => s.setCompareSequentialVramSafe);
  const compareSlots = useAppStore((s) => s.compareSlots);
  const resetCompareOutputs = useAppStore((s) => s.resetCompareOutputs);
  const isRunning = compareSlots.a.running || compareSlots.b.running;

  return (
    <div className="flex flex-col gap-4">
      <div
        className="flex flex-col gap-2 rounded-[var(--radius-sm)] border p-2.5 text-xs"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <span className="text-[11px] font-semibold uppercase" style={{ color: 'var(--text-muted)' }}>
          Execution Mode
        </span>
        <button
          type="button"
          disabled={isRunning}
          aria-pressed={sequentialVramSafe}
          onClick={() => setSequentialVramSafe(!sequentialVramSafe)}
          className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-left text-xs font-medium transition-colors disabled:opacity-60"
          style={{
            backgroundColor: sequentialVramSafe ? 'var(--accent-soft)' : 'var(--bg-surface)',
            borderColor: sequentialVramSafe ? 'var(--accent)' : 'var(--border-subtle)',
            color: sequentialVramSafe ? 'var(--accent-link)' : 'var(--text-primary)',
          }}
        >
          {sequentialVramSafe ? 'Sequential (6 GB Safe)' : 'Concurrent (Parallel)'}
        </button>
        <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
          {sequentialVramSafe
            ? 'Runs Slot A first, releases VRAM, then runs Slot B.'
            : 'Streams Slot A and Slot B at the same time.'}
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <h3
          className="text-[11px] font-semibold tracking-wider uppercase"
          style={{ color: 'var(--text-muted)' }}
        >
          Slot Telemetry
        </h3>
        {(['a', 'b'] as const).map((slotKey) => {
          const slot = compareSlots[slotKey];
          return (
            <div
              key={slotKey}
              className="flex items-center justify-between rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                Slot {slotKey.toUpperCase()}
              </span>
              <span className="font-mono-telemetry text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {slot.running
                  ? 'Running'
                  : slot.tokensPerSec != null
                    ? `${slot.tokensPerSec.toFixed(1)} tok/s`
                    : 'Idle'}
              </span>
            </div>
          );
        })}
      </div>

      <button
        type="button"
        disabled={isRunning}
        onClick={resetCompareOutputs}
        className="w-full rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-50"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-secondary)',
        }}
      >
        Reset Outputs
      </button>
    </div>
  );
}

function BenchmarkSidebarContent() {
  const benchmarkPreset = useAppStore((s) => s.benchmarkPreset);
  const setBenchmarkPreset = useAppStore((s) => s.setBenchmarkPreset);
  const benchmarkRuns = useAppStore((s) => s.benchmarkRuns);

  const bestTps = useMemo(() => {
    if (benchmarkRuns.length === 0) return null;
    return Math.max(...benchmarkRuns.map((r) => r.tokensPerSec));
  }, [benchmarkRuns]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1" role="group" aria-label="Sidebar benchmark presets">
        <h3
          className="mb-0.5 text-[11px] font-semibold tracking-wider uppercase"
          style={{ color: 'var(--text-muted)' }}
        >
          Prompt Presets
        </h3>
        {BENCHMARK_PRESETS.map((preset) => {
          const active = benchmarkPreset === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={active}
              onClick={() => setBenchmarkPreset(preset.id)}
              className="flex items-center justify-between rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-xs font-medium transition-colors"
              style={{
                backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                color: active ? 'var(--accent-link)' : 'var(--text-secondary)',
              }}
            >
              <span>{preset.label}</span>
            </button>
          );
        })}
      </div>

      <div
        className="flex flex-col gap-1.5 rounded-[var(--radius-sm)] border p-2.5 text-xs"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center justify-between">
          <span style={{ color: 'var(--text-secondary)' }}>Saved Runs</span>
          <span className="font-mono-telemetry font-medium" style={{ color: 'var(--text-primary)' }}>
            {benchmarkRuns.length}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span style={{ color: 'var(--text-secondary)' }}>Peak Speed</span>
          <span className="font-mono-telemetry font-medium" style={{ color: 'var(--accent-link)' }}>
            {bestTps != null ? `${bestTps.toFixed(1)} tok/s` : '-'}
          </span>
        </div>
      </div>
    </div>
  );
}

function DeviceStatus() {
  const device = useAppStore(s => s.telemetry);
  const gpu = device.gpuName?.replace(/^(NVIDIA (GeForce )?|AMD Radeon )/i, '')
    .replace(/ Laptop GPU$/i, '');
  return (
    <div className="device">
      <strong><PrismIcon name="models"/><span className="truncate" title={device.gpuName}>{gpu || 'Detecting GPU'}</span>
        {!!device.vramTotalMb && <i aria-hidden="true" />}</strong>
      {(['vram', 'ram'] as const).map(key => {
        const used = device[`${key}UsedMb`] ?? 0;
        const total = device[`${key}TotalMb`] ?? 0;
        return (
          <div key={key}>
            <div className="flex justify-between">
              {key.toUpperCase()}
              <span>{total ? (used/1024).toFixed(1)+' / '+(total/1024).toFixed(1)+' GB' : '--'}</span>
            </div>
            {total > 0 && <meter aria-label={key+' usage'} min={0} max={total} value={used} />}
          </div>
        );
      })}
    </div>
  );
}

export function ContextualSidebar() {
  const panel = useRef<HTMLElement>(null);
  const drag = useRef<{x:number; width:number; id:number}|null>(null);
  const key = 'kiln.sidebar.width';
  const [width,setWidth] = useState<number|null>(() => {
    try {
      const saved = Number(window.localStorage.getItem(key));
      if (Number.isFinite(saved) && saved >= 204) return Math.min(560,saved);
    } catch { /* Storage can be disabled. */ }
    return null;
  });
  const [viewport,setViewport] = useState(window.innerWidth);
  useEffect(()=>{
    const resize=()=>setViewport(window.innerWidth);
    window.addEventListener('resize',resize);
    return ()=>window.removeEventListener('resize',resize);
  },[]);
  const max = Math.max(204,Math.min(560,Math.floor(viewport*(viewport<768 ? .88 : .48))));
  const resizeTo=(n:number|null,save=true)=>{
    const value=n===null?null:Math.min(max,Math.max(204,Math.round(n)));
    setWidth(value);
    if(save)try{
      if(value===null)window.localStorage.removeItem(key);
      else window.localStorage.setItem(key,String(value));
    }catch{ /* Keep the width in memory. */ }
  };
  const activeTab = useAppStore((s) => s.activeTab);
  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const copy = SIDEBAR_COPY[activeTab];

  return (
    <aside ref={panel} id="contextual-sidebar"
      data-testid="contextual-sidebar"
      data-tab={activeTab}
      data-open={sidebarOpen ? 'true' : 'false'}
      aria-hidden={!sidebarOpen}
      inert={!sidebarOpen}
      className="kiln-sidebar shrink-0 overflow-hidden border-r"
      style={{
        backgroundColor: 'var(--bg-surface)',
        '--sidebar-width': width===null ? undefined : Math.min(width,max)+'px',
      } as CSSProperties}
    >
      <div role="separator" aria-label="Lebar sidebar" aria-orientation="vertical"
        tabIndex={0} className="sidebar-grip" title="Geser untuk mengubah lebar · Klik dua kali untuk reset"
        aria-valuemin={204} aria-valuemax={max} aria-valuenow={Math.min(max,width??(activeTab==='chat'?Math.max(249,Math.min(316,Math.round(viewport*.23))):226))}
        onPointerDown={e=>{
          if(e.button!==0||!panel.current)return;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          drag.current={x:e.clientX,width:panel.current.getBoundingClientRect().width,id:e.pointerId};
          panel.current.dataset.dragging='true';
        }}
        onPointerMove={e=>{
          const d=drag.current;
          if(d?.id===e.pointerId)resizeTo(d.width+e.clientX-d.x,false);
        }}
        onLostPointerCapture={()=>{
          if(panel.current)delete panel.current.dataset.dragging;
          if(drag.current)resizeTo(width);
          drag.current=null;
        }}
        onDoubleClick={()=>resizeTo(null)}
        onKeyDown={e=>{
          if(!['ArrowLeft','ArrowRight','Home','End','Enter'].includes(e.key))return;
          e.preventDefault();
          const w=panel.current?.getBoundingClientRect().width||width||226;
          resizeTo(e.key==='Enter'?null:e.key==='Home'?204:e.key==='End'?max:w+(e.key==='ArrowRight'?16:-16));
        }}/>
      {activeTab === 'chat' ? (
        <ChatSidebar device={<DeviceStatus />} />
      ) : activeTab === 'code' ? (
        <div
          className="flex h-full overflow-hidden"
          style={{ width: 'var(--sidebar-width)' }}
        >
          <FileExplorer />
        </div>
      ) : (
        <div
          className="flex h-full flex-col overflow-y-auto p-3.5"
          style={{ width: 'var(--sidebar-width)' }}
        >
          <div className="mb-3 flex items-center justify-between">
            <h2
              className="text-xs font-semibold tracking-wider uppercase"
              style={{ color: 'var(--text-secondary)' }}
            >
              {copy.heading}
            </h2>
            <span
              className="font-mono-telemetry text-[11px]"
              style={{ color: 'var(--text-muted)' }}
            >
              Ctrl+B
            </span>
          </div>

          {activeTab === 'studio' ? (
            <StudioSidebarContent />
          ) : activeTab === 'voice' ? (
            <VoiceSidebarContent />
          ) : activeTab === 'compare' ? (
            <CompareSidebarContent />
          ) : activeTab === 'benchmark' ? (
            <BenchmarkSidebarContent />
          ) : activeTab === 'models' ? (
            <ModelsSidebarContent />
          ) : activeTab === 'settings' ? (
            <SettingsSidebarContent />
          ) : (
            <div
              className="rounded-[var(--radius-sm)] border p-3 text-xs leading-relaxed"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              {copy.description}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
