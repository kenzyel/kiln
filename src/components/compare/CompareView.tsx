import { PrismIcon } from '../PrismIcon';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { invokeCommand, isTauriRuntime } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import type { CompareSlotState, EngineKind } from '../../types/kiln';
import { ThinkingDisclosure } from '../chat/ThinkingDisclosure';

interface ModelOption {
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

type ContentSegment =
  | { type: 'text'; text: string }
  | { type: 'code'; language: string; code: string };

function parseSegments(raw: string): ContentSegment[] {
  const segments: ContentSegment[] = [];
  const fenceRegex = /```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null = fenceRegex.exec(raw);

  while (match !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: 'text', text: raw.slice(lastIndex, match.index) });
    }
    segments.push({
      type: 'code',
      language: match[1]?.trim() || 'text',
      code: match[2].replace(/\r?\n$/, ''),
    });
    lastIndex = match.index + match[0].length;
    match = fenceRegex.exec(raw);
  }

  if (lastIndex < raw.length) {
    segments.push({ type: 'text', text: raw.slice(lastIndex) });
  }
  return segments;
}

function renderInline(line: string, keyPrefix: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const tokenRegex = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null = tokenRegex.exec(line);
  let idx = 0;

  while (match !== null) {
    if (match.index > lastIndex) {
      parts.push(line.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={`${keyPrefix}-c-${idx}`}
          className="font-mono-telemetry rounded px-1 py-0.5 text-[12px]"
          style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={`${keyPrefix}-b-${idx}`} className="font-semibold">
          {token.slice(2, -2)}
        </strong>,
      );
    }
    lastIndex = match.index + token.length;
    idx += 1;
    match = tokenRegex.exec(line);
  }

  if (lastIndex < line.length) {
    parts.push(line.slice(lastIndex));
  }
  return parts;
}

function SimpleMarkdown({ content }: { content: string }) {
  const segments = parseSegments(content);
  return (
    <div className="flex flex-col gap-2 text-sm leading-relaxed" style={{ color: 'var(--text-primary)' }}>
      {segments.map((seg, idx) =>
        seg.type === 'code' ? (
          <pre
            key={`code-${idx}`}
            className="font-mono-telemetry overflow-x-auto rounded-[var(--radius-sm)] border p-3 text-xs"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            <code>{seg.code}</code>
          </pre>
        ) : (
          <div key={`txt-${idx}`} className="flex flex-col gap-1.5 whitespace-pre-wrap">
            {seg.text.split('\n').map((line, lineIdx) => (
              <p key={`l-${idx}-${lineIdx}`} className="m-0">
                {renderInline(line, `${idx}-${lineIdx}`)}
              </p>
            ))}
          </div>
        ),
      )}
    </div>
  );
}

function formatMetric(value: number | null, suffix: string, decimals = 1): string {
  if (value === null || !Number.isFinite(value)) return '-';
  return `${value.toFixed(decimals)} ${suffix}`;
}

function slotStatusText(slot: CompareSlotState): string {
  if (slot.error) return 'Error';
  if (slot.running) return 'Streaming...';
  if (slot.done) return 'Done';
  return 'Idle';
}

export function CompareView() {
  const engines = useAppStore((s) => s.engines);
  const localModels = useAppStore((s) => s.localModels);
  const sequentialVramSafe = useAppStore((s) => s.compareSequentialVramSafe);
  const setSequentialVramSafe = useAppStore((s) => s.setCompareSequentialVramSafe);
  const activeCompareRunId = useAppStore((s) => s.activeCompareRunId);
  const setActiveCompareRunId = useAppStore((s) => s.setActiveCompareRunId);
  const compareSlots = useAppStore((s) => s.compareSlots);
  const setCompareSlot = useAppStore((s) => s.setCompareSlot);
  const resetCompareOutputs = useAppStore((s) => s.resetCompareOutputs);

  const [prompt, setPrompt] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [showSystemPrompt, setShowSystemPrompt] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);

  const modelOptions = useMemo<ModelOption[]>(() => {
    const options: ModelOption[] = [];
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

  // Auto-select default models for Slot A and Slot B when options load.
  useEffect(() => {
    if (modelOptions.length === 0) return;
    if (!compareSlots.a.modelKey || !modelOptions.some((o) => o.key === compareSlots.a.modelKey)) {
      setCompareSlot('a', (prev) => ({ ...prev, modelKey: modelOptions[0].key }));
    }
    if (!compareSlots.b.modelKey || !modelOptions.some((o) => o.key === compareSlots.b.modelKey)) {
      const second = modelOptions[1] ?? modelOptions[0];
      setCompareSlot('b', (prev) => ({ ...prev, modelKey: second.key }));
    }
  }, [compareSlots.a.modelKey, compareSlots.b.modelKey, modelOptions, setCompareSlot]);

  const isRunning = compareSlots.a.running || compareSlots.b.running;

  const handleRunCompare = async () => {
    setGlobalError(null);
    const trimmed = prompt.trim();
    if (!trimmed) {
      setGlobalError('Enter a prompt to compare both models.');
      return;
    }

    const optA = modelOptions.find((o) => o.key === compareSlots.a.modelKey);
    const optB = modelOptions.find((o) => o.key === compareSlots.b.modelKey);
    if (!optA || !optB) {
      setGlobalError('Select a local model for both Slot A and Slot B first.');
      return;
    }

    if (!isTauriRuntime()) {
      setGlobalError('Model comparison requires the Kiln desktop runtime.');
      return;
    }

    const runId = `compare-${Date.now()}`;
    setActiveCompareRunId(runId);

    setCompareSlot('a', (prev) => ({
      ...prev,
      thinking: '',
      content: '',
      ttftMs: null,
      tokensPerSec: null,
      totalTokens: 0,
      done: false,
      running: true,
      error: null,
    }));
    setCompareSlot('b', (prev) => ({
      ...prev,
      thinking: '',
      content: '',
      ttftMs: null,
      tokensPerSec: null,
      totalTokens: 0,
      done: false,
      running: true,
      error: null,
    }));

    try {
      await invokeCommand<void>('run_compare_prompt', {
        req: {
          runId,
          prompt: trimmed,
          systemPrompt: systemPrompt.trim() || null,
          slotA: {
            modelId: optA.modelId,
            engineKind: optA.engineKind,
            baseUrl: optA.baseUrl ?? null,
          },
          slotB: {
            modelId: optB.modelId,
            engineKind: optB.engineKind,
            baseUrl: optB.baseUrl ?? null,
          },
          sequentialVramSafe,
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setGlobalError(message);
      setActiveCompareRunId(null);
      setCompareSlot('a', (prev) => ({ ...prev, running: false }));
      setCompareSlot('b', (prev) => ({ ...prev, running: false }));
    }
  };

  const handleStop = async () => {
    const runId = activeCompareRunId;
    if (!runId || !isTauriRuntime()) return;
    try {
      await invokeCommand<void>('cancel_compare_prompt', { runId });
    } catch {
      // Ignore cancel errors if run already completed.
    }
  };

  const renderSlotPanel = (slotKey: 'a' | 'b', title: string) => {
    const slot = compareSlots[slotKey];
    const selectId = `compare-slot-${slotKey}-select`;

    return (
      <section
        aria-label={title}
        className="flex min-h-0 flex-col rounded-[var(--radius-md)] border"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2.5"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <label
              htmlFor={selectId}
              className="shrink-0 text-xs font-semibold"
              style={{ color: 'var(--text-secondary)' }}
            >
              {title} model
            </label>
            <select
              id={selectId}
              aria-label={`${title} model`}
              disabled={isRunning || modelOptions.length === 0}
              value={slot.modelKey}
              onChange={(e) =>
                setCompareSlot(slotKey, (prev) => ({ ...prev, modelKey: e.target.value }))
              }
              className="min-w-0 flex-1 rounded-[var(--radius-sm)] border px-2 py-1 text-xs"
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
          <span
            className="font-mono-telemetry shrink-0 rounded-[var(--radius-sm)] px-2 py-0.5 text-[11px]"
            style={{
              backgroundColor: slot.error
                ? 'var(--diff-del-bg)'
                : slot.running
                  ? 'var(--accent-soft)'
                  : 'var(--bg-canvas)',
              color: slot.error
                ? 'var(--diff-del-text)'
                : slot.running
                  ? 'var(--accent-link)'
                  : 'var(--text-muted)',
            }}
          >
            {slotStatusText(slot)}
          </span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {slot.error && (
            <div
              role="alert"
              className="mb-3 rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
              style={{
                backgroundColor: 'var(--diff-del-bg)',
                borderColor: 'var(--status-err)',
                color: 'var(--diff-del-text)',
              }}
            >
              {slot.error}
            </div>
          )}

          {(slot.thinking || (slot.running && !slot.content)) && (
            <ThinkingDisclosure
              thinking={slot.thinking}
              isStreaming={slot.running && !slot.content}
            />
          )}

          {slot.content ? (
            <SimpleMarkdown content={slot.content} />
          ) : slot.running ? (
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Waiting for first token...
            </p>
          ) : (
            !slot.error && (
              <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                Select a model and run a shared prompt to inspect responses side by side.
              </p>
            )
          )}
        </div>

        <footer
          className="font-mono-telemetry flex items-center justify-between gap-3 border-t px-3.5 py-2 text-[11px]"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-secondary)',
          }}
        >
          <span>TTFT: {formatMetric(slot.ttftMs, 'ms', 0)}</span>
          <span>Speed: {formatMetric(slot.tokensPerSec, 'tok/s', 1)}</span>
          <span>Tokens: {slot.totalTokens}</span>
        </footer>
      </section>
    );
  };

  return (
    <div
      data-testid="workspace-compare"
      role="tabpanel"
      id="panel-compare"
      aria-labelledby="tab-compare"
      className="flex h-full flex-col overflow-hidden"
    >
      <div
        className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div>
          <h1 className="text-base font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            Model Compare
          </h1>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Run one prompt against two local models and compare quality, reasoning, and speed.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button type="button" aria-expanded={showSystemPrompt} aria-controls="compare-system"
            className="compare-options" title="Optional shared system prompt"
            onClick={() => setShowSystemPrompt(open => !open)}>
            <PrismIcon name="settings" />
            {showSystemPrompt ? 'Hide system prompt' : 'System prompt'}
          </button>
          <label
            className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-medium"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            <input
              type="checkbox"
              checked={sequentialVramSafe}
              disabled={isRunning}
              onChange={(e) => setSequentialVramSafe(e.target.checked)}
              className="h-3.5 w-3.5 accent-[var(--accent)]"
            />
            <span>Sequential (6 GB VRAM safe)</span>
          </label>

          <button
            type="button"
            disabled={isRunning}
            onClick={() => {
              setGlobalError(null);
              resetCompareOutputs();
            }}
            className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-50"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            Clear
          </button>
        </div>
      </div>

      {globalError && (
        <div
          role="alert"
          className="mx-5 mt-3 rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--diff-del-bg)',
            borderColor: 'var(--status-err)',
            color: 'var(--diff-del-text)',
          }}
        >
          {globalError}
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 p-5 md:grid-cols-2">
        {renderSlotPanel('a', 'Slot A')}
        {renderSlotPanel('b', 'Slot B')}
      </div>

      <div
        className="shrink-0 border-t px-5 py-3"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="mx-auto flex max-w-4xl flex-col gap-2">
          {showSystemPrompt && (
            <input
              type="text"
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              id="compare-system" aria-label="System prompt"
              placeholder="Optional shared system instruction for both models..."
              className="w-full rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          )}

          <div className="flex items-end gap-2">
            <textarea
              rows={2}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !isRunning) {
                  e.preventDefault();
                  void handleRunCompare();
                }
              }}
              aria-label="Shared comparison prompt"
              placeholder="Write a prompt to compare both models (Ctrl+Enter to run)..."
              className="min-h-[56px] flex-1 resize-none rounded-[var(--radius-sm)] border px-3 py-2 text-sm"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />

            {isRunning ? (
              <button
                type="button"
                onClick={() => void handleStop()}
                className="h-10 shrink-0 rounded-[var(--radius-sm)] border px-4 text-xs font-semibold transition-colors"
                style={{
                  backgroundColor: 'var(--diff-del-bg)',
                  borderColor: 'var(--status-err)',
                  color: 'var(--diff-del-text)',
                }}
              >
                Stop
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleRunCompare()}
                className="h-10 shrink-0 rounded-[var(--radius-sm)] px-4 text-xs font-semibold transition-colors"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                Compare
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
