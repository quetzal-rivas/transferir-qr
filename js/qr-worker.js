// Genera los QR en segundo plano para que la animación no se trabe.
import qrcode from '../vendor/qrcode.mjs';
import { Encoder } from './fountain.js';
import { buildData } from './protocol.js';

let enc = null, meta = null, ecl = 'L';

function matrix(text, mask) {
  const q = qrcode(0, ecl);
  q.setFixedMask(mask);
  q.addData(text, 'Alphanumeric');
  q.make();
  const n = q.getModuleCount();
  const bits = new Uint8Array(n * n);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) bits[r * n + c] = q.isDark(r, c) ? 1 : 0;
  return { n, bits };
}

onmessage = (e) => {
  const m = e.data;
  if (m.cmd === 'init') {
    enc = m.data ? new Encoder(new Uint8Array(m.data), m.B) : null;
    meta = m.meta; ecl = m.ecl || 'L';
    postMessage({ cmd: 'ready' });
  } else if (m.cmd === 'frame') {
    const text = m.text != null ? m.text : buildData({ ...meta, seed: m.seed, payload: enc.encode(m.seed) });
    const { n, bits } = matrix(text, (m.seed >>> 0) % 8);
    postMessage({ cmd: 'frame', id: m.id, seed: m.seed, header: m.text != null, n, bits }, [bits.buffer]);
  }
};
