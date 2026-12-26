import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { ModelsView } from '../ModelsView';
import { useAppStore } from '../../../store/useAppStore';
import { invokeCommand } from '../../../lib/ipc';
import type {
  CatalogModel,
  DetectedEngine,
  HfGgufFile,
  LocalModelRecord,
  LoraPreview,
  MediaCatalogEntry,
} from '../../../types/kiln';

vi.mock('../../../lib/ipc', () => ({
  isTauriRuntime: () => false,
  invokeCommand: vi.fn(),
  listenEvent: vi.fn(() => Promise.resolve(() => {})),
}));

const MOCK_CATALOG: CatalogModel[] = [
  {
    id: 'llama-3.1-8b-abliterated',
    name: 'Llama 3.1 8B Abliterated',
    family: 'Llama 3.1',
    description: 'Uncensored 8B general model.',
    sizeMb: 4920,
    hfUrl: 'https://example.com/llama.gguf',
    mmprojUrl: null,
    ollamaTag: 'mannix/llama3.1-8b-abliterated:q4_k_m',
    isUncensored: true,
    supportsVision: false,
    supportsNativeTools: true,
    tags: ['uncensored', 'general'],
    fitStatus: 'fitsVram',
  },
  {
    id: 'qwen3-coder-8b',
    name: 'Qwen3 Coder 8B',
    family: 'Qwen3',
    description: 'Code-specialized model.',
    sizeMb: 5030,
    hfUrl: 'https://example.com/qwen3-coder.gguf',
    mmprojUrl: null,
    ollamaTag: 'qwen3:8b',
    isUncensored: false,
    supportsVision: false,
    supportsNativeTools: true,
    tags: ['coding', 'general'],
    fitStatus: 'fitsVram',
  },
  {
    id: 'qwen3-vl-8b-abliterated',
    name: 'Qwen3-VL 8B Abliterated',
    family: 'Qwen3-VL',
    description: 'Uncensored vision-language model.',
    sizeMb: 8200,
    hfUrl: 'https://example.com/qwen3-vl.gguf',
    mmprojUrl: 'https://example.com/mmproj.gguf',
    ollamaTag: 'qwen2.5vl:7b',
    isUncensored: true,
    supportsVision: true,
    supportsNativeTools: true,
    tags: ['uncensored', 'vision', 'general'],
    fitStatus: 'partialOffload',
  },
  {
    id: 'huge-70b',
    name: 'Llama 3.3 70B',
    family: 'Llama 3.3',
    description: 'Large model that exceeds local memory.',
    sizeMb: 42000,
    hfUrl: 'https://example.com/llama70b.gguf',
    mmprojUrl: null,
    ollamaTag: 'llama3.3:70b',
    isUncensored: false,
    supportsVision: false,
    supportsNativeTools: true,
    tags: ['general'],
    fitStatus: 'tooLarge',
  },
];

const OFFLINE_ENGINES: DetectedEngine[] = [
  {
    kind: 'kilnEngine',
    name: 'Kiln Engine (llama-server)',
    baseUrl: 'http://127.0.0.1:0',
    status: 'notInstalled',
    models: [],
  },
  {
    kind: 'ollama',
    name: 'Ollama',
    baseUrl: 'http://127.0.0.1:11434',
    status: 'offline',
    models: [],
  },
];

describe('ModelsView', () => {
  beforeEach(() => {
    cleanup();
    useAppStore.setState({
      activeTab: 'models',
      modelsCategory: 'chat',
      modelFilter: 'all',
      engines: OFFLINE_ENGINES,
      catalogModels: MOCK_CATALOG,
      localModels: [],
      hfTransfer: null,
      localLoras: [],
      activeModel: null,
    });
  });

  it('keeps system and external tags out of My Models when browsing Ollama',async()=>{
    const user=userEvent.setup();
    useAppStore.setState({engines:[{...OFFLINE_ENGINES[1],status:'running',models:['kiln-chat-demo:v1','qwen3:4b','demo:latest']}]});
    render(<ModelsView/>);
    await user.click(screen.getByRole('button',{name:'Installed (0)'}));
    expect(screen.queryByText('demo:latest')).toBeNull();
    await user.click(screen.getByText('System Models (2)'));
    expect(screen.getByText('qwen3:4b')).toBeInTheDocument();
    await user.click(screen.getByText('External Models (1)'));
    expect(screen.getByText('demo:latest')).toBeInTheDocument();
    expect(screen.queryByText('Tambahkan ke Chat')).toBeNull();
    await user.click(screen.getByText('My Models (0)'));
    expect(screen.queryByText('demo:latest')).toBeNull();
  });

  it('renders_vram_fit_badges_and_offline_engine_banner', () => {
    render(<ModelsView initialCatalog={MOCK_CATALOG} initialEngines={OFFLINE_ENGINES} />);

    expect(screen.getAllByText('Fits VRAM').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Partial Offload')).toBeInTheDocument();
    expect(screen.getByText('Too Large')).toBeInTheDocument();

    expect(screen.getByTestId('offline-engine-banner')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /install kiln engine/i })).toBeInTheDocument();
  });

  it('shows the load step when Kiln Engine is installed but stopped', () => {
    useAppStore.setState({engines:[{...OFFLINE_ENGINES[0],status:'stopped'}]});
    render(<ModelsView/>);
    expect(screen.getByTestId('offline-engine-banner')).toHaveTextContent('Installed lalu pilih Load Model');
    expect(screen.queryByText(/not installed yet/i)).toBeNull();
  });

  it('filters_catalog_by_uncensored_coding_vision_and_fits_gpu', async () => {
    const user = userEvent.setup();
    render(<ModelsView initialCatalog={MOCK_CATALOG} initialEngines={OFFLINE_ENGINES} />);

    // All 4 models visible initially
    expect(screen.getByText('Llama 3.1 8B Abliterated')).toBeInTheDocument();
    expect(screen.getByText('Qwen3 Coder 8B')).toBeInTheDocument();
    expect(screen.getByText('Qwen3-VL 8B Abliterated')).toBeInTheDocument();
    expect(screen.getByText('Llama 3.3 70B')).toBeInTheDocument();

    // Unfiltered filter
    await user.click(screen.getByRole('button', { name: /^unfiltered$/i }));
    expect(screen.getByText('Llama 3.1 8B Abliterated')).toBeInTheDocument();
    expect(screen.getByText('Qwen3-VL 8B Abliterated')).toBeInTheDocument();
    expect(screen.queryByText('Qwen3 Coder 8B')).not.toBeInTheDocument();
    expect(screen.queryByText('Llama 3.3 70B')).not.toBeInTheDocument();

    // Reset safety back to All
    await user.click(screen.getByRole('button', { name: /^all safety$/i }));

    await user.click(screen.getByRole('button', { name: /^filters/i }));
    // Coding capability chip
    await user.click(screen.getByRole('button', { name: /^coding$/i }));
    expect(screen.getByText('Qwen3 Coder 8B')).toBeInTheDocument();
    expect(screen.queryByText('Llama 3.1 8B Abliterated')).not.toBeInTheDocument();

    // Clear Coding chip, enable Sees images chip
    await user.click(screen.getByRole('button', { name: /^coding$/i }));
    await user.click(screen.getByRole('button', { name: /sees images/i }));
    expect(screen.getByText('Qwen3-VL 8B Abliterated')).toBeInTheDocument();
    expect(screen.queryByText('Qwen3 Coder 8B')).not.toBeInTheDocument();

    // Clear Sees images chip, select Fits my PC size tier
    await user.click(screen.getByRole('button', { name: /sees images/i }));
    await user.click(screen.getByRole('button', { name: /fits my pc/i }));
    expect(screen.getByText('Llama 3.1 8B Abliterated')).toBeInTheDocument();
    expect(screen.getByText('Qwen3 Coder 8B')).toBeInTheDocument();
    expect(screen.queryByText('Qwen3-VL 8B Abliterated')).not.toBeInTheDocument();
    expect(screen.queryByText('Llama 3.3 70B')).not.toBeInTheDocument();
  });

  it('shows_install_kiln_engine_when_ollama_is_running_and_kiln_not_installed', () => {
    const mixedEngines: DetectedEngine[] = [
      {
        kind: 'kilnEngine',
        name: 'Kiln Engine (llama-server)',
        baseUrl: 'http://127.0.0.1:0',
        status: 'notInstalled',
        models: [],
      },
      {
        kind: 'ollama',
        name: 'Ollama',
        baseUrl: 'http://127.0.0.1:11434',
        status: 'running',
        models: ['qwen3:8b'],
      },
    ];
    useAppStore.setState({ engines: mixedEngines });
    render(<ModelsView initialCatalog={MOCK_CATALOG} initialEngines={mixedEngines} />);

    expect(screen.queryByTestId('offline-engine-banner')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /install kiln engine/i })).toBeInTheDocument();
  });

  it('filters_by_size_tiers_and_mainstream_vs_unfiltered_and_sort', async () => {
    const user = userEvent.setup();
    render(<ModelsView initialCatalog={MOCK_CATALOG} initialEngines={OFFLINE_ENGINES} />);

    // Mainstream toggle shows only non-uncensored models
    await user.click(screen.getByRole('button', { name: /^mainstream$/i }));
    expect(screen.getByText('Qwen3 Coder 8B')).toBeInTheDocument();
    expect(screen.getByText('Llama 3.3 70B')).toBeInTheDocument();
    expect(screen.queryByText('Llama 3.1 8B Abliterated')).not.toBeInTheDocument();

    // Big >20 GB tier shows only Llama 3.3 70B (42000 MB)
    await user.click(screen.getByRole('button', { name: /^filters/i }));
    await user.click(screen.getByRole('button', { name: /big >20 gb/i }));
    expect(screen.getByText('Llama 3.3 70B')).toBeInTheDocument();
    expect(screen.queryByText('Qwen3 Coder 8B')).not.toBeInTheDocument();

    // Small 4-10 GB tier shows Qwen3 Coder 8B (5030 MB)
    await user.click(screen.getByRole('button', { name: /small 4-10 gb/i }));
    expect(screen.getByText('Qwen3 Coder 8B')).toBeInTheDocument();
    expect(screen.queryByText('Llama 3.3 70B')).not.toBeInTheDocument();
  });

  it('searches the Hub, filters variants and adds only the chosen file without changing the active model', async () => {
    const user = userEvent.setup();
    const repoId = 'org/SmolLM2-GGUF';
    const file = {modelId:'hf-small',repoId,filename:'SmolLM2-Q4_K_M.gguf',quant:'Q4_K_M',
      sizeBytes:100*1024**2,downloadUrl:'https://huggingface.co/org/SmolLM2-GGUF/resolve/main/SmolLM2-Q4_K_M.gguf'};
    const invoke = vi.mocked(invokeCommand).mockReset().mockImplementation(async cmd=>{
      if (cmd==='search_hf_models') return [{id:repoId,likes:3,downloads:23456}];
      if (cmd==='resolve_hf_gguf_files') return [file,{...file,modelId:'hf-large',filename:'SmolLM2-Q8_0.gguf',quant:'Q8_0'}];
      if (cmd==='download_custom_hf_gguf') return {id:file.modelId,name:'SmolLM2-Q4_K_M',sizeBytes:file.sizeBytes};
      return [];
    });
    render(<ModelsView/>);
    await user.click(screen.getByRole('button',{name:'Hugging Face'}));
    expect(invoke).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('Cari model Hugging Face'),'SmolLM2{Enter}');
    expect(invoke).toHaveBeenCalledWith('search_hf_models',{query:'SmolLM2'});
    await user.click(await screen.findByText(repoId));
    expect(invoke).toHaveBeenCalledWith('resolve_hf_gguf_files',{urlOrRepo:repoId});
    await user.type(await screen.findByLabelText('Filter varian GGUF'),'Q4_K');
    expect(screen.queryByText('SmolLM2-Q8_0.gguf')).toBeNull();
    expect(screen.getByText('100.0 MB')).toBeInTheDocument();
    await user.click(screen.getByRole('button',{name:'Unduh '+file.filename}));
    expect(invoke).toHaveBeenCalledWith('download_custom_hf_gguf',{
      req:{repoId,filename:file.filename,downloadUrl:file.downloadUrl,name:null,isUncensored:false}
    });
    expect(screen.queryByRole('button',{name:'Unduh '+file.filename})).toBeNull();
    await user.click(await screen.findByText('Lihat Installed'));
    expect(screen.getByText('SmolLM2-Q4_K_M')).toBeInTheDocument();
    expect(screen.getByText('Hugging Face · GGUF')).toBeInTheDocument();
    expect(useAppStore.getState().activeModel).toBeNull();
    expect(invoke.mock.calls.some(([cmd])=>cmd==='load_local_gguf')).toBe(false);
  });

  it('discards stale Hugging Face results and shows an actionable empty state', async () => {
    const user = userEvent.setup();
    let finish!: (result: unknown[]) => void;
    vi.mocked(invokeCommand).mockReset().mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}))
      .mockResolvedValueOnce([]);
    render(<ModelsView/>);
    await user.click(screen.getByRole('button',{name:'Hugging Face'}));
    const field = screen.getByLabelText('Cari model Hugging Face');
    await user.type(field,'old{Enter}');
    await user.clear(field);
    await user.type(field,'new{Enter}');
    await act(async()=>finish([{id:'old/repo',likes:0,downloads:0}]));
    expect(screen.queryByText('old/repo')).toBeNull();
    expect(await screen.findByRole('alert')).toHaveTextContent('Model GGUF tidak ditemukan');
  });

  it('keeps cancellation separate from catalog downloads and never installs an interrupted transfer', async () => {
    const user = userEvent.setup();
    const file = {modelId:'hf-small',repoId:'org/sample',filename:'small.gguf',quant:'Q4_K_M',
      sizeBytes:100*1024**2,downloadUrl:'https://huggingface.co/org/sample/resolve/main/small.gguf'};
    const invoke = vi.mocked(invokeCommand).mockReset().mockImplementation(async cmd=>{
      if (cmd==='resolve_hf_gguf_files') return [file];
      if (cmd==='download_custom_hf_gguf') throw new Error('Download cancelled');
      return [];
    });
    render(<ModelsView/>);
    await user.click(screen.getByRole('button',{name:'Hugging Face'}));
    await user.type(screen.getByLabelText('Cari model Hugging Face'),'org/sample{Enter}');
    await user.click(await screen.findByRole('button',{name:'Unduh small.gguf'}));
    expect(await screen.findByText(/Unduhan dibatalkan/)).toBeInTheDocument();
    expect(screen.getByRole('button',{name:'Unduh small.gguf'})).toBeEnabled();
    expect(useAppStore.getState().localModels).toHaveLength(0);
    expect(invoke.mock.calls.some(([cmd])=>cmd==='download_gguf_model')).toBe(false);
  });

  it('resolves_huggingface_link_and_imports_local_gguf', async () => {
    const user = userEvent.setup();
    const mockedInvoke = vi.mocked(invokeCommand);
    mockedInvoke.mockReset();

    const hfFiles: HfGgufFile[] = [
      {
        modelId: 'hf-llama-3',
        repoId: 'bartowski/Llama-3.1-8B-GGUF',
        filename: 'Llama-3.1-8B-Q4_K_M.gguf',
        quant: 'Q4_K_M',
        sizeBytes: 4_920_000_000,
        downloadUrl: 'https://huggingface.co/bartowski/Llama-3.1-8B-GGUF/resolve/main/Llama-3.1-8B-Q4_K_M.gguf',
      },
    ];
    const importedRecord: LocalModelRecord = {
      id: 'local-custom-gguf',
      name: 'My Custom Model',
      engine: 'kilnEngine',
      filePath: 'C:/models/custom.gguf',
      mmprojPath: null,
      sizeBytes: 4_100_000_000,
      supportsVision: false,
      supportsNativeTools: true,
      isUncensored: true,
      createdAt: 1700000000000,
    };

    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'resolve_hf_gguf_files') return hfFiles;
      if (cmd === 'import_local_gguf_file') return importedRecord;
      return [];
    });

    render(<ModelsView initialCatalog={MOCK_CATALOG} initialEngines={OFFLINE_ENGINES} />);

    // Paste HF link and click Resolve
    const searchInput = screen.getByLabelText(/search or paste hugging face link/i);
    await user.type(searchInput, 'https://huggingface.co/bartowski/Llama-3.1-8B-GGUF');
    await user.click(screen.getByRole('button', { name: /resolve hf/i }));

    await waitFor(() => {
      expect(screen.getByText('Llama-3.1-8B-Q4_K_M.gguf')).toBeInTheDocument();
    });
    expect(mockedInvoke).toHaveBeenCalledWith('resolve_hf_gguf_files', {
      urlOrRepo: 'https://huggingface.co/bartowski/Llama-3.1-8B-GGUF',
    });

    // Open Import .gguf dialog and submit
    await user.click(screen.getByRole('button', { name: /import \.gguf/i }));
    await user.type(screen.getByLabelText(/gguf file path/i), 'C:/models/custom.gguf');
    await user.type(screen.getByLabelText(/display name/i), 'My Custom Model');
    await user.click(screen.getByRole('button', { name: /^import model$/i }));

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('import_local_gguf_file', {
        filePath: 'C:/models/custom.gguf',
        name: 'My Custom Model',
        isUncensored: false,
      });
    });
  });

  it('renders_loras_hub_link_checker_curated_and_civitai_search', async () => {
    const user = userEvent.setup();
    const mockedInvoke = vi.mocked(invokeCommand);
    mockedInvoke.mockReset();

    const curatedMediaCatalog: MediaCatalogEntry[] = [
      {
        id: 'pixel-art-xl-lora',
        name: 'Pixel Art XL (SDXL LoRA)',
        lane: 'lora',
        description: 'Crisp pixel-art style LoRA for SDXL checkpoints.',
        totalSizeMb: 163,
        isUncensored: true,
        requiredNodes: [],
        artifacts: [
          {
            url: 'https://huggingface.co/nerijs/pixel-art-xl/resolve/main/pixel-art-xl.safetensors',
            targetSubdir: 'loras',
            filename: 'pixel-art-xl.safetensors',
            sizeMb: 163,
          },
        ],
        fitStatus: 'fitsVram',
      },
    ];

    const linkPreview: LoraPreview = {
      id: 'civitai-12345',
      name: 'Detail Tweaker XL',
      description: 'Enhances fine surface texture.',
      baseModel: 'SDXL 1.0',
      filename: 'detail_tweaker_xl.safetensors',
      sizeBytes: 228_000_000,
      downloadUrl: 'https://civitai.com/api/download/models/999',
      source: 'civitai.com',
    };

    const searchResults: LoraPreview[] = [
      {
        id: 'civitai-54321',
        name: 'Film Grain Subtle',
        description: 'Adds analog 35mm grain.',
        baseModel: 'Flux.1 D',
        filename: 'film_grain_subtle.safetensors',
        sizeBytes: 150_000_000,
        downloadUrl: 'https://civitai.red/api/download/models/888',
        source: 'civitai.red',
      },
    ];

    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'studio_check_lora_link') return linkPreview;
      if (cmd === 'studio_search_civitai_loras') return searchResults;
      return [];
    });

    useAppStore.setState({ modelsCategory: 'loras' });
    render(
      <ModelsView
        initialCatalog={MOCK_CATALOG}
        initialEngines={OFFLINE_ENGINES}
        initialMediaCatalog={curatedMediaCatalog}
      />,
    );

    // 1. Ready to Install shows curated LoRA entry
    expect(screen.getByText('Ready to Install')).toBeInTheDocument();
    expect(screen.getByText('Pixel Art XL (SDXL LoRA)')).toBeInTheDocument();

    // 2. Link checker resolves URL into preview card
    const linkInput = screen.getByLabelText(/lora link url/i);
    await user.type(linkInput, 'https://civitai.com/models/12345');
    await user.click(screen.getByRole('button', { name: /check link/i }));

    await waitFor(() => {
      expect(screen.getByTestId('lora-link-preview')).toBeInTheDocument();
      expect(screen.getByText('Detail Tweaker XL')).toBeInTheDocument();
    });
    expect(mockedInvoke).toHaveBeenCalledWith('studio_check_lora_link', {
      url: 'https://civitai.com/models/12345',
    });

    // 3. Search CivitAI with .red mirror toggle
    expect(screen.getByText('Search CivitAI for LoRAs')).toBeInTheDocument();
    const comBtn = screen.getByRole('button', { name: /^\.com$/i });
    const redBtn = screen.getByRole('button', { name: /^\.red$/i });
    expect(comBtn).toHaveAttribute('aria-pressed', 'true');
    await user.click(redBtn);
    expect(redBtn).toHaveAttribute('aria-pressed', 'true');

    const civitaiInput = screen.getByLabelText(/search civitai for loras/i);
    await user.type(civitaiInput, 'film grain');
    await user.click(screen.getByRole('button', { name: /^search$/i }));

    await waitFor(() => {
      expect(screen.getByText('Film Grain Subtle')).toBeInTheDocument();
    });
    expect(mockedInvoke).toHaveBeenCalledWith('studio_search_civitai_loras', {
      query: 'film grain',
      mirror: 'red',
    });

    // 4. Installed LoRAs section with Refresh LoRAs button
    expect(screen.getByText('Installed LoRAs')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /refresh loras/i })).toBeInTheDocument();
  });

  it('filters_image_and_video_models_by_unfiltered_fits_pc_and_sub_tags', async () => {
    const user = userEvent.setup();
    const mediaCatalog: MediaCatalogEntry[] = [
      {
        id: 'dreamshaper-xl-turbo-v2',
        name: 'DreamShaper XL Turbo v2',
        lane: 'image',
        description: 'Fast 6-step uncensored SDXL Turbo checkpoint for stylized art.',
        totalSizeMb: 6460,
        isUncensored: true,
        requiredNodes: [],
        artifacts: [
          {
            url: 'https://example.com/dreamshaper.safetensors',
            targetSubdir: 'checkpoints',
            filename: 'DreamShaperXL_Turbo_v2_1.safetensors',
            sizeMb: 6460,
          },
        ],
        fitStatus: 'fitsVram',
      },
      {
        id: 'qwen-image-2-1-int8',
        name: 'Qwen-Image 2.1 (INT8)',
        lane: 'image',
        description: 'Generate and edit images in one model.',
        totalSizeMb: 16400,
        isUncensored: false,
        requiredNodes: [],
        artifacts: [
          {
            url: 'https://example.com/qwen-image.safetensors',
            targetSubdir: 'diffusion_models',
            filename: 'qwen_image_2.1_int8.safetensors',
            sizeMb: 16400,
          },
        ],
        fitStatus: 'partialOffload',
      },
      {
        id: 'hidream-i1-full-fp8',
        name: 'HiDream-I1 Full (FP8)',
        lane: 'image',
        description: 'Workstation 17B open-weights image generator.',
        totalSizeMb: 22500,
        isUncensored: true,
        requiredNodes: [],
        artifacts: [
          {
            url: 'https://example.com/hidream.safetensors',
            targetSubdir: 'diffusion_models',
            filename: 'hidream_i1_full_fp8.safetensors',
            sizeMb: 22500,
          },
        ],
        fitStatus: 'tooLarge',
      },
      {
        id: 'realesrgan-x4plus',
        name: 'Real-ESRGAN x4plus (4x Local Upscale)',
        lane: 'image',
        description: '4x local image upscaler.',
        totalSizeMb: 67,
        isUncensored: true,
        requiredNodes: [],
        artifacts: [
          {
            url: 'https://example.com/esrgan.safetensors',
            targetSubdir: 'upscale_models',
            filename: 'RealESRGAN_x4plus.safetensors',
            sizeMb: 67,
          },
        ],
        fitStatus: 'fitsVram',
      },
      {
        id: 'framepack-f1',
        name: 'FramePack F1 (Image-to-Video)',
        lane: 'video',
        description: 'Progressive image-to-video diffusion bundle.',
        totalSizeMb: 5420,
        isUncensored: false,
        requiredNodes: ['FramePackSampler'],
        artifacts: [
          {
            url: 'https://example.com/framepack.safetensors',
            targetSubdir: 'diffusion_models',
            filename: 'FramePackI2V_HY_bf16.safetensors',
            sizeMb: 4380,
          },
          {
            url: 'https://example.com/vae.safetensors',
            targetSubdir: 'vae',
            filename: 'hunyuan_video_vae_bf16.safetensors',
            sizeMb: 1040,
          },
        ],
        fitStatus: 'fitsVram',
      },
      {
        id: 'wan-2-2-rapid-aio-uncensored',
        name: 'Wan 2.2 Rapid AIO (Uncensored I2V GGUF)',
        lane: 'video',
        description: 'Fast all-in-one uncensored Wan 2.2 Image-to-Video GGUF.',
        totalSizeMb: 10400,
        isUncensored: true,
        requiredNodes: ['UnetLoaderGGUF'],
        artifacts: [
          {
            url: 'https://example.com/wan-i2v.gguf',
            targetSubdir: 'unet',
            filename: 'wan2.2-i2v-rapid-aio.gguf',
            sizeMb: 10400,
          },
        ],
        fitStatus: 'partialOffload',
      },
      {
        id: 'ace-step-1-5-turbo',
        name: 'ACE Step 1.5 Turbo',
        lane: 'music',
        description: 'Fast local text-to-music diffusion model.',
        totalSizeMb: 3850,
        isUncensored: false,
        requiredNodes: ['ACEStepGenerate'],
        artifacts: [
          {
            url: 'https://example.com/acestep.safetensors',
            targetSubdir: 'checkpoints',
            filename: 'ace_step_v1_3.5b.safetensors',
            sizeMb: 3850,
          },
        ],
        fitStatus: 'fitsVram',
      },
    ];

    // 1. Models -> Image
    useAppStore.setState({ modelsCategory: 'image' });
    const { rerender } = render(
      <ModelsView
        initialCatalog={MOCK_CATALOG}
        initialEngines={OFFLINE_ENGINES}
        initialMediaCatalog={mediaCatalog}
      />,
    );

    // Hardware fit advisory lines rendered for all 3 fit statuses
    expect(screen.getAllByText('Runs smoothly on your PC').length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getByText('Tight on your GPU: runs with RAM offload (slower)'),
    ).toBeInTheDocument();
    expect(screen.getByText('Needs more VRAM than your current GPU')).toBeInTheDocument();

    // Filter Image by Unfiltered
    await user.click(screen.getByRole('button', { name: /^unfiltered$/i }));
    expect(screen.getByText('DreamShaper XL Turbo v2')).toBeInTheDocument();
    expect(screen.getByText('HiDream-I1 Full (FP8)')).toBeInTheDocument();
    expect(screen.queryByText('Qwen-Image 2.1 (INT8)')).not.toBeInTheDocument();

    // Filter Image by Fits my PC (narrows out tooLarge HiDream-I1)
    await user.click(screen.getByRole('button', { name: /fits my pc/i }));
    expect(screen.getByText('DreamShaper XL Turbo v2')).toBeInTheDocument();
    expect(screen.getByText('Real-ESRGAN x4plus (4x Local Upscale)')).toBeInTheDocument();
    expect(screen.queryByText('HiDream-I1 Full (FP8)')).not.toBeInTheDocument();

    // Filter Image by Fast sub-tag (DreamShaper Turbo matches, Real-ESRGAN does not)
    await user.click(screen.getByRole('button', { name: /^fast$/i }));
    expect(screen.getByText('DreamShaper XL Turbo v2')).toBeInTheDocument();
    expect(
      screen.queryByText('Real-ESRGAN x4plus (4x Local Upscale)'),
    ).not.toBeInTheDocument();

    // Reset safety & size tier, switch to Models -> Video
    await user.click(screen.getByRole('button', { name: /^all safety$/i }));
    act(() => {
      useAppStore.setState({ modelsCategory: 'video' });
    });
    rerender(
      <ModelsView
        initialCatalog={MOCK_CATALOG}
        initialEngines={OFFLINE_ENGINES}
        initialMediaCatalog={mediaCatalog}
      />,
    );

    // Video includes music lane entries when browsing
    expect(screen.getByText('FramePack F1 (Image-to-Video)')).toBeInTheDocument();
    expect(screen.getByText('ACE Step 1.5 Turbo')).toBeInTheDocument();

    // Filter Video by Image to video sub-tag (excludes ACE Step music)
    await user.click(screen.getByRole('button', { name: /^image to video$/i }));
    expect(screen.getByText('FramePack F1 (Image-to-Video)')).toBeInTheDocument();
    expect(screen.queryByText('ACE Step 1.5 Turbo')).not.toBeInTheDocument();

    // Reset size tier to All via Size tiers group, then filter Video by Unfiltered
    await user.click(screen.getByRole('button', { name: /^unfiltered$/i }));
    expect(screen.queryByText('FramePack F1 (Image-to-Video)')).not.toBeInTheDocument();

    // Select Medium 10-20 GB to see Wan 2.2 Rapid AIO (10400 MB, Unfiltered + I2V)
    await user.click(screen.getByRole('button', { name: /medium 10-20 gb/i }));
    expect(screen.getByText('Wan 2.2 Rapid AIO (Uncensored I2V GGUF)')).toBeInTheDocument();
  });
});
