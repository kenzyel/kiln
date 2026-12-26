import { useEffect, useMemo, useState } from 'react';
import type {
  FitStatus,
  MediaCatalogEntry,
  MediaDownloadProgressEvent,
} from '../../types/kiln';

interface MediaModelsDrawerProps {
  open: boolean;
  onClose: () => void;
  catalog: MediaCatalogEntry[];
  downloads: Record<string, MediaDownloadProgressEvent>;
  onDownloadBundle: (catalogId: string) => void;
  onCancelDownload: (catalogId: string) => void;
  onDeleteBundle?: (catalogId: string) => void;
  deletingId?: string | null;
  loading?: boolean;
  error?: string | null;
}

const LANE_FILTERS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'image', label: 'Image' },
  { id: 'video', label: 'Video' },
  { id: 'music', label: 'Music' },
  { id: '3d', label: '3D' },
];

const FIT_BADGE: Record<FitStatus, { label: string; color: string }> = {
  fitsVram: { label: 'Fits VRAM', color: 'var(--status-ok)' },
  partialOffload: { label: 'Partial Offload', color: 'var(--status-warn)' },
  tooLarge: { label: 'Too Large', color: 'var(--status-err)' },
};

function formatSize(sizeMb: number): string {
  if (sizeMb >= 1024) {
    return `${(sizeMb / 1024).toFixed(1)} GB`;
  }
  return `${sizeMb} MB`;
}

export function MediaModelsDrawer({
  open,
  onClose,
  catalog,
  downloads,
  onDownloadBundle,
  onCancelDownload,
  onDeleteBundle,
  deletingId = null,
  loading = false,
  error = null,
}: MediaModelsDrawerProps) {
  const [laneFilter, setLaneFilter] = useState<string>('all');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  const filtered = useMemo(() => {
    if (laneFilter === 'all') return catalog;
    return catalog.filter((entry) => entry.lane.toLowerCase() === laneFilter);
  }, [catalog, laneFilter]);

  if (!open) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      style={{ backgroundColor: 'rgba(24, 23, 21, 0.45)' }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Media Models"
        data-testid="media-models-drawer"
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-[540px] flex-col border-l"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
          boxShadow: 'var(--shadow-popover)',
        }}
      >
        <div
          className="flex items-center justify-between border-b px-5 py-4"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div>
            <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
              Media Models
            </h2>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Download local checkpoints, diffusion bundles, and encoders into ComfyUI.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Media Models drawer"
            className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            Close
          </button>
        </div>

        <div
          className="flex flex-wrap items-center gap-1.5 border-b px-5 py-3"
          style={{ borderColor: 'var(--border-subtle)' }}
          role="group"
          aria-label="Filter media models by lane"
        >
          {LANE_FILTERS.map((item) => {
            const active = laneFilter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => setLaneFilter(item.id)}
                className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
                style={{
                  backgroundColor: active ? 'var(--accent)' : 'var(--bg-surface)',
                  borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
                  color: active ? 'var(--accent-fg)' : 'var(--text-secondary)',
                }}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {error && (
            <p
              role="alert"
              className="mb-4 rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
              style={{
                backgroundColor: 'var(--diff-del-bg)',
                borderColor: 'var(--status-err)',
                color: 'var(--diff-del-text)',
              }}
            >
              {error}
            </p>
          )}

          {loading ? (
            <div
              className="rounded-[var(--radius-md)] border p-6 text-center text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              Loading media model catalog...
            </div>
          ) : filtered.length === 0 ? (
            <div
              className="rounded-[var(--radius-md)] border p-6 text-center text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              No media models available for this lane.
            </div>
          ) : (
            <ul className="flex flex-col gap-3">
              {filtered.map((entry) => {
                const fit = FIT_BADGE[entry.fitStatus];
                const dl = downloads[entry.id];
                const isDownloading =
                  Boolean(dl) &&
                  dl.status !== 'completed' &&
                  dl.status !== 'cancelled' &&
                  !dl.status.startsWith('error');

                return (
                  <li
                    key={entry.id}
                    className="flex flex-col gap-2.5 rounded-[var(--radius-md)] border p-4"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h3
                            className="text-sm font-semibold"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {entry.name}
                          </h3>
                          <span
                            className="font-mono-telemetry rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[10px] uppercase"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            {entry.lane}
                          </span>
                          {entry.isUncensored && (
                            <span
                              className="rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[10px] font-medium"
                              style={{
                                backgroundColor: 'var(--accent-soft)',
                                borderColor: 'var(--accent)',
                                color: 'var(--accent-link)',
                              }}
                            >
                              Uncensored
                            </span>
                          )}
                        </div>
                        <p
                          className="mt-1 text-xs leading-relaxed"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {entry.description}
                        </p>
                      </div>

                      <span
                        className="shrink-0 rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-semibold"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: fit.color,
                          color: fit.color,
                        }}
                      >
                        {fit.label}
                      </span>
                    </div>

                    <div
                      className="font-mono-telemetry flex flex-wrap items-center gap-2 text-[11px]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <span>
                        {entry.artifacts.length}{' '}
                        {entry.artifacts.length === 1 ? 'file' : 'files'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{formatSize(entry.totalSizeMb)}</span>
                      {entry.requiredNodes.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Nodes: {entry.requiredNodes.join(', ')}</span>
                        </>
                      )}
                    </div>

                    {isDownloading && dl && (
                      <div className="flex flex-col gap-1">
                        <div
                          className="h-1.5 w-full overflow-hidden rounded-full"
                          style={{ backgroundColor: 'var(--bg-canvas)' }}
                        >
                          <div
                            className="h-full transition-all"
                            style={{
                              width: `${Math.min(100, Math.max(2, Math.round(dl.percent)))}%`,
                              backgroundColor: 'var(--accent)',
                            }}
                          />
                        </div>
                        <p
                          className="font-mono-telemetry text-[11px]"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          File {dl.artifactIndex + 1}/{dl.artifactCount}: {dl.filename} (
                          {Math.round(dl.percent)}%)
                        </p>
                      </div>
                    )}

                    {dl?.status === 'completed' && (
                      <p className="text-xs font-medium" style={{ color: 'var(--status-ok)' }}>
                        Bundle installed into ComfyUI models folder.
                      </p>
                    )}

                    <div className="flex items-center justify-end gap-2">
                      {isDownloading ? (
                        <button
                          type="button"
                          onClick={() => onCancelDownload(entry.id)}
                          className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderColor: 'var(--status-err)',
                            color: 'var(--status-err)',
                          }}
                        >
                          Cancel
                        </button>
                      ) : entry.installed ? (
                        <>
                          <span
                            className="mr-auto rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor: 'var(--status-ok)',
                              color: 'var(--status-ok)',
                            }}
                          >
                            Installed
                          </span>
                          {onDeleteBundle && (
                            confirmDeleteId === entry.id ? (
                              <>
                                <button
                                  type="button"
                                  disabled={deletingId === entry.id}
                                  onClick={() => {
                                    setConfirmDeleteId(null);
                                    onDeleteBundle(entry.id);
                                  }}
                                  className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-semibold disabled:opacity-60"
                                  style={{
                                    backgroundColor: 'var(--diff-del-bg)',
                                    borderColor: 'var(--status-err)',
                                    color: 'var(--status-err)',
                                  }}
                                >
                                  {deletingId === entry.id ? 'Deleting...' : 'Confirm Delete'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                                  style={{
                                    backgroundColor: 'var(--bg-canvas)',
                                    borderColor: 'var(--border-subtle)',
                                    color: 'var(--text-secondary)',
                                  }}
                                >
                                  Cancel
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={deletingId === entry.id}
                                onClick={() => setConfirmDeleteId(entry.id)}
                                className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                                style={{
                                  backgroundColor: 'var(--bg-canvas)',
                                  borderColor: 'var(--status-err)',
                                  color: 'var(--status-err)',
                                }}
                              >
                                Delete
                              </button>
                            )
                          )}
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onDownloadBundle(entry.id)}
                          className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors"
                          style={{
                            backgroundColor: 'var(--accent)',
                            color: 'var(--accent-fg)',
                          }}
                        >
                          Download Bundle
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
