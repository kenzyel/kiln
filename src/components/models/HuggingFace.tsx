import { useEffect, useRef, useState } from 'react';
import { invokeCommand } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import type { DownloadProgressEvent, HfGgufFile, LocalModelRecord } from '../../types/kiln';
import { PrismIcon } from '../PrismIcon';
import './huggingFace.css';

type Repository = { id: string; downloads: number; likes: number; gated?: boolean | string };
const count = new Intl.NumberFormat('en', {notation: 'compact', maximumFractionDigits: 1});
export function fileSize(bytes: number) {
  if (!bytes) return 'Ukuran belum tersedia';
  return bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(2) + ' GB' : (bytes / 1024 ** 2).toFixed(1) + ' MB';
}

export function HfDownload({ progress, installed }: {
  progress: Record<string, DownloadProgressEvent>;
  installed: () => void;
}) {
  const transfer = useAppStore(s => s.hfTransfer);
  if (!transfer) return null;
  const {file, stage, message} = transfer;
  const event = progress[file.modelId];
  const running = stage === 'downloading';
  const pct = event?.percent ?? 0;
  const stop = async () => {
    try {
      await invokeCommand('cancel_model_download', {catalogId:file.modelId});
    } catch (e) {
      if (useAppStore.getState().hfTransfer === transfer)
        useAppStore.setState({hfTransfer:{...transfer,message:String(e)}});
    }
  };
  return <div className="hf-transfer" role={stage==='error' ? 'alert' : 'status'}>
    <div>
      <strong>{file.filename}</strong>
      <p>{message || (event?.status==='verifying' ? 'Memeriksa integritas berkas…'
        : event?.status==='downloading' ? fileSize(event.downloadedBytes)+' / '+fileSize(event.totalBytes || file.sizeBytes)+' · '+Math.floor(pct)+'%'
        : 'Menghubungkan ke Hugging Face…')}</p>
      {running && <progress aria-label="Progres unduhan Hugging Face" max={100} value={pct || undefined} />}
    </div>
    {running ? <button disabled={!event || event.status==='completed'} onClick={() => void stop()}>Batalkan</button> : <>
      {stage==='done' && <button onClick={installed}>Lihat Installed</button>}
      <button aria-label="Tutup status unduhan" onClick={() => useAppStore.setState({hfTransfer:null})}>×</button>
    </>}
  </div>;
}

interface Props {
  initial: string;
  local: Map<string, LocalModelRecord>;
  installed: () => void;
  start: (file:HfGgufFile) => void;
  importLocal: () => void;
}

export function HuggingFace({ initial, local, installed, start, importLocal }: Props) {
  const [query, setQuery] = useState(initial);
  const [results, setResults] = useState<Repository[]>([]);
  const [files, setFiles] = useState<HfGgufFile[]>([]);
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const version = useRef(0);
  const downloading = useAppStore(s => s.hfTransfer?.stage === 'downloading');
  const vram = useAppStore(s => s.telemetry.vramTotalMb);
  const lookup = async (input:string, fromResult=false) => {
    const term = input.trim();
    if (!term) return;
    const request = ++version.current;
    const repo = term.includes('/');
    setBusy(repo ? 'Memeriksa berkas GGUF…' : 'Mencari model di Hugging Face…');
    setError('');
    setFiles([]);
    setFilter('');
    if (!fromResult) setResults([]);
    try {
      if (repo) {
        const data = await invokeCommand<HfGgufFile[]>('resolve_hf_gguf_files',{urlOrRepo:term});
        if (request !== version.current) return;
        if (data.length) setFiles(data);
        else setError('Repositori ini tidak memiliki file GGUF tunggal.');
      } else {
        const items = await invokeCommand<Repository[]>('search_hf_models',{query:term});
        if (request !== version.current) return;
        if (items.length) setResults(items);
        else setError('Model GGUF tidak ditemukan. Coba nama lain atau tempel tautan repositorinya.');
      }
    } catch(e) {
      if (request===version.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (request===version.current) setBusy('');
    }
  };
  useEffect(() => {
    if (initial) void lookup(initial);
    return () => { version.current++; };
  }, [initial]);

  const shown = files.filter(f => (f.filename+' '+f.quant).toLowerCase().includes(filter.trim().toLowerCase()));
  return <section className="hf-hub" aria-label="Hugging Face GGUF">
    <div className="hf-heading">
      <div><h2>Hugging Face</h2><p>Tambahkan model chat GGUF ke Kiln Engine. Pilih satu berkas lengkap.</p></div>
      <button onClick={importLocal}>Import .gguf</button>
    </div>
    <form onSubmit={e=>{e.preventDefault();void lookup(query);}}>
      <input type="search" aria-label="Cari model Hugging Face" autoFocus value={query} maxLength={1024}
        placeholder="Nama model, pemilik/repo, atau tautan .gguf"
        onChange={e=>{
          version.current++;
          setBusy(''); setError(''); setFiles([]); setResults([]); setQuery(e.target.value);
        }}/>
      <button className="hf-primary" disabled={!!busy || !query.trim()} type="submit">
        {query.includes('/') ? 'Lihat berkas' : 'Cari model'}
      </button>
    </form>
    {!files.length && !results.length && !busy && !error && <div className="hf-examples">
      <span>Coba cari</span>
      {['SmolLM2-135M','Qwen3','Gemma','Llama'].map(name=>
        <button key={name} onClick={()=>{setQuery(name); void lookup(name);}}>{name}</button>)}
    </div>}
    {busy && <p role="status">{busy}</p>}
    {error && <p role="alert">{error}</p>}
    {!!files.length && <div data-testid="hf-resolved-files">
      <div className="hf-heading">
        <div>
          {!!results.length && <button className="hf-back" onClick={()=>{setFiles([]);setFilter('');}}>← Hasil pencarian</button>}
          <h3>{files[0].repoId}</h3>
          <p>{filter ? shown.length+' dari ' : ''}{files.length} berkas · Chat membutuhkan memori tambahan untuk konteks.</p>
        </div>
        {files.length>1 && <input type="search" aria-label="Filter varian GGUF" placeholder="Filter, mis. Q4_K_M"
          value={filter} onChange={e=>setFilter(e.target.value)}/>}
      </div>
      {!shown.length && <p role="status">Varian ini tidak tersedia.</p>}
      <ul className="hf-files">{shown.map(f=>{
        const added = local.has(f.modelId);
        return <li key={f.modelId}>
          <b>{f.quant}</b>
          <div><strong>{f.filename}</strong>
            <p>{fileSize(f.sizeBytes)}{vram>0 && f.sizeBytes>vram*1024*1024 && ' · Melebihi VRAM, mungkin memerlukan RAM tambahan'}</p>
          </div>
          {added ? <button onClick={installed}>Installed ✓</button> :
            <button className="hf-primary" disabled={downloading} aria-label={'Unduh '+f.filename} onClick={()=>start(f)}>Unduh</button>}
        </li>;
      })}</ul>
    </div>}
    {!busy && !files.length && !!results.length && <div>
      <p>{results.length} repositori · Diurutkan berdasarkan jumlah unduhan</p>
      <ul className="hf-results">{results.map(r=><li key={r.id}>
        <button onClick={()=>void lookup(r.id,true)}>
          <PrismIcon name="models"/><strong>{r.id}</strong>
          {!!r.gated && <small>Akses terbatas</small>}
          <span>↓ {count.format(r.downloads)}　♡ {count.format(r.likes)}</span>
          <b>Lihat berkas →</b>
        </button>
      </li>)}</ul>
    </div>}
  </section>;
}
