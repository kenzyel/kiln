import {useSyncExternalStore} from 'react';
import type {ActiveModelInfo,DetectedEngine,LocalModelRecord} from '../types/kiln';

const key='kiln.chat.downloadedThroughKiln.v1';
const event='kiln-model-collection';
function read(){try{return localStorage.getItem(key) ?? '[]'}catch{return '[]'}}
function tags(raw:string):string[]{
  try{const list:unknown=JSON.parse(raw);return Array.isArray(list)?list.filter(t=>typeof t==='string'):[]}catch{return []}
}
function subscribe(cb:()=>void){
  window.addEventListener(event,cb);
  window.addEventListener('storage',cb);
  return ()=>{window.removeEventListener(event,cb);window.removeEventListener('storage',cb)};
}
export function useMyTags(){
  return tags(useSyncExternalStore(subscribe,read,()=> '[]'));
}
export function includeTag(tag:string,include:boolean){
  const next=new Set(tags(read()));
  if(include)next.add(tag);else next.delete(tag);
  localStorage.setItem(key,JSON.stringify([...next]));
  window.dispatchEvent(new Event(event));
}
export function isSystemTag(tag:string){
  return /^(kiln-|qwen3-vl:2b(?:-instruct)?$|qwen3:4b$)/i.test(tag);
}
export function myModels(local:LocalModelRecord[],engines:DetectedEngine[],included:string[]):ActiveModelInfo[]{
  const kiln=engines.find(e=>e.kind==='kilnEngine'&&e.status==='running');
  const ollama=engines.find(e=>e.kind==='ollama'&&e.status==='running');
  const items:ActiveModelInfo[]=[];
  for(const m of local){
    if(items.some(i=>i.id===m.id))continue;
    const loaded=kiln?.models.some(id=>id===m.id||id.toLowerCase()===m.name.toLowerCase());
    items.push({id:m.id,name:m.name,engine:'kilnEngine',local:true,baseUrl:loaded?kiln?.baseUrl:undefined,
      uncensored:m.isUncensored,supportsVision:m.supportsVision});
  }
  for(const id of new Set(included)){
    if(ollama?.models.includes(id))items.push({id,name:id,engine:'ollama',baseUrl:ollama.baseUrl,local:true,
      supportsVision:/vl|vision|llava|minicpm-v/i.test(id)});
  }
  return items;
}
