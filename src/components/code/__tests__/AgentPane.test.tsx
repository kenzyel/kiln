import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { AgentPane } from '../AgentPane';
import { FileExplorer } from '../FileExplorer';
import { useAppStore } from '../../../store/useAppStore';
import { invokeCommand, listenEvent } from '../../../lib/ipc';
import type { AgentEvent } from '../../../types/kiln';

let agentEventHandler: ((payload: AgentEvent) => void) | null = null;

vi.mock('../../../lib/ipc', () => ({
  isTauriRuntime: () => true,
  invokeCommand: vi.fn(),
  listenEvent: vi.fn((eventName: string, handler: (payload: AgentEvent) => void) => {
    if (eventName === 'agent-event') {
      agentEventHandler = handler;
    }
    return Promise.resolve(() => {
      if (eventName === 'agent-event') {
        agentEventHandler = null;
      }
    });
  }),
}));

describe('AgentPane', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    agentEventHandler = null;
    useAppStore.setState({
      activeWorkspace: 'C:/repo',
      activeModel: {
        id: 'qwen2.5-coder:7b',
        name: 'Qwen 2.5 Coder 7B',
        engine: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        local: true,
      },
      openFiles: [],
      activeFilePath: null,
      pendingDiff: null,
    });
  });

  it('renders live TaskStepsCard with done and in-progress steps', async () => {
    render(<AgentPane />);

    await waitFor(() => {
      expect(listenEvent).toHaveBeenCalledWith('agent-event', expect.any(Function));
    });

    act(() => {
      agentEventHandler?.({
        kind: 'stepsUpdated',
        runId: 'run-1',
        steps: [
          { id: 'step-1', title: 'Inspect workspace files', status: 'done' },
          { id: 'step-2', title: 'Propose patch for App.tsx', status: 'in_progress' },
        ],
      });
    });

    expect(await screen.findByTestId('task-steps-card')).toBeInTheDocument();
    expect(screen.getByText('Inspect workspace files')).toBeInTheDocument();
    expect(screen.getByText('Propose patch for App.tsx')).toBeInTheDocument();
    expect(screen.getByText(/done/i)).toBeInTheDocument();
    expect(screen.getByText(/in progress/i)).toBeInTheDocument();
  });

  it('switches Ask, Plan, and Agent modes cleanly', async () => {
    const user = userEvent.setup();
    render(<AgentPane />);

    const askBtn = screen.getByRole('button', { name: /^ask$/i });
    const planBtn = screen.getByRole('button', { name: /^plan$/i });
    const agentBtn = screen.getByRole('button', { name: /^agent$/i });

    expect(agentBtn).toHaveAttribute('aria-pressed', 'true');

    await user.click(askBtn);
    expect(askBtn).toHaveAttribute('aria-pressed', 'true');
    expect(agentBtn).toHaveAttribute('aria-pressed', 'false');

    await user.click(planBtn);
    expect(planBtn).toHaveAttribute('aria-pressed', 'true');
    expect(askBtn).toHaveAttribute('aria-pressed', 'false');
  });

  it('renders PermissionCard, invokes resolve_permission, and links edit permissions to DiffReviewPane', async () => {
    const user = userEvent.setup();
    vi.mocked(invokeCommand).mockResolvedValue(undefined);

    render(<AgentPane />);

    await waitFor(() => {
      expect(agentEventHandler).not.toBeNull();
    });

    act(() => {
      agentEventHandler?.({
        kind: 'permissionRequest',
        runId: 'run-1',
        requestId: 'perm-edit-1',
        toolName: 'propose_edit',
        description: 'Propose edit to src/App.tsx',
        arguments: { path: 'src/App.tsx', content: 'export const x = 2;\n' },
        filePath: 'src/App.tsx',
        original: 'export const x = 1;\n',
        proposed: 'export const x = 2;\n',
        hunks: [
          {
            id: 0,
            oldStart: 1,
            oldLen: 1,
            newStart: 1,
            newLen: 1,
            lines: [
              { kind: 'del', oldLine: 1, newLine: null, text: 'export const x = 1;' },
              { kind: 'add', oldLine: null, newLine: 1, text: 'export const x = 2;' },
            ],
          },
        ],
      });
    });

    expect(await screen.findByTestId('permission-card-perm-edit-1')).toBeInTheDocument();

    // Receiving an edit permission request sets pendingDiff with permissionRequestId.
    expect(useAppStore.getState().pendingDiff).toMatchObject({
      filePath: 'src/App.tsx',
      permissionRequestId: 'perm-edit-1',
    });

    // Clear pendingDiff and verify Review Diff re-opens it.
    useAppStore.getState().setPendingDiff(null);
    await user.click(screen.getByRole('button', { name: /review diff/i }));
    expect(useAppStore.getState().pendingDiff).toMatchObject({
      filePath: 'src/App.tsx',
      permissionRequestId: 'perm-edit-1',
    });

    // Clicking Approve All invokes resolve_permission with approveAll.
    await user.click(screen.getByRole('button', { name: /approve all/i }));
    await waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith('resolve_permission', {
        requestId: 'perm-edit-1',
        decision: { kind: 'approveAll' },
      });
    });

    // Emit a command permission and test Reject.
    act(() => {
      agentEventHandler?.({
        kind: 'permissionRequest',
        runId: 'run-1',
        requestId: 'perm-cmd-2',
        toolName: 'run_command',
        description: 'Run command: npm test',
        arguments: { command: 'npm test' },
        filePath: null,
        original: null,
        proposed: null,
        hunks: null,
      });
    });

    expect(await screen.findByTestId('permission-card-perm-cmd-2')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^reject$/i }));
    await waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith('resolve_permission', {
        requestId: 'perm-cmd-2',
        decision: { kind: 'reject', reason: null },
      });
    });
  });

  it('renders live token meter, @Active File context chip, Open in Chat link, and Open in Editor tool chip', async () => {
    const user = userEvent.setup();
    vi.mocked(invokeCommand).mockResolvedValue('export const hello = true;\n');

    useAppStore.setState({
      activeTab: 'code',
      chatAgentMode: false,
      activeWorkspace: 'C:/repo',
      activeFilePath: 'src/components/code/CodeView.tsx',
      chatContextLength: 32768,
      threadTokenUsage: {
        'code:C:/repo': { promptTokens: 1200, completionTokens: 800, totalTokens: 2000 },
      },
      apiModels: [
        {
          id: 'gpt-4o',
          name: 'GPT-4o',
          provider: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          contextWindow: 128000,
          supportsVision: true,
          supportsTools: true,
        },
      ],
    });

    render(<AgentPane />);

    await waitFor(() => {
      expect(agentEventHandler).not.toBeNull();
    });

    // Live token meter renders Used / Limit and remaining.
    const meter = screen.getByTestId('agent-token-meter');
    expect(meter).toBeInTheDocument();
    expect(meter).toHaveTextContent(/2K \/ 32K/i);

    // Unified model selector includes local + cloud API models.
    const modelSelect = screen.getByRole('combobox', { name: /select agent model/i });
    expect(modelSelect).toHaveTextContent(/GPT-4o \(API\)/i);

    // @Active File context chip attaches active file path into prompt.
    const attachBtn = screen.getByRole('button', { name: /@active file/i });
    await user.click(attachBtn);
    expect(screen.getByRole('textbox', { name: /agent prompt/i })).toHaveValue(
      '@src/components/code/CodeView.tsx ',
    );

    // Tool result card renders clickable Open in Editor chip.
    act(() => {
      agentEventHandler?.({
        kind: 'toolResult',
        runId: 'run-2',
        toolCallId: 'tc-1',
        toolName: 'read_file',
        ok: true,
        output: 'Read src/utils/helper.ts\nexport const hello = true;',
      });
    });

    const openEditorBtn = await screen.findByRole('button', {
      name: /open in editor: helper\.ts/i,
    });
    await user.click(openEditorBtn);
    await waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith('read_workspace_file', {
        workspaceRoot: 'C:/repo',
        path: 'src/utils/helper.ts',
      });
    });
    expect(useAppStore.getState().activeFilePath).toBe('src/utils/helper.ts');

    // Open in Chat switches to Chat tab with chatAgentMode enabled.
    await user.click(screen.getByRole('button', { name: /open in chat/i }));
    expect(useAppStore.getState().activeTab).toBe('chat');
    expect(useAppStore.getState().chatAgentMode).toBe(true);
  });
});

describe('FileExplorer IDE Activity Switcher', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    useAppStore.setState({
      activeWorkspace: 'C:/repo',
      openFiles: [],
      activeFilePath: null,
    });
  });

  it('switches between Files, Search, and Git views and invokes workspace_search_text and workspace_git_status', async () => {
    const user = userEvent.setup();
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'list_workspace_tree') {
        return [{ name: 'src', path: 'src', isDir: true, children: [] }];
      }
      if (cmd === 'workspace_search_text') {
        return [
          {
            path: 'src/App.tsx',
            lineNumber: 12,
            lineText: 'export default function App() {',
          },
        ];
      }
      if (cmd === 'workspace_git_status') {
        return {
          isRepo: true,
          branch: 'main',
          changes: [{ path: 'src/App.tsx', status: 'M' }],
        };
      }
      if (cmd === 'read_workspace_file') {
        return 'export default function App() {}\n';
      }
      return null;
    });

    render(<FileExplorer />);

    const explorerBtn = screen.getByRole('button', { name: /^explorer$/i });
    const searchBtn = screen.getByRole('button', { name: /^search$/i });
    const gitBtn = screen.getByRole('button', { name: /^source control$/i });
    const extensionsBtn = screen.getByRole('button', { name: /extensions & plugins/i });

    expect(explorerBtn).toHaveAttribute('aria-pressed', 'true');
    expect(extensionsBtn).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^outline$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^timeline$/i })).toBeInTheDocument();

    // Switch to Search view and run search.
    await user.click(searchBtn);
    expect(searchBtn).toHaveAttribute('aria-pressed', 'true');
    const searchInput = screen.getByRole('searchbox', { name: /search in workspace files/i });
    await user.type(searchInput, 'function App{enter}');

    await waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith('workspace_search_text', {
        root: 'C:/repo',
        query: 'function App',
        maxResults: 150,
      });
    });
    expect(await screen.findByText('src/App.tsx')).toBeInTheDocument();
    expect(screen.getByText('L12')).toBeInTheDocument();

    // Switch to Source Control (Git) view and inspect branch + changed files.
    await user.click(gitBtn);
    expect(gitBtn).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith('workspace_git_status', {
        root: 'C:/repo',
      });
    });
    expect(await screen.findByTestId('git-branch-badge')).toHaveTextContent('main');
    expect(screen.getByText('M')).toBeInTheDocument();

    // Clicking a modified file opens it in the editor.
    await user.click(screen.getByRole('button', { name: /src\/App\.tsx/i }));
    await waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith('read_workspace_file', {
        workspaceRoot: 'C:/repo',
        path: 'src/App.tsx',
      });
    });
    expect(useAppStore.getState().activeFilePath).toBe('src/App.tsx');
  });
});
