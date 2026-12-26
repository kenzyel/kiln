import { readBoard } from './ImageBoard';
import { soundRequest } from './sceneSound';
import { trackingFrame, adTiming, adStages, productReference, saveSheet, timeRange } from './productBoard';
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { invokeCommand, isTauriRuntime } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import type { StudioGenerationRecord as Asset, StudioProgressEvent, WorkflowRequest } from '../../types/kiln';
import './Storyboard.css';

type Beat = { sound?:string; camera?:string; effect?:string; caption?: string; image: string; motion: string; narration: string };
type Scene = Beat & { seconds: number; linked: boolean; still: string; generated?: boolean; clip: string };
type Project = {
  continuous?:boolean; effects?:boolean;
  product?: string; fill?: boolean; portrait?: boolean; sheet?: string;
  brief: string; count: number; seconds: number; scenes: Scene[]; music: string;
  volume: number; voice: boolean; result: string;
};
const storageKey = 'kiln.storyboard.v1';
const blank = (seconds: number, linked: boolean): Scene => ({
  seconds, linked, image: '', motion: '', narration: '', still: '', clip: '',
});
const adKey = 'kiln.product.v1';
function load(ad=false): Project {
  try {
    const data = JSON.parse(localStorage.getItem(ad?adKey:storageKey) || 'null');
    if (data?.scenes?.length || (ad && typeof data?.product==='string')) {
      if (data.version !== 2) {
        data.result='';
        for (const scene of data.scenes) scene.clip='';
        data.version=2;
        localStorage.setItem(ad?adKey:storageKey,JSON.stringify(data));
      }
      return data;
    }
  } catch { /* Storage is optional in a browser preview. */ }
  if (ad) return {product:'',brief:'',portrait:true,count:6,seconds:2,scenes:[],music:'',volume:22,voice:true,result:''};
  return { brief: '', count: 2, seconds: 5, scenes: [blank(5, false), blank(5, true)],
    music: '', volume: 22, voice: true, result: '' };
}

export function changeScene(scenes: Scene[], index: number, patch: Partial<Scene>) {
  const next = scenes.slice();
  const current = scenes[index];
  const shot = { ...current, ...patch };
  if ('image' in patch && current.generated && current.image !== patch.image) shot.still = '';
  const changed = (!current.linked && !current.clip && shot.still !== current.still) || ['still','linked','seconds','motion'].some(key => key in patch);
  if (changed && !('clip' in patch)) shot.clip = '';
  next[index] = shot;
  if (changed || 'clip' in patch) {
    for (let i = index + 1; i < next.length && next[i].linked; i++) {
      next[i] = { ...next[i], clip: '' };
    }
  }
  return next;
}
const preview = (path: string) => isTauriRuntime() ? convertFileSrc(path) : path;
const name = (path: string) => path.split(/[\\/]/).pop();
const bounded = (s: string, max: number) => Math.max(1, Math.min(max, Math.floor(Number(s) || 1)));

export type StoryboardActions = { addAsset: (asset: Asset) => void };

export function Storyboard({ ref, online, start, onResult, initialPrompt, visible, progress }: {
  ref?: Ref<StoryboardActions>; visible: boolean; progress: StudioProgressEvent | null;
  online: boolean; start: () => Promise<void>; onResult: (id: string) => void; initialPrompt: string;
}) {
  const [project, setProject] = useState(()=>load());
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [script, setScript] = useState<string|null>(null);
  const [pending, setPending] = useState<Beat[] | null>(null);
  const [playing, setPlaying] = useState('');
  const stop = useRef(false);
  const rendering = useRef(false);
  const assets = useAppStore(s => s.studioGenerations);
  const busy = useAppStore(s => s.studioBusy);
  const selected = assets.find(a => a.id === project.result);
  const images = assets.filter(a => a.mimeType.startsWith('image/'));
  const videos = assets.filter(a => a.mimeType.startsWith('video/'));
  const audio = assets.filter(a => a.mimeType.startsWith('audio/'));
  const total = project.scenes.reduce((sum,s) => sum + s.seconds, 0);
  const done = project.scenes.filter(s => s.clip).length;
  const current = useRef(project);
  function save(fields: Partial<Project>) {
    const next = { ...current.current, version:2, result: '', ...fields };
    current.current = next;
    setProject(next);
    try { localStorage.setItem(next.product!==undefined?adKey:storageKey, JSON.stringify(next)); }
    catch { setError('Draft is available in memory only. Local storage is unavailable.'); }
  }
  const ad = project.product !== undefined;
  function switchMode(productMode:boolean) {
    if (busy || productMode===ad) return;
    const next=load(productMode);
    current.current=next;
    setProject(next);
    setError('');
    setPending(null);
    setPlaying('');
    setScript(null);
  }
  function chooseProduct(path:string,portrait=!!project.portrait) {
    if (!path) return;
    if (project.scenes.some(s=>s.still||s.clip) && !window.confirm('Reset this product board? Saved gallery files will remain.')) return;
    setScript(null);setPending(null);
    save({product:path,portrait,scenes:[],sheet:''});
  }
  async function browseProduct(){
    const path=await invokeCommand<string|null>('studio_pick_image_file',{audio:false});
    if(path) chooseProduct(path);
  }
  async function drawBoard(){
    for (let i=0;i<current.current.scenes.length;i++) {
      check();
      if (!current.current.scenes[i].still) await still(i);
    }
    await exportBoard();
  }
  async function exportBoard(){
    check();
    setStatus('Menyimpan storyboard...');
    const draft=current.current;
    const sheet=await saveSheet(draft.scenes,draft.brief.trim()||'Kiln / Iklan produk');
    save({sheet,result:draft.result});
    const list=await invokeCommand<Asset[]>('studio_list_generations',{laneFilter:null});
    useAppStore.getState().setStudioGenerations(list);
  }
  async function planProduct(){
    const draft=current.current;
    if (!draft.product) throw new Error('Pilih foto produk terlebih dahulu.');
    setStatus('Qwen3-VL membaca foto produk...');
    const prompt=draft.brief.replace(/^\s*\/?adcreative\/storyboard\s*/i,'').trim() ||
      'Buat iklan produk sinematik yang menonjolkan detail produk ini.';
    const beats=await invokeCommand<Beat[]>('studio_story_plan',{prompt,product:draft.product,count:6,seconds:2});
    check();
    if (draft.scenes.some(s=>s.image||s.clip||s.still)) { setPending(beats); return; }
    applyPlan(beats);
    if (online) await drawBoard();
  }
  async function visualHook(){
    const p=current.current;
    if(p.scenes.length!==6) throw new Error('Buat storyboard terlebih dahulu.');
    if(!p.sheet) await drawBoard();
    await finish();
  }
  useImperativeHandle(ref, () => ({addAsset}));
  function addAsset(asset:Asset) {
      const incoming=readBoard(asset);
      if(incoming){
        switchMode(false);
        save({brief:incoming.brief,portrait:incoming.portrait,count:incoming.scenes.length,seconds:incoming.scenes[0].seconds,
          continuous:false,voice:incoming.voice,effects:true,music:'',sheet:asset.outputPath,
          scenes:incoming.scenes.map(s=>({...s,clip:'',effect:'',linked:false}))});
        return;
      }
      const draft = current.current;
      if (asset.mimeType.startsWith('audio/')) {
        save({music:asset.outputPath});
        return;
      }
      if (draft.product !== undefined) switchMode(false);
      const scenes = current.current.scenes.slice();
      const empty = scenes.findIndex(s => !s.image && !s.still && !s.motion && !s.clip && !s.narration);
      const i = empty < 0 ? scenes.length : empty;
      scenes[i] = {
        ...blank(draft.seconds,false),
        ...(asset.mimeType.startsWith('video/') ? {clip:asset.id} : {still:asset.outputPath}),
      };
      save({scenes});
  }
  function patch(i: number, fields: Partial<Scene>) {
    const visualEdit = 'image' in fields || 'still' in fields || 'caption' in fields || 'seconds' in fields;
    if ('sound' in fields || 'seconds' in fields) fields.effect='';
    save({ scenes: changeScene(current.current.scenes, i, fields), ...(visualEdit ? {sheet:''}: {}) });
  }
  function remember(asset: Asset) {
    const store = useAppStore.getState();
    store.setStudioGenerations([asset, ...store.studioGenerations.filter(a => a.id !== asset.id)]);
  }
  function check() { if (stop.current) throw new Error('Stopped. Completed scenes are saved.'); }
  async function run(task: () => Promise<void>) {
    const store = useAppStore.getState();
    if (store.studioBusy) return;
    stop.current = false;
    store.setStudioBusy(true);
    setError('');
    setStatus('Preparing...');
    try { await task(); }
    catch (e) { setError(String(e)); }
    finally { rendering.current = false; store.setStudioBusy(false); setStatus(''); }
  }
  async function generate(req: WorkflowRequest) {
    check();
    if (!online) throw new Error('Start ComfyUI before generating media.');
    rendering.current = true;
    try {
      const asset = await invokeCommand<Asset>('studio_generate', { req });
      remember(asset);
      return asset;
    } finally { rendering.current = false; }
  }
  async function plan() {
    const { brief, count, seconds } = current.current;
    setStatus('Planning scenes with local Qwen3...');
    const beats = await invokeCommand<Beat[]>('studio_story_plan', { prompt: brief, count, seconds });
    check();
    if (current.current.scenes.some(s => s.motion || s.image || s.still || s.clip || s.narration)) {
      setPending(beats);
    } else applyPlan(beats);
  }
  function applyPlan(beats: Beat[]) {
    setScript(null);
    save({ sheet:'', scenes: beats.map((beat,i) => ({
      ...blank(ad?adTiming[i]:current.current.seconds, !ad && i > 0), ...beat,
      narration:ad && i>=4?'':beat.narration,
    })) });
    setPending(null);
  }
  async function still(i: number) {
    const scene = current.current.scenes[i];
    if (!scene.image.trim()) throw new Error('Add a still prompt for scene ' + (i+1));
    setStatus('Generating storyboard image ' + (i+1));
    const {product,portrait}=current.current;
    const reference=product ? await productReference(product,i,!!portrait,!!current.current.fill) : null;
    const asset = await generate({ lane: 'image', submode: reference?'img2img':'txt2img', prompt: scene.image,
      inputImage: reference, denoise: reference ? [0.26,0.36,0.47,0.43,0.35,0.22][i] : null,
      negativePrompt: reference ? 'duplicates, distorted, extra parts, watermark, caption, border' : null,
      checkpoint: 'DreamShaper_8_pruned.safetensors', width: portrait?432:768, height: portrait?768:432, steps: 24, cfg: 7, loras: [] });
    if (scene.linked || (!ad && scene.clip)) {
      const scenes = current.current.scenes.slice();
      scenes[i] = { ...scene, still: asset.outputPath, generated: true };
      save({ scenes, sheet:'', result: current.current.result });
    } else patch(i, { still: asset.outputPath, generated: true });
  }
  async function render(i: number) {
    const { scenes } = current.current;
    const s = scenes[i];
    if (!s.motion.trim()) throw new Error('Add a motion prompt for scene ' + (i+1));
    let source = s.still;
    if (i && s.linked) {
      if (!scenes[i-1].clip) throw new Error('Render the preceding scene first or turn off Continue.');
      setStatus('Reading the last frame of scene ' + i);
      source = await invokeCommand<string>('studio_story_frame', { id: scenes[i-1].clip, seconds: scenes[i-1].seconds });
    } else if (!source && s.image.trim()) {
      await still(i);
      source = current.current.scenes[i].still;
    }
    if(project.continuous && source && !s.linked) source=await trackingFrame(source,!!project.portrait);
    setStatus('Rendering Wan 2.2  /  ' + (i+1) + ' of ' + scenes.length);
    const asset = await generate({ lane: 'video', submode: source ? 'img2vid' : 'txt2vid',
      prompt: project.continuous ? (/\b(runs?|walks?|running|walking|berlari|berjalan)\b/i.test(s.motion)
        ? 'Camera rapidly dollies backwards at the same speed as the subject, moving away in a wide shot. '+s.motion
        : 'Wide establishing view, slow camera pullback. '+s.motion.replace(/slow dolly in/gi,'steady wide shot'))+'. Single uninterrupted tracking shot. Preserve the exact original character, fur markings, anatomy and prop proportions. Natural weight transfer, subtle breathing, smooth movement. Full body centered throughout, camera keeps distance with ample space around the subject.' : s.motion,
      ...(project.continuous?{negativePrompt:'cuts, zoom in, cropped head, cropped feet, morphing, duplicated limbs, flicker, sliding feet, sudden camera shake'}:{}), inputImage: source || null, checkpoint: 'wan2.2_ti2v_5B_fp16.safetensors',
      width: project.portrait?576:1024, height: project.portrait?1024:576, fps: 24, durationSec: s.seconds, frames: s.seconds * 24 + 1,
      steps: 20, cfg: 5, loras: [] });
    patch(i, {clip: asset.id});
  }
  async function makeEffect(i:number) {
    const shot=current.current.scenes[i];
    if(!shot.sound?.trim())throw new Error('Isi deskripsi suara untuk panel '+(i+1));
    setStatus('Membuat suara adegan '+(i+1)+'...');
    const asset=await generate(soundRequest(shot.sound,shot.seconds));
    patch(i,{effect:asset.id});
  }
  async function finish() {
    const p = current.current;
    if (p.scenes.some(s => s.clip && !videos.some(v => v.id === s.clip))) {
      throw new Error('A saved clip is missing. Select it again or render a new clip.');
    }
    if (p.scenes.some(s => !s.clip && !s.motion.trim())) throw new Error('Choose a clip or add motion for every scene.');
    if(p.effects)for(let i=0;i<p.scenes.length;i++){
      if(p.scenes[i].sound?.trim()&&!p.scenes[i].effect)await makeEffect(i);
    }
    for (let i=0;i<p.scenes.length;i++) {
      check();
      if (!current.current.scenes[i].clip) await render(i);
    }
    check();
    setStatus('Mixing audio and joining clips...');
    const shots = current.current.scenes.map(s => ({id:s.clip, effect:p.effects?s.effect:null, seconds:s.seconds, narration:p.voice ? s.narration : ''}));
    const film = await invokeCommand<Asset>('studio_story_export', { shots, portrait:!!p.portrait, music: p.music || null,
      volume:p.volume/100, prompt:p.brief || (ad?'Iklan produk / ':'Storyboard / ') + total + 's' });
    remember(film);
    save({ result:film.id });
    onResult(film.id);
  }
  async function browse(i?:number) {
    try {
      const path = await invokeCommand<string|null>('studio_pick_image_file',{audio:i === undefined});
      if (path) {
        if (i === undefined) save({music:path});
        else patch(i, {still:path, generated:false, linked:false});
      }
    } catch(e) { setError(String(e)); }
  }
  function remove(i:number) {
    const scenes = current.current.scenes.filter((_,k) => k !== i);
    if (scenes[i]?.linked) {
      save({ scenes:changeScene(scenes,i,{linked:i>0}) });
    } else save({ scenes });
  }
  async function listen(text:string) {
    setStatus('Synthesizing Indonesian narration...');
    const wav = await invokeCommand<string>('voice_synthesize_speech',{text,voiceId:'news-id'});
    setPlaying('data:audio/wav;base64,'+wav);
  }
  useEffect(() => () => { stop.current = true; }, []);
  if (!visible) return null;
  return <section className="film" data-testid="scene-builder" aria-label="Storyboard">
    <header>
      <div><strong>{ad?'Iklan produk':'Storyboard'}</strong><small>{done}/{project.scenes.length || 6} clips &nbsp; / &nbsp; {total||10}s &nbsp; / &nbsp; Wan 2.2 &middot; 24 fps</small></div>
      <button disabled={busy} onClick={()=>switchMode(!ad)}>{ad?"Storyboard biasa":"Iklan produk"}</button>
      {!online && <button onClick={() => void start()} disabled={busy}>Start ComfyUI</button>}
      {status ? <><span role="status">{status}
          {rendering.current && progress && progress.maxSteps > 0 && <small>Step {progress.step} / {progress.maxSteps}</small>}</span>
        {!status.startsWith('Mixing') && <button onClick={() => {
          stop.current = true;
          if (rendering.current) void invokeCommand('studio_cancel_job').catch(e => setError(String(e)));
        }}>Stop</button>}</> :
        <button className="primary" disabled={busy || !project.scenes.length || script!==null} onClick={() => void run(ad?visualHook:finish)}>
          {ad ? '/visual-hook' : done === project.scenes.length ? 'Export MP4' : 'Render & join'} &middot; {total||10}s</button>}
    </header>
    {error && <p role="alert">{error}</p>}
    {selected && <div className="film-result"><video src={preview(selected.outputPath)} controls />
      <small>Saved to Studio &middot; {name(selected.outputPath)}</small></div>}
    <fieldset disabled={busy}>
      {ad ? <>
        <div className="film-box ad-source">
          <div className="ad-photo">
            {project.product ? <img src={preview(project.product)} alt="Foto produk"/> : <span>Foto produk</span>}
            <button onClick={()=>void run(browseProduct)}>{project.product?'Ganti foto':'Pilih foto produk'}</button>
            <select aria-label="Foto dari Studio" value="" onChange={e=>chooseProduct(e.target.value)}>
              <option value="">Dari galeri Kiln</option>
              {images.filter(a=>a.modelName!=='Kiln Product Board').map(a=><option key={a.id} value={a.outputPath}>{a.prompt.slice(0,45)} / {a.id.slice(0,6)}</option>)}
            </select>
          </div>
          <div>
            <strong>01 &nbsp; Foto produk &rarr; storyboard</strong>
            <label>Konsep iklan<textarea aria-label="Konsep iklan" placeholder="Contoh: perakitan miniatur mobil, sorot roda dan lampu, suasana bengkel hangat." value={project.brief}
              onChange={e=>{setPending(null);save({brief:e.target.value,result:project.result});}}
              onKeyDown={e=>{
                if(e.key!=='Enter'||e.shiftKey||e.nativeEvent.isComposing)return;
                if(/^\s*\/adcreative\/storyboard\b/i.test(project.brief)){e.preventDefault();void run(planProduct);}
                else if(project.brief.trim()==='/visual-hook'){e.preventDefault(); void run(visualHook);}
              }}/></label>
            <div className="film-row">
              <button className="primary" disabled={!project.product} onClick={()=>void run(planProduct)}>/adcreative/storyboard</button>
              <select aria-label="Format iklan" value={project.portrait?'vertical':'wide'} onChange={e=>{
                const portrait=e.target.value==='vertical';
                if(project.product) chooseProduct(project.product,portrait); else save({portrait});
              }}><option value="vertical">9:16 Vertikal</option><option value="wide">16:9 Horizontal</option></select>
            </div>
            <label><input type="checkbox" checked={!!project.fill} onChange={e=>save({fill:e.target.checked})}/> Potong tengah untuk memenuhi bingkai</label>
            <small>6 panel &middot; 10 detik &middot; Foto dianalisis di perangkat ini. Periksa label dan bentuk produk sebelum membuat video.</small>
            {!online && <small>Aktifkan ComfyUI untuk membuat gambar dan video.</small>}
          </div>
        </div>
        {pending && <div className="film-box film-row">Ganti storyboard dengan rencana baru?
          <button onClick={()=>void run(async()=>{applyPlan(pending);if(online)await drawBoard();})}>Ganti panel</button>
          <button onClick={()=>setPending(null)}>Batal</button></div>}
        {project.scenes.length>0 && <div className="film-box">
          <div className="film-row"><strong>02 &nbsp; Periksa panel</strong>
            <button onClick={()=>setScript(project.scenes.map(s=>(s.caption||'')+' | '+s.narration).join('\n'))}>Edit naskah</button>
            <button onClick={()=>void run(drawBoard)}>{project.scenes.every(s=>s.still)?'Simpan PNG':'Lengkapi gambar'}</button>
            {project.sheet && <button onClick={()=>void invokeCommand('studio_open_outputs_folder').catch(e=>setError(String(e)))}>Buka folder PNG</button>}
          </div>
          {script!==null && <div>
            <label>Satu baris per panel. Pisahkan keterangan dan narasi dengan tanda |
              <textarea aria-label="Naskah panel" style={{minHeight:155}} value={script} onChange={e=>setScript(e.target.value)}/>
            </label>
            <div className="film-row">
              <button disabled={script.trim().split('\n').length!==6} onClick={()=>{
                const lines=script.trim().split('\n');
                save({sheet:'',scenes:project.scenes.map((s,i)=>{
                  const [caption,narration]=lines[i].split('|');
                  return {...s,caption:caption.trim(),narration:narration?.trim()??s.narration};
                })});
                setScript(null);
              }}>Terapkan naskah</button>
              <button onClick={()=>setScript(null)}>Batal</button>
            </div>
          </div>}
          <div className={project.portrait?"ad-grid vertical":"ad-grid"}>
            {project.scenes.map((s,i)=><div className="ad-card" key={i}>
              <button className="ad-frame" onClick={()=>document.getElementById('shot-'+i)?.scrollIntoView({block:'center'})}>
                {s.still ? <img alt={'Panel '+(i+1)} src={preview(s.still)}/> : <span>{adStages[i]}</span>}
                <b>{i+1} &nbsp; {timeRange(project.scenes.map(a=>a.seconds),i)}</b>
              </button>
              <input aria-label={'Keterangan '+(i+1)} value={s.caption||''} placeholder={adStages[i]} onChange={e=>patch(i,{caption:e.target.value})}/>
            </div>)}
          </div>
          <small>Klik panel untuk mengubah prompt, narasi atau gambar awal. Video memakai gambar bersih tanpa nomor dan tulisan. Aktifkan Continue hanya jika ingin memakai frame akhir klip sebelumnya.</small>
        </div>}
      </> : <>
      <div className="film-box">
        {images.some(a=>readBoard(a))&&<label>Impor storyboard dari Image <select value="" onChange={e=>{
          const a=images.find(img=>img.id===e.target.value);
          if(a)addAsset(a);
        }}><option value="">Pilih poster Kiln</option>{images.filter(a=>readBoard(a)).map(a=><option key={a.id} value={a.id}>{a.prompt}</option>)}</select></label>}
        <label>Story brief<textarea value={project.brief} placeholder="Ceritakan alur, tokoh, suasana, dan gerakan kamera..."
          onChange={e => {setPending(null);save({brief:e.target.value});}}/></label>
        <div className="film-row">
          {initialPrompt && <button onClick={() => save({brief:initialPrompt})}>Use Studio prompt</button>}
          <label>Scenes <input type="number" min={1} max={24} value={project.count}
            onChange={e => {setPending(null);save({count:bounded(e.target.value,24)});}}/></label>
          <label>Duration per new scene (s) <input type="number" min={1} max={30} value={project.seconds}
            onChange={e => {setPending(null);save({seconds:bounded(e.target.value,30)});}}/></label>
          <button disabled={!project.brief.trim()} onClick={() => void run(plan)}>Plan {project.count*project.seconds}s with Qwen3</button>
          <button onClick={() => void run(async()=> {
            for (let i=0;i<project.scenes.length;i++) {
              if (project.scenes[i].image.trim() && !project.scenes[i].still) await still(i);
            }
          })} disabled={!project.scenes.some(s=>s.image.trim()&&!s.still)}>Generate stills</button>
        </div>
        {pending && <div className="film-row">Replace the current timeline? Gallery files stay saved.
          <button onClick={() => applyPlan(pending)}>Replace scenes</button><button onClick={() => setPending(null)}>Keep draft</button></div>}
        <small>Review the plan before rendering. Still prompts use DreamShaper 8. New clips use Wan 2.2 5B.</small>
        <small>Draft saved locally. Each linked scene starts from the previous clip. Turn off Continue to use a new opening image.</small>
      </div>
      </>}
      {ad && project.scenes.length>0 && <small>03 &nbsp; Atur suara, lalu klik /visual-hook untuk merender dan menggabungkan adegan.</small>}
      <div className="film-box film-row">
        {!ad&&<label title="Gunakan gambar pertama dan lanjutkan dari bingkai akhir setiap klip. Mengganti mode melepas klip yang dipilih."><input type="checkbox" checked={!!project.continuous} onChange={e=>{
          const continuous=e.target.checked;
          save({continuous,scenes:project.scenes.map((s,i)=>({...s,linked:continuous&&i>0,clip:''}))});
        }}/> Jaga karakter · satu pengambilan</label>}
        {project.continuous&&<small>Gambar pertama menjadi acuan. Panel selanjutnya meneruskan gerakan melalui prompt.</small>}
        <label><input type="checkbox" checked={!!project.effects} onChange={e=>save({effects:e.target.checked})}/> Efek suara per adegan</label>
        <label><input type="checkbox" checked={project.voice} onChange={e=>save({voice:e.target.checked})}/> Indonesian voice</label>
        <select aria-label="Soundtrack" value={project.music} onChange={e=>save({music:e.target.value})}>
          <option value="">No background track</option>
          {project.music && !audio.some(a=>a.outputPath===project.music) && <option value={project.music}>{name(project.music)}</option>}
          {audio.map(a=><option key={a.id} value={a.outputPath}>{a.prompt.slice(0,50)}</option>)}
        </select>
        <button onClick={()=>void browse()}>Import audio</button>
        <label>Mix {project.volume}% <input type="range" min={0} max={100} value={project.volume} onChange={e=>save({volume:Number(e.target.value)})}/></label>
        <small>Export replaces clip audio. Piper news_tts uses training data under CC BY-NC-SA 4.0.</small>
        {playing && <audio controls autoPlay src={playing}/>}
      </div>
      {project.scenes.map((s,i)=>{
        const video = videos.find(v=>v.id===s.clip);
        return <article className="film-box" id={'shot-'+i} key={i}>
          <div className="film-row">
            <strong>{String(i+1).padStart(2,'0')}</strong>
            <label>Seconds <input aria-label={'Seconds '+(i+1)} type="number" min={1} max={30} value={s.seconds}
              onChange={e=>patch(i,{seconds:bounded(e.target.value,30)})}/></label>
            {i>0 && <label><input type="checkbox" checked={s.linked} onChange={e=>patch(i,{linked:e.target.checked})}/> Continue</label>}
            <select aria-label={'Video '+(i+1)} value={s.clip} onChange={e=>patch(i,{clip:e.target.value,linked:false})}>
              <option value="">Generate a new clip</option>
              {s.clip && !video && <option value={s.clip}>Missing clip</option>}
              {videos.map(v=><option key={v.id} value={v.id}>{v.prompt.slice(0,50)} / {v.id.slice(0,6)}</option>)}
            </select>
            <button onClick={()=>void run(()=>render(i))} disabled={!s.motion.trim()}>{s.clip?'Render again':'Render clip'}</button>
            {!ad && project.scenes.length>1 && <button className="remove" aria-label={'Remove scene '+(i+1)} onClick={()=>remove(i)}>Remove</button>}
          </div>
          <div className="film-grid">
            <div>
              {video ? <video controls preload="metadata" src={preview(video.outputPath)}/> : s.still ?
                <img alt={'Storyboard '+(i+1)} src={preview(s.still)}/> : <div className="film-empty">{s.linked?'Previous frame':'Text or image'}</div>}
              {video && s.still && <details>
                <summary>Storyboard still</summary>
                <img alt={'Storyboard '+(i+1)} src={preview(s.still)}/>
                <button onClick={()=>patch(i,{linked:false,clip:''})}>Use as opening frame</button>
              </details>}
              <select aria-label={'Image '+(i+1)} value={s.still} onChange={e=>patch(i,{still:e.target.value,generated:false,linked:false})}>
                <option value="">Choose a Studio photo</option>
                {s.still && !images.some(a=>a.outputPath===s.still) && <option value={s.still}>{name(s.still)}</option>}
                {images.map(a=><option key={a.id} value={a.outputPath}>{a.prompt.slice(0,44)} / {a.id.slice(0,6)}</option>)}
              </select>
              <div className="film-row"><button onClick={()=>void browse(i)}>Import</button>
                <button disabled={!s.image.trim()} onClick={()=>void run(()=>still(i))}>Make still</button></div>
            </div>
            <div>
              <label>{s.linked?'Still prompt / preview only':'Opening image prompt'}<textarea value={s.image} placeholder="Optional still description"
                onChange={e=>patch(i,{image:e.target.value})}/></label>
              {s.caption && <strong>{s.caption} {s.camera}</strong>}
              <label>Motion<textarea aria-label={'Scene '+(i+1)} value={s.motion} placeholder="Action, direction, camera..."
                onChange={e=>patch(i,{motion:e.target.value})}/></label>
              {project.effects && <>
                <label>Suara aksi dan lingkungan<input type="text" value={s.sound||''} placeholder="Contoh: rain tapping on a tin roof" onChange={e=>patch(i,{sound:e.target.value})}/></label>
                <button disabled={!s.sound?.trim()} onClick={()=>void run(()=>makeEffect(i))}>{s.effect?'Buat ulang suara':'Buat suara'}</button>
                {audio.filter(a=>a.id===s.effect).map(a=><audio key={a.id} controls src={preview(a.outputPath)}/>)}
              </>}
              <label>Narration &middot; ~{s.seconds*2} words<input type="text" value={s.narration} placeholder="Narasi bahasa Indonesia"
                onChange={e=>patch(i,{narration:e.target.value})}/></label>
              {s.narration && <button onClick={()=>void run(()=>listen(s.narration))}>Listen to voice</button>}
            </div>
          </div>
        </article>;
      })}
      {!ad && <button onClick={()=>save({scenes:[...project.scenes,blank(project.seconds,true)]})}>+ Add Scene</button>}
    </fieldset>
  </section>;
}

