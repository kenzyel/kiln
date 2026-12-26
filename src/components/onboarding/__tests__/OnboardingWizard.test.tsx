import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { OnboardingWizard, pickRecommendedStarterModels } from '../OnboardingWizard';
import { SettingsView } from '../../settings/SettingsView';
import { useAppStore } from '../../../store/useAppStore';
import type { CatalogModel } from '../../../types/kiln';
import * as ipc from '../../../lib/ipc';

function makeCatalogModel(
  overrides: Partial<CatalogModel> & Pick<CatalogModel, 'id' | 'name' | 'sizeMb'>,
): CatalogModel {
  return {
    family: 'Test',
    description: `${overrides.name} local model`,
    hfUrl: `https://example.com/${overrides.id}.gguf`,
    mmprojUrl: null,
    ollamaTag: `${overrides.id}:latest`,
    isUncensored: false,
    supportsVision: false,
    supportsNativeTools: true,
    tags: ['general'],
    fitStatus: 'fitsVram',
    ...overrides,
  };
}

const SAMPLE_CATALOG: CatalogModel[] = [
  makeCatalogModel({ id: 'qwen3-1.7b', name: 'Qwen3 1.7B', sizeMb: 1830, fitStatus: 'fitsVram' }),
  makeCatalogModel({
    id: 'llama-3.2-3b-abliterated',
    name: 'Llama 3.2 3B Abliterated',
    sizeMb: 2020,
    isUncensored: true,
    fitStatus: 'fitsVram',
  }),
  makeCatalogModel({ id: 'qwen3-4b', name: 'Qwen3 4B', sizeMb: 2620, fitStatus: 'fitsVram' }),
  makeCatalogModel({
    id: 'qwen3-4b-abliterated',
    name: 'Qwen3 4B Abliterated',
    sizeMb: 5120,
    isUncensored: true,
    supportsVision: true,
    fitStatus: 'fitsVram',
  }),
  makeCatalogModel({
    id: 'qwen3-coder-8b',
    name: 'Qwen3 Coder 8B',
    sizeMb: 5030,
    fitStatus: 'fitsVram',
  }),
  makeCatalogModel({
    id: 'gemma-3-12b-abliterated',
    name: 'Gemma 3 12B Abliterated',
    sizeMb: 7300,
    isUncensored: true,
    fitStatus: 'partialOffload',
  }),
  makeCatalogModel({
    id: 'qwen3-14b-abliterated',
    name: 'Qwen3 14B Abliterated',
    sizeMb: 9000,
    isUncensored: true,
    fitStatus: 'partialOffload',
  }),
  makeCatalogModel({
    id: 'llama-3.3-70b-abliterated',
    name: 'Llama 3.3 70B Abliterated',
    sizeMb: 42500,
    isUncensored: true,
    fitStatus: 'tooLarge',
  }),
];

describe('pickRecommendedStarterModels', () => {
  it('recommends 3B-8B fitsVram starter models for a 6 GB GPU', () => {
    const picks = pickRecommendedStarterModels(SAMPLE_CATALOG, 6144, 16384);
    expect(picks).toHaveLength(3);
    expect(picks.map((m) => m.id)).toEqual([
      'qwen3-4b-abliterated',
      'llama-3.2-3b-abliterated',
      'qwen3-4b',
    ]);
    for (const model of picks) {
      expect(model.sizeMb).toBeLessThanOrEqual(5600);
    }
  });

  it('recommends 8B-14B starter models for a 16 GB GPU', () => {
    const highVramCatalog = SAMPLE_CATALOG.map((m) => ({
      ...m,
      fitStatus: m.sizeMb <= 14000 ? ('fitsVram' as const) : ('tooLarge' as const),
    }));
    const picks = pickRecommendedStarterModels(highVramCatalog, 16384, 32768);
    expect(picks).toHaveLength(3);
    expect(picks.map((m) => m.id)).toEqual([
      'qwen3-14b-abliterated',
      'gemma-3-12b-abliterated',
      'qwen3-coder-8b',
    ]);
  });

  it('recommends smallest <= 3.5 GB models for CPU-only laptops', () => {
    const cpuCatalog = SAMPLE_CATALOG.map((m) => ({
      ...m,
      fitStatus: m.sizeMb <= 3584 ? ('partialOffload' as const) : ('tooLarge' as const),
    }));
    const picks = pickRecommendedStarterModels(cpuCatalog, 0, 16384);
    expect(picks).toHaveLength(3);
    expect(picks.map((m) => m.id)).toEqual([
      'qwen3-1.7b',
      'llama-3.2-3b-abliterated',
      'qwen3-4b',
    ]);
    for (const model of picks) {
      expect(model.sizeMb).toBeLessThanOrEqual(3584);
    }
  });
});

describe('OnboardingWizard', () => {
  beforeEach(() => {
    cleanup();
    vi.restoreAllMocks();
    if (typeof window.localStorage?.removeItem === 'function') {
      window.localStorage.removeItem('kiln.onboarding_completed');
    }
    useAppStore.setState({
      onboardingOpen: true,
      activeModel: null,
      telemetry: {
        engineStatus: 'Idle',
        gpuName: 'NVIDIA RTX 4050',
        vramUsedMb: 512,
        vramTotalMb: 6144,
        ramUsedMb: 6144,
        ramTotalMb: 15974,
        tokensPerSec: null,
        offlineMode: true,
      },
      engines: [
        {
          kind: 'kilnEngine',
          name: 'Kiln Engine (llama-server)',
          baseUrl: 'http://127.0.0.1:0/v1',
          status: 'stopped',
          models: [],
        },
        {
          kind: 'ollama',
          name: 'Ollama',
          baseUrl: 'http://127.0.0.1:11434/v1',
          status: 'offline',
          models: [],
        },
      ],
      catalogModels: SAMPLE_CATALOG,
      localModels: [
        {
          id: 'qwen3-4b',
          name: 'Qwen3 4B',
          engine: 'kilnEngine',
          filePath: 'C:/models/qwen3-4b.gguf',
          sizeBytes: 2620 * 1024 * 1024,
          supportsVision: false,
          supportsNativeTools: true,
          isUncensored: false,
          createdAt: Date.now(),
        },
      ],
      comfyStatus: {
        status: 'notInstalled',
        baseUrl: 'http://127.0.0.1:8188',
        isManaged: true,
        installDir: 'C:/Kiln/comfyui',
        vramMode: 'lowvram',
      },
      voiceStatus: {
        installed: false,
        selectedVoice: 'alba',
        availableVoices: [],
        downloadSizeMb: 696,
        spaceNeededMb: 2048,
        freeSpaceGb: 48,
        installDir: 'C:/Kiln/voice',
      },
    });
  });

  it('navigates all 4 steps and marks onboarding completed on Start Using Kiln', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);
    vi.spyOn(ipc, 'listenEvent').mockResolvedValue(() => {});
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd) => {
      if (cmd === 'get_hardware_telemetry') {
        return {
          cpuName: 'Ryzen 7',
          ramTotalMb: 15974,
          ramUsedMb: 6144,
          gpuName: 'NVIDIA RTX 4050',
          vramTotalMb: 6144,
          vramUsedMb: 512,
        };
      }
      if (cmd === 'detect_engines') {
        return useAppStore.getState().engines;
      }
      if (cmd === 'get_model_catalog') {
        return SAMPLE_CATALOG;
      }
      if (cmd === 'db_list_local_models') {
        return useAppStore.getState().localModels;
      }
      if (cmd === 'comfy_get_status') {
        return useAppStore.getState().comfyStatus;
      }
      if (cmd === 'voice_get_status') {
        return useAppStore.getState().voiceStatus;
      }
      if (cmd === 'load_local_gguf') {
        return {
          kind: 'kilnEngine',
          name: 'Kiln Engine (llama-server)',
          baseUrl: 'http://127.0.0.1:11436/v1',
          status: 'running',
          models: ['Qwen3 4B'],
        };
      }
      return null;
    });

    const user = userEvent.setup();
    render(<OnboardingWizard />);

    // Step 0: Welcome
    expect(screen.getByRole('heading', { name: 'Kiln' })).toBeInTheDocument();
    expect(
      screen.getByText(/Private, local AI studio that runs 100% on your machine/i),
    ).toBeInTheDocument();
    expect(screen.getByTestId('onboarding-hardware-pill')).toHaveTextContent(/NVIDIA RTX 4050/);

    await user.click(screen.getByRole('button', { name: 'Get Started' }));

    // Step 1: Engine
    expect(screen.getByText('Step 1 of 4 · Engine')).toBeInTheDocument();
    expect(screen.getByText('Ready on your machine')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Use another engine/i }));
    expect(screen.getByText('Ollama')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Step 2: Starter Model
    expect(screen.getByText('Step 2 of 4 · Starter Model')).toBeInTheDocument();
    expect(screen.getByText(/Recommended for your 6\.0 GB GPU/i)).toBeInTheDocument();
    expect(screen.getByText('Qwen3 4B')).toBeInTheDocument();
    expect(screen.getByText('Installed')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Step 3: Studio & Voice (Optional)
    expect(screen.getByText('Step 3 of 4 · Studio & Voice (Optional)')).toBeInTheDocument();
    expect(screen.getByText('Media Studio (ComfyUI Portable)')).toBeInTheDocument();
    expect(screen.getByText('Local Voice (Whisper STT + Piper TTS)')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Step 4: Ready
    expect(screen.getByText('Step 4 of 4 · Ready')).toBeInTheDocument();
    expect(screen.getByText('Kiln Engine ready')).toBeInTheDocument();
    expect(screen.getByText('Qwen3 4B')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Start Using Kiln' }));

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('db_set_setting', {
        key: 'onboarding_completed',
        value: 'true',
      });
    });

    expect(invokeSpy).toHaveBeenCalledWith('load_local_gguf', { modelId: 'qwen3-4b' });
    expect(useAppStore.getState().onboardingOpen).toBe(false);
    expect(useAppStore.getState().activeModel?.id).toBe('qwen3-4b');
    if (typeof window.localStorage?.getItem === 'function') {
      expect(window.localStorage.getItem('kiln.onboarding_completed')).toBe('true');
    }
  });

  it('closes the wizard and marks onboarding completed on Skip setup', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);
    vi.spyOn(ipc, 'listenEvent').mockResolvedValue(() => {});
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockResolvedValue(null);

    const user = userEvent.setup();
    render(<OnboardingWizard />);

    await user.click(screen.getByRole('button', { name: 'Skip setup' }));

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('db_set_setting', {
        key: 'onboarding_completed',
        value: 'true',
      });
    });

    expect(useAppStore.getState().onboardingOpen).toBe(false);
    if (typeof window.localStorage?.getItem === 'function') {
      expect(window.localStorage.getItem('kiln.onboarding_completed')).toBe('true');
    }
  });

  it('opens the onboarding wizard from Settings -> General Run Setup Wizard button', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(false);
    useAppStore.setState({
      onboardingOpen: false,
      settingsCategory: 'general',
      settingsSection: 'general',
    });

    const user = userEvent.setup();
    render(<SettingsView />);

    expect(screen.getByRole('heading', { name: 'Onboarding Setup' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Run Setup Wizard' }));

    expect(useAppStore.getState().onboardingOpen).toBe(true);
  });
});
