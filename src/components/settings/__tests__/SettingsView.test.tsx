import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { SettingsView } from '../SettingsView';
import { ContextualSidebar } from '../../shell/ContextualSidebar';
import { TelemetryBar } from '../../shell/TelemetryBar';
import { useAppStore } from '../../../store/useAppStore';
import * as ipc from '../../../lib/ipc';

describe('SettingsView, LocalApiPanel, and McpServersPanel', () => {
  beforeEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useAppStore.setState({
      activeTab: 'settings',
      sidebarOpen: true,
      theme: 'light',
      settingsCategory: 'general',
      settingsSection: 'general',
      agentSubSection: 'overview',
      localApiStatus: {
        running: false,
        port: 11435,
        token: 'kiln-local-test-token',
        baseUrl: 'http://127.0.0.1:11435/v1',
      },
      telemetry: {
        engineStatus: 'Ready',
        gpuName: 'NVIDIA RTX 4050',
        vramUsedMb: 1024,
        vramTotalMb: 6144,
        ramUsedMb: 4096,
        ramTotalMb: 16384,
        tokensPerSec: 32.5,
        offlineMode: true,
      },
    });
  });

  it('switches Settings categories via ContextualSidebar', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(false);
    const user = userEvent.setup();

    render(
      <div>
        <ContextualSidebar />
        <SettingsView />
      </div>,
    );

    const categories = [
      'General',
      'Appearance',
      'Engines & Local API',
      'MCP Servers',
      'Data & Privacy',
    ];

    for (const label of categories) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }

    await user.click(screen.getByRole('button', { name: 'Appearance' }));
    expect(screen.getByRole('heading', { name: 'Appearance' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Engines & Local API' }));
    expect(screen.getByRole('heading', { name: 'Engines & Local API' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'MCP Servers' }));
    expect(screen.getByRole('heading', { name: 'MCP Servers' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Data & Privacy' }));
    expect(screen.getByRole('heading', { name: 'Data & Privacy' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'General' }));
    expect(screen.getByRole('heading', { name: 'General' })).toBeInTheDocument();
  });

  it('toggles Local API server on/off, displays port & bearer token, and updates TelemetryBar', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd, args) => {
      if (cmd === 'local_api_status') {
        return {
          running: false,
          port: 11435,
          token: 'kiln-local-test-token',
          baseUrl: 'http://127.0.0.1:11435/v1',
        };
      }
      if (cmd === 'local_api_start') {
        const port = (args?.port as number) ?? 11435;
        const token = (args?.token as string) ?? 'kiln-local-test-token';
        return {
          running: true,
          port,
          token,
          baseUrl: `http://127.0.0.1:${port}/v1`,
        };
      }
      if (cmd === 'local_api_stop') {
        return {
          running: false,
          port: 11435,
          token: 'kiln-local-test-token',
          baseUrl: 'http://127.0.0.1:11435/v1',
        };
      }
      if (cmd === 'get_hardware_telemetry') {
        return {
          cpuName: 'Ryzen 7',
          ramTotalMb: 16384,
          ramUsedMb: 4096,
          gpuName: 'NVIDIA RTX 4050',
          vramTotalMb: 6144,
          vramUsedMb: 1024,
        };
      }
      if (cmd === 'db_list_mcp_servers' || cmd === 'mcp_list_tools') {
        return [];
      }
      return null;
    });

    useAppStore.setState({ settingsCategory: 'engines' });
    const user = userEvent.setup();

    render(
      <div>
        <SettingsView />
        <TelemetryBar />
      </div>,
    );

    const portInput = await screen.findByLabelText(/Local API Port/i);
    const tokenInput = screen.getByLabelText(/Bearer Token/i);
    expect(portInput).toHaveValue(11435);
    expect(tokenInput).toHaveValue('kiln-local-test-token');
    expect(screen.getByText('Offline Local')).toBeInTheDocument();

    const startBtn = screen.getByRole('button', { name: /Start Local API/i });
    await user.click(startBtn);

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('local_api_start', {
        port: 11435,
        token: 'kiln-local-test-token',
      });
    });

    expect(await screen.findByText('Local API: :11435')).toBeInTheDocument();

    const stopBtn = screen.getByRole('button', { name: /Stop Local API/i });
    await user.click(stopBtn);

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('local_api_stop');
    });

    expect(await screen.findByText('Offline Local')).toBeInTheDocument();
  });

  it('validates and submits a new stdio MCP server form', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd, args) => {
      if (cmd === 'db_list_mcp_servers') return [];
      if (cmd === 'mcp_list_tools') return [];
      if (cmd === 'db_upsert_mcp_server') {
        const srv = args?.server as {
          name: string;
          command: string;
          argsJson: string;
          envJson: string;
          enabled: boolean;
        };
        return {
          id: 'mcp-1',
          ...srv,
        };
      }
      if (cmd === 'local_api_status') {
        return {
          running: false,
          port: 11435,
          token: 'kiln-local-test-token',
          baseUrl: 'http://127.0.0.1:11435/v1',
        };
      }
      return null;
    });

    useAppStore.setState({ settingsCategory: 'mcp' });
    const user = userEvent.setup();

    render(<SettingsView />);

    const addBtn = await screen.findByRole('button', { name: /Add MCP Server/i });
    await user.click(addBtn);

    expect(await screen.findByRole('alert')).toHaveTextContent(/name and command are required/i);
    expect(invokeSpy).not.toHaveBeenCalledWith('db_upsert_mcp_server', expect.anything());

    await user.type(screen.getByLabelText(/Server Name/i), 'filesystem');
    await user.type(screen.getByLabelText(/^Command/i), 'npx');
    await user.type(screen.getByLabelText(/Arguments/i), '-y @modelcontextprotocol/server-filesystem .');
    await user.click(addBtn);

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('db_upsert_mcp_server', {
        server: {
          id: null,
          name: 'filesystem',
          command: 'npx',
          argsJson: JSON.stringify(['-y', '@modelcontextprotocol/server-filesystem', '.']),
          envJson: '{}',
          enabled: true,
        },
      });
    });

    expect(await screen.findByText('filesystem')).toBeInTheDocument();
  });

  it('renders Quick Presets and adds Playwright Browser MCP server with 1 click', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);
    const savedServers: Array<{
      id: string;
      name: string;
      command: string;
      argsJson: string;
      envJson: string;
      enabled: boolean;
    }> = [];
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd, args) => {
      if (cmd === 'db_list_mcp_servers') return [...savedServers];
      if (cmd === 'mcp_list_tools') return [];
      if (cmd === 'db_upsert_mcp_server') {
        const srv = args?.server as {
          name: string;
          command: string;
          argsJson: string;
          envJson: string;
          enabled: boolean;
        };
        const created = { id: 'mcp-playwright-1', ...srv };
        savedServers.push(created);
        return created;
      }
      return null;
    });

    useAppStore.setState({ settingsCategory: 'mcp', settingsSection: 'mcp' });
    const user = userEvent.setup();

    render(<SettingsView />);

    expect(await screen.findByRole('heading', { name: /Quick Presets/i })).toBeInTheDocument();
    expect(screen.getByText('Playwright Browser')).toBeInTheDocument();

    const addPlaywrightBtn = screen.getByRole('button', {
      name: /Add Preset: Playwright Browser/i,
    });
    await user.click(addPlaywrightBtn);

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('db_upsert_mcp_server', {
        server: {
          id: null,
          name: 'Playwright Browser',
          command: 'npx',
          argsJson: JSON.stringify(['-y', '@playwright/mcp@latest']),
          envJson: '{}',
          enabled: true,
        },
      });
    });

    expect(await screen.findByText('Added')).toBeInTheDocument();
  });

  it('renders Settings -> Agent overview list and nested sidebar sub-items', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(false);
    const user = userEvent.setup();

    render(
      <div>
        <ContextualSidebar />
        <SettingsView />
      </div>,
    );

    const agentBtn = screen.getByRole('button', { name: /^Agent$/i });
    await user.click(agentBtn);

    expect(screen.getByRole('heading', { name: 'Agent' })).toBeInTheDocument();

    const expectedSections = [
      'Personas',
      'Memory',
      'Agent Permissions',
      'Changes by the agent',
      'Watchers',
      'Skills',
      'Allowed commands',
      'Sub-agents',
      'Search Provider',
    ];

    for (const label of expectedSections) {
      // Appears in overview list (and nested sidebar when expanded)
      expect(screen.getAllByRole('button', { name: new RegExp(label, 'i') }).length).toBeGreaterThanOrEqual(2);
    }

    expect(screen.getByRole('button', { name: /Reset Agent to defaults/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reset all settings/i })).toBeInTheDocument();
  });

  it('adds a Memory item via db_upsert_memory', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd, args) => {
      if (cmd === 'db_list_memories') return [];
      if (cmd === 'db_upsert_memory') {
        const input = args?.input as { content: string; category: string; enabled: boolean };
        return {
          id: 'mem-1',
          content: input.content,
          category: input.category,
          enabled: input.enabled,
          createdAt: Date.now(),
        };
      }
      return null;
    });

    useAppStore.setState({ settingsSection: 'agent', agentSubSection: 'overview' });
    const user = userEvent.setup();

    render(<SettingsView />);

    await user.click(screen.getByRole('button', { name: /Memory/i }));
    await user.type(screen.getByLabelText(/Memory content/i), 'Always use TypeScript strict mode');
    await user.selectOptions(screen.getByLabelText(/Category/i), 'coding');
    await user.click(screen.getByRole('button', { name: /Add Memory/i }));

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('db_upsert_memory', {
        input: {
          id: null,
          content: 'Always use TypeScript strict mode',
          category: 'coding',
          enabled: true,
        },
      });
    });

    expect(await screen.findByText('Always use TypeScript strict mode')).toBeInTheDocument();
  });

  it('adds an Allowed Command prefix via db_add_allowed_command', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd, args) => {
      if (cmd === 'db_list_allowed_commands') return [];
      if (cmd === 'db_add_allowed_command') {
        return {
          id: 'cmd-1',
          prefix: args?.prefix as string,
          createdAt: Date.now(),
        };
      }
      return null;
    });

    useAppStore.setState({ settingsSection: 'agent', agentSubSection: 'overview' });
    const user = userEvent.setup();

    render(<SettingsView />);

    await user.click(screen.getByRole('button', { name: /Allowed commands/i }));
    await user.type(screen.getByLabelText(/Command prefix/i), 'git status');
    await user.click(screen.getByRole('button', { name: /Add Prefix/i }));

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('db_add_allowed_command', {
        prefix: 'git status',
      });
    });

    expect(await screen.findByText('git status')).toBeInTheDocument();
  });

  it('switches to Watchers and Search Provider and runs provider test', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd, args) => {
      if (cmd === 'db_list_watchers') {
        return [
          {
            id: 'watch-1',
            name: 'Repo Health',
            prompt: 'Check git status',
            workspacePath: null,
            intervalMinutes: 30,
            enabled: true,
            lastRunAt: null,
            lastOutput: null,
            createdAt: Date.now(),
          },
        ];
      }
      if (cmd === 'run_watcher_now') {
        return {
          id: 'watch-1',
          name: 'Repo Health',
          prompt: 'Check git status',
          workspacePath: null,
          intervalMinutes: 30,
          enabled: true,
          lastRunAt: Date.now(),
          lastOutput: 'Working tree clean.',
          createdAt: Date.now(),
        };
      }
      if (cmd === 'db_get_setting') {
        if (args?.key === 'search_provider') return 'disabled';
        if (args?.key === 'search_provider_url') return '';
        return null;
      }
      if (cmd === 'db_set_setting') return null;
      if (cmd === 'test_search_provider') return '1. Kiln Local AI\n   URL: https://example.com';
      return null;
    });

    useAppStore.setState({ settingsSection: 'agent', agentSubSection: 'overview' });
    const user = userEvent.setup();

    render(
      <div>
        <ContextualSidebar />
        <SettingsView />
      </div>,
    );

    await user.click(screen.getAllByRole('button', { name: /Watchers/i })[0]);
    expect(await screen.findByText('Repo Health')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Run Now/i }));
    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('run_watcher_now', { watcherId: 'watch-1' });
    });
    expect(await screen.findByText('Working tree clean.')).toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: /Search Provider/i })[0]);
    const providerSelect = await screen.findByLabelText(/Search provider/i);
    await user.selectOptions(providerSelect, 'duckduckgo');
    await user.click(screen.getByRole('button', { name: /Save Search Settings/i }));

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('db_set_setting', {
        key: 'search_provider',
        value: 'duckduckgo',
      });
    });

    await user.click(screen.getByRole('button', { name: /Test Search/i }));
    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('test_search_provider', {
        provider: 'duckduckgo',
        url: null,
        query: 'kiln local ai',
      });
    });
    expect(await screen.findByText(/Kiln Local AI/i)).toBeInTheDocument();
  });

  it('requires inline confirmation before invoking reset_agent_settings_to_defaults', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockResolvedValue(null);

    useAppStore.setState({ settingsSection: 'agent', agentSubSection: 'overview' });
    const user = userEvent.setup();

    render(<SettingsView />);

    await user.click(screen.getByRole('button', { name: /Reset Agent to defaults/i }));
    expect(invokeSpy).not.toHaveBeenCalledWith('reset_agent_settings_to_defaults');
    expect(
      screen.getByText(/personas, memories, conversations, workflows, and MCP servers are kept/i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Confirm Reset Agent/i }));
    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('reset_agent_settings_to_defaults');
    });
  });

  it('imports chats JSON file in Data & Privacy and refreshes threads', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);
    const importedThread = {
      id: 'thread-imported-1',
      title: 'Imported Rust Chat',
      mode: 'chat',
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
    };
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd) => {
      if (cmd === 'import_chats_json') {
        return {
          source: 'ChatGPT',
          threadsImported: 3,
          messagesImported: 24,
          skipped: 0,
        };
      }
      if (cmd === 'db_list_threads') {
        return [importedThread];
      }
      if (cmd === 'studio_get_storage_dir') {
        return '';
      }
      return null;
    });

    useAppStore.setState({ settingsCategory: 'data', settingsSection: 'privacy', threads: [] });
    const user = userEvent.setup();

    render(<SettingsView />);

    const sourceSelect = screen.getByLabelText(/Import source/i);
    await user.selectOptions(sourceSelect, 'chatgpt');

    const jsonPayload = JSON.stringify([{ title: 'Imported Rust Chat', mapping: {} }]);
    const file = new File([jsonPayload], 'conversations.json', { type: 'application/json' });
    // Ensure File.prototype.text is available in jsdom if needed.
    if (typeof file.text !== 'function') {
      Object.defineProperty(file, 'text', { value: async () => jsonPayload });
    }

    const fileInput = screen.getByLabelText(/Import chats JSON file/i);
    await user.upload(fileInput, file);

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('import_chats_json', {
        jsonText: jsonPayload,
        sourceHint: 'chatgpt',
      });
    });

    expect(
      await screen.findByText(/Imported 3 threads \(24 messages\) from ChatGPT/i),
    ).toBeInTheDocument();
    expect(useAppStore.getState().threads).toEqual([importedThread]);
  });

  it('renders General settings cards including Generation Defaults, GPU Picker, Chat Backup, Timeouts, and Optional API Keys', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);
    vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd) => {
      if (cmd === 'list_gpu_devices') {
        return [
          { id: 'auto', label: 'Auto (Best Available)', vramTotalMb: null },
          { id: 'gpu:0', label: 'GPU 0: NVIDIA GeForce RTX 4050 (6 GB)', vramTotalMb: 6141 },
          { id: 'cpu', label: 'CPU Only', vramTotalMb: null },
        ];
      }
      if (cmd === 'studio_get_storage_dir') return '';
      return null;
    });

    useAppStore.setState({ settingsCategory: 'general', settingsSection: 'general' });
    render(<SettingsView />);

    expect(screen.getByRole('heading', { name: 'Generation Defaults' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Hardware (GPU Picker)' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Chat Backup' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Timeouts' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Optional External API Keys' })).toBeInTheDocument();
    expect(
      screen.getByText(/100% optional\. Kiln runs fully locally without any API keys or accounts\./i),
    ).toBeInTheDocument();

    expect(
      await screen.findByRole('option', { name: 'GPU 0: NVIDIA GeForce RTX 4050 (6 GB)' }),
    ).toBeInTheDocument();
  });

  it('saves Generation Defaults and Timeouts via db_set_setting and syncs store defaults', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd) => {
      if (cmd === 'list_gpu_devices') {
        return [
          { id: 'auto', label: 'Auto (Best Available)', vramTotalMb: null },
          { id: 'cpu', label: 'CPU Only', vramTotalMb: null },
        ];
      }
      if (cmd === 'studio_get_storage_dir') return '';
      return null;
    });

    useAppStore.setState({
      settingsCategory: 'general',
      settingsSection: 'general',
      chatTemperature: 0.7,
      chatTopP: 0.9,
      chatContextLength: 32768,
    });
    const user = userEvent.setup();
    render(<SettingsView />);

    const tempInput = screen.getByLabelText(/Default Temperature/i);
    await user.clear(tempInput);
    await user.type(tempInput, '0.45');

    const topPInput = screen.getByLabelText(/Default Top P/i);
    await user.clear(topPInput);
    await user.type(topPInput, '0.85');

    await user.selectOptions(screen.getByLabelText(/Default Context Length/i), '65536');
    await user.type(screen.getByLabelText(/Default System Prompt/i), 'Be concise and factual.');
    await user.click(screen.getByRole('button', { name: /Save Generation Defaults/i }));

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('db_set_setting', {
        key: 'default_temperature',
        value: '0.45',
      });
      expect(invokeSpy).toHaveBeenCalledWith('db_set_setting', {
        key: 'default_top_p',
        value: '0.85',
      });
      expect(invokeSpy).toHaveBeenCalledWith('db_set_setting', {
        key: 'default_context_length',
        value: '65536',
      });
      expect(invokeSpy).toHaveBeenCalledWith('db_set_setting', {
        key: 'default_system_prompt',
        value: 'Be concise and factual.',
      });
    });

    expect(useAppStore.getState().chatTemperature).toBe(0.45);
    expect(useAppStore.getState().chatTopP).toBe(0.85);
    expect(useAppStore.getState().chatContextLength).toBe(65536);

    const chatTimeoutInput = screen.getByLabelText(/Chat Reply Timeout/i);
    await user.clear(chatTimeoutInput);
    await user.type(chatTimeoutInput, '180');

    const mediaTimeoutInput = screen.getByLabelText(/Image \/ Video Generation Timeout/i);
    await user.clear(mediaTimeoutInput);
    await user.type(mediaTimeoutInput, '900');

    await user.click(screen.getByRole('button', { name: /Save Timeouts/i }));

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('db_set_setting', {
        key: 'chat_reply_timeout_sec',
        value: '180',
      });
      expect(invokeSpy).toHaveBeenCalledWith('db_set_setting', {
        key: 'media_generation_timeout_sec',
        value: '900',
      });
    });

    expect(await screen.findByText(/Timeout settings saved\./i)).toBeInTheDocument();
  });

  it('exports and restores chat backup in General settings and refreshes threads', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);
    const restoredThread = {
      id: 'thread-backup-1',
      title: 'Restored Workshop Thread',
      mode: 'chat',
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
    };
    const backupPayload = JSON.stringify({
      version: 1,
      exportedAt: 1700000000000,
      app: 'Kiln',
      threads: [restoredThread],
      messages: [],
    });

    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd) => {
      if (cmd === 'list_gpu_devices') {
        return [{ id: 'auto', label: 'Auto (Best Available)', vramTotalMb: null }];
      }
      if (cmd === 'db_export_chat_backup') {
        return backupPayload;
      }
      if (cmd === 'db_restore_chat_backup') {
        return {
          threadsRestored: 1,
          messagesRestored: 4,
          skipped: 0,
        };
      }
      if (cmd === 'db_list_threads') {
        return [restoredThread];
      }
      if (cmd === 'studio_get_storage_dir') return '';
      return null;
    });

    useAppStore.setState({ settingsCategory: 'general', settingsSection: 'general', threads: [] });
    const user = userEvent.setup();
    render(<SettingsView />);

    await user.click(screen.getByRole('button', { name: /Export All Chats \(JSON\)/i }));
    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('db_export_chat_backup');
    });
    expect(await screen.findByText(/Downloaded kiln-chat-backup-/i)).toBeInTheDocument();

    const file = new File([backupPayload], 'kiln-chat-backup-2026-12-16.json', {
      type: 'application/json',
    });
    if (typeof file.text !== 'function') {
      Object.defineProperty(file, 'text', { value: async () => backupPayload });
    }

    const restoreInput = screen.getByLabelText(/Restore from Backup/i);
    await user.upload(restoreInput, file);

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('db_restore_chat_backup', {
        jsonText: backupPayload,
      });
    });

    expect(await screen.findByText(/Restored 1 thread and 4 messages\./i)).toBeInTheDocument();
    expect(useAppStore.getState().threads).toEqual([restoredThread]);
  });
});
