import {includeTag,isSystemTag,useMyTags} from '../../lib/modelCollection';
import { PrismIcon } from '../PrismIcon';
import { HuggingFace, HfDownload, fileSize } from './HuggingFace';
import { Silicon } from './Silicon';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { invokeCommand, isTauriRuntime, listenEvent } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import type {
  CatalogModel,
  DetectedEngine,
  DownloadProgressEvent,
  EngineInstallProgressEvent,
  FitStatus,
  HfGgufFile,
  LocalLoraFile,
  LocalModelRecord,
  LoraPreview,
  MediaCatalogEntry,
  MediaDownloadProgressEvent,
} from '../../types/kiln';
import { EngineStatusPanel } from './EngineStatusPanel';
import { ModelCard, ModelSigil } from './ModelCard';

type ViewMode = 'discover' | 'installed';
type SafetyMode = 'all' | 'mainstream' | 'unfiltered';
type SizeTier = 'all' | 'fitsPc' | 'tiny' | 'small' | 'medium' | 'big';
type CapabilityKey = 'tools' | 'vision' | 'coding' | 'reasoning' | 'smallFast';
type ImageSubTag = 'all' | 't2i' | 'edit' | 'animeStyle' | 'fast' | 'addons';
type VideoSubTag =
  | 'all'
  | 't2v'
  | 'i2v'
  | 'withSound'
  | 'music'
  | 'lipSync'
  | 'motion'
  | 'fast';
type SortMode = 'recommended' | 'smallest' | 'largest';

const SIZE_TIERS: ReadonlyArray<{ id: SizeTier; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'fitsPc', label: 'Fits my PC' },
  { id: 'tiny', label: 'Tiny <=4 GB' },
  { id: 'small', label: 'Small 4-10 GB' },
  { id: 'medium', label: 'Medium 10-20 GB' },
  { id: 'big', label: 'Big >20 GB' },
];

const CAPABILITY_CHIPS: ReadonlyArray<{ id: CapabilityKey; label: string }> = [
  { id: 'tools', label: 'Agent & tools' },
  { id: 'vision', label: 'Sees images' },
  { id: 'coding', label: 'Coding' },
  { id: 'reasoning', label: 'Reasoning' },
  { id: 'smallFast', label: 'Small & fast' },
];

const IMAGE_SUB_TAGS: ReadonlyArray<{ id: ImageSubTag; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 't2i', label: 'Text to image' },
  { id: 'edit', label: 'Edit' },
  { id: 'animeStyle', label: 'Anime & style' },
  { id: 'fast', label: 'Fast' },
  { id: 'addons', label: 'Add-ons' },
];

const VIDEO_SUB_TAGS: ReadonlyArray<{ id: VideoSubTag; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 't2v', label: 'Text to video' },
  { id: 'i2v', label: 'Image to video' },
  { id: 'withSound', label: 'With sound' },
  { id: 'music', label: 'Music' },
  { id: 'lipSync', label: 'Lip sync' },
  { id: 'motion', label: 'Motion' },
  { id: 'fast', label: 'Fast' },
];

const FIT_BADGE: Record<FitStatus, { label: string; color: string }> = {
  fitsVram: { label: 'Fits VRAM', color: 'var(--status-ok)' },
  partialOffload: { label: 'Partial Offload', color: 'var(--status-warn)' },
  tooLarge: { label: 'Too Large', color: 'var(--status-err)' },
};

const MEDIA_FIT_ADVISORY: Record<FitStatus, { text: string; color: string }> = {
  fitsVram: { text: 'Runs smoothly on your PC', color: 'var(--status-ok)' },
  partialOffload: {
    text: 'Tight on your GPU: runs with RAM offload (slower)',
    color: 'var(--status-warn)',
  },
  tooLarge: { text: 'Needs more VRAM than your current GPU', color: 'var(--status-err)' },
};

function formatMbGb(mb: number): string {
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(1)} GB`;
  }
  return `${Math.round(mb)} MB`;
}

function formatBytesMbGb(bytes: number): string {
  if (!bytes || bytes <= 0) return 'Unknown size';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GB`;
  }
  return `${Math.round(mb)} MB`;
}

function matchesSizeTier(model: CatalogModel, tier: SizeTier): boolean {
  if (tier === 'all') return true;
  if (tier === 'fitsPc') return model.fitStatus === 'fitsVram';
  if (tier === 'tiny') return model.sizeMb <= 4096;
  if (tier === 'small') return model.sizeMb > 4096 && model.sizeMb <= 10240;
  if (tier === 'medium') return model.sizeMb > 10240 && model.sizeMb <= 20480;
  return model.sizeMb > 20480;
}

function matchesCapability(model: CatalogModel, cap: CapabilityKey): boolean {
  if (cap === 'tools') return model.supportsNativeTools;
  if (cap === 'vision') return model.supportsVision;
  if (cap === 'coding') return model.tags.includes('coding');
  if (cap === 'reasoning') {
    return (
      model.tags.includes('reasoning') ||
      model.name.toLowerCase().includes('r1') ||
      model.description.toLowerCase().includes('reasoning')
    );
  }
  return model.sizeMb <= 5500;
}

function matchesMediaSizeTier(entry: MediaCatalogEntry, tier: SizeTier): boolean {
  if (tier === 'all') return true;
  if (tier === 'fitsPc') return entry.fitStatus === 'fitsVram';
  if (tier === 'tiny') return entry.totalSizeMb <= 4096;
  if (tier === 'small') return entry.totalSizeMb > 4096 && entry.totalSizeMb <= 10240;
  if (tier === 'medium') return entry.totalSizeMb > 10240 && entry.totalSizeMb <= 20480;
  return entry.totalSizeMb > 20480;
}

function matchesImageSubTag(entry: MediaCatalogEntry, tag: ImageSubTag): boolean {
  if (tag === 'all') return true;
  const hay = `${entry.id} ${entry.name} ${entry.description} ${entry.lane}`.toLowerCase();
  const subdirs = entry.artifacts.map((a) => a.targetSubdir.toLowerCase());
  const isAddon =
    subdirs.includes('upscale_models') ||
    hay.includes('upscal') ||
    hay.includes('esrgan') ||
    hay.includes('controlnet') ||
    hay.includes('add-on');

  if (tag === 'addons') return isAddon;
  if (tag === 't2i') return !isAddon;
  if (tag === 'edit') {
    return (
      hay.includes('edit') ||
      hay.includes('qwen-image') ||
      hay.includes('qwen_image') ||
      hay.includes('inpaint') ||
      hay.includes('kontext')
    );
  }
  if (tag === 'animeStyle') {
    return (
      hay.includes('pony') ||
      hay.includes('dreamshaper') ||
      hay.includes('anime') ||
      hay.includes('illustration') ||
      hay.includes('stylized')
    );
  }
  return (
    hay.includes('turbo') ||
    hay.includes('schnell') ||
    hay.includes('lightning') ||
    hay.includes('fast') ||
    hay.includes('4-step') ||
    hay.includes('6-step') ||
    hay.includes('8-step')
  );
}

function matchesVideoSubTag(entry: MediaCatalogEntry, tag: VideoSubTag): boolean {
  if (tag === 'all') return true;
  const hay = `${entry.id} ${entry.name} ${entry.description} ${entry.lane}`.toLowerCase();

  if (tag === 'music') {
    return (
      entry.lane === 'music' ||
      hay.includes('music') ||
      hay.includes('song') ||
      hay.includes('lyrics')
    );
  }
  if (tag === 't2v') {
    return (
      entry.lane === 'video' &&
      (hay.includes('t2v') ||
        hay.includes('ti2v') ||
        hay.includes('text-to-video') ||
        hay.includes('text to video') ||
        hay.includes('text & image to video') ||
        hay.includes('hunyuanvideo') ||
        hay.includes('wan 14b') ||
        hay.includes('ltx 2.5'))
    );
  }
  if (tag === 'i2v') {
    return (
      entry.lane === 'video' &&
      (hay.includes('i2v') ||
        hay.includes('ti2v') ||
        hay.includes('image-to-video') ||
        hay.includes('image to video') ||
        hay.includes('framepack'))
    );
  }
  if (tag === 'withSound') {
    return (
      hay.includes('ltx 2.5') ||
      hay.includes('ltx-2.5') ||
      hay.includes('sound') ||
      hay.includes('audio-visual') ||
      hay.includes('audio')
    );
  }
  if (tag === 'lipSync') {
    return (
      hay.includes('s2v') ||
      hay.includes('talking') ||
      hay.includes('lip sync') ||
      hay.includes('lipsync') ||
      hay.includes('speech-to-video')
    );
  }
  if (tag === 'motion') {
    return hay.includes('vace') || hay.includes('animate') || hay.includes('motion');
  }
  return (
    hay.includes('fast') ||
    hay.includes('turbo') ||
    hay.includes('lightning') ||
    hay.includes('rapid') ||
    hay.includes('distilled') ||
    hay.includes('real-time')
  );
}

interface ModelsViewProps {
  initialCatalog?: CatalogModel[];
  initialEngines?: DetectedEngine[];
  initialLocalModels?: LocalModelRecord[];
  initialMediaCatalog?: MediaCatalogEntry[];
}

export function ModelsView({
  initialCatalog,
  initialEngines,
  initialLocalModels,
  initialMediaCatalog,
}: ModelsViewProps) {
  const setCategory = useAppStore(s => s.setModelsCategory);
  const modelsCategory = useAppStore((s) => s.modelsCategory);
  const engines = useAppStore((s) => s.engines);
  const setEngines = useAppStore((s) => s.setEngines);
  const catalogModels = useAppStore((s) => s.catalogModels);
  const setCatalogModels = useAppStore((s) => s.setCatalogModels);
  const localModels = useAppStore((s) => s.localModels);
  const setLocalModels = useAppStore((s) => s.setLocalModels);
  const localLoras = useAppStore((s) => s.localLoras);
  const setLocalLoras = useAppStore((s) => s.setLocalLoras);
  const activeModel = useAppStore((s) => s.activeModel);
  const setActiveModel = useAppStore((s) => s.setActiveModel);
  const telemetry = useAppStore((s) => s.telemetry);
  const setTelemetry = useAppStore((s) => s.setTelemetry);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('discover');
  const [safetyMode, setSafetyMode] = useState<SafetyMode>('all');
  const [showFilters, setShowFilters] = useState(false);
  const [sizeTier, setSizeTier] = useState<SizeTier>('all');
  const [capabilities, setCapabilities] = useState<CapabilityKey[]>([]);
  const [imageSubTag, setImageSubTag] = useState<ImageSubTag>('all');
  const [videoSubTag, setVideoSubTag] = useState<VideoSubTag>('all');
  const [sortMode, setSortMode] = useState<SortMode>('recommended');
  const [searchQuery, setSearchQuery] = useState('');

  const [installingEngine, setInstallingEngine] = useState(false);
  const [installProgress, setInstallProgress] = useState<EngineInstallProgressEvent | null>(null);
  const [downloads, setDownloads] = useState<Record<string, DownloadProgressEvent>>({});
  const [mediaDownloads, setMediaDownloads] = useState<Record<string, MediaDownloadProgressEvent>>(
    {},
  );
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmDeleteMediaId, setConfirmDeleteMediaId] = useState<string | null>(null);

  const [hfEntry, setHfEntry] = useState<string | null>(null);
  const hfOpen = hfEntry !== null && modelsCategory === 'chat';
  const openHf = (input: string) => {
    setImportOpen(false);
    setHfEntry(input.trim());
    setSearchQuery('');
  };
  const myTags=useMyTags();
  const [collection,setCollection]=useState<'my'|'system'|'external'>('my');
  const showInstalled = () => {
    setCollection('my');
    setHfEntry(null);
    setSearchQuery('');
    setViewMode('installed');
    setSafetyMode('all');
    setSizeTier('all');
    setCapabilities([]);
    if (useAppStore.getState().hfTransfer?.stage==='done') useAppStore.setState({hfTransfer:null});
  };

  // Local .gguf import dialog state
  const [importOpen, setImportOpen] = useState(false);
  const [importPath, setImportPath] = useState('');
  const [importName, setImportName] = useState('');
  const [importUncensored, setImportUncensored] = useState(false);
  const [importBusy, setImportBusy] = useState(false);

  // Media catalog for Image / Video / LoRA categories
  const [mediaCatalog, setMediaCatalog] = useState<MediaCatalogEntry[]>(
    initialMediaCatalog ?? [],
  );

  // LoRA link checker & CivitAI search state
  const [loraLinkUrl, setLoraLinkUrl] = useState('');
  const [loraChecking, setLoraChecking] = useState(false);
  const [loraPreview, setLoraPreview] = useState<LoraPreview | null>(null);
  const [loraLinkError, setLoraLinkError] = useState<string | null>(null);
  const [civitaiQuery, setCivitaiQuery] = useState('');
  const [civitaiMirror, setCivitaiMirror] = useState<'com' | 'red'>('com');
  const [civitaiSearching, setCivitaiSearching] = useState(false);
  const [civitaiResults, setCivitaiResults] = useState<LoraPreview[]>([]);
  const [civitaiError, setCivitaiError] = useState<string | null>(null);

  const effectiveCatalog = catalogModels.length > 0 ? catalogModels : (initialCatalog ?? []);
  const effectiveEngines = engines.length > 0 ? engines : (initialEngines ?? []);
  const effectiveLocalModels =
    localModels.length > 0 ? localModels : (initialLocalModels ?? []);

  const refreshAll = useCallback(async () => {
    if (!isTauriRuntime()) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [detected, catalog, installed] = await Promise.all([
        invokeCommand<DetectedEngine[]>('detect_engines'),
        invokeCommand<CatalogModel[]>('get_model_catalog'),
        invokeCommand<LocalModelRecord[]>('db_list_local_models'),
      ]);
      setEngines(detected);
      setCatalogModels(catalog);
      setLocalModels(installed);

      const running = detected.some((e) => e.status === 'running');
      const currentTelemetry = useAppStore.getState().telemetry;
      setTelemetry({
        ...currentTelemetry,
        engineStatus: running ? 'Ready' : 'Idle',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [setCatalogModels, setEngines, setLocalModels, setTelemetry]);

  const refreshMediaData = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setError(null);
    try {
      if (modelsCategory === 'image' || modelsCategory === 'video') {
        const catalog = await invokeCommand<MediaCatalogEntry[]>('studio_get_media_catalog');
        setMediaCatalog(catalog);
      } else if (modelsCategory === 'loras') {
        const [catalog, loras] = await Promise.all([
          invokeCommand<MediaCatalogEntry[]>('studio_get_media_catalog'),
          invokeCommand<LocalLoraFile[]>('studio_scan_loras'),
        ]);
        setMediaCatalog(catalog);
        setLocalLoras(loras);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [modelsCategory, setLocalLoras]);

  useEffect(() => {
    if (initialCatalog && catalogModels.length === 0) {
      setCatalogModels(initialCatalog);
    }
    if (initialEngines && engines.length === 0) {
      setEngines(initialEngines);
    }
    if (initialLocalModels && localModels.length === 0) {
      setLocalModels(initialLocalModels);
    }
  }, [
    initialCatalog,
    initialEngines,
    initialLocalModels,
    catalogModels.length,
    engines.length,
    localModels.length,
    setCatalogModels,
    setEngines,
    setLocalModels,
  ]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    if (modelsCategory !== 'chat') {
      setHfEntry(null);
      void refreshMediaData();
    }
  }, [modelsCategory, refreshMediaData]);

  useEffect(() => {
    let unlistenDownload: (() => void) | undefined;
    let unlistenInstall: (() => void) | undefined;
    let unlistenMediaDownload: (() => void) | undefined;
    let active = true;

    void listenEvent<DownloadProgressEvent>('download-progress', (payload) => {
      if (!active) return;
      setDownloads((prev) => ({ ...prev, [payload.id]: payload }));
      if (payload.status === 'completed' || payload.status === 'cancelled') {
        void refreshAll();
      }
    }).then((fn) => {
      unlistenDownload = fn;
    });

    void listenEvent<EngineInstallProgressEvent>('engine-install-progress', (payload) => {
      if (!active) return;
      setInstallProgress(payload);
      if (payload.stage === 'completed') {
        setInstallingEngine(false);
        void refreshAll();
      }
    }).then((fn) => {
      unlistenInstall = fn;
    });

    void listenEvent<MediaDownloadProgressEvent>('media-download-progress', (payload) => {
      if (!active) return;
      setMediaDownloads((prev) => ({ ...prev, [payload.id]: payload }));
    }).then((fn) => {
      unlistenMediaDownload = fn;
    });

    return () => {
      active = false;
      unlistenDownload?.();
      unlistenInstall?.();
      unlistenMediaDownload?.();
    };
  }, [refreshAll]);

  const ollamaEngine = effectiveEngines.find((e) => e.kind === 'ollama');
  const ollamaRunning = ollamaEngine?.status === 'running';
  const ollamaModelSet = useMemo(
    () => new Set(ollamaEngine?.models ?? []),
    [ollamaEngine?.models],
  );
  const kilnEngine = effectiveEngines.find((e) => e.kind === 'kilnEngine');
  const kilnEngineInstalled =
    kilnEngine?.status === 'running' || kilnEngine?.status === 'stopped';

  const localById = useMemo(() => {
    const map = new Map<string, LocalModelRecord>();
    for (const item of effectiveLocalModels) {
      map.set(item.id, item);
    }
    return map;
  }, [effectiveLocalModels]);

  const catalogIdSet = useMemo(
    () => new Set(effectiveCatalog.map((m) => m.id)),
    [effectiveCatalog],
  );

  const customLocalModels = useMemo(
    () => effectiveLocalModels.filter((m) => !catalogIdSet.has(m.id)),
    [effectiveLocalModels, catalogIdSet],
  );

  const visibleCustomModels = customLocalModels.filter(m =>
    (safetyMode === 'all' || m.isUncensored === (safetyMode === 'unfiltered')) &&
    (m.name + ' ' + m.id).toLowerCase().includes(searchQuery.trim().toLowerCase())
  );

  const groups={
    my:[...ollamaModelSet].filter(tag=>myTags.includes(tag)),
    system:[...ollamaModelSet].filter(tag=>!myTags.includes(tag)&&isSystemTag(tag)),
    external:[...ollamaModelSet].filter(tag=>!myTags.includes(tag)&&!isSystemTag(tag)),
  };
  const installedCount=effectiveLocalModels.length+groups.my.length;
  const tagsShown=groups[collection].filter(t=>t.toLowerCase().includes(searchQuery.trim().toLowerCase()));

  const toggleCapability = (cap: CapabilityKey) => {
    setCapabilities((prev) =>
      prev.includes(cap) ? prev.filter((item) => item !== cap) : [...prev, cap],
    );
  };

  const filteredModels = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const list = effectiveCatalog.filter((model) => {
      const isInstalled = localById.has(model.id);
      if (viewMode === 'installed' && !isInstalled) return false;
      if (safetyMode === 'mainstream' && model.isUncensored) return false;
      if (safetyMode === 'unfiltered' && !model.isUncensored) return false;
      if (!matchesSizeTier(model, sizeTier)) return false;

      for (const cap of capabilities) {
        if (!matchesCapability(model, cap)) return false;
      }

      if (query) {
        const hay =
          `${model.name} ${model.family} ${model.description} ${model.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }

      return true;
    });

    if (sortMode === 'smallest') {
      return [...list].sort((a, b) => a.sizeMb - b.sizeMb);
    }
    if (sortMode === 'largest') {
      return [...list].sort((a, b) => b.sizeMb - a.sizeMb);
    }
    const priority = (model: CatalogModel) => {
      if (activeModel?.id === model.id || activeModel?.id === model.ollamaTag) return 2;
      return Number(localById.has(model.id) || ollamaModelSet.has(model.ollamaTag));
    };
    return list.sort((a,b) => priority(b) - priority(a));
  }, [
    activeModel,
    capabilities,
    effectiveCatalog,
    localById,
    ollamaModelSet,
    safetyMode,
    searchQuery,
    sizeTier,
    sortMode,
    viewMode,
  ]);

  const filteredMediaModels = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const list = mediaCatalog.filter((entry) => {
      if (modelsCategory === 'image') {
        if (entry.lane !== 'image') return false;
      } else if (modelsCategory === 'video') {
        if (entry.lane !== 'video' && entry.lane !== 'music') return false;
      } else {
        return false;
      }
      if (safetyMode === 'mainstream' && entry.isUncensored) return false;
      if (safetyMode === 'unfiltered' && !entry.isUncensored) return false;
      if (!matchesMediaSizeTier(entry, sizeTier)) return false;
      if (modelsCategory === 'image' && !matchesImageSubTag(entry, imageSubTag)) return false;
      if (modelsCategory === 'video' && !matchesVideoSubTag(entry, videoSubTag)) return false;
      if (query) {
        const artifactText = entry.artifacts
          .map((a) => `${a.filename} ${a.targetSubdir}`)
          .join(' ');
        const hay =
          `${entry.name} ${entry.description} ${entry.lane} ${artifactText}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    if (sortMode === 'smallest') {
      return [...list].sort((a, b) => a.totalSizeMb - b.totalSizeMb);
    }
    if (sortMode === 'largest') {
      return [...list].sort((a, b) => b.totalSizeMb - a.totalSizeMb);
    }
    return list;
  }, [
    imageSubTag,
    mediaCatalog,
    modelsCategory,
    safetyMode,
    searchQuery,
    sizeTier,
    sortMode,
    videoSubTag,
  ]);

  const curatedLoras = useMemo(
    () => mediaCatalog.filter((entry) => entry.lane === 'lora'),
    [mediaCatalog],
  );

  const installedLoraSet = useMemo(
    () => new Set(localLoras.map((lora) => lora.filename.toLowerCase())),
    [localLoras],
  );

  const handleInstallKilnEngine = async () => {
    setError(null);
    setInstallingEngine(true);
    try {
      await invokeCommand<string>('install_kiln_engine');
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingEngine(false);
    }
  };

  const handleUnloadKilnEngine = async () => {
    setError(null);
    try {
      await invokeCommand('unload_kiln_engine');
      if (activeModel?.engine === 'kilnEngine') {
        setActiveModel(null);
      }
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDownloadGguf = async (catalogId: string) => {
    setError(null);
    setBusyAction(catalogId);
    setDownloads((prev) => ({
      ...prev,
      [catalogId]: {
        id: catalogId,
        downloadedBytes: 0,
        totalBytes: 0,
        percent: 0,
        status: 'starting',
      },
    }));
    try {
      await invokeCommand<LocalModelRecord>('download_gguf_model', { catalogId });
      await refreshAll();
    } catch (err) {
      setDownloads((prev) => {
        const next = { ...prev };
        delete next[catalogId];
        return next;
      });
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.toLowerCase().includes('cancelled')) {
        setError(msg);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelDownload = async (id: string) => {
    try {
      await invokeCommand('cancel_model_download', { catalogId: id });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePullOllama = async (tag: string) => {
    setError(null);
    setBusyAction(tag);
    try {
      await invokeCommand('pull_ollama_model', { tag });
      includeTag(tag,true);
      await refreshAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.toLowerCase().includes('cancelled')) {
        setError(msg);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleLoadLocal = async (modelId: string) => {
    setError(null);
    setBusyAction(modelId);
    try {
      const started = await invokeCommand<DetectedEngine>('load_local_gguf', { modelId });
      const record = localById.get(modelId);
      setActiveModel({
        id: modelId,
        name: record?.name ?? modelId,
        engine: 'kilnEngine',
        baseUrl: started.baseUrl,
        local: true,
        uncensored: record?.isUncensored,
      });
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSelectOllama = (model: CatalogModel) => {
    if(!myTags.includes(model.ollamaTag))return;
    setActiveModel({
      id: model.ollamaTag,
      name: model.name,
      engine: 'ollama',
      baseUrl: ollamaEngine?.baseUrl ?? 'http://127.0.0.1:11434',
      local: true,
      uncensored: model.isUncensored,
    });
  };

  const handleDeleteModel = async (modelId: string) => {
    setError(null);
    setBusyAction(modelId);
    try {
      await invokeCommand('delete_installed_model', { modelId });
      if(myTags.includes(modelId))includeTag(modelId,false);
      if (useAppStore.getState().hfTransfer?.file.modelId === modelId) {
        useAppStore.setState({hfTransfer:null});
      }
      if (activeModel?.id === modelId) {
        setActiveModel(null);
      }
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadCustomHf = async (file: HfGgufFile) => {
    if (useAppStore.getState().hfTransfer?.stage === 'downloading') return;
    setError(null);
    setDownloads(prev => {
      const updated={...prev};
      delete updated[file.modelId];
      return updated;
    });
    useAppStore.setState({ hfTransfer:{file,stage:'downloading'} });
    try {
      const saved = await invokeCommand<LocalModelRecord>('download_custom_hf_gguf', {
        req: {
          repoId: file.repoId,
          filename: file.filename,
          downloadUrl: file.downloadUrl,
          name: null,
          isUncensored: false,
        },
      });
      const models = useAppStore.getState().localModels;
      setLocalModels([saved,...models.filter(m => m.id!==saved.id)]);
      useAppStore.setState({ hfTransfer:{file,stage:'done',message:'Model tersimpan di Installed.'} });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      useAppStore.setState({hfTransfer:message.toLowerCase().includes('cancelled')
        ? {file,stage:'cancelled',message:'Unduhan dibatalkan. Klik Unduh untuk melanjutkan.'}
        : {file,stage:'error',message}});
    }
  };

  const handleImportLocalGguf = async () => {
    const trimmedPath = importPath.trim();
    if (!trimmedPath) return;
    setError(null);
    setImportBusy(true);
    try {
      const imported = await invokeCommand<LocalModelRecord>('import_local_gguf_file', {
        filePath: trimmedPath,
        name: importName.trim() || null,
        isUncensored: importUncensored,
      });
      const existing = useAppStore.getState().localModels;
      const next = [imported, ...existing.filter((m) => m.id !== imported.id)];
      setLocalModels(next);
      setImportPath('');
      setImportName('');
      setImportUncensored(false);
      setImportOpen(false);
      setViewMode('installed');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportBusy(false);
    }
  };

  const handleDeleteMediaBundle = async (catalogId: string) => {
    setError(null);
    setBusyAction(catalogId);
    try {
      await invokeCommand('studio_delete_media_bundle', { catalogId });
      setMediaCatalog((prev) =>
        prev.map((item) => (item.id === catalogId ? { ...item, installed: false } : item)),
      );
      setMediaDownloads((prev) => {
        const next = { ...prev };
        delete next[catalogId];
        return next;
      });
      await refreshMediaData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
      setConfirmDeleteMediaId(null);
    }
  };

  const handleDownloadMediaBundle = async (catalogId: string) => {
    setError(null);
    setBusyAction(catalogId);
    const targetEntry = mediaCatalog.find((e) => e.id === catalogId);
    setMediaDownloads((prev) => ({
      ...prev,
      [catalogId]: {
        id: catalogId,
        artifactIndex: 0,
        artifactCount: targetEntry?.artifacts.length ?? 1,
        filename: targetEntry?.artifacts[0]?.filename ?? catalogId,
        downloadedBytes: 0,
        totalBytes: 0,
        percent: 0,
        status: 'starting',
      },
    }));
    try {
      await invokeCommand<string[]>('studio_download_model_bundle', { catalogId });
      setMediaCatalog((prev) =>
        prev.map((item) => (item.id === catalogId ? { ...item, installed: true } : item)),
      );
      await refreshMediaData();
    } catch (err) {
      setMediaDownloads((prev) => {
        const next = { ...prev };
        delete next[catalogId];
        return next;
      });
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelMediaBundle = async (catalogId: string) => {
    try {
      await invokeCommand('studio_cancel_media_download', { catalogId });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCheckLoraLink = async () => {
    const trimmed = loraLinkUrl.trim();
    if (!trimmed) return;
    setLoraLinkError(null);
    setLoraChecking(true);
    try {
      const preview = await invokeCommand<LoraPreview>('studio_check_lora_link', {
        url: trimmed,
      });
      setLoraPreview(preview);
    } catch (err) {
      setLoraPreview(null);
      setLoraLinkError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoraChecking(false);
    }
  };

  const handleSearchCivitaiLoras = async () => {
    setCivitaiError(null);
    setCivitaiSearching(true);
    try {
      const results = await invokeCommand<LoraPreview[]>('studio_search_civitai_loras', {
        query: civitaiQuery.trim(),
        mirror: civitaiMirror,
      });
      setCivitaiResults(results);
    } catch (err) {
      setCivitaiResults([]);
      setCivitaiError(err instanceof Error ? err.message : String(err));
    } finally {
      setCivitaiSearching(false);
    }
  };

  const handleDownloadLora = async (preview: LoraPreview) => {
    const actionKey = `lora:${preview.filename}`;
    setError(null);
    setBusyAction(actionKey);
    try {
      const saved = await invokeCommand<LocalLoraFile>('studio_download_lora', {
        downloadUrl: preview.downloadUrl,
        filename: preview.filename,
      });
      const existing = useAppStore.getState().localLoras;
      setLocalLoras([saved, ...existing.filter((item) => item.filename !== saved.filename)]);
      await refreshMediaData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.toLowerCase().includes('cancelled')) {
        setError(msg);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const findLoraDownload = (filename: string): MediaDownloadProgressEvent | undefined => {
    return (
      mediaDownloads[`lora:${filename}`] ??
      Object.values(mediaDownloads).find((entry) => entry.filename === filename)
    );
  };

  const categoryHeading =
    modelsCategory === 'image'
      ? 'Image Models'
      : modelsCategory === 'video'
        ? 'Video Models'
        : modelsCategory === 'loras'
          ? 'LoRAs'
          : 'Models';

  const categorySubtitle =
    modelsCategory === 'image'
      ? 'Diffusion checkpoints and bundles for ComfyUI Image Studio.'
      : modelsCategory === 'video'
        ? 'Local video generation models sized for your GPU.'
        : modelsCategory === 'loras'
          ? 'Import LoRAs from CivitAI or Hugging Face, install curated LoRAs, or manage local .safetensors files.'
          : 'Manage local GGUF and Ollama models with real-time VRAM fit ratings for your hardware.';

  const inlineEngine = kilnEngine?.status === 'running' && !installingEngine;
  const enginePanel = modelsCategory === 'chat' && (
    <EngineStatusPanel
      engines={effectiveEngines}
      loading={loading}
      installing={installingEngine}
      installProgress={installProgress}
      onRefresh={() => void refreshAll()}
      onInstallKilnEngine={() => void handleInstallKilnEngine()}
      onUnloadKilnEngine={() => void handleUnloadKilnEngine()}
    />
  );

  return (
    <section
      id="panel-models"
      role="tabpanel"
      aria-labelledby="tab-models"
      data-testid="workspace-models"
      className="mx-auto flex max-w-[1040px] flex-col gap-5 px-6 py-6"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="hub w-full">
          <Silicon />
          <div className="hubtext">
            <div className="eyebrow"><i />MODEL LIBRARY</div>
            <h1>{modelsCategory === 'chat' ? 'Model Hub' : categoryHeading}</h1>
            <p>{modelsCategory === 'chat' ? 'Find models that fit your hardware.' : categorySubtitle}</p>
            <div className="facts">
              <span><PrismIcon name="models" />{installedCount} chat {installedCount===1?'model':'models'} installed</span>
              {telemetry.vramTotalMb > 0 && <span><PrismIcon name="benchmark" />{formatMbGb(telemetry.vramTotalMb)} VRAM</span>}
            </div>
          </div>
        </div>

        <div className="cats w-full" role="group" aria-label="Library">
          {(['chat','image','video','loras'] as const).map((id,i) => (
            <button key={id} aria-pressed={modelsCategory===id} onClick={() => setCategory(id)}>
              <PrismIcon name={id} />{['Chat','Image','Video','LoRAs'][i]}
            </button>
          ))}
        </div>
        {(modelsCategory === 'chat' || modelsCategory === 'image' || modelsCategory === 'video') && (
          <div className="modeltools flex w-full flex-wrap items-center gap-2">
            {modelsCategory === 'chat' && (
              <div
                className="inline-flex rounded-[var(--radius-sm)] border p-0.5"
                role="group"
                aria-label="Model source view"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <button
                  type="button"
                  aria-pressed={!hfOpen && viewMode === 'discover'}
                  onClick={() => {setHfEntry(null);setViewMode('discover');}}
                  className="rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-medium transition-colors"
                  style={{
                    backgroundColor: !hfOpen && viewMode === 'discover' ? 'var(--accent)' : 'transparent',
                    color: !hfOpen && viewMode === 'discover' ? 'var(--accent-fg)' : 'var(--text-secondary)',
                  }}
                >
                  Discover
                </button>
                <button
                  type="button"
                  aria-pressed={!hfOpen && viewMode === 'installed'}
                  onClick={showInstalled}
                  className="rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-medium transition-colors"
                  style={{
                    backgroundColor: !hfOpen && viewMode === 'installed' ? 'var(--accent)' : 'transparent',
                    color: !hfOpen && viewMode === 'installed' ? 'var(--accent-fg)' : 'var(--text-secondary)',
                  }}
                >
                  Installed ({installedCount})
                </button>
                <button type="button" className="hf-source" aria-pressed={hfOpen}
                  onClick={()=>{if (!hfOpen) openHf(searchQuery);}}>
                  <PrismIcon name="web"/>Hugging Face
                </button>
              </div>
            )}

            {inlineEngine && enginePanel}
            {!hfOpen && <>
            <div
              className="inline-flex rounded-[var(--radius-sm)] border p-0.5"
              role="group"
              aria-label="Content filter"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <button
                type="button"
                aria-label="All safety"
                aria-pressed={safetyMode === 'all'}
                onClick={() => setSafetyMode('all')}
                className="rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-medium transition-colors"
                style={{
                  backgroundColor: safetyMode === 'all' ? 'var(--accent-soft)' : 'transparent',
                  color: safetyMode === 'all' ? 'var(--accent-link)' : 'var(--text-secondary)',
                }}
              >
                All
              </button>
              <button
                type="button"
                aria-pressed={safetyMode === 'mainstream'}
                onClick={() => setSafetyMode('mainstream')}
                className="rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-medium transition-colors"
                style={{
                  backgroundColor:
                    safetyMode === 'mainstream' ? 'var(--accent-soft)' : 'transparent',
                  color:
                    safetyMode === 'mainstream' ? 'var(--accent-link)' : 'var(--text-secondary)',
                }}
              >
                Mainstream
              </button>
              <button
                type="button"
                aria-pressed={safetyMode === 'unfiltered'}
                onClick={() => setSafetyMode('unfiltered')}
                className="rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-medium transition-colors"
                style={{
                  backgroundColor:
                    safetyMode === 'unfiltered' ? 'var(--accent-soft)' : 'transparent',
                  color:
                    safetyMode === 'unfiltered' ? 'var(--accent-link)' : 'var(--text-secondary)',
                }}
              >
                Unfiltered
              </button>
            </div>

            <select
              aria-label="Sort models"
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as SortMode)}
              className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-medium"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="recommended">Recommended</option>
              <option value="smallest">Smallest</option>
              <option value="largest">Largest</option>
            </select>
            </>}
          </div>
        )}
      </div>

      {!inlineEngine && enginePanel}

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-[var(--radius-md)] border px-4 py-3 text-xs"
          style={{
            backgroundColor: 'var(--diff-del-bg)',
            borderColor: 'var(--status-err)',
            color: 'var(--diff-del-text)',
          }}
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => {
              setError(null);
              void (modelsCategory === 'chat' ? refreshAll() : refreshMediaData());
            }}
            className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            Retry
          </button>
        </div>
      )}

      {modelsCategory === 'chat' && <HfDownload progress={downloads} installed={showInstalled}/>}
      {hfOpen && <HuggingFace initial={hfEntry} local={localById} installed={showInstalled}
        start={file => void handleDownloadCustomHf(file)}
        importLocal={()=>{setHfEntry(null);setImportOpen(true);}}/>}
      {modelsCategory === 'chat' && !hfOpen && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={e=>{if (e.key==='Enter' && searchQuery.includes('/')) openHf(searchQuery);}}
              placeholder="Search models or paste Hugging Face link (owner/repo)..."
              aria-label="Search or paste Hugging Face link"
              className="min-w-[240px] flex-1 rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <button
              type="button"
              aria-pressed={sizeTier === 'fitsPc'}
              className="fit-toggle"
              onClick={() => setSizeTier(sizeTier === 'fitsPc' ? 'all' : 'fitsPc')}
            >
              <PrismIcon name="benchmark" /> Fits VRAM
            </button>
            <button type="button" aria-expanded={showFilters} aria-controls="catalog-filters"
              className="fit-toggle" onClick={() => setShowFilters(open => !open)}>
              <PrismIcon name="settings" /> Filters
              {capabilities.length + Number(sizeTier !== 'all' && sizeTier !== 'fitsPc') || ''}
            </button>
            {searchQuery.includes('/') && <button type="button" className="fit-toggle"
              onClick={()=>openHf(searchQuery)}>Resolve HF</button>}
            <button
              type="button"
              onClick={() => setImportOpen((prev) => !prev)}
              className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
              style={{
                backgroundColor: importOpen ? 'var(--accent-soft)' : 'var(--bg-surface)',
                borderColor: importOpen ? 'var(--accent)' : 'var(--border-subtle)',
                color: importOpen ? 'var(--accent-link)' : 'var(--text-primary)',
              }}
            >
              Import .gguf
            </button>
          </div>

          {importOpen && (
            <div
              data-testid="import-gguf-dialog"
              className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
              }}
            >
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Import local .gguf file
                </h2>
                <button
                  type="button"
                  onClick={() => setImportOpen(false)}
                  className="text-xs"
                  style={{ color: 'var(--text-muted)' }}
                >
                  Close
                </button>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-xs">
                  <span style={{ color: 'var(--text-secondary)' }}>GGUF file path</span>
                  <input
                    type="text"
                    aria-label="GGUF file path"
                    value={importPath}
                    onChange={(e) => setImportPath(e.target.value)}
                    placeholder="C:/models/llama-3.1-8b-q4_k_m.gguf"
                    className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs">
                  <span style={{ color: 'var(--text-secondary)' }}>Display name</span>
                  <input
                    type="text"
                    aria-label="Display name"
                    value={importName}
                    onChange={(e) => setImportName(e.target.value)}
                    placeholder="Optional display name"
                    className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  className="flex items-center gap-2 text-xs"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <input
                    type="checkbox"
                    checked={importUncensored}
                    onChange={(e) => setImportUncensored(e.target.checked)}
                  />
                  Mark as Unfiltered / uncensored
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setImportOpen(false)}
                    className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={importBusy || !importPath.trim()}
                    onClick={() => void handleImportLocalGguf()}
                    className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--accent)',
                      color: 'var(--accent-fg)',
                    }}
                  >
                    {importBusy ? 'Importing...' : 'Import Model'}
                  </button>
                </div>
              </div>
            </div>
          )}

          <div id="catalog-filters" hidden={!showFilters} className="model-filters flex flex-wrap gap-2">
            <div
              className="flex flex-wrap items-center gap-1.5"
              role="group"
              aria-label="Size tiers"
            >
              {SIZE_TIERS.map((tier) => {
                const selected = sizeTier === tier.id;
                return (
                  <button
                    key={tier.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setSizeTier(tier.id)}
                    className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
                    style={{
                      backgroundColor: selected ? 'var(--accent)' : 'var(--bg-surface)',
                      borderColor: selected ? 'var(--accent)' : 'var(--border-subtle)',
                      color: selected ? 'var(--accent-fg)' : 'var(--text-secondary)',
                    }}
                  >
                    {tier.label}
                  </button>
                );
              })}
            </div>

            <div
              className="flex flex-wrap items-center gap-1.5"
              role="group"
              aria-label="Capabilities"
            >
              {CAPABILITY_CHIPS.map((cap) => {
                const selected = capabilities.includes(cap.id);
                return (
                  <button
                    key={cap.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => toggleCapability(cap.id)}
                    className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
                    style={{
                      backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                      borderColor: selected ? 'var(--accent)' : 'var(--border-subtle)',
                      color: selected ? 'var(--accent-link)' : 'var(--text-secondary)',
                    }}
                  >
                    {cap.label}
                  </button>
                );
              })}
            </div>
          </div>

          {viewMode==='installed' && <section className="flex flex-col gap-3">
            <nav aria-label="Model collections" className="flex flex-wrap gap-2">
              {(['my','system','external'] as const).map((id,i)=>
                <button key={id} type="button" className="fit-toggle" aria-pressed={collection===id}
                  onClick={()=>{setCollection(id);setSearchQuery('')}}>
                  {['My Models','System Models','External Models'][i]} ({id==='my'?installedCount:groups[id].length})
                </button>)}
            </nav>
            <p className="text-xs text-[var(--text-secondary)]">{collection==='my'?'Model yang diunduh atau diimpor langsung melalui Kiln.':
              collection==='system'?'Model dan profil Ollama untuk fitur Kiln seperti Studio.':'Model lain yang terdeteksi di Ollama. Tidak digunakan otomatis oleh Chat.'}</p>
            {tagsShown.map(tag=><article key={tag} className="flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
              <span className="flex-1 break-all text-sm">{tag}</span><span className="text-xs text-[var(--text-muted)]">Ollama</span>

            </article>)}
            {collection!=='my'&&!tagsShown.length&&<p className="text-sm">{ollamaRunning?'Tidak ada model yang cocok.':'Ollama tidak aktif.'}</p>}
          </section>}
          {(viewMode!=='installed'||collection==='my')&&<>
          {viewMode === 'installed' && visibleCustomModels.length > 0 && (
            <div className="flex flex-col gap-2">
              <h2
                className="text-xs font-semibold tracking-wider uppercase"
                style={{ color: 'var(--text-muted)' }}
              >
                Imported & Custom GGUF Models
              </h2>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {visibleCustomModels.map((record) => {
                  const isActive = activeModel?.id === record.id;
                  return (
                    <article
                      key={record.id}
                      className="flex flex-col justify-between gap-2.5 rounded-[var(--radius-md)] border p-4"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: isActive ? 'var(--accent)' : 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center justify-between gap-2">
                          <h3
                            className="truncate text-sm font-semibold"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {record.name}
                          </h3>
                          <span
                            className="font-mono-telemetry shrink-0 text-[11px]"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {fileSize(record.sizeBytes)}
                          </span>
                        </div>
                        {record.id.startsWith('hf-') && <span className="hf-origin">Hugging Face · GGUF</span>}
                        {record.filePath && (
                          <p
                            className="font-mono-telemetry truncate text-[11px]"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {record.filePath}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busyAction === record.id || (!kilnEngineInstalled && !isActive)}
                          onClick={() => void handleLoadLocal(record.id)}
                          className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold disabled:opacity-60"
                          style={{
                            backgroundColor: isActive ? 'var(--bg-canvas)' : 'var(--accent)',
                            color: isActive ? 'var(--status-ok)' : 'var(--accent-fg)',
                            border: isActive
                              ? '1px solid var(--border-subtle)'
                              : '1px solid transparent',
                          }}
                        >
                          {isActive ? 'Active' : 'Load Model'}
                        </button>
                        <button
                          type="button"
                          disabled={busyAction === record.id}
                          onClick={() => void handleDeleteModel(record.id)}
                          className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-medium"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--status-err)',
                          }}
                        >
                          {record.id.startsWith('local-') ? 'Remove' : 'Delete'}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          {loading && effectiveCatalog.length === 0 ? (
            <div
              className="rounded-[var(--radius-md)] border p-8 text-center text-sm"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              Loading curated model catalog and probing local engines...
            </div>
          ) : filteredModels.length === 0 &&
            !(viewMode === 'installed' && (visibleCustomModels.length > 0 || tagsShown.length > 0)) ? (
            <div
              className="flex flex-col items-center gap-3 rounded-[var(--radius-md)] border p-8 text-center"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                No models match the current filter
              </p>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Try switching filters, clearing capability chips, or searching a Hugging Face repo.
              </p>
              <button
                type="button"
                onClick={() => {
                  setViewMode('discover');
                  setSafetyMode('all');
                  setSizeTier('all');
                  setCapabilities([]);
                  setSearchQuery('');
                }}
                className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                Show All Models
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {filteredModels.map((model) => {
                const installedRecord = localById.get(model.id);
                const installedInOllama = myTags.includes(model.ollamaTag) && ollamaModelSet.has(model.ollamaTag);
                const progress = downloads[model.id] ?? downloads[model.ollamaTag];
                const isActive =
                  activeModel?.id === model.id || activeModel?.id === model.ollamaTag;

                return (
                  <ModelCard
                    key={model.id}
                    model={model}
                    installedRecord={installedRecord}
                    installedInOllama={installedInOllama}
                    ollamaRunning={ollamaRunning}
                    kilnEngineInstalled={kilnEngineInstalled}
                    isActive={isActive}
                    downloadProgress={progress}
                    busyAction={busyAction}
                    onDownloadGguf={(id) => void handleDownloadGguf(id)}
                    onCancelDownload={(id) => void handleCancelDownload(id)}
                    onPullOllama={(tag) => void handlePullOllama(tag)}
                    onLoadLocal={(id) => void handleLoadLocal(id)}
                    onSelectOllama={handleSelectOllama}
                    onDelete={(id) => void handleDeleteModel(id)}
                  />
                );
              })}
            </div>
          )}
          </>}
        </>
      )}

      {(modelsCategory === 'image' || modelsCategory === 'video') && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search models..."
              aria-label="Search models"
              className="min-w-[240px] flex-1 rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          <div className="model-filters flex flex-wrap gap-2">
            <div
              className="flex flex-wrap items-center gap-1.5"
              role="group"
              aria-label="Size tiers"
            >
              {SIZE_TIERS.map((tier) => {
                const selected = sizeTier === tier.id;
                return (
                  <button
                    key={tier.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setSizeTier(tier.id)}
                    className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
                    style={{
                      backgroundColor: selected ? 'var(--accent)' : 'var(--bg-surface)',
                      borderColor: selected ? 'var(--accent)' : 'var(--border-subtle)',
                      color: selected ? 'var(--accent-fg)' : 'var(--text-secondary)',
                    }}
                  >
                    {tier.label}
                  </button>
                );
              })}
            </div>

            {modelsCategory === 'image' ? (
              <div
                className="flex flex-wrap items-center gap-1.5"
                role="group"
                aria-label="Image sub-tags"
              >
                {IMAGE_SUB_TAGS.map((tag) => {
                  const selected = imageSubTag === tag.id;
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setImageSubTag(tag.id)}
                      className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
                      style={{
                        backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                        borderColor: selected ? 'var(--accent)' : 'var(--border-subtle)',
                        color: selected ? 'var(--accent-link)' : 'var(--text-secondary)',
                      }}
                    >
                      {tag.label}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div
                className="flex flex-wrap items-center gap-1.5"
                role="group"
                aria-label="Video sub-tags"
              >
                {VIDEO_SUB_TAGS.map((tag) => {
                  const selected = videoSubTag === tag.id;
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setVideoSubTag(tag.id)}
                      className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
                      style={{
                        backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                        borderColor: selected ? 'var(--accent)' : 'var(--border-subtle)',
                        color: selected ? 'var(--accent-link)' : 'var(--text-secondary)',
                      }}
                    >
                      {tag.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {filteredMediaModels.length === 0 ? (
            <div
              className="flex flex-col items-center gap-3 rounded-[var(--radius-md)] border p-8 text-center"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                No {modelsCategory} models match the current filter
              </p>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Try switching size tiers, clearing sub-tags, or broadening your search.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSafetyMode('all');
                  setSizeTier('all');
                  setImageSubTag('all');
                  setVideoSubTag('all');
                  setSearchQuery('');
                }}
                className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                Show All Models
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {filteredMediaModels.map((entry) => {
                const fit = FIT_BADGE[entry.fitStatus];
                const advisory = MEDIA_FIT_ADVISORY[entry.fitStatus];
                const dl = mediaDownloads[entry.id];
                const downloading =
                  dl && dl.status !== 'completed' && dl.status !== 'cancelled';

                return (
                  <article
                    key={entry.id}
                    data-testid={`media-model-card-${entry.id}`}
                    className="flex flex-col justify-between gap-3 rounded-[var(--radius-md)] border p-4"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex flex-col gap-2">
                      <div className="flex items-start justify-between gap-2">
                        <ModelSigil label={entry.name} />
                        <div className="min-w-0 flex-1">
                          <h3
                            className="truncate text-sm font-semibold"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {entry.name}
                          </h3>
                          <p
                            className="font-mono-telemetry text-[11px]"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {entry.artifacts.length} files · {formatMbGb(entry.totalSizeMb)}
                          </p>
                        </div>
                        <span
                          className="shrink-0 rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-semibold"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderColor: 'var(--border-subtle)',
                            color: fit.color,
                          }}
                        >
                          {fit.label}
                        </span>
                      </div>

                      <p
                        className="text-xs leading-relaxed"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {entry.description}
                      </p>

                      {(entry.isUncensored || entry.lane === 'music' || entry.installed) && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {entry.installed && (
                            <span
                              className="rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[11px] font-medium"
                              style={{
                                backgroundColor: 'var(--bg-canvas)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--status-ok)',
                              }}
                            >
                              Installed
                            </span>
                          )}
                          {entry.isUncensored && (
                            <span
                              className="rounded-[var(--radius-sm)] px-1.5 py-0.5 text-[11px] font-medium"
                              style={{
                                backgroundColor: 'var(--accent-soft)',
                                color: 'var(--accent-link)',
                              }}
                            >
                              Unfiltered
                            </span>
                          )}
                          {entry.lane === 'music' && (
                            <span
                              className="rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[11px] font-medium"
                              style={{
                                backgroundColor: 'var(--bg-canvas)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-secondary)',
                              }}
                            >
                              Music
                            </span>
                          )}
                        </div>
                      )}

                      <div
                        className="flex flex-wrap items-center gap-1.5 text-[11px]"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        <span
                          aria-hidden="true"
                          className="inline-block h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: advisory.color }}
                        />
                        <span>{advisory.text}</span>
                        {telemetry.vramTotalMb > 0 && (
                          <span
                            className="font-mono-telemetry"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            ({formatMbGb(telemetry.vramTotalMb)} GPU)
                          </span>
                        )}
                      </div>
                    </div>

                    {downloading && dl ? (
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
                            {dl.filename} ({dl.artifactIndex + 1}/{dl.artifactCount})
                          </span>
                          <span
                            className="font-mono-telemetry"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {Math.round(dl.percent)}%
                          </span>
                        </div>
                        <div
                          className="h-1.5 w-full overflow-hidden rounded-full"
                          style={{ backgroundColor: 'var(--bg-surface-hover)' }}
                        >
                          <div
                            className="h-full transition-all"
                            style={{
                              width: `${Math.min(100, Math.max(0, dl.percent))}%`,
                              backgroundColor: 'var(--accent)',
                            }}
                          />
                        </div>
                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={() => void handleCancelMediaBundle(entry.id)}
                            className="rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--status-err)',
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : entry.installed ? (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => useAppStore.getState().setActiveTab('studio')}
                          className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-semibold transition-colors hover:bg-[var(--bg-surface-hover)]"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--status-ok)',
                          }}
                        >
                          Open in Studio
                        </button>
                        {confirmDeleteMediaId === entry.id ? (
                          <>
                            <button
                              type="button"
                              disabled={busyAction === entry.id}
                              onClick={() => void handleDeleteMediaBundle(entry.id)}
                              className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-semibold disabled:opacity-60"
                              style={{
                                backgroundColor: 'var(--diff-del-bg)',
                                borderColor: 'var(--status-err)',
                                color: 'var(--status-err)',
                              }}
                            >
                              {busyAction === entry.id ? 'Deleting...' : 'Confirm Delete'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteMediaId(null)}
                              className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                              style={{
                                backgroundColor: 'var(--bg-canvas)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-secondary)',
                              }}
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={busyAction === entry.id}
                            onClick={() => setConfirmDeleteMediaId(entry.id)}
                            className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor: 'var(--status-err)',
                              color: 'var(--status-err)',
                            }}
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          disabled={busyAction === entry.id}
                          onClick={() => void handleDownloadMediaBundle(entry.id)}
                          className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold disabled:opacity-60"
                          style={{
                            backgroundColor: 'var(--accent)',
                            color: 'var(--accent-fg)',
                          }}
                        >
                          Download Bundle
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {modelsCategory === 'loras' && (
        <div className="flex flex-col gap-5">
          {/* 1. Add a LoRA from a link */}
          <div
            className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex flex-col gap-0.5">
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Add a LoRA from a link
              </h2>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Paste a CivitAI model page or direct Hugging Face .safetensors link to inspect and
                download into your ComfyUI loras folder.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="url"
                aria-label="LoRA link URL"
                value={loraLinkUrl}
                onChange={(e) => setLoraLinkUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleCheckLoraLink();
                  }
                }}
                placeholder="https://civitai.com/models/... or https://huggingface.co/.../file.safetensors"
                className="min-w-[240px] flex-1 rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
              <button
                type="button"
                disabled={loraChecking || !loraLinkUrl.trim()}
                onClick={() => void handleCheckLoraLink()}
                className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                {loraChecking ? 'Checking...' : 'Check link'}
              </button>
            </div>

            {loraLinkError && (
              <p className="text-xs" style={{ color: 'var(--status-err)' }}>
                {loraLinkError}
              </p>
            )}

            {loraPreview && (() => {
              const dl = findLoraDownload(loraPreview.filename);
              const downloading = dl && dl.status !== 'completed' && dl.status !== 'cancelled';
              const isInstalled = installedLoraSet.has(loraPreview.filename.toLowerCase());
              const actionKey = `lora:${loraPreview.filename}`;

              return (
                <article
                  data-testid="lora-link-preview"
                  className="flex flex-col gap-2.5 rounded-[var(--radius-sm)] border p-3.5"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-strong)',
                  }}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3
                        className="truncate text-sm font-semibold"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {loraPreview.name}
                      </h3>
                      <p
                        className="font-mono-telemetry truncate text-[11px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {loraPreview.filename} · {formatBytesMbGb(loraPreview.sizeBytes)}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span
                        className="rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {loraPreview.baseModel}
                      </span>
                      <span
                        className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px]"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-muted)',
                        }}
                      >
                        {loraPreview.source}
                      </span>
                    </div>
                  </div>
                  {loraPreview.description && (
                    <p
                      className="text-xs leading-relaxed"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {loraPreview.description}
                    </p>
                  )}
                  {downloading && dl ? (
                    <div className="flex flex-col gap-1.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
                          Downloading {dl.filename}...
                        </span>
                        <span
                          className="font-mono-telemetry"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {Math.round(dl.percent)}%
                        </span>
                      </div>
                      <div
                        className="h-1.5 w-full overflow-hidden rounded-full"
                        style={{ backgroundColor: 'var(--bg-surface-hover)' }}
                      >
                        <div
                          className="h-full transition-all"
                          style={{
                            width: `${Math.min(100, Math.max(0, dl.percent))}%`,
                            backgroundColor: 'var(--accent)',
                          }}
                        />
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => void handleCancelMediaBundle(dl.id)}
                          className="rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--status-err)',
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        disabled={busyAction === actionKey}
                        onClick={() => void handleDownloadLora(loraPreview)}
                        className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold disabled:opacity-60"
                        style={{
                          backgroundColor: 'var(--accent)',
                          color: 'var(--accent-fg)',
                        }}
                      >
                        {busyAction === actionKey ? 'Downloading...' : 'Download LoRA'}
                      </button>
                      {isInstalled && (
                        <span
                          className="text-[11px] font-medium"
                          style={{ color: 'var(--status-ok)' }}
                        >
                          Already installed
                        </span>
                      )}
                    </div>
                  )}
                </article>
              );
            })()}
          </div>

          {/* 2. Ready to Install */}
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Ready to Install
              </h2>
              <span
                className="font-mono-telemetry text-[11px]"
                style={{ color: 'var(--text-muted)' }}
              >
                {curatedLoras.length} curated
              </span>
            </div>
            {curatedLoras.length === 0 ? (
              <div
                className="rounded-[var(--radius-md)] border p-5 text-center text-xs"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                No curated LoRAs available in the media catalog.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {curatedLoras.map((entry) => {
                  const dl = mediaDownloads[entry.id];
                  const downloading =
                    dl && dl.status !== 'completed' && dl.status !== 'cancelled';
                  const primaryFilename = entry.artifacts[0]?.filename ?? '';
                  const isInstalled =
                    primaryFilename.length > 0 &&
                    installedLoraSet.has(primaryFilename.toLowerCase());

                  return (
                    <article
                      key={entry.id}
                      className="flex flex-col justify-between gap-3 rounded-[var(--radius-md)] border p-4"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <ModelSigil label={entry.name} />
                          <div className="min-w-0 flex-1">
                            <h3
                              className="truncate text-sm font-semibold"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {entry.name}
                            </h3>
                            <p
                              className="font-mono-telemetry truncate text-[11px]"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {formatMbGb(entry.totalSizeMb)}
                              {primaryFilename ? ` · ${primaryFilename}` : ''}
                            </p>
                          </div>
                          {isInstalled && (
                            <span
                              className="shrink-0 rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-semibold"
                              style={{
                                backgroundColor: 'var(--bg-canvas)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--status-ok)',
                              }}
                            >
                              Installed
                            </span>
                          )}
                        </div>
                        <p
                          className="text-xs leading-relaxed"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {entry.description}
                        </p>
                      </div>

                      {downloading && dl ? (
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
                              {dl.filename}
                            </span>
                            <span
                              className="font-mono-telemetry"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {Math.round(dl.percent)}%
                            </span>
                          </div>
                          <div
                            className="h-1.5 w-full overflow-hidden rounded-full"
                            style={{ backgroundColor: 'var(--bg-surface-hover)' }}
                          >
                            <div
                              className="h-full transition-all"
                              style={{
                                width: `${Math.min(100, Math.max(0, dl.percent))}%`,
                                backgroundColor: 'var(--accent)',
                              }}
                            />
                          </div>
                          <div className="flex justify-end">
                            <button
                              type="button"
                              onClick={() => void handleCancelMediaBundle(entry.id)}
                              className="rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium"
                              style={{
                                backgroundColor: 'var(--bg-canvas)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--status-err)',
                              }}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            disabled={busyAction === entry.id}
                            onClick={() => void handleDownloadMediaBundle(entry.id)}
                            className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold disabled:opacity-60"
                            style={{
                              backgroundColor: 'var(--accent)',
                              color: 'var(--accent-fg)',
                            }}
                          >
                            {busyAction === entry.id ? 'Downloading...' : 'Download'}
                          </button>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          {/* 3. Search CivitAI for LoRAs */}
          <div
            className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-col gap-0.5">
                <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Search CivitAI for LoRAs
                </h2>
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  Browse community LoRAs directly from CivitAI and download .safetensors weights.
                </p>
              </div>
              <div
                className="inline-flex rounded-[var(--radius-sm)] border p-0.5"
                role="group"
                aria-label="CivitAI mirror"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <button
                  type="button"
                  aria-pressed={civitaiMirror === 'com'}
                  onClick={() => setCivitaiMirror('com')}
                  className="rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-medium transition-colors"
                  style={{
                    backgroundColor: civitaiMirror === 'com' ? 'var(--accent)' : 'transparent',
                    color:
                      civitaiMirror === 'com' ? 'var(--accent-fg)' : 'var(--text-secondary)',
                  }}
                >
                  .com
                </button>
                <button
                  type="button"
                  aria-pressed={civitaiMirror === 'red'}
                  onClick={() => setCivitaiMirror('red')}
                  className="rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-medium transition-colors"
                  style={{
                    backgroundColor: civitaiMirror === 'red' ? 'var(--accent)' : 'transparent',
                    color:
                      civitaiMirror === 'red' ? 'var(--accent-fg)' : 'var(--text-secondary)',
                  }}
                >
                  .red
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                aria-label="Search CivitAI for LoRAs"
                value={civitaiQuery}
                onChange={(e) => setCivitaiQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleSearchCivitaiLoras();
                  }
                }}
                placeholder="e.g. detail enhancer, pixel art, film grain..."
                className="min-w-[220px] flex-1 rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
              <button
                type="button"
                disabled={civitaiSearching}
                onClick={() => void handleSearchCivitaiLoras()}
                className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                {civitaiSearching ? 'Searching...' : 'Search'}
              </button>
            </div>

            {civitaiError && (
              <p className="text-xs" style={{ color: 'var(--status-err)' }}>
                {civitaiError}
              </p>
            )}

            {civitaiResults.length > 0 && (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {civitaiResults.map((item) => {
                  const dl = findLoraDownload(item.filename);
                  const downloading =
                    dl && dl.status !== 'completed' && dl.status !== 'cancelled';
                  const isInstalled = installedLoraSet.has(item.filename.toLowerCase());
                  const actionKey = `lora:${item.filename}`;

                  return (
                    <article
                      key={`${item.id}-${item.filename}`}
                      className="flex flex-col justify-between gap-2.5 rounded-[var(--radius-sm)] border p-3.5"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h3
                              className="truncate text-sm font-semibold"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {item.name}
                            </h3>
                            <p
                              className="font-mono-telemetry truncate text-[11px]"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {formatBytesMbGb(item.sizeBytes)} · {item.filename}
                            </p>
                          </div>
                          <span
                            className="shrink-0 rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            {item.baseModel}
                          </span>
                        </div>
                        {item.description && (
                          <p
                            className="line-clamp-2 text-xs leading-relaxed"
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            {item.description}
                          </p>
                        )}
                      </div>

                      {downloading && dl ? (
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
                              {dl.filename}
                            </span>
                            <span
                              className="font-mono-telemetry"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {Math.round(dl.percent)}%
                            </span>
                          </div>
                          <div
                            className="h-1.5 w-full overflow-hidden rounded-full"
                            style={{ backgroundColor: 'var(--bg-surface-hover)' }}
                          >
                            <div
                              className="h-full transition-all"
                              style={{
                                width: `${Math.min(100, Math.max(0, dl.percent))}%`,
                                backgroundColor: 'var(--accent)',
                              }}
                            />
                          </div>
                          <div className="flex justify-end">
                            <button
                              type="button"
                              onClick={() => void handleCancelMediaBundle(dl.id)}
                              className="rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--status-err)',
                              }}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2 pt-0.5">
                          <button
                            type="button"
                            disabled={busyAction === actionKey}
                            onClick={() => void handleDownloadLora(item)}
                            className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold disabled:opacity-60"
                            style={{
                              backgroundColor: 'var(--accent)',
                              color: 'var(--accent-fg)',
                            }}
                          >
                            {busyAction === actionKey ? 'Downloading...' : 'Download LoRA'}
                          </button>
                          {isInstalled && (
                            <span
                              className="text-[11px] font-medium"
                              style={{ color: 'var(--status-ok)' }}
                            >
                              Installed
                            </span>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          {/* 4. Installed LoRAs */}
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Installed LoRAs
              </h2>
              <button
                type="button"
                onClick={() => void refreshMediaData()}
                className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                Refresh LoRAs
              </button>
            </div>
            {localLoras.length === 0 ? (
              <div
                className="rounded-[var(--radius-md)] border p-6 text-center text-xs"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                No .safetensors LoRA files found in your ComfyUI models/loras folder yet.
              </div>
            ) : (
              <ul className="flex flex-col gap-2">
                {localLoras.map((lora) => (
                  <li
                    key={lora.path}
                    className="flex items-center justify-between gap-3 rounded-[var(--radius-sm)] border px-3.5 py-2.5 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="min-w-0">
                      <p
                        className="truncate font-semibold"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {lora.filename}
                      </p>
                      <p
                        className="font-mono-telemetry truncate text-[11px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {lora.path}
                      </p>
                    </div>
                    <span
                      className="font-mono-telemetry shrink-0 text-[11px]"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {formatMbGb(lora.sizeMb)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
