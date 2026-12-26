import {afterEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import {Pandu,panduCaption} from '../Pandu';
import {invokeCommand} from '../../../lib/ipc';
import * as voice from '../panduVoice';
import * as live from '../panduStream';
import {wav} from '../panduVoice';
vi.mock('../../../lib/ipc',()=>({invokeCommand:vi.fn()}));
vi.mock('@tauri-apps/api/core',()=>({Channel:class{}}));
afterEach(()=>{cleanup();vi.clearAllMocks()});
it('starts from the composer and cancels via Escape',async()=>{
 vi.mocked(invokeCommand).mockResolvedValueOnce([{id:"qwen3-vl-8b",name:"Qwen3-VL 8B",engine:"kilnEngine",supportsVision:true,mmprojPath:"test"}]).mockResolvedValue(undefined);
 vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
 render(<Pandu native close={()=>{}}/>);
 fireEvent.click(screen.getByLabelText('Pengaturan Pandu'));
 await waitFor(()=>expect(screen.getByLabelText('Model visual Pandu')).toHaveValue('qwen3-vl-8b'));
 expect(screen.getByText(/Tekan Suara sekali/)).toBeInTheDocument();
 fireEvent.change(screen.getByRole('textbox'),{target:{value:'Buka Catatan'}});
 fireEvent.click(screen.getByText('Kirim'));
 await waitFor(()=>expect(invokeCommand).toHaveBeenCalledWith('pandu_run',expect.objectContaining({text:'Buka Catatan',modelId:'qwen3-vl-8b'})));
 fireEvent.keyDown(window,{key:'Escape'});
 expect(invokeCommand).toHaveBeenCalledWith('pandu_stop');
 expect(screen.getByText('Dihentikan')).toBeInTheDocument();
 vi.unstubAllGlobals();
});
it('keeps web preview inactive',()=>{
 render(<Pandu close={()=>{}}/>);
 expect(screen.getByRole('button',{name:'Suara'})).toBeDisabled();
});
it('encodes local audio',()=>expect(atob(wav(new Float32Array(8))).slice(0,4)).toBe('RIFF'));

it('keeps cloud explicit and sends the chosen model only on submit',async()=>{
 vi.mocked(invokeCommand).mockResolvedValueOnce([]).mockResolvedValue(undefined);
 vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
 render(<Pandu native close={()=>{}}/>);
 fireEvent.click(screen.getByLabelText('Pengaturan Pandu'));
 expect(screen.getByLabelText('Pengenal suara')).toHaveValue('google');
 fireEvent.change(screen.getByLabelText('Mesin'),{target:{value:'gemini'}});
 fireEvent.change(screen.getByLabelText('ID model visual'),{target:{value:'visual-test'}});
 fireEvent.change(screen.getByLabelText('Kunci API'),{target:{value:'dummy'}});
 fireEvent.change(screen.getByLabelText('Perintah Pandu'),{target:{value:'Lihat layar'}});
 expect(screen.getByText(/Kirim layar dan instruksi/)).toBeInTheDocument();
 expect(invokeCommand).not.toHaveBeenCalledWith('pandu_run',expect.anything());
 fireEvent.click(screen.getByText('Kirim'));
 await waitFor(()=>expect(invokeCommand).toHaveBeenCalledWith('pandu_run',expect.objectContaining({modelId:'visual-test',cloud:{provider:'gemini',key:'dummy'}})));
 vi.unstubAllGlobals();
});

it('ignores silence and brief spikes and waits for a full pause',()=>{
 const gate=voice.speechGate();
 gate(.05);
 for(let i=0;i<50;i++)expect(gate(0).heard).toBe(false);
 for(let i=0;i<10;i++)gate(.03);
 for(let i=0;i<14;i++)expect(gate(0).done).toBe(false);
 expect(gate(0).done).toBe(true);
});
it('accepts a correction while Running and stops on escape',async()=>{
 vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
 vi.mocked(invokeCommand).mockResolvedValueOnce([{id:'vl',name:'VL',engine:'kilnEngine',supportsVision:true,mmprojPath:'test'}]).mockResolvedValue(undefined);
 localStorage.setItem('pandu.stt','local');
 const spy=vi.spyOn(voice,'dictate').mockResolvedValueOnce('Buka catatan').mockResolvedValueOnce('Tulis halo');
 try{
 render(<Pandu native close={()=>{}}/>);
 await waitFor(()=>expect(screen.getByRole('button',{name:'Suara'})).toBeEnabled());
 fireEvent.click(screen.getByRole('button',{name:'Suara'}));
 const calls=()=>vi.mocked(invokeCommand).mock.calls.filter(c=>c[0]==='pandu_run');
 await waitFor(()=>expect(calls()).toHaveLength(1));
 const channel=(calls()[0][1] as any).events;

 act(()=>channel.onmessage('state:Running'));
 await waitFor(()=>expect(calls()).toHaveLength(2));
 expect(calls()[1][1]).toMatchObject({text:'Tulis halo'});
 fireEvent.keyDown(window,{key:'Escape'});
 channel.onmessage('state:Ready');
 await new Promise(r=>setTimeout(r,500));
 expect(spy).toHaveBeenCalledTimes(2);
 }finally{localStorage.removeItem('pandu.stt');spy.mockRestore();vi.unstubAllGlobals()}
});

it('streams PCM before the pause, ignores quiet and sends just one endpoint per utterance',()=>{
 const packets=vi.fn(),end=vi.fn(),feed=live.segmentVoice(packets,end);
 const quiet=new Int16Array(640),loud=new Int16Array(640).fill(2200);
 for(let i=0;i<40;i++)feed(quiet);
 feed(loud);feed(quiet);
 expect(packets).not.toHaveBeenCalled();
 for(let i=0;i<4;i++)feed(loud);
 expect(packets).toHaveBeenCalledTimes(11);
 for(let i=0;i<13;i++)feed(quiet);
 expect(end).not.toHaveBeenCalled();
 feed(loud);
 for(let i=0;i<25;i++)feed(quiet);
 expect(end).toHaveBeenCalledTimes(1);
});
it('retains the start of a follow-up without letting silence fill the queue',()=>{
 const pending:Int16Array[]=[],quiet=new Int16Array(640),sound=new Int16Array(640).fill(2200);
 for(let i=0;i<125;i++)expect(live.bufferFollowUp(pending,quiet)).toBe(true);
 expect(pending).toHaveLength(10);
 expect(live.bufferFollowUp(pending,sound)).toBe(true);
 for(let i=0;i<64;i++)expect(live.bufferFollowUp(pending,quiet)).toBe(true);
 expect(live.bufferFollowUp(pending,quiet)).toBe(false);
 expect(pending[10]).toBe(sound);
});
it('warms the local model but never sends partial speech as an action',async()=>{
 vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
 vi.mocked(invokeCommand).mockResolvedValueOnce([{id:'vl',name:'VL',engine:'kilnEngine',supportsVision:true,mmprojPath:'test'}]).mockResolvedValue(undefined);
 let hooks!:live.VoiceHooks;
 let signal!:AbortSignal;
 const spy=vi.spyOn(live,'listenGoogle').mockImplementation(async(s,h)=>{
   hooks=h;signal=s;
   await h.prepare();
   return new Promise<never>((_,reject)=>s.addEventListener('abort',()=>reject(Error('stopped'))));
 });
 try{
   render(<Pandu native close={()=>{}}/>);
   await waitFor(()=>expect(screen.getByRole('button',{name:'Suara'})).toBeEnabled());
   fireEvent.click(screen.getByRole('button',{name:'Suara'}));
   act(()=>hooks.phase('partial'));
   expect(invokeCommand).toHaveBeenCalledWith('pandu_prepare',expect.objectContaining({modelId:'vl'}));
   const commands=()=>vi.mocked(invokeCommand).mock.calls.filter(c=>c[0]==='pandu_run');
   expect(commands()).toHaveLength(0);
   await act(async()=>hooks.final('Buka catatan'));
   expect(commands()).toHaveLength(1);
   const channel=(vi.mocked(invokeCommand).mock.calls.find(c=>c[0]==='pandu_prepare')![1] as any).events;
   act(()=>channel.onmessage('state:Running'));
   await act(async()=>hooks.final('Tulis delapan'));
   expect(commands()[1][1]).toMatchObject({text:'Tulis delapan'});
   await act(async()=>hooks.final('Pandu, berhenti.'));
   expect(signal.aborted).toBe(true);
   await act(async()=>hooks.final('Jangan dijalankan'));
   expect(commands()).toHaveLength(2);
 }finally{spy.mockRestore();vi.unstubAllGlobals()}
});

it.each([null,'qwen3-vl-8b'])('prefers 4B over the previous default %s and remembers later changes', async saved=>{
 vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
 const models=['qwen3-vl-8b','qwen-3-5-4b-abliterated'].map(id=>({id,name:id,engine:'kilnEngine',supportsVision:true,mmprojPath:'test'}));
 vi.mocked(invokeCommand).mockResolvedValueOnce(models);
 if(saved)localStorage.setItem('pandu.model',saved);
 try{
   const panel=render(<Pandu native close={()=>{}}/>);
   await waitFor(()=>expect(screen.getByLabelText('Model visual Pandu')).toHaveValue('qwen-3-5-4b-abliterated'));
   fireEvent.change(screen.getByLabelText('Model visual Pandu'),{target:{value:'qwen3-vl-8b'}});
   panel.unmount();
   vi.mocked(invokeCommand).mockResolvedValueOnce(models);
   render(<Pandu native close={()=>{}}/>);
   await waitFor(()=>expect(screen.getByLabelText('Model visual Pandu')).toHaveValue('qwen3-vl-8b'));
 }finally{localStorage.removeItem('pandu.model');localStorage.removeItem('pandu.visualModel');vi.unstubAllGlobals()}
});

it('does not display raw action output as an answer or a success',()=>{
 const raw='{"name":"text","arguments":{"text":"biru"}}';
 expect(panduCaption(raw,true)).toBe('');
 expect(panduCaption(raw,false)).toContain('belum terverifikasi');
 expect(panduCaption('Biru',false)).toBe('Biru');
});
