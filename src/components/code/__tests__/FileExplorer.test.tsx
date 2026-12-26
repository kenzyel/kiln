import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { FileExplorer, extractDocumentSymbols } from '../FileExplorer';
import { DiffReviewPane } from '../DiffReviewPane';
import { useAppStore } from '../../../store/useAppStore';
import { invokeCommand } from '../../../lib/ipc';

vi.mock('../../../lib/ipc', () => ({
  isTauriRuntime: () => true,
  invokeCommand: vi.fn(),
  listenEvent: vi.fn(() => Promise.resolve(() => {})),
}));

describe('extractDocumentSymbols', () => {
  it('extracts TypeScript, Rust, Python, and Markdown symbols with accurate 1-based line numbers', () => {
    const tsSource = [
      '// header',
      'export interface UserConfig {',
      '  id: string;',
      '}',
      'export type UserRole = "admin" | "member";',
      'export class SessionManager {}',
      'export async function loadSession() {}',
      'export const DEFAULT_TIMEOUT = 5000;',
    ].join('\n');

    expect(extractDocumentSymbols(tsSource, 'session.ts')).toEqual([
      { name: 'UserConfig', kind: 'type', line: 2 },
      { name: 'UserRole', kind: 'type', line: 5 },
      { name: 'SessionManager', kind: 'class', line: 6 },
      { name: 'loadSession', kind: 'fn', line: 7 },
      { name: 'DEFAULT_TIMEOUT', kind: 'fn', line: 8 },
    ]);

    const rsSource = [
      'pub struct EngineState {',
      '    running: bool,',
      '}',
      'pub enum Mode { Fast, Safe }',
      'pub trait Runner {}',
      'impl EngineState {',
      '    pub async fn start_engine() {}',
      '}',
    ].join('\n');

    expect(extractDocumentSymbols(rsSource, 'engine.rs')).toEqual([
      { name: 'EngineState', kind: 'type', line: 1 },
      { name: 'Mode', kind: 'type', line: 4 },
      { name: 'Runner', kind: 'type', line: 5 },
      { name: 'impl EngineState', kind: 'class', line: 6 },
      { name: 'start_engine', kind: 'fn', line: 7 },
    ]);

    const pySource = [
      'class Worker:',
      '    async def run_job(self):',
      '        pass',
    ].join('\n');

    expect(extractDocumentSymbols(pySource, 'worker.py')).toEqual([
      { name: 'Worker', kind: 'class', line: 1 },
      { name: 'run_job', kind: 'fn', line: 2 },
    ]);

    const mdSource = [
      '# Kiln IDE',
      'Intro paragraph.',
      '## Explorer CRUD',
      '### Outline Panel',
    ].join('\n');

    expect(extractDocumentSymbols(mdSource, 'README.md')).toEqual([
      { name: 'Kiln IDE', kind: 'heading', line: 1 },
      { name: 'Explorer CRUD', kind: 'heading', line: 3 },
      { name: 'Outline Panel', kind: 'heading', line: 4 },
    ]);
  });
});

describe('FileExplorer Batch 2 features', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    useAppStore.setState({
      activeWorkspace: null,
      openFiles: [],
      activeFilePath: null,
      pendingDiff: null,
      activeGitDiff: null,
      editorTargetLine: null,
    });
  });

  it('invokes pick_workspace_folder when clicking Open Folder... in empty state', async () => {
    const user = userEvent.setup();
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'pick_workspace_folder') {
        return 'C:/projects/kiln-demo';
      }
      if (cmd === 'list_workspace_tree') {
        return [{ name: 'README.md', path: 'README.md', isDir: false, children: null }];
      }
      return null;
    });

    render(<FileExplorer />);

    const openBtn = screen.getByRole('button', { name: /open folder\.\.\./i });
    await user.click(openBtn);

    await waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith('pick_workspace_folder');
    });
    expect(useAppStore.getState().activeWorkspace).toBe('C:/projects/kiln-demo');
    expect(await screen.findByText('README.md')).toBeInTheDocument();
  });

  it('creates a new file and new folder via inline toolbar inputs', async () => {
    const user = userEvent.setup();
    useAppStore.setState({ activeWorkspace: 'C:/repo' });

    vi.mocked(invokeCommand).mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'list_workspace_tree') {
        return [{ name: 'src', path: 'src', isDir: true, children: [] }];
      }
      if (cmd === 'create_workspace_file') {
        return String(args?.relPath ?? '');
      }
      if (cmd === 'create_workspace_folder') {
        return String(args?.relPath ?? '');
      }
      return null;
    });

    render(<FileExplorer />);

    // Create New File
    await user.click(screen.getByRole('button', { name: /^new file$/i }));
    const fileInput = screen.getByPlaceholderText('path/to/file.ts');
    await user.type(fileInput, 'src/utils/math.ts{enter}');

    await waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith('create_workspace_file', {
        root: 'C:/repo',
        relPath: 'src/utils/math.ts',
      });
    });
    expect(useAppStore.getState().activeFilePath).toBe('src/utils/math.ts');

    // Create New Folder
    await user.click(screen.getByRole('button', { name: /^new folder$/i }));
    const folderInput = screen.getByPlaceholderText('path/to/folder');
    await user.type(folderInput, 'src/hooks{enter}');

    await waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith('create_workspace_folder', {
        root: 'C:/repo',
        relPath: 'src/hooks',
      });
    });
  });

  it('supports inline rename and two-step confirm delete on explorer entries', async () => {
    const user = userEvent.setup();
    useAppStore.setState({
      activeWorkspace: 'C:/repo',
      openFiles: [
        {
          path: 'notes.md',
          name: 'notes.md',
          content: '# Notes\n',
          savedContent: '# Notes\n',
          isDirty: false,
        },
      ],
      activeFilePath: 'notes.md',
    });

    let currentNodes = [{ name: 'notes.md', path: 'notes.md', isDir: false, children: null }];
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'list_workspace_tree') {
        return currentNodes;
      }
      if (cmd === 'rename_workspace_entry') {
        const next = String(args?.newRelPath ?? '');
        currentNodes = [{ name: next, path: next, isDir: false, children: null }];
        return next;
      }
      if (cmd === 'delete_workspace_entry') {
        currentNodes = [];
        return undefined;
      }
      return null;
    });

    render(<FileExplorer />);
    expect(await screen.findByText('notes.md')).toBeInTheDocument();

    // Inline Rename
    await user.click(screen.getByRole('button', { name: /rename notes\.md/i }));
    const renameInput = screen.getByRole('textbox', { name: /new name for notes\.md/i });
    await user.clear(renameInput);
    await user.type(renameInput, 'guide.md{enter}');

    await waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith('rename_workspace_entry', {
        root: 'C:/repo',
        oldRelPath: 'notes.md',
        newRelPath: 'guide.md',
      });
    });
    expect(useAppStore.getState().activeFilePath).toBe('guide.md');
    expect(await screen.findByText('guide.md')).toBeInTheDocument();

    // Two-step Delete (first click does NOT delete)
    await user.click(screen.getByRole('button', { name: /^delete guide\.md$/i }));
    expect(invokeCommand).not.toHaveBeenCalledWith('delete_workspace_entry', expect.anything());

    await user.click(screen.getByRole('button', { name: /confirm delete guide\.md/i }));
    await waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith('delete_workspace_entry', {
        root: 'C:/repo',
        relPath: 'guide.md',
      });
    });
    expect(useAppStore.getState().openFiles).toHaveLength(0);
  });

  it('renders OUTLINE symbols with jump-to-line and loads TIMELINE git commits when expanded', async () => {
    const user = userEvent.setup();
    useAppStore.setState({
      activeWorkspace: 'C:/repo',
      openFiles: [
        {
          path: 'src/app.ts',
          name: 'app.ts',
          content: 'export interface Config {}\nexport function bootApp() {\n  return true;\n}\n',
          savedContent: 'export interface Config {}\nexport function bootApp() {\n  return true;\n}\n',
          isDirty: false,
        },
      ],
      activeFilePath: 'src/app.ts',
    });

    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'list_workspace_tree') return [];
      if (cmd === 'workspace_git_file_log') {
        return [
          { hash: 'a1b2c3d', relativeTime: '2 hours ago', message: 'feat: add bootApp helper' },
        ];
      }
      return null;
    });

    render(<FileExplorer />);

    // Expand OUTLINE and click a symbol
    await user.click(screen.getByRole('button', { name: /^outline$/i }));
    expect(screen.getByText('Config')).toBeInTheDocument();
    const bootBtn = screen.getByRole('button', { name: /bootApp/i });
    await user.click(bootBtn);
    expect(useAppStore.getState().editorTargetLine).toMatchObject({
      path: 'src/app.ts',
      line: 2,
    });

    // Expand TIMELINE and verify workspace_git_file_log commits render
    await user.click(screen.getByRole('button', { name: /^timeline$/i }));
    await waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith('workspace_git_file_log', {
        root: 'C:/repo',
        relPath: 'src/app.ts',
      });
    });
    expect(await screen.findByText('feat: add bootApp helper')).toBeInTheDocument();
    expect(screen.getByText('a1b2c3d')).toBeInTheDocument();
    expect(screen.getByText('2 hours ago')).toBeInTheDocument();
  });

  it('opens real Git file diff from Source Control and renders it in DiffReviewPane', async () => {
    const user = userEvent.setup();
    useAppStore.setState({ activeWorkspace: 'C:/repo' });

    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'list_workspace_tree') return [];
      if (cmd === 'workspace_git_status') {
        return {
          isRepo: true,
          branch: 'main',
          changes: [{ path: 'src/App.tsx', status: 'M' }],
        };
      }
      if (cmd === 'workspace_git_file_diff') {
        return '@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;\n';
      }
      return null;
    });

    render(
      <>
        <FileExplorer />
        <DiffReviewPane />
      </>,
    );

    await user.click(screen.getByRole('button', { name: /^source control$/i }));
    const diffBtn = await screen.findByRole('button', { name: /^diff$/i });
    await user.click(diffBtn);

    await waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith('workspace_git_file_diff', {
        root: 'C:/repo',
        relPath: 'src/App.tsx',
      });
    });
    expect(useAppStore.getState().activeGitDiff).toEqual({
      path: 'src/App.tsx',
      diff: '@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;\n',
    });
    expect(await screen.findByTestId('git-diff-content')).toHaveTextContent('+const a = 2;');
  });
});
