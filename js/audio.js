// Canal de regreso por sonido: el receptor pita, el emisor escucha con el micrófono.
export const F_ACK = 1900;   // "ya te vi, empieza"
export const F_DONE = 2900;  // "ya terminé, detente"

let ctx = null;
export function audioCtx() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function tone(freq, ms, at, gain = 0.5) {
  const c = audioCtx(), o = c.createOscillator(), g = c.createGain();
  const t0 = at, t1 = at + ms / 1000;
  o.type = 'sine'; o.frequency.value = freq;
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(gain, t0 + 0.02);
  g.gain.setValueAtTime(gain, t1 - 0.02);
  g.gain.linearRampToValueAtTime(0, t1);
  o.connect(g).connect(c.destination);
  o.start(t0); o.stop(t1 + 0.05);
}

export function beep(kind) {
  const c = audioCtx(), f = kind === 'done' ? F_DONE : F_ACK, t = c.currentTime + 0.05;
  for (let i = 0; i < 3; i++) tone(f, 300, t + i * 0.45);
}

export class ToneListener {
  constructor(onTone, onLevel) { this.onTone = onTone; this.onLevel = onLevel; this.counts = {}; this.cool = 0; }
  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    const c = audioCtx();
    this.src = c.createMediaStreamSource(this.stream);
    this.an = c.createAnalyser();
    this.an.fftSize = 4096; this.an.smoothingTimeConstant = 0;
    this.src.connect(this.an);
    this.buf = new Float32Array(this.an.frequencyBinCount);
    this.hz = c.sampleRate / this.an.fftSize;
    this.timer = setInterval(() => this.tick(), 30);
  }
  tick() {
    this.an.getFloatFrequencyData(this.buf);
    const now = performance.now();
    for (const f of [F_ACK, F_DONE]) {
      const b = Math.round(f / this.hz);
      const peak = Math.max(this.buf[b - 1], this.buf[b], this.buf[b + 1]);
      let noise = 0, n = 0;
      for (let k = 12; k < 50; k++) { noise += this.buf[b - k] + this.buf[b + k]; n += 2; }
      noise /= n;
      const snr = peak - noise;
      if (f === F_ACK && this.onLevel) this.onLevel(snr);
      if (snr > 20 && peak > -75) this.counts[f] = (this.counts[f] || 0) + 1; else this.counts[f] = 0;
      if (this.counts[f] >= 5 && now > this.cool) { // ~150 ms seguidos
        this.counts[f] = 0; this.cool = now + 1500;
        this.onTone(f === F_ACK ? 'ack' : 'done');
      }
    }
  }
  stop() {
    clearInterval(this.timer);
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }
}
