import { useEffect, useState } from 'react';
import { invokeCommand } from '../../lib/ipc';
import type {
  AgentSkillRecord,
  DiscoveredGithubMcp,
  DiscoveredGithubSkill,
  GithubRepoPreview,
  McpServerRecord,
} from '../../types/kiln';

interface PopularMcpPreset {
  id: string;
  name: string;
  description: string;
  command: string;
  args: string[];
}

interface PopularSkillRepoPreset {
  id: string;
  label: string;
  repo: string;
  description: string;
}

const POPULAR_MCP_PLUGINS: ReadonlyArray<PopularMcpPreset> = [
  {
    id: 'playwright-mcp',
    name: 'Playwright Browser MCP',
    description: 'Automate browser navigation, screenshots, and web UI interactions.',
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest'],
  },
  {
    id: 'web-fetch-mcp',
    name: 'Web Fetch MCP',
    description: 'Fetch web pages and convert HTML to clean Markdown for agents.',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-fetch'],
  },
  {
    id: 'git-tools-mcp',
    name: 'Git Tools MCP',
    description: 'Inspect git status, diffs, commits, and branches in local repositories.',
    command: 'uvx',
    args: ['mcp-server-git'],
  },
  {
    id: 'filesystem-mcp',
    name: 'Filesystem MCP',
    description: 'Read, search, and manage local project files with scoped access.',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
  },
];

const POPULAR_SKILL_REPOS: ReadonlyArray<PopularSkillRepoPreset> = [
  {
    id: 'anthropics-skills',
    label: 'anthropics/skills',
    repo: 'anthropics/skills',
    description: 'Official collection of reusable SKILL.md agent playbooks.',
  },
  {
    id: 'obra-superpowers',
    label: 'obra/superpowers',
    repo: 'obra/superpowers',
    description: 'Software engineering workflows for debugging, planning, and TDD.',
  },
];

export interface GithubSkillsInstallerProps {
  /** When true, renders as an inline card (used in Settings -> Agent -> Skills). */
  inline?: boolean;
  /** Controls visibility when rendered as a modal overlay. */
  isOpen?: boolean;
  /** Called when closing the modal overlay. */
  onClose?: () => void;
  /** Called after a skill is saved to SQLite. */
  onSkillInstalled?: (skill: AgentSkillRecord) => void;
  /** Called after an MCP plugin is saved to SQLite. */
  onMcpInstalled?: (server: McpServerRecord) => void;
}

export function GithubSkillsModal({
  inline = false,
  isOpen = true,
  onClose,
  onSkillInstalled,
  onMcpInstalled,
}: GithubSkillsInstallerProps) {
  const [repoInput, setRepoInput] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [preview, setPreview] = useState<GithubRepoPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [installingSkillUrl, setInstallingSkillUrl] = useState<string | null>(null);
  const [installedSkillUrls, setInstalledSkillUrls] = useState<Record<string, boolean>>({});
  const [installingMcpKey, setInstallingMcpKey] = useState<string | null>(null);
  const [installedMcpKeys, setInstalledMcpKeys] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (inline || !isOpen || !onClose) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [inline, isOpen, onClose]);

  if (!inline && !isOpen) {
    return null;
  }

  const runInspect = async (targetUrl: string) => {
    const clean = targetUrl.trim();
    if (!clean) {
      setError('Enter a GitHub repository (owner/repo or https://github.com/owner/repo).');
      return;
    }
    setInspecting(true);
    setError(null);
    setStatus(null);
    try {
      const result = await invokeCommand<GithubRepoPreview>('github_inspect_repo', {
        url: clean,
      });
      setPreview(result);
      const skillCount = result.skills.length;
      const hasMcp = Boolean(result.mcpPlugin);
      if (skillCount === 0 && !hasMcp) {
        setStatus(`Inspected ${result.repoId} (${result.branch}): no SKILL.md or MCP package found.`);
      } else {
        const parts: string[] = [];
        if (skillCount > 0) {
          parts.push(`${skillCount} skill${skillCount === 1 ? '' : 's'}`);
        }
        if (hasMcp) {
          parts.push('1 MCP plugin');
        }
        setStatus(`Found ${parts.join(' and ')} in ${result.repoId} (${result.branch}).`);
      }
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInspecting(false);
    }
  };

  const handleInspectSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    void runInspect(repoInput);
  };

  const handleInstallSkill = async (skill: DiscoveredGithubSkill) => {
    setInstallingSkillUrl(skill.rawUrl);
    setError(null);
    setStatus(null);
    try {
      const saved = await invokeCommand<AgentSkillRecord>('github_install_skill', {
        rawUrl: skill.rawUrl,
        fallbackName: skill.name,
      });
      setInstalledSkillUrls((prev) => ({ ...prev, [skill.rawUrl]: true }));
      setStatus(`Installed skill "${saved.name}". It is now active in Chat and Code Agent.`);
      onSkillInstalled?.(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingSkillUrl(null);
    }
  };

  const handleInstallMcp = async (
    key: string,
    plugin: Pick<DiscoveredGithubMcp, 'name' | 'command' | 'args'>,
  ) => {
    setInstallingMcpKey(key);
    setError(null);
    setStatus(null);
    try {
      const saved = await invokeCommand<McpServerRecord>('github_install_mcp_plugin', {
        name: plugin.name,
        command: plugin.command,
        args: plugin.args,
      });
      setInstalledMcpKeys((prev) => ({ ...prev, [key]: true }));
      setStatus(`Installed MCP plugin "${saved.name}".`);
      onMcpInstalled?.(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingMcpKey(null);
    }
  };

  const body = (
    <div className="flex flex-col gap-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            Import Skills &amp; MCP Plugins from GitHub
          </h3>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Inspect any public GitHub repository for SKILL.md playbooks or MCP server packages and
            install them in one click.
          </p>
        </div>
        {!inline && onClose && (
          <button
            type="button"
            aria-label="Close GitHub installer"
            onClick={onClose}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border text-xs font-semibold transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            x
          </button>
        )}
      </div>

      <form onSubmit={handleInspectSubmit} className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          aria-label="GitHub repository URL"
          value={repoInput}
          onChange={(e) => setRepoInput(e.target.value)}
          placeholder="Paste GitHub repo URL (e.g. owner/repo or https://github.com/owner/repo)"
          className="font-mono-telemetry min-w-[220px] flex-1 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
          style={{
            backgroundColor: 'var(--bg-input)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
        />
        <button
          type="submit"
          disabled={inspecting}
          className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
          style={{
            backgroundColor: 'var(--accent)',
            color: 'var(--accent-fg)',
          }}
        >
          {inspecting ? 'Inspecting...' : 'Inspect Repo'}
        </button>
      </form>

      {status && (
        <p
          role="status"
          className="rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--diff-add-bg)',
            borderColor: 'var(--status-ok)',
            color: 'var(--diff-add-text)',
          }}
        >
          {status}
        </p>
      )}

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

      {preview && (
        <div
          className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-3"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono-telemetry text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
              {preview.repoId}
            </span>
            <span
              className="font-mono-telemetry rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[10px]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-muted)',
              }}
            >
              branch: {preview.branch}
            </span>
          </div>

          {preview.skills.length > 0 && (
            <div className="flex flex-col gap-2">
              <span
                className="text-[10px] font-semibold tracking-wider uppercase"
                style={{ color: 'var(--text-muted)' }}
              >
                Discovered Skills ({preview.skills.length})
              </span>
              <ul className="flex max-h-56 flex-col gap-2 overflow-y-auto">
                {preview.skills.map((skill) => {
                  const isInstalled = Boolean(installedSkillUrls[skill.rawUrl]);
                  const isInstalling = installingSkillUrl === skill.rawUrl;
                  return (
                    <li
                      key={skill.rawUrl}
                      className="flex items-start justify-between gap-3 rounded-[var(--radius-sm)] border p-2.5"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {skill.name}
                        </span>
                        {skill.description && (
                          <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                            {skill.description}
                          </span>
                        )}
                        <span className="font-mono-telemetry truncate text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          {skill.path}
                        </span>
                      </div>
                      <div className="shrink-0">
                        {isInstalled ? (
                          <span
                            className="inline-block rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-semibold"
                            style={{
                              backgroundColor: 'var(--diff-add-bg)',
                              borderColor: 'var(--status-ok)',
                              color: 'var(--diff-add-text)',
                            }}
                          >
                            Installed
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={isInstalling}
                            onClick={() => void handleInstallSkill(skill)}
                            className="rounded-[var(--radius-sm)] px-2.5 py-1 text-[11px] font-semibold transition-colors disabled:opacity-60"
                            style={{
                              backgroundColor: 'var(--accent)',
                              color: 'var(--accent-fg)',
                            }}
                          >
                            {isInstalling ? 'Installing...' : 'Install Skill'}
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {preview.mcpPlugin && (
            <div className="flex flex-col gap-2">
              <span
                className="text-[10px] font-semibold tracking-wider uppercase"
                style={{ color: 'var(--text-muted)' }}
              >
                Discovered MCP Plugin
              </span>
              <div
                className="flex items-start justify-between gap-3 rounded-[var(--radius-sm)] border p-2.5"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {preview.mcpPlugin.name}
                  </span>
                  <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    {preview.mcpPlugin.description}
                  </span>
                  <code
                    className="font-mono-telemetry mt-0.5 truncate rounded px-1.5 py-0.5 text-[10px]"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      color: 'var(--text-muted)',
                    }}
                  >
                    {preview.mcpPlugin.command} {preview.mcpPlugin.args.join(' ')}
                  </code>
                </div>
                <div className="shrink-0">
                  {installedMcpKeys[`repo:${preview.mcpPlugin.packageName}`] ? (
                    <span
                      className="inline-block rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-semibold"
                      style={{
                        backgroundColor: 'var(--diff-add-bg)',
                        borderColor: 'var(--status-ok)',
                        color: 'var(--diff-add-text)',
                      }}
                    >
                      Installed
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={installingMcpKey === `repo:${preview.mcpPlugin.packageName}`}
                      onClick={() =>
                        void handleInstallMcp(
                          `repo:${preview.mcpPlugin!.packageName}`,
                          preview.mcpPlugin!,
                        )
                      }
                      className="rounded-[var(--radius-sm)] px-2.5 py-1 text-[11px] font-semibold transition-colors disabled:opacity-60"
                      style={{
                        backgroundColor: 'var(--accent)',
                        color: 'var(--accent-fg)',
                      }}
                    >
                      {installingMcpKey === `repo:${preview.mcpPlugin.packageName}`
                        ? 'Installing...'
                        : 'Install Plugin'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Popular GitHub Skills & Plugins quick-pick list */}
      <div className="flex flex-col gap-2">
        <span
          className="text-[10px] font-semibold tracking-wider uppercase"
          style={{ color: 'var(--text-muted)' }}
        >
          Popular GitHub Skills &amp; Plugins
        </span>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {POPULAR_SKILL_REPOS.map((repo) => (
            <div
              key={repo.id}
              className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border p-2.5"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="font-mono-telemetry truncate text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {repo.label}
                </span>
                <span className="truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {repo.description}
                </span>
              </div>
              <button
                type="button"
                disabled={inspecting}
                onClick={() => {
                  setRepoInput(repo.repo);
                  void runInspect(repo.repo);
                }}
                className="shrink-0 rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--accent-link)',
                }}
              >
                Inspect
              </button>
            </div>
          ))}

          {POPULAR_MCP_PLUGINS.map((preset) => {
            const key = `preset:${preset.id}`;
            const isInstalled = Boolean(installedMcpKeys[key]);
            const isInstalling = installingMcpKey === key;
            return (
              <div
                key={preset.id}
                className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border p-2.5"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {preset.name}
                  </span>
                  <span className="truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {preset.description}
                  </span>
                </div>
                {isInstalled ? (
                  <span
                    className="shrink-0 rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-semibold"
                    style={{
                      backgroundColor: 'var(--diff-add-bg)',
                      borderColor: 'var(--status-ok)',
                      color: 'var(--diff-add-text)',
                    }}
                  >
                    Installed
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={isInstalling}
                    onClick={() => void handleInstallMcp(key, preset)}
                    className="shrink-0 rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-60"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--accent-link)',
                    }}
                  >
                    {isInstalling ? 'Installing...' : 'Install'}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );

  if (inline) {
    return (
      <section
        aria-label="Import from GitHub"
        className="rounded-[var(--radius-md)] border p-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        {body}
      </section>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Install Skills and MCP Plugins from GitHub"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose?.();
        }
      }}
    >
      <div
        className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-[var(--radius-md)] border p-5"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          boxShadow: 'var(--shadow-popover)',
        }}
      >
        {body}
      </div>
    </div>
  );
}
