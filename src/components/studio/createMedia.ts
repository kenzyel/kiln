import {invokeCommand} from '../../lib/ipc';
import {useAppStore} from '../../store/useAppStore';
import type {ComfyUiStatus, StudioGenerationRecord as Asset,WorkflowRequest} from '../../types/kiln';
import {poster,readBoard,type Board,type Panel} from './poster';
import {orderedBrief,panelTiming,type CreativeRequest} from './creativeIntent';
import {soundRequest} from './sceneSound';

type Options={
  request:CreativeRequest;
  asset?:Asset;
  reference?:string;
  seconds?:number;
  portrait?:boolean;
  sound?:boolean;
  signal:AbortSignal;
  status:(text:string)=>void;
};

export async function refreshMedia(){
  const list=await invokeCommand<Asset[]>('studio_list_generations',{laneFilter:null});
  if(list)useAppStore.getState().setStudioGenerations(list);
  return list;
}

async function referenceFile(data:string){
  if(!data.startsWith('data:image/'))return data;
  const img=new Image();
  img.src=data;
  await img.decode();
  const canvas=document.createElement('canvas');
  const scale=Math.min(1,1024/Math.max(img.width,img.height));
  canvas.width=Math.max(1,Math.round(img.width*scale));
  canvas.height=Math.max(1,Math.round(img.height*scale));
  canvas.getContext('2d')!.drawImage(img,0,0,canvas.width,canvas.height);
  return invokeCommand<string>('studio_save_board',{png:canvas.toDataURL().split(',')[1]});
}

export async function createMedia(opts:Options):Promise<Asset>{
  const store=useAppStore.getState();
  if(store.studioBusy)throw new Error('Tunggu proses kreatif yang masih berjalan.');
  store.setStudioBusy(true);
  const {request,asset,signal}=opts;
  const board=asset&&readBoard(asset);
  const brief=request.prompt;
  const portrait=opts.portrait??(/\b(9:16|vertikal|portrait|vertical)\b/i.test(brief)||(!/\b(16:9|horizontal|landscape)\b/i.test(brief)&&!!board?.portrait));
  const status=(text:string)=>{signal.throwIfAborted();opts.status(text);};
  async function generate(req:WorkflowRequest){
    signal.throwIfAborted();
    const result=await invokeCommand<Asset>('studio_generate',{req});
    const current=useAppStore.getState().studioGenerations;
    store.setStudioGenerations([result,...current.filter(a=>a.id!==result.id)]);
    signal.throwIfAborted();
    return result;
  }
  async function plan(count:number,seconds:number,prompt:string,product?:string){
    status('Menyusun adegan dan gerakan kamera…');
    const parts=await invokeCommand<Panel[]>('studio_story_plan',{storyboard:true,product,count,seconds,prompt});
    if(parts.length!==count)throw new Error('Rencana adegan belum lengkap. Coba lagi.');
    return parts;
  }
  function draw(prompt:string,width:number,height:number,inputImage?:string){
    return generate({lane:'image',submode:inputImage?'img2img':'txt2img',checkpoint:'DreamShaper_8_pruned.safetensors',
      inputImage,denoise:inputImage?(request.kind==='storyboard'?0.8:0.57):null,prompt,width,height,steps:24,cfg:7,loras:[],
      negativePrompt:'watermark, low quality, malformed hands, distorted anatomy'});
  }
  async function english(text:string){
    if(!text)return '';
    status('Menyiapkan arahan visual…');
    return (await invokeCommand<string>('studio_translate_prompt',{prompt:text}).catch(()=>''))||text;
  }
  try{
    status('Menyiapkan mesin lokal…');
    let runtime=await invokeCommand<ComfyUiStatus>('comfy_get_status');
    if(runtime?.status==='installedStopped')runtime=await invokeCommand<ComfyUiStatus>('comfy_start');
    if(runtime){
      store.setComfyStatus(runtime);
      if(!['managedRunning','externalRunning'].includes(runtime.status))throw new Error('Buka Studio untuk menyiapkan ComfyUI lokal terlebih dahulu.');
    }
    signal.throwIfAborted();
    const source=opts.reference?await referenceFile(opts.reference):asset?.mimeType.startsWith('image/')&&!board?asset.outputPath:undefined;
    if(request.kind==='image'){
      const translated=await english((source&&asset?'Original subject: '+asset.prompt+'. Changes: ':'')+brief);
      status(source?'Membuat versi baru…':'Menggambar…');
      const wide=/16:9|landscape|horizontal/i.test(brief);
      return await draw(translated,portrait?432:wide?768:512,portrait?768:wide?432:512,source);
    }
    if(request.kind==='storyboard'){
      const ordered=orderedBrief(brief);
      const timing=ordered?panelTiming(ordered.actions.length+' panel '+ordered.header):board&&!/\d+\s*(panel|adegan|detik|scene)/i.test(brief)?board.scenes.map(s=>s.seconds):panelTiming(brief);
      const story=board?board.brief+'\nRevisi: '+brief:brief;
      const parts:Panel[]=[];
      if(ordered){
        for(const [index,action] of ordered.actions.entries()){
          const [part]=await plan(1,timing[index],ordered.header.replace(/\d+\s*(panel|scene|adegan)\b/gi,'')+'\nOnly depict this action: '+action,source);
          parts.push({...part,caption:action.length<64?action:part.caption});
        }
      }else parts.push(...await plan(timing.length,timing[0],story+'\nUtamakan subjek dan tindakan yang diminta. Tulis image dalam bahasa Inggris, maksimum 38 kata. Mulai setiap image dengan subjek dan ciri utama, lalu aksi. Jangan mengulang pose dari foto acuan. Caption dan kamera dalam bahasa Indonesia.',source));
      const scenes:Panel[]=[];
      for(const [i,p] of parts.entries()){
        status('Menggambar panel '+(i+1)+' dari '+parts.length+'…');
        const focus=p.image.split(',')[0].trim();
        const visual=focus.length<88?'('+focus+':1.2)'+p.image.slice(focus.length):p.image;
        const img=await draw(visual+', single frame',portrait?432:768,portrait?768:432,source);
        scenes.push({...p,still:img.outputPath,seconds:timing[i]});
      }
      const style=story.match(/\b(animasi 3d|anime|ilustrasi|fantasi|sinematik|realistis|fotografi)\b/i)?.[0]||'Kiln';
      const voice=/\b(dengan narasi|pakai narasi|voiceover)\b/i.test(story);
      const b:Board={version:1,brief:story,style,scenes,portrait,voice};
      status('Menyusun poster…');
      const title=story.match(/[“"]([^”"]+)[”"]/)?.[1]||story.slice(0,62);
      const path=await poster(b,title,style);
      const result=(await refreshMedia()).find(a=>a.outputPath===path);
      if(!result)throw new Error('Poster belum muncul di galeri.');
      return result;
    }

    const seconds=opts.seconds??Number(brief.match(/(\d+)\s*(?:detik|seconds?|s)\b/i)?.[1]??5);
    const sound=opts.sound??!/(tanpa suara|tanpa audio|silent|mute)/i.test(brief);
    const direction=await english(brief);
    let scenes:Pick<Panel,'motion'|'still'|'seconds'|'sound'|'narration'>[];
    if(board){
      scenes=board.scenes.map(s=>({...s,motion:[s.motion,direction].filter(Boolean).join('. '),narration:board.voice?s.narration:''}));
    }else{
      if(seconds<1||seconds>120)throw new Error('Pilih durasi 1–120 detik.');
      const count=Math.ceil(seconds/5);
      const planParts=sound||count>1?await plan(count,Math.min(seconds,5),brief||'Animate the subject naturally',source):[];
      scenes=Array.from({length:count},(_,i)=>({
        still:i===0?source||'':'',motion:count===1?direction:planParts[i].motion,
        sound:planParts[i]?.sound||'',seconds:Math.min(5,seconds-i*5),narration:''
      }));
    }
    const effects:string[]=[];
    if(sound)for(const [i,s] of scenes.entries()){
      status('Membuat suara '+(i+1)+' dari '+scenes.length+'…');
      effects.push(s.sound?(await generate(soundRequest(s.sound,s.seconds))).id:'');
    }
    const shots:{id:string;effect:string|null;seconds:number;narration:string}[]=[];
    for(const [i,s] of scenes.entries()){
      status('Merender video '+(i+1)+' dari '+scenes.length+'…');
      const inputImage=s.still||(i?await invokeCommand<string>('studio_story_frame',{id:shots[i-1].id,seconds:shots[i-1].seconds}):undefined);
      const clip=await generate({lane:'video',submode:inputImage?'img2vid':'txt2vid',inputImage,
        prompt:s.motion||'Natural motion, steady camera',checkpoint:'wan2.2_ti2v_5B_fp16.safetensors',
        width:portrait?576:1024,height:portrait?1024:576,fps:24,durationSec:s.seconds,frames:s.seconds*24+1,steps:20,cfg:5,loras:[]});
      shots.push({id:clip.id,seconds:s.seconds,narration:sound?s.narration:'',effect:effects[i]||null});
    }
    status('Menyimpan video…');
    const film=await invokeCommand<Asset>('studio_story_export',{shots,portrait,music:null,volume:0,prompt:brief||board?.brief||'Video'});
    store.setStudioGenerations([film,...useAppStore.getState().studioGenerations]);
    return film;
  }finally{store.setStudioBusy(false);}
}
