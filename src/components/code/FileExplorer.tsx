import { useCallback, useEffect, useMemo, useState } from 'react';
import { invokeCommand, isTauriRuntime } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import type {
  FileTreeNode,
  GitCommitEntry,
  WorkspaceGitStatus,
  WorkspaceSearchHit,
} from '../../types/kiln';
import { GithubSkillsModal } from '../settings/GithubSkillsModal';

type ExplorerTab = 'files' | 'search' | 'git';

const DEFAULT_KILNRULES_TEMPLATE = `# Kiln workspace rules
# Add coding conventions, architecture notes, and commands for local coding agents.
`;

function fileNameFromPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = normalized.split('/');
  return parts[parts.length - 1] || filePath;
}

function gitStatusBadgeStyle(status: string): { backgroundColor: string; color: string } {
  const code = status.trim();
  if (code === 'D' || code.includes('D')) {
    return { backgroundColor: 'var(--diff-del-bg)', color: 'var(--diff-del-text)' };
  }
  if (code === 'A' || code === '??') {
    return { backgroundColor: 'var(--diff-add-bg)', color: 'var(--diff-add-text)' };
  }
  return { backgroundColor: 'var(--accent-soft)', color: 'var(--accent-link)' };
}

function fileIconColor(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return '#3B82F6';
  if (lower.endsWith('.json')) return '#D97706';
  if (lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.kilnrules')) {
    return '#64748B';
  }
  if (lower.endsWith('.html') || lower.endsWith('.htm') || lower.endsWith('.css')) {
    return 'var(--accent)';
  }
  if (lower.endsWith('.rs')) return '#EA580C';
  return 'var(--text-muted)';
}

function FileTypeIcon({ name, isDir, isExpanded }: { name: string; isDir: boolean; isExpanded?: boolean }) {
  if (isDir) {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 16 16"
        className="h-3.5 w-3.5 shrink-0"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        style={{ color: isExpanded ? 'var(--accent)' : 'var(--text-secondary)' }}
      >
        {isExpanded ? (
          <path
            d="M2 4.5C2 3.95 2.45 3.5 3 3.5H6.2L7.5 5H13C13.55 5 14 5.45 14 6V11.5C14 12.05 13.55 12.5 13 12.5H3C2.45 12.5 2 12.05 2 11.5V4.5Z"
            strokeLinejoin="round"
          />
        ) : (
          <path
            d="M2 4.5C2 3.95 2.45 3.5 3 3.5H6.2L7.5 5H13C13.55 5 14 5.45 14 6V11.5C14 12.05 13.55 12.5 13 12.5H3C2.45 12.5 2 12.05 2 11.5V4.5Z"
            strokeLinejoin="round"
          />
        )}
      </svg>
    );
  }

  const color = fileIconColor(name);
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="h-3.5 w-3.5 shrink-0"
      fill="none"
      stroke={color}
      strokeWidth="1.4"
    >
      <path
        d="M4 2.5H9.5L12.5 5.5V13.5H4V2.5Z"
        strokeLinejoin="round"
      />
      <path d="M9.5 2.5V5.5H12.5" strokeLinejoin="round" />
    </svg>
  );
}

function ChevronIcon({ expanded }: { expanded: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 12 12"
      className={`h-3 w-3 shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      style={{ color: 'var(--text-muted)' }}
    >
      <path d="M4.25 2.5L7.75 6L4.25 9.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function parentDirOf(relPath: string): string {
  const normalized = relPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(0, idx) : '';
}

function ancestorDirsOf(relPath: string): string[] {
  const parts = relPath.replace(/\\/g, '/').split('/').filter(Boolean);
  const dirs: string[] = [];
  for (let i = 0; i < parts.length - 1; i++) {
    dirs.push(parts.slice(0, i + 1).join('/'));
  }
  return dirs;
}

export interface DocumentSymbol {
  name: string;
  kind: 'fn' | 'class' | 'type' | 'heading';
  line: number;
}

export function extractDocumentSymbols(content: string, filename: string): DocumentSymbol[] {
  const symbols: DocumentSymbol[] = [];
  if (!content) return symbols;

  const lower = filename.toLowerCase();
  const isMarkdown =
    lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.kilnrules');
  const isRust = lower.endsWith('.rs');
  const isPython = lower.endsWith('.py');

  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    if (symbols.length >= 60) break;
    const line = lines[i];
    const lineNumber = i + 1;

    if (isMarkdown) {
      const mdMatch = /^(#{1,3})\s+(.+?)\s*#*$/.exec(line);
      if (mdMatch) {
        symbols.push({ name: mdMatch[2].trim(), kind: 'heading', line: lineNumber });
      }
      continue;
    }

    if (isRust) {
      const fnMatch =
        /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
          line,
        );
      if (fnMatch) {
        symbols.push({ name: fnMatch[1], kind: 'fn', line: lineNumber });
        continue;
      }
      const typeMatch =
        /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (typeMatch) {
        symbols.push({ name: typeMatch[1], kind: 'type', line: lineNumber });
        continue;
      }
      const implMatch =
        /^\s*(?:unsafe\s+)?impl(?:<[^>]*>)?\s+(?:[A-Za-z_][A-Za-z0-9_:<>]*\s+for\s+)?([A-Za-z_][A-Za-z0-9_]*)/.exec(
          line,
        );
      if (implMatch) {
        symbols.push({ name: `impl ${implMatch[1]}`, kind: 'class', line: lineNumber });
      }
      continue;
    }

    if (isPython) {
      const defMatch = /^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (defMatch) {
        symbols.push({ name: defMatch[1], kind: 'fn', line: lineNumber });
        continue;
      }
      const classMatch = /^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (classMatch) {
        symbols.push({ name: classMatch[1], kind: 'class', line: lineNumber });
      }
      continue;
    }

    // TypeScript / JavaScript and general fallback
    const fnMatch =
      /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(
        line,
      );
    if (fnMatch) {
      symbols.push({ name: fnMatch[1], kind: 'fn', line: lineNumber });
      continue;
    }
    const classMatch =
      /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(
        line,
      );
    if (classMatch) {
      symbols.push({ name: classMatch[1], kind: 'class', line: lineNumber });
      continue;
    }
    const typeMatch =
      /^\s*(?:export\s+)?(?:interface|type)\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(line);
    if (typeMatch) {
      symbols.push({ name: typeMatch[1], kind: 'type', line: lineNumber });
      continue;
    }
    const exportConstMatch = /^\s*export\s+const\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(line);
    if (exportConstMatch) {
      symbols.push({ name: exportConstMatch[1], kind: 'fn', line: lineNumber });
    }
  }

  return symbols;
}

function symbolKindBadge(kind: DocumentSymbol['kind']): { label: string; color: string } {
  switch (kind) {
    case 'fn':
      return { label: 'fn', color: '#3B82F6' };
    case 'class':
      return { label: 'cls', color: '#D97706' };
    case 'type':
      return { label: 'type', color: '#10B981' };
    case 'heading':
      return { label: '#', color: 'var(--accent)' };
  }
}

interface TreeBranchProps {
  nodes: FileTreeNode[];
  depth: number;
  expandedDirs: Record<string, boolean>;
  activeFilePath: string | null;
  renamingPath: string | null;
  renameValue: string;
  confirmDeletePath: string | null;
  onToggleDir: (path: string) => void;
  onOpenFile: (node: FileTreeNode) => void;
  onStartRename: (node: FileTreeNode) => void;
  onRenameValueChange: (value: string) => void;
  onCommitRename: (node: FileTreeNode) => void;
  onCancelRename: () => void;
  onRequestDelete: (path: string) => void;
  onConfirmDelete: (node: FileTreeNode) => void;
  onCancelDelete: () => void;
}

function TreeBranch({
  nodes,
  depth,
  expandedDirs,
  activeFilePath,
  renamingPath,
  renameValue,
  confirmDeletePath,
  onToggleDir,
  onOpenFile,
  onStartRename,
  onRenameValueChange,
  onCommitRename,
  onCancelRename,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}: TreeBranchProps) {
  return (
    <ul className="flex flex-col" role={depth === 0 ? 'tree' : 'group'}>
      {nodes.map((node) => {
        const isExpanded = Boolean(expandedDirs[node.path]);
        const isActive = !node.isDir && activeFilePath === node.path;
        const isRenaming = renamingPath === node.path;
        const isConfirmingDelete = confirmDeletePath === node.path;

        return (
          <li key={node.path} role="treeitem" aria-expanded={node.isDir ? isExpanded : undefined}>
            {isRenaming ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  onCommitRename(node);
                }}
                className="flex items-center gap-1 rounded-[4px] px-1.5 py-0.5"
                style={{ paddingLeft: `${depth * 12 + 6}px` }}
              >
                <FileTypeIcon name={renameValue || node.name} isDir={node.isDir} isExpanded={isExpanded} />
                <input
                  type="text"
                  autoFocus
                  value={renameValue}
                  aria-label={`New name for ${node.name}`}
                  onChange={(e) => onRenameValueChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      onCancelRename();
                    }
                  }}
                  className="font-mono-telemetry min-w-0 flex-1 rounded border px-1 py-0.5 text-[11px]"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--accent)',
                    color: 'var(--text-primary)',
                  }}
                />
              </form>
            ) : isConfirmingDelete ? (
              <div
                className="flex items-center justify-between gap-1 rounded-[4px] px-1.5 py-0.5 text-[11px]"
                style={{
                  paddingLeft: `${depth * 12 + 6}px`,
                  backgroundColor: 'var(--diff-del-bg)',
                  color: 'var(--diff-del-text)',
                }}
              >
                <span className="min-w-0 flex-1 truncate font-medium">Delete {node.name}?</span>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    aria-label={`Confirm delete ${node.name}`}
                    onClick={() => onConfirmDelete(node)}
                    className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                    style={{
                      backgroundColor: 'var(--diff-del-text)',
                      color: 'var(--bg-canvas)',
                    }}
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    aria-label={`Cancel delete ${node.name}`}
                    onClick={onCancelDelete}
                    className="rounded border px-1.5 py-0.5 text-[10px] font-medium"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div
                className="group flex w-full items-center rounded-[4px] pr-1 transition-colors hover:bg-[var(--bg-surface-hover)]"
                style={{
                  backgroundColor: isActive ? 'var(--accent-soft)' : undefined,
                }}
              >
                <button
                  type="button"
                  onClick={() => (node.isDir ? onToggleDir(node.path) : onOpenFile(node))}
                  className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 pr-1 text-left text-xs"
                  style={{
                    paddingLeft: `${depth * 12 + 6}px`,
                    color: isActive ? 'var(--accent-link)' : 'var(--text-primary)',
                    fontWeight: isActive ? 600 : 400,
                  }}
                  title={node.path}
                >
                  {node.isDir ? (
                    <ChevronIcon expanded={isExpanded} />
                  ) : (
                    <span className="w-3 shrink-0" aria-hidden="true" />
                  )}
                  <FileTypeIcon name={node.name} isDir={node.isDir} isExpanded={isExpanded} />
                  <span className="truncate">{node.name}</span>
                </button>
                <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                  <button
                    type="button"
                    aria-label={`Rename ${node.name}`}
                    title={`Rename ${node.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onStartRename(node);
                    }}
                    className="flex h-5 w-5 items-center justify-center rounded transition-colors hover:bg-[var(--bg-canvas)]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 16 16"
                      className="h-3 w-3"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.4"
                    >
                      <path d="M11.5 2.5L13.5 4.5L5.5 12.5H3.5V10.5L11.5 2.5Z" strokeLinejoin="round" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${node.name}`}
                    title={`Delete ${node.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRequestDelete(node.path);
                    }}
                    className="flex h-5 w-5 items-center justify-center rounded transition-colors hover:bg-[var(--diff-del-bg)] hover:text-[var(--diff-del-text)]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 16 16"
                      className="h-3 w-3"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.4"
                    >
                      <path d="M3 4.5H13" strokeLinecap="round" />
                      <path d="M6 4.5V3H10V4.5" strokeLinejoin="round" />
                      <path d="M4.5 4.5L5.2 13H10.8L11.5 4.5" strokeLinejoin="round" />
                    </svg>
                  </button>
                </div>
              </div>
            )}

            {node.isDir && isExpanded && node.children && node.children.length > 0 && (
              <TreeBranch
                nodes={node.children}
                depth={depth + 1}
                expandedDirs={expandedDirs}
                activeFilePath={activeFilePath}
                renamingPath={renamingPath}
                renameValue={renameValue}
                confirmDeletePath={confirmDeletePath}
                onToggleDir={onToggleDir}
                onOpenFile={onOpenFile}
                onStartRename={onStartRename}
                onRenameValueChange={onRenameValueChange}
                onCommitRename={onCommitRename}
                onCancelRename={onCancelRename}
                onRequestDelete={onRequestDelete}
                onConfirmDelete={onConfirmDelete}
                onCancelDelete={onCancelDelete}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function FileExplorer() {
  const activeWorkspace = useAppStore((s) => s.activeWorkspace);
  const setActiveWorkspace = useAppStore((s) => s.setActiveWorkspace);
  const setWorkspaceFiles = useAppStore((s) => s.setWorkspaceFiles);
  const activeFilePath = useAppStore((s) => s.activeFilePath);
  const openFiles = useAppStore((s) => s.openFiles);
  const openFile = useAppStore((s) => s.openFile);
  const renameOpenFile = useAppStore((s) => s.renameOpenFile);
  const closeFilesUnderPath = useAppStore((s) => s.closeFilesUnderPath);
  const jumpToEditorLine = useAppStore((s) => s.jumpToEditorLine);
  const setActiveGitDiff = useAppStore((s) => s.setActiveGitDiff);

  const [activityTab, setActivityTab] = useState<ExplorerTab>('files');
  const [skillsModalOpen, setSkillsModalOpen] = useState(false);
  const [workspaceInputOpen, setWorkspaceInputOpen] = useState(false);
  const [workspaceInput, setWorkspaceInput] = useState(activeWorkspace ?? '');
  const [tree, setTree] = useState<FileTreeNode[]>([]);
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [creatingKind, setCreatingKind] = useState<'file' | 'folder' | null>(null);
  const [createPathInput, setCreatePathInput] = useState('');
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);

  const [outlineOpen, setOutlineOpen] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [timelineEntries, setTimelineEntries] = useState<GitCommitEntry[]>([]);
  const [timelineLoading, setTimelineLoading] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<WorkspaceSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);

  const [gitStatus, setGitStatus] = useState<WorkspaceGitStatus | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  const [loadingDiffPath, setLoadingDiffPath] = useState<string | null>(null);

  const activeFile = useMemo(
    () => openFiles.find((f) => f.path === activeFilePath) ?? null,
    [openFiles, activeFilePath],
  );

  const outlineSymbols = useMemo(
    () => (activeFile ? extractDocumentSymbols(activeFile.content, activeFile.name) : []),
    [activeFile],
  );

  const loadTree = useCallback(async (root: string) => {
    const trimmed = root.trim();
    if (!trimmed) {
      setTree([]);
      setWorkspaceFiles([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const nodes = await invokeCommand<FileTreeNode[]>('list_workspace_tree', {
        workspaceRoot: trimmed,
      });
      const nextNodes = Array.isArray(nodes) ? nodes : [];
      setTree(nextNodes);
      setWorkspaceFiles(nextNodes);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setTree([]);
      setWorkspaceFiles([]);
    } finally {
      setLoading(false);
    }
  }, [setWorkspaceFiles]);

  const loadGitStatus = useCallback(async (root: string) => {
    const trimmed = root.trim();
    if (!trimmed) {
      setGitStatus(null);
      return;
    }
    setGitLoading(true);
    setError(null);
    try {
      const status = await invokeCommand<WorkspaceGitStatus>('workspace_git_status', {
        root: trimmed,
      });
      setGitStatus(status ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setGitStatus(null);
    } finally {
      setGitLoading(false);
    }
  }, []);

  useEffect(() => {
    setWorkspaceInput(activeWorkspace ?? '');
    setExpandedDirs({});
    setSearchHits([]);
    setHasSearched(false);
    setGitStatus(null);
    setCreatingKind(null);
    setCreatePathInput('');
    setRenamingPath(null);
    setConfirmDeletePath(null);
    setTimelineEntries([]);
    if (activeWorkspace && isTauriRuntime()) {
      void loadTree(activeWorkspace);
    }
  }, [activeWorkspace, loadTree]);

  useEffect(() => {
    if (activityTab === 'git' && activeWorkspace) {
      void loadGitStatus(activeWorkspace);
    }
  }, [activityTab, activeWorkspace, loadGitStatus]);

  useEffect(() => {
    if (!timelineOpen || !activeWorkspace || !activeFilePath || !isTauriRuntime()) {
      if (!activeFilePath) {
        setTimelineEntries([]);
      }
      return;
    }
    let cancelled = false;
    setTimelineLoading(true);
    invokeCommand<GitCommitEntry[]>('workspace_git_file_log', {
      root: activeWorkspace,
      relPath: activeFilePath,
    })
      .then((entries) => {
        if (!cancelled) {
          setTimelineEntries(Array.isArray(entries) ? entries : []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTimelineEntries([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setTimelineLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [timelineOpen, activeWorkspace, activeFilePath]);

  const groupedSearchHits = useMemo(() => {
    const groups = new Map<string, WorkspaceSearchHit[]>();
    for (const hit of searchHits) {
      const existing = groups.get(hit.path);
      if (existing) {
        existing.push(hit);
      } else {
        groups.set(hit.path, [hit]);
      }
    }
    return Array.from(groups.entries());
  }, [searchHits]);

  const handleOpenWorkspace = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = workspaceInput.trim();
    if (!trimmed) {
      setError('Enter a workspace directory path.');
      return;
    }
    setActiveWorkspace(trimmed);
    setWorkspaceInputOpen(false);
    void loadTree(trimmed);
    if (activityTab === 'git') {
      void loadGitStatus(trimmed);
    }
  };

  const handlePickWorkspaceFolder = async () => {
    if (!isTauriRuntime()) {
      setWorkspaceInputOpen((prev) => !prev);
      return;
    }
    setError(null);
    try {
      const selected = await invokeCommand<string | null>('pick_workspace_folder');
      const trimmed = typeof selected === 'string' ? selected.trim() : '';
      if (!trimmed) return;
      setActiveWorkspace(trimmed);
      setWorkspaceInput(trimmed);
      setWorkspaceInputOpen(false);
      void loadTree(trimmed);
      if (activityTab === 'git') {
        void loadGitStatus(trimmed);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setWorkspaceInputOpen(true);
    }
  };

  const handleCreateEntry = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeWorkspace || !creatingKind) return;
    const trimmed = createPathInput.trim();
    if (!trimmed) {
      setError(creatingKind === 'file' ? 'Enter a file path.' : 'Enter a folder path.');
      return;
    }
    setError(null);
    try {
      if (creatingKind === 'file') {
        const created = await invokeCommand<string>('create_workspace_file', {
          root: activeWorkspace,
          relPath: trimmed,
        });
        const finalPath = typeof created === 'string' && created.trim() ? created.trim() : trimmed;
        const ancestors = ancestorDirsOf(finalPath);
        if (ancestors.length > 0) {
          setExpandedDirs((prev) => {
            const next = { ...prev };
            for (const dir of ancestors) next[dir] = true;
            return next;
          });
        }
        setCreatingKind(null);
        setCreatePathInput('');
        await loadTree(activeWorkspace);
        openFile({
          path: finalPath,
          name: fileNameFromPath(finalPath),
          content: '',
        });
      } else {
        const created = await invokeCommand<string>('create_workspace_folder', {
          root: activeWorkspace,
          relPath: trimmed,
        });
        const finalPath = typeof created === 'string' && created.trim() ? created.trim() : trimmed;
        const dirsToExpand = [...ancestorDirsOf(finalPath), finalPath];
        setExpandedDirs((prev) => {
          const next = { ...prev };
          for (const dir of dirsToExpand) next[dir] = true;
          return next;
        });
        setCreatingKind(null);
        setCreatePathInput('');
        await loadTree(activeWorkspace);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStartRename = (node: FileTreeNode) => {
    setConfirmDeletePath(null);
    setCreatingKind(null);
    setRenamingPath(node.path);
    setRenameValue(node.name);
  };

  const handleCommitRename = async (node: FileTreeNode) => {
    if (!activeWorkspace) return;
    const trimmed = renameValue.trim();
    if (!trimmed || trimmed === node.name) {
      setRenamingPath(null);
      return;
    }
    const parent = parentDirOf(node.path);
    const nextRelPath = trimmed.includes('/') || !parent ? trimmed : `${parent}/${trimmed}`;
    setError(null);
    try {
      const renamed = await invokeCommand<string>('rename_workspace_entry', {
        root: activeWorkspace,
        oldRelPath: node.path,
        newRelPath: nextRelPath,
      });
      const finalPath =
        typeof renamed === 'string' && renamed.trim() ? renamed.trim() : nextRelPath;
      renameOpenFile(node.path, finalPath, fileNameFromPath(finalPath));
      setRenamingPath(null);
      setRenameValue('');
      await loadTree(activeWorkspace);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleConfirmDelete = async (node: FileTreeNode) => {
    if (!activeWorkspace) return;
    setError(null);
    try {
      await invokeCommand<void>('delete_workspace_entry', {
        root: activeWorkspace,
        relPath: node.path,
      });
      closeFilesUnderPath(node.path);
      setConfirmDeletePath(null);
      await loadTree(activeWorkspace);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleOpenGitDiff = async (relPath: string) => {
    if (!activeWorkspace) return;
    setLoadingDiffPath(relPath);
    setError(null);
    try {
      const diff = await invokeCommand<string>('workspace_git_file_diff', {
        root: activeWorkspace,
        relPath,
      });
      setActiveGitDiff({ path: relPath, diff: typeof diff === 'string' ? diff : '' });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingDiffPath(null);
    }
  };

  const handleToggleDir = (path: string) => {
    setExpandedDirs((prev) => ({ ...prev, [path]: !prev[path] }));
  };

  const handleOpenFilePath = async (relPath: string, displayName?: string, targetLine?: number) => {
    if (!activeWorkspace) return;
    setError(null);
    try {
      const content = await invokeCommand<string>('read_workspace_file', {
        workspaceRoot: activeWorkspace,
        path: relPath,
      });
      openFile({
        path: relPath,
        name: displayName ?? fileNameFromPath(relPath),
        content,
      });
      if (typeof targetLine === 'number' && targetLine > 0) {
        jumpToEditorLine(relPath, targetLine);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleOpenFile = async (node: FileTreeNode) => {
    await handleOpenFilePath(node.path, node.name);
  };

  const handleRunSearch = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeWorkspace) return;
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchHits([]);
      setHasSearched(false);
      return;
    }
    setSearching(true);
    setError(null);
    try {
      const hits = await invokeCommand<WorkspaceSearchHit[]>('workspace_search_text', {
        root: activeWorkspace,
        query: trimmed,
        maxResults: 150,
      });
      setSearchHits(Array.isArray(hits) ? hits : []);
      setHasSearched(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSearchHits([]);
    } finally {
      setSearching(false);
    }
  };

  const handleOpenKilnrules = async () => {
    if (!activeWorkspace) return;
    setError(null);
    try {
      const existing = await invokeCommand<string | null>('load_kilnrules_cmd', {
        workspaceRoot: activeWorkspace,
      });
      if (existing !== null) {
        openFile({ path: '.kilnrules', name: '.kilnrules', content: existing });
        return;
      }
      await invokeCommand<void>('write_workspace_file', {
        workspaceRoot: activeWorkspace,
        path: '.kilnrules',
        content: DEFAULT_KILNRULES_TEMPLATE,
      });
      openFile({
        path: '.kilnrules',
        name: fileNameFromPath('.kilnrules'),
        content: DEFAULT_KILNRULES_TEMPLATE,
      });
      void loadTree(activeWorkspace);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const panelTitle =
    activityTab === 'files'
      ? 'EXPLORER'
      : activityTab === 'search'
        ? 'SEARCH'
        : 'SOURCE CONTROL';

  const workspaceLabel = activeWorkspace ? fileNameFromPath(activeWorkspace) : null;

  return (
    <div className="flex h-full w-full min-w-0 overflow-hidden" data-testid="file-explorer">
      {/* Far-left 40px Vertical Activity Bar */}
      <nav
        aria-label="IDE activity bar"
        data-testid="ide-activity-bar"
        className="flex w-[40px] shrink-0 flex-col items-center gap-1 border-r py-2"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <button
          type="button"
          aria-label="Explorer"
          title="Explorer (Files)"
          aria-pressed={activityTab === 'files'}
          onClick={() => setActivityTab('files')}
          className="relative flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] transition-colors hover:bg-[var(--bg-surface-hover)]"
          style={{
            color: activityTab === 'files' ? 'var(--text-primary)' : 'var(--text-muted)',
            backgroundColor: activityTab === 'files' ? 'var(--accent-soft)' : 'transparent',
          }}
        >
          {activityTab === 'files' && (
            <span
              className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-r"
              style={{ backgroundColor: 'var(--accent)' }}
              aria-hidden="true"
            />
          )}
          <svg
            aria-hidden="true"
            viewBox="0 0 18 18"
            className="h-4 w-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <path d="M4.5 2.5H10.5L13.5 5.5V15.5H4.5V2.5Z" strokeLinejoin="round" />
            <path d="M10.5 2.5V5.5H13.5" strokeLinejoin="round" />
          </svg>
        </button>

        <button
          type="button"
          aria-label="Search"
          title="Search in workspace files"
          aria-pressed={activityTab === 'search'}
          onClick={() => setActivityTab('search')}
          className="relative flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] transition-colors hover:bg-[var(--bg-surface-hover)]"
          style={{
            color: activityTab === 'search' ? 'var(--text-primary)' : 'var(--text-muted)',
            backgroundColor: activityTab === 'search' ? 'var(--accent-soft)' : 'transparent',
          }}
        >
          {activityTab === 'search' && (
            <span
              className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-r"
              style={{ backgroundColor: 'var(--accent)' }}
              aria-hidden="true"
            />
          )}
          <svg
            aria-hidden="true"
            viewBox="0 0 18 18"
            className="h-4 w-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <circle cx="8" cy="8" r="4.5" />
            <path d="M11.5 11.5L15 15" strokeLinecap="round" />
          </svg>
        </button>

        <button
          type="button"
          aria-label="Source Control"
          title="Source Control (Git)"
          aria-pressed={activityTab === 'git'}
          onClick={() => setActivityTab('git')}
          className="relative flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] transition-colors hover:bg-[var(--bg-surface-hover)]"
          style={{
            color: activityTab === 'git' ? 'var(--text-primary)' : 'var(--text-muted)',
            backgroundColor: activityTab === 'git' ? 'var(--accent-soft)' : 'transparent',
          }}
        >
          {activityTab === 'git' && (
            <span
              className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-r"
              style={{ backgroundColor: 'var(--accent)' }}
              aria-hidden="true"
            />
          )}
          <svg
            aria-hidden="true"
            viewBox="0 0 18 18"
            className="h-4 w-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <circle cx="5.5" cy="4.5" r="1.75" />
            <circle cx="5.5" cy="13.5" r="1.75" />
            <circle cx="12.5" cy="7.5" r="1.75" />
            <path d="M5.5 6.25V11.75" strokeLinecap="round" />
            <path d="M12.5 9.25C12.5 11.5 10.5 13.5 7.25 13.5" strokeLinecap="round" />
          </svg>
        </button>

        <button
          type="button"
          aria-label="Extensions & Plugins"
          title="Extensions & Plugins"
          aria-pressed={skillsModalOpen}
          onClick={() => setSkillsModalOpen(true)}
          className="relative flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] transition-colors hover:bg-[var(--bg-surface-hover)]"
          style={{
            color: skillsModalOpen ? 'var(--text-primary)' : 'var(--text-muted)',
            backgroundColor: skillsModalOpen ? 'var(--accent-soft)' : 'transparent',
          }}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 18 18"
            className="h-4 w-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <rect x="2.5" y="2.5" width="5.5" height="5.5" rx="1" />
            <rect x="10" y="2.5" width="5.5" height="5.5" rx="1" />
            <rect x="2.5" y="10" width="5.5" height="5.5" rx="1" />
            <rect x="10" y="10" width="5.5" height="5.5" rx="1" />
          </svg>
        </button>
      </nav>

      {/* Right Explorer / Search / Source Control Panel */}
      <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        {/* Panel Header */}
        <div
          className="flex h-9 shrink-0 items-center justify-between gap-1 border-b px-2.5"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <h2
            className="truncate text-[11px] font-semibold tracking-wider uppercase"
            style={{ color: 'var(--text-secondary)' }}
          >
            {panelTitle}
          </h2>
          <div className="flex shrink-0 items-center gap-0.5">
            {activityTab === 'files' && activeWorkspace && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setRenamingPath(null);
                    setConfirmDeletePath(null);
                    setCreatingKind((prev) => (prev === 'file' ? null : 'file'));
                    setCreatePathInput('');
                  }}
                  title="New File"
                  aria-label="New File"
                  aria-pressed={creatingKind === 'file'}
                  className="flex h-6 w-6 items-center justify-center rounded transition-colors hover:bg-[var(--bg-surface-hover)]"
                  style={{
                    color: creatingKind === 'file' ? 'var(--accent-link)' : 'var(--text-muted)',
                    backgroundColor: creatingKind === 'file' ? 'var(--accent-soft)' : 'transparent',
                  }}
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 16 16"
                    className="h-3.5 w-3.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                  >
                    <path d="M4 2.5H9L12 5.5V13.5H4V2.5Z" strokeLinejoin="round" />
                    <path d="M9 2.5V5.5H12" strokeLinejoin="round" />
                    <path d="M8 7.5V11.5M6 9.5H10" strokeLinecap="round" />
                  </svg>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setRenamingPath(null);
                    setConfirmDeletePath(null);
                    setCreatingKind((prev) => (prev === 'folder' ? null : 'folder'));
                    setCreatePathInput('');
                  }}
                  title="New Folder"
                  aria-label="New Folder"
                  aria-pressed={creatingKind === 'folder'}
                  className="flex h-6 w-6 items-center justify-center rounded transition-colors hover:bg-[var(--bg-surface-hover)]"
                  style={{
                    color: creatingKind === 'folder' ? 'var(--accent-link)' : 'var(--text-muted)',
                    backgroundColor:
                      creatingKind === 'folder' ? 'var(--accent-soft)' : 'transparent',
                  }}
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 16 16"
                    className="h-3.5 w-3.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                  >
                    <path
                      d="M2 4.5C2 3.95 2.45 3.5 3 3.5H6.2L7.5 5H13C13.55 5 14 5.45 14 6V11.5C14 12.05 13.55 12.5 13 12.5H3C2.45 12.5 2 12.05 2 11.5V4.5Z"
                      strokeLinejoin="round"
                    />
                    <path d="M8 7V10.5M6.25 8.75H9.75" strokeLinecap="round" />
                  </svg>
                </button>
                <button
                  type="button"
                  onClick={() => void handleOpenKilnrules()}
                  title="Open or create .kilnrules"
                  aria-label="Open .kilnrules"
                  className="rounded px-1 py-0.5 text-[10px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  .rules
                </button>
              </>
            )}
            {activeWorkspace && (activityTab === 'files' || activityTab === 'git') && (
              <button
                type="button"
                onClick={() =>
                  activityTab === 'git'
                    ? void loadGitStatus(activeWorkspace)
                    : void loadTree(activeWorkspace)
                }
                title="Refresh Explorer"
                aria-label="Refresh workspace"
                className="flex h-6 w-6 items-center justify-center rounded transition-colors hover:bg-[var(--bg-surface-hover)]"
                style={{ color: 'var(--text-muted)' }}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 16 16"
                  className="h-3.5 w-3.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                >
                  <path
                    d="M13 8a5 5 0 1 1-1.4-3.5L13 6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path d="M13 3v3h-3" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}
            <button
              type="button"
              onClick={() => void handlePickWorkspaceFolder()}
              aria-label="Open workspace folder"
              title="Open Folder..."
              className="flex h-6 w-6 items-center justify-center rounded transition-colors hover:bg-[var(--bg-surface-hover)]"
              style={{
                color: workspaceInputOpen ? 'var(--accent-link)' : 'var(--text-muted)',
                backgroundColor: workspaceInputOpen ? 'var(--accent-soft)' : 'transparent',
              }}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 16 16"
                className="h-3.5 w-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              >
                <path
                  d="M2 4.5C2 3.95 2.45 3.5 3 3.5H6.2L7.5 5H13C13.55 5 14 5.45 14 6V11.5C14 12.05 13.55 12.5 13 12.5H3C2.45 12.5 2 12.05 2 11.5V4.5Z"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            <button
              type="button"
              onClick={() => setWorkspaceInputOpen((prev) => !prev)}
              aria-expanded={workspaceInputOpen}
              aria-label="Enter path manually"
              title="Enter path manually"
              className="flex h-6 w-6 items-center justify-center rounded transition-colors hover:bg-[var(--bg-surface-hover)]"
              style={{
                color: workspaceInputOpen ? 'var(--accent-link)' : 'var(--text-muted)',
                backgroundColor: workspaceInputOpen ? 'var(--accent-soft)' : 'transparent',
              }}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 16 16"
                className="h-3.5 w-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
              >
                <path d="M2.5 11.5L5.5 8.5L2.5 5.5" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M7.5 11.5H13.5" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </div>

        {/* Inline New File / New Folder Input */}
        {creatingKind && activeWorkspace && activityTab === 'files' && (
          <form
            onSubmit={(e) => void handleCreateEntry(e)}
            className="flex shrink-0 flex-col gap-1.5 border-b p-2"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <label
              htmlFor="kiln-create-entry-input"
              className="text-[10px] font-semibold tracking-wider uppercase"
              style={{ color: 'var(--text-muted)' }}
            >
              {creatingKind === 'file' ? 'New File' : 'New Folder'}
            </label>
            <div className="flex gap-1">
              <input
                id="kiln-create-entry-input"
                type="text"
                autoFocus
                value={createPathInput}
                onChange={(e) => setCreatePathInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setCreatingKind(null);
                    setCreatePathInput('');
                  }
                }}
                placeholder={creatingKind === 'file' ? 'path/to/file.ts' : 'path/to/folder'}
                className="font-mono-telemetry min-w-0 flex-1 rounded-[var(--radius-sm)] border px-2 py-1 text-[11px]"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
              <button
                type="submit"
                className="shrink-0 rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-semibold transition-colors"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                Create
              </button>
            </div>
          </form>
        )}

        {/* Collapsible Workspace Folder Path Input */}
        {workspaceInputOpen && (
          <form
            onSubmit={handleOpenWorkspace}
            className="flex shrink-0 flex-col gap-1.5 border-b p-2"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <label
              htmlFor="kiln-workspace-path"
              className="text-[10px] font-semibold tracking-wider uppercase"
              style={{ color: 'var(--text-muted)' }}
            >
              Workspace Folder
            </label>
            <div className="flex gap-1">
              <input
                id="kiln-workspace-path"
                type="text"
                value={workspaceInput}
                onChange={(e) => setWorkspaceInput(e.target.value)}
                placeholder="C:\path\to\project"
                className="font-mono-telemetry min-w-0 flex-1 rounded-[var(--radius-sm)] border px-2 py-1 text-[11px]"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
              <button
                type="submit"
                className="shrink-0 rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-semibold transition-colors"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                Open
              </button>
            </div>
          </form>
        )}

        {error && (
          <p
            role="alert"
            className="mx-2 mt-2 shrink-0 rounded-[var(--radius-sm)] px-2 py-1.5 text-[11px]"
            style={{
              backgroundColor: 'var(--diff-del-bg)',
              color: 'var(--diff-del-text)',
            }}
          >
            {error}
          </p>
        )}

        {/* Main Scrollable Content Area */}
        <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-2">
          {!activeWorkspace ? (
            <div className="flex flex-col gap-2 px-1.5">
              <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                No folder open. Open a local workspace to browse files, search text, or inspect Git status.
              </p>
              <button
                type="button"
                onClick={() => void handlePickWorkspaceFolder()}
                className="w-full rounded-[var(--radius-sm)] px-2.5 py-1.5 text-xs font-semibold transition-colors"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                Open Folder...
              </button>
              <button
                type="button"
                onClick={() => setWorkspaceInputOpen((prev) => !prev)}
                className="w-full rounded-[var(--radius-sm)] border px-2.5 py-1 text-[11px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                Enter path manually
              </button>
            </div>
          ) : activityTab === 'files' ? (
            <div className="flex flex-col gap-1">
              {workspaceLabel && (
                <div
                  className="flex items-center gap-1 px-1.5 pb-1 text-[10px] font-semibold tracking-wider uppercase"
                  style={{ color: 'var(--text-secondary)' }}
                  title={activeWorkspace}
                >
                  <span className="truncate">{workspaceLabel}</span>
                </div>
              )}

              {loading ? (
                <p className="px-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                  Loading workspace files...
                </p>
              ) : tree.length === 0 ? (
                <p className="px-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                  No visible files in this folder.
                </p>
              ) : (
                <TreeBranch
                  nodes={tree}
                  depth={0}
                  expandedDirs={expandedDirs}
                  activeFilePath={activeFilePath}
                  renamingPath={renamingPath}
                  renameValue={renameValue}
                  confirmDeletePath={confirmDeletePath}
                  onToggleDir={handleToggleDir}
                  onOpenFile={(node) => void handleOpenFile(node)}
                  onStartRename={handleStartRename}
                  onRenameValueChange={setRenameValue}
                  onCommitRename={(node) => void handleCommitRename(node)}
                  onCancelRename={() => {
                    setRenamingPath(null);
                    setRenameValue('');
                  }}
                  onRequestDelete={(path) => {
                    setRenamingPath(null);
                    setConfirmDeletePath(path);
                  }}
                  onConfirmDelete={(node) => void handleConfirmDelete(node)}
                  onCancelDelete={() => setConfirmDeletePath(null)}
                />
              )}
            </div>
          ) : activityTab === 'search' ? (
            <div className="flex flex-col gap-2 px-1" data-testid="workspace-search-panel">
              <form onSubmit={(e) => void handleRunSearch(e)} className="flex gap-1">
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  aria-label="Search in workspace files"
                  placeholder="Search in files..."
                  className="min-w-0 flex-1 rounded-[var(--radius-sm)] border px-2 py-1 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <button
                  type="submit"
                  disabled={searching || !searchQuery.trim()}
                  className="shrink-0 rounded-[var(--radius-sm)] px-2 py-1 text-xs font-semibold transition-colors disabled:opacity-50"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: 'var(--accent-fg)',
                  }}
                >
                  {searching ? '...' : 'Find'}
                </button>
              </form>

              {searching ? (
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Searching workspace...
                </p>
              ) : hasSearched && searchHits.length === 0 ? (
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  No matches found.
                </p>
              ) : groupedSearchHits.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  <p className="font-mono-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    {searchHits.length} {searchHits.length === 1 ? 'match' : 'matches'} in{' '}
                    {groupedSearchHits.length}{' '}
                    {groupedSearchHits.length === 1 ? 'file' : 'files'}
                  </p>
                  <ul className="flex flex-col gap-1.5">
                    {groupedSearchHits.map(([filePath, hits]) => (
                      <li
                        key={filePath}
                        className="flex flex-col gap-0.5 rounded-[var(--radius-sm)] border p-1.5"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => void handleOpenFilePath(filePath)}
                          className="truncate text-left text-[11px] font-semibold hover:underline"
                          style={{ color: 'var(--accent-link)' }}
                          title={filePath}
                        >
                          {filePath}
                        </button>
                        {hits.map((hit, idx) => (
                          <button
                            key={`${hit.path}:${hit.lineNumber}:${idx}`}
                            type="button"
                            onClick={() => void handleOpenFilePath(hit.path, undefined, hit.lineNumber)}
                            className="flex items-start gap-1.5 rounded px-1 py-0.5 text-left text-[11px] transition-colors hover:bg-[var(--bg-surface-hover)]"
                          >
                            <span
                              className="font-mono-telemetry shrink-0 text-[10px]"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              L{hit.lineNumber}
                            </span>
                            <span
                              className="font-mono-telemetry truncate"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {hit.lineText.trim()}
                            </span>
                          </button>
                        ))}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Enter a keyword and press Enter to search across workspace files.
                </p>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-2 px-1" data-testid="workspace-git-panel">
              <div className="flex items-center justify-between gap-1.5">
                {gitStatus?.isRepo ? (
                  <span
                    data-testid="git-branch-badge"
                    className="font-mono-telemetry truncate rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-semibold"
                    style={{
                      backgroundColor: 'var(--accent-soft)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--accent-link)',
                    }}
                  >
                    {gitStatus.branch || 'HEAD'}
                  </span>
                ) : (
                  <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    Changes
                  </span>
                )}
                {gitLoading && (
                  <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    Updating...
                  </span>
                )}
              </div>

              {gitLoading && !gitStatus ? (
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Checking Git status...
                </p>
              ) : !gitStatus || !gitStatus.isRepo ? (
                <div
                  className="rounded-[var(--radius-sm)] border p-2.5 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  Not a Git repository
                </div>
              ) : gitStatus.changes.length === 0 ? (
                <div
                  className="rounded-[var(--radius-sm)] border p-2.5 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--status-ok)',
                  }}
                >
                  Working tree clean
                </div>
              ) : (
                <ul className="flex flex-col gap-1">
                  {gitStatus.changes.map((change) => {
                    const isDeleted = change.status.trim() === 'D';
                    const badgeStyle = gitStatusBadgeStyle(change.status);
                    const isLoadingDiff = loadingDiffPath === change.path;
                    return (
                      <li
                        key={`${change.status}:${change.path}`}
                        className="flex items-center gap-1 rounded-[4px] pr-1 transition-colors hover:bg-[var(--bg-surface-hover)]"
                      >
                        <button
                          type="button"
                          disabled={isDeleted}
                          onClick={() => void handleOpenFilePath(change.path)}
                          className="flex min-w-0 flex-1 items-center justify-between gap-1.5 px-1.5 py-1 text-left text-xs disabled:cursor-not-allowed disabled:opacity-60"
                          style={{ color: 'var(--text-primary)' }}
                          title={change.path}
                        >
                          <span className="min-w-0 flex-1 truncate">{change.path}</span>
                          <span
                            className="font-mono-telemetry shrink-0 rounded px-1 py-0.5 text-[10px] font-semibold"
                            style={badgeStyle}
                          >
                            {change.status}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={isLoadingDiff}
                          onClick={() => void handleOpenGitDiff(change.path)}
                          title={`View Git diff for ${change.path}`}
                          className="shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors hover:bg-[var(--bg-canvas)] disabled:opacity-50"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          {isLoadingDiff ? '...' : 'Diff'}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>

        {/* Collapsible OUTLINE & TIMELINE footer bars pinned at bottom of Explorer */}
        {activityTab === 'files' && (
          <div
            className="mt-auto shrink-0 border-t"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
              <button
                type="button"
                aria-expanded={outlineOpen}
                onClick={() => setOutlineOpen((prev) => !prev)}
                className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-[10px] font-semibold tracking-wider uppercase transition-colors hover:bg-[var(--bg-surface-hover)]"
                style={{ color: 'var(--text-secondary)' }}
              >
                <ChevronIcon expanded={outlineOpen} />
                <span>OUTLINE</span>
              </button>
              {outlineOpen && (
                <div className="max-h-36 overflow-y-auto px-2 pb-2 text-[11px]" data-testid="outline-panel">
                  {!activeFile ? (
                    <p className="px-1" style={{ color: 'var(--text-muted)' }}>
                      Open a file to view its outline.
                    </p>
                  ) : outlineSymbols.length === 0 ? (
                    <p className="px-1" style={{ color: 'var(--text-muted)' }}>
                      No symbols found.
                    </p>
                  ) : (
                    <ul className="flex flex-col gap-0.5">
                      {outlineSymbols.map((sym, idx) => {
                        const badge = symbolKindBadge(sym.kind);
                        return (
                          <li key={`${sym.name}:${sym.line}:${idx}`}>
                            <button
                              type="button"
                              onClick={() => jumpToEditorLine(activeFile.path, sym.line)}
                              className="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left transition-colors hover:bg-[var(--bg-surface-hover)]"
                              title={`${sym.name} (line ${sym.line})`}
                            >
                              <span
                                className="font-mono-telemetry w-6 shrink-0 text-[9px] font-semibold uppercase"
                                style={{ color: badge.color }}
                              >
                                {badge.label}
                              </span>
                              <span
                                className="font-mono-telemetry min-w-0 flex-1 truncate"
                                style={{ color: 'var(--text-primary)' }}
                              >
                                {sym.name}
                              </span>
                              <span
                                className="font-mono-telemetry shrink-0 text-[10px]"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                L{sym.line}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </div>

            <div>
              <button
                type="button"
                aria-expanded={timelineOpen}
                onClick={() => setTimelineOpen((prev) => !prev)}
                className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-[10px] font-semibold tracking-wider uppercase transition-colors hover:bg-[var(--bg-surface-hover)]"
                style={{ color: 'var(--text-secondary)' }}
              >
                <ChevronIcon expanded={timelineOpen} />
                <span>TIMELINE</span>
              </button>
              {timelineOpen && (
                <div className="max-h-36 overflow-y-auto px-2 pb-2 text-[11px]" data-testid="timeline-panel">
                  {!activeFile ? (
                    <p className="px-1" style={{ color: 'var(--text-muted)' }}>
                      Open a file to view its timeline.
                    </p>
                  ) : timelineLoading ? (
                    <p className="px-1" style={{ color: 'var(--text-muted)' }}>
                      Loading Git history...
                    </p>
                  ) : timelineEntries.length === 0 ? (
                    <p className="px-1" style={{ color: 'var(--text-muted)' }}>
                      No Git history for this file.
                    </p>
                  ) : (
                    <ul className="flex flex-col gap-1">
                      {timelineEntries.map((entry) => (
                        <li
                          key={entry.hash}
                          className="flex flex-col gap-0.5 rounded px-1 py-0.5"
                          style={{ backgroundColor: 'var(--bg-canvas)' }}
                        >
                          <span
                            className="truncate text-[11px] font-medium"
                            style={{ color: 'var(--text-primary)' }}
                            title={entry.message}
                          >
                            {entry.message}
                          </span>
                          <div className="flex items-center justify-between gap-2 text-[10px]">
                            <span
                              className="font-mono-telemetry"
                              style={{ color: 'var(--accent-link)' }}
                            >
                              {entry.hash}
                            </span>
                            <span className="truncate" style={{ color: 'var(--text-muted)' }}>
                              {entry.relativeTime}
                            </span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <GithubSkillsModal
        isOpen={skillsModalOpen}
        onClose={() => setSkillsModalOpen(false)}
      />
    </div>
  );
}
