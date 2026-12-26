import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { CodeEditorPane } from '../CodeEditorPane';
import { CodeView } from '../CodeView';
import { DiffReviewPane } from '../DiffReviewPane';
import { useAppStore } from '../../../store/useAppStore';
import { invokeCommand } from '../../../lib/ipc';
import type { DiffHunk } from '../../../types/kiln';

vi.mock('../../../lib/ipc', () => ({
  isTauriRuntime: () => true,
  invokeCommand: vi.fn(),
  listenEvent: vi.fn(() => Promise.resolve(() => {})),
}));

const SAMPLE_HUNKS: DiffHunk[] = [
  {
    id: 0,
    oldStart: 1,
    oldLen: 2,
    newStart: 1,
    newLen: 2,
    lines: [
      { kind: 'context', oldLine: 1, newLine: 1, text: 'line 1' },
      { kind: 'del', oldLine: 2, newLine: null, text: 'line 2' },
      { kind: 'add', oldLine: null, newLine: 2, text: 'line 2 MODIFIED' },
    ],
  },
  {
    id: 1,
    oldStart: 10,
    oldLen: 2,
    newStart: 10,
    newLen: 2,
    lines: [
      { kind: 'context', oldLine: 10, newLine: 10, text: 'line 10' },
      { kind: 'del', oldLine: 11, newLine: null, text: 'line 11' },
      { kind: 'add', oldLine: null, newLine: 11, text: 'line 11 MODIFIED' },
    ],
  },
];

describe('CodeEditorAndDiff', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    useAppStore.setState({
      activeTab: 'code',
      activeWorkspace: 'C:/repo',
      workspaceFiles: [],
      openFiles: [],
      activeFilePath: null,
      pendingDiff: null,
    });
  });

  it('test_dirty_buffer_blocks_silent_agent_diff_apply', async () => {
    const user = userEvent.setup();
    useAppStore.setState({
      activeWorkspace: 'C:/repo',
      openFiles: [
        {
          path: 'src/app.ts',
          name: 'app.ts',
          content: 'manual unsaved edit',
          savedContent: 'original content',
          isDirty: true,
        },
      ],
      activeFilePath: 'src/app.ts',
      pendingDiff: {
        filePath: 'src/app.ts',
        original: 'original content',
        proposed: 'proposed content',
        hunks: SAMPLE_HUNKS,
      },
    });

    render(<DiffReviewPane />);

    await user.click(screen.getByRole('button', { name: /apply selected/i }));

    expect(
      screen.getByText(
        /this file has unsaved manual edits\. save or discard manual edits before applying the agent diff\./i,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /save manual edits first/i })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /discard manual edits & apply/i }),
    ).toBeInTheDocument();
    expect(invokeCommand).not.toHaveBeenCalledWith('apply_file_hunks', expect.anything());
  });

  it('test_hunk_toggle_and_apply', async () => {
    const user = userEvent.setup();
    vi.mocked(invokeCommand).mockResolvedValueOnce('merged content');

    useAppStore.setState({
      activeWorkspace: 'C:/repo',
      openFiles: [
        {
          path: 'src/app.ts',
          name: 'app.ts',
          content: 'original content',
          savedContent: 'original content',
          isDirty: false,
        },
      ],
      activeFilePath: 'src/app.ts',
      pendingDiff: {
        filePath: 'src/app.ts',
        original: 'original content',
        proposed: 'proposed content',
        hunks: SAMPLE_HUNKS,
      },
    });

    render(<DiffReviewPane />);

    const hunk1Checkbox = screen.getByRole('checkbox', { name: /include hunk 2/i });
    expect(hunk1Checkbox).toBeChecked();
    await user.click(hunk1Checkbox);
    expect(hunk1Checkbox).not.toBeChecked();

    await user.click(screen.getByRole('button', { name: /apply selected/i }));

    await waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith('apply_file_hunks', {
        workspaceRoot: 'C:/repo',
        path: 'src/app.ts',
        original: 'original content',
        proposed: 'proposed content',
        acceptedHunkIds: [0],
      });
    });
  });

  it('test_dirty_buffer_blocks_on_windows_backslash_path_mismatch', async () => {
    const user = userEvent.setup();
    useAppStore.setState({
      activeWorkspace: 'C:/repo',
      openFiles: [
        {
          path: 'src/app.ts',
          name: 'app.ts',
          content: 'manual unsaved edit',
          savedContent: 'original content',
          isDirty: true,
        },
      ],
      activeFilePath: 'src/app.ts',
      pendingDiff: {
        filePath: 'src\\app.ts',
        original: 'original content',
        proposed: 'proposed content',
        hunks: SAMPLE_HUNKS,
      },
    });

    render(<DiffReviewPane />);

    await user.click(screen.getByRole('button', { name: /apply selected/i }));

    expect(
      screen.getByText(
        /this file has unsaved manual edits\. save or discard manual edits before applying the agent diff\./i,
      ),
    ).toBeInTheDocument();
    expect(invokeCommand).not.toHaveBeenCalledWith('apply_file_hunks', expect.anything());
  });

  it('renders Kiln IDE empty state and focuses Agent composer on Ctrl+L', async () => {
    const user = userEvent.setup();
    useAppStore.setState({
      activeWorkspace: 'C:/repo',
      openFiles: [],
      activeFilePath: null,
      pendingDiff: null,
      codeAgentPaneOpen: false,
    });

    render(<CodeView />);

    expect(screen.getByAltText('Kiln IDE')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Kiln IDE' })).toBeInTheDocument();
    expect(screen.getByText(/code with agent/i)).toBeInTheDocument();

    await user.keyboard('{Control>}l{/Control}');

    expect(useAppStore.getState().codeAgentPaneOpen).toBe(true);
    const agentInput = await screen.findByRole('textbox', { name: /agent prompt/i });
    expect(agentInput).toHaveFocus();
    expect(screen.getByText(/good to see you\. what's next\?/i)).toBeInTheDocument();
  });

  it('opens QuickOpenModal on Ctrl+P, filters workspace files, and opens selected file on Enter', async () => {
    const user = userEvent.setup();
    vi.mocked(invokeCommand).mockImplementation(async (cmd) => {
      if (cmd === 'read_workspace_file') {
        return 'export const version = 3;\n';
      }
      return undefined as never;
    });

    useAppStore.setState({
      activeTab: 'code',
      activeWorkspace: 'C:/repo',
      workspaceFiles: [
        {
          name: 'src',
          path: 'src',
          isDir: true,
          children: [
            { name: 'App.tsx', path: 'src/App.tsx', isDir: false },
            { name: 'version.ts', path: 'src/version.ts', isDir: false },
          ],
        },
        { name: 'README.md', path: 'README.md', isDir: false },
      ],
      openFiles: [],
      activeFilePath: null,
      pendingDiff: null,
      codeAgentPaneOpen: false,
    });

    render(<CodeView />);

    expect(screen.getByText(/quick open file/i)).toBeInTheDocument();

    await user.keyboard('{Control>}p{/Control}');

    const dialog = await screen.findByRole('dialog', { name: /quick open file/i });
    expect(dialog).toBeInTheDocument();

    const filterInput = screen.getByPlaceholderText(/type a file name to open/i);
    expect(filterInput).toHaveFocus();

    await user.type(filterInput, 'vers');
    expect(screen.getByText('version.ts')).toBeInTheDocument();
    expect(screen.queryByText('README.md')).not.toBeInTheDocument();

    await user.keyboard('{Enter}');

    await waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith('read_workspace_file', {
        workspaceRoot: 'C:/repo',
        path: 'src/version.ts',
      });
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /quick open file/i })).not.toBeInTheDocument();
    });
    expect(useAppStore.getState().activeFilePath).toBe('src/version.ts');
    expect(useAppStore.getState().openFiles).toHaveLength(1);
  });

  it('renders live editor-status-bar with cursor position, encoding, language, and Find trigger', async () => {
    const user = userEvent.setup();
    useAppStore.setState({
      activeTab: 'code',
      activeWorkspace: 'C:/repo',
      openFiles: [
        {
          path: 'src/utils/math.ts',
          name: 'math.ts',
          content: 'export function add(a: number, b: number) {\n  return a + b;\n}\n',
          savedContent: 'export function add(a: number, b: number) {\n  return a + b;\n}\n',
          isDirty: false,
        },
      ],
      activeFilePath: 'src/utils/math.ts',
      pendingDiff: null,
    });

    render(<CodeEditorPane />);

    const statusBar = screen.getByTestId('editor-status-bar');
    expect(statusBar).toBeInTheDocument();
    expect(statusBar).toHaveTextContent('Ln 1, Col 1');
    expect(statusBar).toHaveTextContent('Spaces: 2');
    expect(statusBar).toHaveTextContent('UTF-8');
    expect(statusBar).toHaveTextContent('TypeScript');

    await user.click(screen.getByRole('button', { name: /ctrl\+f find/i }));
    expect(screen.getByTestId('editor-find-bar')).toBeInTheDocument();
  });
});
