import { useAppStore } from '../../store/useAppStore';
import type { CSSProperties } from 'react';
import type {
  CatalogModel,
  DownloadProgressEvent,
  FitStatus,
  LocalModelRecord,
} from '../../types/kiln';

interface ModelCardProps {
  model: CatalogModel;
  installedRecord?: LocalModelRecord;
  installedInOllama: boolean;
  ollamaRunning: boolean;
  kilnEngineInstalled: boolean;
  isActive: boolean;
  downloadProgress?: DownloadProgressEvent;
  busyAction?: string | null;
  onDownloadGguf: (catalogId: string) => void;
  onCancelDownload: (id: string) => void;
  onPullOllama: (tag: string) => void;
  onLoadLocal: (modelId: string) => void;
  onSelectOllama: (model: CatalogModel) => void;
  onDelete: (modelId: string) => void;
}

const FIT_BADGE: Record<FitStatus, { label: string; color: string }> = {
  fitsVram: { label: 'Fits VRAM', color: 'var(--status-ok)' },
  partialOffload: { label: 'Partial Offload', color: 'var(--status-warn)' },
  tooLarge: { label: 'Too Large', color: 'var(--status-err)' },
};

function formatSize(sizeMb: number): string {
  return `${(sizeMb / 1024).toFixed(1)} GB`;
}

function formatBytesProgress(downloaded: number, total: number): string {
  const dlMb = downloaded / (1024 * 1024);
  if (total > 0) {
    const totalGb = total / (1024 * 1024 * 1024);
    if (totalGb >= 1) {
      return `${(downloaded / (1024 * 1024 * 1024)).toFixed(2)} / ${totalGb.toFixed(2)} GB`;
    }
    return `${dlMb.toFixed(0)} / ${(total / (1024 * 1024)).toFixed(0)} MB`;
  }
  return dlMb > 0 ? `${dlMb.toFixed(0)} MB` : 'Connecting...';
}

export function ModelCard({
  model,
  installedRecord,
  installedInOllama,
  ollamaRunning,
  kilnEngineInstalled,
  isActive,
  downloadProgress,
  busyAction,
  onDownloadGguf,
  onCancelDownload,
  onPullOllama,
  onLoadLocal,
  onSelectOllama,
  onDelete,
}: ModelCardProps) {
  const vram = useAppStore(s => s.telemetry.vramTotalMb);
  const fit = FIT_BADGE[model.fitStatus];
  const isDownloading =
    downloadProgress &&
    downloadProgress.status !== 'completed' &&
    downloadProgress.status !== 'cancelled';

  return (
    <article data-current={isActive}
      data-testid={`model-card-${model.id}`}
      className="flex flex-col justify-between gap-3 rounded-[var(--radius-md)] border p-4"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: isActive ? 'var(--accent)' : 'var(--border-subtle)',
      }}
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-start justify-between gap-2">
          <ModelSigil label={model.name} />
          <div className="min-w-0 flex-1">
            <h3
              className="truncate text-sm font-semibold"
              style={{ color: 'var(--text-primary)' }}
            >
              {model.name}
            </h3>
            <p className="font-mono-telemetry text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {model.family} · {formatSize(model.sizeMb)}
            </p>
          </div>

          <span
            className="shrink-0 rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-semibold"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: fit.color,
            }}
          >
            {fit.label}
          </span>
        </div>

        <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          {model.description}
        </p>

        <div className="flex flex-wrap items-center gap-1.5">
          {model.isUncensored && (
            <span
              className="rounded-[var(--radius-sm)] px-1.5 py-0.5 text-[11px] font-medium"
              style={{
                backgroundColor: 'var(--accent-soft)',
                color: 'var(--accent-link)',
              }}
            >
              Unfiltered
            </span>
          )}
          {model.supportsVision && (
            <span
              className="rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[11px] font-medium"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              Sees images
            </span>
          )}
          {model.supportsNativeTools && (
            <span
              className="rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[11px] font-medium"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              Tools
            </span>
          )}
          {(model.tags.includes('reasoning') || model.name.toLowerCase().includes('r1')) && (
            <span
              className="rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[11px] font-medium"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              Reasoning
            </span>
          )}
          {(installedRecord || installedInOllama) && (
            <span
              className="rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[11px] font-medium"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--status-ok)',
              }}
            >
              Installed
            </span>
          )}
        </div>
      </div>

      {vram > 0 && model.sizeMb > 0 && (
        <div className="capacity">
          <div>Model size <span>{formatSize(model.sizeMb)} / {formatSize(vram)} VRAM</span></div>
          <div><b style={{width: Math.min(100, model.sizeMb/vram*100)+'%',background:fit.color}} /></div>
        </div>
      )}

      {isDownloading && downloadProgress && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
              {downloadProgress.status} ({formatBytesProgress(downloadProgress.downloadedBytes, downloadProgress.totalBytes)})
            </span>
            <span className="font-mono-telemetry" style={{ color: 'var(--text-primary)' }}>
              {Math.round(downloadProgress.percent)}%
            </span>
          </div>
          <div
            className="h-1.5 w-full overflow-hidden rounded-full"
            style={{ backgroundColor: 'var(--bg-surface-hover)' }}
          >
            <div
              className="h-full transition-all"
              style={{
                width: `${Math.min(100, Math.max(0, downloadProgress.percent))}%`,
                backgroundColor: 'var(--accent)',
              }}
            />
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => onCancelDownload(downloadProgress.id)}
              className="rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--status-err)',
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {!isDownloading && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {installedRecord ? (
            <>
              <button
                type="button"
                disabled={busyAction === model.id}
                onClick={() => onLoadLocal(installedRecord.id)}
                title={
                  kilnEngineInstalled
                    ? 'Load GGUF in Kiln Engine'
                    : 'Auto-installs Kiln Engine (one-time) and loads this GGUF model'
                }
                className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
                style={{
                  backgroundColor: isActive ? 'var(--bg-canvas)' : 'var(--accent)',
                  color: isActive ? 'var(--status-ok)' : 'var(--accent-fg)',
                  border: isActive ? '1px solid var(--border-subtle)' : '1px solid transparent',
                }}
              >
                {busyAction === model.id ? 'Loading...' : isActive ? 'Active' : 'Load Model'}
              </button>
              <button
                type="button"
                disabled={busyAction === model.id}
                onClick={() => onDelete(installedRecord.id)}
                className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--status-err)',
                }}
              >
                Delete
              </button>
            </>
          ) : installedInOllama ? (
            <>
              <button
                type="button"
                onClick={() => onSelectOllama(model)}
                className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors"
                style={{
                  backgroundColor: isActive ? 'var(--bg-canvas)' : 'var(--accent)',
                  color: isActive ? 'var(--status-ok)' : 'var(--accent-fg)',
                  border: isActive ? '1px solid var(--border-subtle)' : '1px solid transparent',
                }}
              >
                {isActive ? 'Active' : 'Use in Ollama'}
              </button>
              <button
                type="button"
                disabled={busyAction === model.ollamaTag}
                onClick={() => onDelete(model.ollamaTag)}
                className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--status-err)',
                }}
              >
                Delete
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={busyAction === model.id}
                onClick={() => onDownloadGguf(model.id)}
                className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                Download GGUF
              </button>
              {ollamaRunning && (
                <button
                  type="button"
                  disabled={busyAction === model.ollamaTag}
                  onClick={() => onPullOllama(model.ollamaTag)}
                  className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-60"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  Pull via Ollama
                </button>
              )}
            </>
          )}
        </div>
      )}
    </article>
  );
}

export function ModelSigil({ label }: { label: string }) {
  const family = [/qwen3-vl/i,/qwen/i,/gemma/i,/deep/i,/mistral/i].findIndex(re => re.test(label));
  const count = family < 0 ? 8 : family+3;
  const ink = ['#ef94cd','#a697ff','#51c9d1','#77b4ff','#ffae60','#90db90'][count-3];
  return (
    <b className="sigil" style={{'--ink':ink} as CSSProperties}>
      <svg viewBox="0 0 40 40" fill="none" stroke="currentColor" strokeWidth="2.3" aria-hidden="true">
        {Array.from({length:count}, (_,j) => (
          <rect key={j} x="14" y="3" width="12" height="21" rx={count%2 ? 3 : 6}
            transform={`rotate(${360*j/count} 20 20)`} />
        ))}
      </svg>
    </b>
  );
}
