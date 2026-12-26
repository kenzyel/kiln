import type { WorkflowRequest } from '../../types/kiln';

export function soundRequest(prompt:string,seconds:number):WorkflowRequest {
  const checkpoint='stable-audio-open-1.0.safetensors';
  const steps=35, cfg=5;
  const seed=crypto.getRandomValues(new Uint32Array(1))[0];
  const graph={
    1:{class_type:'CheckpointLoaderSimple',inputs:{ckpt_name:checkpoint}},
    2:{class_type:'CLIPLoader',inputs:{clip_name:'t5-base.safetensors',type:'stable_audio',device:'default'}},
    3:{class_type:'CLIPTextEncode',inputs:{clip:['2',0],text:prompt}},
    4:{class_type:'CLIPTextEncode',inputs:{clip:['2',0],text:'speech, talking, voices, song, music, distortion'}},
    5:{class_type:'EmptyLatentAudio',inputs:{seconds:Math.max(seconds+0.5,4),batch_size:1}},
    6:{class_type:'KSampler',inputs:{seed,steps,cfg,sampler_name:'dpmpp_3m_sde_gpu',scheduler:'exponential',
      denoise:1,model:['1',0],positive:['3',0],negative:['4',0],latent_image:['5',0]}},
    7:{class_type:'VAEDecodeAudio',inputs:{samples:['6',0],vae:['1',2]}},
    8:{class_type:'SaveAudio',inputs:{audio:['7',0],filename_prefix:'kiln_foley'}},
  };
  return {lane:'music',submode:'custom_workflow',checkpoint,prompt,steps,cfg,seed,loras:[],
    width:0,height:0,durationSec:seconds,customWorkflowJson:JSON.stringify(graph)};
}
