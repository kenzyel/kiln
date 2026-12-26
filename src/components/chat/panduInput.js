// The Web Audio graph resamples mono input to 16 kHz. Keep packet timing on
// the audio thread even if the floating window is not focused.
class PanduInput extends AudioWorkletProcessor {
  constructor(){
    super();
    this.buf = new Int16Array(640);
    this.pos = 0;
  }
  process(inputs){
    const frame = inputs[0]?.[0];
    if(frame) for(const sample of frame){
      this.buf[this.pos++] = Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
      if(this.pos === this.buf.length){
        this.port.postMessage(this.buf, [this.buf.buffer]);
        this.buf = new Int16Array(640);
        this.pos = 0;
      }
    }
    return true;
  }
}
registerProcessor('pandu-input', PanduInput);
