import { randomCode, normalizeCode, codeToNum, numToCode, buildHeader, parseFrame, DATA_OVERHEAD } from './protocol.js';
import { Decoder } from './fountain.js';
import { crc32 } from './crc32.js';
import { Scanner, nativeAvailable } from './scanner.js';
import { ToneListener, beep, audioCtx } from './audio.js';

const $ = (id) => document.getElementById(id);
const fmtBytes = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(2)} MB` : `${(n / 1073741824).toFixed(2)} GB`;
const fmtTime = (s) => !isFinite(s) ? '—' : s < 60 ? `${Math.ceil(s)} s` : s < 3600 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;

// ---------- emparejamiento ----------
let myCode = sessionStorage.getItem('myCode');
if (!myCode) { myCode = randomCode(); sessionStorage.setItem('myCode', myCode); }
$('myCode').textContent = myCode;
const otherCode = () => normalizeCode($('otherCode').value);
$('otherCode').addEventListener('input', (e) => {
  e.target.value = e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 4);
  e.target.style.borderColor = e.target.value.length === 4 ? (otherCode() ? 'var(--ok)' : '#e55') : '';
});

function show(id) {
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== id;
  if (id === 'send') $('sendCodeTag').textContent = `código ${numToCode(sendSession())}`;
  if (id === 'recv') $('recvCodeTag').textContent = otherCode() ? `enlazado con ${otherCode()}` : `código ${myCode}`;
}
$('goSend').onclick = () => show('send');
$('goRecv').onclick = () => show('recv');
for (const b of document.querySelectorAll('[data-back]')) b.onclick = () => { stopReceiving(); show('home'); };

let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) wakeLock = await navigator.wakeLock.request('screen');
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { /* no soportado */ }
}

// ====================================================================
// EMISOR
// ====================================================================
const sendSession = () => codeToNum(otherCode() || myCode);
let file = null;

function updateEstimate() {
  if (!file) { $('estimate').textContent = ''; return; }
  const B = +$('bsize').value, fps = +$('fps').value;
  const K = Math.ceil(file.size / B);
  const best = (K * 1.03) / fps;
  $('estimate').textContent = `${fmtBytes(file.size)} → ${K.toLocaleString()} cuadros. Máximo teórico ${fmtBytes(B * fps)}/s ` +
    `(≈ ${fmtTime(best)} si la cámara lee todos). En la práctica la cámara capta entre 30% y 80% de los cuadros, así que calcula ${fmtTime(best / 0.8)} a ${fmtTime(best / 0.3)}.`;
}
$('file').onchange = (e) => {
  file = e.target.files[0] || null;
  $('fileLabel').textContent = file ? `${file.name} · ${fmtBytes(file.size)}` : 'Toca para elegir un archivo';
  $('prepare').disabled = !file;
  updateEstimate();
};
$('fps').onchange = $('bsize').onchange = updateEstimate;

const S = { // estado del emisor
  workers: [], queue: [], inflight: 0, nextSeed: 0, reqCount: 0, running: false, waiting: false,
  shown: 0, last: 0, listener: null, headerText: '', fps: 20, small: document.createElement('canvas'), started: 0,
};

function makeWorkers(n) {
  S.workers.forEach((w) => w.terminate());
  S.workers = [];
  for (let i = 0; i < n; i++) S.workers.push(new Worker('js/qr-worker.js', { type: 'module' }));
}

$('prepare').onclick = async () => {
  if (!file) return;
  $('prepare').disabled = true; $('prepare').textContent = 'Preparando…';
  try { audioCtx(); } catch { }
  let buf;
  try { buf = await file.arrayBuffer(); }
  catch (e) { alert('No se pudo leer el archivo (¿demasiado grande para la memoria del navegador?)'); resetPrepare(); return; }
  const data = new Uint8Array(buf);
  const B = +$('bsize').value, ecl = $('ecl').value;
  S.fps = +$('fps').value;
  const meta = { sess: sendSession(), xfer: crypto.getRandomValues(new Uint8Array(1))[0], size: data.length };
  S.meta = meta; S.K = Math.max(1, Math.ceil(data.length / B)); S.B = B;
  S.headerText = buildHeader({ ...meta, B, crc: crc32(data), name: file.name, mime: file.type });
  const nWorkers = S.fps >= 30 && data.length < 64 * 1048576 ? 2 : 1;
  makeWorkers(nWorkers);
  await Promise.all(S.workers.map((w) => new Promise((res) => {
    w.onmessage = (e) => { if (e.data.cmd === 'ready') res(); };
    w.postMessage({ cmd: 'init', data: buf.slice(0), B, meta, ecl });
  })));
  for (const w of S.workers) w.onmessage = onWorkerFrame;
  resetPrepare();
  openStage();
};
function resetPrepare() { $('prepare').disabled = !file; $('prepare').textContent = 'Preparar'; }

let reqId = 0;
function request(header) {
  const w = S.workers[reqId++ % S.workers.length];
  S.inflight++;
  if (header) w.postMessage({ cmd: 'frame', id: reqId, seed: S.reqCount, text: S.headerText });
  else w.postMessage({ cmd: 'frame', id: reqId, seed: S.nextSeed++ });
}
function pump() {
  const ahead = Math.max(4, Math.ceil(S.fps / 6));
  while (S.running && S.queue.length + S.inflight < ahead) {
    S.reqCount++;
    request(S.reqCount % 12 === 0); // la cabecera se repite cada 12 cuadros
  }
}
function onWorkerFrame(e) {
  const m = e.data;
  if (m.cmd !== 'frame') return;
  S.inflight--;
  if (S.waiting && m.header) { drawQR(m.n, m.bits); return; }
  if (!S.running) return;
  S.queue.push(m);
  pump();
}

function drawQR(n, bits) {
  const q = 3, N = n + 2 * q, small = S.small;
  if (small.width !== N) { small.width = small.height = N; }
  const sctx = small.getContext('2d');
  const img = sctx.createImageData(N, N), d = img.data;
  d.fill(255);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (!bits[r * n + c]) continue;
    const i = ((r + q) * N + c + q) * 4;
    d[i] = d[i + 1] = d[i + 2] = 0;
  }
  sctx.putImageData(img, 0, 0);
  const cv = $('qr'), dpr = window.devicePixelRatio || 1;
  const bar = document.querySelector('.stagebar').offsetHeight + $('stageStats').offsetHeight + 12;
  const avail = Math.min(window.innerWidth, window.innerHeight - bar) * dpr;
  const px = Math.max(1, Math.floor(avail / N)), size = px * N;
  if (cv.width !== size) { cv.width = cv.height = size; cv.style.width = cv.style.height = `${size / dpr}px`; }
  const ctx = cv.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(small, 0, 0, size, size);
}

function openStage() {
  $('stage').hidden = false;
  keepAwake(true);
  S.waiting = true; S.running = false; S.queue = []; S.nextSeed = 0; S.reqCount = 0; S.shown = 0;
  request(true);
  $('startNow').hidden = false;
  const useMic = $('useMic').checked;
  $('stageMsg').textContent = useMic ? 'Muestra este QR a la cámara del receptor. Empezará solo cuando el receptor pite.' : 'Muestra este QR a la cámara del receptor y toca "Empezar ya".';
  $('stageStats').textContent = `${file.name} · ${fmtBytes(file.size)} · ${S.K.toLocaleString()} bloques de ${S.B} B · código ${numToCode(S.meta.sess)}`;
  if (useMic) {
    S.listener = new ToneListener((kind) => {
      if (kind === 'ack' && S.waiting) startStreaming('El receptor te vio. Enviando…');
      if (kind === 'done' && S.running) finishSending();
    });
    S.listener.start().catch(() => {
      $('stageMsg').textContent = 'Sin micrófono: muestra el QR al receptor y toca "Empezar ya".';
      S.listener = null;
    });
  }
}

function startStreaming(msg) {
  if (S.running) return;
  S.waiting = false; S.running = true; S.started = performance.now(); S.last = 0;
  $('startNow').hidden = true;
  $('stageMsg').textContent = msg || 'Enviando… mantén el teléfono quieto frente a la cámara.';
  pump();
  requestAnimationFrame(tick);
}
$('startNow').onclick = () => startStreaming();
$('qr').onclick = () => { if (!document.fullscreenElement) $('stage').requestFullscreen?.().catch(() => {}); };

function tick(now) {
  if (!S.running) return;
  const interval = 1000 / S.fps;
  if (now - S.last >= interval - 2 && S.queue.length) {
    const f = S.queue.shift();
    drawQR(f.n, f.bits);
    S.last = now - S.last > interval * 2 ? now : S.last + interval;
    S.shown++;
    pump();
    if (S.shown % 10 === 0) {
      const secs = (now - S.started) / 1000, rate = S.shown / secs;
      const pass = S.nextSeed / S.K;
      $('stageStats').textContent = `${rate.toFixed(1)} QR/s · ${fmtBytes(rate * S.B)}/s enviados · vuelta ${pass < 1 ? `1 (${Math.floor(pass * 100)}%)` : `${Math.floor(pass) + 1}`} · ${fmtTime(secs)}` +
        (S.listener ? ' · escuchando fin' : '');
    }
  }
  requestAnimationFrame(tick);
}

function finishSending() {
  S.running = false;
  $('stageMsg').textContent = '✅ ¡El receptor terminó de recibir el archivo!';
  const ctx = $('qr').getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, $('qr').width, $('qr').height);
  ctx.fillStyle = '#3ccf8e'; ctx.font = `bold ${$('qr').width / 4}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('✓', $('qr').width / 2, $('qr').height / 2);
  if (navigator.vibrate) navigator.vibrate(200);
}

$('stopSend').onclick = () => {
  S.running = false; S.waiting = false;
  if (S.listener) S.listener.stop();
  S.listener = null;
  S.workers.forEach((w) => w.terminate()); S.workers = [];
  $('stage').hidden = true;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  keepAwake(false);
};

// ====================================================================
// RECEPTOR
// ====================================================================
let stream = null, scanner = null, lockedSess = null, cur = null, statTimer = null;
const R = { qr: 0, frames: 0, uniq: 0, foreign: 0, lastHit: 0 };

async function listCameras() {
  const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  const sel = $('camSel');
  sel.innerHTML = devs.map((d, i) => `<option value="${d.deviceId}">${d.label || `Cámara ${i + 1}`}</option>`).join('');
  sel.hidden = devs.length < 2;
  const track = stream && stream.getVideoTracks()[0];
  if (track && track.getSettings().deviceId) sel.value = track.getSettings().deviceId;
}

async function openCamera(deviceId) {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  const video = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } };
  if (deviceId) video.deviceId = { exact: deviceId }; else video.facingMode = { ideal: 'environment' };
  stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
  const v = $('video');
  v.srcObject = stream;
  await v.play();
  $('camMsg').hidden = true;
}

$('openCam').onclick = async () => {
  try { audioCtx(); } catch { }
  $('openCam').disabled = true; $('openCam').textContent = 'Abriendo…';
  try {
    await openCamera();
    await listCameras();
    const hasNative = await nativeAvailable();
    const es = $('engineSel');
    es.innerHTML = (hasNative ? '<option value="native">Lector nativo</option>' : '') + '<option value="zxing">ZXing WebAssembly</option>';
    es.hidden = false;
    await startScanner(es.value);
    $('openCam').textContent = 'Cámara abierta';
    keepAwake(true);
  } catch (e) {
    $('openCam').disabled = false; $('openCam').textContent = 'Abrir cámara';
    $('camMsg').hidden = false;
    $('camMsg').textContent = `No se pudo abrir la cámara: ${e.message || e}. Revisa los permisos del navegador.`;
  }
};
$('camSel').onchange = async () => { await openCamera($('camSel').value); };
$('engineSel').onchange = () => startScanner($('engineSel').value);

async function startScanner(engine) {
  if (scanner) scanner.stop();
  scanner = new Scanner($('video'), onText);
  await scanner.init(engine);
  scanner.start();
  clearInterval(statTimer);
  let prev = { ...scanner.stats, ...R, t: performance.now() };
  statTimer = setInterval(() => {
    const now = performance.now(), dt = (now - prev.t) / 1000, s = scanner.stats;
    const track = stream && stream.getVideoTracks()[0], set = track ? track.getSettings() : {};
    $('camStats').textContent = `cámara ${set.width || '?'}×${set.height || '?'} · ${((s.cam - prev.cam) / dt).toFixed(0)} fps · lector ${engine === 'native' ? 'nativo' : 'ZXing'} · ` +
      `QR leídos ${((s.read - prev.read) / dt).toFixed(1)}/s` + (R.foreign ? ` · ${R.foreign} QR de otra sesión ignorados` : '');
    if (cur && cur.dec && !cur.finished) {
      const uniqRate = (R.uniq - prev.uniq) / dt;
      cur.rate = cur.rate == null ? uniqRate : cur.rate * 0.7 + uniqRate * 0.3;
      const left = Math.max(0, cur.dec.K * 1.02 + 3 * cur.dec.S - cur.dec.received);
      $('rStats').textContent = `${fmtBytes(Math.min(cur.size, cur.dec.potential * cur.dec.B))} de ${fmtBytes(cur.size)} · ` +
        `${fmtBytes(cur.rate * cur.dec.B)}/s · faltan ≈ ${fmtTime(left / cur.rate)}\ncuadros útiles ${cur.dec.received.toLocaleString()} / ${cur.dec.K.toLocaleString()}`;
      $('rBar').style.width = `${(100 * cur.dec.potential / cur.dec.K).toFixed(1)}%`;
    }
    $('video').parentElement.classList.toggle('hit', now - R.lastHit < 400);
    prev = { ...s, ...R, t: now };
  }, 300);
}

function stopReceiving() {
  if (scanner) scanner.stop();
  scanner = null;
  clearInterval(statTimer);
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  $('openCam').disabled = false; $('openCam').textContent = 'Abrir cámara';
  $('camMsg').hidden = false; $('camMsg').textContent = 'La cámara está apagada';
  keepAwake(false);
}

function acceptSession(sess) {
  const other = otherCode();
  if (other) return sess === codeToNum(other) || sess === codeToNum(myCode);
  if (sess === codeToNum(myCode)) return true;
  if (lockedSess == null) { lockedSess = sess; $('recvCodeTag').textContent = `enlazado con ${numToCode(sess)}`; }
  return sess === lockedSess;
}

function onText(text) {
  const f = parseFrame(text);
  if (!f) return;
  if (!acceptSession(f.sess)) { R.foreign++; return; }
  R.lastHit = performance.now();
  if (!cur || cur.sess !== f.sess || cur.xfer !== f.xfer || cur.size !== f.size) {
    cur = { sess: f.sess, xfer: f.xfer, size: f.size, name: null, mime: '', crc: null, dec: null, t0: performance.now(), finished: false };
    $('xfer').hidden = false; $('dl').hidden = true;
    $('rBar').parentElement.classList.remove('done'); $('rBar').style.width = '0';
    $('rName').textContent = `Recibiendo… (${fmtBytes(f.size)})`;
    $('rStats').textContent = '';
    if ($('useBeep').checked) beep('ack');
  }
  if (cur.finished) return;
  if (f.type === 'header') {
    if (cur.name == null) {
      cur.name = f.name; cur.mime = f.mime; cur.crc = f.crc;
      $('rName').textContent = `${f.name} · ${fmtBytes(f.size)}`;
    }
    if (!cur.dec) cur.dec = new Decoder(f.size, f.B);
  } else {
    if (!cur.dec) cur.dec = new Decoder(f.size, f.payload.length);
    if (cur.dec.add(f.seed, f.payload)) R.uniq++;
  }
  if (cur.dec && cur.dec.done) finishReceiving();
}

function finishReceiving() {
  cur.finished = true;
  const data = cur.dec.assemble();
  const secs = (performance.now() - cur.t0) / 1000;
  const okCrc = cur.crc == null ? null : crc32(data) === cur.crc;
  const name = cur.name || 'archivo-recibido.bin';
  const url = URL.createObjectURL(new Blob([data], { type: cur.mime || 'application/octet-stream' }));
  const a = $('dl');
  a.href = url; a.download = name; a.hidden = false;
  a.textContent = `Descargar ${name}`;
  $('rBar').style.width = '100%'; $('rBar').parentElement.classList.add('done');
  $('rStats').textContent = `${okCrc === false ? '⚠️ La verificación CRC falló' : '✅ Completo' + (okCrc ? ' y verificado' : '')} · ${fmtBytes(cur.size)} en ${fmtTime(secs)} · promedio ${fmtBytes(cur.size / secs)}/s · ` +
    `${cur.dec.received.toLocaleString()} cuadros para ${cur.dec.K.toLocaleString()} bloques (${((cur.dec.received / cur.dec.K - 1) * 100).toFixed(1)}% extra)`;
  if ($('useBeep').checked) beep('done');
  try { a.click(); } catch { }
}
