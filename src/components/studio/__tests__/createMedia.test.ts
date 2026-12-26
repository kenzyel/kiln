import {expect,it,vi} from 'vitest';
import {createMedia} from '../createMedia';
import {invokeCommand} from '../../../lib/ipc';
import {useAppStore} from '../../../store/useAppStore';
import type {StudioGenerationRecord,WorkflowRequest} from '../../../types/kiln';

vi.mock('../../../lib/ipc',()=>({invokeCommand:vi.fn()}));

it('renders the clean panel art in order and assigns a separate sound to each clip',async()=>{
  const scenes=['a','b'].map((name,i)=>({still:name+'.png',seconds:i+2,motion:'pan '+name,sound:'rain '+name}));
  const asset={mimeType:'image/png',modelName:'Kiln Storyboard PNG',outputPath:'poster.png',paramsJson:JSON.stringify({version:1,scenes})} as StudioGenerationRecord;
  const calls:WorkflowRequest[]=[];
  const invoke=vi.mocked(invokeCommand);
  invoke.mockImplementation(async (cmd,args)=>{
    if(cmd==='comfy_get_status')return {status:'managedRunning'};
    if(cmd==='studio_generate'){
      calls.push((args as {req:WorkflowRequest}).req);
      return {id:String(calls.length)};
    }
    if(cmd==='studio_story_export')return {id:'film'};
    throw Error(cmd);
  });
  const opts={request:{kind:'video' as const,prompt:'',followUp:true},asset,signal:new AbortController().signal,status:vi.fn()};
  expect((await createMedia(opts)).id).toBe('film');
  expect(calls.map(c=>c.prompt)).toEqual(['rain a','rain b','pan a','pan b']);
  expect(calls.slice(2).map(c=>c.inputImage)).toEqual(['a.png','b.png']);
  expect(invoke).toHaveBeenCalledWith('studio_story_export',expect.objectContaining({shots:[
    {id:'3',seconds:2,narration:'',effect:'1'},{id:'4',seconds:3,narration:'',effect:'2'}
  ]}));
  expect(useAppStore.getState().studioBusy).toBe(false);
});

it('stops a cancelled request before starting the runtime',async()=>{
  const controller=new AbortController();
  controller.abort();
  vi.mocked(invokeCommand).mockClear();
  await expect(createMedia({request:{kind:'image',prompt:'cat',followUp:false},status:vi.fn(),signal:controller.signal})).rejects.toThrow();
  expect(invokeCommand).not.toHaveBeenCalled();
  expect(useAppStore.getState().studioBusy).toBe(false);
});
