import {myModels,useMyTags} from '../../lib/modelCollection';
import {creativeIntent} from '../studio/creativeIntent';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';
import { invokeCommand, isTauriRuntime } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import { PrismIcon } from '../PrismIcon';
import type {
  ActiveModelInfo,
  ApiModelOption,
  DetectedEngine,
  MemoryRecord,
  MessageRecord,
} from '../../types/kiln';

const CONTEXT_LENGTH_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 4096, label: 'ctx 4K' },
  { value: 8192, label: 'ctx 8K' },
  { value: 16384, label: 'ctx 16K' },
  { value: 32768, label: 'ctx 32K' },
  { value: 65536, label: 'ctx 64K' },
  { value: 131072, label: 'ctx 128K' },
  { value: 262144, label: 'ctx 256K' },
];

type ComposerPopover =
  | 'agentHelp'
  | 'memory'
  | 'persona'
  | 'sampling'
  | 'model'
  | 'slash'
  | null;

const SLASH_COMMANDS: ReadonlyArray<{
  command: string;
  label: string;
  description: string;
}> = [
  {
    command: '/image',
    label: '/image',
    description: 'Generate a local image inline in chat',
  },
  {
    command: '/video',
    label: '/video',
    description: 'Generate a local video clip inline in chat',
  },
  {
    command: '/agent',
    label: '/agent',
    description: 'Enable Agent mode for workspace and web tools',
  },
];

interface BrowserSpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly 0?: { readonly transcript?: string };
}

interface BrowserSpeechRecognitionEvent {
  readonly resultIndex: number;
  readonly results: {
    readonly length: number;
    readonly [index: number]: BrowserSpeechRecognitionResult;
  };
}

interface BrowserSpeechRecognitionErrorEvent {
  readonly error?: string;
}

interface BrowserSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: BrowserSpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => BrowserSpeechRecognition;

export type WindowWithSpeech = Window & {
  SpeechRecognition?: SpeechRecognitionCtor;
  webkitSpeechRecognition?: SpeechRecognitionCtor;
};


function buildMarkdownExport(title: string, messages: MessageRecord[]): string {
  const lines: string[] = [`# ${title}`, ''];
  for (const msg of messages) {
    const speaker = msg.role === 'user' ? 'User' : msg.role === 'assistant' ? 'Assistant' : msg.role;
    lines.push(`## ${speaker}`, '', msg.content.trim(), '');
  }
  return lines.join('\n');
}

function slugifyFilename(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'kiln-chat';
}

interface MultimodalComposerProps {
  activeModel: ActiveModelInfo | null;
  isStreaming: boolean;
  disabled?: boolean;
  messages?: MessageRecord[];
  threadTitle?: string;
  draftRequest?: { text: string; nonce: number } | null;
  onSend: (content: string, images: string[]) => Promise<void> | void;
  onStop: () => Promise<void> | void;
  onAttachDocumentPath: (path: string) => Promise<void>;
}

export function MultimodalComposer({
  activeModel,
  isStreaming,
  disabled = false,
  messages = [],
  threadTitle = 'kiln-chat',
  draftRequest = null,
  onSend,
  onStop,
  onAttachDocumentPath,
}: MultimodalComposerProps) {
  const chatAgentMode = useAppStore((s) => s.chatAgentMode);
  const setChatAgentMode = useAppStore((s) => s.setChatAgentMode);
  const chatMemoryEnabled = useAppStore((s) => s.chatMemoryEnabled);
  const setChatMemoryEnabled = useAppStore((s) => s.setChatMemoryEnabled);
  const chatContextLength = useAppStore((s) => s.chatContextLength);
  const setChatContextLength = useAppStore((s) => s.setChatContextLength);
  const chatThinkingEnabled = useAppStore((s) => s.chatThinkingEnabled);
  const setChatThinkingEnabled = useAppStore((s) => s.setChatThinkingEnabled);
  const chatTemperature = useAppStore((s) => s.chatTemperature);
  const setChatTemperature = useAppStore((s) => s.setChatTemperature);
  const chatTopP = useAppStore((s) => s.chatTopP);
  const setChatTopP = useAppStore((s) => s.setChatTopP);
  const chatWebSearchEnabled = useAppStore((s) => s.chatWebSearchEnabled);
  const setChatWebSearchEnabled = useAppStore((s) => s.setChatWebSearchEnabled);
  const personas = useAppStore((s) => s.personas);
  const activePersonaId = useAppStore((s) => s.activePersonaId);
  const setActivePersonaId = useAppStore((s) => s.setActivePersonaId);
  const activeThreadId = useAppStore((s) => s.activeThreadId);
  const localModels = useAppStore((s) => s.localModels);

  const setApiModels = useAppStore((s) => s.setApiModels);
  const engines = useAppStore((s) => s.engines);
  const setEngines = useAppStore((s) => s.setEngines);
  const setActiveModel = useAppStore((s) => s.setActiveModel);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const setSettingsCategory = useAppStore((s) => s.setSettingsCategory);
  const setAgentSubSection = useAppStore((s) => s.setAgentSubSection);

  const [input, setInput] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [showDocInput, setShowDocInput] = useState(false);
  const [docPath, setDocPath] = useState('');
  const [attachingDoc, setAttachingDoc] = useState(false);
  const [composerNotice, setComposerNotice] = useState<string | null>(null);
  const [openPopover, setOpenPopover] = useState<ComposerPopover>(null);
  const [memories, setMemories] = useState<MemoryRecord[]>([]);
  const [loadingModelId, setLoadingModelId] = useState<string | null>(null);
  const [modelLoadError, setModelLoadError] = useState<string | null>(null);
  const [isListening, setIsListening] = useState(false);

  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composerRootRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);

  const shortcut = useAppStore((s) => s.chatShortcut);
  useEffect(() => {
    if (!shortcut) return;
    useAppStore.setState({ chatShortcut: null });
    setComposerNotice(null);
    setShowDocInput(shortcut === 'documents');
    if (shortcut === 'documents') {
      setOpenPopover(null);
    } else {
      setOpenPopover(shortcut);
    }
  }, [shortcut]);

  useEffect(() => {
    if (!draftRequest) return;
    setInput(draftRequest.text);
    setComposerNotice(null);
    window.setTimeout(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(draftRequest.text.length, draftRequest.text.length);
      }
    }, 0);
  }, [draftRequest]);

  const lacksVision = activeModel?.supportsVision===false;

  const selectableModels = myModels(localModels,engines,useMyTags());

  // Close active popover on outside click or Escape key.
  useEffect(() => {
    if (!openPopover) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (composerRootRef.current && target && !composerRootRef.current.contains(target)) {
        setOpenPopover(null);
      }
    };
    const handleKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenPopover(null);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKey);
    };
  }, [openPopover]);

  // Refresh saved memories when opening the Memory popover in Tauri.
  useEffect(() => {
    if (openPopover !== 'memory' || !isTauriRuntime()) return;
    let cancelled = false;
    void invokeCommand<MemoryRecord[]>('db_list_memories')
      .then((list) => {
        if (!cancelled && Array.isArray(list)) {
          setMemories(list);
        }
      })
      .catch(() => {
        // Keep existing list if query fails.
      });
    return () => {
      cancelled = true;
    };
  }, [openPopover]);

  // Refresh configured API models when opening the Model popover in Tauri.
  useEffect(() => {
    if (openPopover !== 'model' || !isTauriRuntime()) return;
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
  }, [openPopover, setApiModels]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
      recognitionRef.current = null;
    };
  }, []);

  const togglePopover = (popover: Exclude<ComposerPopover, null>) => {
    setOpenPopover((prev) => (prev === popover ? null : popover));
  };

  const applySlashCommand = (command: string) => {
    setOpenPopover(null);
    setComposerNotice(null);
    if (command === '/agent') {
      setChatAgentMode(true);
      setInput((prev) => (prev.trim().startsWith('/') ? '' : prev));
    } else {
      const next = `${command} `;
      setInput(next);
      window.setTimeout(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(next.length, next.length);
        }
      }, 0);
      return;
    }
    window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 0);
  };

  const slashQuery =
    input.startsWith('/') && !/\s/.test(input) ? input.toLowerCase() : null;
  const matchingSlashCommands = useMemo(() => {
    if (slashQuery === null) return [];
    return SLASH_COMMANDS.filter((item) => item.command.startsWith(slashQuery));
  }, [slashQuery]);

  const handleSubmit = async () => {
    if (isStreaming || disabled) return;
    const trimmed = input.trim();
    if (!trimmed && images.length === 0) return;

    if(images.length>1&&creativeIntent(trimmed,'image')){setComposerNotice('Pilih satu gambar acuan untuk membuat media.');return;}
    if(lacksVision && images.length && !creativeIntent(trimmed,'image')){setComposerNotice('Pilih model vision untuk bertanya tentang gambar ini.');return;}
    const payloadImages = images;
    setInput('');
    setImages([]);
    setComposerNotice(null);
    await onSend(trimmed, payloadImages);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void handleSubmit();
    }
  };

  const handleImageSelect = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;
    setComposerNotice(null);

    Array.from(files).forEach((file) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setImages((prev) => [...prev, reader.result as string]);
        }
      };
      reader.readAsDataURL(file);
    });
    event.target.value = '';
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = event.clipboardData?.items;
    if (!items || items.length === 0) return;

    const imageFiles: File[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          imageFiles.push(file);
        }
      }
    }

    if (imageFiles.length === 0) return;

    event.preventDefault();
    setComposerNotice(null);
    imageFiles.forEach((file) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setImages((prev) => [...prev, reader.result as string]);
        }
      };
      reader.readAsDataURL(file);
    });
  };

  const handleAttachDoc = async () => {
    const trimmed = docPath.trim();
    if (!trimmed) {
      setComposerNotice('Enter a local file path to index into this thread.');
      return;
    }
    setAttachingDoc(true);
    setComposerNotice(null);
    try {
      await onAttachDocumentPath(trimmed);
      setDocPath('');
      setShowDocInput(false);
    } catch (err) {
      setComposerNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setAttachingDoc(false);
    }
  };

  const handleSelectPersona = async (personaId: string) => {
    setActivePersonaId(personaId);
    setOpenPopover(null);
    if (activeThreadId && isTauriRuntime()) {
      try {
        await invokeCommand<void>('db_update_thread_persona', {
          id: activeThreadId,
          personaId,
        });
      } catch {
        // Keep selected persona active for next message even if thread update fails.
      }
    }
  };

  const handleSelectModel = async (item: ActiveModelInfo) => {
    setModelLoadError(null);
    if (item.engine === 'kilnEngine' && !item.baseUrl) {
      if (!isTauriRuntime()) {
        setModelLoadError('Kiln Engine requires the desktop runtime to load local GGUF models.');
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
        setOpenPopover(null);
      } catch (err) {
        setModelLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingModelId(null);
      }
      return;
    }

    setActiveModel(item);
    setOpenPopover(null);
  };

  const handleExportChat = () => {
    setOpenPopover(null);
    if (messages.length === 0) {
      setComposerNotice('No messages to export in this conversation yet.');
      return;
    }
    setComposerNotice(null);
    const markdown = buildMarkdownExport(threadTitle, messages);
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${slugifyFilename(threadTitle)}.md`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  const handleToggleDictation = () => {
    setComposerNotice(null);
    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
      return;
    }

    const speechWindow = window as WindowWithSpeech;
    const SpeechCtor = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!SpeechCtor) {
      setComposerNotice('Voice dictation is unavailable in this browser runtime.');
      return;
    }

    try {
      const recognition = new SpeechCtor();
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.lang = navigator.language || 'en-US';
      recognition.onresult = (event) => {
        let finalChunk = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          if (result?.isFinal && result[0]?.transcript) {
            finalChunk += result[0].transcript;
          }
        }
        const cleaned = finalChunk.trim();
        if (cleaned) {
          setInput((prev) => (prev.trim() ? `${prev.trimEnd()} ${cleaned}` : cleaned));
        }
      };
      recognition.onerror = (event) => {
        setIsListening(false);
        recognitionRef.current = null;
        setComposerNotice(
          event.error
            ? `Microphone dictation error: ${event.error}.`
            : 'Microphone dictation failed. Check microphone permissions.',
        );
      };
      recognition.onend = () => {
        setIsListening(false);
        recognitionRef.current = null;
      };
      recognitionRef.current = recognition;
      setIsListening(true);
      recognition.start();
    } catch (err) {
      setIsListening(false);
      recognitionRef.current = null;
      setComposerNotice(
        err instanceof Error ? err.message : 'Unable to start microphone dictation.',
      );
    }
  };

  const enabledMemoryCount = memories.filter((m) => m.enabled).length;

  return (
    <div ref={composerRootRef} className="flex flex-col gap-1.5">
      {/* Top utility bar above the rounded input box */}
      <div className="flex items-center justify-between gap-2 px-0.5">
        <div className="relative flex items-center gap-1.5">
          <button
            type="button"
            aria-pressed={chatAgentMode}
            onClick={() => setChatAgentMode(!chatAgentMode)}
            className="flex items-center gap-1.5 rounded-[var(--radius-sm)] border px-2 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{
              backgroundColor: chatAgentMode ? 'var(--accent-soft)' : 'var(--bg-surface)',
              borderColor: chatAgentMode ? 'var(--accent)' : 'var(--border-subtle)',
              color: chatAgentMode ? 'var(--accent-link)' : 'var(--text-secondary)',
            }}
          >
            <svg
              aria-hidden="true"
              width="13"
              height="13"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="2.5" y="4" width="11" height="8.5" rx="2" />
              <line x1="8" y1="1.75" x2="8" y2="4" />
              <circle cx="6" cy="8.25" r="0.9" fill="currentColor" stroke="none" />
              <circle cx="10" cy="8.25" r="0.9" fill="currentColor" stroke="none" />
            </svg>
            <span>Agent</span>
          </button>

          <button
            type="button"
            aria-label="About Agent mode"
            aria-expanded={openPopover === 'agentHelp'}
            aria-haspopup="dialog"
            title="About Agent mode"
            onClick={() => togglePopover('agentHelp')}
            className="flex h-6 w-6 items-center justify-center rounded-full border text-[11px] font-semibold transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{
              backgroundColor:
                openPopover === 'agentHelp' ? 'var(--accent-soft)' : 'var(--bg-surface)',
              borderColor:
                openPopover === 'agentHelp' ? 'var(--accent)' : 'var(--border-subtle)',
              color: openPopover === 'agentHelp' ? 'var(--accent-link)' : 'var(--text-muted)',
            }}
          >
            ?
          </button>

          {openPopover === 'agentHelp' && (
            <div
              role="dialog"
              aria-label="About Agent mode"
              className="absolute bottom-full left-0 z-30 mb-2 w-72 rounded-[var(--radius-md)] border p-3 text-xs leading-relaxed"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
                boxShadow: 'var(--shadow-popover)',
                color: 'var(--text-secondary)',
              }}
            >
              Agent mode lets the model use local tools (files, terminal, web search, MCP, and
              Computer Control when enabled) with your approval.
            </div>
          )}
        </div>

        <div className="flex items-center gap-1">
          <select
            aria-label="Context length"
            value={chatContextLength}
            onChange={(e) => {
              const nextCtx = Number(e.target.value);
              setChatContextLength(nextCtx);
              if (isTauriRuntime()) {
                void invokeCommand('db_set_setting', {
                  key: 'kiln_engine_ctx_size',
                  value: String(nextCtx),
                }).catch(() => {});
              }
            }}
            className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            {CONTEXT_LENGTH_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <div className="relative">
            <button
              type="button"
              aria-label="Memory"
              title="Toggle Agent Memory"
              aria-expanded={openPopover === 'memory'}
              aria-haspopup="dialog"
              onClick={() => togglePopover('memory')}
              className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] transition-colors hover:bg-[var(--bg-surface-hover)]"
              style={{
                backgroundColor:
                  openPopover === 'memory' ? 'var(--accent-soft)' : 'transparent',
                color:
                  openPopover === 'memory' || chatMemoryEnabled
                    ? 'var(--accent-link)'
                    : 'var(--text-secondary)',
              }}
            >
              <svg
                aria-hidden="true"
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M6 2.5a2.5 2.5 0 0 0-2.4 3.2A2.5 2.5 0 0 0 3.5 10a2.5 2.5 0 0 0 2.5 3.5h2V2.5H6Z" />
                <path d="M10 2.5a2.5 2.5 0 0 1 2.4 3.2A2.5 2.5 0 0 1 12.5 10a2.5 2.5 0 0 1-2.5 3.5H8V2.5h2Z" />
              </svg>
            </button>

            {openPopover === 'memory' && (
              <div
                role="dialog"
                aria-label="Agent memory"
                className="absolute right-0 bottom-full z-30 mb-2 w-64 rounded-[var(--radius-md)] border p-3"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                  boxShadow: 'var(--shadow-popover)',
                }}
              >
                <div
                  className="mb-2 flex items-center justify-between border-b pb-2"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <span className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
                    Agent Memory
                  </span>
                  <button
                    type="button"
                    aria-pressed={chatMemoryEnabled}
                    onClick={() => setChatMemoryEnabled(!chatMemoryEnabled)}
                    className="rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium transition-colors"
                    style={{
                      backgroundColor: chatMemoryEnabled ? 'var(--accent)' : 'var(--bg-canvas)',
                      borderColor: chatMemoryEnabled ? 'var(--accent)' : 'var(--border-subtle)',
                      color: chatMemoryEnabled ? 'var(--accent-fg)' : 'var(--text-secondary)',
                    }}
                  >
                    {chatMemoryEnabled ? 'On' : 'Off'}
                  </button>
                </div>
                <p className="mb-2.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {memories.length > 0
                    ? `${enabledMemoryCount} active of ${memories.length} saved memories.`
                    : 'Saved local memories help personalize answers across threads.'}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setOpenPopover(null);
                    setAgentSubSection('memory');
                    setSettingsCategory('agent');
                    setActiveTab('settings');
                  }}
                  className="w-full rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-left text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--accent-link)',
                  }}
                >
                  Open Memory Settings
                </button>
              </div>
            )}
          </div>

          <div className="relative">
            <button
              type="button"
              aria-label="Persona"
              title="Choose persona"
              aria-expanded={openPopover === 'persona'}
              aria-haspopup="menu"
              onClick={() => togglePopover('persona')}
              className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] transition-colors hover:bg-[var(--bg-surface-hover)]"
              style={{
                backgroundColor:
                  openPopover === 'persona' ? 'var(--accent-soft)' : 'transparent',
                color:
                  openPopover === 'persona' ? 'var(--accent-link)' : 'var(--text-secondary)',
              }}
            >
              <svg
                aria-hidden="true"
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M8 2a6 6 0 1 0 0 12h1a1.5 1.5 0 0 0 0-3h-.5a1.5 1.5 0 0 1 0-3H11a3 3 0 0 0 3-3 3 3 0 0 0-6-3Z" />
                <circle cx="5.2" cy="6.2" r="0.7" fill="currentColor" stroke="none" />
                <circle cx="7.8" cy="4.8" r="0.7" fill="currentColor" stroke="none" />
                <circle cx="4.8" cy="9.2" r="0.7" fill="currentColor" stroke="none" />
              </svg>
            </button>

            {openPopover === 'persona' && (
              <div
                role="menu"
                aria-label="Choose persona"
                className="absolute right-0 bottom-full z-30 mb-2 w-60 rounded-[var(--radius-md)] border p-2"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                  boxShadow: 'var(--shadow-popover)',
                }}
              >
                <div className="mb-1.5 px-1 text-[10px] font-semibold tracking-wider uppercase" style={{ color: 'var(--text-muted)' }}>
                  Persona
                </div>
                {personas.length === 0 ? (
                  <p className="px-1.5 py-1.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Default personas load with the local database.
                  </p>
                ) : (
                  <div className="mb-2 flex max-h-44 flex-col gap-1 overflow-y-auto">
                    {personas.map((persona) => {
                      const selected = activePersonaId === persona.id;
                      return (
                        <button
                          key={persona.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={selected}
                          onClick={() => void handleSelectPersona(persona.id)}
                          className="flex flex-col rounded-[var(--radius-sm)] border px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-surface-hover)]"
                          style={{
                            backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                            borderColor: selected ? 'var(--accent)' : 'var(--border-subtle)',
                          }}
                        >
                          <span
                            className="text-xs font-medium"
                            style={{
                              color: selected ? 'var(--accent-link)' : 'var(--text-primary)',
                            }}
                          >
                            {persona.name}
                          </span>
                          {persona.description && (
                            <span
                              className="truncate text-[11px]"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {persona.description}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenPopover(null);
                    setAgentSubSection('personas');
                    setSettingsCategory('agent');
                    setActiveTab('settings');
                  }}
                  className="w-full rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-left text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--accent-link)',
                  }}
                >
                  Manage Personas
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            aria-label="Remote phone access"
            title="Remote phone access"
            onClick={() => {
              setOpenPopover(null);
              setSettingsCategory('remote');
              setActiveTab('settings');
            }}
            className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <svg
              aria-hidden="true"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="4.5" y="1.75" width="7" height="12.5" rx="1.5" />
              <line x1="7.25" y1="12" x2="8.75" y2="12" />
            </svg>
          </button>

          <button
            type="button"
            aria-label="Export chat"
            title="Export current chat as Markdown"
            onClick={handleExportChat}
            className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <svg
              aria-hidden="true"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M8 2.5v7.5" />
              <path d="M5 7.5 8 10.5 11 7.5" />
              <path d="M2.5 11.5v1.5a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1.5" />
            </svg>
          </button>
        </div>
      </div>

      {/* Rounded input container */}
      <div
        className="rounded-[var(--radius-md)] border px-3 pt-2.5 pb-2"
        style={{
          backgroundColor: 'var(--bg-input)',
          borderColor: 'var(--border-strong)',
          boxShadow: 'var(--shadow-popover)',
        }}
      >
        {lacksVision && images.length > 0 && !creativeIntent(input,"image") && (
          <div
            role="alert"
            className="mb-2 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--accent-link)',
            }}
          >
            Selected model ({activeModel?.name}) does not support vision input. Switch to a vision
            model in Models to send images.
          </div>
        )}

        {composerNotice && (
          <div
            role="alert"
            className="mb-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-xs"
            style={{
              backgroundColor: 'var(--diff-del-bg)',
              color: 'var(--diff-del-text)',
            }}
          >
            {composerNotice}
          </div>
        )}

        {images.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {images.map((src, idx) => (
              <div key={`pending-img-${idx}`} className="relative">
                <img
                  src={src}
                  alt={`Selected image ${idx + 1}`}
                  className="h-14 w-14 rounded-[var(--radius-sm)] border object-cover"
                  style={{ borderColor: 'var(--border-subtle)' }}
                />
                <button
                  type="button"
                  aria-label={`Remove image ${idx + 1}`}
                  onClick={() => setImages((prev) => prev.filter((_, i) => i !== idx))}
                  className="absolute -top-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full border text-[10px] font-semibold"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                  }}
                >
                  x
                </button>
              </div>
            ))}
          </div>
        )}

        {showDocInput && (
          <div className="mb-2 flex items-center gap-2">
            <input
              type="text"
              value={docPath}
              onChange={(e) => setDocPath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleAttachDoc();
                } else if (e.key === 'Escape') {
                  setShowDocInput(false);
                }
              }}
              aria-label="Local document file path"
              placeholder="Path to local PDF, Markdown, or code file"
              className="font-mono-telemetry min-w-0 flex-1 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <button
              type="button"
              disabled={attachingDoc}
              onClick={() => void handleAttachDoc()}
              className="rounded-[var(--radius-sm)] px-2.5 py-1.5 text-xs font-medium"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-fg)',
              }}
            >
              {attachingDoc ? 'Indexing...' : 'Index Doc'}
            </button>
          </div>
        )}

        {matchingSlashCommands.length > 0 && (
          <div
            role="menu"
            aria-label="Slash commands"
            className="mb-2 flex flex-col gap-0.5 rounded-[var(--radius-sm)] border p-1"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            {matchingSlashCommands.map((item) => (
              <button
                key={item.command}
                type="button"
                role="menuitem"
                onClick={() => applySlashCommand(item.command)}
                className="flex items-center justify-between gap-3 rounded-[var(--radius-sm)] px-2 py-1 text-left text-xs transition-colors hover:bg-[var(--bg-surface-hover)]"
              >
                <span
                  className="font-mono-telemetry font-semibold"
                  style={{ color: 'var(--accent-link)' }}
                >
                  {item.label}
                </span>
                <span className="truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {item.description}
                </span>
              </button>
            ))}
          </div>
        )}

        <textarea
          ref={textareaRef}
          rows={2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          disabled={disabled}
          aria-label="Message prompt"
          placeholder="Tanya apa saja, buat gambar, atau video…"
          className="w-full resize-none border-0 bg-transparent text-sm leading-relaxed outline-none"
          style={{ color: 'var(--text-primary)' }}
        />

        {/* Bottom toolbar inside the input container */}
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1">
            <input
              ref={imageInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={handleImageSelect}
            />

            <button
              type="button"
              aria-label="Attach image"
              title="Attach image"
              onClick={() => imageInputRef.current?.click()}
              className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] transition-colors hover:bg-[var(--bg-surface-hover)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              <svg
                aria-hidden="true"
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M11.5 4.75 6.1 10.15a1.75 1.75 0 1 0 2.47 2.47l5.4-5.4a3.25 3.25 0 0 0-4.6-4.6L3.65 8.35a4.75 4.75 0 0 0 6.72 6.72l4.13-4.13" />
              </svg>
            </button>

            <button
              type="button"
              aria-label="Voice dictation"
              title="Voice dictation"
              aria-pressed={isListening}
              onClick={handleToggleDictation}
              className={`flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] transition-colors hover:bg-[var(--bg-surface-hover)] ${
                isListening ? 'animate-pulse' : ''
              }`}
              style={{
                backgroundColor: isListening ? 'var(--diff-del-bg)' : 'transparent',
                color: isListening ? 'var(--status-err)' : 'var(--text-secondary)',
              }}
            >
              <svg
                aria-hidden="true"
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="5.5" y="2" width="5" height="8" rx="2.5" />
                <path d="M3.5 7.5a4.5 4.5 0 0 0 9 0" />
                <line x1="8" y1="12" x2="8" y2="14.5" />
              </svg>
            </button>

            <div className="relative">
              <button
                type="button"
                aria-label="Media quick actions"
                title="Buat gambar, atau video"
                aria-expanded={openPopover === 'slash'}
                aria-haspopup="menu"
                onClick={() => togglePopover('slash')}
                className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] transition-colors hover:bg-[var(--bg-surface-hover)]"
                style={{
                  backgroundColor:
                    openPopover === 'slash' ? 'var(--accent-soft)' : 'transparent',
                  color:
                    openPopover === 'slash' ? 'var(--accent-link)' : 'var(--text-secondary)',
                }}
              >
                <svg
                  aria-hidden="true"
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M8 1.75 9.5 6.5 14.25 8 9.5 9.5 8 14.25 6.5 9.5 1.75 8 6.5 6.5 8 1.75Z" />
                </svg>
              </button>

              {openPopover === 'slash' && (
                <div
                  role="menu"
                  aria-label="Media and slash actions"
                  className="absolute bottom-full left-0 z-30 mb-2 w-60 rounded-[var(--radius-md)] border p-1.5"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                    boxShadow: 'var(--shadow-popover)',
                  }}
                >
                  <div
                    className="mb-1 px-2 py-0.5 text-[10px] font-semibold tracking-wider uppercase"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    Quick Create
                  </div>
                  {SLASH_COMMANDS.map((item) => (
                    <button
                      key={item.command}
                      type="button"
                      role="menuitem"
                      onClick={() => applySlashCommand(item.command)}
                      className="flex w-full flex-col rounded-[var(--radius-sm)] px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-surface-hover)]"
                    >
                      <span
                        className="font-mono-telemetry text-xs font-semibold"
                        style={{ color: 'var(--accent-link)' }}
                      >
                        {item.label}
                      </span>
                      <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {item.description}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              aria-pressed={chatThinkingEnabled}
              onClick={() => setChatThinkingEnabled(!chatThinkingEnabled)}
              className="flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
              style={{
                backgroundColor: chatThinkingEnabled ? 'var(--accent-soft)' : 'transparent',
                color: chatThinkingEnabled ? 'var(--accent-link)' : 'var(--text-secondary)',
              }}
            >
              <svg
                aria-hidden="true"
                width="13"
                height="13"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M8 2a4.25 4.25 0 0 0-2.5 7.68V11.5h5V9.68A4.25 4.25 0 0 0 8 2Z" />
                <line x1="6" y1="13.5" x2="10" y2="13.5" />
              </svg>
              <span>Think</span>
            </button>

            <button
              type="button"
              aria-expanded={showDocInput}
              onClick={() => {
                setComposerNotice(null);
                setShowDocInput((prev) => !prev);
              }}
              className="flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
              style={{
                backgroundColor: showDocInput ? 'var(--accent-soft)' : 'transparent',
                color: showDocInput ? 'var(--accent-link)' : 'var(--text-secondary)',
              }}
            >
              <svg
                aria-hidden="true"
                width="13"
                height="13"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M4 2.25h5.25L12.5 5.5v8.25a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1V3.25a1 1 0 0 1 1-1Z" />
                <path d="M9.25 2.25V5.5h3.25" />
              </svg>
              <span>Docs</span>
            </button>

            <button type="button" aria-label="Pencarian web" title="Pencarian web"
              aria-pressed={chatWebSearchEnabled} onClick={() => setChatWebSearchEnabled(!chatWebSearchEnabled)}
              className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs hover:bg-[var(--bg-surface-hover)]"
              style={{ color: chatWebSearchEnabled ? 'var(--accent-link)' : 'var(--text-secondary)' }}>
              <PrismIcon name="web" />Web
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <div className="relative">
              <button
                type="button"
                aria-expanded={openPopover === 'sampling'}
                aria-haspopup="dialog"
                onClick={() => togglePopover('sampling')}
                className="font-mono-telemetry rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                style={{
                  backgroundColor:
                    openPopover === 'sampling' ? 'var(--accent-soft)' : 'transparent',
                  color:
                    openPopover === 'sampling' ? 'var(--accent-link)' : 'var(--text-muted)',
                }}
              >
                Sampling: {chatTemperature.toFixed(2)}
              </button>

              {openPopover === 'sampling' && (
                <div
                  role="dialog"
                  aria-label="Sampling settings"
                  className="absolute bottom-full left-0 z-30 mb-2 w-60 rounded-[var(--radius-md)] border p-3"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                    boxShadow: 'var(--shadow-popover)',
                  }}
                >
                  <div className="mb-2.5 flex items-center justify-between">
                    <span
                      className="text-[11px] font-semibold tracking-wider uppercase"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Sampling
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setChatTemperature(0.7);
                        setChatTopP(0.9);
                      }}
                      className="text-[11px] font-medium hover:underline"
                      style={{ color: 'var(--accent-link)' }}
                    >
                      Reset
                    </button>
                  </div>

                  <div className="flex flex-col gap-3">
                    <label className="flex flex-col gap-1 text-xs">
                      <span className="flex items-center justify-between">
                        <span style={{ color: 'var(--text-secondary)' }}>Temperature</span>
                        <span
                          className="font-mono-telemetry text-[11px]"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {chatTemperature.toFixed(2)}
                        </span>
                      </span>
                      <input
                        type="range"
                        aria-label="Temperature"
                        min={0}
                        max={2}
                        step={0.05}
                        value={chatTemperature}
                        onChange={(e) => setChatTemperature(Number(e.target.value))}
                        className="w-full accent-[var(--accent)]"
                      />
                    </label>

                    <label className="flex flex-col gap-1 text-xs">
                      <span className="flex items-center justify-between">
                        <span style={{ color: 'var(--text-secondary)' }}>Top P</span>
                        <span
                          className="font-mono-telemetry text-[11px]"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {chatTopP.toFixed(2)}
                        </span>
                      </span>
                      <input
                        type="range"
                        aria-label="Top P"
                        min={0.1}
                        max={1}
                        step={0.05}
                        value={chatTopP}
                        onChange={(e) => setChatTopP(Number(e.target.value))}
                        className="w-full accent-[var(--accent)]"
                      />
                    </label>
                  </div>
                </div>
              )}
            </div>

            <div className="relative">
              <button
                type="button"
                aria-label="Select model"
                aria-haspopup="menu"
                aria-expanded={openPopover === 'model'}
                title="Select active local model"
                onClick={() => togglePopover('model')}
                className="flex items-center gap-1.5 rounded-[var(--radius-sm)] border px-2 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor:
                    openPopover === 'model' ? 'var(--accent)' : 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{
                    backgroundColor: activeModel ? 'var(--status-ok)' : 'var(--text-muted)',
                  }}
                />
                <span className="max-w-[130px] truncate">
                  {activeModel ? activeModel.name : 'Select model'}
                </span>
                <svg
                  aria-hidden="true"
                  width="10"
                  height="10"
                  viewBox="0 0 12 12"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <path d="M3 4.75 6 7.75 9 4.75" />
                </svg>
              </button>

              {openPopover === 'model' && (
                <div
                  role="menu"
                  aria-label="Composer models"
                  className="absolute right-0 bottom-full z-30 mb-2 w-60 rounded-[var(--radius-md)] border p-1.5"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                    boxShadow: 'var(--shadow-popover)',
                  }}
                >
                  {modelLoadError && (
                    <p
                      role="alert"
                      className="mb-1 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[11px]"
                      style={{
                        backgroundColor: 'var(--diff-del-bg)',
                        color: 'var(--diff-del-text)',
                      }}
                    >
                      {modelLoadError}
                    </p>
                  )}
                  {selectableModels.length === 0 ? (
                    <p className="px-2.5 py-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                      Belum ada model di My Models. Buka Manage Models untuk menambahkan model.
                    </p>
                  ) : (
                    <div className="max-h-56 overflow-y-auto">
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
                                  color: item.local
                                    ? 'var(--text-secondary)'
                                    : 'var(--accent-link)',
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
                      setOpenPopover(null);
                      setActiveTab('models');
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
                      setOpenPopover(null);
                      setSettingsCategory('general');
                      setActiveTab('settings');
                    }}
                    className="w-full rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Configure API Keys
                  </button>
                </div>
              )}
            </div>

            {isStreaming ? (
              <button
                type="button"
                aria-label="Stop generation"
                title="Stop generation"
                onClick={() => void onStop()}
                className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] border transition-colors"
                style={{
                  backgroundColor: 'var(--diff-del-bg)',
                  borderColor: 'var(--status-err)',
                  color: 'var(--diff-del-text)',
                }}
              >
                <svg
                  aria-hidden="true"
                  width="11"
                  height="11"
                  viewBox="0 0 12 12"
                  fill="currentColor"
                >
                  <rect x="2" y="2" width="8" height="8" rx="1.5" />
                </svg>
              </button>
            ) : (
              <button
                type="button"
                id="btn-chat-send" aria-label="Send message"
                title="Send message"
                disabled={disabled || (!input.trim() && images.length === 0)}
                onClick={() => void handleSubmit()}
                className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] transition-opacity disabled:opacity-45"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                <svg
                  aria-hidden="true"
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M14 2 7.2 8.8" />
                  <path d="M14 2 9.6 14 7.2 8.8 2 6.4 14 2Z" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
