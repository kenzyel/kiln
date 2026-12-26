import {useRef,useState} from 'react';
import {convertFileSrc} from '@tauri-apps/api/core';
import {invokeCommand} from '../../lib/ipc';
import {useAppStore} from '../../store/useAppStore';
import type {StudioGenerationRecord as Asset, WorkflowRequest} from '../../types/kiln';

import {readBoard,poster,type Board,type Panel} from './poster';
export {readBoard,type Board,type Panel} from './poster';
const key='kiln.imageboard.v1';
export function ImageBoard({initial,send,start,online}:{initial:string;send:(a:Asset)=>void;start:()=>Promise<void>;online:boolean}){
  const [brief,setBrief]=useState(initial);
  const [title,setTitle]=useState('');
  const [style,setStyle]=useState('Animasi 3D');
  const [count,setCount]=useState(5);
  const [seconds,setSeconds]=useState(3);
  const [portrait,setPortrait]=useState(true);
  const [voice,setVoice]=useState(false);
  const [status,setStatus]=useState('');
  const [error,setError]=useState('');
  const [draft,setDraft]=useState<Board|null>(()=>{try{return JSON.parse(localStorage.getItem(key)||'null');}catch{return null;}});
  const assets=useAppStore(s=>s.studioGenerations);
  const busy=useAppStore(s=>s.studioBusy);
  const boards=assets.filter(a=>readBoard(a));
  const [script,setScript]=useState("");
  const [editing,setEditing]=useState<Board|null>(null);
  function editPanel(index:number,fields:Partial<Panel>){
    if(!editing)return;
    setEditing({...editing,scenes:editing.scenes.map((s,i)=>i===index?{...s,...fields}:s)});
  }
  function move(index:number,delta:number){
    if(!editing)return;
    const scenes=editing.scenes.slice();
    const other=index+delta;
    [scenes[index],scenes[other]]=[scenes[other],scenes[index]];
    setEditing({...editing,scenes});
  }
  const [id,setId]=useState('');
  const selected=boards.find(a=>a.id===id)??boards[0];
  const stop=useRef(false);
  const running=useRef(false);
  function save(d:Board){setDraft(d);localStorage.setItem(key,JSON.stringify(d));}
  async function create(resume?:Board){
    const store=useAppStore.getState();
    if(store.studioBusy)return;
    store.setStudioBusy(true);stop.current=false;setError('');
    try{
      let b=resume;
      if(!b){
        setStatus('Menyusun alur, kamera dan suara...');
        const parts=await invokeCommand<Panel[]>('studio_story_plan',{storyboard:true,count,seconds,
          prompt:'Ikuti urutan cerita secara ketat. Semua caption dan arahan kamera dalam bahasa Indonesia. ' + brief+' / '+style+(voice?' / Narasi Indonesia':' / Tanpa dialog, tanpa narasi')});
        if(stop.current)return;
        b={brief,style,portrait,voice,version:1,scenes:parts.map(s=>({...s,still:'',seconds,narration:voice?s.narration:''}))};
        save(b);
      }
      for(let i=0;i<b.scenes.length;i++){
        if(stop.current)return;
        const s=b.scenes[i];
        if(s.still)continue;
        setStatus('Menggambar panel '+(i+1)+' / '+b.scenes.length);
        const req:WorkflowRequest={lane:'image',submode:'txt2img',checkpoint:'DreamShaper_8_pruned.safetensors',
          prompt:b.portrait?'vertical composition, full subject centered, wide framing, '+s.image.replace(/\d+:\d+ aspect ratio/gi,'9:16 aspect ratio'):s.image,negativePrompt:'text, caption, watermark, split screen, collage, logo',loras:[],steps:24,cfg:7,width:b.portrait?432:768,height:b.portrait?768:432};
        running.current=true;
        const still=await invokeCommand<Asset>('studio_generate',{req});
        running.current=false;
        b={...b,scenes:b.scenes.map((part,j)=>i===j?{...part,still:still.outputPath}:part)};
        save(b);
      }
      if(stop.current)return;
      setStatus('Menyimpan poster dan panel bersih...');
      const path=await poster(b,title.trim()||b.brief.split(/[.!?\n]/)[0].slice(0,64),style);
      const list=await invokeCommand<Asset[]>('studio_list_generations',{laneFilter:null});
      store.setStudioGenerations(list);
      setId(list.find(a=>a.outputPath===path)?.id||'');setEditing(null);
      setDraft(null);localStorage.removeItem(key);
    }catch(e){setError(String(e));}
    finally{setStatus('');running.current=false;store.setStudioBusy(false);}
  }
  return <section className="film"><header><div><strong>Image / Storyboard</strong>
    <small>{count} panel · {count*seconds} detik · {portrait?'9:16':'16:9'}</small></div>
    {status?<><span role="status">{status}</span><button onClick={()=>{stop.current=true;if(running.current)void invokeCommand('studio_cancel_job');}}>Stop</button></>:
      !online?<button onClick={()=>void start()}>Start ComfyUI</button>:
      <button disabled={busy||!brief.trim()||!!editing} className="primary" onClick={()=>void create()}>Buat storyboard</button>}</header>
    {error&&<p role="alert">{error}</p>}
    <fieldset disabled={busy}><div className="film-box">
      <label>Judul<input type="text" value={title} onChange={e=>setTitle(e.target.value)} placeholder="Opsional"/></label>
      <label>Ide cerita<textarea value={brief} onChange={e=>setBrief(e.target.value)} placeholder="Deskripsikan tokoh, tempat, aksi, suasana, dan akhir cerita..."/></label>
      <div className="film-row">
        <label>Panel <input type="number" min={1} max={24} disabled={!!editing} value={count} onChange={e=>setCount(Math.min(24,Math.max(1,Math.floor(+e.target.value))))}/></label>
        <label>Detik per panel <input type="number" min={1} max={30} disabled={!!editing} value={seconds} onChange={e=>setSeconds(Math.min(30,Math.max(1,Math.floor(+e.target.value))))}/></label>
        <select aria-label="Format video" value={portrait?'vert':'wide'} onChange={e=>setPortrait(e.target.value==='vert')}><option value="vert">9:16 Vertikal</option><option value="wide">16:9 Horizontal</option></select>
        <select aria-label="Gaya" value={style} onChange={e=>setStyle(e.target.value)}>{['Animasi 3D','Film realistis','Anime','Ilustrasi','Sesuai prompt'].map(t=><option key={t}>{t}</option>)}</select>
        <label><input type="checkbox" checked={voice} onChange={e=>setVoice(e.target.checked)}/> Narasi Indonesia</label>
      </div>
      <small>Efek suara mengikuti aksi tiap panel. Matikan narasi untuk film tanpa dialog.</small>
      {draft&&<button onClick={()=>void create(draft)}>Lanjutkan draf · {draft.scenes.filter(s=>s.still).length}/{draft.scenes.length}</button>}
    </div>
    {selected&&<div className="film-box"><div className="film-row">
      <select disabled={!!editing} aria-label="Storyboard tersimpan" value={selected.id} onChange={e=>setId(e.target.value)}>{boards.map(a=><option key={a.id} value={a.id}>{a.prompt}</option>)}</select>
      {!editing && <><button className="primary" onClick={()=>send(selected)}>Kirim ke Scene</button>
      <button onClick={()=>{const b=readBoard(selected);setScript("");setEditing(b);setTitle(selected.prompt);if(b){setBrief(b.brief);setVoice(b.voice);setCount(b.scenes.length);setSeconds(b.scenes[0].seconds);setPortrait(b.portrait);setStyle(b.style||'Sesuai prompt');}}}>Edit panel</button></>}
      <button onClick={()=>void invokeCommand('studio_open_outputs_folder')}>Buka folder PNG</button></div>
      {editing && <><small>Ubah urutan dan teks. Arahan gerak dan efek dapat diubah lagi di Scene. Kosongkan gambar dengan tombol Gambar ulang jika prompt visual berubah.</small>
      <details><summary>Tempel naskah untuk semua panel</summary>
        <label>Satu baris per panel. Nomor panel asal | Aksi | Kamera | Gerakan video | Suara
        <textarea rows={6} value={script} onChange={e=>setScript(e.target.value)} /></label>
        <button onClick={()=>{
          const rows=script.trim().split('\n').map(r=>r.split('|').map(t=>t.trim()));
          if(rows.length!==editing.scenes.length||new Set(rows.map(r=>Number(r[0]))).size!==rows.length||
            rows.some(r=>r.length!==5||r.some(t=>!t)||!Number.isInteger(+r[0])||!editing.scenes[+r[0]-1])){
            window.alert('Gunakan setiap nomor panel tepat sekali dan isi kelima kolom per baris.');return;
          }
          setEditing({...editing,scenes:rows.map(([id,caption,camera,motion,sound])=>({...editing.scenes[+id-1],caption,camera,motion,sound}))});
          setScript('');
        }}>Terapkan naskah</button>
      </details>
      {editing.scenes.map((s,i)=><article className="film-grid" key={i}>
        <div>{s.still&&<img src={convertFileSrc(s.still)} alt={'Panel '+(i+1)}/>}
          <div className="film-row"><strong>{i+1}</strong>
          <button disabled={!i} onClick={()=>move(i,-1)}>Naik</button>
          <button disabled={i===editing.scenes.length-1} onClick={()=>move(i,1)}>Turun</button>
          <button disabled={!s.still} onClick={()=>editPanel(i,{still:''})}>Gambar ulang</button></div>
        </div><div>
          <label>Aksi<input type="text" value={s.caption} onChange={e=>editPanel(i,{caption:e.target.value})}/></label>
          <label>Kamera<input type="text" value={s.camera} onChange={e=>editPanel(i,{camera:e.target.value})}/></label>
          <label>Prompt gambar<textarea value={s.image} onChange={e=>editPanel(i,{image:e.target.value})}/></label>
          <label>Gerakan video<textarea value={s.motion} onChange={e=>editPanel(i,{motion:e.target.value})}/></label>
          <label>Suara<input type="text" value={s.sound} onChange={e=>editPanel(i,{sound:e.target.value})}/></label>
        </div></article>)}
        <div className="film-row"><button className="primary" onClick={()=>void create({...editing,style,brief,portrait,voice})}>Simpan versi baru</button>
          <button onClick={()=>setEditing(null)}>Batal</button></div>
      </>}
      <img src={convertFileSrc(selected.outputPath)} alt={selected.prompt} style={{width:'100%',maxWidth:740,margin:'16px auto',display:'block'}}/></div>}
    </fieldset>
  </section>;
}
