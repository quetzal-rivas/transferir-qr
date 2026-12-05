// Código fuente ("fountain") sistemático + combinaciones lineales aleatorias en GF(2).
//
// - El archivo se parte en bloques de B bytes y los bloques en segmentos de <= SEG_MAX.
// - Semilla n → segmento n % S, semilla local floor(n / S).
// - Semilla local < Kseg: cuadro "sistemático" (el bloque tal cual). Sin pérdidas = 0% de sobrecosto.
// - Semilla local >= Kseg: XOR de ~la mitad de los bloques del segmento (elegidos con un PRNG).
// - El receptor junta cuadros distintos cualesquiera y resuelve por eliminación gaussiana:
//   le bastan ~Kseg + 3 cuadros por segmento, sin importar cuáles se perdió.

export const SEG_MAX = 600;

function rng32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

export function layout(K) {
  const S = Math.max(1, Math.ceil(K / SEG_MAX));
  const starts = [];
  for (let s = 0; s <= S; s++) starts.push(Math.floor((s * K) / S));
  return { S, starts };
}

// vector de coeficientes (bits) de una semilla densa dentro de un segmento de tamaño k
export function coeffs(seg, local, k) {
  const words = (k + 31) >> 5;
  const v = new Uint32Array(words);
  const r = rng32(Math.imul(seg + 1, 0x9E3779B1) ^ Math.imul(local, 0x85EBCA77) ^ 0x5bd1e995);
  for (let i = 0; i < words; i++) v[i] = r();
  if (k & 31) v[words - 1] &= ((1 << (k & 31)) >>> 0) - 1;
  let any = 0;
  for (let i = 0; i < words; i++) any |= v[i];
  if (!any) v[(local % k) >> 5] |= 1 << ((local % k) & 31);
  return v;
}

function xorInto(dst, src, srcOff, W) {
  for (let j = 0; j < W; j++) dst[j] ^= src[srcOff + j];
}

export class Encoder {
  constructor(data, B) {
    if (B % 4) throw new Error('B debe ser múltiplo de 4');
    this.B = B; this.W = B >> 2; this.size = data.length;
    this.K = Math.max(1, Math.ceil(data.length / B));
    const padded = new Uint8Array(this.K * B);
    padded.set(data);
    this.src8 = padded; this.src32 = new Uint32Array(padded.buffer);
    Object.assign(this, layout(this.K));
  }
  encode(seed) {
    const seg = seed % this.S, local = Math.floor(seed / this.S);
    const s0 = this.starts[seg], k = this.starts[seg + 1] - s0;
    const out = new Uint8Array(this.B);
    if (local < k) { out.set(this.src8.subarray((s0 + local) * this.B, (s0 + local + 1) * this.B)); return out; }
    const c = coeffs(seg, local, k), o32 = new Uint32Array(out.buffer), W = this.W;
    for (let i = 0; i < k; i++) if (c[i >> 5] & (1 << (i & 31))) xorInto(o32, this.src32, (s0 + i) * W, W);
    return out;
  }
}

class Segment {
  constructor(seg, k, W) {
    this.seg = seg; this.k = k; this.W = W;
    this.blocks = new Array(k).fill(null);
    this.known = 0;
    this.rows = []; // {c: Uint32Array, d: Uint32Array}
    this.nextTry = 0;
  }
  get done() { return this.known === this.k; }
  get potential() { return Math.min(this.k, this.known + this.rows.length); }
  add(local, data32) {
    if (this.done) return;
    if (local < this.k) {
      if (!this.blocks[local]) { this.blocks[local] = new Uint32Array(data32); this.known++; }
    } else {
      this.rows.push({ c: coeffs(this.seg, local, this.k), d: new Uint32Array(data32) });
    }
    const u = this.k - this.known;
    if (u > 0 && this.rows.length >= Math.max(u + 2, this.nextTry)) this.solve();
    if (this.done) this.rows = [];
  }
  solve() {
    const k = this.k, W = this.W, blocks = this.blocks;
    const unk = [], col = new Int32Array(k).fill(-1);
    for (let i = 0; i < k; i++) if (!blocks[i]) { col[i] = unk.length; unk.push(i); }
    const u = unk.length, WB = (u + 31) >> 5;
    // reducir filas con los bloques ya conocidos y proyectarlas a las incógnitas
    const R = [];
    for (const row of this.rows) {
      const bits = new Uint32Array(WB), d = new Uint32Array(row.d), c = row.c;
      for (let i = 0; i < k; i++) {
        if (!(c[i >> 5] & (1 << (i & 31)))) continue;
        if (blocks[i]) xorInto(d, blocks[i], 0, W);
        else { const cc = col[i]; bits[cc >> 5] |= 1 << (cc & 31); }
      }
      R.push({ bits, d });
    }
    const m = R.length;
    let r = 0;
    for (let cIdx = 0; cIdx < u; cIdx++) {
      const w = cIdx >> 5, bit = 1 << (cIdx & 31);
      let p = -1;
      for (let q = r; q < m; q++) if (R[q].bits[w] & bit) { p = q; break; }
      if (p < 0) { this.nextTry = m + 2; return false; }
      const t = R[p]; R[p] = R[r]; R[r] = t;
      const pb = t.bits, pd = t.d;
      for (let q = 0; q < m; q++) {
        if (q === r) continue;
        const row = R[q];
        if (!(row.bits[w] & bit)) continue;
        const rb = row.bits;
        for (let j = w; j < WB; j++) rb[j] ^= pb[j];
        xorInto(row.d, pd, 0, W);
      }
      r++;
    }
    for (let cIdx = 0; cIdx < u; cIdx++) blocks[unk[cIdx]] = R[cIdx].d;
    this.known = k;
    return true;
  }
}

export class Decoder {
  constructor(size, B) {
    this.size = size; this.B = B; this.W = B >> 2;
    this.K = Math.max(1, Math.ceil(size / B));
    Object.assign(this, layout(this.K));
    this.segs = [];
    for (let s = 0; s < this.S; s++) this.segs.push(new Segment(s, this.starts[s + 1] - this.starts[s], this.W));
    this.seen = new Set();
    this.received = 0;
    this.doneSegs = 0;
  }
  get done() { return this.doneSegs === this.S; }
  get known() { let n = 0; for (const s of this.segs) n += s.known; return n; }
  get potential() { let n = 0; for (const s of this.segs) n += s.potential; return n; }
  // devuelve true si el cuadro es nuevo
  add(seed, payload) {
    if (this.done || payload.length !== this.B || this.seen.has(seed)) return false;
    this.seen.add(seed);
    this.received++;
    const seg = this.segs[seed % this.S];
    if (seg.done) return true;
    const aligned = new Uint8Array(this.B); aligned.set(payload);
    seg.add(Math.floor(seed / this.S), new Uint32Array(aligned.buffer));
    if (seg.done) this.doneSegs++;
    return true;
  }
  assemble() {
    const out = new Uint8Array(this.size), B = this.B;
    for (let s = 0; s < this.S; s++) {
      const seg = this.segs[s];
      for (let i = 0; i < seg.k; i++) {
        const start = (this.starts[s] + i) * B;
        if (start >= this.size) break;
        const b = new Uint8Array(seg.blocks[i].buffer, seg.blocks[i].byteOffset, B);
        out.set(b.subarray(0, Math.min(B, this.size - start)), start);
      }
    }
    return out;
  }
}
