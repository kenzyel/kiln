import { useEffect, useState } from 'react';
import { invokeCommand, isTauriRuntime } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import { GithubSkillsModal } from './GithubSkillsModal';
import type {
  AgentChangeRecord,
  AgentSettingsSubSection,
  AgentSkillRecord,
  AllowedCommandRecord,
  ComputerControlStatus,
  ComputerScreenshotResult,
  MemoryRecord,
  PersonaRecord,
  SubAgentRecord,
  WatcherRecord,
} from '../../types/kiln';

export interface AgentSubSectionMeta {
  id: Exclude<AgentSettingsSubSection, 'overview'>;
  label: string;
  description: string;
}

export const AGENT_SUB_SECTIONS: ReadonlyArray<AgentSubSectionMeta> = [
  {
    id: 'personas',
    label: 'Personas',
    description: 'Manage reusable system prompts and assistant roles.',
  },
  {
    id: 'memory',
    label: 'Memory',
    description: 'Persistent facts and preferences injected into agent context.',
  },
  {
    id: 'permissions',
    label: 'Agent Permissions',
    description: 'Default confirmation policy and maximum autonomous tool turns.',
  },
  {
    id: 'changes',
    label: 'Changes by the agent',
    description: 'Audit log of files created or edited by the local coding agent.',
  },
  {
    id: 'watchers',
    label: 'Watchers',
    description: 'Scheduled background prompts run against your active local model.',
  },
  {
    id: 'skills',
    label: 'Skills',
    description: 'Reusable procedural playbooks injected into agent runs when enabled.',
  },
  {
    id: 'allowedCommands',
    label: 'Allowed commands',
    description: 'Auto-approved command prefixes for trusted local shell checks.',
  },
  {
    id: 'subAgents',
    label: 'Sub-agents',
    description: 'Specialized delegate roles with custom prompts and model overrides.',
  },
  {
    id: 'searchProvider',
    label: 'Search Provider',
    description: 'Configure optional web search (Disabled, DuckDuckGo, or SearXNG).',
  },
  {
    id: 'computerControl',
    label: 'Computer Control (Beta)',
    description: 'Optional local desktop screenshots and input with strict safety blocklist and per-action approval.',
  },
];

function formatTimestamp(ts?: number | null): string {
  if (!ts) return 'Never';
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return String(ts);
  }
}

function StatusBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p
      role="status"
      className="rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
      style={{
        backgroundColor: 'var(--diff-add-bg)',
        borderColor: 'var(--status-ok)',
        color: 'var(--diff-add-text)',
      }}
    >
      {message}
    </p>
  );
}

function ErrorBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p
      role="alert"
      className="rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
      style={{
        backgroundColor: 'var(--diff-del-bg)',
        borderColor: 'var(--status-err)',
        color: 'var(--diff-del-text)',
      }}
    >
      {message}
    </p>
  );
}

function PersonasSubPanel() {
  const storePersonas = useAppStore((s) => s.personas);
  const setStorePersonas = useAppStore((s) => s.setPersonas);
  const [items, setItems] = useState<PersonaRecord[]>(storePersonas);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    setLoading(true);
    void invokeCommand<PersonaRecord[]>('db_list_personas')
      .then((list) => {
        if (cancelled) return;
        setItems(list);
        setStorePersonas(list);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [setStorePersonas]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatus(null);
    const cleanName = name.trim();
    const cleanPrompt = systemPrompt.trim();
    if (!cleanName || !cleanPrompt) {
      setError('Persona name and system prompt are required.');
      return;
    }
    setBusy(true);
    try {
      let created: PersonaRecord;
      if (isTauriRuntime()) {
        created = await invokeCommand<PersonaRecord>('db_upsert_persona', {
          persona: {
            id: null,
            name: cleanName,
            description: description.trim(),
            systemPrompt: cleanPrompt,
          },
        });
      } else {
        created = {
          id: `persona-${Date.now()}`,
          name: cleanName,
          description: description.trim(),
          systemPrompt: cleanPrompt,
          createdAt: Date.now(),
        };
      }
      const next = [created, ...items];
      setItems(next);
      setStorePersonas(next);
      setName('');
      setDescription('');
      setSystemPrompt('');
      setStatus(`Saved persona "${created.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    setStatus(null);
    try {
      if (isTauriRuntime()) {
        await invokeCommand<void>('db_delete_persona', { id });
      }
      const next = items.filter((p) => p.id !== id);
      setItems(next);
      setStorePersonas(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <StatusBanner message={status} />
      <ErrorBanner message={error} />

      <form
        onSubmit={(e) => void handleAdd(e)}
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          Add Persona
        </h3>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor="persona-name" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              Persona name
            </label>
            <input
              id="persona-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Strict Code Reviewer"
              className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="persona-desc" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              Short description
            </label>
            <input
              id="persona-desc"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Focuses on correctness and edge cases"
              className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="persona-prompt" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
            System prompt
          </label>
          <textarea
            id="persona-prompt"
            rows={3}
            value={systemPrompt}
            onChange={(e) => setSystemPrompt(e.target.value)}
            placeholder="Define role, tone, and constraints..."
            className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          />
        </div>
        <div>
          <button
            type="submit"
            disabled={busy}
            className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            Add Persona
          </button>
        </div>
      </form>

      {loading ? (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          Loading personas...
        </p>
      ) : items.length === 0 ? (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          No personas configured yet.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map((persona) => (
            <li
              key={persona.id}
              className="flex items-start justify-between gap-3 rounded-[var(--radius-md)] border p-3.5"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {persona.name}
                </span>
                {persona.description && (
                  <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    {persona.description}
                  </span>
                )}
                <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  {persona.systemPrompt}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleDelete(persona.id)}
                className="shrink-0 rounded-[var(--radius-sm)] border px-2.5 py-1 text-[11px] font-medium transition-colors"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function MemorySubPanel() {
  const [items, setItems] = useState<MemoryRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [category, setCategory] = useState('general');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    setLoading(true);
    void invokeCommand<MemoryRecord[]>('db_list_memories')
      .then((list) => {
        if (!cancelled) setItems(list);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatus(null);
    const trimmed = content.trim();
    if (!trimmed) {
      setError('Memory content is required.');
      return;
    }
    setBusy(true);
    try {
      let created: MemoryRecord;
      if (isTauriRuntime()) {
        created = await invokeCommand<MemoryRecord>('db_upsert_memory', {
          input: {
            id: null,
            content: trimmed,
            category,
            enabled: true,
          },
        });
      } else {
        created = {
          id: `mem-${Date.now()}`,
          content: trimmed,
          category,
          enabled: true,
          createdAt: Date.now(),
        };
      }
      setItems((prev) => [created, ...prev]);
      setContent('');
      setStatus('Memory saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = async (item: MemoryRecord) => {
    setError(null);
    try {
      const nextEnabled = !item.enabled;
      if (isTauriRuntime()) {
        const updated = await invokeCommand<MemoryRecord>('db_upsert_memory', {
          input: {
            id: item.id,
            content: item.content,
            category: item.category,
            enabled: nextEnabled,
          },
        });
        setItems((prev) => prev.map((m) => (m.id === item.id ? updated : m)));
      } else {
        setItems((prev) => prev.map((m) => (m.id === item.id ? { ...m, enabled: nextEnabled } : m)));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      if (isTauriRuntime()) {
        await invokeCommand<void>('db_delete_memory', { id });
      }
      setItems((prev) => prev.filter((m) => m.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <StatusBanner message={status} />
      <ErrorBanner message={error} />

      <form
        onSubmit={(e) => void handleAdd(e)}
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          Add Memory Item
        </h3>
        <div className="flex flex-col gap-1">
          <label htmlFor="memory-content" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
            Memory content
          </label>
          <textarea
            id="memory-content"
            rows={2}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="e.g. Prefer concise Rust error messages with thiserror"
            className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          />
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="memory-category" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              Category
            </label>
            <select
              id="memory-category"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            >
              <option value="general">General</option>
              <option value="coding">Coding</option>
              <option value="style">Style</option>
              <option value="workflow">Workflow</option>
            </select>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            Add Memory
          </button>
        </div>
      </form>

      {loading ? (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          Loading memories...
        </p>
      ) : items.length === 0 ? (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          No memories saved yet. Enabled items are injected into Coding Agent runs.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex items-start justify-between gap-3 rounded-[var(--radius-md)] border p-3.5"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex min-w-0 flex-col gap-1">
                <span
                  className="font-mono-telemetry w-fit rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[10px] uppercase"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                >
                  {item.category}
                </span>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--text-primary)' }}>
                  {item.content}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  aria-pressed={item.enabled}
                  onClick={() => void handleToggle(item)}
                  className="rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium transition-colors"
                  style={{
                    backgroundColor: item.enabled ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                    borderColor: item.enabled ? 'var(--accent)' : 'var(--border-subtle)',
                    color: item.enabled ? 'var(--accent-link)' : 'var(--text-muted)',
                  }}
                >
                  {item.enabled ? 'Enabled' : 'Disabled'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDelete(item.id)}
                  className="rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium transition-colors"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PermissionsSubPanel() {
  const [policy, setPolicy] = useState('ask');
  const [maxTurns, setMaxTurns] = useState('10');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    setLoading(true);
    void Promise.all([
      invokeCommand<string | null>('db_get_setting', { key: 'agent_permission_policy' }),
      invokeCommand<string | null>('db_get_setting', { key: 'coding_agent_max_turns' }),
    ])
      .then(([savedPolicy, savedTurns]) => {
        if (cancelled) return;
        if (savedPolicy) setPolicy(savedPolicy);
        if (savedTurns) setMaxTurns(savedTurns);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatus(null);
    const parsedTurns = Number.parseInt(maxTurns, 10);
    if (Number.isNaN(parsedTurns) || parsedTurns < 1 || parsedTurns > 50) {
      setError('Max turns must be a number between 1 and 50.');
      return;
    }
    setBusy(true);
    try {
      if (isTauriRuntime()) {
        await invokeCommand<void>('db_set_setting', { key: 'agent_permission_policy', value: policy });
        await invokeCommand<void>('db_set_setting', {
          key: 'coding_agent_max_turns',
          value: String(parsedTurns),
        });
      }
      setStatus('Agent permission settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <StatusBanner message={status} />
      <ErrorBanner message={error} />

      <form
        onSubmit={(e) => void handleSave(e)}
        className="flex flex-col gap-4 rounded-[var(--radius-md)] border p-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        {loading && (
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Loading permissions...
          </p>
        )}
        <div className="flex flex-col gap-1">
          <label htmlFor="agent-permission-policy" className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
            Permission policy
          </label>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Controls when the Coding Agent pauses for approval before modifying files or running commands.
          </p>
          <select
            id="agent-permission-policy"
            value={policy}
            onChange={(e) => setPolicy(e.target.value)}
            className="mt-1 max-w-md rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          >
            <option value="ask">Ask before writes and shell commands (Default)</option>
            <option value="auto_read_ask_write">Auto-allow workspace reads, ask before writes</option>
            <option value="strict">Strict: ask before every tool invocation</option>
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor="agent-max-turns" className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
            Max autonomous turns (1 to 50)
          </label>
          <input
            id="agent-max-turns"
            type="number"
            min={1}
            max={50}
            value={maxTurns}
            onChange={(e) => setMaxTurns(e.target.value)}
            className="font-mono-telemetry w-28 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          />
        </div>

        <div>
          <button
            type="submit"
            disabled={busy}
            className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            Save Permissions
          </button>
        </div>
      </form>
    </div>
  );
}

function ChangesSubPanel() {
  const [changes, setChanges] = useState<AgentChangeRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadChanges = async () => {
    if (!isTauriRuntime()) return;
    setLoading(true);
    setError(null);
    try {
      const list = await invokeCommand<AgentChangeRecord[]>('db_list_agent_changes', {
        workspacePath: null,
      });
      setChanges(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadChanges();
  }, []);

  const handleClear = async () => {
    setError(null);
    setStatus(null);
    try {
      if (isTauriRuntime()) {
        await invokeCommand<void>('db_clear_agent_changes', { workspacePath: null });
      }
      setChanges([]);
      setConfirmClear(false);
      setStatus('Cleared recorded agent file changes.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <StatusBanner message={status} />
      <ErrorBanner message={error} />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => void loadChanges()}
          className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors"
          style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
        >
          Refresh Log
        </button>

        {confirmClear ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleClear()}
              className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-semibold"
              style={{ backgroundColor: 'var(--status-err)', borderColor: 'var(--status-err)', color: '#FFFFFF' }}
            >
              Confirm Clear Log
            </button>
            <button
              type="button"
              onClick={() => setConfirmClear(false)}
              className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium"
              style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={changes.length === 0}
            onClick={() => setConfirmClear(true)}
            className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
            style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--status-err)', color: 'var(--status-err)' }}
          >
            Clear Log
          </button>
        )}
      </div>

      {loading ? (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          Loading change history...
        </p>
      ) : changes.length === 0 ? (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          No file changes recorded by the agent yet.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {changes.map((entry) => (
            <li
              key={entry.id}
              className="flex flex-col gap-1 rounded-[var(--radius-md)] border p-3.5"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono-telemetry text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {entry.filePath}
                </span>
                <span className="font-mono-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  {formatTimestamp(entry.createdAt)}
                </span>
              </div>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                {entry.summary}
              </p>
              <span className="font-mono-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
                Workspace: {entry.workspacePath}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function WatchersSubPanel() {
  const [watchers, setWatchers] = useState<WatcherRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [workspacePath, setWorkspacePath] = useState('');
  const [intervalMinutes, setIntervalMinutes] = useState('30');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    setLoading(true);
    void invokeCommand<WatcherRecord[]>('db_list_watchers')
      .then((list) => {
        if (!cancelled) setWatchers(list);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatus(null);
    const cleanName = name.trim();
    const cleanPrompt = prompt.trim();
    const parsedInterval = Number.parseInt(intervalMinutes, 10);
    if (!cleanName || !cleanPrompt) {
      setError('Watcher name and prompt are required.');
      return;
    }
    if (Number.isNaN(parsedInterval) || parsedInterval < 1) {
      setError('Interval must be at least 1 minute.');
      return;
    }
    setBusy(true);
    try {
      const ws = workspacePath.trim() || null;
      let created: WatcherRecord;
      if (isTauriRuntime()) {
        created = await invokeCommand<WatcherRecord>('db_upsert_watcher', {
          input: {
            id: null,
            name: cleanName,
            prompt: cleanPrompt,
            workspacePath: ws,
            intervalMinutes: parsedInterval,
            enabled: true,
          },
        });
      } else {
        created = {
          id: `watch-${Date.now()}`,
          name: cleanName,
          prompt: cleanPrompt,
          workspacePath: ws,
          intervalMinutes: parsedInterval,
          enabled: true,
          lastRunAt: null,
          lastOutput: null,
          createdAt: Date.now(),
        };
      }
      setWatchers((prev) => [created, ...prev]);
      setName('');
      setPrompt('');
      setWorkspacePath('');
      setStatus(`Added watcher "${created.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRunNow = async (watcher: WatcherRecord) => {
    setError(null);
    setStatus(null);
    setRunningId(watcher.id);
    try {
      if (isTauriRuntime()) {
        const updated = await invokeCommand<WatcherRecord>('run_watcher_now', {
          watcherId: watcher.id,
        });
        setWatchers((prev) => prev.map((w) => (w.id === watcher.id ? updated : w)));
        setStatus(`Watcher "${watcher.name}" finished.`);
      } else {
        setStatus('Desktop runtime is required to execute watchers.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningId(null);
    }
  };

  const handleToggle = async (watcher: WatcherRecord) => {
    setError(null);
    try {
      const nextEnabled = !watcher.enabled;
      if (isTauriRuntime()) {
        const updated = await invokeCommand<WatcherRecord>('db_upsert_watcher', {
          input: {
            id: watcher.id,
            name: watcher.name,
            prompt: watcher.prompt,
            workspacePath: watcher.workspacePath ?? null,
            intervalMinutes: watcher.intervalMinutes,
            enabled: nextEnabled,
          },
        });
        setWatchers((prev) => prev.map((w) => (w.id === watcher.id ? updated : w)));
      } else {
        setWatchers((prev) => prev.map((w) => (w.id === watcher.id ? { ...w, enabled: nextEnabled } : w)));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      if (isTauriRuntime()) {
        await invokeCommand<void>('db_delete_watcher', { id });
      }
      setWatchers((prev) => prev.filter((w) => w.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <StatusBanner message={status} />
      <ErrorBanner message={error} />

      <form
        onSubmit={(e) => void handleAdd(e)}
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          Create Watcher
        </h3>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <div className="flex flex-col gap-1 sm:col-span-2">
            <label htmlFor="watcher-name" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              Watcher name
            </label>
            <input
              id="watcher-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Build Health Check"
              className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="watcher-interval" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              Interval (min)
            </label>
            <input
              id="watcher-interval"
              type="number"
              min={1}
              value={intervalMinutes}
              onChange={(e) => setIntervalMinutes(e.target.value)}
              className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="watcher-prompt" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
            Prompt
          </label>
          <textarea
            id="watcher-prompt"
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Summarize recent workspace risks or pending TODOs."
            className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="watcher-workspace" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
            Workspace path (optional)
          </label>
          <input
            id="watcher-workspace"
            type="text"
            value={workspacePath}
            onChange={(e) => setWorkspacePath(e.target.value)}
            placeholder="Optional local directory path"
            className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          />
        </div>
        <div>
          <button
            type="submit"
            disabled={busy}
            className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            Add Watcher
          </button>
        </div>
      </form>

      {loading ? (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          Loading watchers...
        </p>
      ) : watchers.length === 0 ? (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          No watchers configured yet.
        </p>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {watchers.map((watcher) => (
            <li
              key={watcher.id}
              className="flex flex-col gap-2 rounded-[var(--radius-md)] border p-3.5"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-col">
                  <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {watcher.name}
                  </span>
                  <span className="font-mono-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    Every {watcher.intervalMinutes} min | Last run: {formatTimestamp(watcher.lastRunAt)}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={runningId === watcher.id}
                    onClick={() => void handleRunNow(watcher)}
                    className="rounded-[var(--radius-sm)] px-2.5 py-1 text-[11px] font-semibold transition-colors disabled:opacity-60"
                    style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                  >
                    {runningId === watcher.id ? 'Running...' : 'Run Now'}
                  </button>
                  <button
                    type="button"
                    aria-pressed={watcher.enabled}
                    onClick={() => void handleToggle(watcher)}
                    className="rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium"
                    style={{
                      backgroundColor: watcher.enabled ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                      borderColor: watcher.enabled ? 'var(--accent)' : 'var(--border-subtle)',
                      color: watcher.enabled ? 'var(--accent-link)' : 'var(--text-muted)',
                    }}
                  >
                    {watcher.enabled ? 'Enabled' : 'Paused'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(watcher.id)}
                    className="rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
                  >
                    Delete
                  </button>
                </div>
              </div>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                {watcher.prompt}
              </p>
              {watcher.lastOutput && (
                <pre
                  className="font-mono-telemetry overflow-x-auto whitespace-pre-wrap rounded-[var(--radius-sm)] border p-2.5 text-[11px]"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                >
                  {watcher.lastOutput}
                </pre>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SkillsSubPanel() {
  const [skills, setSkills] = useState<AgentSkillRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    setLoading(true);
    void invokeCommand<AgentSkillRecord[]>('db_list_agent_skills')
      .then((list) => {
        if (!cancelled) setSkills(list);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatus(null);
    const cleanName = name.trim();
    const cleanContent = content.trim();
    if (!cleanName || !cleanContent) {
      setError('Skill name and instructions are required.');
      return;
    }
    setBusy(true);
    try {
      let created: AgentSkillRecord;
      if (isTauriRuntime()) {
        created = await invokeCommand<AgentSkillRecord>('db_upsert_agent_skill', {
          input: {
            id: null,
            name: cleanName,
            description: description.trim(),
            content: cleanContent,
            enabled: true,
          },
        });
      } else {
        created = {
          id: `skill-${Date.now()}`,
          name: cleanName,
          description: description.trim(),
          content: cleanContent,
          enabled: true,
          createdAt: Date.now(),
        };
      }
      setSkills((prev) => [created, ...prev]);
      setName('');
      setDescription('');
      setContent('');
      setStatus(`Saved skill "${created.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = async (skill: AgentSkillRecord) => {
    setError(null);
    try {
      const nextEnabled = !skill.enabled;
      if (isTauriRuntime()) {
        const updated = await invokeCommand<AgentSkillRecord>('db_upsert_agent_skill', {
          input: {
            id: skill.id,
            name: skill.name,
            description: skill.description,
            content: skill.content,
            enabled: nextEnabled,
          },
        });
        setSkills((prev) => prev.map((s) => (s.id === skill.id ? updated : s)));
      } else {
        setSkills((prev) => prev.map((s) => (s.id === skill.id ? { ...s, enabled: nextEnabled } : s)));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      if (isTauriRuntime()) {
        await invokeCommand<void>('db_delete_agent_skill', { id });
      }
      setSkills((prev) => prev.filter((s) => s.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <StatusBanner message={status} />
      <ErrorBanner message={error} />

      <GithubSkillsModal
        inline
        onSkillInstalled={(created) => {
          setSkills((prev) => [created, ...prev]);
          setStatus(`Installed skill "${created.name}" from GitHub.`);
        }}
      />

      <form
        onSubmit={(e) => void handleAdd(e)}
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          Add Agent Skill
        </h3>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor="skill-name" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              Skill name
            </label>
            <input
              id="skill-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Safe SQL Migration"
              className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="skill-desc" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              Description
            </label>
            <input
              id="skill-desc"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="When and why to apply this skill"
              className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="skill-content" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
            Instructions
          </label>
          <textarea
            id="skill-content"
            rows={3}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Step-by-step playbook for the agent..."
            className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          />
        </div>
        <div>
          <button
            type="submit"
            disabled={busy}
            className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            Add Skill
          </button>
        </div>
      </form>

      {loading ? (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          Loading skills...
        </p>
      ) : skills.length === 0 ? (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          No agent skills saved yet.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {skills.map((skill) => (
            <li
              key={skill.id}
              className="flex items-start justify-between gap-3 rounded-[var(--radius-md)] border p-3.5"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {skill.name}
                </span>
                {skill.description && (
                  <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    {skill.description}
                  </span>
                )}
                <p className="whitespace-pre-wrap text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  {skill.content}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  aria-pressed={skill.enabled}
                  onClick={() => void handleToggle(skill)}
                  className="rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium"
                  style={{
                    backgroundColor: skill.enabled ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                    borderColor: skill.enabled ? 'var(--accent)' : 'var(--border-subtle)',
                    color: skill.enabled ? 'var(--accent-link)' : 'var(--text-muted)',
                  }}
                >
                  {skill.enabled ? 'Enabled' : 'Disabled'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDelete(skill.id)}
                  className="rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AllowedCommandsSubPanel() {
  const [items, setItems] = useState<AllowedCommandRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [prefix, setPrefix] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    setLoading(true);
    void invokeCommand<AllowedCommandRecord[]>('db_list_allowed_commands')
      .then((list) => {
        if (!cancelled) setItems(list);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatus(null);
    const trimmed = prefix.trim();
    if (!trimmed) {
      setError('Command prefix is required.');
      return;
    }
    setBusy(true);
    try {
      let created: AllowedCommandRecord;
      if (isTauriRuntime()) {
        created = await invokeCommand<AllowedCommandRecord>('db_add_allowed_command', {
          prefix: trimmed,
        });
      } else {
        created = {
          id: `cmd-${Date.now()}`,
          prefix: trimmed,
          createdAt: Date.now(),
        };
      }
      setItems((prev) => [created, ...prev]);
      setPrefix('');
      setStatus(`Added allowed command prefix "${created.prefix}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      if (isTauriRuntime()) {
        await invokeCommand<void>('db_delete_allowed_command', { id });
      }
      setItems((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <StatusBanner message={status} />
      <ErrorBanner message={error} />

      <form
        onSubmit={(e) => void handleAdd(e)}
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          Add Auto-Allowed Command Prefix
        </h3>
        <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
          Commands matching these prefixes run without a confirmation prompt. Shell chaining and
          subexpressions are always blocked for safety.
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex min-w-[220px] flex-1 flex-col gap-1">
            <label htmlFor="allowed-command-prefix" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              Command prefix
            </label>
            <input
              id="allowed-command-prefix"
              type="text"
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
              placeholder="e.g. git status, cargo test, npm test"
              className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            Add Prefix
          </button>
        </div>
      </form>

      {loading ? (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          Loading allowed commands...
        </p>
      ) : items.length === 0 ? (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          No allowed command prefixes configured yet. Every shell command will ask for approval.
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-3 py-2"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <code className="font-mono-telemetry text-xs" style={{ color: 'var(--text-primary)' }}>
                {item.prefix}
              </code>
              <button
                type="button"
                onClick={() => void handleDelete(item.id)}
                className="rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SubAgentsSubPanel() {
  const [subAgents, setSubAgents] = useState<SubAgentRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [modelId, setModelId] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    setLoading(true);
    void invokeCommand<SubAgentRecord[]>('db_list_sub_agents')
      .then((list) => {
        if (!cancelled) setSubAgents(list);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatus(null);
    const cleanName = name.trim();
    const cleanPrompt = systemPrompt.trim();
    if (!cleanName || !cleanPrompt) {
      setError('Sub-agent name and system prompt are required.');
      return;
    }
    setBusy(true);
    try {
      const cleanModel = modelId.trim() || null;
      let created: SubAgentRecord;
      if (isTauriRuntime()) {
        created = await invokeCommand<SubAgentRecord>('db_upsert_sub_agent', {
          input: {
            id: null,
            name: cleanName,
            description: description.trim(),
            modelId: cleanModel,
            systemPrompt: cleanPrompt,
            enabled: true,
          },
        });
      } else {
        created = {
          id: `sub-${Date.now()}`,
          name: cleanName,
          description: description.trim(),
          modelId: cleanModel,
          systemPrompt: cleanPrompt,
          enabled: true,
          createdAt: Date.now(),
        };
      }
      setSubAgents((prev) => [created, ...prev]);
      setName('');
      setDescription('');
      setModelId('');
      setSystemPrompt('');
      setStatus(`Saved sub-agent "${created.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = async (item: SubAgentRecord) => {
    setError(null);
    try {
      const nextEnabled = !item.enabled;
      if (isTauriRuntime()) {
        const updated = await invokeCommand<SubAgentRecord>('db_upsert_sub_agent', {
          input: {
            id: item.id,
            name: item.name,
            description: item.description,
            modelId: item.modelId ?? null,
            systemPrompt: item.systemPrompt,
            enabled: nextEnabled,
          },
        });
        setSubAgents((prev) => prev.map((s) => (s.id === item.id ? updated : s)));
      } else {
        setSubAgents((prev) => prev.map((s) => (s.id === item.id ? { ...s, enabled: nextEnabled } : s)));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      if (isTauriRuntime()) {
        await invokeCommand<void>('db_delete_sub_agent', { id });
      }
      setSubAgents((prev) => prev.filter((s) => s.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <StatusBanner message={status} />
      <ErrorBanner message={error} />

      <form
        onSubmit={(e) => void handleAdd(e)}
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          Add Sub-agent
        </h3>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor="subagent-name" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              Sub-agent name
            </label>
            <input
              id="subagent-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Security Auditor"
              className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="subagent-model" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              Model override (optional)
            </label>
            <input
              id="subagent-model"
              type="text"
              value={modelId}
              onChange={(e) => setModelId(e.target.value)}
              placeholder="Defaults to active model"
              className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="subagent-desc" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
            Description
          </label>
          <input
            id="subagent-desc"
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Reviews diffs for injection risks and unsafe shell calls"
            className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="subagent-prompt" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
            System prompt
          </label>
          <textarea
            id="subagent-prompt"
            rows={3}
            value={systemPrompt}
            onChange={(e) => setSystemPrompt(e.target.value)}
            placeholder="Instructions for this sub-agent..."
            className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          />
        </div>
        <div>
          <button
            type="submit"
            disabled={busy}
            className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            Add Sub-agent
          </button>
        </div>
      </form>

      {loading ? (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          Loading sub-agents...
        </p>
      ) : subAgents.length === 0 ? (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          No sub-agents configured yet.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {subAgents.map((item) => (
            <li
              key={item.id}
              className="flex items-start justify-between gap-3 rounded-[var(--radius-md)] border p-3.5"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {item.name}
                  </span>
                  {item.modelId && (
                    <span
                      className="font-mono-telemetry rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[10px]"
                      style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    >
                      {item.modelId}
                    </span>
                  )}
                </div>
                {item.description && (
                  <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    {item.description}
                  </span>
                )}
                <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  {item.systemPrompt}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  aria-pressed={item.enabled}
                  onClick={() => void handleToggle(item)}
                  className="rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium"
                  style={{
                    backgroundColor: item.enabled ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                    borderColor: item.enabled ? 'var(--accent)' : 'var(--border-subtle)',
                    color: item.enabled ? 'var(--accent-link)' : 'var(--text-muted)',
                  }}
                >
                  {item.enabled ? 'Enabled' : 'Disabled'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDelete(item.id)}
                  className="rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SearchProviderSubPanel() {
  const [provider, setProvider] = useState('disabled');
  const [providerUrl, setProviderUrl] = useState('');
  const [testQuery, setTestQuery] = useState('kiln local ai');
  const [testOutput, setTestOutput] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    setLoading(true);
    void Promise.all([
      invokeCommand<string | null>('db_get_setting', { key: 'search_provider' }),
      invokeCommand<string | null>('db_get_setting', { key: 'search_provider_url' }),
    ])
      .then(([savedProvider, savedUrl]) => {
        if (cancelled) return;
        if (savedProvider) setProvider(savedProvider);
        if (savedUrl) setProviderUrl(savedUrl);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatus(null);
    if (provider === 'searxng' && !providerUrl.trim()) {
      setError('SearXNG base URL is required when SearXNG is selected.');
      return;
    }
    setSaving(true);
    try {
      if (isTauriRuntime()) {
        await invokeCommand<void>('db_set_setting', { key: 'search_provider', value: provider });
        await invokeCommand<void>('db_set_setting', {
          key: 'search_provider_url',
          value: providerUrl.trim(),
        });
      }
      setStatus('Search provider settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setError(null);
    setStatus(null);
    setTestOutput(null);
    setTesting(true);
    try {
      if (isTauriRuntime()) {
        const res = await invokeCommand<string>('test_search_provider', {
          provider,
          url: provider === 'searxng' ? providerUrl.trim() || null : null,
          query: testQuery.trim() || 'kiln local ai',
        });
        setTestOutput(res);
      } else {
        setTestOutput('Desktop runtime is required to test live web search.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <StatusBanner message={status} />
      <ErrorBanner message={error} />

      <form
        onSubmit={(e) => void handleSave(e)}
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        {loading && (
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Loading search configuration...
          </p>
        )}
        <div className="flex flex-col gap-1">
          <label htmlFor="search-provider-select" className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
            Search provider
          </label>
          <select
            id="search-provider-select"
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
            className="max-w-sm rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          >
            <option value="disabled">Disabled (Offline only)</option>
            <option value="duckduckgo">DuckDuckGo</option>
            <option value="searxng">SearXNG (Self-hosted)</option>
          </select>
        </div>

        {provider === 'searxng' && (
          <div className="flex flex-col gap-1">
            <label htmlFor="search-provider-url" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              SearXNG base URL
            </label>
            <input
              id="search-provider-url"
              type="url"
              value={providerUrl}
              onChange={(e) => setProviderUrl(e.target.value)}
              placeholder="http://127.0.0.1:8080"
              className="font-mono-telemetry max-w-md rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
          </div>
        )}

        <div>
          <button
            type="submit"
            disabled={saving}
            className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            Save Search Settings
          </button>
        </div>
      </form>

      <div
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          Test Search Provider
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            aria-label="Test search query"
            value={testQuery}
            onChange={(e) => setTestQuery(e.target.value)}
            className="min-w-[200px] flex-1 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          />
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTest()}
            className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60"
            style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          >
            {testing ? 'Testing...' : 'Test Search'}
          </button>
        </div>
        {testOutput && (
          <pre
            className="font-mono-telemetry max-h-56 overflow-auto whitespace-pre-wrap rounded-[var(--radius-sm)] border p-3 text-[11px]"
            style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          >
            {testOutput}
          </pre>
        )}
      </div>
    </div>
  );
}

const DEFAULT_BLOCKED_WINDOWS_NOTE =
  'Password managers, terminals, shells, and OS security or UAC dialogs are permanently blocked.';

function ComputerControlSubPanel() {
  const [enabled, setEnabled] = useState(false);
  const [allowedApps, setAllowedApps] = useState<string[]>([]);
  const [activeWindowTitle, setActiveWindowTitle] = useState('');
  const [blockedNote, setBlockedNote] = useState(DEFAULT_BLOCKED_WINDOWS_NOTE);
  const [appInput, setAppInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [screenshotLoading, setScreenshotLoading] = useState(false);
  const [screenshot, setScreenshot] = useState<ComputerScreenshotResult | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    setLoading(true);
    void invokeCommand<ComputerControlStatus>('computer_get_status')
      .then((res) => {
        if (cancelled || !res) return;
        setEnabled(res.enabled);
        setAllowedApps(res.allowedApps ?? []);
        setActiveWindowTitle(res.activeWindowTitle ?? '');
        if (res.blockedWindowsNote) {
          setBlockedNote(res.blockedWindowsNote);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleToggleEnabled = async () => {
    const nextEnabled = !enabled;
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      if (isTauriRuntime()) {
        const res = await invokeCommand<ComputerControlStatus>('computer_set_enabled', {
          enabled: nextEnabled,
        });
        setEnabled(res?.enabled ?? nextEnabled);
        if (res?.allowedApps) setAllowedApps(res.allowedApps);
        if (typeof res?.activeWindowTitle === 'string') {
          setActiveWindowTitle(res.activeWindowTitle);
        }
      } else {
        setEnabled(nextEnabled);
      }
      if (!nextEnabled) {
        setScreenshot(null);
      }
      setStatus(
        nextEnabled
          ? 'Computer Control (Beta) enabled. Every action still requires explicit approval.'
          : 'Computer Control (Beta) disabled.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleAddApp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatus(null);
    const clean = appInput.trim().toLowerCase();
    if (!clean) {
      setError('Enter an app name or window title substring first.');
      return;
    }
    if (allowedApps.includes(clean)) {
      setAppInput('');
      return;
    }
    const nextApps = [...allowedApps, clean];
    setSaving(true);
    try {
      if (isTauriRuntime()) {
        const res = await invokeCommand<ComputerControlStatus>('computer_set_allowed_apps', {
          apps: nextApps,
        });
        setAllowedApps(res?.allowedApps ?? nextApps);
      } else {
        setAllowedApps(nextApps);
      }
      setAppInput('');
      setStatus(`Added "${clean}" to approved apps.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveApp = async (target: string) => {
    setError(null);
    setStatus(null);
    const nextApps = allowedApps.filter((app) => app !== target);
    setSaving(true);
    try {
      if (isTauriRuntime()) {
        const res = await invokeCommand<ComputerControlStatus>('computer_set_allowed_apps', {
          apps: nextApps,
        });
        setAllowedApps(res?.allowedApps ?? nextApps);
      } else {
        setAllowedApps(nextApps);
      }
      setStatus(`Removed "${target}" from approved apps.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleTestScreenshot = async () => {
    if (!enabled) return;
    setScreenshotLoading(true);
    setError(null);
    setStatus(null);
    try {
      if (isTauriRuntime()) {
        const res = await invokeCommand<ComputerScreenshotResult>('computer_capture_screenshot');
        setScreenshot(res);
        setActiveWindowTitle(res.activeWindowTitle ?? '');
        if (res.blocked) {
          setError(
            `Active window "${res.activeWindowTitle}" is protected by the safety blocklist. Switch to an allowed window and try again.`,
          );
        } else {
          setStatus(`Captured ${res.width}x${res.height} preview.`);
        }
      } else {
        setStatus('Desktop screenshot capture requires the Kiln desktop app runtime.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScreenshotLoading(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <StatusBanner message={status} />
      <ErrorBanner message={error} />

      <div
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              Desktop Control Gate
            </h3>
            <span
              className="font-mono-telemetry rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[10px] font-semibold uppercase"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent)',
                color: 'var(--accent-link)',
              }}
            >
              Beta
            </span>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label="Enable Computer Control (Beta)"
            disabled={loading || saving}
            onClick={() => void handleToggleEnabled()}
            className="flex items-center gap-2 rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
            style={{
              backgroundColor: enabled ? 'var(--accent)' : 'var(--bg-canvas)',
              borderColor: enabled ? 'var(--accent)' : 'var(--border-strong)',
              color: enabled ? 'var(--accent-fg)' : 'var(--text-primary)',
            }}
          >
            <span>{enabled ? 'Enabled' : 'Disabled (Default)'}</span>
          </button>
        </div>

        <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          Computer Control is OFF by default. When enabled, the local agent can request a primary
          screen preview or a single mouse/keyboard action. Every screenshot and input action pauses
          for your explicit approval in the Permission Card and is never auto-approved.
        </p>

        <div
          className="rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-secondary)',
          }}
        >
          <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
            Permanent safety blocklist:{' '}
          </span>
          <span>{blockedNote}</span>
        </div>

        {loading && (
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Loading Computer Control status...
          </p>
        )}
      </div>

      <div
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex flex-col gap-0.5">
          <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            Approved Apps Allowlist
          </h3>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Leave empty to prompt for any non-blocked window, or add lowercase app/window title
            substrings (for example: notepad, figma, blender) to restrict actions to matching apps.
          </p>
        </div>

        <form onSubmit={(e) => void handleAddApp(e)} className="flex flex-wrap items-end gap-2">
          <div className="flex min-w-[220px] flex-1 flex-col gap-1">
            <label
              htmlFor="computer-allowed-app"
              className="text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              App or window title substring
            </label>
            <input
              id="computer-allowed-app"
              type="text"
              value={appInput}
              onChange={(e) => setAppInput(e.target.value)}
              placeholder="e.g. notepad, figma, blender"
              className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
          <button
            type="submit"
            disabled={saving}
            className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            Add App
          </button>
        </form>

        {allowedApps.length === 0 ? (
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            No app restrictions configured. Any non-blocked window can be targeted after explicit
            approval.
          </p>
        ) : (
          <ul className="flex flex-wrap gap-2" aria-label="Approved apps">
            {allowedApps.map((app) => (
              <li
                key={app}
                className="flex items-center gap-2 rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <span className="font-mono-telemetry">{app}</span>
                <button
                  type="button"
                  disabled={saving}
                  aria-label={`Remove ${app}`}
                  onClick={() => void handleRemoveApp(app)}
                  className="rounded px-1 py-0.5 text-[11px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                  style={{ color: 'var(--status-err)' }}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              Screenshot Preview Test
            </h3>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Verify local screen capture and active window detection (max 1280px wide).
            </p>
          </div>
          <button
            type="button"
            disabled={!enabled || screenshotLoading}
            onClick={() => void handleTestScreenshot()}
            className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            {screenshotLoading ? 'Capturing...' : 'Test Screenshot'}
          </button>
        </div>

        {activeWindowTitle && (
          <p className="font-mono-telemetry text-xs" style={{ color: 'var(--text-secondary)' }}>
            Active window: {activeWindowTitle}
          </p>
        )}

        {screenshot && !screenshot.blocked && screenshot.base64Png && (
          <div className="flex flex-col gap-1.5">
            <img
              src={`data:image/png;base64,${screenshot.base64Png}`}
              alt="Captured desktop screenshot preview"
              width={screenshot.width}
              height={screenshot.height}
              className="max-h-56 w-auto rounded-[var(--radius-sm)] border object-contain"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
            <span className="font-mono-telemetry text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {screenshot.width} x {screenshot.height} px
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

export function AgentSettingsPanel() {
  const agentSubSection = useAppStore((s) => s.agentSubSection);
  const setAgentSubSection = useAppStore((s) => s.setAgentSubSection);

  const [confirmResetAgent, setConfirmResetAgent] = useState(false);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetStatus, setResetStatus] = useState<string | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);

  const handleResetAgent = async () => {
    setResetError(null);
    setResetStatus(null);
    setResetBusy(true);
    try {
      if (isTauriRuntime()) {
        await invokeCommand<void>('reset_agent_settings_to_defaults');
      }
      setConfirmResetAgent(false);
      setResetStatus('Agent settings reset to defaults. Your personas, memories, conversations, workflows, and MCP servers were kept.');
    } catch (err) {
      setResetError(err instanceof Error ? err.message : String(err));
    } finally {
      setResetBusy(false);
    }
  };

  const handleResetAll = async () => {
    setResetError(null);
    setResetStatus(null);
    setResetBusy(true);
    try {
      if (isTauriRuntime()) {
        await invokeCommand<void>('reset_all_settings_safe');
      }
      setConfirmResetAll(false);
      setResetStatus('All settings reset to defaults. Your personas, memories, conversations, workflows, and MCP servers were kept.');
    } catch (err) {
      setResetError(err instanceof Error ? err.message : String(err));
    } finally {
      setResetBusy(false);
    }
  };

  if (agentSubSection === 'overview') {
    return (
      <div className="flex flex-col gap-5">
        <StatusBanner message={resetStatus} />
        <ErrorBanner message={resetError} />

        <div
          className="flex flex-col divide-y overflow-hidden rounded-[var(--radius-md)] border"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          {AGENT_SUB_SECTIONS.map((section) => (
            <button
              key={section.id}
              type="button"
              onClick={() => setAgentSubSection(section.id)}
              className="flex w-full items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-[var(--bg-surface-hover)]"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                  {section.label}
                </span>
                <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {section.description}
                </span>
              </div>
              <svg
                aria-hidden="true"
                viewBox="0 0 16 16"
                className="h-4 w-4 shrink-0"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                style={{ color: 'var(--text-muted)' }}
              >
                <path d="M6 3.5L10.5 8L6 12.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          ))}
        </div>

        <div
          className="flex flex-col gap-4 rounded-[var(--radius-md)] border p-4"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Reset Agent to defaults
                </h2>
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  Restores agent permission policy, max turns, search provider, and allowed commands.
                </p>
              </div>
              {!confirmResetAgent && (
                <button
                  type="button"
                  disabled={resetBusy}
                  onClick={() => {
                    setConfirmResetAll(false);
                    setConfirmResetAgent(true);
                  }}
                  className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--status-err)',
                    color: 'var(--status-err)',
                  }}
                >
                  Reset Agent to defaults
                </button>
              )}
            </div>

            {confirmResetAgent && (
              <div
                className="flex flex-col gap-2 rounded-[var(--radius-sm)] border p-3"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--status-err)' }}
              >
                <p className="text-xs" style={{ color: 'var(--text-primary)' }}>
                  This resets agent permission policy, max turns, search provider, and allowed
                  commands. Your personas, memories, conversations, workflows, and MCP servers are
                  kept.
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={resetBusy}
                    onClick={() => void handleResetAgent()}
                    className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-semibold disabled:opacity-60"
                    style={{
                      backgroundColor: 'var(--status-err)',
                      borderColor: 'var(--status-err)',
                      color: '#FFFFFF',
                    }}
                  >
                    Confirm Reset Agent
                  </button>
                  <button
                    type="button"
                    disabled={resetBusy}
                    onClick={() => setConfirmResetAgent(false)}
                    className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>

          <div
            className="flex flex-col gap-2 border-t pt-4"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Reset all settings
                </h2>
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  Clears all saved app preferences and allowed commands while preserving your data.
                </p>
              </div>
              {!confirmResetAll && (
                <button
                  type="button"
                  disabled={resetBusy}
                  onClick={() => {
                    setConfirmResetAgent(false);
                    setConfirmResetAll(true);
                  }}
                  className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--status-err)',
                    color: 'var(--status-err)',
                  }}
                >
                  Reset all settings
                </button>
              )}
            </div>

            {confirmResetAll && (
              <div
                className="flex flex-col gap-2 rounded-[var(--radius-sm)] border p-3"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--status-err)' }}
              >
                <p className="text-xs" style={{ color: 'var(--text-primary)' }}>
                  This resets all application settings and allowed commands to defaults. Your
                  personas, memories, conversations, workflows, and MCP servers are kept.
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={resetBusy}
                    onClick={() => void handleResetAll()}
                    className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-semibold disabled:opacity-60"
                    style={{
                      backgroundColor: 'var(--status-err)',
                      borderColor: 'var(--status-err)',
                      color: '#FFFFFF',
                    }}
                  >
                    Confirm Reset All
                  </button>
                  <button
                    type="button"
                    disabled={resetBusy}
                    onClick={() => setConfirmResetAll(false)}
                    className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const activeMeta = AGENT_SUB_SECTIONS.find((s) => s.id === agentSubSection);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <button
          type="button"
          onClick={() => setAgentSubSection('overview')}
          className="flex w-fit items-center gap-1.5 rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
        >
          <span aria-hidden="true">&lt;-</span>
          <span>Back to Agent overview</span>
        </button>

        {activeMeta && (
          <div className="flex flex-col gap-0.5">
            <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
              {activeMeta.label}
            </h2>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              {activeMeta.description}
            </p>
          </div>
        )}
      </div>

      {agentSubSection === 'personas' && <PersonasSubPanel />}
      {agentSubSection === 'memory' && <MemorySubPanel />}
      {agentSubSection === 'permissions' && <PermissionsSubPanel />}
      {agentSubSection === 'changes' && <ChangesSubPanel />}
      {agentSubSection === 'watchers' && <WatchersSubPanel />}
      {agentSubSection === 'skills' && <SkillsSubPanel />}
      {agentSubSection === 'allowedCommands' && <AllowedCommandsSubPanel />}
      {agentSubSection === 'subAgents' && <SubAgentsSubPanel />}
      {agentSubSection === 'searchProvider' && <SearchProviderSubPanel />}
      {agentSubSection === 'computerControl' && <ComputerControlSubPanel />}
    </div>
  );
}
