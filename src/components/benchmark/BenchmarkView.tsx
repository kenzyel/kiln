import { useEffect, useMemo, useState } from 'react';
import { invokeCommand, isTauriRuntime } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import type { BenchmarkPresetId, BenchmarkRunRecord, EngineKind } from '../../types/kiln';

export const BENCHMARK_PRESETS: ReadonlyArray<{
  id: BenchmarkPresetId;
  label: string;
  prompt: string;
}> = [
  {
    id: 'reasoning',
    label: 'Short Reasoning',
    prompt:
      'A train leaves Station A at 08:15 traveling at 90 km/h. Another leaves Station B 270 km away at 08:45 traveling toward Station A at 110 km/h. At what exact time do they meet? Show concise steps.',
  },
  {
    id: 'coding',
    label: 'Coding',
    prompt:
      'Write a clean TypeScript function that performs an LRU cache with O(1) get and put operations, including brief JSDoc comments and a small usage example.',
  },
  {
    id: 'summarization',
    label: 'Summarization',
    prompt:
      'Summarize the practical trade-offs between 4-bit (Q4_K_M), 5-bit (Q5_K_M), and 8-bit (Q8_0) GGUF quantization for a 6 GB VRAM laptop GPU in 5 concise bullet points.',
  },
  {
    id: 'custom',
    label: 'Custom',
    prompt: '',
  },
];

interface BenchmarkModelOption {
  key: string;
  modelId: string;
  label: string;
  engineKind: string;
  baseUrl?: string;
}

function mapEngineKind(kind: EngineKind): string {
  switch (kind) {
    case 'kilnEngine':
      return 'kilnEngine';
    case 'ollama':
      return 'ollama';
    case 'lmStudio':
      return 'lmStudio';
    case 'llamaCpp':
      return 'llamacpp';
    case 'custom':
      return 'custom';
  }
}

interface BenchmarkViewProps {
  initialHistory?: BenchmarkRunRecord[];
}

export function BenchmarkView({ initialHistory }: BenchmarkViewProps = {}) {
  const engines = useAppStore((s) => s.engines);
  const localModels = useAppStore((s) => s.localModels);
  const benchmarkPreset = useAppStore((s) => s.benchmarkPreset);
  const setBenchmarkPreset = useAppStore((s) => s.setBenchmarkPreset);
  const benchmarkRuns = useAppStore((s) => s.benchmarkRuns);
  const setBenchmarkRuns = useAppStore((s) => s.setBenchmarkRuns);

  const [selectedModelKey, setSelectedModelKey] = useState('');
  const [customPrompt, setCustomPrompt] = useState('');
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [running, setRunning] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [latestRun, setLatestRun] = useState<BenchmarkRunRecord | null>(
    initialHistory?.[0] ?? null,
  );

  const history = initialHistory && benchmarkRuns.length === 0 ? initialHistory : benchmarkRuns;

  useEffect(() => {
    if (initialHistory && initialHistory.length > 0 && benchmarkRuns.length === 0) {
      setBenchmarkRuns(initialHistory);
      setLatestRun(initialHistory[0]);
    }
  }, [benchmarkRuns.length, initialHistory, setBenchmarkRuns]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    setLoadingHistory(true);
    setErrorMessage(null);

    invokeCommand<BenchmarkRunRecord[]>('db_list_benchmark_runs')
      .then((runs) => {
        if (cancelled) return;
        setBenchmarkRuns(runs);
        if (runs.length > 0) {
          setLatestRun(runs[0]);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingHistory(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [setBenchmarkRuns]);

  const modelOptions = useMemo<BenchmarkModelOption[]>(() => {
    const options: BenchmarkModelOption[] = [];
    const seen = new Set<string>();
    const seenNames = new Set<string>();
    const runningKiln = engines.find((e) => e.kind === 'kilnEngine' && e.status === 'running');

    for (const local of localModels) {
      const key = `kilnEngine:${local.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      seenNames.add(local.name.toLowerCase());
      const isCurrentlyLoaded =
        runningKiln?.models.some(
          (m) => m === local.id || m.toLowerCase() === local.name.toLowerCase(),
        ) ?? false;
      options.push({
        key,
        modelId: local.id,
        label: `${local.name} (Kiln Engine)`,
        engineKind: 'kilnEngine',
        baseUrl: isCurrentlyLoaded ? runningKiln?.baseUrl : undefined,
      });
    }

    for (const engine of engines) {
      if (engine.status !== 'running') continue;
      const mapped = mapEngineKind(engine.kind);
      for (const modelName of engine.models) {
        const key = `${mapped}:${modelName}`;
        if (
          seen.has(key) ||
          (engine.kind === 'kilnEngine' && seenNames.has(modelName.toLowerCase()))
        ) {
          continue;
        }
        seen.add(key);
        options.push({
          key,
          modelId: modelName,
          label: `${modelName} (${engine.name})`,
          engineKind: mapped,
          baseUrl: engine.baseUrl,
        });
      }
    }

    return options;
  }, [engines, localModels]);

  useEffect(() => {
    if (modelOptions.length === 0) return;
    if (!selectedModelKey || !modelOptions.some((o) => o.key === selectedModelKey)) {
      setSelectedModelKey(modelOptions[0].key);
    }
  }, [modelOptions, selectedModelKey]);

  const activePresetDef =
    BENCHMARK_PRESETS.find((p) => p.id === benchmarkPreset) ?? BENCHMARK_PRESETS[0];
  const effectivePrompt = benchmarkPreset === 'custom' ? customPrompt : activePresetDef.prompt;

  const handleRunBenchmark = async () => {
    setErrorMessage(null);
    const chosen = modelOptions.find((o) => o.key === selectedModelKey);
    if (!chosen) {
      setErrorMessage('Select a local model before running a benchmark.');
      return;
    }
    if (!effectivePrompt.trim()) {
      setErrorMessage('Enter a prompt to benchmark.');
      return;
    }
    if (!isTauriRuntime()) {
      setErrorMessage('Hardware benchmarking requires the Kiln desktop runtime.');
      return;
    }

    setRunning(true);
    try {
      const record = await invokeCommand<BenchmarkRunRecord>('run_model_benchmark', {
        req: {
          modelId: chosen.modelId,
          engineKind: chosen.engineKind,
          baseUrl: chosen.baseUrl ?? null,
          promptName: activePresetDef.label,
          prompt: effectivePrompt.trim(),
        },
      });
      setLatestRun(record);
      setBenchmarkRuns([record, ...history.filter((r) => r.id !== record.id)]);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const handleDeleteRun = async (id: string) => {
    setErrorMessage(null);
    if (isTauriRuntime()) {
      try {
        await invokeCommand<void>('db_delete_benchmark_run', { id });
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    const next = history.filter((r) => r.id !== id);
    setBenchmarkRuns(next);
    if (latestRun?.id === id) {
      setLatestRun(next[0] ?? null);
    }
  };

  const fastest = Math.max(1, ...history.map(run => run.tokensPerSec));
  const summary = latestRun ?? history[0] ?? null;

  return (
    <div
      data-testid="workspace-benchmark"
      role="tabpanel"
      id="panel-benchmark"
      aria-labelledby="tab-benchmark"
      className="mx-auto flex max-w-5xl flex-col gap-6 p-6"
    >
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="w-full">
          <h1 className="text-lg font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            Local Benchmark
          </h1>
          {history.length > 0 && (
            <div className="benchviz" aria-label="Recent throughput">
              {history.slice(0,3).map(run => (
                <div key={run.id}>
                  <span className="truncate" title={run.promptName}>{run.promptName}</span>
                  <div><i style={{width: Math.max(0,100*run.tokensPerSec/fastest)+'%'}} /></div>
                  <strong>{run.tokensPerSec.toFixed(1)} tok/s</strong>
                </div>
              ))}
            </div>
          )}
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Measure real time to first token, decode throughput, token count, and peak VRAM on your hardware.
          </p>
        </div>
      </header>

      {errorMessage && (
        <div
          role="alert"
          className="rounded-[var(--radius-sm)] border px-3.5 py-2.5 text-xs"
          style={{
            backgroundColor: 'var(--diff-del-bg)',
            borderColor: 'var(--status-err)',
            color: 'var(--diff-del-text)',
          }}
        >
          {errorMessage}
        </div>
      )}

      <section
        aria-label="Benchmark configuration"
        className="flex flex-col gap-4 rounded-[var(--radius-md)] border p-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-[240px] flex-1 flex-col gap-1">
            <label
              htmlFor="benchmark-model-select"
              className="text-xs font-semibold"
              style={{ color: 'var(--text-secondary)' }}
            >
              Target Local Model
            </label>
            <select
              id="benchmark-model-select"
              aria-label="Benchmark model"
              disabled={running || modelOptions.length === 0}
              value={selectedModelKey}
              onChange={(e) => setSelectedModelKey(e.target.value)}
              className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              {modelOptions.length === 0 ? (
                <option value="">No local models detected</option>
              ) : (
                modelOptions.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label}
                  </option>
                ))
              )}
            </select>
          </div>

          <button
            type="button"
            disabled={running}
            onClick={() => void handleRunBenchmark()}
            className="mt-4 h-9 shrink-0 rounded-[var(--radius-sm)] px-4 text-xs font-semibold transition-colors disabled:opacity-60"
            style={{
              backgroundColor: 'var(--accent)',
              color: 'var(--accent-fg)',
            }}
          >
            {running ? 'Running Benchmark...' : 'Run Benchmark'}
          </button>
        </div>

        <div className="flex flex-col gap-2">

          <div className="flex flex-wrap gap-2" role="group" aria-label="Benchmark prompt presets">
            {BENCHMARK_PRESETS.map((preset) => {
              const active = benchmarkPreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  disabled={running}
                  onClick={() => setBenchmarkPreset(preset.id)}
                  className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                    borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
                    color: active ? 'var(--accent-link)' : 'var(--text-primary)',
                  }}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <label
            htmlFor="benchmark-prompt-input"
            className="sr-only"
            style={{ color: 'var(--text-secondary)' }}
          >
            Prompt Text
          </label>
          <textarea
            id="benchmark-prompt-input"
            rows={3}
            disabled={running}
            value={effectivePrompt}
            onChange={(e) => {
              setBenchmarkPreset('custom');
              setCustomPrompt(e.target.value);
            }}
            placeholder="Enter a custom benchmark prompt..."
            className="w-full resize-none rounded-[var(--radius-sm)] border px-3 py-2 text-xs leading-relaxed"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
        </div>
      </section>

      <section aria-label="Latest benchmark metrics" className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <div
          className="flex flex-col gap-1 rounded-[var(--radius-md)] border p-3.5"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <span className="text-[11px] font-medium uppercase" style={{ color: 'var(--text-muted)' }}>
            TTFT ms
          </span>
          <span className="font-mono-telemetry text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
            {summary ? `${Math.round(summary.ttftMs)} ms` : '-'}
          </span>
        </div>

        <div
          className="flex flex-col gap-1 rounded-[var(--radius-md)] border p-3.5"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <span className="text-[11px] font-medium uppercase" style={{ color: 'var(--text-muted)' }}>
            Speed tok/s
          </span>
          <span className="font-mono-telemetry text-lg font-semibold" style={{ color: 'var(--accent-link)' }}>
            {summary ? `${summary.tokensPerSec.toFixed(1)} tok/s` : '-'}
          </span>
        </div>

        <div
          className="flex flex-col gap-1 rounded-[var(--radius-md)] border p-3.5"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <span className="text-[11px] font-medium uppercase" style={{ color: 'var(--text-muted)' }}>
            Total Tokens
          </span>
          <span className="font-mono-telemetry text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
            {summary ? String(summary.totalTokens) : '-'}
          </span>
        </div>

        <div
          className="flex flex-col gap-1 rounded-[var(--radius-md)] border p-3.5"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <span className="text-[11px] font-medium uppercase" style={{ color: 'var(--text-muted)' }}>
            Peak VRAM
          </span>
          <span className="font-mono-telemetry text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
            {summary?.peakVramMb != null ? `${summary.peakVramMb} MB` : 'N/A'}
          </span>
        </div>
      </section>

      <section
        aria-label="Benchmark History"
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            Benchmark History
          </h2>
          <span className="font-mono-telemetry text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {history.length} {history.length === 1 ? 'run' : 'runs'}
          </span>
        </div>

        {loadingHistory ? (
          <p className="py-4 text-xs" style={{ color: 'var(--text-muted)' }}>
            Loading saved benchmark runs...
          </p>
        ) : history.length === 0 ? (
          <p className="py-4 text-xs" style={{ color: 'var(--text-muted)' }}>
            No benchmark runs recorded yet. Select a model and click Run Benchmark to save your first result.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr
                  className="border-b text-[11px] uppercase"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                >
                  <th className="py-2 pr-3 font-semibold">Model</th>
                  <th className="py-2 pr-3 font-semibold">Engine</th>
                  <th className="py-2 pr-3 font-semibold">Preset</th>
                  <th className="py-2 pr-3 font-semibold">TTFT</th>
                  <th className="py-2 pr-3 font-semibold">Speed</th>
                  <th className="py-2 pr-3 font-semibold">Tokens</th>
                  <th className="py-2 pr-3 font-semibold">Peak VRAM</th>
                  <th className="py-2 text-right font-semibold">Action</th>
                </tr>
              </thead>
              <tbody>
                {history.map((run) => (
                  <tr
                    key={run.id}
                    className="border-b last:border-b-0"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <td className="py-2 pr-3 font-medium" style={{ color: 'var(--text-primary)' }}>
                      {run.modelId}
                    </td>
                    <td className="font-mono-telemetry py-2 pr-3" style={{ color: 'var(--text-secondary)' }}>
                      {run.engine}
                    </td>
                    <td className="py-2 pr-3" style={{ color: 'var(--text-secondary)' }}>
                      {run.promptName}
                    </td>
                    <td className="font-mono-telemetry py-2 pr-3" style={{ color: 'var(--text-primary)' }}>
                      {Math.round(run.ttftMs)} ms
                    </td>
                    <td className="font-mono-telemetry py-2 pr-3 font-medium" style={{ color: 'var(--accent-link)' }}>
                      {run.tokensPerSec.toFixed(1)} tok/s
                    </td>
                    <td className="font-mono-telemetry py-2 pr-3" style={{ color: 'var(--text-primary)' }}>
                      {run.totalTokens}
                    </td>
                    <td className="font-mono-telemetry py-2 pr-3" style={{ color: 'var(--text-secondary)' }}>
                      {run.peakVramMb != null ? `${run.peakVramMb} MB` : 'N/A'}
                    </td>
                    <td className="py-2 text-right">
                      <button
                        type="button"
                        onClick={() => void handleDeleteRun(run.id)}
                        className="rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                        style={{ color: 'var(--status-err)' }}
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
