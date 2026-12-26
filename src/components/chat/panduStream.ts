import { Channel } from '@tauri-apps/api/core';
import { invokeCommand } from '../../lib/ipc';

type Phase = 'starting' | 'listening' | 'speech' | 'partial' | 'finishing';
export type VoiceHooks = {
  prepare: () => Promise<void>;
  phase: (state: Phase) => void;
  final: (text: string) => Promise<void>;
};

function voicedFrame(pcm: Int16Array) {
  return pcm.reduce((sum, x) => sum + x*x, 0) > pcm.length * (32768*.012)**2;
}

// Keep the same 400ms of pre-roll as the voice gate when Google is still
// finalizing. Never discard an utterance to make room for another one.
export function bufferFollowUp(queue: Int16Array[], pcm: Int16Array) {
  if (queue.length === 10 && !voicedFrame(pcm) && !queue.some(voicedFrame)) queue.shift();
  if (queue.length >= 75) return false;
  queue.push(pcm);
  return true;
}

// Retain 400ms of onset locally. Don't transmit silence between turns.
// A full pause closes the recognizer turn, never a fixed-length cutoff.
export function segmentVoice(push: (packet: Int16Array) => void, end: () => void) {
  const pre: Int16Array[] = [];
  let voiced = 0, quiet = 0, count = 0;
  return (pcm: Int16Array) => {
    const loud = voicedFrame(pcm);
    if (!count) {
      pre.push(pcm);
      if (pre.length > 10) pre.shift();
      voiced = loud ? voiced+1 : 0;
      if (voiced < 3) return;
      pre.forEach(push);
      count = pre.length;
      pre.length = 0;
    } else {
      push(pcm);
      count++;
    }
    quiet = loud ? 0 : quiet+1;
    if (quiet >= 14) {
      quiet = voiced = count = 0;
      end();
    } else if (count > 1250) {
      throw Error('Ucapan terlalu panjang. Tidak ada perintah yang dikirim. Coba bagi menjadi dua.');
    }
  };
}

export async function listenGoogle(signal: AbortSignal, hooks: VoiceHooks) {
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode)
    throw Error('Mikrofon atau audio langsung tidak tersedia.');
  hooks.phase('starting');
  const mic = await navigator.mediaDevices.getUserMedia({audio: true});
  let context: AudioContext | undefined;
  let id: string | undefined, closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let fail!: (e: unknown) => void;
  const lifetime = new Promise<never>((_, reject) => {fail = reject});
  const abort = () => fail(Error('Dihentikan'));
  const watchdog = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => fail(Error('Google belum merespons. Ulangi atau pilih Whisper lokal.')), ms);
  };
  try {
    signal.throwIfAborted();
    signal.addEventListener('abort', abort, {once:true});
    const audio = context = new AudioContext({sampleRate:16000});
    if (audio.sampleRate !== 16000) throw Error('Format suara tidak didukung.');
    const events = new Channel<string>();
    let waiting = false, speaking = false, queue = 0;
    // Retain the onset of a follow-up if the final transcript is still in
    // flight. Never dispatch buffered audio after cancellation or a timeout.
    const nextTurn: Int16Array[] = [];
    let sent = Promise.resolve();
    let open: Promise<unknown>;
    const send = (packet: string) => {
      if (++queue > 100) throw Error('Suara tertinggal. Perintah dibatalkan.');
      sent = sent.then(async () => {
        await open;
        if (!closed && !signal.aborted) await invokeCommand('google_audio',{id,packet});
        queue--;
      }).catch(fail);
    };
    const input = segmentVoice(pcm => {
      if (!speaking) {
        speaking = true;
        hooks.phase('speech');
      }
      send(btoa(String.fromCharCode(...new Uint8Array(pcm.buffer))));
    }, () => {
      waiting = true;
      hooks.phase('finishing');
      send('end');
      watchdog(6000);
    });
    events.onmessage = msg => {
      if (closed || signal.aborted) return;
      if (msg === 'ready' && !waiting) clearTimeout(timer);
      if (msg.startsWith('partial:') && speaking && !waiting) hooks.phase('partial');
      if (msg.startsWith('error:')) {
        fail(Error('Google Speech ('+msg.slice(6)+'). Ucapan tidak dijalankan. Silakan ulangi.'));
      }
      if (msg.startsWith('final:')) {
        const text = msg.slice(6).trim();
        if (!speaking || !waiting || !text) return fail(Error('Ucapan tidak lengkap.'));
        clearTimeout(timer);
        speaking = waiting = false;
        hooks.phase('listening');
        void hooks.final(text).catch(fail);
        try {
          while (nextTurn.length && !waiting && !signal.aborted) input(nextTurn.shift()!);
        } catch (e) { fail(e) }
      }
    };
    watchdog(10000);
    open = invokeCommand<string>('google_stt',{events}).then(key => {
      if (closed || signal.aborted) return invokeCommand('google_stop',{id:key});
      id = key;
    });
    const start = async () => {
      await Promise.all([audio.resume(), audio.audioWorklet.addModule(new URL('./panduInput.js',import.meta.url).href)]);
      if (closed || signal.aborted) return;
      const node = new AudioWorkletNode(audio,'pandu-input',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],channelCount:1,channelCountMode:'explicit'});
      node.onprocessorerror = () => fail(Error('Pemrosesan mikrofon terhenti.'));
      mic.getAudioTracks()[0].onended = () => fail(Error('Mikrofon terputus.'));
      node.port.onmessage = ({data}: MessageEvent<Int16Array>) => {
        if (closed || signal.aborted) return;
        if (waiting) {
          if (!bufferFollowUp(nextTurn, data)) return fail(Error('Google terlambat merespons. Perintah dibatalkan agar tidak dijalankan terlambat.'));
          return;
        }
        try { input(data) } catch(e) { fail(e) }
      };
      audio.createMediaStreamSource(mic).connect(node);
      node.connect(audio.destination); // processor only writes to its message port
      hooks.phase('listening');
      await hooks.prepare();
    };
    await Promise.race([lifetime, Promise.all([start(), open]).then(() => lifetime)]);
  } finally {
    closed = true;
    signal.removeEventListener('abort', abort);
    clearTimeout(timer);
    mic.getTracks().forEach(t => t.stop());
    void context?.close();
    if (id) void invokeCommand('google_stop',{id}).catch(()=>{});
  }
}
