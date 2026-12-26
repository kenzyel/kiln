import {invokeCommand} from '../../lib/ipc';
import type {StudioGenerationRecord as Asset} from '../../types/kiln';
export type Panel={caption:string;camera:string;sound:string;motion:string;image:string;narration:string;still:string;seconds:number};
export type Board={style?:string;version:1;brief:string;portrait:boolean;voice:boolean;scenes:Panel[]};

export function readBoard(asset:Asset):Board|null{
  if(asset.modelName!=='Kiln Storyboard PNG')return null;
  try{
    const b=JSON.parse(asset.paramsJson);
    if(b.version===1 && b.scenes?.length && b.scenes.every((s:Panel)=>s.still&&s.motion&&s.seconds>0))return b;
  }catch{ /* Legacy image without a scene plan. */ }
  return null;
}

export async function poster(board:Board,title:string,style:string){
  const canvas=document.createElement('canvas');
  const n=board.scenes.length;
  canvas.width=1080;canvas.height=208+Math.ceil(n/2)*408+82;
  const c=canvas.getContext('2d')!;
  const yellow='#ffdc19';
  c.fillStyle='#080808';c.fillRect(0,0,1080,canvas.height);
  function line(text:string,x:number,y:number,w:number,size:number,color:string){
    c.fillStyle=color;c.textAlign='center';
    c.font='italic 900 '+size+'px Arial, sans-serif';
    c.fillText(text,x,y,w);
  }
  function box(x:number,y:number,w:number,h:number,r:number,color:string){
    c.fillStyle=color;c.beginPath();c.roundRect(x,y,w,h,r);c.fill();
  }
  c.fillStyle=yellow;
  for(let x=0;x<1100;x+=52){
    c.beginPath();c.moveTo(x,29);c.lineTo(x+22,0);c.lineTo(x+49,0);c.lineTo(x+27,29);c.fill();
  }
  box(20,81,130,90,9,'white');box(25,86,120,80,6,'#080808');
  c.save();c.translate(17,66);c.rotate(-0.18);
  for(let x=0;x<125;x+=25){c.fillStyle='white';c.fillRect(x,0,17,17);}
  c.restore();
  line('KILN',85,140,100,32,'white');
  line('STORYBOARD',510,119,646,88,'white');
  line(title,510,173,655,39,yellow);
  box(862,43,199,143,20,'#de1924');
  line('Durasi',961,84,175,33,'white');
  line(board.scenes.reduce((a,b)=>a+b.seconds,0)+' Detik',961,128,172,36,'white');
  line(board.portrait?'(9:16)':'(16:9)',961,166,160,30,'white');
  let t=0;
  for(const [i,s] of board.scenes.entries()){
    const img=new Image();
    img.src='data:image/png;base64,'+await invokeCommand<string>('studio_product_photo',{path:s.still});
    await img.decode();
    const wide=n%2===1 && i===n-1;
    const x=12+(i%2)*534,y=208+Math.floor(i/2)*408,w=wide?1056:522;
    box(x,y,w,396,21,yellow);box(x+6,y+6,w-12,384,16,'#080808');
    c.save();c.beginPath();c.roundRect(x+6,y+6,w-12,292,[16,16,0,0]);c.clip();
    const scale=Math.max((w-12)/img.width,292/img.height);
    if(scale/Math.min((w-12)/img.width,292/img.height)>1.12){
      c.save();
      c.filter='blur(16px) brightness(55%)';
      const bg=scale*1.18;
      c.drawImage(img,x+(w-img.width*bg)/2,y+152-img.height*bg/2,img.width*bg,img.height*bg);
      c.restore();
      const fit=Math.min((w-12)/img.width,292/img.height);
      const pw=img.width*fit,ph=img.height*fit;
      c.drawImage(img,x+(w-pw)/2,y+152-ph/2,pw,ph);
    } else c.drawImage(img,x+(w-img.width*scale)/2,y+152-img.height*scale/2,img.width*scale,img.height*scale);
    c.restore();
    c.fillStyle=yellow;c.fillRect(x+6,y+298,w-12,3);
    box(x+9,y+10,214,47,22,yellow);
    line((i+1)+'    '+t+'–'+(t+s.seconds)+' Detik',x+116,y+44,195,27,'black');
    t+=s.seconds;
    line(s.caption,x+w/2,y+337,w-28,29,'white');
    line(s.camera,x+w/2,y+375,w-28,28,yellow);
  }
  box(12,canvas.height-78,1056,68,20,yellow);
  line(style+'  •  '+(board.voice?'Narasi Indonesia':'Tanpa dialog'),540,canvas.height-30,1008,36,'black');
  return invokeCommand<string>('studio_save_board',{png:canvas.toDataURL().split(',')[1],prompt:title,board});
}

