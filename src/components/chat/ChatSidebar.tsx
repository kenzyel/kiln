import { Pandu } from './Pandu';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { invokeCommand, isTauriRuntime } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import type { ThreadRecord } from '../../types/kiln';
import { SidebarIcon as Icon } from './SidebarIcon';
import './chatSidebar.css';

type Project = { id: string; name: string; managed: boolean };
type Panel = 'filter' | 'mode' | 'more' | 'bara' | 'device';
type Editor =
  | { kind: 'newProject' | 'profile' }
  | { kind: 'project' | 'removeProject'; project: Project }
  | { kind: 'thread' | 'deleteThread'; thread: ThreadRecord };

function localPref(key: string) {
  try { return localStorage.getItem('kiln.sidebar.' + key) || ''; }
  catch { return ''; }
}

function remember(key: string, value: string) {
  try { localStorage.setItem('kiln.sidebar.' + key, value); }
  catch { /* This session can still use the sidebar. */ }
}

function Modal({ children, close }: { children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    dialog.querySelector('input')?.select();
    return () => dialog.close?.();
  }, []);
  return <dialog ref={ref} className="cs-dialog" aria-labelledby="cs-title"
    onCancel={e => { e.preventDefault(); close(); }}
    onClick={e => { if (e.target === ref.current) close(); }}>
    {children}
  </dialog>;
}

export function ChatSidebar({ device }: { device: ReactNode }) {
  const [pandu,setPandu] = useState(false);
  const threads = useAppStore(s => s.threads);
  const active = useAppStore(s => s.activeThreadId);
  const running = useAppStore(s => s.chatJobThreadId ?? s.streamingThreadId);
  const agentMode = useAppStore(s => s.chatAgentMode);
  const [projects, setProjects] = useState<Project[]>([]);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [destination, setDestination] = useState('');
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState('');
  const [profile, setProfile] = useState(() => localPref('profile') || 'Profil lokal');
  const [sort, setSort] = useState(() => localPref('sort') === 'name' ? 'name' : 'recent');
  const [filter, setFilter] = useState('all');
  const [folds, setFolds] = useState(() => new Set(localPref('folds').split('|').filter(Boolean)));
  const sidebar = useRef<HTMLDivElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const desktop = isTauriRuntime();

  useEffect(() => {
    if (!desktop) return;
    let cancelled = false;
    void invokeCommand<Project[]>('db_list_chat_projects')
      .then(items => { if (!cancelled && Array.isArray(items)) setProjects(items); })
      .catch(e => { if (!cancelled) setError(String(e)); });
    return () => { cancelled = true; };
  }, [desktop]);

  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (!sidebar.current?.contains(e.target as Node)) setPanel(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || editor) return;
      if (panel) setPanel(null);
      else if (search) { setQuery(''); setSearch(false); }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', onKey);
    };
  }, [editor, panel, search]);

  const toggle = (name: Panel) => setPanel(panel === name ? null : name);
  const fold = (id: string, hide = !folds.has(id)) => {
    const next = new Set(folds);
    if (hide) next.add(id);
    else next.delete(id);
    setFolds(next);
    remember('folds', [...next].join('|'));
  };
  const reveal = (id: string) => {
    const next = new Set(folds);
    next.delete(id || 'recents');
    if (id) next.delete('projects');
    setFolds(next);
    remember('folds', [...next].join('|'));
    setQuery('');
    setSearch(false);
    setFilter('all');
  };
  const closeMobile = () => {
    setPanel(null);
    if (window.matchMedia?.('(max-width: 767px)').matches) useAppStore.getState().setSidebarOpen(false);
  };
  const select = (id: string) => {
    useAppStore.setState({ activeThreadId: id, activeArtifact: null });
    closeMobile();
  };
  const shortcut = (chatShortcut: ReturnType<typeof useAppStore.getState>['chatShortcut']) => {
    useAppStore.setState({ chatShortcut });
    closeMobile();
  };
  const edit = (value: Editor, text = '') => {
    setPanel(null);
    setError('');
    setDraft(text);
    setDestination('thread' in value ? value.thread.workspaceId ?? '' : '');
    setEditor(value);
  };
  const action = async (work: () => Promise<void>) => {
    if (busy) return;
    setError('');
    setBusy(true);
    try { await work(); setEditor(null); }
    catch (err) { setError(String(err)); }
    finally { setBusy(false); }
  };
  const createChat = (projectId = '') => action(async () => {
    const state = useAppStore.getState();
    const input = { title: 'New Chat', mode: 'chat', workspaceId: projectId || null,
      modelId: state.activeModel?.id ?? null, personaId: state.activePersonaId };
    const chat: ThreadRecord = desktop ? await invokeCommand('db_create_thread', { input }) :
      { ...input, id: crypto.randomUUID(), createdAt: Date.now(), updatedAt: Date.now() };
    useAppStore.setState(s => ({ threads: [chat, ...s.threads.filter(t => t.id !== chat.id)] }));
    reveal(projectId);
    select(chat.id);
  });

  const save = () => action(async () => {
    const name = draft.trim();
    if (!editor) return;
    switch (editor.kind) {
      case 'profile':
        remember('profile', name);
        setProfile(name || 'Profil lokal');
        break;
      case 'newProject':
      case 'project': {
        const id = editor.kind === 'project' ? editor.project.id : null;
        if (!name || projects.some(p => p.id !== id && p.name.toLowerCase() === name.toLowerCase())) {
          throw new Error('Pilih nama proyek yang belum digunakan.');
        }
        const item: Project = desktop ? await invokeCommand('db_save_chat_project', { id, name }) :
          { id: id ?? crypto.randomUUID(), name, managed: true };
        setProjects(prev => [item, ...prev.filter(p => p.id !== item.id)]);
        reveal(item.id);
        break;
      }
      case 'removeProject': {
        const { id } = editor.project;
        if (desktop) await invokeCommand('db_delete_chat_project', { id });
        setProjects(prev => prev.filter(p => p.id !== id));
        useAppStore.setState(s => ({ threads: s.threads.map(t => t.workspaceId === id ? { ...t, workspaceId: null } : t) }));
        reveal('');
        break;
      }
      case 'thread': {
        const { id, title, workspaceId } = editor.thread;
        if (destination !== (workspaceId ?? '')) {
          if (desktop) await invokeCommand('db_move_thread', { id, projectId: destination || null });
          useAppStore.setState(s => ({ threads: s.threads.map(t => t.id === id ? { ...t, workspaceId: destination || null } : t) }));
          reveal(destination);
        }
        if (name && name !== title) {
          if (desktop) await invokeCommand('db_rename_thread', { id, title: name });
          useAppStore.setState(s => ({ threads: s.threads.map(t => t.id === id ? { ...t, title: name } : t) }));
        }
        break;
      }
      case 'deleteThread': {
        const { id } = editor.thread;
        if (id === running) throw new Error('Hentikan proses yang sedang berjalan sebelum menghapus chat.');
        if (desktop) await invokeCommand('db_delete_thread', { id });
        useAppStore.setState(s => {
          const threads = s.threads.filter(t => t.id !== id);
          const messagesByThread = { ...s.messagesByThread };
          const documentsByThread = { ...s.documentsByThread };
          delete messagesByThread[id];
          delete documentsByThread[id];
          return { threads, messagesByThread, documentsByThread, ...(s.activeThreadId === id ?
            { activeThreadId: threads[0]?.id ?? null, activeArtifact: null } : {}) };
        });
      }
    }
  });

  const needle = query.toLowerCase().trim();
  const ordered = [...threads].sort((a, b) => sort === 'name'
    ? a.title.localeCompare(b.title) : b.updatedAt - a.updatedAt);
  const grouped = new Map<string, ThreadRecord[]>(projects.map(p => [p.id, []]));
  const recent: ThreadRecord[] = [];
  for (const thread of ordered) (grouped.get(thread.workspaceId || '') ?? recent).push(thread);
  const matches = (thread: ThreadRecord) => thread.title.toLowerCase().includes(needle);
  const groups = projects.map(project => {
    const all = grouped.get(project.id)!;
    const byName = project.name.toLowerCase().includes(needle);
    return { project, list: byName ? all : all.filter(matches), byName, latest: Math.max(0, ...all.map(t => t.updatedAt)) };
  }).filter(g => g.byName || g.list.length).sort((a,b) => sort === 'name' ?
    a.project.name.localeCompare(b.project.name) : b.latest - a.latest);
  const isOpen = (key: string) => !!needle || !folds.has(key);
  const activeJob = threads.find(t => t.id === running);
  const renderThread = (thread: ThreadRecord) => (
    <div className="cs-row cs-thread" key={thread.id} data-current={active === thread.id}
      onContextMenu={e => { e.preventDefault(); edit({ kind: 'thread', thread }, thread.title); }}>
      <button type="button" data-select-thread={thread.id} title={thread.title} aria-current={thread.id === active ? 'page' : undefined}
        onClick={() => select(thread.id)}><span>{thread.title}</span></button>
      {running === thread.id && <i className="cs-progress" aria-label="Sedang berjalan" />}
      <button type="button" className="cs-icon cs-reveal" aria-label={'Kelola chat ' + thread.title}
        onClick={() => edit({ kind: 'thread', thread }, thread.title)}><Icon name="options"/></button>
    </div>
  );
  const newProject = () => edit({ kind: 'newProject' });
  const showEditor = editor && (
    <Modal close={() => { if (!busy) { setEditor(null); setError(''); } }}>
      <form onSubmit={e => { e.preventDefault(); void save(); }}>
        <h2 id="cs-title">{({
          newProject: 'Proyek baru', project: 'Kelola proyek', thread: 'Kelola chat',
          profile: 'Profil lokal', deleteThread: 'Hapus percakapan?', removeProject: 'Hapus kelompok proyek?',
        })[editor.kind]}</h2>
        {editor.kind === 'removeProject'
          ? <p>Semua chat di “{editor.project.name}” akan kembali ke Recents. Isi percakapan tetap tersimpan.</p>
          : editor.kind === 'deleteThread'
          ? <p>“{editor.thread.title}” dan seluruh pesannya akan dihapus permanen.</p>
          : <label>{editor.kind === 'thread' ? 'Judul percakapan' : editor.kind === 'profile' ? 'Nama tampilan' : 'Nama proyek'}
            <input required={editor.kind !== 'profile'} value={draft} maxLength={editor.kind === 'thread' ? 240 : 80}
              onChange={e => setDraft(e.target.value)} />
          </label>}
        {editor.kind === 'thread' && <label>Pindahkan ke
          <select value={destination} onChange={e => setDestination(e.target.value)}>
            <option value="">Recents</option>
            {destination && !grouped.has(destination) && <option value={destination}>Proyek asal tidak tersedia</option>}
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>}
        {editor.kind === 'newProject' && <p>Kelompokkan percakapan di Kiln. Akses ke folder laptop tetap memerlukan izin terpisah.</p>}
        {error && <p className="cs-error" role="alert">{error}</p>}
        <div className="cs-buttons">
          {editor.kind === 'project' && <button type="button" className="cs-danger" disabled={busy}
            onClick={() => edit({ kind: 'removeProject', project: editor.project })}>Hapus proyek</button>}
          {editor.kind === 'thread' && <button type="button" className="cs-danger" disabled={busy || running === editor.thread.id}
            onClick={() => edit({ kind: 'deleteThread', thread: editor.thread })}>Hapus chat</button>}
          <button type="button" disabled={busy} onClick={() => { setError(''); setEditor(null); }}>Batal</button>
          <button className={editor.kind === 'deleteThread' || editor.kind === 'removeProject' ? 'cs-remove' : 'cs-primary'}
            type="submit" disabled={busy}>{editor.kind === 'deleteThread' || editor.kind === 'removeProject' ?
            'Hapus' : editor.kind === 'newProject' ? 'Buat proyek' : 'Simpan'}</button>
        </div>
      </form>
    </Modal>
  );

  return <div className="cs-shell" ref={sidebar}>
    <div className="cs-top">
      <button type="button" className="cs-name" aria-expanded={panel === 'mode'} onClick={() => toggle('mode')}>
        Kiln <Icon name="chevron"/>
      </button>
      <button type="button" className="cs-icon" aria-label="Filter dan urutkan chat" title="Filter dan urutkan"
        data-on={filter !== 'all' || sort !== 'recent'} aria-expanded={panel === 'filter'} onClick={() => toggle('filter')}>
        <Icon name="filter"/>
      </button>
      <button type="button" className="cs-icon" aria-label="Cari percakapan" title="Cari percakapan"
        aria-expanded={search} onClick={() => {
          setSearch(!search); setPanel(null); setQuery('');
          if (!search) requestAnimationFrame(() => searchBox.current?.focus());
        }}><Icon name={search ? 'close' : 'search'}/></button>
    </div>
    {panel === 'mode' && <div className="cs-box">
      <button type="button" onClick={() => { useAppStore.getState().setChatAgentMode(!agentMode); setPanel(null); }}>
        {agentMode ? 'Gunakan chat biasa' : 'Aktifkan mode Agen'}
      </button>
      <button type="button" onClick={() => shortcut('model')}>Pilih model</button>
    </div>}
    {panel === 'filter' && <div className="cs-box">
      <label>Tampilkan<select value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="all">Semua</option><option value="projects">Projects</option><option value="recent">Recents</option>
      </select></label>
      <label>Urutan<select value={sort} onChange={e => { setSort(e.target.value); remember('sort', e.target.value); }}>
        <option value="recent">Terbaru</option><option value="name">A – Z</option>
      </select></label>
    </div>}
    {search && <input ref={searchBox} type="search" id="input-search-threads" aria-label="Search threads"
      placeholder="Cari proyek atau chat" value={query} onChange={e => setQuery(e.target.value)} />}
    <div className="cs-scroll">
      {!needle && <>
        <nav aria-label="Navigasi Chat" className="cs-links">
          <button type="button" id="btn-new-chat" disabled={busy} onClick={() => void createChat()}><Icon name="new"/>New chat</button>
          <button type="button" aria-expanded={panel === 'bara'} onClick={() => toggle('bara')}><Icon name="bara"/>Bara
            {running && <span className="cs-count">1</span>}</button>
          {panel === 'bara' && <div className="cs-box">
            {activeJob ? <><small>Sedang berjalan</small>{renderThread(activeJob)}</> : <small>Tidak ada proses aktif.</small>}
            <button type="button" onClick={() => { useAppStore.getState().setChatAgentMode(!agentMode); setPanel(null); }}>
              {agentMode ? 'Nonaktifkan mode Agen' : 'Aktifkan mode Agen'}
            </button>
          </div>}
          <button type="button" aria-expanded={pandu} onClick={() => isTauriRuntime()?void invokeCommand("open_pandu").catch(e=>setError(String(e))):setPandu(!pandu)}><Icon name="pandu"/>Pandu</button>
          <button type="button" aria-expanded={panel === 'more'} onClick={() => toggle('more')}><Icon name="more"/>More</button>
          {panel === 'more' && <div className="cs-box">
            <button type="button" onClick={() => shortcut('documents')}>Lampirkan dokumen</button>
            <button type="button" onClick={() => shortcut('memory')}>Memori agen</button>
            <button type="button" onClick={() => shortcut('persona')}>Persona</button>
            <button type="button" onClick={() => shortcut('model')}>Pilih model</button>
          </div>}
        </nav>
      </>}
      {error && !editor && <p className="cs-error" role="alert">{error}</p>}
      {filter !== 'recent' && <section aria-label="Projects" className="cs-section">
        <div className="cs-label">
          <button type="button" aria-expanded={isOpen('projects')} onClick={() => fold('projects')}>Projects<Icon name="chevron"/></button>
          <button type="button" className="cs-icon" aria-label="Buat proyek baru" title="Buat proyek baru" onClick={newProject}>
            <Icon name="add"/>
          </button>
        </div>
        {isOpen('projects') && <>
          {groups.map(({ project, list }) => <div key={project.id}>
            <div className="cs-row cs-folder">
              <button type="button" title={project.name} aria-expanded={isOpen(project.id)} onClick={() => fold(project.id)}>
                <Icon name={isOpen(project.id) ? 'folder' : 'closed'}/><span>{project.name}</span>
              </button>
              <button type="button" className="cs-icon cs-reveal" title="Chat baru di proyek" disabled={busy}
                aria-label={'Chat baru di ' + project.name} onClick={() => void createChat(project.id)}><Icon name="new"/></button>
              {project.managed && <button type="button" className="cs-icon cs-reveal" aria-label={'Kelola proyek ' + project.name}
                onClick={() => edit({ kind: 'project', project }, project.name)}><Icon name="options"/></button>}
            </div>
            {isOpen(project.id) && <div className="cs-children">
              {list.length ? list.map(renderThread) : <button type="button" className="cs-empty" disabled={busy}
                onClick={() => void createChat(project.id)}>Mulai chat di sini</button>}
            </div>}
          </div>)}
          {!groups.length && (needle ? <p className="cs-empty">Tidak ada proyek yang cocok.</p> :
            <button type="button" className="cs-empty" onClick={newProject}><Icon name="folder"/>Buat proyek pertama</button>)}
        </>}
      </section>}
      {filter !== 'projects' && <section aria-label="Recents" className="cs-section">
        <div className="cs-label">
          <button type="button" aria-expanded={isOpen('recents')} onClick={() => fold('recents')}>Recents<Icon name="chevron"/></button>
        </div>
        {isOpen('recents') && (recent.some(matches) ? recent.filter(matches).map(renderThread) :
          <p className="cs-empty">{needle ? 'Tidak ada chat yang cocok.' : 'Belum ada chat di luar proyek.'}</p>)}
      </section>}
    </div>
    {panel === 'device' && <div className="cs-device">{device}</div>}
    <div className="cs-foot">
      <button type="button" className="cs-profile" aria-label={'Ubah profil ' + profile} onClick={() => edit({ kind: 'profile' }, profile)}>
        <span className="cs-avatar">{Array.from(profile).slice(0,2).join('').toUpperCase()}</span><span>{profile}</span>
      </button>
      <button type="button" className="cs-icon" aria-label="Status perangkat" title="Status perangkat" aria-expanded={panel === 'device'}
        onClick={() => toggle('device')}><Icon name="status"/></button>
      <button type="button" className="cs-icon" aria-label="Buka pengaturan" title="Pengaturan"
        onClick={() => useAppStore.getState().setActiveTab('settings')}><Icon name="settings"/></button>
    </div>
    {pandu && <Pandu close={() => setPandu(false)} />}
    {showEditor}
  </div>;
}
