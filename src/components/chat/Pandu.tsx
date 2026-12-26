import {useEffect,useRef,useState} from 'react';
import {Channel} from '@tauri-apps/api/core';
import {invokeCommand} from '../../lib/ipc';
import {dictate} from './panduVoice';
import {listenGoogle, type VoiceHooks} from './panduStream';
import './pandu.css';

const fastModel='qwen-3-5-4b-abliterated';
const largeModel='qwen3-vl-8b';
const modelPreference='pandu.visualModel';

const labels:Record<string,string>={Opening:'Membuka aplikasi',Running:'Bekerja',Reviewing:'Tinjau tindakan',Paused:'Dijeda',Ready:'Aktif',Listening:'Aktif',Terminated:'Berakhir'};
export function panduCaption(reply:string, busy:boolean){
 const content=reply.trimStart();
 // A tool call printed by the model is not evidence that it happened.
 if (/^(?:\x60{3}(?:json)?\s*)?(?:<tool_call>|\{\s*"(?:name|arguments|tool_calls?)"\s*:)/i.test(content)){
   return busy?'':'Model mengirim format tindakan tanpa jawaban. Hasil belum terverifikasi.';
 }
 if(busy && /^(?:\x60{1,3}(?:json)?\s*)?\{[^:]{0,18}$/.test(content))return '';
 return reply;
}
export function Pandu({close,native=false}:{close:()=>void;native?:boolean}){
 const [continuous,setContinuous]=useState(false);
 const [transcribing,setTranscribing]=useState(false);
 const [phase,setPhase]=useState<Parameters<VoiceHooks['phase']>[0]>('starting');
 const [settings,setSettings]=useState(false);
 const [provider,setProvider]=useState('local'),[remote,setRemote]=useState(''),[key,setKey]=useState('');
 const [stt,setStt]=useState(localStorage.getItem('pandu.stt')==='local'?'local':'google');
 const cloud=provider!=='local';
 const [models,setModels]=useState<{id:string;name:string}[]>([]);
 const [modelId,setModelId]=useState('');
 useEffect(()=>{
  if(!native)return;
  void invokeCommand<{id:string;name:string;engine:string;supportsVision:boolean;mmprojPath?:string}[]>('db_list_local_models').then(rows=>{
   const options=rows.filter(m=>m.engine==='kilnEngine'&&m.supportsVision&&m.mmprojPath);
   setModels(options);
   // Migrate the former 8B default. An explicit choice in this version wins on every launch.
   const legacy=localStorage.getItem('pandu.model');
   const saved=localStorage.getItem(modelPreference)??(legacy===largeModel?null:legacy);
   const choice=[saved,fastModel,largeModel].find(id=>options.some(m=>m.id===id));
   setModelId(choice??options[0]?.id??'');
  }).catch(e=>setAnswer(String(e)));
 },[native]);
 const [text,setText]=useState(''),[status,setStatus]=useState('Siap'),[answer,setAnswer]=useState('');
 const [active,setActive]=useState(false),[mic,setMic]=useState(false);
 const generation=useRef(0),recording=useRef<AbortController|null>(null),finish=useRef<(()=>void)|null>(null);
 const ref=useRef<HTMLDivElement>(null);
 function stop(){
  generation.current++;setContinuous(false);setTranscribing(false);recording.current?.abort();setMic(false);setActive(false);setStatus('Dihentikan');setAnswer('');
  if(native) void invokeCommand('pandu_stop').catch(e=>setAnswer(String(e)));
 }
 useEffect(()=>{
  function escape(e:KeyboardEvent){if(e.key==='Escape')stop()}
  window.addEventListener('keydown',escape);
  const observer=native && new ResizeObserver(()=>void invokeCommand('pandu_resize',{height:Math.ceil(ref.current!.getBoundingClientRect().height)}).catch(()=>{}));
  if(observer && ref.current)observer.observe(ref.current);
  return ()=>{if(observer)observer.disconnect();window.removeEventListener('keydown',escape);recording.current?.abort()};
 },[native]);
 async function send(value:string,prepare=false){
  if(!native || !ready || (!prepare && !value.trim()))return;
  const id=generation.current;
  const events=new Channel<string>();
  events.onmessage=msg=>{
   if(id!==generation.current)return;
   const data=msg.slice(msg.indexOf(':')+1);
   if(msg.startsWith('text:'))setAnswer(a=>(a+data).slice(-3000));
   if(msg.startsWith('outcome:')){
    if(data==='AppliedUnverified')setAnswer('Tindakan dijalankan, tetapi hasilnya belum terverifikasi.');
    if(data==='Failed')setAnswer('Tindakan gagal. Periksa aplikasi yang aktif.');
    if(data==='Completed')setAnswer(a=>a||'Tugas selesai.');
   }
   if(msg.startsWith('state:')){
    setStatus(labels[data]??data);
    if(['Reviewing','Paused','Editing'].includes(data))recording.current?.abort();
   }
   if(msg.startsWith('error:')||msg==='state:Terminated'){
    setContinuous(false);recording.current?.abort();setActive(false);setStatus('Berakhir');if(msg.startsWith('error:'))setAnswer(data);
   }
  };
  setSettings(false);setActive(true);if(!prepare){setAnswer('');setStatus('Memulai')}
  try{await invokeCommand(prepare?'pandu_prepare':'pandu_run',{modelId:cloud?remote.trim():modelId,cloud:cloud?{provider,key}:null,text:value.trim(),events});if(id===generation.current)setText('')}
  catch(e){if(id===generation.current){stop();setAnswer(String(e))}}
 }
 async function voice(){
  if(recording.current)return;
  const ctrl=new AbortController();recording.current=ctrl;setMic(true);
  async function final(result:string){
   if(ctrl.signal.aborted || !result.trim())return;
   if(/^(?:pandu[ ,]+)?(?:berhenti|stop|hentikan tugas)[.!?]*$/i.test(result.trim()))stop();
   else await send(result);
  }
  try{
   if(stt==='google'){
    await listenGoogle(ctrl.signal,{
      prepare:async()=>{if(!cloud&&!active&&!ctrl.signal.aborted)await send('',true)},
      phase:setPhase,final
    });
   }else{
    await final(await dictate(ctrl.signal,end=>{finish.current=end},()=>setTranscribing(true)));
   }
  }
  catch(e){if(!ctrl.signal.aborted){stop();setAnswer(String(e))}}
  finally{recording.current=null;finish.current=null;setMic(false);setTranscribing(false)}
 }
 const ready=cloud?!!remote.trim()&&!!key.trim():!!modelId;
 const busy=['Memulai','Membuka aplikasi','Bekerja','Tinjau tindakan'].includes(status);
 const caption=panduCaption(answer,busy);
 const voiceStatus=stt==='local'?(transcribing?'Menyalin…':'Mendengarkan'):({
  starting:'Menyiapkan mikrofon',listening:'Mendengarkan',speech:'Mendengar…',partial:'Suara masuk',finishing:'…'
 })[phase];
 const blocked=['Dijeda','Tinjau tindakan','Editing'].includes(status);
 useEffect(()=>{
  if(!continuous||mic||blocked||!ready)return;
  const timer=setTimeout(()=>void voice(),400);
  return ()=>clearTimeout(timer);
 },[continuous,mic,blocked,ready]);
 useEffect(()=>{
  if(!continuous)return;
  const timer=setTimeout(stop,900000);
  return ()=>clearTimeout(timer);
 },[continuous]);
 return <div ref={ref} className={'dd-pandu'+(continuous?' dd-caption':'')+(native?'':' dd-preview')}>
  <header data-tauri-drag-region><i aria-hidden="true">✦</i><strong>Pandu</strong><span data-voice={mic?phase:undefined} data-state={status}>{mic&&!blocked?(busy?'Bekerja · ':'')+voiceStatus:status}</span>
   {!busy&&!continuous&&<button aria-label="Pengaturan Pandu" disabled={mic} onClick={()=>setSettings(!settings)}>•••</button>}
   {(active||mic||continuous)&&<button onClick={stop}>Berhenti</button>}
   <button aria-label="Tutup Pandu" onClick={()=>{stop();close()}}>×</button>
  </header>
  {native&&!busy&&<section hidden={!settings} className="dd-options">
  <label>Mesin<select aria-label="Mesin" disabled={active||mic} value={provider} onChange={e=>{setProvider(e.target.value);setKey('');setRemote('')}}>
   <option value="local">Lokal · Kiln</option><option value="openai">Cloud · OpenAI</option><option value="gemini">Cloud · Gemini</option><option value="openrouter">Cloud · OpenRouter</option>
  </select></label>
  {cloud?<><input aria-label="ID model visual" disabled={active} placeholder="ID model visual" value={remote} onChange={e=>setRemote(e.target.value)}/><input type="password" autoComplete="off" disabled={active} placeholder="Kunci API" aria-label="Kunci API" value={key} onChange={e=>setKey(e.target.value)}/></>:<select aria-label="Model visual Pandu" disabled={active||mic} value={modelId} onChange={e=>{setModelId(e.target.value);localStorage.setItem(modelPreference,e.target.value)}}>
   {!models.length&&<option value="">Model visual belum tersedia</option>}
   {models.map(m=><option key={m.id} value={m.id}>{m.name}{m.id===fastModel?' · Cepat':''}</option>)}
  </select>}
  <label>Suara<select aria-label="Pengenal suara" disabled={mic} value={stt} onChange={e=>{setStt(e.target.value);localStorage.setItem('pandu.stt',e.target.value)}}><option value="google">Google · Langsung</option><option value="local">Whisper · Lokal</option></select></label>
  {active&&<small>Hentikan sesi untuk mengganti model.</small>}
  <small>Tekan Suara sekali. Setelah jeda, ucapan baru bisa mengubah tugas yang sedang berjalan. Berhenti mematikan mikrofon dan sesi.</small>
  </section>}
  {caption&&<p role="status">{caption}</p>}
  {status==='Dijeda'?<button onClick={()=>void send('/resume')}>Lanjutkan</button>:
   !busy&&!continuous&&<form onSubmit={e=>{e.preventDefault();void send(text)}}>
    <input aria-label="Perintah Pandu" disabled={continuous} placeholder="Mau dikerjakan apa?" value={text} onChange={e=>setText(e.target.value)} />
    <button type="button" disabled={!native||!ready||transcribing} onClick={()=>{if(mic)finish.current?.();else{setSettings(false);setContinuous(true);void voice()}}}>{mic?'Kirim kini':'Suara'}</button>
    <button disabled={!native||!ready||mic||!text.trim()}>Kirim</button>
   </form>}
  {!continuous&&<small>{!native?'Buka Kiln desktop untuk menggunakan DeskDive.':active?(continuous?'Ucapkan “berhenti” · ':'Desktop aktif · ')+(cloud?provider:'Lokal')+' · Esc untuk berhenti':(cloud?'Kirim layar dan instruksi ke '+provider+' · Biaya API mungkin berlaku. ':'Lokal · ')+(stt==='google'?'Suara dikirim langsung ke Google saat bicara. ':'Whisper lokal. ')+'Suara tetap mendengar saat bekerja. Suara atau Kirim mengizinkan kontrol desktop hingga 15 menit.'}</small>}
 </div>
}
