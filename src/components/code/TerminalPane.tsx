import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ITheme, Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { invokeCommand, isTauriRuntime, listenEvent } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';

type TerminalTab = 'problems' | 'output' | 'shell' | 'agent';

interface PtyOutputPayload {
  sessionId: string;
  data: string;
}

interface AgentOutputPayload {
  line: string;
}

export interface TerminalPaneProps {
  workspacePath?: string | null;
  agentLines?: string[];
  onClearAgentOutput?: () => void;
  defaultCollapsed?: boolean;
}

const KILN_LIGHT_XTERM_THEME: ITheme = {
  background: '#F4F6FB',
  foreground: '#191C30',
  cursor: '#7464DA',
  cursorAccent: '#F4F6FB',
  selectionBackground: 'rgba(116, 100, 218, 0.22)',
  black: '#191C30',
  red: '#B42318',
  green: '#1E7E4C',
  yellow: '#B4690E',
  blue: '#1D4E89',
  magenta: '#7C3A9A',
  cyan: '#1B6B72',
  white: '#EFECE4',
  brightBlack: '#756E65',
  brightRed: '#7464DA',
  brightGreen: '#268C58',
  brightYellow: '#C57B1B',
  brightBlue: '#2A63A8',
  brightMagenta: '#944CB5',
  brightCyan: '#23828A',
  brightWhite: '#FFFFFF',
};

const KILN_DARK_XTERM_THEME: ITheme = {
  background: '#0E1016',
  foreground: '#F4F5FC',
  cursor: '#9481FF',
  cursorAccent: '#0E1016',
  selectionBackground: 'rgba(148, 129, 255, 0.28)',
  black: '#211F1C',
  red: '#F85149',
  green: '#3FB950',
  yellow: '#D29922',
  blue: '#79C0FF',
  magenta: '#D2A8FF',
  cyan: '#56D4DD',
  white: '#F4F5FC',
  brightBlack: '#8C857A',
  brightRed: '#FFA198',
  brightGreen: '#7EE787',
  brightYellow: '#E3B341',
  brightBlue: '#A5D6FF',
  brightMagenta: '#E2C5FF',
  brightCyan: '#7CE8EF',
  brightWhite: '#FFFFFF',
};

function canMountXterm(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return false;
  }
  if (typeof window.matchMedia !== 'function') {
    return false;
  }
  return true;
}

export function TerminalPane({
  workspacePath,
  agentLines,
  onClearAgentOutput,
  defaultCollapsed = false,
}: TerminalPaneProps) {
  const storeWorkspace = useAppStore((s) => s.activeWorkspace);
  const theme = useAppStore((s) => s.theme);
  const telemetry = useAppStore((s) => s.telemetry);
  const activeModel = useAppStore((s) => s.activeModel);
  const openFiles = useAppStore((s) => s.openFiles);
  const effectiveWorkspace = workspacePath !== undefined ? workspacePath : storeWorkspace;

  const [activeTab, setActiveTab] = useState<TerminalTab>('shell');
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [maximized, setMaximized] = useState(false);
  const [shellError, setShellError] = useState<string | null>(null);
  const [restartCounter, setRestartCounter] = useState(0);
  const [streamedLines, setStreamedLines] = useState<string[]>([]);

  const dirtyFiles = useMemo(() => openFiles.filter((f) => f.isDirty), [openFiles]);
  const outputLines = useMemo(() => {
    const lines: string[] = [];
    lines.push(`[workspace] ${effectiveWorkspace ?? 'No workspace open'}`);
    lines.push(`[engine] Status: ${telemetry.engineStatus} | GPU: ${telemetry.gpuName}`);
    if (telemetry.vramTotalMb > 0) {
      lines.push(
        `[hardware] VRAM: ${(telemetry.vramUsedMb / 1024).toFixed(1)} GB / ${(telemetry.vramTotalMb / 1024).toFixed(1)} GB`,
      );
    }
    if (activeModel) {
      lines.push(`[model] Active: ${activeModel.name} (${activeModel.local ? 'Local' : 'API'})`);
    }
    lines.push(`[privacy] Offline mode: ${telemetry.offlineMode ? 'Enabled' : 'Disabled'}`);
    return lines;
  }, [activeModel, effectiveWorkspace, telemetry]);

  const terminalHostRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const agentLogEndRef = useRef<HTMLDivElement | null>(null);

  const combinedAgentLines = useMemo(
    () => [...(agentLines ?? []), ...streamedLines],
    [agentLines, streamedLines],
  );

  // Subscribe to streamed agent command output events from Tauri.
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;

    void listenEvent<AgentOutputPayload>('agent-command-output', (payload) => {
      if (!active || typeof payload?.line !== 'string') return;
      setStreamedLines((prev) => [...prev, payload.line]);
    }).then((fn) => {
      if (active) {
        unlisten = fn;
      } else {
        fn();
      }
    });

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, []);

  // Sync xterm theme when Light/Dark changes without restarting the shell.
  useEffect(() => {
    const term = terminalRef.current;
    if (!term) return;
    term.options.theme = theme === 'dark' ? KILN_DARK_XTERM_THEME : KILN_LIGHT_XTERM_THEME;
  }, [theme]);

  // Mount xterm.js, wire ResizeObserver, and manage PTY lifecycle per workspace/restart.
  useEffect(() => {
    const host = terminalHostRef.current;
    if (!host) {
      return;
    }

    let cancelled = false;
    let unlistenOutput: (() => void) | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let term: Terminal | null = null;
    let fitAddon: FitAddon | null = null;
    const pendingOutput = new Map<string, string[]>();
    const MAX_PENDING_CHUNKS = 200;

    const killActiveSession = () => {
      const sid = sessionIdRef.current;
      sessionIdRef.current = null;
      if (sid && isTauriRuntime()) {
        void invokeCommand<void>('pty_kill', { sessionId: sid }).catch(() => {
          // Session may have already exited.
        });
      }
    };

    const startTerminalAndPty = async () => {
      setShellError(null);

      if (canMountXterm()) {
        try {
          const [{ Terminal: XtermCtor }, { FitAddon: FitAddonCtor }] = await Promise.all([
            import('@xterm/xterm'),
            import('@xterm/addon-fit'),
          ]);
          if (cancelled) return;

          term = new XtermCtor({
            fontFamily: '"JetBrains Mono", "Cascadia Mono", Consolas, monospace',
            fontSize: 12,
            lineHeight: 1.4,
            cursorBlink: true,
            convertEol: false,
            theme: theme === 'dark' ? KILN_DARK_XTERM_THEME : KILN_LIGHT_XTERM_THEME,
          });
          fitAddon = new FitAddonCtor();
          term.loadAddon(fitAddon);
          term.open(host);
          try {
            fitAddon.fit();
          } catch {
            // Host may be hidden on initial mount if collapsed or Agent Output tab is active.
          }
          terminalRef.current = term;
          fitAddonRef.current = fitAddon;

          term.onData((data) => {
            const sid = sessionIdRef.current;
            if (!sid || !isTauriRuntime()) return;
            void invokeCommand<void>('pty_write', { sessionId: sid, data }).catch((err) => {
              setShellError(err instanceof Error ? err.message : String(err));
            });
          });

          if (typeof ResizeObserver !== 'undefined') {
            resizeObserver = new ResizeObserver(() => {
              if (!terminalRef.current || !fitAddonRef.current) return;
              try {
                fitAddonRef.current.fit();
                const sid = sessionIdRef.current;
                if (sid && isTauriRuntime()) {
                  void invokeCommand<void>('pty_resize', {
                    sessionId: sid,
                    cols: terminalRef.current.cols,
                    rows: terminalRef.current.rows,
                  }).catch(() => {});
                }
              } catch {
                // Ignore fit errors while container has zero dimensions.
              }
            });
            resizeObserver.observe(host);
          }
        } catch {
          term = null;
          fitAddon = null;
        }
      }

      if (cancelled || !isTauriRuntime() || !effectiveWorkspace) {
        return;
      }

      const unlisten = await listenEvent<PtyOutputPayload>('pty-output', (payload) => {
        if (cancelled) return;
        const activeSid = sessionIdRef.current;
        if (activeSid === null) {
          // Buffer early chunks emitted by the PTY reader before pty_spawn resolves.
          const queue = pendingOutput.get(payload.sessionId);
          if (queue) {
            if (queue.length < MAX_PENDING_CHUNKS) {
              queue.push(payload.data);
            }
          } else if (pendingOutput.size < 8) {
            pendingOutput.set(payload.sessionId, [payload.data]);
          }
          return;
        }
        if (payload.sessionId === activeSid) {
          terminalRef.current?.write(payload.data);
        }
      });

      if (cancelled) {
        unlisten();
        pendingOutput.clear();
        return;
      }
      unlistenOutput = unlisten;

      const cols = terminalRef.current?.cols || 80;
      const rows = terminalRef.current?.rows || 14;

      try {
        const sid = await invokeCommand<string>('pty_spawn', {
          cwd: effectiveWorkspace,
          cols,
          rows,
        });
        if (cancelled) {
          pendingOutput.clear();
          void invokeCommand<void>('pty_kill', { sessionId: sid }).catch(() => {});
          return;
        }
        sessionIdRef.current = sid;
        const buffered = pendingOutput.get(sid);
        if (buffered && buffered.length > 0) {
          for (const chunk of buffered) {
            terminalRef.current?.write(chunk);
          }
        }
        pendingOutput.clear();
      } catch (err) {
        pendingOutput.clear();
        if (!cancelled) {
          setShellError(err instanceof Error ? err.message : String(err));
        }
      }
    };

    void startTerminalAndPty();

    return () => {
      cancelled = true;
      pendingOutput.clear();
      if (resizeObserver) resizeObserver.disconnect();
      if (unlistenOutput) unlistenOutput();
      killActiveSession();
      if (term) {
        try {
          term.dispose();
        } catch {
          // Ignore dispose errors in headless environments.
        }
      }
      terminalRef.current = null;
      fitAddonRef.current = null;
    };
    // Theme updates are handled by the dedicated theme effect without restarting the PTY.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveWorkspace, restartCounter]);

  // Refit terminal when expanding or switching back to Interactive Shell tab.
  useEffect(() => {
    if (collapsed || activeTab !== 'shell') return;
    const refit = () => {
      if (!terminalRef.current || !fitAddonRef.current) return;
      try {
        fitAddonRef.current.fit();
        const sid = sessionIdRef.current;
        if (sid && isTauriRuntime()) {
          void invokeCommand<void>('pty_resize', {
            sessionId: sid,
            cols: terminalRef.current.cols,
            rows: terminalRef.current.rows,
          }).catch(() => {});
        }
      } catch {
        // Ignore fit errors if hidden.
      }
    };
    refit();
    const rafId =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(refit)
        : null;
    return () => {
      if (rafId !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [activeTab, collapsed]);

  // Keep Agent Output scrolled to latest line.
  useEffect(() => {
    if (activeTab === 'agent' && !collapsed && agentLogEndRef.current) {
      agentLogEndRef.current.scrollIntoView?.({ block: 'end' });
    }
  }, [combinedAgentLines.length, activeTab, collapsed]);

  const handleClear = useCallback(() => {
    if (activeTab === 'shell') {
      terminalRef.current?.clear();
    } else if (activeTab === 'agent') {
      setStreamedLines([]);
      onClearAgentOutput?.();
    }
  }, [activeTab, onClearAgentOutput]);

  const handleRestartShell = useCallback(() => {
    setShellError(null);
    setActiveTab('shell');
    setCollapsed(false);
    setRestartCounter((c) => c + 1);
  }, []);

  const tabs: ReadonlyArray<{ id: TerminalTab; label: string; badge?: number }> = [
    { id: 'problems', label: 'Problems', badge: shellError ? 1 : 0 },
    { id: 'output', label: 'Output' },
    { id: 'shell', label: 'Terminal' },
    { id: 'agent', label: 'Agent Output', badge: combinedAgentLines.length },
  ];

  return (
    <section
      data-testid="terminal-pane"
      aria-label="Workspace terminal"
      className="flex shrink-0 flex-col border-t"
      style={{
        backgroundColor: 'var(--bg-canvas)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div
        className="flex h-9 items-center justify-between gap-2 border-b px-2.5"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div role="tablist" aria-label="Terminal views" className="flex h-full items-center gap-3 overflow-x-auto">
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`terminal-tab-${tab.id}`}
                aria-selected={active}
                aria-controls={`terminal-panel-${tab.id}`}
                onClick={() => {
                  setActiveTab(tab.id);
                  if (collapsed) setCollapsed(false);
                }}
                className="flex h-full items-center gap-1.5 whitespace-nowrap px-0.5 text-[11px] font-medium uppercase tracking-wider transition-colors"
                style={{
                  color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                  borderBottom: active ? '2px solid var(--accent)' : '2px solid transparent',
                }}
              >
                <span>{tab.label}</span>
                {tab.badge !== undefined && tab.badge > 0 && (
                  <span
                    className="font-mono-telemetry rounded-full px-1.5 py-0.2 text-[10px]"
                    style={{
                      backgroundColor: 'var(--accent-soft)',
                      color: 'var(--accent-link)',
                    }}
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={handleRestartShell}
            aria-label="Restart Shell"
            title="New / Restart Shell"
            className="flex h-6 w-6 items-center justify-center rounded transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              className="h-3.5 w-3.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
            >
              <path d="M8 3.25V12.75M3.25 8H12.75" strokeLinecap="round" />
            </svg>
          </button>

          <button
            type="button"
            onClick={handleClear}
            aria-label="Clear"
            title="Clear output"
            className="flex h-6 w-6 items-center justify-center rounded transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              className="h-3.5 w-3.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
            >
              <path d="M3 4.5H13M5.5 4.5V3H10.5V4.5M5 4.5L5.5 13H10.5L11 4.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>

          {!collapsed && (
            <button type="button" aria-pressed={maximized}
              aria-label={maximized ? 'Restore terminal height' : 'Increase terminal height'}
              title={maximized ? 'Restore terminal height' : 'Increase terminal height'}
              onClick={() => setMaximized(value => !value)}
              className="grid h-6 w-6 place-items-center rounded hover:bg-[var(--bg-surface-hover)]">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
                <path d={maximized ? 'M3 1v4h10V1M3 15v-4h10v4' : 'M3 6V2h10v4M3 10v4h10v-4'} />
              </svg>
            </button>
          )}
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-label={collapsed ? 'Expand terminal' : 'Collapse terminal'}
            title={collapsed ? 'Expand panel' : 'Collapse panel'}
            onClick={() => {
              if (collapsed) {
                setCollapsed(false);
              } else {
                setCollapsed(true);
                setMaximized(false);
              }
            }}
            className="flex h-6 w-6 items-center justify-center rounded transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              className={`h-3.5 w-3.5 transition-transform ${collapsed ? 'rotate-180' : ''}`}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
            >
              <path d="M4 6.5L8 10.5L12 6.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>

          <button
            type="button"
            aria-label="Close terminal"
            title="Close panel"
            onClick={() => {
              setCollapsed(true);
              setMaximized(false);
            }}
            className="flex h-6 w-6 items-center justify-center rounded transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              className="h-3.5 w-3.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
            >
              <path d="M4.5 4.5L11.5 11.5M11.5 4.5L4.5 11.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>

      <div
        data-testid="terminal-pane-body"
        hidden={collapsed}
        inert={collapsed || undefined}
        className={`relative min-h-0 w-full overflow-hidden ${maximized ? 'h-[340px]' : 'h-[64px]'}`}
        style={{ backgroundColor: 'var(--bg-canvas)' }}
      >
        <div
          id="terminal-panel-problems"
          role="tabpanel"
          aria-labelledby="terminal-tab-problems"
          hidden={activeTab !== 'problems'}
          className="h-full w-full overflow-y-auto p-3 text-xs"
          style={{ color: 'var(--text-secondary)' }}
        >
          {shellError ? (
            <div
              role="alert"
              className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--diff-del-bg)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--diff-del-text)',
              }}
            >
              {shellError}
            </div>
          ) : dirtyFiles.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <p style={{ color: 'var(--text-muted)' }}>
                No syntax errors detected. Unsaved buffers:
              </p>
              <ul className="flex flex-col gap-1">
                {dirtyFiles.map((file) => (
                  <li
                    key={file.path}
                    className="font-mono-telemetry text-[11px]"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {file.path} (unsaved)
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p style={{ color: 'var(--text-muted)' }}>
              No problems have been detected in the workspace.
            </p>
          )}
        </div>

        <div
          id="terminal-panel-output"
          role="tabpanel"
          aria-labelledby="terminal-tab-output"
          hidden={activeTab !== 'output'}
          className="font-mono-telemetry h-full w-full overflow-y-auto p-3 text-xs leading-5"
          style={{ color: 'var(--text-secondary)' }}
        >
          {outputLines.map((line, idx) => (
            <div key={idx}>{line}</div>
          ))}
        </div>

        <div
          id="terminal-panel-shell"
          role="tabpanel"
          aria-labelledby="terminal-tab-shell"
          hidden={activeTab !== 'shell'}
          className="flex h-full w-full flex-col"
        >
          {shellError && (
            <div
              role="alert"
              className="border-b px-3 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--diff-del-bg)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--diff-del-text)',
              }}
            >
              {shellError}
            </div>
          )}

          {!effectiveWorkspace ? (
            <div className="flex h-full items-center justify-center p-4 text-xs" style={{ color: 'var(--text-secondary)' }}>
              Select a workspace folder to start an interactive shell session.
            </div>
          ) : (
            <div
              ref={terminalHostRef}
              data-testid="xterm-host"
              className="h-full w-full p-2"
            />
          )}
        </div>

        <div
          id="terminal-panel-agent"
          role="tabpanel"
          aria-labelledby="terminal-tab-agent"
          hidden={activeTab !== 'agent'}
          className="font-mono-telemetry h-full w-full overflow-y-auto p-3 text-xs leading-5"
          style={{ color: 'var(--text-primary)' }}
        >
          {combinedAgentLines.length === 0 ? (
            <p style={{ color: 'var(--text-muted)' }}>
              No agent command output yet. Commands approved in the agent stream will appear here.
            </p>
          ) : (
            <pre className="m-0 whitespace-pre-wrap break-words font-inherit">
              {combinedAgentLines.map((line, index) => (
                <div key={`${index}-${line.slice(0, 16)}`}>{line}</div>
              ))}
              <div ref={agentLogEndRef} />
            </pre>
          )}
        </div>
      </div>
    </section>
  );
}
