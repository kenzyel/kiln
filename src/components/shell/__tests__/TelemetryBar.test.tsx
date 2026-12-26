import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { TelemetryBar } from '../TelemetryBar';
import { useAppStore } from '../../../store/useAppStore';
import * as ipc from '../../../lib/ipc';

describe('TelemetryBar', () => {
  beforeEach(() => {
    cleanup();
    vi.useFakeTimers();
    useAppStore.setState({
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
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders graceful fallback outside Tauri runtime without polling', () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(false);
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand');

    render(<TelemetryBar />);

    expect(invokeSpy).not.toHaveBeenCalled();
    expect(screen.getByText('Detecting GPU')).toBeInTheDocument();
    expect(screen.getByText('VRAM --')).toBeInTheDocument();
    expect(screen.getByText('RAM --')).toBeInTheDocument();
    expect(screen.getByText('Offline Local')).toBeInTheDocument();
  });

  it('polls get_hardware_telemetry every 5s in Tauri runtime and cleans up on unmount', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockResolvedValue({
      cpuName: 'AMD Ryzen 7 7840HS',
      ramTotalMb: 16384,
      ramUsedMb: 8192,
      gpuName: 'NVIDIA GeForce RTX 4050 Laptop GPU',
      vramTotalMb: 6144,
      vramUsedMb: 1536,
    });

    const { unmount } = render(<TelemetryBar />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(invokeSpy).toHaveBeenCalledTimes(1);
    expect(invokeSpy).toHaveBeenCalledWith('get_hardware_telemetry');
    expect(screen.getByText('NVIDIA GeForce RTX 4050 Laptop GPU')).toBeInTheDocument();
    expect(screen.getByText('VRAM 1.5/6.0 GB')).toBeInTheDocument();
    expect(screen.getByText('RAM 8.0/16.0 GB')).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(5000);
      await Promise.resolve();
    });
    expect(invokeSpy).toHaveBeenCalledTimes(2);

    unmount();

    await act(async () => {
      vi.advanceTimersByTime(10000);
      await Promise.resolve();
    });
    expect(invokeSpy).toHaveBeenCalledTimes(2);
  });

  it('handles CPU-only hardware and probe failures gracefully', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);
    const invokeSpy = vi
      .spyOn(ipc, 'invokeCommand')
      .mockResolvedValueOnce({
        cpuName: 'Apple M2',
        ramTotalMb: 16384,
        ramUsedMb: 4096,
        gpuName: null,
        vramTotalMb: null,
        vramUsedMb: null,
      })
      .mockRejectedValueOnce(new Error('probe failed'));

    render(<TelemetryBar />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText('CPU (Apple M2)')).toBeInTheDocument();
    expect(screen.getByText('VRAM --')).toBeInTheDocument();
    expect(screen.getByText('RAM 4.0/16.0 GB')).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(5000);
      await Promise.resolve();
    });

    expect(invokeSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByText('CPU (Apple M2)')).toBeInTheDocument();
  });
});
