import { useCallback, useEffect, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { AgentPane } from './AgentPane';
import { CodeEditorPane } from './CodeEditorPane';
import { DiffReviewPane } from './DiffReviewPane';
import { QuickOpenModal } from './QuickOpenModal';
import { TerminalPane } from './TerminalPane';

type CenterPaneView = 'editor' | 'diff';

export function CodeView() {
  const activeTab = useAppStore((s) => s.activeTab);
  const activeWorkspace = useAppStore((s) => s.activeWorkspace);
  const pendingDiff = useAppStore((s) => s.pendingDiff);
  const activeGitDiff = useAppStore((s) => s.activeGitDiff);
  const editorTargetLine = useAppStore((s) => s.editorTargetLine);
  const codeAgentPaneOpen = useAppStore((s) => s.codeAgentPaneOpen);
  const setCodeAgentPaneOpen = useAppStore((s) => s.setCodeAgentPaneOpen);
  const toggleCodeAgentPane = useAppStore((s) => s.toggleCodeAgentPane);
  const [centerView, setCenterView] = useState<CenterPaneView>('editor');
  const [focusAgentSignal, setFocusAgentSignal] = useState(0);
  const [quickOpenOpen, setQuickOpenOpen] = useState(false);

  const handleFocusAgent = useCallback(() => {
    setCodeAgentPaneOpen(true);
    setFocusAgentSignal((prev) => prev + 1);
  }, [setCodeAgentPaneOpen]);

  const handleOpenQuickOpen = useCallback(() => {
    if (!activeWorkspace) return;
    setQuickOpenOpen(true);
  }, [activeWorkspace]);

  // Close Quick Open when workspace is cleared or changed.
  useEffect(() => {
    setQuickOpenOpen(false);
  }, [activeWorkspace]);

  // Switch automatically to Diff Review when a proposed diff or Git file diff arrives.
  useEffect(() => {
    if (pendingDiff || activeGitDiff) {
      setCenterView('diff');
    } else {
      setCenterView('editor');
    }
  }, [pendingDiff, activeGitDiff]);

  // Switch back to Editor when jumping to a specific line from Outline or Search.
  useEffect(() => {
    if (editorTargetLine) {
      setCenterView('editor');
    }
  }, [editorTargetLine]);

  // Global Ctrl+L (focus Agent) and Ctrl+P (Quick Open file palette) shortcuts.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === 'l') {
        event.preventDefault();
        handleFocusAgent();
        return;
      }
      if (key === 'p' && activeTab === 'code' && activeWorkspace) {
        event.preventDefault();
        setQuickOpenOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeTab, activeWorkspace, handleFocusAgent]);

  return (
    <section
      id="panel-code"
      role="tabpanel"
      aria-labelledby="tab-code"
      data-testid="workspace-code"
      className="flex h-full min-h-0 w-full overflow-hidden"
    >
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {centerView === 'diff' && (
          <div
            className="flex h-9 shrink-0 items-center justify-between border-b px-2"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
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
                aria-selected={false}
                onClick={() => setCenterView('editor')}
                className="rounded-[4px] px-2 py-0.5 text-[11px] font-medium transition-colors"
                style={{ color: 'var(--text-secondary)' }}
              >
                Editor
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={true}
                onClick={() => setCenterView('diff')}
                className="flex items-center gap-1 rounded-[4px] px-2 py-0.5 text-[11px] font-medium transition-colors"
                style={{
                  backgroundColor: 'var(--accent-soft)',
                  color: 'var(--accent-link)',
                }}
              >
                <span>Diff Review</span>
                {pendingDiff && (
                  <span
                    className="font-mono-telemetry rounded px-1 text-[10px]"
                    style={{
                      backgroundColor: 'var(--accent)',
                      color: 'var(--accent-fg)',
                    }}
                  >
                    {pendingDiff.hunks.length}
                  </span>
                )}
              </button>
            </div>

            <button
              type="button"
              onClick={toggleCodeAgentPane}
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
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-hidden">
          {centerView === 'diff' ? (
            <DiffReviewPane />
          ) : (
            <CodeEditorPane
              centerView={centerView}
              onSelectCenterView={setCenterView}
              pendingDiffHunkCount={pendingDiff?.hunks.length ?? 0}
              codeAgentPaneOpen={codeAgentPaneOpen}
              onToggleAgentPane={toggleCodeAgentPane}
              onFocusAgent={handleFocusAgent}
              onOpenQuickOpen={handleOpenQuickOpen}
            />
          )}
        </div>

        <TerminalPane />
      </div>

      {codeAgentPaneOpen && (
        <div
          data-testid="code-agent-sidebar"
          className="w-[300px] min-w-[300px] max-w-[44%] shrink-0 overflow-hidden border-l"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <button className="return-editor" onClick={toggleCodeAgentPane}>Back to editor</button>
          <AgentPane focusSignal={focusAgentSignal} />
        </div>
      )}

      {quickOpenOpen && <QuickOpenModal onClose={() => setQuickOpenOpen(false)} />}
    </section>
  );
}
