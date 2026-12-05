import * as b45 from './base45.js';

export const T_HEADER = 0x51, T_DATA = 0x52;
export const DATA_OVERHEAD = 14; // bytes de cabecera por cuadro de datos

// Código de emparejamiento: 4 caracteres de un alfabeto de 32 = 20 bits
export const CODE_ALPH = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export function randomCode() {
  const r = crypto.getRandomValues(new Uint8Array(4));
  return [...r].map((x) => CODE_ALPH[x & 31]).join('');
}
export function normalizeCode(s) {
  s = (s || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  return s.length === 4 && [...s].every((c) => CODE_ALPH.includes(c)) ? s : null;
}
export function codeToNum(code) {
  let n = 0;
  for (const c of code) n = n * 32 + CODE_ALPH.indexOf(c);
  return n;
}
export function numToCode(n) {
  let s = '';
  for (let i = 0; i < 4; i++) { s = CODE_ALPH[n & 31] + s; n >>>= 5; }
  return s;
}

function put24(a, o, v) { a[o] = (v >>> 16) & 255; a[o + 1] = (v >>> 8) & 255; a[o + 2] = v & 255; }
function get24(a, o) { return (a[o] << 16) | (a[o + 1] << 8) | a[o + 2]; }
function put40(a, o, v) { a[o] = Math.floor(v / 4294967296) & 255; put32(a, o + 1, v % 4294967296); }
function get40(a, o) { return a[o] * 4294967296 + get32(a, o + 1); }
function put32(a, o, v) { a[o] = (v >>> 24) & 255; a[o + 1] = (v >>> 16) & 255; a[o + 2] = (v >>> 8) & 255; a[o + 3] = v & 255; }
function get32(a, o) { return ((a[o] << 24) | (a[o + 1] << 16) | (a[o + 2] << 8) | a[o + 3]) >>> 0; }

const te = new TextEncoder(), td = new TextDecoder();
function clipUtf8(str, max) {
  let b = te.encode(str);
  while (b.length > max) { str = str.slice(0, -1); b = te.encode(str); }
  return b;
}

export function buildHeader({ sess, xfer, size, B, crc, name, mime }) {
  const nb = clipUtf8(name || 'archivo', 120), mb = clipUtf8(mime || '', 60);
  const a = new Uint8Array(18 + nb.length + mb.length);
  a[0] = T_HEADER; put24(a, 1, sess); a[4] = xfer; put40(a, 5, size);
  a[10] = B >> 8; a[11] = B & 255; put32(a, 12, crc);
  a[16] = nb.length; a.set(nb, 17);
  a[17 + nb.length] = mb.length; a.set(mb, 18 + nb.length);
  return b45.encode(a);
}

export function buildData({ sess, xfer, size, seed, payload }) {
  const a = new Uint8Array(DATA_OVERHEAD + payload.length);
  a[0] = T_DATA; put24(a, 1, sess); a[4] = xfer; put40(a, 5, size); put32(a, 10, seed);
  a.set(payload, DATA_OVERHEAD);
  return b45.encode(a);
}

export function parseFrame(text) {
  const a = b45.decode(text);
  if (!a || a.length < 10) return null;
  if (a[0] === T_HEADER && a.length >= 18) {
    const nl = a[16];
    if (17 + nl >= a.length) return null;
    const ml = a[17 + nl];
    return {
      type: 'header', sess: get24(a, 1), xfer: a[4], size: get40(a, 5),
      B: (a[10] << 8) | a[11], crc: get32(a, 12),
      name: td.decode(a.subarray(17, 17 + nl)),
      mime: td.decode(a.subarray(18 + nl, 18 + nl + ml)),
    };
  }
  if (a[0] === T_DATA && a.length > DATA_OVERHEAD) {
    return {
      type: 'data', sess: get24(a, 1), xfer: a[4], size: get40(a, 5),
      seed: get32(a, 10), payload: a.subarray(DATA_OVERHEAD),
    };
  }
  return null;
}
