import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { StudioView } from '../StudioView';
import { useAppStore } from '../../../store/useAppStore';
import type {
  ComfyUiStatus,
  LocalLoraFile,
  MediaCatalogEntry,
  StudioGenerationRecord,
} from '../../../types/kiln';

const SAMPLE_OFFLINE_STATUS: ComfyUiStatus = {
  status: 'notInstalled',
  baseUrl: 'http://127.0.0.1:8188',
  isManaged: true,
  installDir: 'C:\\Kiln\\comfyui',
  vramMode: 'lowvram',
};

const SAMPLE_ONLINE_STATUS: ComfyUiStatus = {
  status: 'managedRunning',
  baseUrl: 'http://127.0.0.1:8188',
  isManaged: true,
  installDir: 'C:\\Kiln\\comfyui',
  vramMode: 'normalvram',
};

const SAMPLE_CATALOG: MediaCatalogEntry[] = [
  {
    id: 'juggernaut-xl-v9',
    name: 'Juggernaut XL v9',
    lane: 'image',
    description: 'Photorealistic uncensored SDXL checkpoint.',
    totalSizeMb: 6460,
    isUncensored: true,
    requiredNodes: [],
    artifacts: [
      {
        url: 'https://example.local/juggernaut.safetensors',
        targetSubdir: 'checkpoints',
        filename: 'Juggernaut-XL_v9.safetensors',
        sizeMb: 6460,
      },
    ],
    fitStatus: 'fitsVram',
  },
  {
    id: 'flux-1-schnell-gguf-q4',
    name: 'FLUX.1 schnell (GGUF Q4)',
    lane: 'image',
    description: '4-step FLUX.1 schnell quantized GGUF bundle.',
    totalSizeMb: 6840,
    isUncensored: false,
    requiredNodes: ['UnetLoaderGGUF'],
    artifacts: [
      {
        url: 'https://example.local/flux.gguf',
        targetSubdir: 'unet',
        filename: 'flux1-schnell-Q4_K_S.gguf',
        sizeMb: 4420,
      },
      {
        url: 'https://example.local/ae.safetensors',
        targetSubdir: 'vae',
        filename: 'ae.safetensors',
        sizeMb: 324,
      },
    ],
    fitStatus: 'partialOffload',
  },
  {
    id: 'wan-2-1-1-3b-fp8',
    name: 'Wan 2.1 T2V 1.3B (FP8)',
    lane: 'video',
    description: 'Wan 2.1 1.3B text-to-video diffusion model.',
    totalSizeMb: 8150,
    isUncensored: false,
    requiredNodes: [],
    artifacts: [
      {
        url: 'https://example.local/wan.safetensors',
        targetSubdir: 'diffusion_models',
        filename: 'wan2.1_t2v_1.3B_bf16.safetensors',
        sizeMb: 2840,
      },
    ],
    fitStatus: 'tooLarge',
  },
];

const SAMPLE_LORAS: LocalLoraFile[] = [
  {
    filename: 'aria_character.safetensors',
    path: 'C:\\Kiln\\comfyui\\ComfyUI\\models\\loras\\aria_character.safetensors',
    sizeMb: 144,
  },
];

const SAMPLE_GENERATIONS: StudioGenerationRecord[] = [
  {
    id: 'gen-img-1',
    lane: 'image',
    prompt: 'Warm ceramic workshop at golden hour',
    negativePrompt: 'blurry',
    modelName: 'Juggernaut-XL_v9.safetensors',
    lorasJson: '[]',
    paramsJson: '{"width":1024,"height":1024,"steps":20,"cfg":7}',
    outputPath: 'C:\\Kiln\\outputs\\kiln_image_001.png',
    mimeType: 'image/png',
    seed: 42,
    createdAt: 1700000000,
  },
];

describe('StudioView', () => {
  beforeEach(() => {
    cleanup();
    useAppStore.setState({
      activeStudioLane: 'image',
      studioGalleryFilter: 'all',
      comfyStatus: SAMPLE_ONLINE_STATUS,
      studioGenerations: SAMPLE_GENERATIONS,
      studioCharacters: [],
      localLoras: SAMPLE_LORAS,
      mediaDrawerOpen: false,
      studioBusy: false,
    });
  });

  it('switches_across_all_five_studio_lanes', async () => {
    const user = userEvent.setup();
    render(<StudioView initialCatalog={SAMPLE_CATALOG} />);

    expect(screen.getByTestId('workspace-studio')).toBeInTheDocument();

    const laneSwitcher = screen.getByRole('tablist', { name: /studio lanes/i });
    expect(within(laneSwitcher).getByRole('tab', { name: 'Image' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Text to Image' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Inpaint' })).toBeInTheDocument();

    await user.click(within(laneSwitcher).getByRole('tab', { name: 'Video' }));
    expect(within(laneSwitcher).getByRole('tab', { name: 'Video' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Text to Video' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Image to Video' })).toBeInTheDocument();
    expect(screen.getByLabelText(/fps/i)).toBeInTheDocument();

    await user.click(within(laneSwitcher).getByRole('tab', { name: 'Music' }));
    expect(within(laneSwitcher).getByRole('tab', { name: 'Music' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByLabelText(/duration/i)).toBeInTheDocument();

    await user.click(within(laneSwitcher).getByRole('tab', { name: '3D' }));
    expect(within(laneSwitcher).getByRole('tab', { name: '3D' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Image to 3D' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Text to 3D' })).toBeInTheDocument();

    await user.click(within(laneSwitcher).getByRole('tab', { name: 'Characters' }));
    expect(within(laneSwitcher).getByRole('tab', { name: 'Characters' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByTestId('character-studio-panel')).toBeInTheDocument();
    expect(screen.getByLabelText(/character name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/trigger word/i)).toBeInTheDocument();
  });

  it('shows_comfyui_offline_banner_and_opens_media_models_drawer', async () => {
    const user = userEvent.setup();
    useAppStore.setState({ comfyStatus: SAMPLE_OFFLINE_STATUS });

    render(<StudioView initialCatalog={SAMPLE_CATALOG} />);

    expect(screen.getByRole('heading', { name: 'Event Horizon' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next artwork' }));
    expect(screen.getByRole('heading', { name: 'Orbit 09' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Use prompt' }));
    expect(screen.getByDisplayValue(/close-up of a space pilot/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'ComfyUI setup' }));
    expect(screen.getByTestId('comfy-offline-banner')).toBeVisible();
    expect(
      screen.getByRole('button', { name: /install comfyui portable/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /re-check comfyui/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /media models/i }));
    const drawer = screen.getByRole('dialog', { name: /media models/i });
    expect(drawer).toBeInTheDocument();

    expect(within(drawer).getByText('Fits VRAM')).toBeInTheDocument();
    expect(within(drawer).getByText('Partial Offload')).toBeInTheDocument();
    expect(within(drawer).getByText('Too Large')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: /media models/i })).not.toBeInTheDocument();
  });

  it('renders_inpaint_canvas_and_lora_strength_slider_and_animate_to_video', async () => {
    const user = userEvent.setup();
    render(<StudioView initialCatalog={SAMPLE_CATALOG} />);

    // Select Inpaint submode and verify InpaintCanvas mounts
    await user.click(screen.getByRole('button', { name: 'Inpaint' }));
    expect(screen.getByTestId('inpaint-canvas')).toBeInTheDocument();

    // Add a LoRA and verify its strength slider renders
    const loraSelect = screen.getByLabelText(/add lora/i);
    await user.selectOptions(loraSelect, 'aria_character.safetensors');
    await user.click(screen.getByRole('button', { name: /add lora/i }));

    expect(screen.getAllByText('aria_character.safetensors').length).toBeGreaterThanOrEqual(2);
    expect(
      screen.getByLabelText(/strength for aria_character\.safetensors/i),
    ).toBeInTheDocument();

    // Click Animate to Video on the gallery image -> switches to Video (img2vid) with image preloaded
    await user.click(screen.getByRole('button', { name: /animate to video/i }));

    const laneSwitcher = screen.getByRole('tablist', { name: /studio lanes/i });
    expect(within(laneSwitcher).getByRole('tab', { name: 'Video' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Image to Video' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByLabelText(/source image/i)).toHaveValue(
      'C:\\Kiln\\outputs\\kiln_image_001.png',
    );
  });

  it('supports_11_lane_create_tabs_scene_builder_frames_slider_and_custom_workflow', async () => {
    const user = userEvent.setup();
    render(<StudioView initialCatalog={SAMPLE_CATALOG} />);

    const laneSwitcher = screen.getByRole('tablist', { name: /studio lanes/i });
    expect(within(laneSwitcher).getAllByRole('tab')).toHaveLength(11);

    // Cutout lane
    await user.click(within(laneSwitcher).getByRole('tab', { name: 'Cutout' }));
    expect(within(laneSwitcher).getByRole('tab', { name: 'Cutout' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByLabelText(/source image/i)).toBeInTheDocument();

    // Enhance lane
    await user.click(within(laneSwitcher).getByRole('tab', { name: 'Enhance' }));
    expect(within(laneSwitcher).getByRole('tab', { name: 'Enhance' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByLabelText(/source image/i)).toBeInTheDocument();

    // Scene lane + adding a scene
    await user.click(within(laneSwitcher).getByRole('tab', { name: 'Scene' }));
    expect(within(laneSwitcher).getByRole('tab', { name: 'Scene' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByTestId('scene-builder')).toBeInTheDocument();
    expect(screen.getByLabelText('Scene 1')).toBeInTheDocument();
    expect(screen.getByLabelText('Scene 2')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /add scene/i }));
    expect(screen.getByLabelText('Scene 3')).toBeInTheDocument();

    expect(screen.getByRole('button', { name: /render & join.*15s/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/duration per new scene/i)).toHaveValue(5);
    expect(screen.getByLabelText(/indonesian voice/i)).toBeChecked();
    await user.click(within(laneSwitcher).getByRole('tab', { name: 'Video' }));
    expect(screen.getByLabelText(/^frames$/i)).toHaveAttribute('type', 'range');
    expect(screen.getByLabelText(/^frames count$/i)).not.toHaveAttribute('max');
    expect(screen.getByLabelText(/duration/i)).not.toHaveAttribute('max');

    // Extend lane
    await user.click(within(laneSwitcher).getByRole('tab', { name: 'Extend' }));
    expect(within(laneSwitcher).getByRole('tab', { name: 'Extend' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByLabelText(/source image/i)).toBeInTheDocument();

    // Custom ComfyUI workflow panel toggle
    const customBtn = screen.getByRole('button', { name: /use your own comfyui workflow/i });
    await user.click(customBtn);
    expect(customBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('custom-workflow-panel')).toBeInTheDocument();
    expect(screen.getByLabelText(/custom comfyui workflow json/i)).toBeInTheDocument();

    // Collapsible right Gallery rail
    const galleryToggle = screen.getByRole('button', { name: /gallery/i });
    expect(galleryToggle).toHaveAttribute('aria-expanded', 'true');
    await user.click(galleryToggle);
    expect(galleryToggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('filters_models_strictly_by_submode_sorts_installed_first_and_shows_cpu_fallback_banner', async () => {
    const user = userEvent.setup();
    useAppStore.setState({
      comfyStatus: {
        ...SAMPLE_ONLINE_STATUS,
        vramMode: 'cpu-fallback',
      },
    });

    const hardeningCatalog: MediaCatalogEntry[] = [
      {
        ...SAMPLE_CATALOG[0],
        installed: false,
      },
      {
        id: 'dreamshaper-8',
        name: 'DreamShaper 8',
        lane: 'image',
        description: 'SD 1.5 checkpoint.',
        totalSizeMb: 2100,
        isUncensored: true,
        requiredNodes: [],
        artifacts: [
          {
            url: 'https://example.local/dreamshaper_8.safetensors',
            targetSubdir: 'checkpoints',
            filename: 'dreamshaper_8.safetensors',
            sizeMb: 2100,
          },
        ],
        fitStatus: 'fitsVram',
        installed: true,
      },
      {
        id: 'realesrgan-x4plus',
        name: 'Real-ESRGAN x4plus',
        lane: 'image',
        description: '4x local upscaler.',
        totalSizeMb: 67,
        isUncensored: true,
        requiredNodes: [],
        artifacts: [
          {
            url: 'https://example.local/realesrgan.safetensors',
            targetSubdir: 'upscale_models',
            filename: 'RealESRGAN_x4plus.safetensors',
            sizeMb: 67,
          },
        ],
        fitStatus: 'fitsVram',
        installed: true,
      },
    ];

    render(<StudioView initialCatalog={hardeningCatalog} />);

    // CPU fallback banner is visible and dismissible
    const cpuBanner = screen.getByTestId('cpu-fallback-banner');
    expect(cpuBanner).toBeInTheDocument();
    expect(cpuBanner).toHaveTextContent(/CPU fallback mode/i);
    await user.click(screen.getByRole('button', { name: /dismiss cpu fallback notice/i }));
    expect(screen.queryByTestId('cpu-fallback-banner')).not.toBeInTheDocument();

    // Text to Image lists only checkpoints, sorted installed-first, with status labels, and auto-selects installed
    const modelSelect = screen.getByLabelText(/model checkpoint/i) as HTMLSelectElement;
    const imageOptions = Array.from(modelSelect.options).map((o) => o.text);
    expect(imageOptions).toEqual([
      'DreamShaper 8 (Installed)',
      'Juggernaut XL v9 (Not downloaded)',
    ]);
    expect(modelSelect.value).toBe('dreamshaper_8.safetensors');

    // Switching to Enhance lists ONLY upscale_models
    const laneSwitcher = screen.getByRole('tablist', { name: /studio lanes/i });
    await user.click(within(laneSwitcher).getByRole('tab', { name: 'Enhance' }));
    const enhanceOptions = Array.from(modelSelect.options).map((o) => o.text);
    expect(enhanceOptions).toEqual(['Real-ESRGAN x4plus (Installed)']);
    expect(modelSelect.value).toBe('RealESRGAN_x4plus.safetensors');
  });
});
