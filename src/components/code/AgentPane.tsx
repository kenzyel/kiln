import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
const kilnLogo = '/prism.svg';
import { invokeCommand, isTauriRuntime, listenEvent } from '../../lib/ipc';
import { normalizeRelPath, useAppStore } from '../../store/useAppStore';
import type {
  ActiveModelInfo,
  AgentEvent,
  AgentMode,
  AgentStep,
  DetectedEngine,
  EngineKind,
  PermissionRequestItem,
  WorkspaceGitStatus,
} from '../../types/kiln';
import { GithubSkillsModal } from '../settings/GithubSkillsModal';
import { PermissionCard } from './PermissionCard';
import { TaskStepsCard } from './TaskStepsCard';

interface AgentStreamItem {
  id: string;
  kind: 'user' | 'assistant' | 'tool' | 'permission';
  content?: string;
  thinking?: string;
  toolName?: string;
  filePath?: string | null;
  ok?: boolean;
  permission?: PermissionRequestItem;
}

const MODE_OPTIONS: { id: AgentMode; label: string; hint: string }[] = [
  { id: 'ask', label: 'Ask', hint: 'Read-only answers from workspace context' },
  { id: 'plan', label: 'Plan', hint: 'Read-only step-by-step implementation plan' },
  { id: 'agent', label: 'Agent', hint: 'Full tool loop with gated edits and commands' },
];

const FILE_TOOLS = new Set([
  'read_file',
  'write_file',
  'edit_file',
  'propose_edit',
  'create_file',
  'apply_diff',
]);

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

function formatTokenCount(count: number): string {
  if (count >= 1000) {
    if (count >= 4096 && count % 1024 === 0) {
      return `${count / 1024}K`;
    }
    const scaled = count / 1000;
    const fixed = scaled >= 100 ? scaled.toFixed(0) : scaled.toFixed(1).replace(/\.0$/, '');
    return `${fixed}K`;
  }
  return String(count);
}

function fileNameFromPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = normalized.split('/');
  return parts[parts.length - 1] || filePath;
}

function extractFilePathFromToolOutput(toolName: string, output: string): string | null {
  if (!FILE_TOOLS.has(toolName)) return null;
  const trimmed = output.trim();
  if (!trimmed) return null;

  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    for (const key of ['path', 'filePath', 'file']) {
      const val = parsed[key];
      if (typeof val === 'string' && val.trim() && val.trim() !== '.') {
        return normalizeRelPath(val.trim());
      }
    }
  } catch {
    // Non-JSON tool output; fall through to text heuristics.
  }

  const labelled = trimmed.match(
    /(?:Updated|Wrote|Edited|Patched|Created|Modified|Read|File:?|Applied diff to)\s+['"`]?([^\s'"`,:;()]+)['"`]?/i,
  );
  if (labelled?.[1] && /[./\\]/.test(labelled[1])) {
    return normalizeRelPath(labelled[1]);
  }

  const firstLine = trimmed.split(/\r?\n/)[0]?.trim() ?? '';
  if (
    firstLine.length > 0 &&
    firstLine.length < 180 &&
    !/\s/.test(firstLine) &&
    /[./\\]/.test(firstLine)
  ) {
    return normalizeRelPath(firstLine);
  }

  return null;
}

export interface AgentPaneProps {
  focusSignal?: number;
}

export function AgentPane({ focusSignal = 0 }: AgentPaneProps = {}) {
  const activeWorkspace = useAppStore((s) => s.activeWorkspace);
  const activeModel = useAppStore((s) => s.activeModel);
  const setActiveModel = useAppStore((s) => s.setActiveModel);
  const localModels = useAppStore((s) => s.localModels);
  const apiModels = useAppStore((s) => s.apiModels);
  const engines = useAppStore((s) => s.engines);
  const setEngines = useAppStore((s) => s.setEngines);
  const activeFilePath = useAppStore((s) => s.activeFilePath);
  const openFile = useAppStore((s) => s.openFile);
  const setPendingDiff = useAppStore((s) => s.setPendingDiff);
  const markFileSaved = useAppStore((s) => s.markFileSaved);
  const resolvedPermissions = useAppStore((s) => s.resolvedPermissions);
  const markPermissionResolved = useAppStore((s) => s.markPermissionResolved);
  const chatContextLength = useAppStore((s) => s.chatContextLength);
  const threadTokenUsage = useAppStore((s) => s.threadTokenUsage);
  const recordThreadTokenUsage = useAppStore((s) => s.recordThreadTokenUsage);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const setChatAgentMode = useAppStore((s) => s.setChatAgentMode);
  const agentPromptAttachment = useAppStore((s) => s.agentPromptAttachment);
  const clearAgentPromptAttachment = useAppStore((s) => s.clearAgentPromptAttachment);

  const agentUsageKey = `code:${activeWorkspace ?? 'default'}`;
  const currentUsage = threadTokenUsage[agentUsageKey];

  const [mode, setMode] = useState<AgentMode>('agent');
  const [prompt, setPrompt] = useState('');
  const [steps, setSteps] = useState<AgentStep[]>([]);
  const [items, setItems] = useState<AgentStreamItem[]>([]);
  const [runningRunId, setRunningRunId] = useState<string | null>(null);
  const [loadingModelKey, setLoadingModelKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dirtyWarnings, setDirtyWarnings] = useState<Record<string, string>>({});
  const [gitBranch, setGitBranch] = useState<string | null>(null);
  const [skillsModalOpen, setSkillsModalOpen] = useState(false);

  const activeAssistantIdRef = useRef<string | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const lastPermissionPathByToolRef = useRef<Record<string, string>>({});
  const promptInputRef = useRef<HTMLTextAreaElement | null>(null);
  const streamEndRef = useRef<HTMLDivElement | null>(null);

  const selectableModels = useMemo(() => {
    const list: ActiveModelInfo[] = [];
    const seen = new Set<string>();
    const seenNames = new Set<string>();
    const runningKiln = engines.find(
      (e) => e.kind === 'kilnEngine' && e.status === 'running',
    );

    for (const local of localModels) {
      const key = `kilnEngine:${local.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      seenNames.add(local.name.toLowerCase());
      const isLoaded =
        runningKiln?.models.some(
          (m) => m === local.id || m.toLowerCase() === local.name.toLowerCase(),
        ) ?? false;
      list.push({
        id: local.id,
        name: local.name,
        engine: 'kilnEngine',
        baseUrl: isLoaded ? runningKiln?.baseUrl : undefined,
        local: true,
        uncensored: local.isUncensored,
        supportsVision: local.supportsVision,
      });
    }

    for (const engine of engines) {
      if (engine.status !== 'running') continue;
      for (const modelName of engine.models) {
        const mappedEngine = mapEngineKind(engine.kind);
        const key = `${mappedEngine}:${modelName}`;
        if (
          seen.has(key) ||
          (engine.kind === 'kilnEngine' && seenNames.has(modelName.toLowerCase()))
        ) {
          continue;
        }
        seen.add(key);
        list.push({
          id: modelName,
          name: modelName,
          engine: mappedEngine,
          baseUrl: engine.baseUrl,
          local: true,
        });
      }
    }

    for (const apiModel of apiModels) {
      const key = `${apiModel.provider}:${apiModel.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({
        id: apiModel.id,
        name: apiModel.name,
        engine: apiModel.provider,
        baseUrl: apiModel.baseUrl,
        local: false,
        supportsVision: apiModel.supportsVision,
        contextWindow: apiModel.contextWindow,
      });
    }

    if (activeModel) {
      const activeKey = `${activeModel.engine}:${activeModel.id}`;
      if (!seen.has(activeKey)) {
        list.unshift(activeModel);
      }
    }

    return list;
  }, [activeModel, apiModels, engines, localModels]);

  const attachFileReference = useCallback((filePath: string) => {
    const normalized = normalizeRelPath(filePath);
    const token = `@${normalized}`;
    setPrompt((prev) => {
      if (prev.includes(token)) return prev;
      return prev.trim().length > 0 ? `${prev.trimEnd()} ${token} ` : `${token} `;
    });
    promptInputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (focusSignal > 0) {
      promptInputRef.current?.focus();
    }
  }, [focusSignal]);

  useEffect(() => {
    if (!activeWorkspace || !isTauriRuntime()) {
      setGitBranch(null);
      return;
    }
    let cancelled = false;
    void Promise.resolve(
      invokeCommand<WorkspaceGitStatus>('workspace_git_status', {
        root: activeWorkspace,
      }),
    )
      .then((status) => {
        if (
          !cancelled &&
          status &&
          typeof status === 'object' &&
          status.isRepo &&
          typeof status.branch === 'string'
        ) {
          setGitBranch(status.branch || 'HEAD');
        } else if (!cancelled) {
          setGitBranch(null);
        }
      })
      .catch(() => {
        if (!cancelled) setGitBranch(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeWorkspace]);

  useEffect(() => {
    if (!agentPromptAttachment) return;
    attachFileReference(agentPromptAttachment.path);
    clearAgentPromptAttachment();
  }, [agentPromptAttachment, attachFileReference, clearAgentPromptAttachment]);

  const handleOpenFileInEditor = useCallback(
    async (filePath: string) => {
      if (!activeWorkspace) return;
      setError(null);
      try {
        const content = await invokeCommand<string>('read_workspace_file', {
          workspaceRoot: activeWorkspace,
          path: filePath,
        });
        openFile({
          path: filePath,
          name: fileNameFromPath(filePath),
          content,
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeWorkspace, openFile],
  );

  const handleModelSelect = useCallback(
    async (selectedKey: string) => {
      const chosen = selectableModels.find((m) => `${m.engine}:${m.id}` === selectedKey);
      if (!chosen) return;
      setError(null);

      if (chosen.engine === 'kilnEngine' && !chosen.baseUrl) {
        if (!isTauriRuntime()) {
          setError('Kiln Engine requires the desktop runtime to load local GGUF models.');
          return;
        }
        setLoadingModelKey(selectedKey);
        try {
          const started = await invokeCommand<DetectedEngine>('load_local_gguf', {
            modelId: chosen.id,
          });
          setActiveModel({ ...chosen, baseUrl: started.baseUrl });
          const refreshed = await invokeCommand<DetectedEngine[]>('detect_engines').catch(
            () => null,
          );
          if (refreshed) {
            setEngines(refreshed);
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setLoadingModelKey(null);
        }
        return;
      }

      setActiveModel(chosen);
    },
    [selectableModels, setActiveModel, setEngines],
  );

  const openDiffForRequest = useCallback(
    (req: PermissionRequestItem) => {
      if (req.filePath === null) return;
      setPendingDiff({
        filePath: req.filePath,
        original: req.original ?? '',
        proposed: req.proposed ?? '',
        hunks: req.hunks ?? [],
        permissionRequestId: req.requestId,
      });
    },
    [setPendingDiff],
  );

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;

    void listenEvent<AgentEvent>('agent-event', (event) => {
      if (!active || !event) return;
      if (activeRunIdRef.current !== null && event.runId !== activeRunIdRef.current) {
        return;
      }

      switch (event.kind) {
        case 'stepsUpdated':
          setSteps(event.steps);
          break;
        case 'delta': {
          setItems((prev) => {
            const targetId = activeAssistantIdRef.current;
            if (targetId) {
              const idx = prev.findIndex((item) => item.id === targetId);
              if (idx !== -1) {
                const existing = prev[idx];
                const updated: AgentStreamItem = {
                  ...existing,
                  thinking: (existing.thinking ?? '') + event.thinkingDelta,
                  content: (existing.content ?? '') + event.contentDelta,
                };
                const next = [...prev];
                next[idx] = updated;
                return next;
              }
            }
            const nextId = `assistant-${event.runId}-${Date.now()}`;
            activeAssistantIdRef.current = nextId;
            return [
              ...prev,
              {
                id: nextId,
                kind: 'assistant',
                thinking: event.thinkingDelta,
                content: event.contentDelta,
              },
            ];
          });
          break;
        }
        case 'permissionRequest': {
          activeAssistantIdRef.current = null;
          if (event.filePath) {
            lastPermissionPathByToolRef.current[event.toolName] = normalizeRelPath(event.filePath);
          }
          const req: PermissionRequestItem = {
            runId: event.runId,
            requestId: event.requestId,
            toolName: event.toolName,
            description: event.description,
            arguments: event.arguments,
            filePath: event.filePath,
            original: event.original,
            proposed: event.proposed,
            hunks: event.hunks,
          };
          setItems((prev) => [
            ...prev,
            {
              id: `perm-${event.requestId}`,
              kind: 'permission',
              permission: req,
            },
          ]);
          if (
            (event.toolName === 'propose_edit' || event.toolName === 'create_file') &&
            event.filePath !== null
          ) {
            openDiffForRequest(req);
          }
          break;
        }
        case 'toolResult': {
          activeAssistantIdRef.current = null;
          const inferredFilePath =
            extractFilePathFromToolOutput(event.toolName, event.output) ??
            lastPermissionPathByToolRef.current[event.toolName] ??
            null;
          setItems((prev) => [
            ...prev,
            {
              id: `tool-${event.toolCallId}-${Date.now()}`,
              kind: 'tool',
              toolName: event.toolName,
              filePath: inferredFilePath,
              ok: event.ok,
              content: event.output,
            },
          ]);
          break;
        }
        case 'commandOutput':
          break;
        case 'done': {
          activeAssistantIdRef.current = null;
          activeRunIdRef.current = null;
          setRunningRunId(null);
          if (
            event.promptTokens != null ||
            event.completionTokens != null ||
            event.totalTokens != null
          ) {
            const promptTokens = event.promptTokens ?? 0;
            const completionTokens = event.completionTokens ?? 0;
            const totalTokens = event.totalTokens ?? promptTokens + completionTokens;
            const wsKey = `code:${useAppStore.getState().activeWorkspace ?? 'default'}`;
            recordThreadTokenUsage(wsKey, {
              promptTokens,
              completionTokens,
              totalTokens,
            });
          }
          break;
        }
        case 'error':
          activeAssistantIdRef.current = null;
          activeRunIdRef.current = null;
          setRunningRunId(null);
          setError(event.message);
          break;
      }
    }).then((fn) => {
      if (active) {
        unlisten = fn;
      } else {
        fn();
      }
    });

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [openDiffForRequest, recordThreadTokenUsage]);

  useEffect(() => {
    streamEndRef.current?.scrollIntoView?.({ block: 'end' });
  }, [items.length]);

  const handleApproveAll = useCallback(
    async (req: PermissionRequestItem) => {
      setError(null);
      if (req.filePath !== null) {
        const state = useAppStore.getState();
        const targetNorm = normalizeRelPath(req.filePath);
        const dirtyTab = state.openFiles.find(
          (f) => normalizeRelPath(f.path) === targetNorm && f.isDirty,
        );
        if (dirtyTab) {
          openDiffForRequest(req);
          setDirtyWarnings((prev) => ({
            ...prev,
            [req.requestId]:
              'File has unsaved manual edits. Resolve the conflict in Diff Review before applying.',
          }));
          return;
        }
      }

      try {
        await invokeCommand<void>('resolve_permission', {
          requestId: req.requestId,
          decision: { kind: 'approveAll' },
        });
        markPermissionResolved(req.requestId, 'approved');
        setDirtyWarnings((prev) => {
          if (!(req.requestId in prev)) return prev;
          const next = { ...prev };
          delete next[req.requestId];
          return next;
        });

        const state = useAppStore.getState();
        if (state.pendingDiff?.permissionRequestId === req.requestId) {
          setPendingDiff(null);
        }
        if (req.filePath !== null && state.activeWorkspace) {
          const targetNorm = normalizeRelPath(req.filePath);
          const openTab = state.openFiles.find((f) => normalizeRelPath(f.path) === targetNorm);
          if (openTab) {
            try {
              const updated = await invokeCommand<string>('read_workspace_file', {
                workspaceRoot: state.activeWorkspace,
                path: req.filePath,
              });
              markFileSaved(req.filePath, updated);
            } catch {
              // Ignore reload failures in non-Tauri or test environments.
            }
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [markFileSaved, markPermissionResolved, openDiffForRequest, setPendingDiff],
  );

  const handleReject = useCallback(
    async (req: PermissionRequestItem) => {
      setError(null);
      try {
        await invokeCommand<void>('resolve_permission', {
          requestId: req.requestId,
          decision: { kind: 'reject', reason: null },
        });
        markPermissionResolved(req.requestId, 'rejected');
        const state = useAppStore.getState();
        if (state.pendingDiff?.permissionRequestId === req.requestId) {
          setPendingDiff(null);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [markPermissionResolved, setPendingDiff],
  );

  const handleSubmit = async () => {
    const trimmed = prompt.trim();
    if (!trimmed || runningRunId) return;
    if (!activeWorkspace) {
      setError('Open a workspace folder first to run the local coding agent.');
      return;
    }
    if (!activeModel) {
      setError('Select a model before starting an agent run.');
      return;
    }

    setError(null);
    activeAssistantIdRef.current = null;
    const history = items
      .filter((item) => item.kind === 'user' || item.kind === 'assistant')
      .map((item) => ({
        role: item.kind === 'user' ? 'user' : 'assistant',
        content: item.content ?? '',
      }));

    setItems((prev) => [
      ...prev,
      { id: `user-${Date.now()}`, kind: 'user', content: trimmed },
    ]);
    setPrompt('');

    const clientRunId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `run-${Date.now()}`;
    activeRunIdRef.current = clientRunId;
    setRunningRunId(clientRunId);

    try {
      await invokeCommand<string>('start_agent_run', {
        req: {
          runId: clientRunId,
          workspaceRoot: activeWorkspace,
          prompt: trimmed,
          mode,
          modelId: activeModel.id,
          engine: activeModel.engine,
          baseUrl: activeModel.baseUrl ?? null,
          history,
        },
      });
    } catch (err) {
      activeRunIdRef.current = null;
      setRunningRunId(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStop = async () => {
    if (!runningRunId) return;
    try {
      await invokeCommand<boolean>('cancel_agent_run', { runId: runningRunId });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleOpenInChat = () => {
    setChatAgentMode(true);
    setActiveTab('chat');
  };

  const handleNewSession = () => {
    if (runningRunId) return;
    setSteps([]);
    setItems([]);
    setError(null);
    setDirtyWarnings({});
    setPrompt('');
    activeAssistantIdRef.current = null;
    activeRunIdRef.current = null;
    promptInputRef.current?.focus();
  };

  const contextLimit = activeModel?.contextWindow ?? chatContextLength;
  const usedTokens = currentUsage?.totalTokens ?? 0;
  const remainingTokens = Math.max(0, contextLimit - usedTokens);
  const usagePct = contextLimit > 0 ? Math.min(100, Math.round((usedTokens / contextLimit) * 100)) : 0;
  const activeModelValue = activeModel ? `${activeModel.engine}:${activeModel.id}` : '';
  const workspaceName = activeWorkspace ? fileNameFromPath(activeWorkspace) : null;
  const isEmpty = items.length === 0 && steps.length === 0;

  return (
    <section
      data-testid="agent-pane"
      aria-label="Local coding agent"
      className="flex h-full min-h-0 flex-col"
      style={{ backgroundColor: 'var(--bg-canvas)' }}
    >
      {/* Minimal Top Header */}
      <header
        className="flex h-9 shrink-0 items-center justify-between gap-2 border-b px-2.5"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <button
          type="button"
          onClick={handleOpenInChat}
          className="flex shrink-0 items-center gap-1 rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--accent-link)',
          }}
        >
          <span>Open in Chat</span>
        </button>

        <div className="flex min-w-0 items-center gap-1.5">
          <div
            data-testid="agent-token-meter"
            className="flex min-w-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
            }}
            title={`Context usage: ${formatTokenCount(usedTokens)} / ${formatTokenCount(contextLimit)} (${formatTokenCount(remainingTokens)} left)`}
          >
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{
                backgroundColor:
                  usagePct >= 88
                    ? 'var(--status-err)'
                    : usagePct >= 70
                      ? 'var(--status-warn)'
                      : 'var(--accent)',
              }}
              aria-hidden="true"
            />
            <span className="font-mono-telemetry truncate" style={{ color: 'var(--text-secondary)' }}>
              {formatTokenCount(usedTokens)} / {formatTokenCount(contextLimit)} ·{' '}
              {formatTokenCount(remainingTokens)} left
            </span>
          </div>

          <button
            type="button"
            disabled={runningRunId !== null}
            onClick={handleNewSession}
            aria-label="New agent session"
            title="New agent session"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-50"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              className="h-3.5 w-3.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
            >
              <path d="M8 3.25V12.75M3.25 8H12.75" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </header>

      {/* Main Stream or Centered Empty State */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3">
        {error && (
          <div
            role="alert"
            className="rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
            style={{
              backgroundColor: 'var(--diff-del-bg)',
              borderColor: 'var(--border-strong)',
              color: 'var(--diff-del-text)',
            }}
          >
            {error}
          </div>
        )}

        {isEmpty ? (
          <div
            data-testid="agent-empty-state"
            className="my-auto flex flex-col items-center justify-center gap-3 px-4 text-center"
          >
            <img
              src={kilnLogo}
              alt="Kiln Agent"
              width={44}
              height={44}
              className="h-11 w-11 rounded-[var(--radius-md)] opacity-35"
            />
            <p
              className="text-sm font-medium tracking-tight"
              style={{ color: 'var(--text-secondary)' }}
            >
              Good to see you. What&apos;s next?
            </p>
          </div>
        ) : (
          <>
            {steps.length > 0 && <TaskStepsCard steps={steps} />}

            <div className="flex flex-col gap-2.5">
              {items.map((item) => {
                if (item.kind === 'permission' && item.permission) {
                  const status = resolvedPermissions[item.permission.requestId] ?? 'pending';
                  return (
                    <PermissionCard
                      key={item.id}
                      request={item.permission}
                      status={status}
                      dirtyWarning={dirtyWarnings[item.permission.requestId] ?? null}
                      onApproveAll={handleApproveAll}
                      onReject={handleReject}
                      onReviewDiff={openDiffForRequest}
                    />
                  );
                }

                if (item.kind === 'tool') {
                  return (
                    <div
                      key={item.id}
                      className="rounded-[var(--radius-sm)] border px-2.5 py-2 text-xs"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span
                          className="font-mono-telemetry text-[11px] font-semibold"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {item.toolName}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {item.filePath && activeWorkspace && (
                            <button
                              type="button"
                              onClick={() => void handleOpenFileInEditor(item.filePath!)}
                              className="rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[10px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                              style={{
                                backgroundColor: 'var(--accent-soft)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--accent-link)',
                              }}
                              title={`Open ${item.filePath} in Editor`}
                            >
                              Open in Editor: {fileNameFromPath(item.filePath)}
                            </button>
                          )}
                          <span
                            className="text-[10px] font-medium"
                            style={{ color: item.ok ? 'var(--status-ok)' : 'var(--status-err)' }}
                          >
                            {item.ok ? 'OK' : 'Error'}
                          </span>
                        </div>
                      </div>
                      <pre
                        className="font-mono-telemetry max-h-32 overflow-auto whitespace-pre-wrap break-words text-[11px]"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {item.content}
                      </pre>
                    </div>
                  );
                }

                if (item.kind === 'user') {
                  return (
                    <div
                      key={item.id}
                      className="ml-6 rounded-[var(--radius-md)] border px-3 py-2 text-xs leading-relaxed"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {item.content}
                    </div>
                  );
                }

                return (
                  <div
                    key={item.id}
                    className="flex flex-col gap-1.5 rounded-[var(--radius-md)] border px-3 py-2 text-xs leading-relaxed"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {item.thinking && (
                      <details className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        <summary className="cursor-pointer font-medium">Thought</summary>
                        <pre className="mt-1 whitespace-pre-wrap font-sans">{item.thinking}</pre>
                      </details>
                    )}
                    <div className="whitespace-pre-wrap break-words">{item.content}</div>
                  </div>
                );
              })}
              <div ref={streamEndRef} />
            </div>
          </>
        )}
      </div>

      {/* Bottom Floating Rounded Composer Box */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSubmit();
        }}
        className="shrink-0 p-2.5"
      >
        <div
          className="flex flex-col gap-2 rounded-[var(--radius-md)] border p-2.5"
          style={{
            backgroundColor: 'var(--bg-input)',
            borderColor: 'var(--border-strong)',
            boxShadow: 'var(--shadow-popover)',
          }}
        >
          {/* Top Metadata Strip inside Composer */}
          <div className="flex flex-wrap items-center gap-1.5">
            {workspaceName && (
              <span
                data-testid="composer-workspace-pill"
                className="font-mono-telemetry flex max-w-[140px] items-center gap-1 truncate rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[10px]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
                title={activeWorkspace ?? undefined}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 16 16"
                  className="h-3 w-3 shrink-0"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.4"
                >
                  <path
                    d="M2 4.5C2 3.95 2.45 3.5 3 3.5H6.2L7.5 5H13C13.55 5 14 5.45 14 6V11.5C14 12.05 13.55 12.5 13 12.5H3C2.45 12.5 2 12.05 2 11.5V4.5Z"
                    strokeLinejoin="round"
                  />
                </svg>
                <span className="truncate">{workspaceName}</span>
              </span>
            )}

            {gitBranch && (
              <span
                data-testid="composer-branch-pill"
                className="font-mono-telemetry flex max-w-[100px] items-center gap-1 truncate rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[10px]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
                title={`Git branch: ${gitBranch}`}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 16 16"
                  className="h-3 w-3 shrink-0"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.4"
                >
                  <circle cx="5" cy="4" r="1.5" />
                  <circle cx="5" cy="12" r="1.5" />
                  <circle cx="11" cy="6.5" r="1.5" />
                  <path d="M5 5.5V10.5M11 8C11 10 9.5 12 6.5 12" strokeLinecap="round" />
                </svg>
                <span className="truncate">{gitBranch}</span>
              </span>
            )}

            <button
              type="button"
              disabled={!activeFilePath}
              onClick={() => {
                if (activeFilePath) attachFileReference(activeFilePath);
              }}
              className="rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[10px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-50"
              style={{
                backgroundColor: activeFilePath ? 'var(--accent-soft)' : 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: activeFilePath ? 'var(--accent-link)' : 'var(--text-muted)',
              }}
              title={
                activeFilePath
                  ? `Attach ${activeFilePath} to prompt`
                  : 'Open a file in the editor to attach it'
              }
            >
              @Active File
            </button>
          </div>

          {/* Clean Textarea */}
          <textarea
            ref={promptInputRef}
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            aria-label="Agent prompt"
            placeholder="Ask anything, @ to mention, / for actions..."
            className="w-full resize-none bg-transparent text-xs leading-relaxed outline-none"
            style={{ color: 'var(--text-primary)' }}
          />

          {/* Bottom Action Row inside Composer */}
          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
            <div className="agent-controls flex min-w-0 flex-1 items-center gap-1">
              <button
                type="button"
                onClick={() => setSkillsModalOpen(true)}
                aria-label="Open Skills and Plugins"
                title="Add Skills & Plugins"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition-colors hover:bg-[var(--bg-surface-hover)]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 16 16"
                  className="h-3.5 w-3.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                >
                  <path d="M8 3.25V12.75M3.25 8H12.75" strokeLinecap="round" />
                </svg>
              </button>

              {/* Compact Model Selector */}
              <div
                className="flex min-w-0 max-w-[155px] items-center gap-1 rounded-[var(--radius-sm)] border px-1.5 py-0.5"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 16 16"
                  className="h-3 w-3 shrink-0"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  style={{ color: 'var(--accent)' }}
                >
                  <path
                    d="M8 2L9.4 6.6L14 8L9.4 9.4L8 14L6.6 9.4L2 8L6.6 6.6L8 2Z"
                    strokeLinejoin="round"
                  />
                </svg>
                <select
                  aria-label="Select agent model"
                  title={activeModel?.name}
                  value={activeModelValue}
                  disabled={loadingModelKey !== null}
                  onChange={(e) => void handleModelSelect(e.target.value)}
                  className="min-w-0 flex-1 truncate bg-transparent text-[11px] font-medium outline-none"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {selectableModels.length === 0 ? (
                    <option value="">No model</option>
                  ) : (
                    <>
                      {!activeModel && <option value="">Select model...</option>}
                      {selectableModels.map((item) => {
                        const key = `${item.engine}:${item.id}`;
                        const tag = item.local ? 'Local' : 'API';
                        return (
                          <option key={key} value={key}>
                            {item.name} ({tag})
                          </option>
                        );
                      })}
                    </>
                  )}
                </select>
              </div>

              {/* Compact Mode Selector */}
              <div
                role="group"
                aria-label="Agent mode"
                className="flex shrink-0 items-center rounded-[var(--radius-sm)] border p-0.5"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                {MODE_OPTIONS.map((option) => {
                  const active = mode === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setMode(option.id)}
                      title={option.hint}
                      className="rounded-[4px] px-1.5 py-0.5 text-[10px] font-medium transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--accent)' : 'transparent',
                        color: active ? 'var(--accent-fg)' : 'var(--text-secondary)',
                      }}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {runningRunId ? (
              <button
                type="button"
                onClick={() => void handleStop()}
                aria-label="Stop agent"
                title="Stop agent"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border transition-colors"
                style={{
                  backgroundColor: 'var(--diff-del-bg)',
                  borderColor: 'var(--status-err)',
                  color: 'var(--diff-del-text)',
                }}
              >
                <span className="h-2.5 w-2.5 rounded-[2px] bg-current" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={!prompt.trim()}
                aria-label="Run agent"
                title="Send (Enter)"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-45"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 16 16"
                  className="h-3.5 w-3.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                >
                  <path d="M3.5 8H12.5M8.5 4L12.5 8L8.5 12" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </form>

      <GithubSkillsModal
        isOpen={skillsModalOpen}
        onClose={() => setSkillsModalOpen(false)}
      />
    </section>
  );
}
