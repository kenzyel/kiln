import { useEffect, useMemo, useState } from 'react';
import { invokeCommand } from '../../lib/ipc';
import { normalizeRelPath, useAppStore } from '../../store/useAppStore';
import type { DiffHunk } from '../../types/kiln';

export function DiffReviewPane() {
  const activeWorkspace = useAppStore((s) => s.activeWorkspace);
  const openFiles = useAppStore((s) => s.openFiles);
  const pendingDiff = useAppStore((s) => s.pendingDiff);
  const setPendingDiff = useAppStore((s) => s.setPendingDiff);
  const activeGitDiff = useAppStore((s) => s.activeGitDiff);
  const setActiveGitDiff = useAppStore((s) => s.setActiveGitDiff);
  const markFileSaved = useAppStore((s) => s.markFileSaved);
  const discardFileChanges = useAppStore((s) => s.discardFileChanges);
  const markPermissionResolved = useAppStore((s) => s.markPermissionResolved);

  const [selectedHunkIds, setSelectedHunkIds] = useState<Set<number>>(new Set());
  const [showDirtyConflict, setShowDirtyConflict] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (pendingDiff) {
      setSelectedHunkIds(new Set(pendingDiff.hunks.map((h) => h.id)));
      setShowDirtyConflict(false);
      setError(null);
    } else {
      setSelectedHunkIds(new Set());
      setShowDirtyConflict(false);
      setError(null);
    }
  }, [pendingDiff]);

  const matchingOpenFile = useMemo(() => {
    if (!pendingDiff) return null;
    const targetPath = normalizeRelPath(pendingDiff.filePath);
    return openFiles.find((f) => normalizeRelPath(f.path) === targetPath) ?? null;
  }, [openFiles, pendingDiff]);

  if (activeGitDiff) {
    const diffLines = activeGitDiff.diff.length > 0 ? activeGitDiff.diff.split(/\r?\n/) : [];
    return (
      <section
        data-testid="diff-review-pane"
        className="flex h-full min-h-0 flex-col"
        style={{ backgroundColor: 'var(--bg-canvas)' }}
      >
        <header
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="min-w-0">
            <h2
              className="text-xs font-semibold tracking-wider uppercase"
              style={{ color: 'var(--text-secondary)' }}
            >
              Git Diff
            </h2>
            <p className="font-mono-telemetry truncate text-xs" style={{ color: 'var(--text-primary)' }}>
              {activeGitDiff.path}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActiveGitDiff(null)}
              className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              Close Diff
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {activeGitDiff.diff.trim().length === 0 ? (
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              No Git diff available for this file (it may be untracked or unchanged).
            </p>
          ) : (
            <div
              data-testid="git-diff-content"
              className="font-mono-telemetry overflow-x-auto rounded-[var(--radius-md)] border text-xs leading-relaxed"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              {diffLines.map((line, idx) => {
                const isHeader =
                  line.startsWith('diff --git') ||
                  line.startsWith('index ') ||
                  line.startsWith('--- ') ||
                  line.startsWith('+++ ');
                const isHunk = line.startsWith('@@');
                const isAdd = !isHeader && line.startsWith('+');
                const isDel = !isHeader && line.startsWith('-');

                const bg = isHunk
                  ? 'var(--bg-surface)'
                  : isAdd
                    ? 'var(--diff-add-bg)'
                    : isDel
                      ? 'var(--diff-del-bg)'
                      : 'transparent';
                const fg = isHeader || isHunk
                  ? 'var(--text-muted)'
                  : isAdd
                    ? 'var(--diff-add-text)'
                    : isDel
                      ? 'var(--diff-del-text)'
                      : 'var(--text-primary)';

                return (
                  <div
                    key={idx}
                    className="whitespace-pre px-3 py-0.5"
                    style={{ backgroundColor: bg, color: fg }}
                  >
                    {line || ' '}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>
    );
  }

  if (!pendingDiff) {
    return (
      <section
        data-testid="diff-review-pane"
        className="flex h-full flex-col items-center justify-center p-6 text-center"
        style={{ backgroundColor: 'var(--bg-canvas)' }}
      >
        <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
          No pending diff
        </p>
        <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
          Proposed file edits will appear here for hunk-by-hunk review.
        </p>
      </section>
    );
  }

  const toggleHunk = (id: number) => {
    setSelectedHunkIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const executeApply = async () => {
    if (!activeWorkspace) {
      setError('No active workspace selected.');
      return;
    }

    const acceptedHunkIds = Array.from(selectedHunkIds).sort((a, b) => a - b);
    setApplying(true);
    setError(null);
    try {
      if (pendingDiff.permissionRequestId) {
        await invokeCommand<void>('resolve_permission', {
          requestId: pendingDiff.permissionRequestId,
          decision: { kind: 'approveHunks', hunkIds: acceptedHunkIds },
        });
        markPermissionResolved(pendingDiff.permissionRequestId, 'approved');
        if (matchingOpenFile) {
          try {
            const reloaded = await invokeCommand<string>('read_workspace_file', {
              workspaceRoot: activeWorkspace,
              path: pendingDiff.filePath,
            });
            markFileSaved(pendingDiff.filePath, reloaded);
          } catch {
            // Keep editor usable if immediate reload is unavailable.
          }
        }
      } else {
        const merged = await invokeCommand<string>('apply_file_hunks', {
          workspaceRoot: activeWorkspace,
          path: pendingDiff.filePath,
          original: pendingDiff.original,
          proposed: pendingDiff.proposed,
          acceptedHunkIds,
        });
        if (matchingOpenFile) {
          markFileSaved(pendingDiff.filePath, merged);
        }
      }
      setShowDirtyConflict(false);
      setPendingDiff(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setApplying(false);
    }
  };

  const handleApplySelected = () => {
    if (matchingOpenFile?.isDirty) {
      setShowDirtyConflict(true);
      return;
    }
    void executeApply();
  };

  const handleSaveManualEditsFirst = async () => {
    if (!activeWorkspace || !matchingOpenFile) return;
    setApplying(true);
    setError(null);
    try {
      await invokeCommand<void>('write_workspace_file', {
        workspaceRoot: activeWorkspace,
        path: matchingOpenFile.path,
        content: matchingOpenFile.content,
      });
      markFileSaved(matchingOpenFile.path, matchingOpenFile.content);

      const recomputed = await invokeCommand<DiffHunk[]>('compute_file_diff', {
        original: matchingOpenFile.content,
        proposed: pendingDiff.proposed,
      });
      setPendingDiff({
        ...pendingDiff,
        original: matchingOpenFile.content,
        hunks: recomputed,
      });
      setShowDirtyConflict(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setApplying(false);
    }
  };

  const handleDiscardAndApply = async () => {
    if (matchingOpenFile) {
      discardFileChanges(matchingOpenFile.path);
    }
    setShowDirtyConflict(false);
    await executeApply();
  };

  const selectedCount = selectedHunkIds.size;

  return (
    <section
      data-testid="diff-review-pane"
      className="flex h-full min-h-0 flex-col"
      style={{ backgroundColor: 'var(--bg-canvas)' }}
    >
      <header
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="min-w-0">
          <h2 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
            Diff Review
          </h2>
          <p className="font-mono-telemetry truncate text-xs" style={{ color: 'var(--text-primary)' }}>
            {pendingDiff.filePath} ({selectedCount} of {pendingDiff.hunks.length} hunks selected)
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSelectedHunkIds(new Set(pendingDiff.hunks.map((h) => h.id)))}
            className="rounded-[var(--radius-sm)] border px-2 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            Select All
          </button>
          <button
            type="button"
            onClick={() => setSelectedHunkIds(new Set())}
            className="rounded-[var(--radius-sm)] border px-2 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            Clear
          </button>
          <button
            type="button"
            onClick={() => setPendingDiff(null)}
            className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            Dismiss
          </button>
          <button
            type="button"
            disabled={applying || selectedCount === 0}
            onClick={handleApplySelected}
            className="rounded-[var(--radius-sm)] px-3 py-1 text-xs font-semibold transition-colors disabled:opacity-50"
            style={{
              backgroundColor: 'var(--accent)',
              color: 'var(--accent-fg)',
            }}
          >
            {applying ? 'Applying...' : 'Apply Selected'}
          </button>
        </div>
      </header>

      {showDirtyConflict && (
        <div
          role="alert"
          data-testid="dirty-buffer-conflict"
          className="flex flex-col gap-2 border-b px-4 py-3 text-xs"
          style={{
            backgroundColor: 'var(--diff-del-bg)',
            borderColor: 'var(--border-strong)',
            color: 'var(--diff-del-text)',
          }}
        >
          <p className="font-medium">
            This file has unsaved manual edits. Save or discard manual edits before applying the
            agent diff.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={applying}
              onClick={() => void handleSaveManualEditsFirst()}
              className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-semibold"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            >
              Save Manual Edits First
            </button>
            <button
              type="button"
              disabled={applying}
              onClick={() => void handleDiscardAndApply()}
              className="rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-semibold"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-fg)',
              }}
            >
              Discard Manual Edits & Apply
            </button>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="border-b px-4 py-2 text-xs"
          style={{
            backgroundColor: 'var(--diff-del-bg)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--diff-del-text)',
          }}
        >
          {error}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {pendingDiff.hunks.length === 0 ? (
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            No differences between the current file and the proposed change.
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            {pendingDiff.hunks.map((hunk) => {
              const checked = selectedHunkIds.has(hunk.id);
              const hunkLabel = `Include hunk ${hunk.id + 1}`;
              return (
                <article
                  key={hunk.id}
                  className="overflow-hidden rounded-[var(--radius-md)] border"
                  style={{
                    borderColor: checked ? 'var(--border-strong)' : 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-canvas)',
                  }}
                >
                  <div
                    className="flex items-center justify-between border-b px-3 py-1.5 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <label className="flex cursor-pointer items-center gap-2 font-medium">
                      <input
                        type="checkbox"
                        aria-label={hunkLabel}
                        checked={checked}
                        onChange={() => toggleHunk(hunk.id)}
                      />
                      <span style={{ color: 'var(--text-primary)' }}>Hunk {hunk.id + 1}</span>
                    </label>
                    <span
                      className="font-mono-telemetry text-[11px]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      @@ -{hunk.oldStart},{hunk.oldLen} +{hunk.newStart},{hunk.newLen} @@
                    </span>
                  </div>

                  <div className="font-mono-telemetry overflow-x-auto text-xs leading-relaxed">
                    {hunk.lines.map((line, idx) => {
                      const bg =
                        line.kind === 'add'
                          ? 'var(--diff-add-bg)'
                          : line.kind === 'del'
                            ? 'var(--diff-del-bg)'
                            : 'transparent';
                      const fg =
                        line.kind === 'add'
                          ? 'var(--diff-add-text)'
                          : line.kind === 'del'
                            ? 'var(--diff-del-text)'
                            : 'var(--text-primary)';
                      const marker = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';

                      return (
                        <div
                          key={`${hunk.id}-${idx}`}
                          className="grid grid-cols-[42px_42px_18px_1fr] px-2 py-0.5"
                          style={{ backgroundColor: bg, color: fg }}
                        >
                          <span
                            className="select-none pr-2 text-right text-[11px]"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {line.oldLine ?? ''}
                          </span>
                          <span
                            className="select-none pr-2 text-right text-[11px]"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {line.newLine ?? ''}
                          </span>
                          <span className="select-none font-semibold">{marker}</span>
                          <span className="whitespace-pre">{line.text}</span>
                        </div>
                      );
                    })}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
