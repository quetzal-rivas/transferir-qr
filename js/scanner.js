// Lee QR desde la cámara lo más rápido posible.
// Usa BarcodeDetector nativo si existe (Android, macOS, ChromeOS); si no, ZXing en WebAssembly
// repartido en varios workers para procesar varios cuadros en paralelo.

export async function nativeAvailable() {
  try {
    return 'BarcodeDetector' in window && (await BarcodeDetector.getSupportedFormats()).includes('qr_code');
  } catch { return false; }
}

export class Scanner {
  constructor(video, onText) {
    this.video = video; this.onText = onText;
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.stats = { cam: 0, tried: 0, read: 0, dropped: 0 };
    this.running = false; this.inflight = 0;
  }
  async init(engine) {
    this.engine = engine;
    if (engine === 'native') {
      this.det = new BarcodeDetector({ formats: ['qr_code'] });
      this.maxInflight = 2;
    } else {
      const n = Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) - 2));
      this.workers = [];
      const readies = [];
      for (let i = 0; i < n; i++) {
        const w = new Worker('js/zxing-worker.js');
        w.busy = true;
        readies.push(new Promise((res, rej) => {
          w.onmessage = (e) => {
            if ('ready' in e.data) { w.busy = false; e.data.ready ? res() : rej(new Error(e.data.error)); return; }
            w.busy = false; this.inflight--;
            if (e.data.text) { this.stats.read++; this.onText(e.data.text); }
          };
        }));
        this.workers.push(w);
      }
      await Promise.all(readies);
    }
  }
  start() {
    this.running = true;
    const v = this.video;
    const loop = () => {
      if (!this.running) return;
      this.stats.cam++;
      this.grab();
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(loop); else requestAnimationFrame(loop);
    };
    if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(loop); else requestAnimationFrame(loop);
  }
  stop() {
    this.running = false;
    if (this.workers) this.workers.forEach((w) => w.terminate());
    this.workers = null;
  }
  crop() {
    const v = this.video, vw = v.videoWidth, vh = v.videoHeight;
    if (!vw || !vh) return false;
    const side = Math.min(vw, vh), out = Math.min(side, 1080);
    if (this.canvas.width !== out) { this.canvas.width = this.canvas.height = out; }
    this.ctx.drawImage(v, (vw - side) / 2, (vh - side) / 2, side, side, 0, 0, out, out);
    return true;
  }
  grab() {
    if (this.engine === 'native') {
      if (this.inflight >= this.maxInflight) { this.stats.dropped++; return; }
      if (!this.crop()) return;
      this.inflight++; this.stats.tried++;
      this.det.detect(this.canvas).then((r) => {
        for (const x of r) if (x.rawValue) { this.stats.read++; this.onText(x.rawValue); }
      }).catch(() => {}).finally(() => { this.inflight--; });
      return;
    }
    const w = this.workers && this.workers.find((x) => !x.busy);
    if (!w) { this.stats.dropped++; return; }
    if (!this.crop()) return;
    const s = this.canvas.width;
    const img = this.ctx.getImageData(0, 0, s, s);
    w.busy = true; this.inflight++; this.stats.tried++;
    w.postMessage({ buf: img.data.buffer, w: s, h: s }, [img.data.buffer]);
  }
}
