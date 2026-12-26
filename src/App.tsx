import { useEffect } from 'react';
import { invokeCommand, isTauriRuntime, listenEvent } from './lib/ipc';
import { useAppStore } from './store/useAppStore';
import type { ApiModelOption, CompareDeltaEvent, DetectedEngine, LocalModelRecord } from './types/kiln';
import { CommandRail } from './components/shell/CommandRail';
import { ContextualSidebar } from './components/shell/ContextualSidebar';
import { TelemetryBar } from './components/shell/TelemetryBar';
import { OnboardingWizard } from './components/onboarding/OnboardingWizard';
import { FlowStudio } from './components/studio/FlowStudio';
import './styles/creative.css';
import { VoiceView } from './components/voice/VoiceView';
import { ModelsView } from './components/models/ModelsView';
import { ChatView } from './components/chat/ChatView';
import { CodeView } from './components/code/CodeView';
import { CompareView } from './components/compare/CompareView';
import { BenchmarkView } from './components/benchmark/BenchmarkView';
import { SettingsView } from './components/settings/SettingsView';

export default function App() {
  const activeTab = useAppStore((s) => s.activeTab);
  const theme = useAppStore((s) => s.theme);
  const studioBusy = useAppStore(s => s.studioBusy);
  const streamingId=useAppStore(s=>s.streamingThreadId);
  // The native process outlives webview reloads. Stop only this window's abandoned stream.
  useEffect(()=>{
    if(!isTauriRuntime())return;
    const key='kiln.activeChatStream';
    const previous=sessionStorage.getItem(key);
    if(previous&&!useAppStore.getState().streamingThreadId)
      void invokeCommand('stop_chat_stream',{threadId:previous}).catch(()=>{});
  },[]);
  useEffect(()=>{
    if(!isTauriRuntime())return;
    if(streamingId)sessionStorage.setItem('kiln.activeChatStream',streamingId);
    else sessionStorage.removeItem('kiln.activeChatStream');
  },[streamingId]);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const sidebarOpen = useAppStore(s => s.sidebarOpen);
  const chatJobThreadId = useAppStore(s => s.chatJobThreadId);
  useEffect(() => {
    const narrow = window.matchMedia?.('(max-width: 767px)');
    if (!narrow) return;
    const collapse = () => {
      if (narrow.matches) {
        useAppStore.getState().setSidebarOpen(false);
        useAppStore.getState().setCodeAgentPaneOpen(false);
      }
    };
    collapse();
    narrow.addEventListener?.('change', collapse);
    return () => narrow.removeEventListener?.('change', collapse);
  }, [activeTab]);

  const onboardingOpen = useAppStore((s) => s.onboardingOpen);
  const setOnboardingOpen = useAppStore((s) => s.setOnboardingOpen);
  const setLocalModels = useAppStore((s) => s.setLocalModels);
  const setApiModels = useAppStore((s) => s.setApiModels);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'b') {
        event.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [toggleSidebar]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;

    const checkFirstRunOnboarding = async () => {
      try {
        const [completedSetting, installedModels, configuredApiModels, engine, defaultId] = await Promise.all([
          invokeCommand<string | null>('db_get_setting', { key: 'onboarding_completed' }).catch(
            () => null,
          ),
          invokeCommand<LocalModelRecord[]>('db_list_local_models').catch(() => []),
          invokeCommand<ApiModelOption[]>('list_api_models').catch(() => []),
          invokeCommand<DetectedEngine>('get_kiln_engine_status').catch(() => null),
          invokeCommand<string | null>('db_get_setting', { key: 'default_model_id' }).catch(() => null),
        ]);
        if (cancelled) return;
        const modelsList = Array.isArray(installedModels) ? installedModels : [];
        if (modelsList.length > 0 && useAppStore.getState().localModels.length === 0) {
          setLocalModels(modelsList);
        }
        // WebView reloads reset the UI while the managed process can stay in VRAM.
        if (engine?.status === 'running' && !useAppStore.getState().activeModel) {
          const loaded = engine.models?.[0];
          const matches = modelsList.filter(m => m.id === loaded || m.name === loaded);
          if (matches.length === 1) {
            const [model] = matches;
            useAppStore.getState().setActiveModel({
              id: model.id, name: model.name, engine: 'kilnEngine', baseUrl: engine.baseUrl,
              local: true, uncensored: model.isUncensored,
            });
          }
        }
        // Select the installed default now. The first chat request loads its weights.
        const preferred = modelsList.find(m => m.id === defaultId && m.engine === 'kilnEngine');
        if (preferred && !useAppStore.getState().activeModel) {
          useAppStore.getState().setActiveModel({
            id: preferred.id, name: preferred.name, engine: 'kilnEngine',
            local: true, uncensored: preferred.isUncensored, supportsVision: preferred.supportsVision,
          });
        }
        if (!useAppStore.getState().activeModel) {
          void invokeCommand<DetectedEngine>('local_chat_engine').then(ollama=>{
            if(cancelled||ollama?.status!=='running')return;
            const store=useAppStore.getState();
            store.setEngines([...store.engines.filter(e=>e.kind!=='ollama'),ollama]);
          }).catch(()=>{});
        }
        if (Array.isArray(configuredApiModels)) {
          setApiModels(configuredApiModels);
        }
        if (completedSetting !== 'true' && modelsList.length === 0) {
          setOnboardingOpen(true);
        }
      } catch {
        // Never block app startup if onboarding check fails.
      }
    };

    void checkFirstRunOnboarding();
    return () => {
      cancelled = true;
    };
  }, [setApiModels, setLocalModels, setOnboardingOpen]);

  // Keep Compare streaming updates active even when switching workspace tabs.
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;

    void listenEvent<CompareDeltaEvent>('compare-delta', (payload) => {
      const state = useAppStore.getState();
      if (state.activeCompareRunId && payload.runId !== state.activeCompareRunId) {
        return;
      }
      state.setCompareSlot(payload.slot, (prev) => ({
        ...prev,
        thinking: prev.thinking + payload.thinkingDelta,
        content: prev.content + payload.contentDelta,
        ttftMs: payload.ttftMs ?? prev.ttftMs,
        tokensPerSec: payload.tokensPerSec ?? prev.tokensPerSec,
        totalTokens: payload.totalTokens > 0 ? payload.totalTokens : prev.totalTokens,
        done: payload.done,
        running: !payload.done,
        error: payload.error ?? prev.error,
      }));
      const next = useAppStore.getState().compareSlots;
      if (!next.a.running && !next.b.running) {
        useAppStore.getState().setActiveCompareRunId(null);
      }
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, []);

  return (
    <div
      className="flex h-screen w-screen flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
    >
      <CommandRail />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {sidebarOpen && <button className="sidebar-backdrop" aria-label="Close sidebar" onClick={toggleSidebar} />}
        <ContextualSidebar />

        <main
          className={
            activeTab === 'chat' ||
            activeTab === 'code' ||
            activeTab === 'studio' ||
            activeTab === 'voice' ||
            activeTab === 'compare'
              ? 'min-w-0 flex-1 overflow-hidden'
              : 'min-w-0 flex-1 overflow-y-auto'
          }
        >
          {(activeTab === 'chat' || studioBusy || !!streamingId || !!chatJobThreadId) && <div className="h-full min-h-0" hidden={activeTab!=='chat'}><ChatView /></div>}
          {activeTab === 'code' && <CodeView />}
          {(activeTab === 'studio' || studioBusy) && (
            <div hidden={activeTab !== 'studio'} className="h-full min-h-0">
              <FlowStudio />
            </div>
          )}
          {activeTab === 'voice' && <VoiceView />}
          {activeTab === 'compare' && <CompareView />}
          {activeTab === 'benchmark' && <BenchmarkView />}
          {activeTab === 'models' && <ModelsView />}
          {activeTab === 'settings' && <SettingsView />}
        </main>
      </div>

      <TelemetryBar />
      {onboardingOpen && <OnboardingWizard />}
    </div>
  );
}
