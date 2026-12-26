import { useCallback, useEffect, useRef, useState } from 'react';
const kilnLogo = '/prism.svg';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { javascript } from '@codemirror/lang-javascript';
import { rust } from '@codemirror/lang-rust';
import { python } from '@codemirror/lang-python';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { invokeCommand } from '../../lib/ipc';
import { normalizeRelPath, useAppStore } from '../../store/useAppStore';

function languageExtensionForPath(filePath: string): Extension {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) {
    return javascript({ jsx: true, typescript: true });
  }
  if (
    lower.endsWith('.js') ||
    lower.endsWith('.jsx') ||
    lower.endsWith('.mjs') ||
    lower.endsWith('.cjs')
  ) {
    return javascript({ jsx: true });
  }
  if (lower.endsWith('.rs')) return rust();
  if (lower.endsWith('.py')) return python();
  if (lower.endsWith('.json')) return json();
  if (lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.kilnrules')) {
    return markdown();
  }
  if (lower.endsWith('.css')) return css();
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return html();
  return [];
}

function languageLabelForPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return 'TypeScript';
  if (
    lower.endsWith('.js') ||
    lower.endsWith('.jsx') ||
    lower.endsWith('.mjs') ||
    lower.endsWith('.cjs')
  ) {
    return 'JavaScript';
  }
  if (lower.endsWith('.rs')) return 'Rust';
  if (lower.endsWith('.py')) return 'Python';
  if (lower.endsWith('.json')) return 'JSON';
  if (lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.kilnrules')) {
    return 'Markdown';
  }
  if (lower.endsWith('.css')) return 'CSS';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'HTML';
  return 'Plain Text';
}

interface CursorPositionState {
  line: number;
  col: number;
  selected: number;
}

function computeCursorPosition(state: EditorState): CursorPositionState {
  const main = state.selection.main;
  const lineObj = state.doc.lineAt(main.head);
  return {
    line: lineObj.number,
    col: main.head - lineObj.from + 1,
    selected: Math.abs(main.to - main.from),
  };
}

const kilnLightHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword], color: 'var(--accent-link)', fontWeight: '600' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: '#1B5E3A' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: '#626B82', fontStyle: 'italic' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: '#7C3A9A' },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.definition(tags.variableName)],
    color: '#1D4E89',
  },
  { tag: [tags.typeName, tags.className, tags.tagName, tags.attributeName], color: '#8C4A08' },
  { tag: [tags.operator, tags.punctuation], color: '#5E5850' },
  { tag: tags.invalid, color: '#B42318', textDecoration: 'underline' },
]);

const kilnDarkHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword], color: 'var(--accent-link)', fontWeight: '600' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: '#7EE787' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: '#939CB2', fontStyle: 'italic' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: '#D2A8FF' },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.definition(tags.variableName)],
    color: '#79C0FF',
  },
  { tag: [tags.typeName, tags.className, tags.tagName, tags.attributeName], color: '#E3B341' },
  { tag: [tags.operator, tags.punctuation], color: '#C5BEB2' },
  { tag: tags.invalid, color: '#FFA198', textDecoration: 'underline' },
]);

function createKilnThemeBundle(isDark: boolean): Extension {
  return [
    createKilnTheme(isDark),
    syntaxHighlighting(isDark ? kilnDarkHighlightStyle : kilnLightHighlightStyle),
  ];
}

function createKilnTheme(isDark: boolean): Extension {
  return EditorView.theme(
    {
      '&': {
        backgroundColor: 'var(--bg-canvas)',
        color: 'var(--text-primary)',
        fontFamily: 'var(--font-mono)',
        fontSize: '13px',
        height: '100%',
      },
      '.cm-scroller': {
        fontFamily: 'var(--font-mono)',
        lineHeight: '1.6',
      },
      '.cm-content': {
        caretColor: 'var(--accent)',
        padding: '10px 0',
      },
      '.cm-cursor, .cm-dropCursor': {
        borderLeftColor: 'var(--accent)',
      },
      '.cm-gutters': {
        backgroundColor: 'var(--bg-surface)',
        color: 'var(--text-muted)',
        borderRight: '1px solid var(--border-subtle)',
      },
      '.cm-activeLine': {
        backgroundColor: 'var(--accent-soft)',
      },
      '.cm-activeLineGutter': {
        backgroundColor: 'var(--bg-surface-hover)',
        color: 'var(--text-primary)',
      },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: 'var(--accent-soft)',
      },
      '&.cm-focused': {
        outline: 'none',
      },
    },
    { dark: isDark },
  );
}

export interface CodeEditorPaneProps {
  centerView?: 'editor' | 'diff';
  onSelectCenterView?: (view: 'editor' | 'diff') => void;
  pendingDiffHunkCount?: number;
  codeAgentPaneOpen?: boolean;
  onToggleAgentPane?: () => void;
  onFocusAgent?: () => void;
  onOpenQuickOpen?: () => void;
}

export function CodeEditorPane({
  centerView = 'editor',
  onSelectCenterView,
  pendingDiffHunkCount = 0,
  codeAgentPaneOpen = true,
  onToggleAgentPane,
  onFocusAgent,
  onOpenQuickOpen,
}: CodeEditorPaneProps = {}) {
  const activeWorkspace = useAppStore((s) => s.activeWorkspace);
  const openFiles = useAppStore((s) => s.openFiles);
  const activeFilePath = useAppStore((s) => s.activeFilePath);
  const setActiveFilePath = useAppStore((s) => s.setActiveFilePath);
  const updateFileContent = useAppStore((s) => s.updateFileContent);
  const markFileSaved = useAppStore((s) => s.markFileSaved);
  const closeFile = useAppStore((s) => s.closeFile);
  const attachFileToAgent = useAppStore((s) => s.attachFileToAgent);
  const editorTargetLine = useAppStore((s) => s.editorTargetLine);
  const theme = useAppStore((s) => s.theme);

  const activeFile = openFiles.find((f) => f.path === activeFilePath) ?? null;

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [cursorPos, setCursorPos] = useState<CursorPositionState>({ line: 1, col: 1, selected: 0 });
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findMatchInfo, setFindMatchInfo] = useState<{ current: number; total: number }>({
    current: 0,
    total: 0,
  });

  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeCompartmentRef = useRef(new Compartment());
  const activePathRef = useRef<string | null>(activeFilePath);
  const loadedPathRef = useRef<string | null>(null);
  const saveActiveRef = useRef<() => void>(() => {});
  const openFindRef = useRef<() => void>(() => {});

  activePathRef.current = activeFilePath;

  const handleSaveActive = useCallback(async () => {
    const state = useAppStore.getState();
    const current = state.openFiles.find((f) => f.path === state.activeFilePath);
    if (!current || !state.activeWorkspace) return;

    setSaving(true);
    setSaveError(null);
    try {
      await invokeCommand<void>('write_workspace_file', {
        workspaceRoot: state.activeWorkspace,
        path: current.path,
        content: current.content,
      });
      markFileSaved(current.path, current.content);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, [markFileSaved]);

  saveActiveRef.current = () => {
    void handleSaveActive();
  };

  const handleOpenFind = useCallback(() => {
    setFindOpen(true);
    setTimeout(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    }, 0);
  }, []);

  openFindRef.current = handleOpenFind;

  const findInEditor = useCallback((query: string, direction: 1 | -1 = 1, keepCurrent = false) => {
    const view = viewRef.current;
    if (!view || !query) {
      setFindMatchInfo({ current: 0, total: 0 });
      return;
    }
    const text = view.state.doc.toString();
    const textLower = text.toLowerCase();
    const queryLower = query.toLowerCase();
    const matches: number[] = [];
    let pos = 0;
    while (pos <= textLower.length - queryLower.length) {
      const idx = textLower.indexOf(queryLower, pos);
      if (idx === -1) break;
      matches.push(idx);
      pos = idx + Math.max(1, queryLower.length);
    }
    if (matches.length === 0) {
      setFindMatchInfo({ current: 0, total: 0 });
      return;
    }

    const head = view.state.selection.main.head;
    const from = view.state.selection.main.from;
    let targetIdx = 0;
    if (keepCurrent) {
      const found = matches.findIndex((m) => m >= from);
      targetIdx = found >= 0 ? found : 0;
    } else if (direction === 1) {
      const found = matches.findIndex((m) => m >= head);
      targetIdx = found >= 0 ? found : 0;
    } else {
      let found = -1;
      for (let i = matches.length - 1; i >= 0; i--) {
        if (matches[i] < from) {
          found = i;
          break;
        }
      }
      targetIdx = found >= 0 ? found : matches.length - 1;
    }

    const start = matches[targetIdx];
    const end = start + query.length;
    view.dispatch({
      selection: { anchor: start, head: end },
      effects: EditorView.scrollIntoView(start, { y: 'center' }),
    });
    setFindMatchInfo({ current: targetIdx + 1, total: matches.length });
  }, []);

  const buildEditorState = useCallback(
    (doc: string, filePath: string, isDark: boolean) =>
      EditorState.create({
        doc,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          history(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          themeCompartmentRef.current.of(createKilnThemeBundle(isDark)),
          languageExtensionForPath(filePath),
          keymap.of([
            {
              key: 'Mod-s',
              run: () => {
                saveActiveRef.current();
                return true;
              },
            },
            {
              key: 'Mod-f',
              run: () => {
                openFindRef.current();
                return true;
              },
            },
            indentWithTab,
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && activePathRef.current) {
              updateFileContent(activePathRef.current, update.state.doc.toString());
            }
            if (update.selectionSet || update.docChanged) {
              const next = computeCursorPosition(update.state);
              setCursorPos((prev) =>
                prev.line === next.line && prev.col === next.col && prev.selected === next.selected
                  ? prev
                  : next,
              );
            }
          }),
        ],
      }),
    [updateFileContent],
  );

  useEffect(() => {
    return () => {
      if (viewRef.current) {
        viewRef.current.destroy();
        viewRef.current = null;
        loadedPathRef.current = null;
      }
    };
  }, []);

  // Reconfigure theme and syntax palette when Light/Dark changes.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartmentRef.current.reconfigure(createKilnThemeBundle(theme === 'dark')),
    });
  }, [theme]);

  // Mount editor, reset EditorState on tab switch (prevents cross-file undo), or sync external buffer updates.
  useEffect(() => {
    const host = editorHostRef.current;
    if (!host || !activeFile) {
      if (viewRef.current) {
        viewRef.current.destroy();
        viewRef.current = null;
        loadedPathRef.current = null;
      }
      return;
    }

    if (!viewRef.current) {
      const nextState = buildEditorState(activeFile.content, activeFile.path, theme === 'dark');
      viewRef.current = new EditorView({
        state: nextState,
        parent: host,
      });
      loadedPathRef.current = activeFile.path;
      setCursorPos(computeCursorPosition(nextState));
      return;
    }

    if (loadedPathRef.current !== activeFile.path) {
      const nextState = buildEditorState(activeFile.content, activeFile.path, theme === 'dark');
      viewRef.current.setState(nextState);
      loadedPathRef.current = activeFile.path;
      setCursorPos(computeCursorPosition(nextState));
      setFindMatchInfo({ current: 0, total: 0 });
      return;
    }

    const currentDoc = viewRef.current.state.doc.toString();
    if (currentDoc !== activeFile.content) {
      viewRef.current.dispatch({
        changes: { from: 0, to: currentDoc.length, insert: activeFile.content },
      });
    }
  }, [activeFile?.path, activeFile?.content, buildEditorState, theme]);

  // Jump cursor and scroll editor when Outline or Search targets a line in the active file.
  useEffect(() => {
    if (!editorTargetLine || !activeFile) return;
    if (normalizeRelPath(activeFile.path) !== normalizeRelPath(editorTargetLine.path)) return;
    const view = viewRef.current;
    if (!view) return;
    const clampedLine = Math.min(Math.max(1, editorTargetLine.line), view.state.doc.lines);
    const lineInfo = view.state.doc.line(clampedLine);
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: 'center' }),
    });
    view.focus();
  }, [editorTargetLine, activeFile?.path]);

  if (openFiles.length === 0) {
    return (
      <section
        data-testid="code-editor-pane"
        className="relative flex h-full flex-col items-center justify-center p-8 text-center"
        style={{ backgroundColor: 'var(--bg-canvas)' }}
      >
        {(onToggleAgentPane || (onSelectCenterView && pendingDiffHunkCount > 0)) && (
          <div className="absolute right-2.5 top-2 flex items-center gap-1.5">
            {onSelectCenterView && pendingDiffHunkCount > 0 && (
              <button
                type="button"
                onClick={() => onSelectCenterView('diff')}
                className="flex items-center gap-1.5 rounded-[var(--radius-sm)] border px-2 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <span>Diff Review</span>
                <span
                  className="font-mono-telemetry rounded px-1 py-0.2 text-[10px]"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    color: 'var(--accent)',
                  }}
                >
                  {pendingDiffHunkCount}
                </span>
              </button>
            )}
            {onToggleAgentPane && (
              <button
                type="button"
                onClick={onToggleAgentPane}
                aria-expanded={codeAgentPaneOpen}
                aria-label={codeAgentPaneOpen ? 'Hide Agent sidebar' : 'Show Agent sidebar'}
                title={codeAgentPaneOpen ? 'Hide Agent sidebar' : 'Show Agent sidebar'}
                className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] border transition-colors hover:bg-[var(--bg-surface-hover)]"
                style={{
                  backgroundColor: codeAgentPaneOpen ? 'var(--accent-soft)' : 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: codeAgentPaneOpen ? 'var(--accent-link)' : 'var(--text-secondary)',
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
                  <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
                  <path d="M10 2.5V13.5" />
                </svg>
              </button>
            )}
          </div>
        )}

        <div className="flex flex-col items-center gap-3">
          <img
            src={kilnLogo}
            alt="Kiln IDE"
            width={44}
            height={44}
            className="h-11 w-11 rounded-[var(--radius-md)] opacity-80"
          />
          <h2
            className="text-base font-semibold tracking-tight"
            style={{ color: 'var(--text-primary)' }}
          >
            Kiln IDE
          </h2>
          <div className="mt-1 flex flex-col items-center gap-1">
            <button
              type="button"
              onClick={() => onFocusAgent?.()}
              className="flex items-center gap-2 rounded-[var(--radius-sm)] px-3 py-1.5 text-xs transition-colors hover:bg-[var(--bg-surface)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              <span>Code with Agent</span>
              <span className="flex items-center gap-1">
                <kbd
                  className="font-mono-telemetry rounded border px-1.5 py-0.5 text-[10px]"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  Ctrl
                </kbd>
                <span style={{ color: 'var(--text-muted)' }}>+</span>
                <kbd
                  className="font-mono-telemetry rounded border px-1.5 py-0.5 text-[10px]"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  L
                </kbd>
              </span>
            </button>
            <button
              type="button"
              disabled={!activeWorkspace}
              onClick={() => onOpenQuickOpen?.()}
              className="flex items-center gap-2 rounded-[var(--radius-sm)] px-3 py-1.5 text-xs transition-colors hover:bg-[var(--bg-surface)] disabled:opacity-50"
              style={{ color: 'var(--text-secondary)' }}
            >
              <span>Quick Open File</span>
              <span className="flex items-center gap-1">
                <kbd
                  className="font-mono-telemetry rounded border px-1.5 py-0.5 text-[10px]"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  Ctrl
                </kbd>
                <span style={{ color: 'var(--text-muted)' }}>+</span>
                <kbd
                  className="font-mono-telemetry rounded border px-1.5 py-0.5 text-[10px]"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  P
                </kbd>
              </span>
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      data-testid="code-editor-pane"
      className="flex h-full min-h-0 flex-col"
      style={{ backgroundColor: 'var(--bg-canvas)' }}
      onKeyDown={(e) => {
        if (e.defaultPrevented) return;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          void handleSaveActive();
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
          e.preventDefault();
          handleOpenFind();
        }
      }}
    >
      <div
        className="flex h-9 shrink-0 items-center justify-between gap-2 border-b px-1.5"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div
          role="tablist"
          aria-label="Open files"
          className="flex h-full min-w-0 flex-1 items-center overflow-x-auto"
        >
          {openFiles.map((file) => {
            const isActive = file.path === activeFilePath;
            return (
              <div
                key={file.path}
                className="flex h-full shrink-0 items-center border-r"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: isActive ? 'var(--bg-canvas)' : 'transparent',
                  borderBottom: isActive ? '2px solid var(--accent)' : '2px solid transparent',
                }}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => {
                    setSaveError(null);
                    setActiveFilePath(file.path);
                  }}
                  className="flex h-full items-center gap-1.5 px-2.5 text-xs font-medium"
                  style={{
                    color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                  }}
                >
                  {file.isDirty && (
                    <span
                      data-testid={`dirty-dot-${file.path}`}
                      title="Unsaved changes"
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: 'var(--accent)' }}
                    />
                  )}
                  <span>{file.name}</span>
                </button>
                <button
                  type="button"
                  aria-label={`Close ${file.name}`}
                  onClick={() => closeFile(file.path)}
                  className="mr-1 rounded px-1 py-0.5 text-[11px] transition-colors hover:bg-[var(--bg-surface-hover)]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  x
                </button>
              </div>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {onSelectCenterView && (
            <div
              role="tablist"
              aria-label="IDE pane view"
              className="flex items-center rounded-[var(--radius-sm)] border p-0.5"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={centerView === 'editor'}
                onClick={() => onSelectCenterView('editor')}
                className="rounded-[4px] px-2 py-0.5 text-[11px] font-medium transition-colors"
                style={{
                  backgroundColor: centerView === 'editor' ? 'var(--accent-soft)' : 'transparent',
                  color: centerView === 'editor' ? 'var(--accent-link)' : 'var(--text-secondary)',
                }}
              >
                Editor
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={centerView === 'diff'}
                onClick={() => onSelectCenterView('diff')}
                className="flex items-center gap-1 rounded-[4px] px-2 py-0.5 text-[11px] font-medium transition-colors"
                style={{
                  backgroundColor: centerView === 'diff' ? 'var(--accent-soft)' : 'transparent',
                  color: centerView === 'diff' ? 'var(--accent-link)' : 'var(--text-secondary)',
                }}
              >
                <span>Diff Review</span>
                {pendingDiffHunkCount > 0 && (
                  <span
                    className="font-mono-telemetry rounded px-1 text-[10px]"
                    style={{
                      backgroundColor: 'var(--accent)',
                      color: 'var(--accent-fg)',
                    }}
                  >
                    {pendingDiffHunkCount}
                  </span>
                )}
              </button>
            </div>
          )}

          {activeFile && (
            <button
              type="button"
              disabled={!activeFile.isDirty || !activeWorkspace || saving}
              onClick={() => void handleSaveActive()}
              className="rounded-[var(--radius-sm)] px-2 py-0.5 text-[11px] font-semibold transition-colors disabled:opacity-50"
              style={{
                backgroundColor: activeFile.isDirty ? 'var(--accent)' : 'var(--bg-canvas)',
                color: activeFile.isDirty ? 'var(--accent-fg)' : 'var(--text-secondary)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              {saving ? 'Saving...' : 'Save'}
            </button>
          )}

          {onToggleAgentPane && (
            <button
              type="button"
              onClick={onToggleAgentPane}
              aria-expanded={codeAgentPaneOpen}
              aria-label={codeAgentPaneOpen ? 'Hide Agent sidebar' : 'Show Agent sidebar'}
              title={codeAgentPaneOpen ? 'Hide Agent sidebar' : 'Show Agent sidebar'}
              className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] border transition-colors hover:bg-[var(--bg-surface-hover)]"
              style={{
                backgroundColor: codeAgentPaneOpen ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: codeAgentPaneOpen ? 'var(--accent-link)' : 'var(--text-secondary)',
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
                <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
                <path d="M10 2.5V13.5" />
              </svg>
            </button>
          )}
        </div>
      </div>

      {activeFile && (
        <div
          data-testid="editor-breadcrumbs"
          className="flex items-center justify-between gap-2 border-b px-3 py-1 text-[11px]"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <nav
            aria-label="File breadcrumb"
            className="font-mono-telemetry flex min-w-0 flex-1 items-center gap-1 overflow-x-auto whitespace-nowrap"
          >
            {activeFile.path.split('/').map((segment, index, arr) => {
              const isLast = index === arr.length - 1;
              return (
                <span key={`${segment}-${index}`} className="flex items-center gap-1">
                  {index > 0 && (
                    <span style={{ color: 'var(--text-muted)' }} aria-hidden="true">
                      /
                    </span>
                  )}
                  <span
                    style={{
                      color: isLast ? 'var(--text-primary)' : 'var(--text-muted)',
                      fontWeight: isLast ? 600 : 400,
                    }}
                  >
                    {segment}
                  </span>
                </span>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={() => attachFileToAgent(activeFile.path)}
            className="shrink-0 rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--accent-link)',
            }}
            title={`Attach ${activeFile.path} to Agent prompt`}
          >
            @Ask Agent
          </button>
        </div>
      )}

      {saveError && (
        <div
          role="alert"
          className="border-b px-3 py-1.5 text-xs"
          style={{
            backgroundColor: 'var(--diff-del-bg)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--diff-del-text)',
          }}
        >
          {saveError}
        </div>
      )}

      {findOpen && activeFile && (
        <div
          data-testid="editor-find-bar"
          className="flex shrink-0 items-center gap-1.5 border-b px-3 py-1 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <input
            ref={findInputRef}
            type="text"
            value={findQuery}
            aria-label="Find in file"
            placeholder="Find in file..."
            onChange={(e) => {
              const next = e.target.value;
              setFindQuery(next);
              findInEditor(next, 1, true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setFindOpen(false);
                viewRef.current?.focus();
              } else if (e.key === 'Enter') {
                e.preventDefault();
                findInEditor(findQuery, e.shiftKey ? -1 : 1, false);
              }
            }}
            className="font-mono-telemetry min-w-0 flex-1 max-w-xs rounded-[var(--radius-sm)] border px-2 py-0.5 text-xs outline-none"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
          <span
            className="font-mono-telemetry text-[11px]"
            style={{ color: 'var(--text-muted)' }}
          >
            {findQuery
              ? findMatchInfo.total > 0
                ? `${findMatchInfo.current}/${findMatchInfo.total}`
                : 'No results'
              : ''}
          </span>
          <button
            type="button"
            aria-label="Previous match"
            onClick={() => findInEditor(findQuery, -1, false)}
            className="rounded px-1.5 py-0.5 text-[11px] hover:bg-[var(--bg-surface-hover)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            Prev
          </button>
          <button
            type="button"
            aria-label="Next match"
            onClick={() => findInEditor(findQuery, 1, false)}
            className="rounded px-1.5 py-0.5 text-[11px] hover:bg-[var(--bg-surface-hover)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            Next
          </button>
          <button
            type="button"
            aria-label="Close find bar"
            onClick={() => {
              setFindOpen(false);
              viewRef.current?.focus();
            }}
            className="rounded px-1.5 py-0.5 text-[11px] hover:bg-[var(--bg-surface-hover)]"
            style={{ color: 'var(--text-muted)' }}
          >
            x
          </button>
        </div>
      )}

      <div ref={editorHostRef} className="min-h-0 flex-1 overflow-auto" />

      {activeFile && (
        <div
          data-testid="editor-status-bar"
          className="font-mono-telemetry flex h-6 shrink-0 items-center justify-between gap-3 border-t px-3 text-[11px]"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-muted)',
          }}
        >
          <div className="flex items-center gap-2">
            <span>
              Ln {cursorPos.line}, Col {cursorPos.col}
            </span>
            {cursorPos.selected > 0 && <span>({cursorPos.selected} selected)</span>}
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleOpenFind}
              className="rounded px-1 py-0.5 transition-colors hover:bg-[var(--bg-surface-hover)]"
              style={{ color: 'var(--text-secondary)' }}
              title="Find in current file (Ctrl+F)"
            >
              Ctrl+F Find
            </button>
            <span>Spaces: 2</span>
            <span>UTF-8</span>
            <span style={{ color: 'var(--text-primary)' }}>
              {languageLabelForPath(activeFile.path)}
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
