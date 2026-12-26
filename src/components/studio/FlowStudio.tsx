import {useEffect,useRef,useState} from 'react';
import {convertFileSrc} from '@tauri-apps/api/core';
import {invokeCommand,isTauriRuntime,listenEvent} from '../../lib/ipc';
import {useAppStore} from '../../store/useAppStore';
import {createMedia,refreshMedia} from './createMedia';
import {readBoard} from './poster';
import {MediaModelsDrawer} from './MediaModelsDrawer';
import type {ComfyUiStatus,MediaCatalogEntry,MediaDownloadProgressEvent,StudioProgressEvent} from '../../types/kiln';
import {PrismIcon} from '../PrismIcon';

function Models(){
  const open=useAppStore(s=>s.mediaDrawerOpen);
  const setOpen=useAppStore(s=>s.setMediaDrawerOpen);
  const [catalog,setCatalog]=useState<MediaCatalogEntry[]>([]);
  const [downloads,setDownloads]=useState<Record<string,MediaDownloadProgressEvent>>({});
  const [error,setError]=useState('');
  const [deleting,setDeleting]=useState<string|null>(null);
  const reload=()=>invokeCommand<MediaCatalogEntry[]>('studio_get_media_catalog').then(setCatalog).catch(e=>setError(String(e)));
  useEffect(()=>{if(open)void reload();},[open]);
  useEffect(()=>{
    const pending=listenEvent<MediaDownloadProgressEvent>('media-download-progress',e=>setDownloads(d=>({...d,[e.id]:e})));
    return ()=>{void pending.then(off=>off());};
  },[]);
  async function action(cmd:string,catalogId:string){
    if(cmd==='studio_delete_media_bundle')setDeleting(catalogId);
    setError('');
    try{
      await invokeCommand(cmd,{catalogId});
      setDownloads(d=>{const next={...d};delete next[catalogId];return next;});
      await reload();
    }catch(e){setError(String(e));}finally{setDeleting(null);}
  }
  return <MediaModelsDrawer open={open} onClose={()=>setOpen(false)} catalog={catalog} downloads={downloads}
    error={error} deletingId={deleting} onDownloadBundle={id=>void action('studio_download_model_bundle',id)}
    onCancelDownload={id=>void action('studio_cancel_media_download',id)}
    onDeleteBundle={id=>void action('studio_delete_media_bundle',id)}/>;
}

export function FlowStudio(){
  const assets=useAppStore(s=>s.studioGenerations);
  const busy=useAppStore(s=>s.studioBusy);
  const filter=useAppStore(s=>s.studioGalleryFilter);
  const selectedId=useAppStore(s=>s.selectedMediaId);
  const selected=assets.find(a=>a.id===selectedId);
  const board=selected&&readBoard(selected);
  const [upload,setUpload]=useState('');
  const [prompt,setPrompt]=useState('');
  const [seconds,setSeconds]=useState(5);
  const [portrait,setPortrait]=useState(false);
  const [sound,setSound]=useState(true);
  const [status,setStatus]=useState('');
  const [error,setError]=useState('');
  const [step,setStep]=useState('');
  const controller=useRef<AbortController|null>(null);
  const image=upload||(selected?.mimeType.startsWith('image/')?selected.outputPath:'');
  const video=selected?.mimeType.startsWith('video/');
  const audio=selected?.mimeType.startsWith('audio/');
  const items=assets.filter(a=>filter==='all'||a.lane===filter);
  useEffect(()=>{
    if(!isTauriRuntime())return;
    void refreshMedia().catch(e=>setError(String(e)));
    void invokeCommand<ComfyUiStatus>('comfy_get_status').then(useAppStore.getState().setComfyStatus).catch(e=>setError(String(e)));
    const pending=listenEvent<StudioProgressEvent>('studio-progress',e=>{
      if(controller.current)setStep(e.maxSteps>0?Math.round(100*e.step/e.maxSteps)+'%':'');
    });
    return ()=>{void pending.then(off=>off());};
  },[]);
  function choose(id:string|null,path=''){
    setUpload(path);setError('');
    useAppStore.setState({selectedMediaId:id});
  }
  async function pick(){
    try {
      const path=await invokeCommand<string|null>('studio_pick_image_file',{audio:false});
      if(path)choose(null,path);
    }catch(e){setError(String(e));}
  }
  async function submit(){
    if(busy||controller.current)return;
    const abort=new AbortController();
    controller.current=abort;
    setError('');
    try{
      const result=await createMedia({request:{kind:'video',prompt:prompt.trim(),followUp:!!image},
        asset:image?selected:undefined,reference:upload||undefined,seconds,portrait:board?board.portrait:portrait,
        signal:abort.signal,sound,status:text=>{setStatus(text);setStep('');}});
      choose(result.id);setPrompt('');
      useAppStore.getState().setStudioGalleryFilter('all');
    }catch(e){setError(abort.signal.aborted?'Pembuatan dihentikan.':String(e));}
    finally{controller.current=null;setStatus('');setStep('');}
  }
  const chat=()=>useAppStore.getState().setActiveTab('chat');
  return <section data-testid="workspace-studio" className="flow" aria-label="Studio video">
    <header><h1>Studio video</h1>
      <div className="creative-actions">
        <button onClick={chat}><PrismIcon name="chat"/> Buat storyboard di Chat</button>
        <button onClick={()=>void invokeCommand('studio_open_outputs_folder').catch(e=>setError(String(e)))}>Buka folder</button>
      </div>
    </header>
    <div className="flow-stage">
      {image?<img src={convertFileSrc(image)} alt={selected?.prompt||'Gambar acuan'}/>:
       video?<video src={convertFileSrc(selected!.outputPath)} controls/>:
       audio?<audio src={convertFileSrc(selected!.outputPath)} controls/>:
       <div className="flow-empty"><PrismIcon name="video"/><h2>Apa yang ingin kamu gerakkan?</h2>
         <p>Mulai dari teks, unggah foto, atau pilih storyboard dari koleksi.</p>
         <button disabled={busy} onClick={pick}>＋ Tambah gambar</button>
       </div>}
       {(selected||upload)&&<button className="flow-clear" disabled={busy} onClick={()=>choose(null)}>Lepas ×</button>}
    </div>
    <div className="flow-prompt">
      {board&&<small>{board.scenes.length} panel · {board.scenes.reduce((t,s)=>t+s.seconds,0)} detik · {board.portrait?'9:16':'16:9'} · Mengikuti urutan storyboard</small>}
      <textarea aria-label="Arahan video" value={prompt} disabled={busy} onChange={e=>setPrompt(e.target.value)}
        placeholder={board?'Tambahkan arahan jika perlu, misalnya kamera bergerak perlahan…':image?'Ceritakan gerakannya, atau langsung buat video…':'Contoh: Perahu kayu berlayar perlahan di danau berkabut saat pagi.'}/>
      <div className="creative-actions">
        <button disabled={busy} onClick={pick}>＋ {image?'Ganti gambar':'Gambar'}</button>
        {!board&&<>
          <select aria-label="Rasio video" disabled={busy} value={portrait?'9:16':'16:9'} onChange={e=>setPortrait(e.target.value==='9:16')}><option>16:9</option><option>9:16</option></select>
          <select aria-label="Durasi video" disabled={busy} value={seconds} onChange={e=>setSeconds(+e.target.value)}>{[3,5,10,15].map(n=><option key={n} value={n}>{n} detik</option>)}</select>
        </>}
        <label><input type="checkbox" checked={sound} disabled={busy} onChange={e=>setSound(e.target.checked)}/> Suara</label>
        {status?<><span role="status">{status} {step}</span><button onClick={()=>{controller.current?.abort();void invokeCommand('studio_cancel_job').catch(()=>{});}}>Hentikan</button></>:
          <button className="creative-primary" disabled={busy||(!prompt.trim()&&!image)} onClick={submit}>{busy?'Sedang diproses…':'Buat video →'}</button>}
      </div>
      {error&&<p role="alert">{error}</p>}
    </div>
    <h2>Koleksi</h2>
    <div className="flow-strip">{items.map(a=><button type="button" key={a.id} title={a.prompt} aria-label={a.prompt} aria-pressed={a.id===selectedId}
      disabled={busy} onClick={()=>choose(a.id)}>
      {a.mimeType.startsWith('image/')?<img loading="lazy" src={convertFileSrc(a.outputPath)} alt=""/>:
      a.mimeType.startsWith('video/')?<video muted preload="metadata" src={convertFileSrc(a.outputPath)}/>:<PrismIcon name="music"/>}
      <span>{readBoard(a)?'Storyboard':a.mimeType.startsWith('video/')?'▶ Video':a.mimeType.startsWith('audio/')?'Audio':a.mimeType.startsWith('image/')?'Gambar':'3D'}</span>
    </button>)}{!items.length&&<small>Hasil dari Chat dan Studio akan muncul di sini.</small>}</div>
    <Models/>
  </section>;
}
