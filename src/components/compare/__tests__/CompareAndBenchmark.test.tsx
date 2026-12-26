import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { useAppStore } from '../../../store/useAppStore';
import { CompareView } from '../CompareView';
import { BenchmarkView } from '../../benchmark/BenchmarkView';
import type { BenchmarkRunRecord } from '../../../types/kiln';

const SAMPLE_RUNS: BenchmarkRunRecord[] = [
  {
    id: 'bench-1',
    modelId: 'qwen2.5:7b',
    engine: 'ollama',
    promptName: 'Short Reasoning',
    ttftMs: 245,
    tokensPerSec: 42.6,
    totalTokens: 128,
    peakVramMb: 4320,
    createdAt: 1730000000000,
  },
];

describe('CompareView and BenchmarkView', () => {
  beforeEach(() => {
    cleanup();
    useAppStore.setState({
      engines: [
        {
          kind: 'ollama',
          name: 'Ollama',
          baseUrl: 'http://127.0.0.1:11434',
          status: 'running',
          models: ['qwen2.5:7b', 'llama3.1:8b'],
        },
      ],
      localModels: [],
      activeModel: null,
      compareSequentialVramSafe: true,
      benchmarkRuns: [],
      benchmarkPreset: 'reasoning',
    });
  });

  it('renders_compare_dual_slots_and_sequential_vram_toggle', async () => {
    const user = userEvent.setup();
    render(<CompareView />);

    expect(screen.getByTestId('workspace-compare')).toBeInTheDocument();
    expect(screen.getByLabelText(/slot a model/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/slot b model/i)).toBeInTheDocument();

    const seqToggle = screen.getByRole('checkbox', { name: /sequential.*6 gb vram safe/i });
    expect(seqToggle).toBeChecked();

    await user.click(seqToggle);
    expect(seqToggle).not.toBeChecked();
  });

  it('renders_benchmark_presets_and_history_table', async () => {
    const user = userEvent.setup();
    render(<BenchmarkView initialHistory={SAMPLE_RUNS} />);

    expect(screen.getByTestId('workspace-benchmark')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Short Reasoning' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Coding' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Summarization' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Custom' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /run benchmark/i })).toBeInTheDocument();

    const table = screen.getByRole('table');
    expect(within(table).getByText('qwen2.5:7b')).toBeInTheDocument();
    expect(within(table).getByText('42.6 tok/s')).toBeInTheDocument();
    expect(within(table).getByRole('button', { name: 'Delete' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Coding' }));
    expect(screen.getByRole('button', { name: 'Coding' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('deduplicates_running_kiln_engine_model_against_local_models', () => {
    useAppStore.setState({
      localModels: [
        {
          id: 'qwen-7b-gguf',
          name: 'Qwen 2.5 7B Q4_K_M',
          engine: 'kilnEngine',
          filePath: 'C:/models/qwen.gguf',
          sizeBytes: 4_500_000_000,
          supportsVision: false,
          supportsNativeTools: true,
          isUncensored: false,
          createdAt: 1730000000000,
        },
      ],
      engines: [
        {
          kind: 'kilnEngine',
          name: 'Kiln Engine (llama-server)',
          baseUrl: 'http://127.0.0.1:49152/v1',
          status: 'running',
          models: ['Qwen 2.5 7B Q4_K_M'],
        },
      ],
    });

    const { unmount } = render(<CompareView />);
    const slotASelect = screen.getByLabelText(/slot a model/i) as HTMLSelectElement;
    expect(slotASelect.options).toHaveLength(1);
    expect(slotASelect.options[0].value).toBe('kilnEngine:qwen-7b-gguf');
    unmount();

    render(<BenchmarkView />);
    const benchSelect = screen.getByLabelText(/benchmark model/i) as HTMLSelectElement;
    expect(benchSelect.options).toHaveLength(1);
    expect(benchSelect.options[0].value).toBe('kilnEngine:qwen-7b-gguf');
  });
});
