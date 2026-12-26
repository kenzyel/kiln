import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invokeCommand } from '../../lib/ipc';
import { normalizeRelPath, useAppStore } from '../../store/useAppStore';
import type { FileTreeNode } from '../../types/kiln';

interface FlatWorkspaceFile {
  name: string;
  path: string;
  dir: string;
}

function flattenWorkspaceFiles(nodes: FileTreeNode[]): FlatWorkspaceFile[] {
  const result: FlatWorkspaceFile[] = [];

  const walk = (items: FileTreeNode[]) => {
    for (const node of items) {
      if (node.isDir) {
        if (node.children && node.children.length > 0) {
          walk(node.children);
        }
        continue;
      }
      const normalized = normalizeRelPath(node.path);
      const lastSlash = normalized.lastIndexOf('/');
      const dir = lastSlash >= 0 ? normalized.slice(0, lastSlash) : '';
      result.push({
        name: node.name || (lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized),
        path: normalized,
        dir,
      });
    }
  };

  walk(nodes);
  return result;
}

function scoreFileMatch(file: FlatWorkspaceFile, queryLower: string): number | null {
  if (!queryLower) return 0;
  const nameLower = file.name.toLowerCase();
  const pathLower = file.path.toLowerCase();

  if (nameLower === queryLower) return 0;
  if (nameLower.startsWith(queryLower)) return 1;
  const nameIdx = nameLower.indexOf(queryLower);
  if (nameIdx >= 0) return 10 + nameIdx;
  const pathIdx = pathLower.indexOf(queryLower);
  if (pathIdx >= 0) return 100 + pathIdx;

  // Fuzzy subsequence match across full relative path.
  let qi = 0;
  let gapPenalty = 0;
  let lastMatch = -1;
  for (let i = 0; i < pathLower.length && qi < queryLower.length; i++) {
    if (pathLower[i] === queryLower[qi]) {
      if (lastMatch >= 0) {
        gapPenalty += i - lastMatch - 1;
      }
      lastMatch = i;
      qi++;
    }
  }
  if (qi === queryLower.length) {
    return 500 + gapPenalty;
  }
  return null;
}

export interface QuickOpenModalProps {
  onClose: () => void;
}

export function QuickOpenModal({ onClose }: QuickOpenModalProps) {
  const activeWorkspace = useAppStore((s) => s.activeWorkspace);
  const workspaceFiles = useAppStore((s) => s.workspaceFiles);
  const openFile = useAppStore((s) => s.openFile);

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [openingPath, setOpeningPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);

  const allFiles = useMemo(() => flattenWorkspaceFiles(workspaceFiles), [workspaceFiles]);

  const filteredFiles = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) {
      return allFiles.slice(0, 60);
    }
    const scored: Array<{ file: FlatWorkspaceFile; score: number }> = [];
    for (const file of allFiles) {
      const score = scoreFileMatch(file, trimmed);
      if (score !== null) {
        scored.push({ file, score });
      }
    }
    scored.sort((a, b) => a.score - b.score || a.file.path.localeCompare(b.file.path));
    return scored.slice(0, 60).map((entry) => entry.file);
  }, [allFiles, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (selectedIndex >= filteredFiles.length && filteredFiles.length > 0) {
      setSelectedIndex(filteredFiles.length - 1);
    }
  }, [filteredFiles.length, selectedIndex]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleOpenItem = useCallback(
    async (file: FlatWorkspaceFile) => {
      if (!activeWorkspace || openingPath) return;
      setOpeningPath(file.path);
      setError(null);
      try {
        const content = await invokeCommand<string>('read_workspace_file', {
          workspaceRoot: activeWorkspace,
          path: file.path,
        });
        openFile({
          path: file.path,
          name: file.name,
          content: typeof content === 'string' ? content : '',
        });
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setOpeningPath(null);
      }
    },
    [activeWorkspace, onClose, openFile, openingPath],
  );

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (filteredFiles.length > 0) {
        setSelectedIndex((prev) => (prev + 1) % filteredFiles.length);
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (filteredFiles.length > 0) {
        setSelectedIndex((prev) => (prev - 1 + filteredFiles.length) % filteredFiles.length);
      }
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const target = filteredFiles[selectedIndex];
      if (target) {
        void handleOpenItem(target);
      }
    }
  };

  return (
    <div
      data-testid="quick-open-backdrop"
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 px-4 pt-16"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Quick Open file"
        data-testid="quick-open-modal"
        className="w-full max-w-xl overflow-hidden rounded-[var(--radius-md)] border shadow-xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div
          className="flex items-center gap-2 border-b px-3 py-2"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            className="h-3.5 w-3.5 shrink-0"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            style={{ color: 'var(--text-muted)' }}
          >
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5L14 14" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Type a file name to open... (Esc to close)"
            aria-label="Quick Open file filter"
            className="font-mono-telemetry min-w-0 flex-1 bg-transparent text-xs outline-none"
            style={{ color: 'var(--text-primary)' }}
          />
          <kbd
            className="font-mono-telemetry shrink-0 rounded border px-1.5 py-0.5 text-[10px]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
          >
            Esc
          </kbd>
        </div>

        {error && (
          <div
            role="alert"
            className="border-b px-3 py-1.5 text-[11px]"
            style={{
              backgroundColor: 'var(--diff-del-bg)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--diff-del-text)',
            }}
          >
            {error}
          </div>
        )}

        <div className="max-h-72 overflow-y-auto py-1">
          {filteredFiles.length === 0 ? (
            <div
              className="px-3 py-6 text-center text-xs"
              style={{ color: 'var(--text-muted)' }}
            >
              No matching files in workspace.
            </div>
          ) : (
            <ul role="listbox" aria-label="Matching workspace files">
              {filteredFiles.map((file, index) => {
                const isSelected = index === selectedIndex;
                return (
                  <li key={file.path} role="option" aria-selected={isSelected}>
                    <button
                      type="button"
                      disabled={openingPath === file.path}
                      onMouseEnter={() => setSelectedIndex(index)}
                      onClick={() => void handleOpenItem(file)}
                      className="flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-xs transition-colors"
                      style={{
                        backgroundColor: isSelected ? 'var(--accent-soft)' : 'transparent',
                        color: isSelected ? 'var(--accent-link)' : 'var(--text-primary)',
                      }}
                    >
                      <span className="truncate font-medium">{file.name}</span>
                      {file.dir && (
                        <span
                          className="font-mono-telemetry truncate text-[11px]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {file.dir}
                        </span>
                      )}
                    </button>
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
