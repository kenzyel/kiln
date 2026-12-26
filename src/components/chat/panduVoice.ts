import { createBrowserSpeechRecognition } from '../voice/browserSpeech';
import { invokeCommand } from '../../lib/ipc';

export function wav(samples: Float32Array) {
  const data = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const tag = (offset: number, text: string) => [...text].forEach((c,i) => data.setUint8(offset+i,c.charCodeAt(0)));
  tag(0,'RIFF'); data.setUint32(4,data.byteLength-8,true); tag(8,'WAVEfmt ');
  data.setUint32(16,16,true); data.setUint16(20,1,true); data.setUint16(22,1,true);
  data.setUint32(24,16000,true); data.setUint32(28,32000,true);
  data.setUint16(32,2,true); data.setUint16(34,16,true);
  tag(36,'data'); data.setUint32(40,samples.length*2,true);
  samples.forEach((s,i)=>data.setInt16(44+2*i,Math.max(-1,Math.min(1,s))*32767,true));
  let raw='';
  const bytes=new Uint8Array(data.buffer);
  for(let i=0;i<bytes.length;i+=8192) raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(raw);
}

export function speechGate(){
  let voiced=0, quiet=0;
  return (rms:number)=>{
    if(rms>=0.012){voiced++;quiet=0}
    else if(voiced<3)voiced=0;
    else quiet++;
    return {heard:voiced>=3,done:quiet>=15};
  };
}

export async function dictate(signal:AbortSignal, ready:(finish:()=>void)=>void,processing=()=>{}) {
  if(!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw Error('Mikrofon tidak tersedia. Gunakan teks.');
  if(!await invokeCommand<boolean>('pandu_voice_ready')) throw Error('Whisper lokal untuk bahasa Indonesia belum tersedia. Gunakan teks.');
  signal.throwIfAborted();
  const stream=await navigator.mediaDevices.getUserMedia({audio:true});
  let context:AudioContext|undefined;
  try {
    signal.throwIfAborted();
    context=new AudioContext();
    await context.resume();
    signal.throwIfAborted();
    const analyser=context.createAnalyser();
    analyser.fftSize=2048;
    context.createMediaStreamSource(stream).connect(analyser);
    const buffer=new Float32Array(analyser.fftSize);
    const gate=speechGate();
    let heard=false, offset=0;
    const recorder=new MediaRecorder(stream);
    const blob=await new Promise<Blob>((resolve,reject)=>{
      const chunks:Blob[]=[];
      const end=()=>{if(recorder.state==='recording')recorder.stop()};
      recorder.ondataavailable=e=>chunks.push(e.data);

      recorder.start();
      const began=performance.now();
      const poll=setInterval(()=>{
        analyser.getFloatTimeDomainData(buffer);
        const state=gate(Math.sqrt(buffer.reduce((total,x)=>total+x*x,0)/buffer.length));
        if(!heard&&state.heard)offset=Math.max(0,Math.floor((performance.now()-began-650)*16));
        heard=state.heard;
        if(state.done)end();
      },50);
      const timer=setTimeout(end,20000);
      const cleanup=()=>{clearInterval(poll);clearTimeout(timer);signal.removeEventListener('abort',end)};
      recorder.onerror=()=>{cleanup();reject(Error('Rekaman gagal.'))};
      signal.addEventListener('abort',end,{once:true});
      recorder.onstop=()=>{cleanup();resolve(new Blob(chunks))};
      ready(end);
    });
    stream.getTracks().forEach(t=>t.stop());
    signal.throwIfAborted();
    if(!heard)return "";
    processing();
    const audio=await new OfflineAudioContext(1,1,16000).decodeAudioData(await blob.arrayBuffer());
    const samples=audio.getChannelData(0).subarray(offset);
    if(!samples.some(s=>Math.abs(s)>.01)) throw Error('Suara belum terdengar.');
    signal.throwIfAborted();
    return await invokeCommand<string>('voice_transcribe_wav',{language:'id',audioBase64:wav(samples)});
  } finally {void context?.close();stream.getTracks().forEach(t=>t.stop())}
}

// Explicit opt-in only. Never substitute a network recognizer for local Whisper.
export async function browserDictation(signal:AbortSignal,ready:(finish:()=>void)=>void) {
  const speech=createBrowserSpeechRecognition();
  if(!speech) throw Error('Pengenalan suara browser tidak tersedia di WebView ini.');
  signal.throwIfAborted();
  return new Promise<string>((resolve,reject)=>{
    speech.lang='id-ID';
    speech.interimResults=false;
    speech.continuous=false;
    let text='';
    const abort=()=>{
      clearTimeout(timer);
      if(speech.abort)speech.abort();else speech.stop();
      reject(Error('Rekaman dihentikan.'));
    };
    const timer=setTimeout(abort,25000);
    speech.onresult=e=>{
      for(let i=0;i<e.results.length;i++)if(e.results[i].isFinal)text+=e.results[i][0].transcript;
    };
    speech.onerror=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);reject(Error('Pengenalan suara browser gagal. Gunakan teks.'))};
    speech.onend=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);resolve(text.trim())};
    signal.addEventListener('abort',abort,{once:true});
    try{speech.start();ready(()=>speech.stop())}
    catch(e){clearTimeout(timer);signal.removeEventListener('abort',abort);reject(e)}
  });
}
