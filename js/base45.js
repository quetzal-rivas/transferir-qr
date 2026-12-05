// Base45 (RFC 9285): usa exactamente el alfabeto "alfanumérico" de QR,
// así el QR se codifica en modo alfanumérico (~97% de la eficiencia del modo byte)
// y cualquier lector (BarcodeDetector nativo o ZXing) devuelve el texto sin pérdidas.
const ALPH = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
const REV = new Int16Array(128).fill(-1);
for (let i = 0; i < ALPH.length; i++) REV[ALPH.charCodeAt(i)] = i;

export function encode(bytes) {
  let out = '';
  const n = bytes.length;
  let i = 0;
  for (; i + 1 < n; i += 2) {
    const v = bytes[i] * 256 + bytes[i + 1];
    out += ALPH[v % 45] + ALPH[((v / 45) | 0) % 45] + ALPH[(v / 2025) | 0];
  }
  if (i < n) {
    const v = bytes[i];
    out += ALPH[v % 45] + ALPH[(v / 45) | 0];
  }
  return out;
}

export function decode(str) {
  const n = str.length;
  if (n % 3 === 1) return null;
  const out = new Uint8Array(Math.floor(n / 3) * 2 + (n % 3 === 2 ? 1 : 0));
  let o = 0;
  for (let i = 0; i < n; i += 3) {
    const a = REV[str.charCodeAt(i)], b = REV[str.charCodeAt(i + 1)];
    if (a < 0 || b < 0) return null;
    if (i + 2 < n) {
      const c = REV[str.charCodeAt(i + 2)];
      if (c < 0) return null;
      const v = a + b * 45 + c * 2025;
      if (v > 65535) return null;
      out[o++] = v >> 8; out[o++] = v & 255;
    } else {
      const v = a + b * 45;
      if (v > 255) return null;
      out[o++] = v;
    }
  }
  return out;
}
