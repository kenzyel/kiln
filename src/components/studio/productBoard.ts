import { invokeCommand } from '../../lib/ipc';

export const adTiming = [2,2,2,2,1,1];
export const adStages = ['Pembuka','Detail','Aksi','Demonstrasi','Sorotan','Penutup'];

export function timeRange(durations: number[], index: number) {
  const start = durations.slice(0,index).reduce((n,d)=>n+d,0);
  return start + ' - ' + (start+durations[index]) + ' detik';
}

async function loadPhoto(path:string) {
  const png = await invokeCommand<string>('studio_product_photo',{path});
  const img = new Image();
  img.src = 'data:image/png;base64,' + png;
  await img.decode();
  return img;
}

function surface(width:number,height:number) {
  const canvas = document.createElement('canvas');
  canvas.width=width;
  canvas.height=height;
  const ctx=canvas.getContext('2d');
  if (!ctx) throw new Error('Cannot open storyboard canvas.');
  return ctx;
}

function save(ctx:CanvasRenderingContext2D,prompt:string|null) {
  const png=ctx.canvas.toDataURL('image/png').split(',')[1];
  return invokeCommand<string>('studio_save_board',{png,prompt});
}

// Prepare the actual reference, keeping the entire pack visible in the hero shots.
export async function productReference(path:string,index:number,portrait:boolean,fill=false) {
  const img=await loadPhoto(path);
  const [w,h]=portrait?[432,768]:[768,432];
  const ctx=surface(w,h);
  const draw=(scale:number)=>{
    const width=img.width*scale, height=img.height*scale;
    ctx.drawImage(img,(w-width)/2,(h-height)/2,width,height);
  };
  ctx.fillStyle='#151519';
  ctx.fillRect(0,0,w,h);
  ctx.filter='blur(22px) brightness(65%)';
  draw(Math.max(w/img.width,h/img.height)*1.2);
  ctx.filter='none';
  const zoom=[1,1.6,1.22,1.1,1.35,1][index] ?? 1;
  draw((fill ? Math.max : Math.min)(w/img.width,h/img.height)*zoom);
  return save(ctx,null);
}

export async function saveSheet(scenes:{still:string;seconds:number;caption?:string}[],title:string) {
  const first=await loadPhoto(scenes[0].still);
  const height=first.height>first.width?902:286;
  const pitch=height+116;
  const ctx=surface(1080,94+3*pitch);
  ctx.fillStyle='#111114';
  ctx.fillRect(0,0,1080,ctx.canvas.height);
  ctx.fillStyle='#ffdd46';
  ctx.font='bold 34px Segoe UI';
  ctx.fillText(title.split(/[.!?\n]/)[0].slice(0,60),30,58,1020);
  const durations=scenes.map(s=>s.seconds);
  for(let i=0;i<scenes.length;i++){
    const scene=scenes[i];
    const img=i===0?first:await loadPhoto(scene.still);
    const x=24+(i%2)*524, y=94+Math.floor(i/2)*pitch;
    ctx.fillStyle='#26262a';
    ctx.fillRect(x,y,508,pitch-16);
    const scale=Math.min(508/img.width,height/img.height);
    const w=img.width*scale,h=img.height*scale;
    ctx.drawImage(img,x+(508-w)/2,y+42+(height-h)/2,w,h);
    ctx.fillStyle='#ffdd46';
    ctx.fillRect(x,y,240,42);
    ctx.fillStyle='#111114';
    ctx.font='bold 23px Segoe UI';
    ctx.fillText((i+1)+'   /   '+timeRange(durations,i),x+12,y+29);
    ctx.fillStyle='#ffffff';
    ctx.font='600 22px Segoe UI';
    ctx.fillText((scene.caption||adStages[i]),x+16,y+height+80,476);
    ctx.strokeStyle='#ffdd46';
    ctx.lineWidth=3;
    ctx.strokeRect(x,y,508,pitch-16);
  }
  return save(ctx,'Storyboard / '+title);
}

// Preserve headroom and footroom when adapting a centred landscape shot.
export async function trackingFrame(path:string, portrait:boolean) {
  const img=await loadPhoto(path);
  const [w,h]=portrait?[576,1024]:[1024,576];
  const ctx=surface(w,h);
  const scale=Math.min(w/img.width*1.84,h/img.height*.84);
  const width=img.width*scale,height=img.height*scale;
  const x=(w-width)/2,y=(h-height)*.80;
  // Stretch the outer scenery, avoiding a second reflected subject.
  ctx.filter='blur(12px)';
  ctx.drawImage(img,0,0,img.width,8,x-30,-30,width+60,y+60);
  ctx.drawImage(img,0,img.height-8,img.width,8,x-30,y+height-30,width+60,h-height-y+60);
  if(x>0){
    ctx.drawImage(img,0,0,8,img.height,-30,-30,x+60,h+60);
    ctx.drawImage(img,img.width-8,0,8,img.height,w-x-30,-30,x+60,h+60);
  }
  ctx.filter='none';
  ctx.drawImage(img,x,y,width,height);
  const shadow=ctx.createLinearGradient(0,y+height-14,0,h);
  shadow.addColorStop(0,'rgba(12,9,5,0)');
  shadow.addColorStop(1,'rgba(12,9,5,0.95)');
  ctx.fillStyle=shadow;
  ctx.fillRect(0,y+height-14,w,h-y-height+14);
  return save(ctx,null);
}
