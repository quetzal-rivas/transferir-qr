// Decodificador QR WebAssembly (ZXing-C++) en un worker.
importScripts('../vendor/zxing/zxing-reader.js');
const base = new URL('../vendor/zxing/', self.location.href).href;
const ready = ZXingWASM.prepareZXingModule({
  overrides: { locateFile: (p, prefix) => (p.endsWith('.wasm') ? base + 'zxing_reader.wasm' : prefix + p) },
  fireImmediately: true,
});
ready.then(() => postMessage({ ready: true }), (err) => postMessage({ ready: false, error: String(err) }));
const opts = { formats: ['QRCode'], tryHarder: true, tryRotate: false, tryInvert: false, tryDownscale: true, maxNumberOfSymbols: 1, textMode: 'Plain' };
onmessage = async (e) => {
  const { id, buf, w, h } = e.data;
  let text = null;
  try {
    await ready;
    const r = await ZXingWASM.readBarcodes(new ImageData(new Uint8ClampedArray(buf), w, h), opts);
    if (r.length && r[0].isValid) text = r[0].text;
  } catch (err) { /* cuadro ilegible */ }
  postMessage({ id, text, buf }, [buf]);
};
