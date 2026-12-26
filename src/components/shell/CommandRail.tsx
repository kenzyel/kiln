import {myModels,useMyTags} from '../../lib/modelCollection';
import { useAppearance } from '../../store/useAppearance';
import { PrismIcon } from '../PrismIcon';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
const kilnLogo = '/prism.svg';
import { invokeCommand, isTauriRuntime } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import type {
  ActiveModelInfo,
  ApiModelOption,
  DetectedEngine,
  EngineKind,
  ModuleTab,
} from '../../types/kiln';

export const MODULE_TABS: ReadonlyArray<{ id: ModuleTab; label: string }> = [
  { id: 'chat', label: 'Chat' },
  { id: 'code', label: 'Code' },
  { id: 'studio', label: 'Studio' },
  { id: 'voice', label: 'Voice' },
  { id: 'compare', label: 'Compare' },
  { id: 'benchmark', label: 'Benchmark' },
  { id: 'models', label: 'Models' },
  { id: 'settings', label: 'Settings' },
];

function mapEngineKind(kind: EngineKind): ActiveModelInfo['engine'] {
  switch (kind) {
    case 'kilnEngine':
      return 'kilnEngine';
    case 'ollama':
      return 'ollama';
    case 'lmStudio':
      return 'lmStudio';
    case 'llamaCpp':
      return 'llamacpp';
    case 'custom':
      return 'custom';
  }
}

export function CommandRail() {
  const activeTab = useAppStore((s) => s.activeTab);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const { motion, change } = useAppearance();
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const activeModel = useAppStore((s) => s.activeModel);
  const setActiveModel = useAppStore((s) => s.setActiveModel);
  const engines = useAppStore((s) => s.engines);
  const setEngines = useAppStore((s) => s.setEngines);
  const localModels = useAppStore((s) => s.localModels);
  const apiModels = useAppStore((s) => s.apiModels);
  const setApiModels = useAppStore((s) => s.setApiModels);
  const setSettingsCategory = useAppStore((s) => s.setSettingsCategory);

  const [menuOpen, setMenuOpen] = useState(false);
  const [loadingModelId, setLoadingModelId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Partial<Record<ModuleTab, HTMLButtonElement | null>>>({});

  const myTags=useMyTags();
  const selectableModels = useMemo(() => {
    if(activeTab==="chat")return myModels(localModels,engines,myTags);
    const items: ActiveModelInfo[] = [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    const runningKiln = engines.find(
      (e) => e.kind === 'kilnEngine' && e.status === 'running',
    );

    for (const local of localModels) {
      if (seenIds.has(local.id)) continue;
      seenIds.add(local.id);
      seenNames.add(local.name.toLowerCase());
      const isCurrentlyLoaded =
        runningKiln?.models.some(
          (m) => m === local.id || m.toLowerCase() === local.name.toLowerCase(),
        ) ?? false;
      items.push({
        id: local.id,
        name: local.name,
        engine: 'kilnEngine',
        baseUrl: isCurrentlyLoaded ? runningKiln?.baseUrl : undefined,
        local: true,
        uncensored: local.isUncensored,
        supportsVision: local.supportsVision,
      });
    }

    for (const engine of engines) {
      if (engine.status !== 'running') continue;
      for (const modelName of engine.models) {
        const lowerName = modelName.toLowerCase();
        const key = `${engine.kind}:${modelName}`;
        if (
          seenIds.has(key) ||
          seenIds.has(modelName) ||
          (engine.kind === 'kilnEngine' && seenNames.has(lowerName))
        ) {
          continue;
        }
        seenIds.add(key);
        const lowerVision =
          lowerName.includes('vl') ||
          lowerName.includes('vision') ||
          lowerName.includes('llava') ||
          lowerName.includes('minicpm-v');
        items.push({
          id: modelName,
          name: modelName,
          engine: mapEngineKind(engine.kind),
          baseUrl: engine.baseUrl,
          local: true,
          supportsVision: lowerVision,
        });
      }
    }

    for (const apiModel of apiModels) {
      const key = `${apiModel.provider}:${apiModel.id}`;
      if (seenIds.has(key)) continue;
      seenIds.add(key);
      items.push({
        id: apiModel.id,
        name: apiModel.name,
        engine: apiModel.provider,
        baseUrl: apiModel.baseUrl,
        local: false,
        supportsVision: apiModel.supportsVision,
        contextWindow: apiModel.contextWindow,
      });
    }

    return items;
  }, [apiModels, engines, localModels, activeTab, myTags]);

  const handleSelectModel = async (item: ActiveModelInfo) => {
    setLoadError(null);
    if (item.engine === 'kilnEngine' && !item.baseUrl) {
      if (!isTauriRuntime()) {
        setLoadError('Kiln Engine requires the desktop runtime to load local GGUF models.');
        return;
      }
      setLoadingModelId(item.id);
      try {
        const started = await invokeCommand<DetectedEngine>('load_local_gguf', {
          modelId: item.id,
        });
        setActiveModel({ ...item, baseUrl: started.baseUrl });
        const refreshed = await invokeCommand<DetectedEngine[]>('detect_engines').catch(
          () => null,
        );
        if (refreshed) {
          setEngines(refreshed);
        }
        setMenuOpen(false);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingModelId(null);
      }
      return;
    }

    setActiveModel(item);
    setMenuOpen(false);
  };

  useEffect(() => {
    if (!menuOpen || !isTauriRuntime()) return;
    let cancelled = false;
    void invokeCommand<ApiModelOption[]>('list_api_models')
      .then((list) => {
        if (!cancelled && Array.isArray(list)) {
          setApiModels(list);
        }
      })
      .catch(() => {
        // Keep existing API models list if query fails.
      });
    return () => {
      cancelled = true;
    };
  }, [menuOpen, setApiModels]);

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(event.target as Node)
      ) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  const focusTab = (tabId: ModuleTab) => {
    setActiveTab(tabId);
    tabRefs.current[tabId]?.focus();
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      focusTab(MODULE_TABS[(index + 1) % MODULE_TABS.length].id);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      focusTab(MODULE_TABS[(index - 1 + MODULE_TABS.length) % MODULE_TABS.length].id);
    } else if (event.key === 'Home') {
      event.preventDefault();
      focusTab(MODULE_TABS[0].id);
    } else if (event.key === 'End') {
      event.preventDefault();
      focusTab(MODULE_TABS[MODULE_TABS.length - 1].id);
    }
  };

  return (
    <header id="command-rail"
      className="flex shrink-0 items-center justify-between border-b px-3 select-none"
      style={{
        height: 'var(--rail-height)',
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          onClick={toggleSidebar}
          aria-label="Toggle sidebar (Ctrl+B)"
          aria-expanded={sidebarOpen}
          title="Toggle sidebar (Ctrl+B)"
          className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] transition-colors hover:bg-[var(--bg-surface-hover)]"
          style={{ color: 'var(--text-secondary)' }}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
            <line x1="6" y1="2.5" x2="6" y2="13.5" />
          </svg>
        </button>

        <div className="flex items-center gap-2">
          <img
            src={kilnLogo}
            alt="Kiln"
            width={22}
            height={22}
            className="h-[22px] w-[22px] rounded-[5px] object-cover"
          />
          <span
            className="text-sm font-semibold tracking-tight"
            style={{ color: 'var(--text-primary)' }}
          >
            Kiln
          </span>
        </div>
      </div>

      <nav id="rail-tablist"
        role="tablist"
        aria-label="Primary workspaces"
        className="flex h-full items-stretch gap-1"
      >
        {MODULE_TABS.map((tab, index) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current[tab.id] = el;
              }}
              type="button"
              role="tab"
              tabIndex={isActive ? 0 : -1}
              aria-selected={isActive}
              aria-controls={`panel-${tab.id}`}
              id={`tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={(e) => handleTabKeyDown(e, index)}
              className="relative flex items-center px-3 text-sm font-medium transition-colors hover:text-[var(--text-primary)]"
              style={{
                color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
              }}
            >
              <PrismIcon name={tab.id} />
              <span>{tab.label}</span>
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute right-1.5 bottom-0 left-1.5 h-[2px]"
                  style={{ backgroundColor: 'var(--accent)' }}
                />
              )}
            </button>
          );
        })}
      </nav>

      <div className="flex items-center gap-2">
        <div ref={menuContainerRef} className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((prev) => !prev)}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            title="Select active local model"
            className="flex items-center gap-1.5 rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{
                backgroundColor: activeModel ? 'var(--status-ok)' : 'var(--text-muted)',
              }}
              aria-hidden="true"
            />
            <span id="rail-model-name" className="max-w-[140px] truncate" style={{ color: 'var(--text-primary)' }}>
              {activeModel ? activeModel.name : 'No model loaded'}
            </span>
            {activeModel && !activeModel.local && (
              <span
                className="rounded px-1 py-0.5 text-[10px] font-semibold uppercase"
                style={{
                  backgroundColor: 'var(--accent-soft)',
                  color: 'var(--accent-link)',
                }}
              >
                API
              </span>
            )}
            {activeModel?.local && activeModel.uncensored && (
              <span
                className="rounded px-1 py-0.5 text-[10px] font-semibold uppercase"
                style={{
                  backgroundColor: 'var(--accent-soft)',
                  color: 'var(--accent-link)',
                }}
              >
                Local
              </span>
            )}
          </button>

          {menuOpen && (
            <div
              role="menu"
              aria-label="Available models"
              className="absolute right-0 z-30 mt-1.5 w-72 rounded-[var(--radius-md)] border p-1.5"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
                boxShadow: 'var(--shadow-popover)',
              }}
            >
              {loadError && (
                <p
                  role="alert"
                  className="mb-1 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[11px]"
                  style={{
                    backgroundColor: 'var(--diff-del-bg)',
                    color: 'var(--diff-del-text)',
                  }}
                >
                  {loadError}
                </p>
              )}
              {selectableModels.length === 0 ? (
                <p className="px-2.5 py-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {activeTab==='chat'?'Tambahkan model di My Models.':'No local or API models configured yet.'}
                </p>
              ) : (
                <div className="max-h-64 overflow-y-auto">
                  {selectableModels.map((item) => {
                    const selected =
                      activeModel?.id === item.id && activeModel?.engine === item.engine;
                    const isLoading = loadingModelId === item.id;
                    return (
                      <button
                        key={`${item.engine}-${item.id}`}
                        type="button"
                        role="menuitem"
                        disabled={loadingModelId !== null}
                        onClick={() => void handleSelectModel(item)}
                        className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-60"
                        style={{
                          color: selected ? 'var(--accent-link)' : 'var(--text-primary)',
                          fontWeight: selected ? 600 : 400,
                        }}
                      >
                        <span className="truncate">
                          {isLoading ? `Loading ${item.name}...` : item.name}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          <span
                            className="rounded px-1 py-0.5 text-[9px] font-semibold uppercase"
                            style={{
                              backgroundColor: item.local
                                ? 'var(--bg-canvas)'
                                : 'var(--accent-soft)',
                              color: item.local ? 'var(--text-secondary)' : 'var(--accent-link)',
                            }}
                          >
                            {item.local ? 'Local' : 'API'}
                          </span>
                          <span
                            className="font-mono-telemetry text-[10px]"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {item.engine}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
              <div
                className="my-1 border-t"
                style={{ borderColor: 'var(--border-subtle)' }}
              />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setActiveTab('models');
                  setMenuOpen(false);
                }}
                className="w-full rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                style={{ color: 'var(--accent-link)' }}
              >
                Manage Models
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setSettingsCategory('general');
                  setActiveTab('settings');
                  setMenuOpen(false);
                }}
                className="w-full rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                style={{ color: 'var(--text-secondary)' }}
              >
                Configure API Keys
              </button>
            </div>
          )}
        </div>

        <button id="motion" aria-label="Motion" title={'Motion: '+motion} aria-pressed={motion !== 'Off'}
          onClick={() => change('motion',motion === 'Off' ? 'Full' : 'Off')}>
          <PrismIcon name={motion === 'Off' ? 'video' : 'voice'}/>
        </button>
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'}
          title={theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'}
          className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] transition-colors hover:bg-[var(--bg-surface-hover)]"
          style={{ color: 'var(--text-secondary)' }}
        >
          {theme === 'light' ? (
            <svg
              width="15"
              height="15"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M13.5 9.8A5.5 5.5 0 0 1 6.2 2.5a5.5 5.5 0 1 0 7.3 7.3Z" />
            </svg>
          ) : (
            <svg
              width="15"
              height="15"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="8" cy="8" r="3" />
              <line x1="8" y1="1.75" x2="8" y2="3" />
              <line x1="8" y1="13" x2="8" y2="14.25" />
              <line x1="1.75" y1="8" x2="3" y2="8" />
              <line x1="13" y1="8" x2="14.25" y2="8" />
              <line x1="3.58" y1="3.58" x2="4.46" y2="4.46" />
              <line x1="11.54" y1="11.54" x2="12.42" y2="12.42" />
              <line x1="12.42" y1="3.58" x2="11.54" y2="4.46" />
              <line x1="4.46" y1="11.54" x2="3.58" y2="12.42" />
            </svg>
          )}
        </button>
      </div>
    </header>
  );
}
