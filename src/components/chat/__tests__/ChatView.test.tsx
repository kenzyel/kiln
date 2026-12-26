import {includeTag} from '../../../lib/modelCollection';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, act, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { ChatView } from '../ChatView';
import { ContextualSidebar } from '../../shell/ContextualSidebar';
import { useAppStore } from '../../../store/useAppStore';
import * as ipc from '../../../lib/ipc';
import type { AgentEvent, ChatDeltaEvent, MessageRecord } from '../../../types/kiln';

let capturedDeltaHandler: ((payload: ChatDeltaEvent) => void) | null = null;
let capturedAgentHandler: ((payload: AgentEvent) => void) | null = null;

vi.mock('../../../lib/ipc', () => ({
  isTauriRuntime: vi.fn(() => false),
  invokeCommand: vi.fn(),
  listenEvent: vi.fn((eventName: string, handler: (payload: unknown) => void) => {
    if (eventName === 'chat-delta') {
      capturedDeltaHandler = handler as (payload: ChatDeltaEvent) => void;
    } else if (eventName === 'agent-event') {
      capturedAgentHandler = handler as (payload: AgentEvent) => void;
    }
    return Promise.resolve(() => {
      if (capturedDeltaHandler === handler) {
        capturedDeltaHandler = null;
      }
      if (capturedAgentHandler === handler) {
        capturedAgentHandler = null;
      }
    });
  }),
}));

const SAMPLE_MESSAGES: MessageRecord[] = [
  {
    id: 'msg-1',
    threadId: 'thread-1',
    role: 'user',
    content: 'Write a hello world function in Rust.',
    thinking: null,
    attachmentsJson: null,
    toolCallsJson: null,
    tokensPerSec: null,
    createdAt: 1000,
  },
  {
    id: 'msg-2',
    threadId: 'thread-1',
    role: 'assistant',
    content: 'Here is a minimal Rust example:\n\n```rust\nfn main() {\n    println!("Hello, Kiln!");\n}\n```',
    thinking: 'First, check standard Rust entry point syntax and keep the example minimal.',
    attachmentsJson: null,
    toolCallsJson: null,
    tokensPerSec: 38.4,
    createdAt: 2000,
  },
];

describe('ChatView', () => {
  beforeEach(() => {
    cleanup();
    vi.mocked(ipc.isTauriRuntime).mockReturnValue(false);
    vi.mocked(ipc.invokeCommand).mockReset();
    useAppStore.setState({
      activeTab: 'chat',
      sidebarOpen: true,
      settingsCategory: 'general',
      settingsSection: 'general',
      activeModel: null,
      activeThreadId: 'thread-1',
      activeArtifact: null,
      activeWorkspace: null,
      openFiles: [],
      activeFilePath: null,
      threads: [],
      messagesByThread: {},
      documentsByThread: {},
      threadTokenUsage: {},
      studioGenerations: [],
      chatContextLength: 32768,
      chatThinkingEnabled: true,
      chatTemperature: 0.7,
      chatTopP: 0.9,
      chatWebSearchEnabled: false,
      chatAgentMode: false,
      chatMemoryEnabled: true,
      personas: [],
      activePersonaId: null,
      localModels: [],
      engines: [],
    });
  });

  it('renders_empty_state_when_no_messages_exist_in_thread', () => {
    render(<ChatView initialMessages={[]} />);

    expect(screen.getByTestId('chat-empty-state')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /mau buat apa/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /storyboard/i })).not.toBeInTheDocument();
    for (const name of [/edit kode/i, /buat gambar/i, /buat video/i, /riset/i]) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
  });

  it('keeps the reading position during generation and resumes following on demand', () => {
    render(<ChatView initialMessages={SAMPLE_MESSAGES} />);
    const el = screen.getByTestId('chat-stream');
    let height = 1200;
    Object.defineProperties(el, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => height },
    });
    el.scrollTop = 780;
    fireEvent.scroll(el);
    height = 1500;
    act(() => useAppStore.setState({
      streamingThreadId: 'thread-1', streamingContent: 'Jawaban baru', streamingThinking: 'Berpikir',
    }));
    expect(el.scrollTop).toBe(780);
    fireEvent.click(screen.getByRole('button', { name: /pesan terbaru/i }));
    expect(el.scrollTop).toBe(1500);
    height = 1800;
    act(() => useAppStore.setState({streamingContent: 'Jawaban baru lagi'}));
    expect(el.scrollTop).toBe(1800);
    el.scrollTop = 400;
    fireEvent.scroll(el);
    act(() => useAppStore.setState({streamingThreadId: null, streamingContent: '', streamingThinking: ''}));
    expect(el.scrollTop).toBe(400);
    el.scrollTop = 1400;
    fireEvent.scroll(el);
    expect(screen.queryByRole('button', { name: /pesan terbaru/i })).toBeNull();
  });

  it('renders_folded_thinking_disclosure_that_expands_on_click', async () => {
    const user = userEvent.setup();
    render(<ChatView initialMessages={SAMPLE_MESSAGES} />);

    const toggleBtn = screen.getByRole('button', { name: /thinking/i });
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    expect(
      screen.queryByText(/check standard rust entry point syntax/i),
    ).not.toBeInTheDocument();

    await user.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    expect(
      screen.getByText(/check standard rust entry point syntax/i),
    ).toBeInTheDocument();
  });

  it('opens_and_closes_right_artifact_pane_for_fenced_code_block', async () => {
    const user = userEvent.setup();
    render(<ChatView initialMessages={SAMPLE_MESSAGES} />);

    expect(screen.queryByTestId('artifact-pane')).not.toBeInTheDocument();

    const openBtn = screen.getByRole('button', { name: /open in artifact/i });
    await user.click(openBtn);

    const pane = screen.getByTestId('artifact-pane');
    expect(pane).toBeInTheDocument();
    expect(pane).toHaveTextContent('println!("Hello, Kiln!");');

    const closeBtn = screen.getByRole('button', { name: /close artifact/i });
    await user.click(closeBtn);

    expect(screen.queryByTestId('artifact-pane')).not.toBeInTheDocument();
  });

  it('ignores_cross_thread_deltas_and_resets_engine_status_on_zero_token_done', () => {
    useAppStore.setState({
      activeThreadId: 'thread-1',
      streamingThreadId: 'thread-1',
      streamingThinking: '',
      streamingContent: '',
      telemetry: {
        engineStatus: 'Generating',
        gpuName: 'Test GPU',
        vramUsedMb: 0,
        vramTotalMb: 0,
        tokensPerSec: null,
        offlineMode: true,
      },
    });

    render(<ChatView initialMessages={[]} />);
    expect(capturedDeltaHandler).not.toBeNull();

    act(() => {
      capturedDeltaHandler?.({
        threadId: 'thread-other',
        thinkingDelta: 'leaked',
        contentDelta: 'wrong thread text',
        tokensPerSec: 99,
        done: false,
        error: null,
      });
    });

    expect(useAppStore.getState().streamingContent).toBe('');
    expect(useAppStore.getState().streamingThreadId).toBe('thread-1');

    act(() => {
      capturedDeltaHandler?.({
        threadId: 'thread-1',
        thinkingDelta: '',
        contentDelta: '',
        tokensPerSec: null,
        done: true,
        error: null,
      });
    });

    expect(useAppStore.getState().streamingThreadId).toBeNull();
    expect(useAppStore.getState().telemetry.engineStatus).toBe('Ready');
  });

  it('forks_conversation_from_message_and_switches_to_forked_thread', async () => {
    const user = userEvent.setup();
    vi.mocked(ipc.isTauriRuntime).mockReturnValue(true);

    const forkedThread = {
      id: 'thread-fork-1',
      title: 'Rust Notes (Fork)',
      mode: 'chat',
      createdAt: 3000,
      updatedAt: 3000,
    };

    const invokeMock = vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd, args) => {
      if (cmd === 'db_list_threads') {
        return [forkedThread];
      }
      if (cmd === 'db_list_personas') {
        return [];
      }
      if (cmd === 'list_thread_documents') {
        return [];
      }
      if (cmd === 'db_fork_thread_at_message') {
        return forkedThread;
      }
      if (cmd === 'db_list_messages') {
        if (args?.threadId === 'thread-fork-1') {
          return [SAMPLE_MESSAGES[0]];
        }
        return SAMPLE_MESSAGES;
      }
      return null;
    });

    useAppStore.setState({
      activeThreadId: 'thread-1',
      messagesByThread: { 'thread-1': SAMPLE_MESSAGES },
    });

    render(<ChatView />);

    const forkButtons = await screen.findAllByRole('button', {
      name: /fork conversation from this message/i,
    });
    expect(forkButtons.length).toBe(2);

    await user.click(forkButtons[0]);

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('db_fork_thread_at_message', {
        threadId: 'thread-1',
        messageId: 'msg-1',
      });
    });

    await waitFor(() => {
      expect(useAppStore.getState().activeThreadId).toBe('thread-fork-1');
    });

    expect(await screen.findByText(/Forked into "Rust Notes \(Fork\)"\./i)).toBeInTheDocument();
  });

  it('updates_minimalist_composer_controls_and_popovers', async () => {
    const user = userEvent.setup();
    useAppStore.setState({
      personas: [
        {
          id: 'persona-coder',
          name: 'Code Reviewer',
          description: 'Strict local reviewer',
          systemPrompt: 'Review carefully.',
          createdAt: 1000,
        },
      ],
      engines: [
        {
          kind: 'ollama',
          name: 'Ollama',
          baseUrl: 'http://127.0.0.1:11434',
          status: 'running',
          models: ['qwen2.5-coder:7b'],
        },
      ],
    });

    render(<ChatView initialMessages={SAMPLE_MESSAGES} />);

    // Agent mode toggle + ? help popover
    const agentBtn = screen.getByRole('button', { name: /^agent$/i });
    expect(agentBtn).toHaveAttribute('aria-pressed', 'false');
    await user.click(agentBtn);
    expect(agentBtn).toHaveAttribute('aria-pressed', 'true');
    expect(useAppStore.getState().chatAgentMode).toBe(true);
    expect(screen.getByTestId('agent-mode-indicator')).toBeInTheDocument();

    const agentHelpBtn = screen.getByRole('button', { name: /about agent mode/i });
    await user.click(agentHelpBtn);
    expect(
      screen.getByText(/Agent mode lets the model use local tools/i),
    ).toBeInTheDocument();

    // Context length selector: 32K -> 128K
    const ctxSelect = screen.getByLabelText(/context length/i) as HTMLSelectElement;
    expect(ctxSelect.value).toBe('32768');
    await user.selectOptions(ctxSelect, '131072');
    expect(useAppStore.getState().chatContextLength).toBe(131072);

    // Memory icon button opens popover and toggles memory
    const memoryBtn = screen.getByRole('button', { name: /^memory$/i });
    await user.click(memoryBtn);
    const memoryDialog = screen.getByRole('dialog', { name: /agent memory/i });
    expect(memoryDialog).toBeInTheDocument();
    const memoryToggle = screen.getByRole('button', { name: /^on$/i });
    await user.click(memoryToggle);
    expect(useAppStore.getState().chatMemoryEnabled).toBe(false);

    // Persona icon button switches persona inline
    const personaBtn = screen.getByRole('button', { name: /^persona$/i });
    await user.click(personaBtn);
    const personaItem = screen.getByRole('menuitemradio', { name: /code reviewer/i });
    await user.click(personaItem);
    expect(useAppStore.getState().activePersonaId).toBe('persona-coder');

    // Think toggle button toggles aria-pressed and hides thinking disclosure
    const thinkBtn = screen.getByRole('button', { name: /^think$/i });
    expect(thinkBtn).toHaveAttribute('aria-pressed', 'true');
    await user.click(thinkBtn);
    expect(thinkBtn).toHaveAttribute('aria-pressed', 'false');
    expect(useAppStore.getState().chatThinkingEnabled).toBe(false);
    expect(screen.queryByRole('button', { name: /thinking/i })).not.toBeInTheDocument();

    // Docs button toggles local document path input
    const docsBtn = screen.getByRole('button', { name: /^docs$/i });
    expect(docsBtn).toHaveAttribute('aria-expanded', 'false');
    await user.click(docsBtn);
    expect(docsBtn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText(/local document file path/i)).toBeInTheDocument();

    // Sampling popover updates temperature
    const samplingBtn = screen.getByRole('button', { name: /sampling: 0\.70/i });
    await user.click(samplingBtn);
    const tempSlider = screen.getByLabelText(/temperature/i) as HTMLInputElement;
    fireEvent.change(tempSlider, { target: { value: '1.25' } });
    expect(useAppStore.getState().chatTemperature).toBe(1.25);
    expect(screen.getByRole('button', { name: /sampling: 1\.25/i })).toBeInTheDocument();

    // Inline model selector switches active model
    const modelBtn = screen.getByRole('button', { name: /select model/i });
    await user.click(modelBtn);
    expect(screen.queryByRole('menuitem',{name:/qwen2/})).toBeNull();
    act(()=>includeTag('qwen2.5-coder:7b',true));
    const modelOption = screen.getByRole('menuitem', { name: /qwen2\.5-coder:7b/i });
    await user.click(modelOption);
    expect(useAppStore.getState().activeModel?.id).toBe('qwen2.5-coder:7b');
    act(()=>includeTag('qwen2.5-coder:7b',false));

    // Compact icon buttons for image attach, dictation, export, send
    expect(screen.getByRole('button', { name: /attach image/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /voice dictation/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /export chat/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send message/i })).toBeInTheDocument();

    expect(screen.queryByRole('button', { name: /plugins/i })).not.toBeInTheDocument();
    const webSearchToggle = screen.getByRole('button', { name: 'Pencarian web' });
    expect(webSearchToggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(webSearchToggle);
    expect(useAppStore.getState().chatWebSearchEnabled).toBe(true);
  });

  it('composer_remote_icon_navigates_to_remote_settings_and_sidebar_omits_redundant_controls', async () => {
    const user = userEvent.setup();
    render(
      <>
        <ContextualSidebar />
        <ChatView initialMessages={[]} />
      </>,
    );

    // Redundant sidebar switch and sidebar personas list are removed
    expect(
      screen.queryByRole('group', { name: /quick workspace switch/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /chat personas/i })).not.toBeInTheDocument();

    // Export chat on empty thread shows notice
    await user.click(screen.getByRole('button', { name: /export chat/i }));
    expect(
      screen.getByText(/no messages to export in this conversation yet/i),
    ).toBeInTheDocument();

    // Remote phone access icon navigates to Settings -> Voice & Remote
    await user.click(screen.getByRole('button', { name: /remote phone access/i }));
    expect(useAppStore.getState().activeTab).toBe('settings');
    expect(useAppStore.getState().settingsCategory).toBe('remote');
  });

  it('pastes_clipboard_image_via_ctrl_v_and_renders_preview', async () => {
    render(<ChatView initialMessages={[]} />);

    const textarea = screen.getByLabelText(/message prompt/i);
    const pngFile = new File([new Uint8Array([137, 80, 78, 71])], 'clipboard.png', {
      type: 'image/png',
    });

    fireEvent.paste(textarea, {
      clipboardData: {
        items: [
          {
            kind: 'file',
            type: 'image/png',
            getAsFile: () => pngFile,
          },
        ],
      },
    });

    const preview = await screen.findByAltText(/selected image 1/i);
    expect(preview).toBeInTheDocument();
    expect(preview.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
  });

  it('routes icon sequences locally without a model and waits for review', async () => {
    const user = userEvent.setup();
    vi.mocked(ipc.isTauriRuntime).mockReturnValue(true);
    const target = { handle: 37, pid: 81, title: 'Test canvas', exe: 'canvas.exe', width: 900, height: 488 };
    const invoke = vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd) => {
      if (cmd === 'chat_windows') return [target];
      return cmd.startsWith('db_list_') || cmd === 'list_thread_documents' ? [] : null;
    });
    render(<ChatView />);
    const dialog = document.querySelector('dialog[aria-label="Izin akses laptop"]') as HTMLDialogElement;
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
    await user.click(screen.getByRole('button', { name: 'Akses laptop' }));
    const option = await screen.findByRole('option', { name: /Test canvas/ });
    await user.selectOptions(option.closest('select')!, option);
    await user.click(screen.getByLabelText(/Izinkan baca teks dan ikon/));
    await user.click(screen.getByRole('button', { name: 'Izinkan jendela' }));
    const prompt = 'Klik ikon cari lalu klik tombol Buat Gambar';
    await user.type(screen.getByLabelText(/message prompt/i), prompt);
    await user.click(screen.getByRole('button', { name: /send message/i }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('start_agent_run', {
      req: expect.objectContaining({
        prompt, engine: 'local-navigation', readLabels: true, chatRun: true, workspaceRoot: '',
        target: { ...target, readLabels: true },
      }),
    }));
    const args = invoke.mock.calls.find(([cmd]) => cmd === 'start_agent_run')![1] as { req: { runId: string } };
    act(() => capturedAgentHandler?.({
      kind: 'permissionRequest', runId: args.req.runId, requestId: 'icon-review', toolName: 'computer_action',
      description: 'Test canvas · ikon cari · (431,116)', arguments: { kind: 'clickLabel', label: 'ikon cari' },
      filePath: null, original: null, proposed: null, hunks: null,
    }));
    expect(await screen.findByTestId('chat-action')).toHaveTextContent('Test canvas · ikon cari');
    expect(invoke.mock.calls.some(([cmd]) => cmd === 'resolve_permission')).toBe(false);
  });

  it('routes halo to real local inference instead of generating a canned answer', async () => {
    const user=userEvent.setup();
    vi.mocked(ipc.isTauriRuntime).mockReturnValue(true);
    const invoke=vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd,args)=>{
      if(cmd==='db_add_message'){
        const input=(args as {input: {role:string}}).input;
        return {...input,id:crypto.randomUUID(),createdAt:Date.now()};
      }
      if(cmd==='start_agent_run') return 'test-run';
      return [];
    });
    useAppStore.setState({activeThreadId:'thread-1',chatAgentMode:true,
      activeModel:{id:'smol',name:'SmolLM2-135M-Instruct',engine:'kilnEngine',local:true}});
    render(<ChatView/>);
    const box=screen.getByLabelText(/message prompt/i);
    await user.type(box,'halo{Enter}');
    await waitFor(()=>expect(invoke).toHaveBeenCalledWith('send_chat_message',expect.objectContaining({req:expect.objectContaining({content:'halo',modelId:'smol',engine:'kilnEngine'})}))); 
    expect(invoke.mock.calls.some(([cmd])=>cmd==='start_agent_run')).toBe(false);
    act(()=>useAppStore.setState({streamingThreadId:null}));
  });

  it('runs_start_agent_run_when_chat_agent_mode_is_enabled_and_renders_open_url_permission_card', async () => {
    const user = userEvent.setup();
    vi.mocked(ipc.isTauriRuntime).mockReturnValue(true);

    let startedRunId = '';
    const invokeMock = vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd, args) => {
      if (cmd === 'db_list_threads' || cmd === 'db_list_personas' || cmd === 'list_thread_documents') {
        return [];
      }
      if (cmd === 'db_list_messages') {
        return [];
      }
      if (cmd === 'db_add_message') {
        const input = (args as { input: Record<string, unknown> }).input;
        return {
          id: `saved-${Date.now()}`,
          threadId: String(input.threadId),
          role: String(input.role),
          content: String(input.content),
          thinking: null,
          attachmentsJson: null,
          toolCallsJson: null,
          tokensPerSec: null,
          createdAt: Date.now(),
        };
      }
      if (cmd === 'start_agent_run') {
        const req = (args as { req: { runId: string } }).req;
        startedRunId = req.runId;
        return startedRunId;
      }
      if (cmd === 'resolve_permission') {
        return null;
      }
      return null;
    });

    useAppStore.setState({
      activeThreadId: 'thread-1',
      chatAgentMode: true,
      chatWebSearchEnabled: true,
      activeWorkspace: null,
      resolvedPermissions: {},
      activeModel: {
        id: 'qwen3:8b',
        name: 'Qwen3 8B',
        engine: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        local: true,
        supportsVision: false,
      },
    });

    render(<ChatView />);

    const textarea = screen.getByLabelText(/message prompt/i);
    await user.type(textarea, 'Tolong buka youtube.com');
    await user.click(screen.getByRole('button', { name: /send message/i }));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(
        'start_agent_run',
        expect.objectContaining({
          req: expect.objectContaining({
            workspaceRoot: '',
            prompt: 'Tolong buka youtube.com',
            mode: 'agent',
            modelId: 'qwen3:8b',
            engine: 'ollama',
            webSearchEnabled: true,
          }),
        }),
      );
    });

    expect(invokeMock).not.toHaveBeenCalledWith('send_chat_message', expect.anything());
    expect(capturedAgentHandler).not.toBeNull();

    act(() => {
      capturedAgentHandler?.({
        kind: 'permissionRequest',
        runId: startedRunId,
        requestId: 'req-open-1',
        toolName: 'open_url',
        description: 'Open URL in default browser: https://youtube.com',
        arguments: { url: 'https://youtube.com' },
        filePath: null,
        original: null,
        proposed: null,
        hunks: null,
      });
    });

    const card = await screen.findByTestId('permission-card-req-open-1');
    expect(card).toBeInTheDocument();
    expect(card).toHaveTextContent('open_url');
    expect(card).toHaveTextContent('https://youtube.com');

    await user.click(screen.getByRole('button', { name: /^approve$/i }));
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('resolve_permission', {
        requestId: 'req-open-1',
        decision: { kind: 'approveAll' },
      });
    });
  });

  it('renders_live_token_meter_with_used_and_remaining_and_opens_breakdown_popover', async () => {
    const user = userEvent.setup();
    useAppStore.setState({
      activeThreadId: 'thread-1',
      chatContextLength: 32768,
      threadTokenUsage: {
        'thread-1': {
          promptTokens: 1000,
          completionTokens: 400,
          totalTokens: 1400,
        },
      },
    });

    render(<ChatView initialMessages={SAMPLE_MESSAGES} />);

    const meter = screen.getByTestId('chat-token-meter');
    expect(meter).toBeInTheDocument();
    expect(meter).toHaveTextContent('1.4K / 32K');
    expect(meter).toHaveTextContent('31.4K left');

    await user.click(meter);

    const popover = screen.getByRole('dialog', { name: /context token usage/i });
    expect(popover).toBeInTheDocument();
    expect(popover).toHaveTextContent('Prompt tokens');
    expect(popover).toHaveTextContent('1,000');
    expect(popover).toHaveTextContent('Completion tokens');
    expect(popover).toHaveTextContent('400');
    expect(popover).toHaveTextContent('Total used');
    expect(popover).toHaveTextContent('1,400');
    expect(popover).toHaveTextContent('Remaining context');
    expect(popover).toHaveTextContent('31,368');
    expect(popover).toHaveTextContent('Context limit');
    expect(popover).toHaveTextContent('32,768');
  });

  it('invokes_studio_generate_for_slash_image_command_and_renders_inline_preview', async () => {
    const user = userEvent.setup();
    vi.mocked(ipc.isTauriRuntime).mockReturnValue(true);

    const invokeMock = vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd, args) => {
      if (cmd === 'db_list_threads' || cmd === 'db_list_personas' || cmd === 'list_thread_documents') {
        return [];
      }
      if (cmd === 'db_list_messages') {
        return [];
      }
      if (cmd === 'db_add_message') {
        const input = (args as { input: Record<string, unknown> }).input;
        return {
          id: `saved-${Date.now()}-${Math.random()}`,
          threadId: String(input.threadId),
          role: String(input.role),
          content: String(input.content),
          thinking: null,
          attachmentsJson: null,
          toolCallsJson: null,
          tokensPerSec: null,
          createdAt: Date.now(),
        };
      }
      if (cmd === 'studio_generate') {
        return {
          id: 'gen-cat-1',
          lane: 'image',
          prompt: 'cute cat',
          negativePrompt: null,
          modelName: 'flux-schnell',
          lorasJson: '[]',
          paramsJson: '{}',
          outputPath: 'C:/outputs/cute-cat.png',
          mimeType: 'image/png',
          seed: 42,
          createdAt: Date.now(),
        };
      }
      return null;
    });

    useAppStore.setState({
      activeThreadId: 'thread-1',
      activeModel: null,
      chatAgentMode: false,
    });

    render(<ChatView />);

    const textarea = screen.getByLabelText(/message prompt/i);
    await user.type(textarea, '/image cute cat');
    await user.click(screen.getByRole('button', { name: /send message/i }));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(
        'studio_generate',
        expect.objectContaining({
          req: expect.objectContaining({
            lane: 'image',
            submode: 'txt2img',
            prompt: 'cute cat',
            width: 512,
            height: 512,
            steps: 24,
            cfg: 7,
          }),
        }),
      );
    });

    const preview = await screen.findByAltText('cute cat');
    expect(preview).toBeInTheDocument();

    const openStudioBtn = screen.getByRole('button', { name: /buat video/i });
    expect(openStudioBtn).toBeInTheDocument();
    expect(useAppStore.getState().studioGenerations[0]?.id).toBe('gen-cat-1');

    await user.click(openStudioBtn);
    expect(useAppStore.getState().activeTab).toBe('studio');
    expect(useAppStore.getState().activeStudioLane).toBe('image');
  });

  it('clicks_file_chip_in_agent_tool_card_to_open_file_in_code_tab', async () => {
    const user = userEvent.setup();
    vi.mocked(ipc.isTauriRuntime).mockReturnValue(true);

    let startedRunId = '';
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd, args) => {
      if (cmd === 'db_list_threads' || cmd === 'db_list_personas' || cmd === 'list_thread_documents') {
        return [];
      }
      if (cmd === 'db_list_messages') {
        return [];
      }
      if (cmd === 'db_add_message') {
        const input = (args as { input: Record<string, unknown> }).input;
        return {
          id: `saved-${Date.now()}`,
          threadId: String(input.threadId),
          role: String(input.role),
          content: String(input.content),
          thinking: null,
          attachmentsJson: null,
          toolCallsJson: null,
          tokensPerSec: null,
          createdAt: Date.now(),
        };
      }
      if (cmd === 'start_agent_run') {
        const req = (args as { req: { runId: string } }).req;
        startedRunId = req.runId;
        return startedRunId;
      }
      if (cmd === 'read_workspace_file') {
        return 'export const hello = "world";';
      }
      return null;
    });

    useAppStore.setState({
      activeThreadId: 'thread-1',
      activeTab: 'chat',
      chatAgentMode: true,
      activeWorkspace: 'C:/repo/kiln',
      activeModel: {
        id: 'qwen3:8b',
        name: 'Qwen3 8B',
        engine: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        local: true,
        supportsVision: false,
      },
    });

    render(<ChatView />);

    const textarea = screen.getByLabelText(/message prompt/i);
    await user.type(textarea, 'Update src/App.tsx');
    await user.click(screen.getByRole('button', { name: /send message/i }));

    await waitFor(() => {
      expect(startedRunId).not.toBe('');
    });

    act(() => {
      capturedAgentHandler?.({
        kind: 'toolResult',
        runId: startedRunId,
        toolCallId: 'call-edit-1',
        toolName: 'edit_file',
        ok: true,
        output: 'Updated src/App.tsx successfully.',
      });
    });

    const fileChip = await screen.findByTestId('agent-open-in-code');
    expect(fileChip).toHaveTextContent('src/App.tsx');
    expect(fileChip).toHaveTextContent('Open in Code');

    await user.click(fileChip);

    await waitFor(() => {
      expect(useAppStore.getState().activeTab).toBe('code');
      expect(useAppStore.getState().activeFilePath).toBe('src/App.tsx');
    });
  });
});
