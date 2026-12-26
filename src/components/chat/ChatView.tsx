import { ChatAccess,type ChatTarget } from './ChatAccess';
import {Fragment} from 'react';
import {creativeIntent} from '../studio/creativeIntent';
import {createMedia,refreshMedia} from '../studio/createMedia';
import { PrismIcon } from '../PrismIcon';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { invokeCommand, isTauriRuntime, listenEvent } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import type {
  AgentEvent,
  AgentStep,
  ChatDeltaEvent,
  DocumentRecord,
  MessageRecord,
  PermissionRequestItem,
  PersonaRecord,
  StudioGenerationRecord,
  StudioProgressEvent,
  ThreadRecord,
} from '../../types/kiln';
import { PermissionCard } from '../code/PermissionCard';
import { ArtifactPane } from './ArtifactPane';
import { MessageBubble } from './MessageBubble';
import { MultimodalComposer } from './MultimodalComposer';

interface ChatAgentActivityItem {
  id: string;
  kind: 'permission' | 'tool';
  permission?: PermissionRequestItem;
  toolName?: string;
  ok?: boolean;
  output?: string;
  filePath?: string | null;
  mediaOutput?: { kind: 'image' | 'video'; path: string } | null;
}

function mediaFor(msg:MessageRecord,assets:StudioGenerationRecord[]){
  if(msg.role!=='assistant')return;
  try {
    const id=JSON.parse(msg.attachmentsJson||'{}')?.kilnMediaId;
    if(id)return assets.find(a=>a.id===id);
    const legacy=msg.content.match(/^Generated (?:image|video) saved to (.+)$/);
    if(legacy)return assets.find(a=>a.outputPath===legacy[1]);
  } catch { /* Earlier chats may have plain text metadata. */ }
}

const FILE_TOOLS = new Set([
  'read_file',
  'write_file',
  'edit_file',
  'apply_diff',
  'list_files',
]);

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

function pathBasename(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = normalized.split('/');
  return parts[parts.length - 1] || filePath;
}

function formatToolLabel(toolName?: string): string {
  switch (toolName) {
    case 'open_url':
      return 'Opened URL';
    case 'fetch_webpage':
      return 'Fetched Webpage';
    case 'web_search':
      return 'Searched Web';
    case 'read_file':
      return 'Read File';
    case 'write_file':
    case 'edit_file':
    case 'apply_diff':
      return 'Edited File';
    case 'list_files':
      return 'Listed Files';
    case 'search_text':
      return 'Searched Code';
    case 'run_command':
      return 'Ran Command';
    case 'generate_image':
      return 'Generated Image';
    case 'generate_video':
      return 'Generated Video';
    default:
      return toolName ? toolName.replace(/_/g, ' ') : 'Tool Call';
  }
}

function extractFilePathFromArgs(args?: Record<string, unknown> | null): string | null {
  if (!args) return null;
  for (const key of ['path', 'filePath', 'file']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim() && val.trim() !== '.') {
      return val.trim();
    }
  }
  return null;
}

function extractFilePathFromToolOutput(toolName: string, output: string): string | null {
  if (!FILE_TOOLS.has(toolName)) return null;
  const trimmed = output.trim();
  if (!trimmed) return null;

  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const fromJson = extractFilePathFromArgs(parsed);
    if (fromJson) return fromJson;
  } catch {
    // Not JSON output; fall through to text heuristics.
  }

  const labelled = trimmed.match(
    /(?:Updated|Wrote|Edited|Patched|Created|Modified|Read|File:?|Applied diff to)\s+['"`]?([^\s'"`,:;()]+)['"`]?/i,
  );
  if (labelled?.[1] && /[./\\]/.test(labelled[1])) {
    return labelled[1];
  }

  const firstLine = trimmed.split(/\r?\n/)[0]?.trim() ?? '';
  if (
    firstLine.length > 0 &&
    firstLine.length < 180 &&
    !/\s/.test(firstLine) &&
    /[./\\]/.test(firstLine)
  ) {
    return firstLine;
  }

  return null;
}

function parseToolMediaOutput(
  toolName: string,
  output: string,
): { kind: 'image' | 'video'; path: string } | null {
  if (toolName !== 'generate_image' && toolName !== 'generate_video') {
    return null;
  }
  try {
    const parsed = JSON.parse(output) as { outputPath?: unknown };
    if (typeof parsed.outputPath === 'string' && parsed.outputPath.trim()) {
      return {
        kind: toolName === 'generate_video' ? 'video' : 'image',
        path: parsed.outputPath.trim(),
      };
    }
  } catch {
    // Non-JSON tool output does not carry a media file path.
  }
  return null;
}

function resolveMediaAssetSrc(filePath: string): string {
  if (isTauriRuntime()) {
    try {
      return convertFileSrc(filePath);
    } catch {
      return filePath;
    }
  }
  return filePath;
}

interface ChatViewProps {
  initialMessages?: MessageRecord[];
}

export function ChatView({ initialMessages }: ChatViewProps = {}) {
  const activeModel = useAppStore((s) => s.activeModel);
  const threads = useAppStore((s) => s.threads);
  const setThreads = useAppStore((s) => s.setThreads);
  const activeThreadId = useAppStore((s) => s.activeThreadId);
  const setActiveThreadId = useAppStore((s) => s.setActiveThreadId);
  const setPersonas = useAppStore((s) => s.setPersonas);
  const activePersonaId = useAppStore((s) => s.activePersonaId);
  const setActivePersonaId = useAppStore((s) => s.setActivePersonaId);
  const messagesByThread = useAppStore((s) => s.messagesByThread);
  const setThreadMessages = useAppStore((s) => s.setThreadMessages);
  const documentsByThread = useAppStore((s) => s.documentsByThread);
  const setThreadDocuments = useAppStore((s) => s.setThreadDocuments);
  const activeArtifact = useAppStore((s) => s.activeArtifact);
  const setActiveArtifact = useAppStore((s) => s.setActiveArtifact);
  const streamingThreadId = useAppStore((s) => s.streamingThreadId);
  const setStreamingThreadId = useAppStore((s) => s.setStreamingThreadId);
  const streamingThinking = useAppStore((s) => s.streamingThinking);
  const streamingContent = useAppStore((s) => s.streamingContent);
  const appendStreamingDelta = useAppStore((s) => s.appendStreamingDelta);
  const resetStreamingBuffers = useAppStore((s) => s.resetStreamingBuffers);
  const setTelemetry = useAppStore((s) => s.setTelemetry);
  const chatContextLength = useAppStore((s) => s.chatContextLength);
  const chatThinkingEnabled = useAppStore((s) => s.chatThinkingEnabled);
  const chatTemperature = useAppStore((s) => s.chatTemperature);
  const chatTopP = useAppStore((s) => s.chatTopP);
  const smallModel=activeModel?.engine==='kilnEngine' && /smollm2.*135m/i.test(activeModel.name);
  const chatAgentMode = useAppStore((s) => s.chatAgentMode);
  const setChatAgentMode = useAppStore((s) => s.setChatAgentMode);
  const chatWebSearchEnabled = useAppStore((s) => s.chatWebSearchEnabled);
  const setChatWebSearchEnabled = useAppStore((s) => s.setChatWebSearchEnabled);
  const activeWorkspace = useAppStore((s) => s.activeWorkspace);
  const [grant, setGrant] = useState<{thread:string; folder:string; target:ChatTarget|null}|null>(null);
  const chatTarget=grant?.thread===activeThreadId?grant.target:null;
  const chatFolder = grant?.thread === activeThreadId ? grant.folder : '';
  useEffect(() => {
    if (grant && activeThreadId !== grant.thread) setGrant(null);
  }, [activeThreadId, grant]);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const openFile = useAppStore((s) => s.openFile);
  const setActiveStudioLane = useAppStore((s) => s.setActiveStudioLane);

  const resolvedPermissions = useAppStore((s) => s.resolvedPermissions);
  const markPermissionResolved = useAppStore((s) => s.markPermissionResolved);
  const threadTokenUsage = useAppStore((s) => s.threadTokenUsage);
  const recordThreadTokenUsage = useAppStore((s) => s.recordThreadTokenUsage);

  const [loadingMessages, setLoadingMessages] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [forkingMessageId, setForkingMessageId] = useState<string | null>(null);
  const [forkNotice, setForkNotice] = useState<string | null>(null);
  const [tokenPopoverOpen, setTokenPopoverOpen] = useState(false);
  const [composerDraft, setComposerDraft] = useState<{ text: string; nonce: number } | null>(null);
  const [inlineMediaJob, setInlineMediaJob] = useState<{
    threadId:string;
    lane: 'image' | 'video';
    prompt: string;
  } | null>(null);
  const [inlineMediaProgress, setInlineMediaProgress] = useState<StudioProgressEvent | null>(null);
  const mediaAssets=useAppStore(s=>s.studioGenerations);
  const mediaController=useRef<AbortController|null>(null);
  const [mediaStatus,setMediaStatus]=useState('');
  const [largeImage,setLargeImage]=useState('');
  useEffect(()=>{if(isTauriRuntime())void refreshMedia().catch(()=>{});},[]);
  const [activeAgentRunId, setActiveAgentRunId] = useState<string | null>(null);
  const [agentSteps, setAgentSteps] = useState<AgentStep[]>([]);
  const [agentItems, setAgentItems] = useState<ChatAgentActivityItem[]>([]);
  const [agentThinking, setAgentThinking] = useState('');
  const [agentThinkDurationSec, setAgentThinkDurationSec] = useState<number | null>(null);
  const [agentContent, setAgentContent] = useState('');

  const activeAgentRunIdRef = useRef<string | null>(null);
  const activeAgentThreadIdRef = useRef<string | null>(null);
  const agentThinkingRef = useRef('');
  const agentThinkStartRef = useRef<number | null>(null);
  const agentContentRef = useRef('');
  const toolFilePathByNameRef = useRef<Record<string, string>>({});
  const inlineMediaJobRef = useRef<{ lane: 'image' | 'video'; prompt: string } | null>(null);
  const tokenMeterRef = useRef<HTMLDivElement | null>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [readingHistory, setReadingHistory] = useState(false);
  const followLatest = useCallback(() => {
    const el = streamRef.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, []);
  const jumpToLatest = useCallback(() => {
    following.current = true;
    setReadingHistory(false);
    followLatest();
  }, [followLatest]);

  // Hydrate threads and personas once when running inside Tauri.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;

    const hydrate = async () => {
      try {
        const [loadedThreads, loadedPersonas] = await Promise.all([
          invokeCommand<ThreadRecord[]>('db_list_threads'),
          invokeCommand<PersonaRecord[]>('db_list_personas'),
        ]);
        if (cancelled) return;
        setThreads(loadedThreads);
        setPersonas(loadedPersonas);
        if (!useAppStore.getState().activePersonaId && loadedPersonas.length > 0) {
          setActivePersonaId(loadedPersonas[0].id);
        }
        if (!useAppStore.getState().activeThreadId && loadedThreads.length > 0) {
          setActiveThreadId(loadedThreads[0].id);
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMessage(err instanceof Error ? err.message : String(err));
        }
      }
    };

    void hydrate();
    return () => {
      cancelled = true;
    };
  }, [setActivePersonaId, setActiveThreadId, setPersonas, setThreads]);

  // Load messages and attached documents whenever the active thread changes.
  useEffect(() => {
    if (!activeThreadId || !isTauriRuntime()) return;
    let cancelled = false;
    setLoadingMessages(true);
    setErrorMessage(null);

    const loadThreadData = async () => {
      try {
        const [msgs, docs] = await Promise.all([
          invokeCommand<MessageRecord[]>('db_list_messages', { threadId: activeThreadId }),
          invokeCommand<DocumentRecord[]>('list_thread_documents', { threadId: activeThreadId }),
        ]);
        if (cancelled) return;
        setThreadMessages(activeThreadId, msgs);
        setThreadDocuments(activeThreadId, docs);
      } catch (err) {
        if (!cancelled) {
          setErrorMessage(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) {
          setLoadingMessages(false);
        }
      }
    };

    void loadThreadData();
    return () => {
      cancelled = true;
    };
  }, [activeThreadId, setThreadDocuments, setThreadMessages]);

  // Listen to backend chat-delta streaming events.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;

    void listenEvent<ChatDeltaEvent>('chat-delta', (payload) => {
      if (disposed) return;

      const currentStreamingId = useAppStore.getState().streamingThreadId;
      const isActiveStream =
        currentStreamingId !== null && payload.threadId === currentStreamingId;

      if (
        payload.promptTokens != null ||
        payload.completionTokens != null ||
        payload.totalTokens != null
      ) {
        const promptTokens = payload.promptTokens ?? 0;
        const completionTokens = payload.completionTokens ?? 0;
        const totalTokens = payload.totalTokens ?? promptTokens + completionTokens;
        recordThreadTokenUsage(payload.threadId, {
          promptTokens,
          completionTokens,
          totalTokens,
        });
      }

      if (!payload.done) {
        if (!isActiveStream) return;
        if (payload.tokensPerSec != null) {
          const currentTelemetry = useAppStore.getState().telemetry;
          setTelemetry({
            ...currentTelemetry,
            engineStatus: 'Generating',
            tokensPerSec: payload.tokensPerSec,
          });
        }
        if (payload.thinkingDelta || payload.contentDelta) {
          appendStreamingDelta(payload.thinkingDelta, payload.contentDelta);
        }
        return;
      }

      if (isActiveStream) {
        if (payload.error) {
          setErrorMessage(payload.error);
        }
        const currentTelemetry = useAppStore.getState().telemetry;
        setTelemetry({
          ...currentTelemetry,
          engineStatus: 'Ready',
          tokensPerSec:
            payload.tokensPerSec !== undefined && payload.tokensPerSec !== null
              ? payload.tokensPerSec
              : currentTelemetry.tokensPerSec,
        });
        setStreamingThreadId(null);
        resetStreamingBuffers();
      }

      if (isTauriRuntime()) {
        void Promise.all([
          invokeCommand<MessageRecord[]>('db_list_messages', { threadId: payload.threadId }),
          invokeCommand<ThreadRecord[]>('db_list_threads'),
        ])
          .then(([msgs, updatedThreads]) => {
            setThreadMessages(payload.threadId, msgs);
            setThreads(updatedThreads);
          })
          .catch(() => {
            // Keep existing messages if refresh fails.
          });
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
  }, [
    appendStreamingDelta,
    recordThreadTokenUsage,
    resetStreamingBuffers,
    setStreamingThreadId,
    setTelemetry,
    setThreadMessages,
    setThreads,
  ]);

  // Close token breakdown popover on outside click or Escape.
  useEffect(() => {
    if (!tokenPopoverOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (tokenMeterRef.current && target && !tokenMeterRef.current.contains(target)) {
        setTokenPopoverOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setTokenPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKey);
    };
  }, [tokenPopoverOpen]);

  // Listen to backend studio-progress events when inline /image or /video is running.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;

    void listenEvent<StudioProgressEvent>('studio-progress', (payload) => {
      if (disposed || !inlineMediaJobRef.current) return;
      setInlineMediaProgress(payload);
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

  // Keep the live run associated with its owner while browsing other chats.
  useEffect(() => {
    const chatJobThreadId = activeAgentRunId ? activeAgentThreadIdRef.current : inlineMediaJob?.threadId ?? null;
    useAppStore.setState({ chatJobThreadId });
    return () => { useAppStore.setState({ chatJobThreadId: null }); };
  }, [activeAgentRunId, inlineMediaJob?.threadId]);

  useEffect(() => {
    if (
      !activeAgentRunId &&
      activeAgentThreadIdRef.current !== null &&
      activeAgentThreadIdRef.current !== activeThreadId
    ) {
      setAgentSteps([]);
      setAgentItems([]);
      setAgentThinking('');
      setAgentThinkDurationSec(null);
      setAgentContent('');
      agentThinkingRef.current = '';
      agentThinkStartRef.current = null;
      agentContentRef.current = '';
      toolFilePathByNameRef.current = {};
    }
  }, [activeThreadId, activeAgentRunId]);

  // Listen to backend agent-event stream for Chat Agent mode runs.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;

    void listenEvent<AgentEvent>('agent-event', (event) => {
      if (disposed || !event) return;
      if (
        activeAgentRunIdRef.current === null ||
        event.runId !== activeAgentRunIdRef.current
      ) {
        return;
      }

      switch (event.kind) {
        case 'stepsUpdated':
          setAgentSteps(event.steps);
          break;
        case 'delta': {
          if (event.thinkingDelta) {
            if (agentThinkStartRef.current === null) {
              agentThinkStartRef.current = Date.now();
            }
            agentThinkingRef.current += event.thinkingDelta;
            setAgentThinking(agentThinkingRef.current);
          }
          if (event.contentDelta) {
            if (agentThinkStartRef.current !== null) {
              const startedAt = agentThinkStartRef.current;
              setAgentThinkDurationSec((prev) =>
                prev !== null ? prev : Math.max(1, Math.round((Date.now() - startedAt) / 1000)),
              );
            }
            agentContentRef.current += event.contentDelta;
            setAgentContent(agentContentRef.current);
          }
          break;
        }
        case 'permissionRequest': {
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
          const reqFilePath = event.filePath ?? extractFilePathFromArgs(event.arguments);
          if (reqFilePath) {
            toolFilePathByNameRef.current[event.toolName] = reqFilePath;
          }
          setAgentItems((prev) => [
            ...prev,
            {
              id: `chat-perm-${event.requestId}`,
              kind: 'permission',
              permission: req,
              filePath: reqFilePath,
            },
          ]);
          break;
        }
        case 'toolResult': {
          const mediaOutput = event.ok
            ? parseToolMediaOutput(event.toolName, event.output)
            : null;
          const filePath =
            extractFilePathFromToolOutput(event.toolName, event.output) ??
            (FILE_TOOLS.has(event.toolName)
              ? (toolFilePathByNameRef.current[event.toolName] ?? null)
              : null);
          setAgentItems((prev) => [
            ...prev,
            {
              id: `chat-tool-${event.toolCallId}-${Date.now()}`,
              kind: 'tool',
              toolName: event.toolName,
              ok: event.ok,
              output: event.output,
              filePath,
              mediaOutput,
            },
          ]);
          break;
        }
        case 'commandOutput':
          break;
        case 'done': {
          const threadId = activeAgentThreadIdRef.current;
          const finalText = (event.finalContent || agentContentRef.current).trim();
          const finalThinking = agentThinkingRef.current.trim() || null;

          activeAgentRunIdRef.current = null;
          setActiveAgentRunId(null);
          agentThinkingRef.current = '';
          agentContentRef.current = '';
          setAgentThinking('');
          setAgentContent('');

          const currentTelemetry = useAppStore.getState().telemetry;
          setTelemetry({ ...currentTelemetry, engineStatus: 'Ready' });

          if (
            threadId &&
            (event.promptTokens != null ||
              event.completionTokens != null ||
              event.totalTokens != null)
          ) {
            const promptTokens = event.promptTokens ?? 0;
            const completionTokens = event.completionTokens ?? 0;
            const totalTokens = event.totalTokens ?? promptTokens + completionTokens;
            recordThreadTokenUsage(threadId, {
              promptTokens,
              completionTokens,
              totalTokens,
            });
          }

          if (threadId && (finalText || finalThinking)) {
            const fallbackRecord: MessageRecord = {
              id: `agent-assistant-${Date.now()}`,
              threadId,
              role: 'assistant',
              content: finalText,
              thinking: finalThinking,
              attachmentsJson: null,
              toolCallsJson: null,
              tokensPerSec: null,
              createdAt: Date.now(),
            };
            const existing = useAppStore.getState().messagesByThread[threadId] ?? [];
            setThreadMessages(threadId, [...existing, fallbackRecord]);

            if (isTauriRuntime()) {
              void invokeCommand<MessageRecord>('db_add_message', {
                input: {
                  threadId,
                  role: 'assistant',
                  content: finalText,
                  thinking: finalThinking,
                  attachmentsJson: null,
                  toolCallsJson: null,
                  tokensPerSec: null,
                },
              })
                .then((saved) => {
                  if (!saved?.id) return;
                  const current = useAppStore.getState().messagesByThread[threadId] ?? [];
                  setThreadMessages(
                    threadId,
                    current.map((m) => (m.id === fallbackRecord.id ? saved : m)),
                  );
                })
                .catch(() => {
                  // Keep optimistic assistant message if persistence fails.
                });
            }
          }
          break;
        }
        case 'error': {
          activeAgentRunIdRef.current = null;
          setActiveAgentRunId(null);
          const currentTelemetry = useAppStore.getState().telemetry;
          setTelemetry({ ...currentTelemetry, engineStatus: 'Ready' });
          setErrorMessage(event.message);
          break;
        }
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
  }, [recordThreadTokenUsage, setTelemetry, setThreadMessages]);

  const handleApproveAgentPermission = useCallback(
    async (req: PermissionRequestItem) => {
      setErrorMessage(null);
      try {
        await invokeCommand<void>('resolve_permission', {
          requestId: req.requestId,
          decision: { kind: 'approveAll' },
        });
        markPermissionResolved(req.requestId, 'approved');
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }
    },
    [markPermissionResolved],
  );

  const handleRejectAgentPermission = useCallback(
    async (req: PermissionRequestItem) => {
      setErrorMessage(null);
      try {
        await invokeCommand<void>('resolve_permission', {
          requestId: req.requestId,
          decision: { kind: 'reject', reason: null },
        });
        markPermissionResolved(req.requestId, 'rejected');
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }
    },
    [markPermissionResolved],
  );

  const handleOpenFileInCode = useCallback(
    async (filePath: string) => {
      const cleaned = filePath.trim();
      if (!cleaned) return;
      let content = '';
      if (isTauriRuntime() && (chatFolder || activeWorkspace)) {
        try {
          content = await invokeCommand<string>('read_workspace_file', {
            workspaceRoot: chatFolder || activeWorkspace,
            path: cleaned,
          });
        } catch {
          // Open tab even if file cannot be read yet.
        }
      }
      if (chatFolder && chatFolder !== activeWorkspace) useAppStore.getState().setActiveWorkspace(chatFolder);
      openFile({
        path: cleaned,
        name: pathBasename(cleaned),
        content,
      });
      setActiveTab('code');
    },
    [chatFolder, activeWorkspace, openFile, setActiveTab],
  );

  const handleOpenInStudio = useCallback(
    (lane: 'image' | 'video') => {
      setActiveStudioLane(lane);
      setActiveTab('studio');
    },
    [setActiveStudioLane, setActiveTab],
  );

  const handleOpenOutputsFolder = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      await invokeCommand<string>('studio_open_outputs_folder');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const prefillComposer = useCallback((text: string) => {
    setComposerDraft({ text, nonce: Date.now() });
  }, []);

  const messages = useMemo(() => {
    if (initialMessages !== undefined) {
      return initialMessages;
    }
    if (!activeThreadId) return [];
    return messagesByThread[activeThreadId] ?? [];
  }, [activeThreadId, initialMessages, messagesByThread]);

  const isStreamingActiveThread =
    (streamingThreadId !== null && streamingThreadId === activeThreadId) ||
    (activeAgentRunId !== null && activeAgentThreadIdRef.current === activeThreadId) ||
    (inlineMediaJob !== null && inlineMediaJob.threadId === activeThreadId);

  const attachedDocs = activeThreadId ? documentsByThread[activeThreadId] ?? [] : [];
  const activeThreadTitle =
    threads.find((t) => t.id === activeThreadId)?.title ?? 'New Chat';

  const tokenMetrics = useMemo(() => {
    const recorded = activeThreadId ? threadTokenUsage[activeThreadId] : undefined;
    const limitTokens = Math.max(1, chatContextLength);

    let promptTokens = 0;
    let completionTokens = 0;
    let usedTokens = 0;
    let isEstimated = false;

    if (recorded) {
      promptTokens = recorded.promptTokens;
      completionTokens = recorded.completionTokens;
      usedTokens = recorded.totalTokens;
    } else {
      isEstimated = true;
      for (const msg of messages) {
        const chars = msg.content.length + (msg.thinking?.length ?? 0);
        const est = Math.ceil(chars / 4);
        if (msg.role === 'user') {
          promptTokens += est;
        } else {
          completionTokens += est;
        }
      }
      usedTokens = promptTokens + completionTokens;
    }

    const remainingTokens = Math.max(0, limitTokens - usedTokens);
    const pct = Math.min(100, Math.round((usedTokens / limitTokens) * 100));
    const barColor =
      pct >= 90 ? 'var(--status-err)' : pct >= 75 ? 'var(--status-warn)' : 'var(--accent)';

    return {
      promptTokens,
      completionTokens,
      usedTokens,
      limitTokens,
      remainingTokens,
      pct,
      barColor,
      isEstimated,
    };
  }, [activeThreadId, chatContextLength, messages, threadTokenUsage]);

  useLayoutEffect(jumpToLatest, [activeThreadId, jumpToLatest]);
  useLayoutEffect(() => {
    const el = streamRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(followLatest);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, [followLatest]);

  useLayoutEffect(followLatest, [
    followLatest,
    loadingMessages,
    messages.length,
    streamingContent,
    streamingThinking,
    agentItems.length,
    agentContent,
    agentThinking,
    mediaAssets.length,
    inlineMediaJob,
  ]);

  const ensureThread = async (): Promise<string> => {
    if (activeThreadId) return activeThreadId;
    if (isTauriRuntime()) {
      const created = await invokeCommand<ThreadRecord>('db_create_thread', {
        input: {
          title: 'New Chat',
          mode: 'chat',
          workspaceId: null,
          modelId: activeModel?.id ?? null,
          personaId: activePersonaId,
        },
      });
      setThreads([created, ...threads]);
      setActiveThreadId(created.id);
      return created.id;
    }
    const localId = `local-${Date.now()}`;
    const localThread: ThreadRecord = {
      id: localId,
      title: 'New Chat',
      mode: 'chat',
      modelId: activeModel?.id ?? null,
      personaId: activePersonaId,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    setThreads([localThread, ...threads]);
    setActiveThreadId(localId);
    return localId;
  };

  const handleSend = async (content: string, images: string[]) => {
    setErrorMessage(null);

    const runningThread = streamingThreadId ?? useAppStore.getState().chatJobThreadId;
    if(runningThread&&runningThread!==activeThreadId){
      setErrorMessage('Tunggu jawaban di percakapan lain atau hentikan terlebih dahulu.');
      prefillComposer(content);
      return;
    }
    const assets=useAppStore.getState().studioGenerations;
    const recent=messages.slice().reverse();
    const latestAnswer=recent.find(m=>m.role==='assistant'&&m.content.trim());
    const lastImage=recent.map(m=>mediaFor(m,assets)).find(a=>a?.mimeType.startsWith('image/'));
    const localClick = (chatAgentMode && chatTarget && images.length === 0 && /^(klik|click)\s/i.test(content.trim()));
    const intent = localClick ? null : creativeIntent(content,images.length||lastImage?'image':undefined);
    if (intent && intent.kind !== 'storyboard') {
      if (!isTauriRuntime()) {setErrorMessage('Pembuatan media tersedia di aplikasi desktop Kiln.');return;}
      if (useAppStore.getState().studioBusy||inlineMediaJobRef.current) {setErrorMessage('Tunggu proses kreatif yang masih berjalan.');return;}
      const fromText=latestAnswer&&!mediaFor(latestAnswer,assets)&&!images.length&&
        /\b(cerita|naskah|ide|deskripsi|jawaban|konsep|teks|skenario|prompt) (?:tadi|itu|tersebut|di atas|sebelumnya)|dari (?:cerita|naskah|ide|deskripsi|jawaban|konsep|teks|skenario|prompt)mu\b/i.test(content);
      if(fromText)intent.prompt+=' — '+latestAnswer.content.slice(0,3000);
      if(!intent.prompt){setErrorMessage('Ceritakan apa yang ingin kamu buat.');return;}
      if(images.length>1){setErrorMessage('Gunakan satu gambar acuan per permintaan.');return;}
      const asset=intent.followUp&&!fromText&&!images.length?lastImage:undefined;
      if(!fromText&&intent.followUp&&!asset&&!images.length&&/^(jadikan|animasikan|gerakkan|animate)\b/i.test(intent.prompt)){
        setErrorMessage('Lampirkan gambar atau buat gambar dulu di percakapan ini.');return;
      }
      const lane=intent.kind==='video'?'video':'image';
      const controller=new AbortController();
      mediaController.current=controller;
      const job={lane,prompt:intent.prompt} as const;
      inlineMediaJobRef.current=job;
      setInlineMediaProgress(null);
      try {
        const threadId=await ensureThread();
        setInlineMediaJob({...job,threadId});
        const append=async(role:'user'|'assistant',text:string,attachmentsJson:string|null)=>{
          const input={threadId,role,content:text,thinking:null,attachmentsJson,toolCallsJson:null,tokensPerSec:null};
          const saved=await invokeCommand<MessageRecord>('db_add_message',{input});
          const latest=useAppStore.getState().messagesByThread[threadId]??[];
          if(!latest.some(m=>m.id===saved.id))setThreadMessages(threadId,[...latest,{...saved,attachmentsJson}]);
        };
        await append('user',content,images.length?JSON.stringify({images}):null);
        if(!messages.length&&useAppStore.getState().threads.find(t=>t.id===threadId)?.title==='New Chat'){
          const title=content.trim().slice(0,52);
          await invokeCommand('db_rename_thread',{id:threadId,title}).then(()=>{
            setThreads(useAppStore.getState().threads.map(t=>t.id===threadId?{...t,title}:t));
          }).catch(()=>{});
        }
        const result=await createMedia({request:intent,asset,reference:images[0],signal:controller.signal,
          status:text=>{setMediaStatus(text);setInlineMediaProgress(null);}});
        await append('assistant',lane==='video'?'Video selesai.':'Ini hasil gambarnya.',JSON.stringify({kilnMediaId:result.id}));
      } catch(err) {
        setErrorMessage(controller.signal.aborted?'Pembuatan dihentikan.':String(err));
      } finally {
        inlineMediaJobRef.current=null;
        mediaController.current=null;
        setMediaStatus('');
        setInlineMediaJob(null);
        setInlineMediaProgress(null);
      }
      return;
    }

    const localEngine = 'local-navigation';
    const conversation = smallModel && !localClick && !images.length && !intent &&
      !(chatAgentMode && activeModel && /\b(buka(?:kan)?|klik|jalankan|buatkan file|cari di web|telusuri|simpan|edit file|open|run|click|search|unduh)\b/i.test(content));
    const chatModel=localClick?{id:localEngine,engine:localEngine,baseUrl:null}:activeModel;
    if(images.length && activeModel?.supportsVision===false){
      setErrorMessage('Pilih model Kiln yang mendukung gambar.');return;
    }
    if (!chatModel) {
      setErrorMessage('Select or load a local model in the top rail or Models tab first.');
      return;
    }

    let threadId: string;
    try {
      threadId = await ensureThread();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
      return;
    }

    const visibleContent = content;
    const optimisticUser: MessageRecord = {
      id: `pending-${Date.now()}`,
      threadId,
      role: 'user',
      content: visibleContent,
      thinking: null,
      attachmentsJson: images.length > 0 ? JSON.stringify({ images }) : null,
      toolCallsJson: null,
      tokensPerSec: null,
      createdAt: Date.now(),
    };
    const prevMessages = useAppStore.getState().messagesByThread[threadId] ?? [];
    setThreadMessages(threadId, [...prevMessages, optimisticUser]);

    if (!isTauriRuntime()) {
      setErrorMessage('Streaming local inference requires the Kiln desktop runtime.');
      return;
    }

    if (!conversation && chatAgentMode && images.length===0) {
      const title = Array.from(visibleContent.trim().replace(/\s+/g, ' '));
      setThreads(useAppStore.getState().threads.map(t => t.id === threadId ? {
        ...t, updatedAt: Date.now(),
        title: t.title === 'New Chat' && !prevMessages.length
          ? title.slice(0, 48).join('') + (title.length > 48 ? '...' : '') : t.title,
      } : t));
      const history = prevMessages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => ({ role: m.role, content: m.content }));

      try {
        const savedUser = await invokeCommand<MessageRecord>('db_add_message', {
          input: {
            threadId,
            role: 'user',
            content: visibleContent,
            thinking: null,
            attachmentsJson: images.length > 0 ? JSON.stringify({ images }) : null,
            toolCallsJson: null,
            tokensPerSec: null,
          },
        });
        if (savedUser?.id) {
          const latest = useAppStore.getState().messagesByThread[threadId] ?? [];
          setThreadMessages(
            threadId,
            latest.map((m) => (m.id === optimisticUser.id ? savedUser : m)),
          );
        }
      } catch {
        // Keep the optimistic user message if persistence failed.
      }

      const clientRunId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `run-${Date.now()}`;

      setAgentSteps([]);
      setAgentItems([]);
      setAgentThinking('');
      setAgentThinkDurationSec(null);
      setAgentContent('');
      agentThinkingRef.current = '';
      agentThinkStartRef.current = null;
      agentContentRef.current = '';
      toolFilePathByNameRef.current = {};
      activeAgentRunIdRef.current = clientRunId;
      activeAgentThreadIdRef.current = threadId;
      setActiveAgentRunId(clientRunId);

      const currentTelemetry = useAppStore.getState().telemetry;
      setTelemetry({ ...currentTelemetry, engineStatus: 'Generating' });

      try {
        await invokeCommand<string>('start_agent_run', {
          req: {
            runId: clientRunId,
            workspaceRoot: chatFolder,
            chatRun: true,
            target: chatTarget,
            readLabels:!!(chatTarget)?.readLabels,
            prompt: content,
            mode: 'agent',
            modelId: chatModel.id,
            engine: chatModel.engine,
            baseUrl: chatModel.baseUrl ?? null,
            history: history,
            webSearchEnabled: chatWebSearchEnabled,
            contextLength: chatContextLength,
          },
        });
      } catch (err) {
        activeAgentRunIdRef.current = null;
        setActiveAgentRunId(null);
        const latestTelemetry = useAppStore.getState().telemetry;
        setTelemetry({ ...latestTelemetry, engineStatus: 'Ready' });
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    resetStreamingBuffers();
    setStreamingThreadId(threadId);
    const currentTelemetry = useAppStore.getState().telemetry;
    setTelemetry({ ...currentTelemetry, engineStatus: 'Generating' });

    try {
      await invokeCommand<MessageRecord | null>('send_chat_message', {
        req: {
          threadId,
          content,
          modelId: chatModel.id,
          engine: chatModel.engine,
          baseUrl: chatModel.baseUrl ?? null,
          personaId: activePersonaId,
          images,
          contextLength: conversation ? 4096 : chatContextLength,
          thinkingEnabled: conversation ? false : chatThinkingEnabled,
          temperature: chatTemperature,
          topP: chatTopP,
        },
      });
    } catch (err) {
      setStreamingThreadId(null);
      resetStreamingBuffers();
      const latestTelemetry = useAppStore.getState().telemetry;
      setTelemetry({ ...latestTelemetry, engineStatus: 'Ready' });
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  };


  const handleStop = async () => {
    if (!isTauriRuntime()) return;
    if (inlineMediaJob) {
      mediaController.current?.abort();
      try {
        await invokeCommand<void>('studio_cancel_job');
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    if (activeAgentRunId) {
      try {
        await invokeCommand<boolean>('cancel_agent_run', { runId: activeAgentRunId });
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    if (!streamingThreadId) return;
    try {
      await invokeCommand<void>('stop_chat_stream', { threadId: streamingThreadId });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAttachDocumentPath = async (path: string) => {
    const threadId = await ensureThread();
    if (!isTauriRuntime()) {
      throw new Error('Indexing local documents requires the Kiln desktop runtime.');
    }
    const doc = await invokeCommand<DocumentRecord>('attach_document_to_thread', {
      threadId,
      path,
    });
    const currentDocs = useAppStore.getState().documentsByThread[threadId] ?? [];
    setThreadDocuments(threadId, [doc, ...currentDocs]);
  };

  const handleForkMessage = async (messageId: string) => {
    const targetMsg = messages.find((m) => m.id === messageId);
    const sourceThreadId = activeThreadId ?? targetMsg?.threadId ?? null;
    if (!sourceThreadId) return;

    setErrorMessage(null);
    setForkNotice(null);
    if (!isTauriRuntime()) {
      setErrorMessage('Forking conversations requires the Kiln desktop runtime.');
      return;
    }

    setForkingMessageId(messageId);
    try {
      const forked = await invokeCommand<ThreadRecord>('db_fork_thread_at_message', {
        threadId: sourceThreadId,
        messageId,
      });
      const [updatedThreads, forkedMessages] = await Promise.all([
        invokeCommand<ThreadRecord[]>('db_list_threads'),
        invokeCommand<MessageRecord[]>('db_list_messages', { threadId: forked.id }),
      ]);
      setThreads(Array.isArray(updatedThreads) ? updatedThreads : [forked, ...threads]);
      setThreadMessages(forked.id, Array.isArray(forkedMessages) ? forkedMessages : []);
      setActiveThreadId(forked.id);
      setForkNotice(`Forked into "${forked.title}".`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setForkingMessageId(null);
    }
  };

  const hasAgentActivity = activeAgentThreadIdRef.current === activeThreadId && (
    activeAgentRunId !== null ||
    agentSteps.length > 0 ||
    agentItems.length > 0 ||
    agentThinking.length > 0 ||
    agentContent.length > 0);

  const streamingMessage: MessageRecord | null =
    isStreamingActiveThread && !activeAgentRunId && (streamingThinking || streamingContent)
      ? {
          id: 'streaming-assistant',
          threadId: activeThreadId ?? 'streaming',
          role: 'assistant',
          content: streamingContent,
          thinking: streamingThinking || null,
          createdAt: Date.now(),
        }
      : null;

  return (
    <section
      id="panel-chat"
      role="tabpanel"
      aria-labelledby="tab-chat"
      data-testid="workspace-chat"
      className="flex h-full min-h-0 w-full overflow-hidden"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Antigravity-style compact top chat header bar */}
        <header
          className="flex h-11 shrink-0 items-center justify-between gap-3 border-b px-4"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <h2
              className="truncate text-xs font-semibold"
              style={{ color: 'var(--text-primary)' }}
              title={activeThreadTitle}
            >
              {activeThreadTitle}
            </h2>

            <ChatAccess target={chatTarget}
              key={activeThreadId ?? 'new'} folder={chatFolder} suggestion={activeWorkspace ?? ''}
              disabled={isStreamingActiveThread} onGrant={async (folder,target)=>{
                if (!folder&&!target) {setGrant(null); return;}
                const thread = await ensureThread();
                setGrant({thread,folder,target});
                setChatAgentMode(true);
              }}/>
            {activeWorkspace ? (
              <button
                type="button"
                data-testid="chat-workspace-pill"
                onClick={() => setActiveTab('code')}
                title={`Open ${activeWorkspace} in Code tab`}
                className="flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--accent-link)',
                }}
              >
                <svg
                  aria-hidden="true"
                  width="11"
                  height="11"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z" />
                </svg>
                <span className="max-w-[160px] truncate">
                  Workspace: {pathBasename(activeWorkspace)}
                </span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="chat-open-code-btn"
                onClick={() => setActiveTab('code')}
                className="flex shrink-0 items-center gap-1 rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                style={{
                  backgroundColor: 'transparent',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                <span>Open Code</span>
              </button>
            )}
          </div>

          <div ref={tokenMeterRef} className="relative shrink-0">
            <button
              type="button"
              data-testid="chat-token-meter"
              aria-expanded={tokenPopoverOpen}
              aria-haspopup="dialog"
              onClick={() => setTokenPopoverOpen((prev) => !prev)}
              className="flex items-center gap-2 rounded-full border px-2.5 py-1 transition-colors hover:bg-[var(--bg-surface-hover)]"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: tokenPopoverOpen ? 'var(--accent)' : 'var(--border-subtle)',
              }}
            >
              <span
                className="font-mono-telemetry text-[11px]"
                style={{ color: 'var(--text-secondary)' }}
              >
                {formatTokenCount(tokenMetrics.usedTokens)} /{' '}
                {formatTokenCount(tokenMetrics.limitTokens)} ·{' '}
                {formatTokenCount(tokenMetrics.remainingTokens)} left
              </span>
              <span
                aria-hidden="true"
                className="h-1.5 w-12 overflow-hidden rounded-full"
                style={{ backgroundColor: 'var(--bg-surface)' }}
              >
                <span
                  className="block h-full rounded-full transition-all"
                  style={{
                    width: `${tokenMetrics.pct}%`,
                    backgroundColor: tokenMetrics.barColor,
                  }}
                />
              </span>
            </button>

            {tokenPopoverOpen && (
              <div
                role="dialog"
                aria-label="Context token usage"
                className="absolute right-0 top-full z-30 mt-1.5 w-64 rounded-[var(--radius-md)] border p-3 text-xs"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                  boxShadow: 'var(--shadow-popover)',
                }}
              >
                <div className="mb-2 flex items-center justify-between">
                  <span
                    className="text-[11px] font-semibold tracking-wider uppercase"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    Context Window
                  </span>
                  <span
                    className="font-mono-telemetry text-[11px] font-semibold"
                    style={{ color: tokenMetrics.barColor }}
                  >
                    {tokenMetrics.pct}%
                  </span>
                </div>

                <div
                  className="mb-2.5 h-1.5 w-full overflow-hidden rounded-full"
                  style={{ backgroundColor: 'var(--bg-canvas)' }}
                >
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${tokenMetrics.pct}%`,
                      backgroundColor: tokenMetrics.barColor,
                    }}
                  />
                </div>

                <dl className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <dt style={{ color: 'var(--text-secondary)' }}>Prompt tokens</dt>
                    <dd
                      className="font-mono-telemetry font-medium"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {tokenMetrics.promptTokens.toLocaleString()}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between">
                    <dt style={{ color: 'var(--text-secondary)' }}>Completion tokens</dt>
                    <dd
                      className="font-mono-telemetry font-medium"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {tokenMetrics.completionTokens.toLocaleString()}
                    </dd>
                  </div>
                  <div
                    className="my-0.5 border-t"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  />
                  <div className="flex items-center justify-between">
                    <dt style={{ color: 'var(--text-secondary)' }}>Total used</dt>
                    <dd
                      className="font-mono-telemetry font-semibold"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {tokenMetrics.usedTokens.toLocaleString()}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between">
                    <dt style={{ color: 'var(--text-secondary)' }}>Remaining context</dt>
                    <dd
                      className="font-mono-telemetry font-medium"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {tokenMetrics.remainingTokens.toLocaleString()}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between">
                    <dt style={{ color: 'var(--text-secondary)' }}>Context limit</dt>
                    <dd
                      className="font-mono-telemetry font-medium"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {tokenMetrics.limitTokens.toLocaleString()}
                    </dd>
                  </div>
                </dl>

                {tokenMetrics.isEstimated && (
                  <p className="mt-2 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    Live character estimate until model reports exact token counts.
                  </p>
                )}
              </div>
            )}
          </div>
        </header>

        <div className="relative min-h-0 flex-1">
        <div ref={streamRef} className="stream h-full overflow-y-auto px-6 py-6"
          data-testid="chat-stream"
          onScroll={({ currentTarget: el }) => {
            const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 2;
            if (following.current !== atBottom) {
              following.current = atBottom;
              setReadingHistory(!atBottom);
            }
          }}>
          <div className="mx-auto flex w-full max-w-[740px] flex-col gap-6">
            {chatAgentMode && (
              <div
                role="status"
                data-testid="agent-mode-indicator"
                className="flex items-center justify-between rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs"
                style={{
                  backgroundColor: 'var(--accent-soft)',
                  borderColor: 'var(--accent)',
                  color: 'var(--accent-link)',
                }}
              >
                <span className="font-medium">
                  {chatTarget && <span className="break-all">Jendela: {chatTarget.title} · </span>}
                  {chatFolder ? 'Agen aktif · Folder baca: '+chatFolder : 'Agen aktif · Pilih Akses laptop untuk membaca atau mengedit berkas.'}
                </span>
              </div>
            )}

            {attachedDocs.length > 0 && (
              <div
                className="flex flex-wrap items-center gap-1.5 rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                <span className="font-medium">Indexed docs:</span>
                {attachedDocs.map((doc) => (
                  <span
                    key={doc.id}
                    className="font-mono-telemetry rounded border px-1.5 py-0.5 text-[11px]"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {doc.filename}
                  </span>
                ))}
              </div>
            )}

            {forkNotice && (
              <div
                role="status"
                className="rounded-[var(--radius-sm)] border px-3.5 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--diff-add-bg)',
                  borderColor: 'var(--status-ok)',
                  color: 'var(--diff-add-text)',
                }}
              >
                {forkNotice}
              </div>
            )}

            {errorMessage && (
              <div
                role="alert"
                className="rounded-[var(--radius-sm)] border px-3.5 py-2.5 text-xs"
                style={{
                  backgroundColor: 'var(--diff-del-bg)',
                  borderColor: 'var(--status-err)',
                  color: 'var(--diff-del-text)',
                }}
              >
                {errorMessage}
              </div>
            )}

            {loadingMessages ? (
              <div
                className="rounded-[var(--radius-md)] border p-6 text-center text-sm"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                Loading conversation...
              </div>
            ) : messages.length === 0 &&
              !streamingMessage &&
              !hasAgentActivity &&

              !inlineMediaJob ? (
              <div
                data-testid="chat-empty-state"
                className="mx-auto my-10 flex w-full max-w-[560px] flex-col items-center gap-4 text-center"
              >
                <img
                  src="/prism.svg"
                  alt="Kiln"
                  width={40}
                  height={40}
                  className="h-10 w-10 rounded-[var(--radius-sm)] object-contain"
                />
                <h1 className="font-semibold">Mau buat <em>apa?</em></h1>
                <div className="shortcuts">
                  <button
                    type="button"
                    onClick={() => {
                      setChatAgentMode(true);
                      prefillComposer('Inspect my workspace and help me edit ');
                    }}
                    data-quick-card="code"
                  >
                    <b><PrismIcon name="code" /></b>
                    <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                      Edit kode
                    </span>
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      Workspace agent
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => prefillComposer('Buatkan gambar ')}
                    data-quick-card="image"
                  >
                    <b><PrismIcon name="image" /></b>
                    <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                      Buat gambar
                    </span>
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      Dari deskripsi
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => prefillComposer('Buatkan video ')}
                    data-quick-card="video"
                  >
                    <b><PrismIcon name="video" /></b>
                    <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                      Buat video
                    </span>
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      Dari ide
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setChatAgentMode(true);
                      setChatWebSearchEnabled(true);
                      prefillComposer('Research on the web: ');
                    }}
                    data-quick-card="web"
                  >
                    <b><PrismIcon name="web" /></b>
                    <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                      Riset
                    </span>
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      Cari di web
                    </span>
                  </button>
                </div>

                {!activeModel && (
                  <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Gambar dan video bisa dibuat langsung. Untuk percakapan biasa, pilih model lokal.
                  </p>
                )}
              </div>
            ) : (
              <>
                {messages.map((msg) => {
                  const media=mediaFor(msg,mediaAssets);
                  return <Fragment key={msg.id}>
                    <MessageBubble message={msg} showThinking={chatThinkingEnabled}
                      onOpenArtifact={(artifact) => setActiveArtifact(artifact)}
                      onFork={(id) => void handleForkMessage(id)} forkDisabled={forkingMessageId !== null}/>
                    {media&&<div className="chat-creation" data-testid={'chat-inline-media-'+media.lane}>
                      {media.mimeType.startsWith('video/')?
                        <video controls preload="metadata" src={resolveMediaAssetSrc(media.outputPath)}/>:
                        <button type="button" className="chat-enlarge" title="Perbesar gambar" onClick={()=>setLargeImage(media.outputPath)}>
                          <img src={resolveMediaAssetSrc(media.outputPath)} alt={media.prompt} onLoad={followLatest}/>
                        </button>}
                      <div className="creative-actions">
                        <button type="button" className="creative-primary" title="Buka di Studio" onClick={()=>{
                          useAppStore.setState({selectedMediaId:media.id,studioGalleryFilter:'all'});
                          handleOpenInStudio(media.mimeType.startsWith('video/')?'video':'image');
                        }}>{media.mimeType.startsWith('video/')?'Buka di Studio':'Buat video →'}</button>
                        <button type="button" onClick={()=>void handleOpenOutputsFolder()}>Buka folder</button>
                      </div>
                    </div>}
                  </Fragment>;
                })}
                {largeImage&&<dialog ref={el=>{if(el&&!el.open)el.showModal();}} className="creative-zoom" onClose={()=>setLargeImage('')} onClick={()=>setLargeImage('')}>
                  <img src={resolveMediaAssetSrc(largeImage)} alt="Pratinjau penuh"/><button>Tutup ×</button>
                </dialog>}
                {streamingMessage && (
                  <MessageBubble
                    message={streamingMessage}
                    isStreaming
                    showThinking={chatThinkingEnabled}
                    onOpenArtifact={(artifact) => setActiveArtifact(artifact)}
                  />
                )}
                {inlineMediaJob && inlineMediaJob.threadId===activeThreadId && (() => {
                  const pct =
                    inlineMediaProgress && inlineMediaProgress.maxSteps > 0
                      ? Math.min(
                          100,
                          Math.round(
                            (inlineMediaProgress.step / inlineMediaProgress.maxSteps) * 100,
                          ),
                        )
                      : 0;
                  return (
                    <div
                      role="status"
                      data-testid="chat-inline-media-progress"
                      className="flex flex-col gap-2 rounded-[var(--radius-md)] border p-3.5"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--accent)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                          {mediaStatus}
                        </span>
                        <span
                          className="font-mono-telemetry text-[11px]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {inlineMediaProgress && inlineMediaProgress.maxSteps > 0
                            ? `Step ${inlineMediaProgress.step}/${inlineMediaProgress.maxSteps} (${pct}%)`
                            : 'Queued'}
                        </span>
                      </div>
                      <div
                        className="h-1.5 w-full overflow-hidden rounded-full"
                        style={{ backgroundColor: 'var(--bg-canvas)' }}
                      >
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${Math.max(6, pct)}%`,
                            backgroundColor: 'var(--accent)',
                          }}
                        />
                      </div>
                      <p className="truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {inlineMediaJob.prompt}
                      </p>
                    </div>
                  );
                })()}

                {hasAgentActivity && (
                  <section
                    data-testid="chat-agent-activity"
                    aria-label="Agent activity"
                    className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-3.5"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor:
                        activeAgentRunId !== null ? 'var(--accent)' : 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className={`h-2 w-2 rounded-full ${
                            activeAgentRunId !== null ? 'animate-pulse' : ''
                          }`}
                          style={{
                            backgroundColor:
                              activeAgentRunId !== null ? 'var(--accent)' : 'var(--status-ok)',
                          }}
                        />
                        <span
                          className="text-xs font-semibold"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {activeAgentRunId !== null ? 'Agent working...' : 'Agent steps'}
                        </span>
                      </div>

                      {agentSteps.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {agentSteps.map((step) => (
                            <span
                              key={step.id}
                              className="font-mono-telemetry rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[10px]"
                              style={{
                                backgroundColor: 'var(--bg-canvas)',
                                borderColor: 'var(--border-subtle)',
                                color:
                                  step.status === 'error'
                                    ? 'var(--status-err)'
                                    : step.status === 'done'
                                      ? 'var(--status-ok)'
                                      : 'var(--text-secondary)',
                              }}
                            >
                              {step.title}:{' '}
                              {step.status === 'in_progress'
                                ? 'Running'
                                : step.status === 'done'
                                  ? 'Done'
                                  : step.status === 'error'
                                    ? 'Error'
                                    : 'Pending'}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {chatThinkingEnabled && agentThinking && (
                      <details
                        className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <summary className="flex cursor-pointer items-center justify-between gap-2 font-medium">
                          <span>Thought</span>
                          <span
                            className="font-mono-telemetry text-[10px]"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {activeAgentRunId !== null && !agentContent
                              ? 'Thinking...'
                              : agentThinkDurationSec !== null
                                ? `${agentThinkDurationSec}s`
                                : 'Done'}
                          </span>
                        </summary>
                        <pre className="mt-1.5 whitespace-pre-wrap font-sans text-xs leading-relaxed">
                          {agentThinking}
                        </pre>
                      </details>
                    )}

                    {agentItems.map((item) => {
                      if (item.kind === 'permission' && item.permission) {
                        const status = Object.hasOwn(resolvedPermissions,item.permission.requestId)
                          ? resolvedPermissions[item.permission.requestId] : 'pending';
                        return (
                          <div key={item.id} className="min-w-0 space-y-2">
                          {status==='pending' && item.permission.proposed!=null && (
                            <details open className="rounded-lg border p-3 text-xs" style={{borderColor:'var(--border-subtle)'}}>
                              <summary className="cursor-pointer break-all">Tinjau perubahan · {item.permission.filePath}</summary>
                              {item.permission.original && <>
                                <p className="mt-3 font-semibold">Sebelumnya</p>
                                <pre className="max-h-40 overflow-auto whitespace-pre-wrap">{item.permission.original}</pre>
                              </>}
                              <p className="mt-3 font-semibold">Isi yang akan disimpan</p>
                              <pre data-testid="chat-proposed" className="max-h-64 overflow-auto whitespace-pre-wrap">{item.permission.proposed}</pre>
                            </details>
                          )}
                          {item.permission.toolName==='computer_action' && <pre data-testid="chat-action" className="whitespace-pre-wrap break-all rounded-lg border p-3 text-xs">{item.permission.description}</pre>}
                          {status==='pending' && item.permission.toolName==='run_command' && (
                            <p className="break-all text-xs">Folder awal: {chatFolder}. Perintah ini bisa menjangkau berkas lain di laptop.</p>
                          )}
                          <PermissionCard
                            request={item.permission}
                            status={status}
                            onApproveAll={handleApproveAgentPermission}
                            onReject={handleRejectAgentPermission}
                          />
                          </div>
                        );
                      }

                      const label = formatToolLabel(item.toolName);
                      return (
                        <div key={item.id} className="flex flex-col gap-2">
                          <div
                            className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor: 'var(--border-subtle)',
                            }}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2">
                                <span
                                  aria-hidden="true"
                                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                                  style={{
                                    backgroundColor: item.ok
                                      ? 'var(--status-ok)'
                                      : 'var(--status-err)',
                                  }}
                                />
                                <span
                                  className="text-xs font-medium"
                                  style={{ color: 'var(--text-primary)' }}
                                  title={item.toolName}
                                >
                                  {label}
                                </span>
                                {item.filePath && (
                                  <button
                                    type="button"
                                    data-testid="agent-open-in-code"
                                    onClick={() => void handleOpenFileInCode(item.filePath!)}
                                    className="font-mono-telemetry flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                                    style={{
                                      backgroundColor: 'var(--bg-surface)',
                                      borderColor: 'var(--border-subtle)',
                                      color: 'var(--accent-link)',
                                    }}
                                  >
                                    <span className="max-w-[180px] truncate">{item.filePath}</span>
                                    <span>· Open in Code</span>
                                  </button>
                                )}
                              </div>
                              <span
                                className="font-mono-telemetry text-[10px] font-medium"
                                style={{
                                  color: item.ok ? 'var(--status-ok)' : 'var(--status-err)',
                                }}
                              >
                                {item.ok ? 'Done' : 'Error'}
                              </span>
                            </div>

                            {item.output && (
                              <details className="mt-1">
                                <summary
                                  className="cursor-pointer text-[11px]"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  View output
                                </summary>
                                <pre
                                  className="font-mono-telemetry mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-words text-[11px]"
                                  style={{ color: 'var(--text-secondary)' }}
                                >
                                  {item.output}
                                </pre>
                              </details>
                            )}
                          </div>

                          {item.mediaOutput && (
                            <div
                              className="flex flex-col gap-2 overflow-hidden rounded-[var(--radius-sm)] border p-2"
                              style={{
                                backgroundColor: 'var(--bg-canvas)',
                                borderColor: 'var(--border-subtle)',
                              }}
                            >
                              {item.mediaOutput.kind === 'video' ? (
                                <video
                                  controls
                                  src={resolveMediaAssetSrc(item.mediaOutput.path)}
                                  className="max-h-72 w-full rounded-[var(--radius-sm)] object-contain"
                                />
                              ) : (
                                <img
                                  src={resolveMediaAssetSrc(item.mediaOutput.path)}
                                  alt="Generated studio output"
                                  className="max-h-72 w-full rounded-[var(--radius-sm)] object-contain"
                                />
                              )}
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleOpenInStudio(item.mediaOutput!.kind)}
                                  className="rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                                  style={{
                                    backgroundColor: 'var(--bg-surface)',
                                    borderColor: 'var(--border-subtle)',
                                    color: 'var(--accent-link)',
                                  }}
                                >
                                  Open in Studio
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleOpenOutputsFolder()}
                                  className="rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                                  style={{
                                    backgroundColor: 'var(--bg-surface)',
                                    borderColor: 'var(--border-subtle)',
                                    color: 'var(--text-secondary)',
                                  }}
                                >
                                  Open Folder
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {agentContent && (
                      <div
                        className="whitespace-pre-wrap break-words text-sm leading-relaxed"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {agentContent}
                      </div>
                    )}
                  </section>
                )}
              </>
            )}
          </div>
        </div>
        {readingHistory && (
          <button type="button" onClick={jumpToLatest}
            className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border px-4 py-2 text-xs shadow-lg"
            style={{background:'var(--bg-surface)',color:'var(--text-primary)',borderColor:'var(--border-subtle)'}}>
            ↓ Pesan terbaru
          </button>
        )}
        </div>

        <div className="dock shrink-0 px-6 pb-4 pt-2">
          <div className="mx-auto w-full max-w-[740px]">
            <div>
            <MultimodalComposer
              activeModel={activeModel}
              isStreaming={isStreamingActiveThread}
              messages={messages}
              threadTitle={activeThreadTitle}
              draftRequest={composerDraft}
              onSend={handleSend}
              onStop={handleStop}
              onAttachDocumentPath={handleAttachDocumentPath}
            />
            </div>
          </div>
        </div>
      </div>

      {activeArtifact && (
        <ArtifactPane
          artifact={activeArtifact}
          onClose={() => setActiveArtifact(null)}
        />
      )}
    </section>
  );
}
