import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { ContextualSidebar } from '../../shell/ContextualSidebar';
import { ChatView } from '../ChatView';
import { useAppStore } from '../../../store/useAppStore';
import * as ipc from '../../../lib/ipc';

vi.mock('../../../lib/ipc', () => ({
  isTauriRuntime: vi.fn(() => false),
  invokeCommand: vi.fn(),
  listenEvent: vi.fn(async () => () => {}),
}));

const thread = (id: string, title: string, workspaceId?: string) =>
  ({ id, title, workspaceId, updatedAt: 100, createdAt: 10, mode: 'chat' });

describe('Chat navigation', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.mocked(ipc.isTauriRuntime).mockReturnValue(false);
    vi.mocked(ipc.invokeCommand).mockReset();
    useAppStore.setState({
      activeTab: 'chat', sidebarOpen: true, activeThreadId: 'a', activeArtifact: null,
      threads: [thread('a', 'Perbaiki tema'), thread('b', 'Riwayat lama', 'unknown')],
      chatShortcut: null, chatJobThreadId: null, streamingThreadId: null, chatAgentMode: false,
      activeWorkspace: null, messagesByThread: {}, documentsByThread: {}, engines: [],
    });
  });
  afterEach(cleanup);
  it('resizes the sidebar from the right edge and saves it on release',()=>{
    render(<ContextualSidebar/>);
    const sidebar=screen.getByTestId('contextual-sidebar');
    const grip=screen.getByRole('separator',{name:'Lebar sidebar'});
    sidebar.getBoundingClientRect=()=>new DOMRect(0,0,245,700);
    grip.setPointerCapture=vi.fn();
    const drag=(name:string,x:number)=>act(()=>{
      const event=new MouseEvent(name,{bubbles:true,button:0,clientX:x});
      Object.defineProperty(event,'pointerId',{value:3});
      grip.dispatchEvent(event);
    });
    drag('pointerdown',245);
    drag('pointermove',315);
    expect(sidebar.style.getPropertyValue('--sidebar-width')).toBe('315px');
    drag('lostpointercapture',315);
    expect(localStorage.getItem('kiln.sidebar.width')).toBe('315');
  });
  it('clamps and remembers resized width and resets on double click', async()=>{
    const user=userEvent.setup();
    render(<ContextualSidebar/>);
    const grip=()=>screen.getByRole('separator',{name:'Lebar sidebar'});
    grip().focus();
    await user.keyboard('{Home}{ArrowRight}');
    expect(grip()).toHaveAttribute('aria-valuenow','220');
    cleanup();
    render(<ContextualSidebar/>);
    expect(screen.getByTestId('contextual-sidebar').style.getPropertyValue('--sidebar-width')).toBe('220px');
    await user.dblClick(grip());
    expect(localStorage.getItem('kiln.sidebar.width')).toBeNull();
  });

  it('creates a project, moves an old conversation, adds a chat and removes only the group', async () => {
    const user = userEvent.setup();
    render(<ContextualSidebar />);
    const click = (name: string) => user.click(screen.getByRole('button', { name }));
    await click('Buat proyek baru');
    await user.type(screen.getByLabelText('Nama proyek'), 'Desain');
    await click('Buat proyek');
    await click('Kelola chat Perbaiki tema');
    const picker = screen.getByLabelText('Pindahkan ke');
    await user.selectOptions(picker, within(picker).getByText('Desain'));
    await click('Simpan');
    const projects = screen.getByRole('region', { name: 'Projects' });
    expect(within(projects).getByText('Perbaiki tema')).toBeInTheDocument();
    await click('Desain');
    expect(screen.queryByText('Perbaiki tema')).not.toBeInTheDocument();
    await click('Desain');
    await click('Chat baru di Desain');
    expect(await within(projects).findByText('New Chat')).toBeInTheDocument();
    expect(useAppStore.getState().activeWorkspace).toBeNull();
    await click('Kelola proyek Desain');
    await click('Hapus proyek');
    await click('Hapus');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const recent = screen.getByRole('region', { name: 'Recents' });
    for (const title of ['New Chat', 'Perbaiki tema', 'Riwayat lama']) {
      expect(within(recent).getByText(title)).toBeInTheDocument();
    }
    expect(useAppStore.getState().threads).toHaveLength(3);
  });

  it('searches collapsed groups, keeps unknown workspaces visible and selects the right thread', async () => {
    const user = userEvent.setup();
    render(<ContextualSidebar />);
    await user.click(screen.getByRole('button', { name: 'Recents' }));
    await user.click(screen.getByRole('button', { name: 'Cari percakapan' }));
    await user.type(screen.getByRole('searchbox'), 'riwayat');
    expect(screen.queryByText('Perbaiki tema')).not.toBeInTheDocument();
    await user.click(screen.getByText('Riwayat lama'));
    expect(useAppStore.getState().activeThreadId).toBe('b');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  });

  it('replaces the previous shortcuts with Bara without losing a draft', async () => {
    const user = userEvent.setup();
    render(<><ContextualSidebar /><ChatView initialMessages={[]} /></>);
    const nav = within(screen.getByRole('navigation', { name: 'Navigasi Chat' }));
    expect(nav.queryByText(/^(Dot|Space|Plugins|Code Review)$/)).not.toBeInTheDocument();
    expect(nav.getByText('Pandu')).toBeInTheDocument();
    await user.click(nav.getByText('Bara'));
    expect(nav.getByText('Tidak ada proses aktif.')).toBeInTheDocument();
    const field = screen.getByLabelText(/message prompt/i);
    await user.type(field, 'draf asli');
    expect(field).toHaveValue('draf asli');
    expect(ipc.invokeCommand).not.toHaveBeenCalledWith('start_agent_run', expect.anything());
  });

  it('loads the project list and leaves state unchanged if the desktop move fails', async () => {
    const user = userEvent.setup();
    vi.mocked(ipc.isTauriRuntime).mockReturnValue(true);
    const invoke = vi.mocked(ipc.invokeCommand).mockImplementation(async command => {
      if (command === 'db_list_chat_projects') return [{ id: 'p-1', name: 'Kiln UI', managed: true }];
      if (command === 'db_move_thread') throw new Error('Database busy');
      return null;
    });
    useAppStore.setState({ chatJobThreadId: 'a' });
    render(<ContextualSidebar />);
    expect(await screen.findByText('Kiln UI')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Bara 1' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Kelola chat Perbaiki tema' }));
    expect(screen.getByRole('button', { name: 'Hapus chat' })).toBeDisabled();
    await user.selectOptions(screen.getByLabelText('Pindahkan ke'), 'p-1');
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Database busy');
    expect(invoke).toHaveBeenCalledWith('db_move_thread', { id: 'a', projectId: 'p-1' });
    expect(useAppStore.getState().threads[0].workspaceId).toBeUndefined();
  });
});
