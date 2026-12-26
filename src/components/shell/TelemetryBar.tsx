import { useEffect } from 'react';
import { invokeCommand, isTauriRuntime } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import type { HardwareTelemetry } from '../../types/kiln';

const POLL_INTERVAL_MS = 5000;

function formatMemory(label: string, usedMb?: number, totalMb?: number): string {
  if (!totalMb || totalMb <= 0) {
    return `${label} --`;
  }
  const usedGb = ((usedMb ?? 0) / 1024).toFixed(1);
  const totalGb = (totalMb / 1024).toFixed(1);
  return `${label} ${usedGb}/${totalGb} GB`;
}

export function TelemetryBar() {
  const activeTab = useAppStore((s) => s.activeTab);
  const telemetry = useAppStore((s) => s.telemetry);
  const setTelemetry = useAppStore((s) => s.setTelemetry);
  const localApiStatus = useAppStore((s) => s.localApiStatus);
  const comfyStatus = useAppStore((s) => s.comfyStatus);

  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }

    let cancelled = false;
    let inFlight = false;

    const pollHardware = async () => {
      if (cancelled || inFlight) {
        return;
      }
      inFlight = true;
      try {
        const hw = await invokeCommand<HardwareTelemetry>('get_hardware_telemetry');
        if (cancelled) {
          return;
        }
        const current = useAppStore.getState().telemetry;
        setTelemetry({
          ...current,
          gpuName: hw.gpuName ?? (hw.cpuName ? `CPU (${hw.cpuName})` : 'No GPU'),
          vramUsedMb: hw.vramUsedMb ?? 0,
          vramTotalMb: hw.vramTotalMb ?? 0,
          ramUsedMb: hw.ramUsedMb,
          ramTotalMb: hw.ramTotalMb,
        });
      } catch {
        // Keep last known telemetry when hardware probe is temporarily unavailable.
      } finally {
        inFlight = false;
      }
    };

    void pollHardware();
    const timer = window.setInterval(() => {
      void pollHardware();
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [setTelemetry]);

  const statusColor =
    telemetry.engineStatus === 'Ready'
      ? 'var(--status-ok)'
      : telemetry.engineStatus === 'Error'
        ? 'var(--status-err)'
        : 'var(--text-muted)';

  const tokText =
    telemetry.tokensPerSec !== null ? `${telemetry.tokensPerSec.toFixed(1)} tok/s` : '-- tok/s';

  const networkText = localApiStatus.running
    ? `Local API: :${localApiStatus.port}`
    : telemetry.offlineMode
      ? 'Offline Local'
      : 'Local API';

  const comfyText =
    comfyStatus?.status === 'managedRunning'
      ? 'Running'
      : comfyStatus?.status === 'externalRunning'
        ? 'External'
        : comfyStatus?.status === 'installedStopped'
          ? 'Stopped'
          : 'Offline';

  return (
    <footer
      data-testid="telemetry-bar"
      role="status"
      aria-live="polite"
      className="font-mono-telemetry flex shrink-0 items-center justify-between border-t px-3 text-[11px] select-none"
      style={{
        height: 'var(--telemetry-height)',
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
        color: 'var(--text-secondary)',
      }}
    >
      <div className="flex items-center gap-2 overflow-hidden whitespace-nowrap">
        <span className="flex items-center gap-1.5">
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: statusColor }}
            aria-hidden="true"
          />
          <span style={{ color: 'var(--text-primary)' }}>{telemetry.engineStatus}</span>
        </span>
        {activeTab === 'studio' && (
          <>
            <span aria-hidden="true">·</span>
            <span style={{ color: 'var(--text-primary)' }}>ComfyUI: {comfyText}</span>
          </>
        )}
        <span aria-hidden="true">·</span>
        <span className="truncate">{telemetry.gpuName}</span>
        <span aria-hidden="true">·</span>
        <span>{formatMemory('VRAM', telemetry.vramUsedMb, telemetry.vramTotalMb)}</span>
        <span aria-hidden="true">·</span>
        <span>{formatMemory('RAM', telemetry.ramUsedMb, telemetry.ramTotalMb)}</span>
        <span aria-hidden="true">·</span>
        <span>{tokText}</span>
      </div>

      <div
        className="shrink-0 pl-3"
        style={{ color: localApiStatus.running ? 'var(--status-ok)' : 'var(--text-muted)' }}
      >
        {networkText}
      </div>
    </footer>
  );
}
