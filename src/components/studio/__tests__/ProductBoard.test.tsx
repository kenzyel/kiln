import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useAppStore } from '../../../store/useAppStore';
import { invokeCommand } from '../../../lib/ipc';
import { Storyboard } from '../Storyboard';
import { adTiming, timeRange } from '../productBoard';

vi.mock('../../../lib/ipc', () => ({invokeCommand:vi.fn(), isTauriRuntime:()=>false}));
vi.mock('../productBoard', async importOriginal => ({
  ...await importOriginal<typeof import('../productBoard')>(),
  productReference:vi.fn(async (_path:string,i:number)=>'product-'+i+'.png'),
  saveSheet:vi.fn(async ()=>'board.png'),
}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.clearAllMocks();});

it('creates six product-based frames and sends separate clean images to Wan', async ()=>{
  const memory=new Map<string,string>();
  vi.stubGlobal('localStorage',{getItem:(k:string)=>memory.get(k),setItem:(k:string,v:string)=>memory.set(k,v)});
  const commands=vi.mocked(invokeCommand);
  const requests: {inputImage:string;frames:number;submode:string;width:number;height:number}[]=[];
  const data=adTiming.map((_,i)=>({image:'photo '+i,motion:'move '+i,narration:'Tes',caption:'Panel '+i}));
  commands.mockImplementation(async (cmd,args)=>{
    if(cmd==='studio_pick_image_file')return 'product.png';
    if(cmd==='studio_story_plan')return data;
    if(cmd==='studio_list_generations')return [];
    if(cmd==='studio_generate'){
      requests.push(args?.req as typeof requests[number]);
      return {id:String(requests.length),outputPath:'asset-'+requests.length+'.png',mimeType:'image/png',prompt:'test'};
    }
    if(cmd==='studio_story_export')return {id:'final',outputPath:'film.mp4',mimeType:'video/mp4',prompt:'test'};
    throw new Error(cmd);
  });
  useAppStore.setState({studioBusy:false,studioGenerations:[]});
  const result=vi.fn();
  render(<Storyboard visible online progress={null} start={async()=>{}} initialPrompt="" onResult={result}/>);
  fireEvent.click(screen.getByText('Iklan produk'));
  fireEvent.click(screen.getByText('Pilih foto produk'));
  await screen.findByText('Ganti foto');
  fireEvent.click(screen.getByText('/adcreative/storyboard'));
  await screen.findByText('Buka folder PNG');
  expect(timeRange(adTiming,5)).toBe('9 - 10 detik');
  expect(requests.map(r=>r.inputImage)).toEqual(adTiming.map((_,i)=>'product-'+i+'.png'));
  fireEvent.click(screen.getByRole('button',{name:/visual-hook/}));
  await waitFor(()=>expect(result).toHaveBeenCalledWith('final'));
  expect(requests.slice(6).map(r=>r.inputImage)).toEqual(adTiming.map((_,i)=>'asset-'+(i+1)+'.png'));
  expect(requests.slice(6).map(r=>r.frames)).toEqual([49,49,49,49,25,25]);
  expect(requests.slice(6).every(r=>r.width===576 && r.height===1024 && r.submode==='img2vid')).toBe(true);
  expect(memory.has('kiln.storyboard.v1')).toBe(false);
});
