(() => {
 const call=(cmd,args)=>window.__TAURI_INTERNALS__.invoke(cmd,args);
 const trace=status=>call('sandbox_trace',{status});
 const report=(ok,reason)=>call('sandbox_report',{ok,reason,decisions:0});
 const panel=document.querySelector('.dd-pandu');
 const notes=__NOTES__, checkReply=__REPLY__, google=__GOOGLE__;
 const audio=new AudioContext();
 const stream=audio.createMediaStreamDestination();
 const clips=[__AUDIO__,__SECOND__,__SCREEN__,__FOLLOW_UP__];
 const firstTurn=__SCREEN_FIRST__ ? 2 : 0;
 let turn=firstTurn,whenEnded=0,started=0,early=false,seen=false,first=false,finished=false,last='',testTimer;
 const fail=msg=>{if(!finished){finished=true;report(false,msg)}};
 const play=async()=>{
   const buf=await audio.decodeAudioData(Uint8Array.from(atob(clips[turn]),c=>c.charCodeAt(0)).buffer);
   const source=audio.createBufferSource();
   source.buffer=buf;
   source.connect(stream);
   await audio.resume();
   // Use the final non-quiet sample as the endpoint, not Piper's trailing silence.
   const values=buf.getChannelData(0);
   let i=values.length-1;
   while(i>0 && Math.abs(values[i])<.012)i--;
   started=performance.now()+450;
   whenEnded=started+1000*i/buf.sampleRate;
   seen=first=early=false;
   trace('speech '+(turn+1)+' lasts '+Math.round(whenEnded-started)+' ms');
   source.start(audio.currentTime+.45);
 };
 Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{
   await play();
   return stream.stream;
 }});
 panel.querySelector('[aria-label="Pengaturan Pandu"]').click();
 const choice=panel.querySelector('[aria-label="Model visual Pandu"]');
 if(notes || (checkReply && '__TEST_MODEL__'==='qwen3-vl-8b')){
   choice.value='__TEST_MODEL__';
   choice.dispatchEvent(new Event('change',{bubbles:true}));
 }
 if(checkReply && choice.value!=='__TEST_MODEL__')return fail('Unexpected voice model '+choice.value);
 trace('model '+choice.value);
 const stt=panel.querySelector('[aria-label="Pengenal suara"]');
 stt.value=google?'google':'local';stt.dispatchEvent(new Event('change',{bubbles:true}));
 setTimeout(()=>panel.querySelector('form button[type=button]').click(),200);
 const poll=setInterval(()=>{
   const state=panel.querySelector('header span');
   const label=state.dataset.state;
   const reply=panel.querySelector('p')?.textContent||'';
   const status=state.textContent+' '+label+' '+reply;
   const now=performance.now(), elapsed=Math.round(now-whenEnded);
   if(status!==last)trace((started?elapsed+'ms ':'')+status.slice(0,190));
   last=status;
   if(finished)return;
   if(label==='Berakhir'||label==='Dihentikan'||(label==='Siap'&&reply)){
     clearInterval(poll);fail(status.slice(0,240));return;
   }
   if(!started)return;
   if(state.dataset.voice==='partial' && !early && elapsed<0){early=true;trace('interim before end '+elapsed+'ms')}
   if(state.dataset.voice==='finishing'||label==='Memulai'||(!google&&state.textContent.includes('Menyalin')))seen=true;
   if(seen && reply && !first && reply!==previousAnswer){
     trace('first visible reply '+elapsed+'ms');first=true;
   }
   if(elapsed>95000) return fail('No reply: '+status);
   if(testTimer || (!seen && google))return;
   const matches=checkReply
     ? [/tokyo|tokio/i,/\b15\b|lima belas/i,/^\s*biru[.!]?\s*$/i,/^\s*blue[.!]?\s*$/i][turn].test(reply)
     : notes ? /audio-verified/.test(reply)||label==='Aktif'&&reply.length>0 : /hijau|green/i.test(reply);
   if(matches && label==='Aktif' && first){
     if(checkReply && !early)return fail('No interim result before endpoint');
     trace('verified '+reply.slice(0,150)+' after '+elapsed+'ms; early='+early);
     previousAnswer=reply;
     testTimer=setTimeout(()=>{
       testTimer=null;
       if(checkReply && turn+1<clips.length){turn++;void play().catch(e=>fail(String(e)));return}
       clearInterval(poll);
       const stop=Array.from(panel.querySelectorAll('header button')).find(b=>b.textContent==='Berhenti');
       if(!stop)return fail('stop missing');
       stop.click();
       setTimeout(()=>{
         const stopped=panel.querySelector('header span').dataset.state==='Dihentikan'
            && stream.stream.getAudioTracks().every(t=>t.readyState==='ended');
         finished=true;
         report(stopped,'turns='+(turn-firstTurn+1)+' stopped='+stopped+' reply='+reply.slice(0,150));
       },350);
     },1300);
   }else if((notes && label==='Bekerja' && turn===0 && google && seen && !reply && state.dataset.voice==='listening')){
     turn++;void play().catch(e=>fail(String(e)));
   }else if(label==='Aktif' && first && elapsed>15000){fail('Unexpected answer: '+reply)}

 },25);
 let previousAnswer='';
})();
