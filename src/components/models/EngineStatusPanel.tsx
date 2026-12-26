import type { DetectedEngine, EngineInstallProgressEvent } from '../../types/kiln';
import { useAppStore } from '../../store/useAppStore';

interface EngineStatusPanelProps {
  engines: DetectedEngine[];
  loading: boolean;
  installing: boolean;
  installProgress: EngineInstallProgressEvent | null;
  onRefresh: () => void;
  onInstallKilnEngine: () => void;
  onUnloadKilnEngine: () => void;
}

export function EngineStatusPanel({
  engines,
  loading,
  installing,
  installProgress,
  onRefresh,
  onInstallKilnEngine,
  onUnloadKilnEngine,
}: EngineStatusPanelProps) {
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const setSettingsSection = useAppStore((s) => s.setSettingsSection);

  const kilnEngine = engines.find((e) => e.kind === 'kilnEngine');
  const ready = kilnEngine?.status === 'stopped';
  const hasRunningEngine = engines.some((e) => e.status === 'running');
  const showInstallHint = hasRunningEngine && kilnEngine?.status === 'notInstalled';
  const showUnloadHint = kilnEngine?.status === 'running';

  const openEngineSettings = () => {
    setSettingsSection('engines');
    setActiveTab('settings');
  };

  if (hasRunningEngine && !showInstallHint && !showUnloadHint && !(installing && installProgress)) {
    return null;
  }

  return (
    <div className="flex flex-col gap-2.5">
      {!hasRunningEngine && !loading && (
        <div
          data-testid="offline-engine-banner"
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border px-4 py-3"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-strong)',
          }}
        >
          <div className="flex flex-col gap-0.5">
            <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              {ready ? 'Kiln Engine siap digunakan' : 'Kiln Engine is not installed yet'}
            </p>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              {ready
                ? 'Untuk memakai model GGUF, buka Installed lalu pilih Load Model.'
                : 'Install the built-in Kiln Engine with one click to run downloaded GGUF models directly, or manage external backends in Settings.'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {!ready && (
              <button
                type="button"
                disabled={installing}
                onClick={onInstallKilnEngine}
                className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                {installing ? 'Installing Kiln Engine...' : 'Install Kiln Engine'}
              </button>
            )}
            <button
              type="button"
              onClick={openEngineSettings}
              className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              AI Backends
            </button>
          </div>
        </div>
      )}

      {installing && installProgress && (
        <div
          className="rounded-[var(--radius-md)] border px-4 py-3"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="mb-1.5 flex items-center justify-between text-xs">
            <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
              {installProgress.status}
            </span>
            <span className="font-mono-telemetry" style={{ color: 'var(--text-secondary)' }}>
              {Math.round(installProgress.percent)}%
            </span>
          </div>
          <div
            className="h-1.5 w-full overflow-hidden rounded-full"
            style={{ backgroundColor: 'var(--bg-surface-hover)' }}
          >
            <div
              className="h-full transition-all"
              style={{
                width: `${Math.min(100, Math.max(0, installProgress.percent))}%`,
                backgroundColor: 'var(--accent)',
              }}
            />
          </div>
        </div>
      )}

      {(showInstallHint || showUnloadHint) && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span style={{ color: 'var(--text-secondary)' }}>
            {showUnloadHint
              ? 'Kiln Engine is active in local VRAM.'
              : 'External backend active. You can also install Kiln Engine for direct GGUF downloads.'}
          </span>
          <div className="flex items-center gap-2">
            {showInstallHint && (
              <button
                type="button"
                disabled={installing}
                onClick={onInstallKilnEngine}
                className="rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-semibold transition-colors disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                {installing ? 'Installing Kiln Engine...' : 'Install Kiln Engine'}
              </button>
            )}
            {showUnloadHint && (
              <button
                type="button"
                onClick={onUnloadKilnEngine}
                className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                Unload Kiln Engine
              </button>
            )}
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-60"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              {loading ? 'Scanning...' : 'Refresh'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
