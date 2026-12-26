import { useEffect, useState } from 'react';
import { invokeCommand, isTauriRuntime } from '../../lib/ipc';
import type { McpServerRecord, McpToolSpec } from '../../types/kiln';

interface McpServerPreset {
  id: string;
  label: string;
  name: string;
  command: string;
  args: string[];
  description: string;
}

const MCP_SERVER_PRESETS: ReadonlyArray<McpServerPreset> = [
  {
    id: 'playwright-browser',
    label: 'Playwright Browser',
    name: 'Playwright Browser',
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest'],
    description:
      'Lets Agent open websites, click buttons, fill forms, and read live web pages automatically.',
  },
  {
    id: 'web-fetch',
    label: 'Fetch Web Page',
    name: 'Web Fetch',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-fetch'],
    description: 'Fetches and converts web pages to clean Markdown for the Agent.',
  },
  {
    id: 'git-tools',
    label: 'Git Repository',
    name: 'Git Tools',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-git'],
    description: 'Inspect git status, diffs, commits, and branches safely.',
  },
];

function parseArgsInput(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === 'string')) {
      throw new Error('Arguments JSON must be an array of strings.');
    }
    return parsed;
  }
  return trimmed.split(/\s+/).filter(Boolean);
}

function formatArgsDisplay(argsJson: string): string {
  try {
    const parsed = JSON.parse(argsJson) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.join(' ');
    }
  } catch {
    // Fallback to raw string when JSON cannot be parsed.
  }
  return argsJson;
}

export function McpServersPanel() {
  const [servers, setServers] = useState<McpServerRecord[]>([]);
  const [tools, setTools] = useState<McpToolSpec[]>([]);
  const [connectedIds, setConnectedIds] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [busyServerId, setBusyServerId] = useState<string | null>(null);
  const [busyPresetId, setBusyPresetId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [argsInput, setArgsInput] = useState('');
  const [envInput, setEnvInput] = useState('{}');

  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const [loadedServers, loadedTools] = await Promise.all([
          invokeCommand<McpServerRecord[]>('db_list_mcp_servers'),
          invokeCommand<McpToolSpec[]>('mcp_list_tools'),
        ]);
        if (cancelled) return;
        setServers(loadedServers);
        setTools(loadedTools);
        const connectedByName = new Set(loadedTools.map((t) => t.server));
        const nextConnected: Record<string, boolean> = {};
        for (const srv of loadedServers) {
          if (connectedByName.has(srv.name)) {
            nextConnected[srv.id] = true;
          }
        }
        setConnectedIds(nextConnected);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleAddServer = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanName = name.trim();
    const cleanCommand = command.trim();
    if (!cleanName || !cleanCommand) {
      setError('Server name and command are required.');
      return;
    }

    let argsList: string[];
    try {
      argsList = parseArgsInput(argsInput);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid arguments format.');
      return;
    }

    let normalizedEnv = '{}';
    const rawEnv = envInput.trim();
    if (rawEnv) {
      try {
        const parsedEnv = JSON.parse(rawEnv) as unknown;
        if (!parsedEnv || typeof parsedEnv !== 'object' || Array.isArray(parsedEnv)) {
          setError('Environment must be a valid JSON object of key/value strings.');
          return;
        }
        normalizedEnv = JSON.stringify(parsedEnv);
      } catch {
        setError('Environment must be a valid JSON object.');
        return;
      }
    }

    const payload = {
      id: null,
      name: cleanName,
      command: cleanCommand,
      argsJson: JSON.stringify(argsList),
      envJson: normalizedEnv,
      enabled: true,
    };

    try {
      if (isTauriRuntime()) {
        const created = await invokeCommand<McpServerRecord>('db_upsert_mcp_server', {
          server: payload,
        });
        setServers((prev) => [...prev, created]);
      } else {
        const localRecord: McpServerRecord = {
          id: `local-mcp-${Date.now()}`,
          name: payload.name,
          command: payload.command,
          argsJson: payload.argsJson,
          envJson: payload.envJson,
          enabled: payload.enabled,
        };
        setServers((prev) => [...prev, localRecord]);
      }
      setName('');
      setCommand('');
      setArgsInput('');
      setEnvInput('{}');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleConnect = async (srv: McpServerRecord) => {
    setError(null);
    setBusyServerId(srv.id);
    try {
      if (isTauriRuntime()) {
        await invokeCommand<McpToolSpec[]>('mcp_test_and_connect', { id: srv.id });
        const allTools = await invokeCommand<McpToolSpec[]>('mcp_list_tools');
        setTools(allTools);
      }
      setConnectedIds((prev) => ({ ...prev, [srv.id]: true }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyServerId(null);
    }
  };

  const handleDisconnect = async (srv: McpServerRecord) => {
    setError(null);
    setBusyServerId(srv.id);
    try {
      if (isTauriRuntime()) {
        await invokeCommand<void>('mcp_disconnect', { id: srv.id });
        const allTools = await invokeCommand<McpToolSpec[]>('mcp_list_tools');
        setTools(allTools);
      }
      setConnectedIds((prev) => {
        const next = { ...prev };
        delete next[srv.id];
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyServerId(null);
    }
  };

  const handleDelete = async (srv: McpServerRecord) => {
    setError(null);
    setBusyServerId(srv.id);
    try {
      if (isTauriRuntime()) {
        await invokeCommand<void>('mcp_disconnect', { id: srv.id });
        await invokeCommand<void>('db_delete_mcp_server', { id: srv.id });
        const allTools = await invokeCommand<McpToolSpec[]>('mcp_list_tools');
        setTools(allTools);
      }
      setServers((prev) => prev.filter((item) => item.id !== srv.id));
      setConnectedIds((prev) => {
        const next = { ...prev };
        delete next[srv.id];
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyServerId(null);
    }
  };

  const handleAddPreset = async (preset: McpServerPreset) => {
    const alreadyExists = servers.some(
      (srv) => srv.name.trim().toLowerCase() === preset.name.toLowerCase(),
    );
    if (alreadyExists) {
      return;
    }

    setError(null);
    setBusyPresetId(preset.id);
    const payload = {
      id: null,
      name: preset.name,
      command: preset.command,
      argsJson: JSON.stringify(preset.args),
      envJson: '{}',
      enabled: true,
    };

    try {
      if (isTauriRuntime()) {
        const created = await invokeCommand<McpServerRecord>('db_upsert_mcp_server', {
          server: payload,
        });
        const reloaded = await invokeCommand<McpServerRecord[]>('db_list_mcp_servers');
        if (
          Array.isArray(reloaded) &&
          reloaded.some((srv) => srv.name.trim().toLowerCase() === preset.name.toLowerCase())
        ) {
          setServers(reloaded);
        } else if (created) {
          setServers((prev) =>
            prev.some((srv) => srv.name.trim().toLowerCase() === created.name.trim().toLowerCase())
              ? prev
              : [...prev, created],
          );
        }
      } else {
        const localRecord: McpServerRecord = {
          id: `local-mcp-${preset.id}-${Date.now()}`,
          name: payload.name,
          command: payload.command,
          argsJson: payload.argsJson,
          envJson: payload.envJson,
          enabled: payload.enabled,
        };
        setServers((prev) => [...prev, localRecord]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyPresetId(null);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <section
        aria-labelledby="mcp-quick-presets-heading"
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex flex-col gap-0.5">
          <h2
            id="mcp-quick-presets-heading"
            className="text-sm font-semibold"
            style={{ color: 'var(--text-primary)' }}
          >
            Quick Presets (1-Click Install)
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Add popular local MCP servers with one click, then connect to expose their tools to the
            Agent.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
          {MCP_SERVER_PRESETS.map((preset) => {
            const isAdded = servers.some(
              (srv) => srv.name.trim().toLowerCase() === preset.name.toLowerCase(),
            );
            const isBusy = busyPresetId === preset.id;
            return (
              <div
                key={preset.id}
                className="flex flex-col justify-between gap-3 rounded-[var(--radius-sm)] border p-3"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="text-xs font-semibold"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {preset.label}
                    </span>
                    {isAdded && (
                      <span
                        className="font-mono-telemetry rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[10px] font-medium"
                        style={{
                          backgroundColor: 'var(--diff-add-bg)',
                          borderColor: 'var(--status-ok)',
                          color: 'var(--diff-add-text)',
                        }}
                      >
                        Added
                      </span>
                    )}
                  </div>
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    {preset.description}
                  </p>
                  <code
                    className="font-mono-telemetry truncate text-[11px]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {preset.command} {preset.args.join(' ')}
                  </code>
                </div>

                {!isAdded && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={isBusy}
                      aria-label={`Add Preset: ${preset.name}`}
                      onClick={() => void handleAddPreset(preset)}
                      className="rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-60"
                      style={{
                        backgroundColor: 'var(--accent)',
                        color: 'var(--accent-fg)',
                      }}
                    >
                      {isBusy ? 'Adding...' : 'Add Preset'}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <form
        onSubmit={(e) => void handleAddServer(e)}
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex flex-col gap-0.5">
          <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            Add Stdio MCP Server
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Connect local Model Context Protocol tools over stdio JSON-RPC 2.0 for the Code agent.
          </p>
        </div>

        {error && (
          <p
            role="alert"
            className="rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
            style={{
              backgroundColor: 'var(--diff-del-bg)',
              borderColor: 'var(--status-err)',
              color: 'var(--diff-del-text)',
            }}
          >
            {error}
          </p>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label
              htmlFor="mcp-server-name"
              className="text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Server Name
            </label>
            <input
              id="mcp-server-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="filesystem"
              className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="mcp-server-command"
              className="text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Command
            </label>
            <input
              id="mcp-server-command"
              type="text"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="npx"
              className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label
              htmlFor="mcp-server-args"
              className="text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Arguments (space-separated or JSON array)
            </label>
            <input
              id="mcp-server-args"
              type="text"
              value={argsInput}
              onChange={(e) => setArgsInput(e.target.value)}
              placeholder="-y @modelcontextprotocol/server-filesystem ."
              className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="mcp-server-env"
              className="text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Environment JSON
            </label>
            <input
              id="mcp-server-env"
              type="text"
              value={envInput}
              onChange={(e) => setEnvInput(e.target.value)}
              placeholder="{}"
              className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors"
            style={{
              backgroundColor: 'var(--accent)',
              color: 'var(--accent-fg)',
            }}
          >
            Add MCP Server
          </button>
        </div>
      </form>

      <div className="flex flex-col gap-2.5">
        <h3
          className="text-xs font-semibold tracking-wider uppercase"
          style={{ color: 'var(--text-muted)' }}
        >
          Configured Servers
        </h3>

        {loading ? (
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Loading configured MCP servers...
          </p>
        ) : servers.length === 0 ? (
          <div
            className="rounded-[var(--radius-md)] border p-4 text-xs"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            No MCP servers configured yet. Add a local stdio server above to expose custom tools to
            the Code agent.
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {servers.map((srv) => {
              const isConnected = Boolean(connectedIds[srv.id]);
              const serverTools = tools.filter((t) => t.server === srv.name);
              const isBusy = busyServerId === srv.id;
              const argsText = formatArgsDisplay(srv.argsJson);
              return (
                <li
                  key={srv.id}
                  className="flex flex-col gap-2.5 rounded-[var(--radius-md)] border p-3.5"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <div className="flex items-center gap-2">
                        <span
                          className="text-sm font-semibold"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {srv.name}
                        </span>
                        <span
                          className="font-mono-telemetry rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[10px]"
                          style={{
                            backgroundColor: isConnected
                              ? 'var(--diff-add-bg)'
                              : 'var(--bg-canvas)',
                            borderColor: isConnected
                              ? 'var(--status-ok)'
                              : 'var(--border-subtle)',
                            color: isConnected ? 'var(--status-ok)' : 'var(--text-muted)',
                          }}
                        >
                          {isConnected ? `Connected (${serverTools.length} tools)` : 'Disconnected'}
                        </span>
                      </div>
                      <code
                        className="font-mono-telemetry truncate text-xs"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {srv.command}
                        {argsText ? ` ${argsText}` : ''}
                      </code>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {isConnected ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDisconnect(srv)}
                          className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-60"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          {isBusy ? 'Working...' : 'Disconnect'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleConnect(srv)}
                          className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-60"
                          style={{
                            backgroundColor: 'var(--accent)',
                            borderColor: 'var(--accent)',
                            color: 'var(--accent-fg)',
                          }}
                        >
                          {isBusy ? 'Connecting...' : 'Test & Connect'}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDelete(srv)}
                        className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-60"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--status-err)',
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  </div>

                  {serverTools.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {serverTools.map((tool) => (
                        <span
                          key={`${tool.server}.${tool.name}`}
                          className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px]"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-secondary)',
                          }}
                          title={tool.description}
                        >
                          {tool.name}
                        </span>
                      ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
