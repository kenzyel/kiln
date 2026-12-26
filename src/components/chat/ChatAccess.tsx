import { useEffect, useRef, useState } from 'react';
import { invokeCommand } from '../../lib/ipc';

export type ChatWindow = {handle:number;pid:number;exe:string;title:string;width:number;height:number};
export type ChatTarget = ChatWindow & {readLabels?:boolean};
type Props = {
  target:ChatTarget|null;
  folder: string;
  suggestion: string;
  disabled: boolean;
  onGrant: (folder: string,target:ChatTarget|null) => Promise<void>;
};

export function ChatAccess({ folder, suggestion, disabled, onGrant,target }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [path,setPath] = useState('');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [windows,setWindows]=useState<ChatTarget[]>([]);
  const [read,setRead]=useState(false);
  const [choice,setChoice]=useState<ChatTarget|null>(null);
  useEffect(() => () => ref.current?.close(), []);
  async function open() {
    setPath(folder);
    setRead(false);
    setChoice(null);
    setWindows([]);
    setError('');
    if (!ref.current?.open) ref.current?.showModal();
    try {
      const available=await invokeCommand<ChatTarget[]>('chat_windows');
      setWindows(available);
      const present = (value?:ChatWindow|null) => available.find(w=>w.handle===value?.handle &&
        w.pid===value.pid && w.title===value.title && w.exe===value.exe && w.width===value.width && w.height===value.height);
      const primary = present(target);
      setChoice(primary ?? null);
      if (primary) setRead(!!target?.readLabels);
    } catch { setError('Daftar jendela tidak tersedia.'); }
  }
  async function choose() {
    try {
      const selected = await invokeCommand<string|null>('pick_workspace_folder');
      if(selected) setPath(selected);
    } catch(e) {setError(String(e));}
  }
  async function grant(value:string,window:ChatTarget|null=null) {
    setBusy(true);
    try {
      const selected = value ? await invokeCommand<string>('validate_chat_folder',{path:value}) : '';
      if(!ref.current?.open) return;
      await onGrant(selected, window ? {...window, readLabels:read} : null);
      ref.current?.close();
    } catch(e) {setError(String(e));}
    finally {setBusy(false);}
  }
  return <>
    <button type="button"  className="shrink-0 rounded-full border px-3 py-1 text-xs"
      style={{color:folder?'var(--accent-link)':'var(--text-secondary)',borderColor:'var(--border-subtle)'}}
      onClick={open} disabled={disabled} title={folder || 'Pilih folder atau jendela untuk Chat'}>
      {(folder||target) && '● '}{'Akses laptop'}
    </button>
    <dialog ref={ref} className="m-auto w-[520px] max-w-[92vw] max-h-[90vh] overflow-y-auto rounded-2xl border p-6 backdrop:bg-black/60"
      style={{background:'var(--bg-surface)',color:'var(--text-primary)',borderColor:'var(--border-subtle)'}}
      aria-label="Izin akses laptop">
      <h2 className="mb-3 text-lg font-semibold">{'Akses laptop'}</h2>
      <p className="mb-4 text-sm">Pilih folder yang boleh dibaca agen selama percakapan ini aktif. Isi berkas yang dibaca dapat dikirim ke model yang kamu pilih.</p>
      <div className="flex gap-2">
        <input className="min-w-0 flex-1 rounded-lg border p-2 text-sm" aria-label="Folder proyek"
          value={path} onChange={e=>setPath(e.target.value)} placeholder={suggestion||"Alamat lengkap folder"} />
        <button type="button" className="rounded-lg border px-3 text-sm" onClick={choose}>Pilih folder</button>
      </div>
      <p className="my-4 text-sm">Perubahan berkas dan setiap perintah terminal perlu persetujuan. Perintah terminal dapat menjangkau lokasi di luar folder ini.</p>
      <label className="block text-sm">Jendela untuk mouse dan keyboard
        <select className="my-2 w-full rounded-lg border p-2" style={{background:'var(--bg-surface)'}} value={choice?.handle??''}
          onChange={e=>{setRead(false);setChoice(windows.find(w=>String(w.handle)===e.target.value)??null)}}>
          <option value="">Tanpa kontrol aplikasi</option>
          {windows.map(w=><option key={w.handle} value={w.handle}>{w.exe} · {w.title} ({w.width}×{w.height})</option>)}
        </select>
      </label>
      <button type="button" className="mb-2 text-xs underline" onClick={open} disabled={busy}>Muat ulang daftar jendela</button>
      {choice&&<label className="my-2 block text-sm"><input type="checkbox" checked={read} onChange={e=>setRead(e.target.checked)}/> Izinkan baca teks dan ikon di jendela ini</label>}
      <p className="text-xs">Gambar jendela diproses lokal. Setiap langkah perlu izin.</p>
      {error&&<p role="alert" className="mt-3 text-sm" style={{color:'var(--status-err)'}}>{error}</p>}
      <div className="mt-6 flex justify-end gap-3 text-sm">
        {(folder||target)&&<button type="button" disabled={busy} className="mr-auto" onClick={()=>grant('')}>Cabut akses</button>}
        <button type="button" onClick={()=>ref.current?.close()}>Batal</button>
        <button type="button" className="rounded-lg px-3 py-2 disabled:opacity-50" disabled={busy||disabled||(!path.trim()&&!choice)}
          style={{background:'var(--accent)',color:'var(--accent-fg)'}} onClick={()=>grant(path.trim(),choice)}>{choice?'Izinkan jendela'+(path.trim()?' dan baca folder':''):'Izinkan baca'}</button>
      </div>
    </dialog>
  </>;
}
