import { ImageBoard, readBoard } from './ImageBoard';
import { Storyboard, type StoryboardActions } from './Storyboard';
import { PrismIcon } from '../PrismIcon';
import { Inspiration } from './Inspiration';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invokeCommand, isTauriRuntime, listenEvent } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import type {
  CharacterTrainProgressEvent,
  CharacterTrainRequest,
  ComfyInstallProgressEvent,
  ComfyUiStatus,
  CustomNodeLogEvent,
  LocalLoraFile,
  LoraSelection,
  MediaCatalogEntry,
  MediaDownloadProgressEvent,
  StudioCharacterRecord,
  StudioGalleryFilter,
  StudioGenerationRecord,
  StudioLane,
  StudioProgressEvent,
  WorkflowRequest,
} from '../../types/kiln';
import { CharacterStudioPanel } from './CharacterStudioPanel';
import { MediaModelsDrawer } from './MediaModelsDrawer';
import { StudioGallery } from './StudioGallery';

export type CreateTabId =
  | 'image'
  | 'edit'
  | 'cutout'
  | 'enhance'
  | 'video'
  | 'animate'
  | 'scene'
  | 'characters'
  | 'music'
  | 'extend'
  | 'model3d';

export const STUDIO_CREATE_TABS: ReadonlyArray<{
  id: CreateTabId;
  label: string;
  lane: StudioLane;
  defaultSubmode: string;
}> = [
  { id: 'image', label: 'Image', lane: 'image', defaultSubmode: 'txt2img' },
  { id: 'edit', label: 'Edit', lane: 'image', defaultSubmode: 'inpaint' },
  { id: 'cutout', label: 'Cutout', lane: 'image', defaultSubmode: 'remove_bg' },
  { id: 'enhance', label: 'Enhance', lane: 'image', defaultSubmode: 'enhance' },
  { id: 'video', label: 'Video', lane: 'video', defaultSubmode: 'txt2vid' },
  { id: 'animate', label: 'Animate', lane: 'video', defaultSubmode: 'img2vid' },
  { id: 'scene', label: 'Scene', lane: 'video', defaultSubmode: 'scene' },
  { id: 'characters', label: 'Characters', lane: 'characters', defaultSubmode: '' },
  { id: 'music', label: 'Music', lane: 'music', defaultSubmode: 'music' },
  { id: 'extend', label: 'Extend', lane: 'video', defaultSubmode: 'extend' },
  { id: 'model3d', label: '3D', lane: 'model3d', defaultSubmode: 'img23d' },
];

export const STUDIO_LANES: ReadonlyArray<{ id: StudioLane; label: string }> = [
  { id: 'image', label: 'Image' },
  { id: 'video', label: 'Video' },
  { id: 'music', label: 'Music' },
  { id: 'model3d', label: '3D' },
  { id: 'characters', label: 'Characters' },
];

export const STUDIO_GALLERY_FILTERS: ReadonlyArray<{ id: StudioGalleryFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'image', label: 'Images' },
  { id: 'video', label: 'Videos' },
  { id: 'music', label: 'Music' },
  { id: '3d', label: '3D' },
];

const SUBMODES_BY_TAB: Partial<
  Record<CreateTabId, ReadonlyArray<{ id: string; label: string }>>
> = {
  image: [
    { id: 'txt2img', label: 'Text to Image' },
    { id: 'img2img', label: 'Img2Img' },
    { id: 'inpaint', label: 'Inpaint' },
  ],
  edit: [
    { id: 'inpaint', label: 'Inpaint' },
    { id: 'img2img', label: 'Img2Img' },
  ],
  video: [
    { id: 'txt2vid', label: 'Text to Video' },
    { id: 'img2vid', label: 'Image to Video' },
  ],
  model3d: [
    { id: 'img23d', label: 'Image to 3D' },
    { id: 'txt23d', label: 'Text to 3D' },
  ],
};

const SUBMODES_BY_LANE: Record<StudioLane, ReadonlyArray<{ id: string; label: string }>> = {
  image: [
    { id: 'txt2img', label: 'Text to Image' },
    { id: 'img2img', label: 'Img2Img' },
    { id: 'inpaint', label: 'Inpaint' },
    { id: 'remove_bg', label: 'Remove BG' },
    { id: 'enhance', label: 'Enhance' },
  ],
  video: [
    { id: 'txt2vid', label: 'Text to Video' },
    { id: 'img2vid', label: 'Image to Video' },
    { id: 'scene', label: 'Scene' },
    { id: 'extend', label: 'Extend' },
  ],
  music: [{ id: 'music', label: 'Text to Music' }],
  model3d: [
    { id: 'img23d', label: 'Image to 3D' },
    { id: 'txt23d', label: 'Text to 3D' },
  ],
  characters: [],
};

type SizeTier = '512p' | '672p' | '1024p' | '1536p';

const SIZE_TIERS: ReadonlyArray<SizeTier> = ['512p', '672p', '1024p', '1536p'];

const ASPECT_PRESETS: ReadonlyArray<{ id: string; label: string; ratioW: number; ratioH: number }> = [
  { id: '1:1', label: '1:1 Square', ratioW: 1, ratioH: 1 },
  { id: '16:9', label: '16:9 Wide', ratioW: 16, ratioH: 9 },
  { id: '9:16', label: '9:16 Portrait', ratioW: 9, ratioH: 16 },
  { id: '4:3', label: '4:3 Classic', ratioW: 4, ratioH: 3 },
  { id: '512', label: 'Low VRAM (512)', ratioW: 1, ratioH: 1 },
];

function computeDimensions(aspectId: string, tier: SizeTier, wan = false): { width: number; height: number } {
  if (aspectId === '512') {
    return { width: 512, height: 512 };
  }
  const base = tier === '512p' ? 512 : tier === '672p' ? 672 : tier === '1536p' ? 1536 : 1024;
  const preset = ASPECT_PRESETS.find((p) => p.id === aspectId) ?? ASPECT_PRESETS[0];
  const grid = wan ? 32 : 64;
  const roundToGrid = (n: number) => Math.max(256, Math.round(n / grid) * grid);
  if (preset.ratioW >= preset.ratioH) {
    return {
      width: roundToGrid(base),
      height: roundToGrid((base * preset.ratioH) / preset.ratioW),
    };
  }
  return {
    width: roundToGrid((base * preset.ratioW) / preset.ratioH),
    height: roundToGrid(base),
  };
}

function CreateTabIcon({ id }: { id: CreateTabId }) {
  const common = {
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };

  switch (id) {
    case 'image':
      return (
        <svg {...common}>
          <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
          <circle cx="5.5" cy="6" r="1" />
          <path d="M2.5 11.5l3.2-3 2.5 2.2 2.1-1.8 3.2 2.6" />
        </svg>
      );
    case 'edit':
      return (
        <svg {...common}>
          <path d="M11 2.5l2.5 2.5-7.5 7.5H3.5V10L11 2.5z" />
        </svg>
      );
    case 'cutout':
      return (
        <svg {...common}>
          <rect x="2.5" y="2.5" width="7.5" height="7.5" rx="1" strokeDasharray="2 1.5" />
          <rect x="6" y="6" width="7.5" height="7.5" rx="1" />
        </svg>
      );
    case 'enhance':
      return (
        <svg {...common}>
          <path d="M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10" />
          <path d="M6 6L2.5 2.5M10 6l3.5-3.5M6 10l-3.5 3.5M10 10l3.5 3.5" />
        </svg>
      );
    case 'video':
      return (
        <svg {...common}>
          <rect x="2" y="3" width="12" height="10" rx="1.5" />
          <path d="M6.5 5.8l4 2.2-4 2.2V5.8z" />
        </svg>
      );
    case 'animate':
      return (
        <svg {...common}>
          <rect x="2" y="3.5" width="8" height="9" rx="1.2" />
          <path d="M12 5.5l2 2.5-2 2.5M10 8h4" />
        </svg>
      );
    case 'scene':
      return (
        <svg {...common}>
          <rect x="1.5" y="3" width="13" height="10" rx="1.5" />
          <path d="M6 3v10M10 3v10" />
        </svg>
      );
    case 'characters':
      return (
        <svg {...common}>
          <circle cx="8" cy="5.5" r="2.5" />
          <path d="M3 13.5c.8-2.4 2.6-3.5 5-3.5s4.2 1.1 5 3.5" />
        </svg>
      );
    case 'music':
      return (
        <svg {...common}>
          <path d="M6.5 11.5V4l6-1.5v7.5" />
          <circle cx="4.8" cy="11.8" r="1.7" />
          <circle cx="10.8" cy="10.3" r="1.7" />
        </svg>
      );
    case 'extend':
      return (
        <svg {...common}>
          <rect x="2" y="4" width="6.5" height="8" rx="1" />
          <path d="M10.5 8h3.5M12 5.8L14.2 8 12 10.2" />
        </svg>
      );
    case 'model3d':
      return (
        <svg {...common}>
          <path d="M8 2l5.5 3v6L8 14l-5.5-3V5L8 2z" />
          <path d="M8 8l5.5-3M8 8L2.5 5M8 8v6" />
        </svg>
      );
  }
}

const NODE_CLASS_TO_MANAGED_ID: Record<string, { id: string; repo: string }> = {
  BRIA_RMBG_ModelLoader_Zho: {
    id: 'remove-bg',
    repo: 'https://github.com/ZHO-ZHO-ZHO/ComfyUI-BRIA_AI-RMBG.git',
  },
  BRIA_RMBG_Zho: {
    id: 'remove-bg',
    repo: 'https://github.com/ZHO-ZHO-ZHO/ComfyUI-BRIA_AI-RMBG.git',
  },
  ADE_LoadAnimateDiffModel: {
    id: 'animatediff',
    repo: 'https://github.com/Kosinkadink/ComfyUI-AnimateDiff-Evolved.git',
  },
  ADE_ApplyAnimateDiffModelSimple: {
    id: 'animatediff',
    repo: 'https://github.com/Kosinkadink/ComfyUI-AnimateDiff-Evolved.git',
  },
  ADE_UseEvolvedSampling: {
    id: 'animatediff',
    repo: 'https://github.com/Kosinkadink/ComfyUI-AnimateDiff-Evolved.git',
  },
  VHS_VideoCombine: {
    id: 'video-helper-suite',
    repo: 'https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite.git',
  },
  LoadFramePackModel: {
    id: 'framepack',
    repo: 'https://github.com/kijai/ComfyUI-FramePackWrapper.git',
  },
  FramePackSampler: {
    id: 'framepack',
    repo: 'https://github.com/kijai/ComfyUI-FramePackWrapper.git',
  },
  ACEStepGenerate: {
    id: 'ace-step',
    repo: 'https://github.com/billwuhao/ComfyUI_ACE-Step.git',
  },
  TripoSRModelLoader: {
    id: 'triposr',
    repo: 'https://github.com/flowtyone/ComfyUI-Flowty-TripoSR.git',
  },
  TripoSRSampler: {
    id: 'triposr',
    repo: 'https://github.com/flowtyone/ComfyUI-Flowty-TripoSR.git',
  },
  TripoSRSaveMesh: {
    id: 'triposr',
    repo: 'https://github.com/flowtyone/ComfyUI-Flowty-TripoSR.git',
  },
  UnetLoaderGGUF: {
    id: 'comfyui-gguf',
    repo: 'https://github.com/city96/ComfyUI-GGUF.git',
  },
};

function catalogLaneKey(lane: StudioLane): string {
  return lane === 'model3d' ? '3d' : lane;
}

function defaultSubmodeForLane(lane: StudioLane): string {
  return SUBMODES_BY_LANE[lane][0]?.id ?? 'txt2img';
}

function loraFilenameFromPath(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || path;
}

interface StudioViewProps {
  initialCatalog?: MediaCatalogEntry[];
}

export function StudioView({ initialCatalog }: StudioViewProps) {
  const activeLane = useAppStore((s) => s.activeStudioLane);
  const setActiveLane = useAppStore((s) => s.setActiveStudioLane);
  const galleryFilter = useAppStore((s) => s.studioGalleryFilter);
  const comfyStatus = useAppStore((s) => s.comfyStatus);
  const setComfyStatus = useAppStore((s) => s.setComfyStatus);
  const generations = useAppStore((s) => s.studioGenerations);
  const setGenerations = useAppStore((s) => s.setStudioGenerations);
  const characters = useAppStore((s) => s.studioCharacters);
  const setCharacters = useAppStore((s) => s.setStudioCharacters);
  const localLoras = useAppStore((s) => s.localLoras);
  const setLocalLoras = useAppStore((s) => s.setLocalLoras);
  const mediaDrawerOpen = useAppStore((s) => s.mediaDrawerOpen);
  const setMediaDrawerOpen = useAppStore((s) => s.setMediaDrawerOpen);
  const studioBusy = useAppStore((s) => s.studioBusy);
  const setStudioBusy = useAppStore((s) => s.setStudioBusy);

  const [catalog, setCatalog] = useState<MediaCatalogEntry[]>(initialCatalog ?? []);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [deletingBundleId, setDeletingBundleId] = useState<string | null>(null);
  const [activeCreateTab, setActiveCreateTab] = useState<CreateTabId>('image');
  const [submodeByLane, setSubmodeByLane] = useState<Record<StudioLane, string>>({
    image: 'txt2img',
    video: 'txt2vid',
    music: 'music',
    model3d: 'img23d',
    characters: '',
  });
  const [prompt, setPrompt] = useState('');
  const [negativePrompt, setNegativePrompt] = useState('');
  const [checkpointByLane, setCheckpointByLane] = useState<Record<StudioLane, string>>({
    image: '',
    video: '',
    music: '',
    model3d: '',
    characters: '',
  });
  const [aspectId, setAspectId] = useState('1:1');
  const [sizeTier, setSizeTier] = useState<SizeTier>('1024p');
  const [steps, setSteps] = useState(20);
  const [cfg, setCfg] = useState(7.0);
  const [seedInput, setSeedInput] = useState('');
  const [denoise, setDenoise] = useState(0.75);
  const [durationSec, setDurationSec] = useState(4);
  const [fps, setFps] = useState(16);
  const [frames, setFrames] = useState(81);
  const [inputImage, setInputImage] = useState('');
  const [endImage, setEndImage] = useState('');
  const [maskImage, setMaskImage] = useState<string | null>(null);
  const [selectedLoras, setSelectedLoras] = useState<LoraSelection[]>([]);
  const [loraPickerValue, setLoraPickerValue] = useState('');
  const [showCustomWorkflow, setShowCustomWorkflow] = useState(false);
  const [customWorkflowJson, setCustomWorkflowJson] = useState('');
  const [customWorkflowFileName, setCustomWorkflowFileName] = useState<string | null>(null);
  const customWorkflowFileRef = useRef<HTMLInputElement | null>(null);
  const [showSamples, setShowSamples] = useState<boolean | null>(null);
  const [galleryOpen, setGalleryOpen] = useState(true);

  const [selectedGenId, setSelectedGenId] = useState<string | null>(null);
  const [progress, setProgress] = useState<StudioProgressEvent | null>(null);
  const [installProgress, setInstallProgress] = useState<ComfyInstallProgressEvent | null>(null);
  const [downloads, setDownloads] = useState<Record<string, MediaDownloadProgressEvent>>({});
  const [missingNodes, setMissingNodes] = useState<string[]>([]);
  const [installingNodeId, setInstallingNodeId] = useState<string | null>(null);
  const [nodeLogLine, setNodeLogLine] = useState<string | null>(null);
  const [runtimeActionBusy, setRuntimeActionBusy] = useState(false);
  const [studioError, setStudioError] = useState<string | null>(null);
  const [cpuFallbackDismissed, setCpuFallbackDismissed] = useState(false);

  const [trainProgress, setTrainProgress] = useState<CharacterTrainProgressEvent | null>(null);
  const [trainingCharacter, setTrainingCharacter] = useState(false);
  const [characterError, setCharacterError] = useState<string | null>(null);

  const currentTabSpec = STUDIO_CREATE_TABS.find((t) => t.id === activeCreateTab);
  const resolvedCreateTab: CreateTabId =
    currentTabSpec && currentTabSpec.lane === activeLane
      ? activeCreateTab
      : activeLane === 'image'
        ? 'image'
        : activeLane === 'video'
          ? 'video'
          : activeLane === 'music'
            ? 'music'
            : activeLane === 'model3d'
              ? 'model3d'
              : 'characters';

  const activeSubmode = submodeByLane[activeLane] || defaultSubmodeForLane(activeLane);
  const tabSubmodes = SUBMODES_BY_TAB[resolvedCreateTab] ?? [];

  const laneCatalog = useMemo(() => {
    const key = catalogLaneKey(activeLane);
    let filtered = catalog.filter((entry) => entry.lane.toLowerCase() === key);
    if (activeLane === 'image') {
      if (activeSubmode === 'enhance') {
        filtered = filtered.filter((entry) =>
          entry.artifacts.some((a) => a.targetSubdir.toLowerCase() === 'upscale_models'),
        );
      } else if (
        activeSubmode === 'txt2img' ||
        activeSubmode === 'img2img' ||
        activeSubmode === 'inpaint'
      ) {
        filtered = filtered.filter((entry) =>
          entry.artifacts.some((a) => a.targetSubdir.toLowerCase() === 'checkpoints'),
        );
      } else {
        filtered = filtered.filter(
          (entry) =>
            !entry.artifacts.some((a) => a.targetSubdir.toLowerCase() === 'upscale_models'),
        );
      }
    }
    if (activeLane === 'video') {
      if (activeSubmode !== 'img2vid' && activeSubmode !== 'extend') {
        const t2vOnly = filtered.filter((entry) => entry.id.includes('animatediff') || entry.id === 'wan-2-2-ti2v-5b');
        if (t2vOnly.length > 0) {
          filtered = t2vOnly;
        }
      }
    }
    return [...filtered].sort(
      (a, b) => Number(Boolean(b.installed)) - Number(Boolean(a.installed)),
    );
  }, [activeLane, activeSubmode, catalog]);

  useEffect(() => {
    if (laneCatalog.length === 0) return;
    setCheckpointByLane((prev) => {
      const current = prev[activeLane]?.trim() ?? '';
      const matched = laneCatalog.find(
        (entry) => (entry.artifacts[0]?.filename ?? entry.id) === current,
      );
      const firstInstalled = laneCatalog.find((entry) => entry.installed === true);
      if (firstInstalled && (!matched || !matched.installed)) {
        const nextFile = firstInstalled.artifacts[0]?.filename ?? firstInstalled.id;
        if (nextFile !== current) {
          return { ...prev, [activeLane]: nextFile };
        }
      } else if (!matched && laneCatalog[0]) {
        const nextFile = laneCatalog[0].artifacts[0]?.filename ?? laneCatalog[0].id;
        if (nextFile !== current) {
          return { ...prev, [activeLane]: nextFile };
        }
      }
      return prev;
    });
  }, [activeLane, activeSubmode, laneCatalog]);

  const effectiveCheckpoint = useMemo(() => {
    const laneChoice = checkpointByLane[activeLane]?.trim();
    if (
      laneChoice &&
      (laneCatalog.length === 0 ||
        laneCatalog.some((entry) => (entry.artifacts[0]?.filename ?? entry.id) === laneChoice))
    ) {
      return laneChoice;
    }
    const firstArtifact = laneCatalog[0]?.artifacts[0]?.filename ?? laneCatalog[0]?.id;
    if (firstArtifact) return firstArtifact;
    if (activeLane === 'image' && activeSubmode === 'enhance') {
      return 'RealESRGAN_x4plus.safetensors';
    }
    if (activeLane === 'music') return 'ace_step_v1_3.5b.safetensors';
    if (activeLane === 'model3d') return 'triposr_model.ckpt';
    return 'Juggernaut-XL_v9_RunDiffusionPhoto_v2.safetensors';
  }, [activeLane, activeSubmode, checkpointByLane, laneCatalog]);

  const wanTi2v = effectiveCheckpoint === 'wan2.2_ti2v_5B_fp16.safetensors';
  const normalizeFrames = useCallback((n: number) =>
    wanTi2v ? Math.max(5, Math.ceil((n - 1) / 4) * 4 + 1) : Math.max(1, n), [wanTi2v]);

  const [translating, setTranslating] = useState(false);
  const [translation, setTranslation] = useState<{ source: string; text: string } | null>(null);
  async function translatePrompt() {
    setTranslating(true);
    setStudioError(null);
    setTranslation(null);
    try {
      const text = await invokeCommand<string>('studio_translate_prompt', { prompt: prompt.trim() });
      setTranslation({ source: prompt, text });
    } catch (error) {
      setStudioError(String(error));
    } finally {
      setTranslating(false);
    }
  }

  useEffect(() => {
    const motion = /^animatediff_/i.test(effectiveCheckpoint);
    const sd15 = /^dreamshaper_8/i.test(effectiveCheckpoint);
    setSelectedLoras([]);
    setSizeTier(motion || sd15 ? '512p' : '1024p');
    setSteps(motion ? 4 : sd15 ? 24 : 20);
    setCfg(wanTi2v ? 5 : motion ? 1.5 : 7);
    if (activeLane === 'video') {
      if (wanTi2v) setAspectId('16:9');
      setFrames(wanTi2v ? 49 : motion ? 16 : 81);
      setFps(wanTi2v ? 24 : motion ? 8 : 16);
      setDurationSec(wanTi2v || motion ? 2 : 5);
    }
  }, [activeLane, effectiveCheckpoint, wanTi2v]);

  const selectedGeneration = useMemo(() => {
    if (selectedGenId) {
      const found = generations.find((g) => g.id === selectedGenId);
      if (found) return found;
    }
    return generations[0] ?? null;
  }, [generations, selectedGenId]);

  const [showNegative, setShowNegative] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const isComfyOnline =
    comfyStatus?.status === 'managedRunning' || comfyStatus?.status === 'externalRunning';

  const needsSourceImage =
    activeSubmode === 'img2img' ||
    activeSubmode === 'inpaint' ||
    activeSubmode === 'remove_bg' ||
    activeSubmode === 'enhance' ||
    activeSubmode === 'img2vid' ||
    activeSubmode === 'extend' ||
    activeSubmode === 'img23d';

  const visibleGalleryGenerations = useMemo(
    () =>
      galleryFilter === 'all'
        ? generations
        : generations.filter((g) => g.lane.toLowerCase() === galleryFilter),
    [galleryFilter, generations],
  );

  const refreshStudioData = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const [status, mediaCatalog, loras, gens, chars] = await Promise.all([
        invokeCommand<ComfyUiStatus>('comfy_get_status'),
        invokeCommand<MediaCatalogEntry[]>('studio_get_media_catalog'),
        invokeCommand<LocalLoraFile[]>('studio_scan_loras'),
        invokeCommand<StudioGenerationRecord[]>('studio_list_generations', { laneFilter: null }),
        invokeCommand<StudioCharacterRecord[]>('studio_list_characters'),
      ]);
      setComfyStatus(status);
      setCatalog(mediaCatalog);
      setLocalLoras(loras);
      setGenerations(gens);
      setCharacters(chars);
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : String(err));
    } finally {
      setCatalogLoading(false);
    }
  }, [setCharacters, setComfyStatus, setGenerations, setLocalLoras]);

  useEffect(() => {
    void refreshStudioData();
  }, [refreshStudioData]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const unlisteners: Array<() => void> = [];

    const register = async <T,>(eventName: string, handler: (payload: T) => void) => {
      const unlisten = await listenEvent<T>(eventName, handler);
      if (!active) {
        unlisten();
        return;
      }
      unlisteners.push(unlisten);
    };

    const setup = async () => {
      await Promise.all([
        register<ComfyInstallProgressEvent>('comfy-install-progress', (ev) => {
          if (active) setInstallProgress(ev);
        }),
        register<MediaDownloadProgressEvent>('media-download-progress', (ev) => {
          if (active) {
            setDownloads((prev) => ({ ...prev, [ev.id]: ev }));
          }
        }),
        register<StudioProgressEvent>('studio-progress', (ev) => {
          if (active) setProgress(ev);
        }),
        register<CustomNodeLogEvent>('custom-node-log', (ev) => {
          if (active) setNodeLogLine(`[${ev.nodeId}] ${ev.line}`);
        }),
        register<CharacterTrainProgressEvent>('character-train-progress', (ev) => {
          if (active) {
            setTrainProgress(ev);
            if (ev.status === 'completed' || ev.status === 'failed' || ev.status === 'cancelled') {
              setTrainingCharacter(false);
            }
          }
        }),
      ]);
    };

    void setup();
    return () => {
      active = false;
      for (const fn of unlisteners) {
        fn();
      }
    };
  }, []);

  const motionInput = (activeSubmode === 'img2vid' || activeSubmode === 'extend') &&
    /^animatediff_/i.test(effectiveCheckpoint);

  const buildWorkflowRequest = useCallback(
    (overrides?: Partial<WorkflowRequest>): WorkflowRequest => {
      const dims = computeDimensions(aspectId, sizeTier, wanTi2v);
      const parsedSeed = seedInput.trim() ? Number.parseInt(seedInput.trim(), 10) : null;
      const customJson =
        showCustomWorkflow && customWorkflowJson.trim() ? customWorkflowJson.trim() : null;
      const resolvedInputImage =
        inputImage.trim() ||
        (selectedGeneration &&
        selectedGeneration.mimeType.startsWith('image/') &&
        (activeSubmode === 'img2vid' ||
          activeSubmode === 'extend' ||
          activeSubmode === 'img2img' ||
          activeSubmode === 'inpaint' ||
          activeSubmode === 'remove_bg' ||
          activeSubmode === 'enhance')
          ? selectedGeneration.outputPath
          : '');
      return {
        lane: activeLane,
        submode: customJson ? 'custom_workflow' : activeSubmode,
        prompt: prompt.trim(),
        negativePrompt: negativePrompt.trim() || null,
        checkpoint: effectiveCheckpoint,
        loras: selectedLoras,
        width: dims.width,
        height: dims.height,
        steps,
        cfg,
        seed: Number.isFinite(parsedSeed) ? parsedSeed : null,
        denoise:
          motionInput || activeSubmode === 'img2img' || activeSubmode === 'inpaint' ? denoise : null,
        inputImage: resolvedInputImage || null,
        maskImage: activeSubmode === 'inpaint' ? maskImage : null,
        durationSec:
          activeLane === 'video' || activeLane === 'music' ? durationSec : null,
        fps: activeLane === 'video' ? fps : null,
        frames: activeLane === 'video' ? normalizeFrames(frames) : null,
        endImage: activeSubmode === 'img2vid' && !wanTi2v && !motionInput ? endImage.trim() || null : null,
        customWorkflowJson: customJson,
        ...overrides,
      };
    },
    [
      activeLane,
      activeSubmode,
      aspectId,
      cfg,
      customWorkflowJson,
      denoise,
      motionInput,
      normalizeFrames,
      wanTi2v,
      durationSec,
      effectiveCheckpoint,
      endImage,
      fps,
      frames,
      inputImage,
      maskImage,
      negativePrompt,
      prompt,
      seedInput,
      selectedGeneration,
      selectedLoras,
      showCustomWorkflow,
      sizeTier,
      steps,
    ],
  );

  const hasLoras = selectedLoras.length > 0;

  const buildLaneProbeRequest = useCallback((): WorkflowRequest => {
    return {
      lane: activeLane,
      submode: activeSubmode,
      prompt: 'check',
      negativePrompt: null,
      checkpoint: effectiveCheckpoint || 'probe.safetensors',
      loras: hasLoras
        ? [{ filename: 'probe.safetensors', strengthModel: 1, strengthClip: 1 }]
        : [],
      width: 512,
      height: 512,
      steps: 1,
      cfg: 7.0,
      seed: null,
      denoise: null,
      inputImage: 'placeholder.png',
      maskImage: null,
      durationSec: null,
      fps: null,
    };
  }, [activeLane, activeSubmode, effectiveCheckpoint, hasLoras]);

  useEffect(() => {
    if (!isTauriRuntime() || !isComfyOnline || activeLane === 'characters' || activeSubmode === 'scene') {
      setMissingNodes([]);
      return;
    }
    let cancelled = false;
    const req = buildLaneProbeRequest();
    void invokeCommand<string[]>('studio_check_lane_nodes', { req })
      .then((missing) => {
        if (!cancelled) setMissingNodes(missing);
      })
      .catch(() => {
        if (!cancelled) setMissingNodes([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeLane, buildLaneProbeRequest, isComfyOnline]);

  const handleRecheckComfy = async () => {
    setStudioError(null);
    if (!isTauriRuntime()) return;
    setRuntimeActionBusy(true);
    try {
      const status = await invokeCommand<ComfyUiStatus>('comfy_get_status');
      setComfyStatus(status);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const missingMatch = msg.match(/^MISSING_NODES:(\[[^\]]*\]):/);
      if (missingMatch) {
        try {
          const parsed = JSON.parse(missingMatch[1]) as unknown;
          if (Array.isArray(parsed)) {
            setMissingNodes(parsed.filter((item): item is string => typeof item === 'string'));
            setStudioError(null);
            return;
          }
        } catch {
          // Fall through to showing raw message if JSON parsing fails.
        }
      }
      setStudioError(msg);
    } finally {
      setRuntimeActionBusy(false);
    }
  };

  const handleInstallComfy = async () => {
    setStudioError(null);
    if (!isTauriRuntime()) return;
    setRuntimeActionBusy(true);
    try {
      const status = await invokeCommand<ComfyUiStatus>('comfy_install_portable');
      setComfyStatus(status);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const missingMatch = msg.match(/^MISSING_NODES:(\[[^\]]*\]):/);
      if (missingMatch) {
        try {
          const parsed = JSON.parse(missingMatch[1]) as unknown;
          if (Array.isArray(parsed)) {
            setMissingNodes(parsed.filter((item): item is string => typeof item === 'string'));
            setStudioError(null);
            return;
          }
        } catch {
          // Fall through to showing raw message if JSON parsing fails.
        }
      }
      setStudioError(msg);
    } finally {
      setRuntimeActionBusy(false);
    }
  };

  const handleStartComfy = async () => {
    setStudioError(null);
    if (!isTauriRuntime()) return;
    setRuntimeActionBusy(true);
    try {
      const status = await invokeCommand<ComfyUiStatus>('comfy_start');
      setComfyStatus(status);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const missingMatch = msg.match(/^MISSING_NODES:(\[[^\]]*\]):/);
      if (missingMatch) {
        try {
          const parsed = JSON.parse(missingMatch[1]) as unknown;
          if (Array.isArray(parsed)) {
            setMissingNodes(parsed.filter((item): item is string => typeof item === 'string'));
            setStudioError(null);
            return;
          }
        } catch {
          // Fall through to showing raw message if JSON parsing fails.
        }
      }
      setStudioError(msg);
    } finally {
      setRuntimeActionBusy(false);
    }
  };

  const handleInstallCustomNode = async (nodeId: string) => {
    setStudioError(null);
    if (!isTauriRuntime()) return;
    setInstallingNodeId(nodeId);
    setNodeLogLine(null);
    try {
      await invokeCommand<string>('studio_install_custom_node', { nodeId });
      const updatedStatus = await invokeCommand<ComfyUiStatus>('comfy_get_status');
      setComfyStatus(updatedStatus);
      try {
        const updatedMissing = await invokeCommand<string[]>('studio_check_lane_nodes', {
          req: buildLaneProbeRequest(),
        });
        setMissingNodes(updatedMissing);
      } catch {
        setMissingNodes((prev) =>
          prev.filter((cls) => NODE_CLASS_TO_MANAGED_ID[cls]?.id !== nodeId),
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const missingMatch = msg.match(/^MISSING_NODES:(\[[^\]]*\]):/);
      if (missingMatch) {
        try {
          const parsed = JSON.parse(missingMatch[1]) as unknown;
          if (Array.isArray(parsed)) {
            setMissingNodes(parsed.filter((item): item is string => typeof item === 'string'));
            setStudioError(null);
            return;
          }
        } catch {
          // Fall through to showing raw message if JSON parsing fails.
        }
      }
      setStudioError(msg);
    } finally {
      setInstallingNodeId(null);
    }
  };

  const handleAddLora = () => {
    const target = loraPickerValue || localLoras[0]?.filename;
    if (!target) return;
    if (selectedLoras.some((l) => l.filename === target)) return;
    setSelectedLoras((prev) => [
      ...prev,
      { filename: target, strengthModel: 0.85, strengthClip: 0.85 },
    ]);
  };

  const handleUpdateLoraStrength = (filename: string, strength: number) => {
    setSelectedLoras((prev) =>
      prev.map((l) =>
        l.filename === filename
          ? { ...l, strengthModel: strength, strengthClip: strength }
          : l,
      ),
    );
  };

  const handleRemoveLora = (filename: string) => {
    setSelectedLoras((prev) => prev.filter((l) => l.filename !== filename));
  };

  const handleSelectCreateTab = (tab: (typeof STUDIO_CREATE_TABS)[number]) => {
    setActiveCreateTab(tab.id);
    setActiveLane(tab.lane);
    if (tab.defaultSubmode) {
      setSubmodeByLane((prev) => ({ ...prev, [tab.lane]: tab.defaultSubmode }));
    }
  };

  const handleLoadCustomWorkflowFile = (file: File | null) => {
    if (!file) return;
    setCustomWorkflowFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCustomWorkflowJson(reader.result);
      }
    };
    reader.readAsText(file);
  };

  const handleGenerate = async (overrides?: Partial<WorkflowRequest>) => {
    setStudioError(null);
    const req = buildWorkflowRequest(overrides);
    const hasScenePrompts = Array.isArray(req.scenes) && req.scenes.length > 0;
    const promptOptional =
      Boolean(req.customWorkflowJson) ||
      req.submode === 'remove_bg' ||
      req.submode === 'enhance' ||
      req.submode === 'img23d' ||
      (req.submode === 'scene' && hasScenePrompts);
    if (!req.prompt && !promptOptional) {
      setStudioError('Please enter a prompt before generating.');
      return;
    }
    if (!isTauriRuntime()) {
      setStudioError('Desktop runtime is required to execute local ComfyUI workflows.');
      return;
    }
    setStudioBusy(true);
    setProgress(null);
    try {
      const record = await invokeCommand<StudioGenerationRecord>('studio_generate', { req });
      const currentGenerations = useAppStore.getState().studioGenerations;
      setShowSamples(false);
      setGenerations([record, ...currentGenerations]);
      setSelectedGenId(record.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const missingMatch = msg.match(/^MISSING_NODES:(\[[^\]]*\]):/);
      if (missingMatch) {
        try {
          const parsed = JSON.parse(missingMatch[1]) as unknown;
          if (Array.isArray(parsed)) {
            setMissingNodes(parsed.filter((item): item is string => typeof item === 'string'));
            setStudioError(null);
            return;
          }
        } catch {
          // Fall through to showing raw message if JSON parsing fails.
        }
      }
      setStudioError(msg);
    } finally {
      setStudioBusy(false);
      setProgress(null);
    }
  };

  const handleCancelJob = async () => {
    if (!isTauriRuntime()) return;
    try {
      await invokeCommand<void>('studio_cancel_job');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const missingMatch = msg.match(/^MISSING_NODES:(\[[^\]]*\]):/);
      if (missingMatch) {
        try {
          const parsed = JSON.parse(missingMatch[1]) as unknown;
          if (Array.isArray(parsed)) {
            setMissingNodes(parsed.filter((item): item is string => typeof item === 'string'));
            setStudioError(null);
            return;
          }
        } catch {
          // Fall through to showing raw message if JSON parsing fails.
        }
      }
      setStudioError(msg);
    } finally {
      setStudioBusy(false);
      setProgress(null);
    }
  };

  const handleDownloadBundle = async (catalogId: string) => {
    setCatalogError(null);
    if (!isTauriRuntime()) return;
    try {
      await invokeCommand<string[]>('studio_download_model_bundle', { catalogId });
      const loras = await invokeCommand<LocalLoraFile[]>('studio_scan_loras');
      setLocalLoras(loras);
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCancelDownload = async (catalogId: string) => {
    if (!isTauriRuntime()) return;
    try {
      await invokeCommand<void>('studio_cancel_media_download', { catalogId });
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteBundle = async (catalogId: string) => {
    setCatalogError(null);
    if (!isTauriRuntime()) return;
    setDeletingBundleId(catalogId);
    try {
      await invokeCommand('studio_delete_media_bundle', { catalogId });
      setDownloads((prev) => {
        const next = { ...prev };
        delete next[catalogId];
        return next;
      });
      await refreshStudioData();
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingBundleId(null);
    }
  };

  const handleAnimateToVideo = (record: StudioGenerationRecord) => {
    setActiveCreateTab('video');
    setActiveLane('video');
    setSubmodeByLane((prev) => ({ ...prev, video: 'img2vid' }));
    setInputImage(record.outputPath);
  };

  const handleSendToInpaint = (record: StudioGenerationRecord) => {
    setActiveCreateTab('edit');
    setActiveLane('image');
    setSubmodeByLane((prev) => ({ ...prev, image: 'inpaint' }));
    setInputImage(record.outputPath);
  };

  const handleRemoveBg = (record: StudioGenerationRecord) => {
    setActiveCreateTab('cutout');
    setActiveLane('image');
    setSubmodeByLane((prev) => ({ ...prev, image: 'remove_bg' }));
    setInputImage(record.outputPath);
    if (isTauriRuntime() && isComfyOnline) {
      void handleGenerate({
        lane: 'image',
        submode: 'remove_bg',
        inputImage: record.outputPath,
      });
    }
  };

  const handleOpenOutputsFolder = async () => {
    if (!isTauriRuntime()) return;
    try {
      await invokeCommand<string>('studio_open_outputs_folder');
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBrowseImageFile = async (target: 'source' | 'end') => {
    setStudioError(null);
    if (isTauriRuntime()) {
      try {
        const picked = await invokeCommand<string | null>('studio_pick_image_file');
        if (picked && picked.trim()) {
          if (target === 'source') {
            setInputImage(picked.trim());
          } else {
            setEndImage(picked.trim());
          }
        }
      } catch (err) {
        setStudioError(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp,image/bmp';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          if (target === 'source') {
            setInputImage(reader.result);
          } else {
            setEndImage(reader.result);
          }
        }
      };
      reader.readAsDataURL(file);
    };
    input.click();
  };

  const handleDeleteGeneration = async (id: string) => {
    setStudioError(null);
    if (isTauriRuntime()) {
      try {
        await invokeCommand<void>('studio_delete_generation', { id });
      } catch (err) {
        setStudioError(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    const currentGenerations = useAppStore.getState().studioGenerations;
    const next = currentGenerations.filter((g) => g.id !== id);
    setGenerations(next);
    if (selectedGenId === id) {
      setSelectedGenId(next[0]?.id ?? null);
    }
  };

  const handleStartCharacterTraining = async (req: CharacterTrainRequest) => {
    setCharacterError(null);
    if (!isTauriRuntime()) {
      setCharacterError('Desktop runtime is required to run local LoRA training.');
      return;
    }
    setTrainingCharacter(true);
    setTrainProgress(null);
    try {
      const created = await invokeCommand<StudioCharacterRecord>(
        'studio_start_character_training',
        { req },
      );
      const currentCharacters = useAppStore.getState().studioCharacters;
      setCharacters([created, ...currentCharacters.filter((c) => c.id !== created.id)]);
      const loras = await invokeCommand<LocalLoraFile[]>('studio_scan_loras');
      setLocalLoras(loras);
    } catch (err) {
      setCharacterError(err instanceof Error ? err.message : String(err));
    } finally {
      setTrainingCharacter(false);
    }
  };

  const handleCancelCharacterTraining = async () => {
    if (!isTauriRuntime()) return;
    try {
      await invokeCommand<void>('studio_cancel_character_training');
    } catch (err) {
      setCharacterError(err instanceof Error ? err.message : String(err));
    } finally {
      setTrainingCharacter(false);
    }
  };

  const handleDeleteCharacter = async (id: string) => {
    setCharacterError(null);
    if (isTauriRuntime()) {
      try {
        await invokeCommand<void>('studio_delete_character', { id });
      } catch (err) {
        setCharacterError(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    const currentCharacters = useAppStore.getState().studioCharacters;
    setCharacters(currentCharacters.filter((c) => c.id !== id));
  };

  const handleUseCharacter = (
    character: StudioCharacterRecord,
    targetLane: 'image' | 'video',
  ) => {
    const loraFile = loraFilenameFromPath(character.loraPath);
    setSelectedLoras((prev) =>
      prev.some((l) => l.filename === loraFile)
        ? prev
        : [...prev, { filename: loraFile, strengthModel: 0.85, strengthClip: 0.85 }],
    );
    setPrompt((prev) => {
      const trigger = character.triggerWord.trim();
      if (!trigger) return prev;
      if (prev.toLowerCase().includes(trigger.toLowerCase())) return prev;
      return prev.trim() ? `${trigger}, ${prev.trim()}` : trigger;
    });
    setActiveLane(targetLane);
  };

  const managedMissingSpecs = useMemo(() => {
    const seen = new Set<string>();
    const specs: Array<{ id: string; repo: string; classes: string[] }> = [];
    for (const cls of missingNodes) {
      const info = NODE_CLASS_TO_MANAGED_ID[cls];
      if (info) {
        if (!seen.has(info.id)) {
          seen.add(info.id);
          specs.push({ id: info.id, repo: info.repo, classes: [cls] });
        } else {
          const existing = specs.find((s) => s.id === info.id);
          existing?.classes.push(cls);
        }
      }
    }
    return specs;
  }, [missingNodes]);

  const [imageBoard,setImageBoard]=useState(false);
  const makingBoard=imageBoard && activeLane==='image' && resolvedCreateTab==='image';
  const board = useRef<StoryboardActions>(null);
  const storyMode = activeLane === 'video' && activeSubmode === 'scene';
  const allowSamples = !makingBoard && !storyMode && !studioBusy && activeLane !== 'characters' &&
    !(isComfyOnline && activeSubmode === 'inpaint');
  const samples = allowSamples && (showSamples ?? (!isComfyOnline || generations.length === 0));
  return (
    <section
      id="panel-studio"
      role="tabpanel"
      aria-labelledby="tab-studio"
      data-testid="workspace-studio"
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-canvas)' }}
    >
      {/* Top horizontal 11-lane Create bar */}
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
          <div
            role="tablist"
            aria-label="Studio lanes"
            className="inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-[var(--radius-sm)] border p-0.5"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            {STUDIO_CREATE_TABS.map((tab) => {
              const active = resolvedCreateTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  data-studio-tab={tab.id}
                  aria-selected={active}
                  onClick={() => handleSelectCreateTab(tab)}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-[4px] px-2.5 py-1 text-xs font-semibold transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--accent)' : 'transparent',
                    color: active ? 'var(--accent-fg)' : 'var(--text-secondary)',
                  }}
                >
                  <CreateTabIcon id={tab.id} />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {activeLane !== 'characters' && tabSubmodes.length > 1 && (
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Lane submodes">
              {tabSubmodes.map((sub) => {
                const active = activeSubmode === sub.id;
                return (
                  <button
                    key={sub.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      setSubmodeByLane((prev) => ({ ...prev, [activeLane]: sub.id }))
                    }
                    className="rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium transition-colors"
                    style={{
                      backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                      borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
                      color: active ? 'var(--accent-link)' : 'var(--text-secondary)',
                    }}
                  >
                    {sub.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {activeLane==='image' && resolvedCreateTab==='image' && <button type="button" className="sample-switch"
            disabled={studioBusy} aria-pressed={makingBoard} onClick={()=>setImageBoard(!makingBoard)}>
            {makingBoard?'Kembali ke gambar':'Storyboard'}</button>}
          {!makingBoard && !storyMode && !samples && !studioBusy && activeLane !== 'characters' && selectedGeneration &&
            /^(image|audio|video)\//.test(selectedGeneration.mimeType) && (
            <button type="button" className="sample-switch" onClick={() => {
              board.current?.addAsset(selectedGeneration);
              handleSelectCreateTab(STUDIO_CREATE_TABS.find(t => t.id === 'scene')!);
            }}>{readBoard(selectedGeneration)?'Kirim ke Scene':selectedGeneration.mimeType.startsWith('audio/') ? 'Use as soundtrack' : 'Add to Scene'}</button>
          )}
          {allowSamples && (
            <button className="sample-switch" aria-pressed={samples} onClick={() => setShowSamples(!samples)}>
              {samples ? (isComfyOnline ? 'My outputs' : 'ComfyUI setup') : 'Inspiration'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setMediaDrawerOpen(true)}
            className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--accent-link)',
            }}
          >
            Media Models
          </button>
        </div>
      </div>

      {/* Inline alerts (CPU fallback info / missing nodes / errors) */}
      {((!cpuFallbackDismissed &&
        comfyStatus?.status === 'managedRunning' &&
        comfyStatus?.vramMode === 'cpu-fallback') ||
        (missingNodes.length > 0 && activeLane !== 'characters') ||
        studioError) ? (
        <div className="flex shrink-0 flex-col gap-2 px-5 pt-3">
          {!cpuFallbackDismissed &&
            comfyStatus?.status === 'managedRunning' &&
            comfyStatus?.vramMode === 'cpu-fallback' && (
              <div
                data-testid="cpu-fallback-banner"
                role="status"
                className="mx-auto flex w-full max-w-[920px] items-center justify-between gap-3 rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-secondary)',
                }}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="font-mono-telemetry shrink-0 rounded-[4px] border px-1.5 py-0.5 text-[10px] font-semibold uppercase"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--status-warn)',
                    }}
                  >
                    CPU Mode
                  </span>
                  <span style={{ color: 'var(--text-primary)' }}>
                    ComfyUI is running in CPU fallback mode because your NVIDIA driver is older than PyTorch CUDA 13.0. Update your NVIDIA driver for fast GPU rendering.
                  </span>
                </div>
                <button
                  type="button"
                  aria-label="Dismiss CPU fallback notice"
                  onClick={() => setCpuFallbackDismissed(true)}
                  className="shrink-0 rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  Dismiss
                </button>
              </div>
            )}

          {missingNodes.length > 0 && activeLane !== 'characters' && (
            <div
              data-testid="missing-nodes-banner"
              className="mx-auto flex w-full max-w-[920px] flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--status-warn)',
              }}
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Missing Custom Nodes ({missingNodes.length}):{' '}
                  <span className="font-mono-telemetry font-normal" style={{ color: 'var(--text-secondary)' }}>
                    {missingNodes.join(', ')}
                  </span>
                </span>
                {!comfyStatus?.isManaged && (
                  <span className="font-mono-telemetry text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    External ComfyUI: {managedMissingSpecs.map((s) => `git clone ${s.repo}`).join(' ; ')}
                  </span>
                )}
                {nodeLogLine && (
                  <span className="font-mono-telemetry truncate text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    {nodeLogLine}
                  </span>
                )}
              </div>
              {comfyStatus?.isManaged && (
                <div className="flex flex-wrap gap-1.5">
                  {managedMissingSpecs.map((spec) => (
                    <button
                      key={spec.id}
                      type="button"
                      disabled={installingNodeId !== null}
                      onClick={() => void handleInstallCustomNode(spec.id)}
                      className="rounded-[var(--radius-sm)] px-2.5 py-1 text-[11px] font-semibold transition-colors"
                      style={{
                        backgroundColor: 'var(--accent)',
                        color: 'var(--accent-fg)',
                      }}
                    >
                      {installingNodeId === spec.id
                        ? `Installing ${spec.id}...`
                        : `Install Node (${spec.id})`}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {studioError && (
            <p
              role="alert"
              className="mx-auto w-full max-w-[920px] rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
              style={{
                backgroundColor: 'var(--diff-del-bg)',
                borderColor: 'var(--status-err)',
                color: 'var(--diff-del-text)',
              }}
            >
              {studioError}
            </p>
          )}
        </div>
      ) : null}

      {/* Main center stage */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {samples && (
          <Inspiration onUse={text => setPrompt(text)} />
        )}
        <Storyboard ref={board} visible={storyMode} progress={progress} online={isComfyOnline} start={handleStartComfy}
          initialPrompt={prompt} onResult={id => {setSelectedGenId(id); setShowSamples(false);}} />
        {makingBoard && <ImageBoard initial={prompt} online={isComfyOnline} start={handleStartComfy} send={asset=>{
          board.current?.addAsset(asset);
          setImageBoard(false);
          handleSelectCreateTab(STUDIO_CREATE_TABS.find(t=>t.id==='scene')!);
        }}/>}
        {storyMode || makingBoard ? null : activeLane === 'characters' ? (
          <CharacterStudioPanel
            characters={characters}
            trainProgress={trainProgress}
            training={trainingCharacter}
            error={characterError}
            onStartTraining={handleStartCharacterTraining}
            onCancelTraining={handleCancelCharacterTraining}
            onDeleteCharacter={handleDeleteCharacter}
            onUseCharacter={handleUseCharacter}
          />
        ) : !isComfyOnline ? (
          <div className="studio-preview" hidden={samples}>
            <div
              data-testid="comfy-offline-banner"
              className="flex w-full max-w-[520px] flex-col items-center gap-3 rounded-[var(--radius-md)] border px-6 py-8 text-center"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <span
                className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px]"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--status-warn)',
                }}
              >
                ComfyUI: {comfyStatus?.status ?? 'notInstalled'}
              </span>
              <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
                {comfyStatus?.status === 'installedStopped'
                  ? `ComfyUI is ready to start for ${activeLane === 'model3d' ? '3D' : activeLane}`
                  : `Local ${activeLane === 'model3d' ? '3D' : activeLane} generation needs a one-time setup`}
              </h2>
              <p className="max-w-[420px] text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                {comfyStatus?.status === 'installedStopped'
                  ? 'ComfyUI Portable is already installed on your machine. Click Start ComfyUI to launch the local media server on port 8188.'
                  : "Install Kiln's portable ComfyUI runtime locally on your machine, or start your own ComfyUI server on port 8188 to render media offline without limits."}
              </p>
              {installProgress && comfyStatus?.status !== 'installedStopped' && (
                <div className="w-full max-w-[360px]">
                  <p className="font-mono-telemetry mb-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {installProgress.stage}: {Math.round(installProgress.percent)}% ({installProgress.status})
                  </p>
                  <div
                    className="h-1.5 w-full overflow-hidden rounded-full"
                    style={{ backgroundColor: 'var(--bg-surface-hover)' }}
                  >
                    <div
                      className="h-full transition-all"
                      style={{
                        width: `${Math.min(100, Math.max(0, installProgress.percent))}%`,
                        backgroundColor: 'var(--accent)',
                      }}
                    />
                  </div>
                </div>
              )}
              <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                {comfyStatus?.status === 'installedStopped' ? (
                  <button
                    type="button"
                    disabled={runtimeActionBusy}
                    onClick={() => void handleStartComfy()}
                    className="rounded-[var(--radius-sm)] px-4 py-2 text-xs font-semibold transition-colors disabled:opacity-60"
                    style={{
                      backgroundColor: 'var(--accent)',
                      color: 'var(--accent-fg)',
                    }}
                  >
                    {runtimeActionBusy ? 'Starting ComfyUI...' : 'Start ComfyUI'}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={runtimeActionBusy}
                      onClick={() => void handleInstallComfy()}
                      className="rounded-[var(--radius-sm)] px-4 py-2 text-xs font-semibold transition-colors disabled:opacity-60"
                      style={{
                        backgroundColor: 'var(--accent)',
                        color: 'var(--accent-fg)',
                      }}
                    >
                      Install ComfyUI Portable
                    </button>
                    <button
                      type="button"
                      disabled={runtimeActionBusy}
                      onClick={() => void handleStartComfy()}
                      className="rounded-[var(--radius-sm)] border px-3 py-2 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      Start ComfyUI
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled={runtimeActionBusy}
                  onClick={() => void handleRecheckComfy()}
                  className="rounded-[var(--radius-sm)] border px-3 py-2 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  Re-check ComfyUI
                </button>
              </div>
            </div>
          </div>
        ) : samples ? null : (
          <div className="flex min-h-0 flex-1 overflow-hidden">
            <StudioGallery
              generations={generations}
              selectedGeneration={selectedGeneration}
              onSelectGeneration={(rec) => setSelectedGenId(rec.id)}
              galleryFilter={galleryFilter}
              activeLane={activeLane}
              activeSubmode={activeSubmode}
              inpaintSourcePath={inputImage.trim() || null}
              onMaskChange={setMaskImage}
              progress={progress}
              isGenerating={studioBusy}
              onAnimateToVideo={handleAnimateToVideo}
              onSendToInpaint={handleSendToInpaint}
              onRemoveBg={handleRemoveBg}
              onOpenOutputsFolder={() => void handleOpenOutputsFolder()}
              onDeleteGeneration={(id) => void handleDeleteGeneration(id)}
              hideFilmstrip
            />

            {/* Collapsible right GALLERY rail */}
            <aside
              aria-label="Gallery rail"
              className={`flex shrink-0 flex-col border-l transition-all ${galleryOpen ? 'w-56' : 'w-10'}`}
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div
                className="flex items-center justify-between border-b px-2 py-2"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <button
                  type="button"
                  aria-expanded={galleryOpen}
                  onClick={() => setGalleryOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] px-1.5 py-0.5 text-[11px] font-semibold tracking-wider uppercase transition-colors hover:bg-[var(--bg-surface-hover)]"
                  style={{ color: 'var(--text-secondary)' }}
                  title={galleryOpen ? 'Collapse Gallery' : 'Expand Gallery'}
                >
                  {galleryOpen ? (
                    <>
                      <span>Gallery</span>
                      <span className="font-mono-telemetry text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        ({visibleGalleryGenerations.length})
                      </span>
                    </>
                  ) : (
                    <span className="[writing-mode:vertical-rl] py-1 text-[10px]">Gallery</span>
                  )}
                </button>
              </div>

              {galleryOpen && (
                <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto p-2">
                  {visibleGalleryGenerations.length === 0 ? (
                    <p className="px-1 py-3 text-xs" style={{ color: 'var(--text-muted)' }}>
                      No generations yet.
                    </p>
                  ) : (
                    visibleGalleryGenerations.map((gen) => {
                      const active = selectedGeneration?.id === gen.id;
                      const fileLabel = gen.outputPath.replace(/\\/g, '/').split('/').pop() || gen.outputPath;
                      return (
                        <button
                          key={gen.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setSelectedGenId(gen.id)}
                          className="flex flex-col gap-0.5 rounded-[var(--radius-sm)] border p-2 text-left transition-colors"
                          style={{
                            backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                            borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
                          }}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span
                              className="font-mono-telemetry text-[10px] uppercase"
                              style={{ color: active ? 'var(--accent-link)' : 'var(--text-muted)' }}
                            >
                              {gen.lane}
                            </span>
                            <span
                              className="font-mono-telemetry truncate text-[10px]"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {fileLabel}
                            </span>
                          </div>
                          <span
                            className="truncate text-[11px] font-medium"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {gen.prompt || 'Untitled'}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </aside>
          </div>
        )}
      </div>

      {/* Bottom Floating Workshop Dock */}
      {!makingBoard && !storyMode && activeLane !== 'characters' && (
        <div
          className="workdock shrink-0 border-t px-4 py-3"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="mx-auto flex w-full max-w-[860px] flex-col gap-2.5">
            {/* Compact horizontal controls strip */}
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <div className="flex items-center gap-1.5">
                <label htmlFor="studio-steps" className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Quality
                </label>
                <input
                  id="studio-steps"
                  aria-label="Quality steps"
                  type="range"
                  min={1}
                  max={60}
                  step={1}
                  value={steps}
                  onChange={(e) => setSteps(Number(e.target.value))}
                  className="w-20 accent-[var(--accent)]"
                />
                <span className="font-mono-telemetry min-w-[46px] text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                  {steps} st
                </span>
              </div>

              {activeLane !== 'music' && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] font-semibold tracking-wider uppercase" style={{ color: 'var(--text-muted)' }}>
                    Size
                  </span>
                  <div className="inline-flex items-center gap-0.5 rounded-[var(--radius-sm)] border p-0.5" style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}>
                    {SIZE_TIERS.map((tier) => {
                      const active = sizeTier === tier;
                      return (
                        <button
                          key={tier}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setSizeTier(tier)}
                          className="font-mono-telemetry rounded-[3px] px-1.5 py-0.5 text-[11px] font-medium transition-colors"
                          style={{
                            backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                            color: active ? 'var(--accent-link)' : 'var(--text-secondary)',
                          }}
                        >
                          {tier}
                        </button>
                      );
                    })}
                  </div>
                  <select
                    id="studio-aspect"
                    aria-label="Aspect ratio"
                    value={aspectId}
                    onChange={(e) => setAspectId(e.target.value)}
                    className="rounded-[var(--radius-sm)] border px-2 py-1 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {ASPECT_PRESETS.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {(activeLane === 'video' || activeLane === 'music') && (
                <div className="flex items-center gap-1.5">
                  <label htmlFor="studio-duration" className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    Duration (sec)
                  </label>
                  <input
                    id="studio-duration"
                    type="number"
                    min={1}
                    value={durationSec}
                    onChange={(e) => {
                      const nextSec = Math.max(1, Number(e.target.value) || 1);
                      setDurationSec(nextSec);
                      if (activeLane === 'video') {
                        setFrames(normalizeFrames(Math.round(nextSec * Math.max(1, fps))));
                      }
                    }}
                    className="font-mono-telemetry w-16 rounded-[var(--radius-sm)] border px-2 py-1 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
              )}

              {activeLane === 'video' && (
                <>
                  <div className="flex items-center gap-1.5">
                    <label htmlFor="studio-frames" className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                      Frames
                    </label>
                    <input
                      id="studio-frames"
                      aria-label="Frames"
                      type="range"
                      min={wanTi2v ? 5 : effectiveCheckpoint.startsWith('animatediff_') ? 1 : 17}
                      max={Math.max(241, frames)}
                      step={wanTi2v ? 4 : 1}
                      value={frames}
                      onChange={(e) => {
                        const nextFrames = Math.max(1, Number(e.target.value) || 1);
                        setFrames(nextFrames);
                        setDurationSec(Math.max(1, Math.round(nextFrames / Math.max(1, fps))));
                      }}
                      className="w-24 accent-[var(--accent)]"
                    />
                    <input
                      aria-label="Frames count"
                      type="number"
                      min={wanTi2v ? 5 : 1}
                      step={wanTi2v ? 4 : 1}
                      onBlur={() => setFrames(normalizeFrames(frames))}
                      value={frames}
                      onChange={(e) => {
                        const nextFrames = Math.max(1, Number(e.target.value) || 1);
                        setFrames(nextFrames);
                        setDurationSec(Math.max(1, Math.round(nextFrames / Math.max(1, fps))));
                      }}
                      className="font-mono-telemetry w-16 rounded-[var(--radius-sm)] border px-2 py-1 text-xs"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                    <span className="font-mono-telemetry text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                      {(frames / Math.max(1, fps)).toFixed(1)}s
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <label htmlFor="studio-fps" className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                      FPS
                    </label>
                    <input
                      id="studio-fps"
                      type="number"
                      min={1}
                      value={fps}
                      onChange={(e) => setFps(Number(e.target.value))}
                      className="font-mono-telemetry w-14 rounded-[var(--radius-sm)] border px-2 py-1 text-xs"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>
                </>
              )}

              {(motionInput || activeSubmode === 'img2img' || activeSubmode === 'inpaint') && (
                <div className="flex items-center gap-1.5">
                  <label htmlFor="studio-denoise" className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    Denoise
                  </label>
                  <input
                    id="studio-denoise"
                    type="number"
                    min={0.05}
                    max={1}
                    step={0.05}
                    value={denoise}
                    onChange={(e) => setDenoise(Number(e.target.value))}
                    className="font-mono-telemetry w-16 rounded-[var(--radius-sm)] border px-2 py-1 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
              )}

              {(activeLane === 'image' || activeLane === 'video') && (
                <div className="flex items-center gap-1.5">
                  <select
                    aria-label="Add LoRA"
                    value={loraPickerValue || localLoras[0]?.filename || ''}
                    onChange={(e) => setLoraPickerValue(e.target.value)}
                    className="max-w-[150px] rounded-[var(--radius-sm)] border px-2 py-1 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {localLoras.length === 0 ? (
                      <option value="">No local LoRAs</option>
                    ) : (
                      localLoras.map((lora) => (
                        <option key={lora.filename} value={lora.filename}>
                          {lora.filename}
                        </option>
                      ))
                    )}
                  </select>
                  <button
                    type="button"
                    disabled={localLoras.length === 0}
                    onClick={handleAddLora}
                    className="rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium transition-colors"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    Add LoRA
                  </button>
                </div>
              )}

              {showAdvanced && (
                <>
                  <div className="flex items-center gap-1.5">
                    <label htmlFor="studio-cfg" className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                      CFG
                    </label>
                    <input
                      id="studio-cfg"
                      type="number"
                      min={1}
                      max={20}
                      step={0.5}
                      value={cfg}
                      onChange={(e) => setCfg(Number(e.target.value))}
                      className="font-mono-telemetry w-14 rounded-[var(--radius-sm)] border px-2 py-1 text-xs"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <label htmlFor="studio-seed" className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                      Seed
                    </label>
                    <input
                      id="studio-seed"
                      type="text"
                      value={seedInput}
                      onChange={(e) => setSeedInput(e.target.value)}
                      placeholder="Random"
                      className="font-mono-telemetry w-24 rounded-[var(--radius-sm)] border px-2 py-1 text-xs"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>
                </>
              )}
            </div>

            {selectedLoras.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {selectedLoras.map((lora) => (
                  <div
                    key={lora.filename}
                    className="flex items-center gap-2 rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <span className="font-mono-telemetry max-w-[140px] truncate text-[11px]" style={{ color: 'var(--text-primary)' }}>
                      {lora.filename}
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={1.5}
                      step={0.05}
                      value={lora.strengthModel}
                      aria-label={`Strength for ${lora.filename}`}
                      onChange={(e) => handleUpdateLoraStrength(lora.filename, Number(e.target.value))}
                      className="w-20 accent-[var(--accent)]"
                    />
                    <span className="font-mono-telemetry text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                      {lora.strengthModel.toFixed(2)}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemoveLora(lora.filename)}
                      className="text-[10px] font-medium"
                      style={{ color: 'var(--status-err)' }}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}

            {needsSourceImage && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex min-w-[240px] flex-1 items-center gap-2">
                  <label
                    htmlFor="studio-source-image"
                    className="shrink-0 text-xs font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {activeSubmode === 'extend' ? 'Source Frame / Clip' : 'Source Image'}
                  </label>
                  <input
                    id="studio-source-image"
                    aria-label="Source image"
                    type="text"
                    value={inputImage}
                    onChange={(e) => setInputImage(e.target.value)}
                    placeholder={
                      activeSubmode === 'extend'
                        ? 'Path to last frame or clip preview (PNG/JPG)'
                        : 'Select an image file or paste path (PNG/JPG)'
                    }
                    className="font-mono-telemetry min-w-0 flex-1 rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => void handleBrowseImageFile('source')}
                    className="shrink-0 rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    Browse...
                  </button>
                </div>

                {activeSubmode === 'img2vid' && !wanTi2v && !motionInput && (
                  <div className="flex min-w-[220px] flex-1 items-center gap-2">
                    <label
                      htmlFor="studio-end-image"
                      className="shrink-0 text-xs font-medium"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      End Image
                    </label>
                    <input
                      id="studio-end-image"
                      aria-label="End image"
                      type="text"
                      value={endImage}
                      onChange={(e) => setEndImage(e.target.value)}
                      placeholder="Optional end frame path"
                      className="font-mono-telemetry min-w-0 flex-1 rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => void handleBrowseImageFile('end')}
                      className="shrink-0 rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      Browse...
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Main floating prompt composer */}
            <div
              className="flex flex-col gap-2 rounded-[var(--radius-md)] border p-2.5 shadow-sm"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-strong)',
              }}
            >
              {wanTi2v && (
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  Wan 2.2 5B &middot; Use English or translate below. Describe one action, its direction and the camera.
                  {frames !== normalizeFrames(frames) && ` Rendering ${normalizeFrames(frames)} frames (4n + 1).`}
                </p>
              )}
              <textarea
                id="studio-prompt"
                aria-label="Prompt"
                rows={2}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder={
                  activeLane === 'music'
                    ? 'Warm acoustic guitar, mellow vinyl texture, 92 BPM...'
                    : 'Describe what you want to create locally...'
                }
                className="w-full resize-none bg-transparent text-xs outline-none"
                style={{ color: 'var(--text-primary)' }}
              />

              {(activeLane === 'image' || activeLane === 'video') && prompt.trim() && (
                <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  <button type="button" disabled={translating} onClick={translatePrompt}>
                    {translating ? 'Translating locally...' : 'Translate to English locally'}
                  </button>
                  {translation?.source === prompt && (
                    <div className="mt-2">
                      <p>{translation.text}</p>
                      <button type="button" className="mr-3 font-semibold" onClick={() => {
                        setPrompt(translation.text);
                        setTranslation(null);
                      }}>Use translation</button>
                      <button type="button" onClick={() => setTranslation(null)}>Keep original</button>
                    </div>
                  )}
                </div>
              )}
              {showNegative && (
                <input
                  id="studio-negative-prompt"
                  aria-label={activeLane === 'music' ? 'Lyrics or tags' : 'Negative prompt'}
                  type="text"
                  value={negativePrompt}
                  onChange={(e) => setNegativePrompt(e.target.value)}
                  placeholder={
                    activeLane === 'music'
                      ? 'Optional lyrics or vocal tags...'
                      : 'Negative prompt (e.g. blurry, watermark, low quality)...'
                  }
                  className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              )}

              {showCustomWorkflow && (
                <div
                  data-testid="custom-workflow-panel"
                  className="flex flex-col gap-1.5 rounded-[var(--radius-sm)] border p-2"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      Custom ComfyUI API Workflow (JSON)
                      {customWorkflowFileName ? ` (${customWorkflowFileName})` : ''}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <input
                        ref={customWorkflowFileRef}
                        type="file"
                        accept=".json,application/json"
                        className="hidden"
                        onChange={(e) =>
                          handleLoadCustomWorkflowFile(e.target.files?.[0] ?? null)
                        }
                      />
                      <button
                        type="button"
                        onClick={() => customWorkflowFileRef.current?.click()}
                        className="rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--accent-link)',
                        }}
                      >
                        Load .json
                      </button>
                      {customWorkflowJson && (
                        <button
                          type="button"
                          onClick={() => {
                            setCustomWorkflowJson('');
                            setCustomWorkflowFileName(null);
                          }}
                          className="rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--status-err)',
                          }}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>
                  <textarea
                    id="studio-custom-workflow"
                    aria-label="Custom ComfyUI workflow JSON"
                    rows={4}
                    value={customWorkflowJson}
                    onChange={(e) => setCustomWorkflowJson(e.target.value)}
                    placeholder='Paste ComfyUI API workflow JSON (e.g. {"1": {"class_type": "CheckpointLoaderSimple", "inputs": {...}}})...'
                    className="font-mono-telemetry w-full resize-y rounded-[var(--radius-sm)] border px-2 py-1.5 text-[11px] outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    aria-pressed={showNegative}
                    onClick={() => setShowNegative((v) => !v)}
                    className="rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-medium transition-colors"
                    style={{
                      backgroundColor: showNegative ? 'var(--accent-soft)' : 'transparent',
                      color: showNegative ? 'var(--accent-link)' : 'var(--text-secondary)',
                    }}
                  >
                    {activeLane === 'music' ? 'Lyrics' : 'Negative'}
                  </button>
                  <button
                    type="button"
                    aria-pressed={showAdvanced}
                    onClick={() => setShowAdvanced((v) => !v)}
                    className="rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-medium transition-colors"
                    style={{
                      backgroundColor: showAdvanced ? 'var(--accent-soft)' : 'transparent',
                      color: showAdvanced ? 'var(--accent-link)' : 'var(--text-secondary)',
                    }}
                  >
                    CFG & Seed
                  </button>
                  <button
                    type="button"
                    aria-pressed={showCustomWorkflow}
                    onClick={() => setShowCustomWorkflow((v) => !v)}
                    className="rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-medium transition-colors"
                    style={{
                      backgroundColor: showCustomWorkflow ? 'var(--accent-soft)' : 'transparent',
                      color: showCustomWorkflow ? 'var(--accent-link)' : 'var(--text-secondary)',
                    }}
                  >
                    Use your own ComfyUI workflow
                  </button>
                  <select
                    id="studio-model-select"
                    aria-label="Model checkpoint"
                    value={effectiveCheckpoint}
                    onChange={(e) =>
                      setCheckpointByLane((prev) => ({ ...prev, [activeLane]: e.target.value }))
                    }
                    className="max-w-[260px] rounded-[var(--radius-sm)] border px-2 py-1 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {laneCatalog.length === 0 ? (
                      <option value={effectiveCheckpoint}>{effectiveCheckpoint}</option>
                    ) : (
                      laneCatalog.map((entry) => {
                        const primaryFile = entry.artifacts[0]?.filename ?? entry.id;
                        return (
                          <option key={entry.id} value={primaryFile}>
                            {entry.name} {entry.installed ? '(Installed)' : '(Not downloaded)'}
                          </option>
                        );
                      })
                    )}
                  </select>
                </div>

                {studioBusy ? (
                  <button
                    type="button"
                    onClick={() => void handleCancelJob()}
                    className="rounded-[var(--radius-sm)] border px-4 py-1.5 text-xs font-semibold transition-colors"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--status-err)',
                      color: 'var(--status-err)',
                    }}
                  >
                    Cancel
                  </button>
                ) : (
                  <button
                    type="button"
                    id="btn-studio-generate"
                    onClick={() => void handleGenerate()}
                    className="rounded-[var(--radius-sm)] px-4 py-1.5 text-xs font-semibold transition-colors"
                    style={{
                      backgroundColor: 'var(--accent)',
                      color: 'var(--accent-fg)',
                    }}
                  >
                    <PrismIcon name={activeLane} /> Generate <small>Local</small>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <MediaModelsDrawer
        open={mediaDrawerOpen}
        onClose={() => setMediaDrawerOpen(false)}
        catalog={catalog}
        downloads={downloads}
        onDownloadBundle={(id) => void handleDownloadBundle(id)}
        onCancelDownload={(id) => void handleCancelDownload(id)}
        onDeleteBundle={(id) => void handleDeleteBundle(id)}
        deletingId={deletingBundleId}
        loading={catalogLoading}
        error={catalogError}
      />
    </section>
  );
}
