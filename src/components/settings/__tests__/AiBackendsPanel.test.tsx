import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { AiBackendsPanel } from '../AiBackendsPanel';
import { SettingsView } from '../SettingsView';
import { ContextualSidebar } from '../../shell/ContextualSidebar';
import { useAppStore } from '../../../store/useAppStore';
import * as ipc from '../../../lib/ipc';

describe('AiBackendsPanel', () => {
  beforeEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useAppStore.setState({
      activeTab: 'settings',
      sidebarOpen: true,
      settingsCategory: 'backends',
      settingsSection: 'backends',
      engines: [
        {
          kind: 'kilnEngine',
          name: 'Kiln Engine',
          baseUrl: 'http://127.0.0.1:8081/v1',
          status: 'running',
          models: ['Qwen 2.5 7B'],
        },
        {
          kind: 'ollama',
          name: 'Ollama',
          baseUrl: 'http://127.0.0.1:11434',
          status: 'offline',
          models: [],
        },
      ],
      comfyStatus: {
        status: 'installedStopped',
        baseUrl: 'http://127.0.0.1:8188',
        isManaged: false,
        installDir: 'C:\\Kiln\\comfyui',
        vramMode: '',
      },
    });
  });

  function mockBackendInvoke() {
    return vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd, args) => {
      if (cmd === 'list_custom_providers') return [];
      if (cmd === 'get_storage_info') {
        return {
          modelsDir: 'C:\\Kiln\\models',
          mediaDir: 'C:\\Kiln',
          totalModelsBytes: 2 * 1024 * 1024 * 1024,
          customModelsDir: '',
        };
      }
      if (cmd === 'list_unused_models') {
        return [
          {
            id: 'qwen-2.5-3b',
            name: 'Qwen 2.5 3B',
            filePath: 'C:\\Kiln\\models\\qwen-2.5-3b.gguf',
            sizeBytes: 2 * 1024 * 1024 * 1024,
            isExternal: false,
          },
        ];
      }
      if (cmd === 'db_get_setting') return null;
      if (cmd === 'db_set_setting') return null;
      if (cmd === 'comfy_get_status') {
        return {
          status: 'installedStopped',
          baseUrl: 'http://127.0.0.1:8188',
          isManaged: false,
          installDir: 'C:\\Kiln\\comfyui',
          vramMode: '',
        };
      }
      if (cmd === 'list_comfyui_node_packs') {
        return [
          {
            id: 'ComfyUI-GGUF',
            name: 'ComfyUI-GGUF',
            description: 'Load quantized GGUF diffusion models.',
            installed: true,
            path: 'C:\\Kiln\\comfyui\\ComfyUI\\custom_nodes\\ComfyUI-GGUF',
          },
          {
            id: 'ComfyUI-VideoHelperSuite',
            name: 'ComfyUI-VideoHelperSuite',
            description: 'Export generated video frames.',
            installed: false,
            path: 'C:\\Kiln\\comfyui\\ComfyUI\\custom_nodes\\ComfyUI-VideoHelperSuite',
          },
        ];
      }
      if (cmd === 'save_custom_provider') {
        const prov = args?.provider as {
          name: string;
          baseUrl: string;
          apiKey?: string | null;
          enabled?: boolean;
        };
        return {
          id: 'provider-1',
          name: prov.name,
          baseUrl: prov.baseUrl,
          apiKey: prov.apiKey ?? null,
          enabled: prov.enabled ?? true,
        };
      }
      if (cmd === 'delete_custom_provider') return null;
      if (cmd === 'delete_installed_model') return null;
      if (cmd === 'studio_get_storage_dir') return '';
      return null;
    });
  }

  it('renders Providers, Storage, CivitAI/HF tokens, Kiln Engine Expert, and ComfyUI Node Packs', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);
    mockBackendInvoke();

    render(<AiBackendsPanel />);

    expect(screen.getByRole('heading', { name: 'Providers' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Unused Models & Storage' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'CivitAI API Key & Hugging Face Token' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Kiln Engine (Expert)' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'ComfyUI (Image & Video) & Node Packs' }),
    ).toBeInTheDocument();

    expect(await screen.findByText('Qwen 2.5 3B')).toBeInTheDocument();
    expect(screen.getByText('ComfyUI-GGUF')).toBeInTheDocument();
    expect(screen.getByText('Installed')).toBeInTheDocument();
    expect(screen.getByText('Not installed')).toBeInTheDocument();
  });

  it('adds a custom provider via save_custom_provider', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);
    const invokeSpy = mockBackendInvoke();
    const user = userEvent.setup();

    render(<AiBackendsPanel />);

    await user.click(screen.getByRole('button', { name: /\+ Add Provider/i }));
    await user.type(screen.getByLabelText(/Provider Name/i), 'vLLM Local');
    await user.type(screen.getByLabelText(/Base URL/i), 'http://localhost:8000/v1');
    await user.type(screen.getByLabelText(/API Key \(Optional\)/i), 'local-key');
    await user.click(screen.getByRole('button', { name: /Save Provider/i }));

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('save_custom_provider', {
        provider: {
          id: null,
          name: 'vLLM Local',
          baseUrl: 'http://localhost:8000/v1',
          apiKey: 'local-key',
          enabled: true,
        },
      });
    });

    expect(await screen.findByText('vLLM Local')).toBeInTheDocument();
  });

  it('saves HF token, CivitAI key, and Kiln Engine Expert settings via db_set_setting', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);
    const invokeSpy = mockBackendInvoke();
    const user = userEvent.setup();

    render(<AiBackendsPanel />);

    await user.type(screen.getByLabelText(/Hugging Face Token/i), 'hf_secret_123');
    await user.type(screen.getByLabelText(/CivitAI API Key/i), 'civ_key_456');
    await user.click(screen.getByRole('button', { name: /Save Tokens/i }));

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('db_set_setting', {
        key: 'huggingface_token',
        value: 'hf_secret_123',
      });
      expect(invokeSpy).toHaveBeenCalledWith('db_set_setting', {
        key: 'civitai_api_key',
        value: 'civ_key_456',
      });
    });

    const gpuInput = screen.getByLabelText(/GPU Offload Layers/i);
    await user.clear(gpuInput);
    await user.type(gpuInput, '32');

    const threadsInput = screen.getByLabelText(/CPU Threads/i);
    await user.clear(threadsInput);
    await user.type(threadsInput, '8');

    const ctxInput = screen.getByLabelText(/Context Size/i);
    await user.clear(ctxInput);
    await user.type(ctxInput, '16384');

    await user.click(screen.getByRole('switch', { name: /Flash Attention/i }));
    await user.click(screen.getByRole('button', { name: /Save Engine Tuning/i }));

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('db_set_setting', {
        key: 'kiln_engine_gpu_layers',
        value: '32',
      });
      expect(invokeSpy).toHaveBeenCalledWith('db_set_setting', {
        key: 'kiln_engine_threads',
        value: '8',
      });
      expect(invokeSpy).toHaveBeenCalledWith('db_set_setting', {
        key: 'kiln_engine_ctx_size',
        value: '16384',
      });
      expect(invokeSpy).toHaveBeenCalledWith('db_set_setting', {
        key: 'kiln_engine_flash_attn',
        value: 'false',
      });
    });
  });

  it('appears in Settings sidebar right below General and renders AiBackendsPanel', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(false);
    useAppStore.setState({ settingsCategory: 'general', settingsSection: 'general' });
    const user = userEvent.setup();

    render(
      <div>
        <ContextualSidebar />
        <SettingsView />
      </div>,
    );

    const backendsBtn = screen.getByRole('button', { name: 'AI Backends' });
    expect(backendsBtn).toBeInTheDocument();

    await user.click(backendsBtn);
    expect(screen.getByRole('heading', { name: 'AI Backends' })).toBeInTheDocument();
    expect(screen.getByTestId('ai-backends-panel')).toBeInTheDocument();
  });
});
