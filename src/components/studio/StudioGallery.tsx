import { convertFileSrc } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../../lib/ipc';
import type {
  StudioGalleryFilter,
  StudioGenerationRecord,
  StudioLane,
  StudioProgressEvent,
} from '../../types/kiln';
import { InpaintCanvas } from './InpaintCanvas';

interface StudioGalleryProps {
  generations: StudioGenerationRecord[];
  selectedGeneration: StudioGenerationRecord | null;
  onSelectGeneration: (record: StudioGenerationRecord) => void;
  galleryFilter: StudioGalleryFilter;
  activeLane: StudioLane;
  activeSubmode: string;
  inpaintSourcePath: string | null;
  onMaskChange: (maskDataUrl: string | null) => void;
  progress: StudioProgressEvent | null;
  isGenerating: boolean;
  onAnimateToVideo: (record: StudioGenerationRecord) => void;
  onSendToInpaint: (record: StudioGenerationRecord) => void;
  onRemoveBg: (record: StudioGenerationRecord) => void;
  onOpenOutputsFolder: () => void;
  onDeleteGeneration: (id: string) => void;
  hideFilmstrip?: boolean;
}

const WAVEFORM_BARS = [24, 48, 36, 72, 58, 86, 44, 66, 92, 54, 78, 40, 62, 84, 50, 32, 70, 56, 42, 28];

function toMediaSrc(path: string): string {
  if (path.startsWith('data:') || path.startsWith('http://') || path.startsWith('https://')) {
    return path;
  }
  if (isTauriRuntime()) {
    try {
      return convertFileSrc(path);
    } catch {
      return path;
    }
  }
  return path;
}

function basename(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || path;
}

export function StudioGallery({
  generations,
  selectedGeneration,
  onSelectGeneration,
  galleryFilter,
  activeLane,
  activeSubmode,
  inpaintSourcePath,
  onMaskChange,
  progress,
  isGenerating,
  onAnimateToVideo,
  onSendToInpaint,
  onRemoveBg,
  onOpenOutputsFolder,
  onDeleteGeneration,
  hideFilmstrip = false,
}: StudioGalleryProps) {
  const visibleGenerations =
    galleryFilter === 'all'
      ? generations
      : generations.filter((g) => g.lane.toLowerCase() === galleryFilter);

  const isInpaintMode = activeLane === 'image' && activeSubmode === 'inpaint';
  const isSelectedImage =
    selectedGeneration !== null &&
    (selectedGeneration.mimeType.startsWith('image/') || selectedGeneration.lane === 'image');

  const progressPct =
    progress && progress.maxSteps > 0
      ? Math.min(100, Math.round((progress.step / progress.maxSteps) * 100))
      : 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {selectedGeneration && isSelectedImage && (
            <>
              <button
                type="button"
                onClick={() => onAnimateToVideo(selectedGeneration)}
                className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                Animate to Video
              </button>
              <button
                type="button"
                onClick={() => onSendToInpaint(selectedGeneration)}
                className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                Inpaint Selection
              </button>
              <button
                type="button"
                onClick={() => onRemoveBg(selectedGeneration)}
                className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                Remove BG
              </button>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenOutputsFolder}
            className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            Open Outputs Folder
          </button>
          {selectedGeneration && (
            <button
              type="button"
              onClick={() => onDeleteGeneration(selectedGeneration.id)}
              className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--status-err)',
                color: 'var(--status-err)',
              }}
            >
              Delete
            </button>
          )}
        </div>
      </div>

      {isGenerating && (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-col gap-1 border-b px-4 py-2"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
              {progress?.status ? `Generating: ${progress.status}` : 'Generating locally...'}
            </span>
            <span className="font-mono-telemetry text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {progress && progress.maxSteps > 0
                ? `Step ${progress.step}/${progress.maxSteps} (${progressPct}%)`
                : 'Queued'}
            </span>
          </div>
          <div
            className="h-1.5 w-full overflow-hidden rounded-full"
            style={{ backgroundColor: 'var(--bg-canvas)' }}
          >
            <div
              className="h-full transition-all"
              style={{
                width: `${Math.max(4, progressPct)}%`,
                backgroundColor: 'var(--accent)',
              }}
            />
          </div>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto p-5">
        {isInpaintMode ? (
          <InpaintCanvas
            imagePath={inpaintSourcePath || selectedGeneration?.outputPath || null}
            onMaskChange={onMaskChange}
          />
        ) : isGenerating && progress?.previewDataUrl ? (
          <div className="flex max-h-full max-w-full flex-col items-center gap-2">
            <img
              src={progress.previewDataUrl}
              alt="Live generation preview"
              className="max-h-[440px] max-w-full rounded-[var(--radius-md)] border object-contain"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
            <span className="font-mono-telemetry text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Live diffusion preview
            </span>
          </div>
        ) : !selectedGeneration ? (
          <div
            className="flex max-w-md flex-col items-center gap-2 rounded-[var(--radius-md)] border p-8 text-center"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              Ready to create locally
            </h3>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              Enter a prompt on the left and click Generate Locally. Images, videos, music tracks,
              and 3D meshes render here and save directly to your Studio outputs folder.
            </p>
          </div>
        ) : selectedGeneration.mimeType.startsWith('video/') ||
          selectedGeneration.lane === 'video' ? (
          <div className="flex w-full max-w-2xl flex-col items-center gap-2">
            <video
              controls
              src={toMediaSrc(selectedGeneration.outputPath)}
              className="max-h-[440px] w-full rounded-[var(--radius-md)] border"
              style={{
                borderColor: 'var(--border-subtle)',
                backgroundColor: 'var(--bg-surface)',
              }}
            />
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              {selectedGeneration.prompt}
            </p>
          </div>
        ) : selectedGeneration.mimeType.startsWith('audio/') ||
          selectedGeneration.lane === 'music' ? (
          <div
            className="flex w-full max-w-xl flex-col gap-4 rounded-[var(--radius-md)] border p-6"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex items-end justify-between gap-1 px-2" style={{ height: '72px' }}>
              {WAVEFORM_BARS.map((pct, idx) => (
                <div
                  key={idx}
                  className="flex-1 rounded-sm"
                  style={{
                    height: `${pct}%`,
                    backgroundColor: 'var(--accent)',
                    opacity: 0.75,
                  }}
                />
              ))}
            </div>
            <audio
              controls
              src={toMediaSrc(selectedGeneration.outputPath)}
              className="w-full"
            />
            <div className="flex flex-col gap-0.5 text-xs">
              <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                {basename(selectedGeneration.outputPath)}
              </span>
              <span style={{ color: 'var(--text-secondary)' }}>{selectedGeneration.prompt}</span>
            </div>
          </div>
        ) : selectedGeneration.mimeType.startsWith('model/') ||
          selectedGeneration.lane === '3d' ? (
          <div
            className="flex w-full max-w-lg flex-col gap-3 rounded-[var(--radius-md)] border p-6"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] uppercase"
                style={{
                  backgroundColor: 'var(--accent-soft)',
                  borderColor: 'var(--accent)',
                  color: 'var(--accent-link)',
                }}
              >
                3D Mesh Asset
              </span>
              <span className="font-mono-telemetry text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {selectedGeneration.mimeType}
              </span>
            </div>
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              {basename(selectedGeneration.outputPath)}
            </h3>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              {selectedGeneration.prompt}
            </p>
            <p
              className="font-mono-telemetry truncate rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-[11px]"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-muted)',
              }}
            >
              {selectedGeneration.outputPath}
            </p>
            <div>
              <button
                type="button"
                onClick={onOpenOutputsFolder}
                className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                Open Outputs Folder
              </button>
            </div>
          </div>
        ) : (
          <div className="flex max-h-full max-w-full flex-col items-center gap-2">
            <img
              src={toMediaSrc(selectedGeneration.outputPath)}
              alt={selectedGeneration.prompt || 'Generated media'}
              className="max-h-[440px] max-w-full rounded-[var(--radius-md)] border object-contain"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span style={{ color: 'var(--text-secondary)' }}>{selectedGeneration.prompt}</span>
              {selectedGeneration.seed !== null && selectedGeneration.seed !== undefined && (
                <span className="font-mono-telemetry text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Seed {selectedGeneration.seed}
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {!hideFilmstrip && (
      <div
        className="shrink-0 border-t px-4 py-2.5"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="mb-1.5 flex items-center justify-between text-[11px]">
          <span
            className="font-semibold tracking-wider uppercase"
            style={{ color: 'var(--text-muted)' }}
          >
            Recent Generations ({visibleGenerations.length})
          </span>
          <span className="font-mono-telemetry uppercase" style={{ color: 'var(--text-muted)' }}>
            Filter: {galleryFilter}
          </span>
        </div>

        {visibleGenerations.length === 0 ? (
          <p className="py-2 text-xs" style={{ color: 'var(--text-muted)' }}>
            No generations match the current filter.
          </p>
        ) : (
          <div className="flex gap-2 overflow-x-auto pb-1">
            {visibleGenerations.map((gen) => {
              const active = selectedGeneration?.id === gen.id;
              return (
                <button
                  key={gen.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectGeneration(gen)}
                  className="flex w-36 shrink-0 flex-col gap-1 rounded-[var(--radius-sm)] border p-2 text-left transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                    borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
                  }}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className="font-mono-telemetry text-[10px] uppercase"
                      style={{ color: active ? 'var(--accent-link)' : 'var(--text-muted)' }}
                    >
                      {gen.lane}
                    </span>
                    <span
                      className="font-mono-telemetry truncate text-[10px]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {basename(gen.outputPath)}
                    </span>
                  </div>
                  <span
                    className="truncate text-[11px] font-medium"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {gen.prompt || 'Untitled'}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
      )}
    </div>
  );
}
