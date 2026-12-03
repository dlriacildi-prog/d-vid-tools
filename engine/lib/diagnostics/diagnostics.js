/**
 * On-device diagnostics for the D Vid Tools media engine.
 * All URLs are relative. No analytics, no cookies, no uploads.
 */
import { DVidEngine } from '../dvid-engine.js';

const $ = id => document.getElementById(id);
const CLIP = {
  h264: new URL('./clips/h264_1080p30_5s.mp4', import.meta.url).href,
  vp9:  new URL('./clips/vp9_720p30_3s.webm', import.meta.url).href,
  hevc: new URL('./clips/hevc_720p30_3s.mp4', import.meta.url).href,
};

const bcCanvas = document.createElement('canvas');
bcCanvas.width = 256; bcCanvas.height = 8;
const bcCtx = bcCanvas.getContext('2d', { willReadFrequently: true });

/** 16-bit frame-number barcode in the top 64 px (LSB at the left). */
function readBarcode(src, w) {
  bcCtx.clearRect(0, 0, 256, 8);
  bcCtx.drawImage(src, 0, 0, w, 64, 0, 0, 256, 8);
  const d = bcCtx.getImageData(0, 4, 256, 1).data;
  let v = 0;
  for (let i = 0; i < 16; i++) if (d[(i * 16 + 8) * 4] > 128) v |= 1 << i;
  return v;
}

const stats = arr => {
  if (!arr.length) return { n: 0, median: null, p95: null, max: null, mean: null };
  const v = [...arr].sort((a, b) => a - b);
  const q = p => v[Math.min(v.length - 1, Math.floor(p * v.length))];
  return { n: v.length, median: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), max: +v[v.length - 1].toFixed(1), mean: +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1) };
};

const memSnap = () => {
  const m = performance.memory;
  return m ? { jsHeapMB: +(m.usedJSHeapSize / 1048576).toFixed(2), jsHeapLimitMB: +(m.jsHeapSizeLimit / 1048576).toFixed(1) } : null;
};

async function fetchClip(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('Failed to load clip ' + url.split('/').pop() + ' (' + r.status + ')');
  const b = await r.blob();
  return new File([b], url.split('/').pop(), { type: b.type || 'application/octet-stream' });
}

function jsRand(seed) {
  let s = seed;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
}

/**
 * Cold random seeks (key + mid-GOP) plus warm forward scrubs. Resets the decoder before each cold seek.
 */
async function seekSuite(file, opts = {}) {
  const nCold = opts.nCold ?? 24;
  const nWarm = opts.nWarm ?? 20;
  const h = await DVidEngine.openMedia(file, { allowFallback: opts.allowFallback ?? false });
  try {
    if (!h.info.video) throw new Error('no video track');
    const fps = h.info.video.fps || 30;
    const n = Math.max(1, Math.round(h.info.durationSec * fps));
    const gop = 30;
    const s = await h.seeker();
    const rand = jsRand(opts.seed ?? 12345);
    const fails = [];
    const key = [], mid = [], warm = [];
    const firstT = performance.now();
    const f0 = await h.getFrameAt(0);
    const firstMs = performance.now() - firstT;
    const firstBc = readBarcode(f0, f0.displayWidth);
    f0.close();
    for (let i = 0; i < nCold; i++) {
      const isKey = i % 2 === 0;
      let frameNo = isKey
        ? Math.floor(rand() * Math.max(1, Math.floor((n - 1) / gop))) * gop
        : Math.floor(rand() * Math.max(1, n - 1));
      if (!isKey && frameNo % gop === 0) frameNo = Math.min(n - 1, frameNo + 1);
      const tUs = Math.round((frameNo + (isKey ? 0 : 0.2 + 0.6 * rand())) * 1e6 / fps);
      s.reset(true);
      const a = performance.now();
      const fr = await h.getFrameAt(tUs);
      const dt = performance.now() - a;
      const got = readBarcode(fr, fr.displayWidth);
      fr.close();
      (isKey ? key : mid).push(dt);
      if (got !== frameNo) fails.push({ kind: isKey ? 'key' : 'mid', expected: frameNo, got, tUs, ms: +dt.toFixed(1) });
    }
    s.reset(true);
    let cur = Math.min(40, Math.max(1, Math.floor(n / 4)));
    { const fr = await h.getFrameAt(Math.round(cur * 1e6 / fps)); fr.close(); }
    for (let i = 0; i < nWarm && cur < n - 4; i++) {
      cur += 1 + Math.floor(rand() * 3);
      const a = performance.now();
      const fr = await h.getFrameAt(Math.round((cur + 0.4) * 1e6 / fps));
      warm.push(performance.now() - a);
      const got = readBarcode(fr, fr.displayWidth);
      fr.close();
      if (got !== cur) fails.push({ kind: 'warm', expected: cur, got });
    }
    return {
      file: file.name, codec: h.info.video.codec, size: `${h.info.video.width}x${h.info.video.height}`,
      fps, frames: n, firstFrameMs: +firstMs.toFixed(1), firstFrameBarcode: firstBc,
      wrong: fails.length, failures: fails.slice(0, 8),
      seekColdKeyframeMs: stats(key), seekColdMidGopMs: stats(mid), seekWarmMs: stats(warm),
      memory: memSnap(),
    };
  } finally { h.close(); }
}

async function decodeFps(file) {
  const h = await DVidEngine.openMedia(file, { allowFallback: false });
  try {
    const fps = h.info.video.fps || 30;
    const n = Math.max(1, Math.round(h.info.durationSec * fps));
    const s = await h.seeker();
    s.reset(true);
    const t0 = performance.now();
    for (let k = 0; k < n; k++) { const fr = await h.getFrameAt(Math.round(k * 1e6 / fps)); fr.close(); }
    const ms = performance.now() - t0;
    return { file: file.name, frames: n, ms: +ms.toFixed(1), decodeFps: +(n / (ms / 1000)).toFixed(1), memory: memSnap() };
  } finally { h.close(); }
}

async function exportBench(file, { width, height, fps, filter, resolution, name }) {
  const project = {
    schema: 'dvid.project/0.1', width, height, fps,
    clips: [{ id: 'c1', kind: 'video', src: file, sourceDuration: 5, in: 0, out: 5, ...(filter ? { filter } : {}) }],
    ...(resolution ? { export: { resolution } } : {}),
  };
  const t0 = performance.now();
  const r = await DVidEngine.exportProject(project, { storage: 'memory' });
  const wall = performance.now() - t0;
  try { await DVidEngine.cleanupExports(); } catch { /* */ }
  return {
    name, wallMs: +wall.toFixed(1), wallSec: +(wall / 1000).toFixed(2),
    encodeFps: r.stats.encodeFps != null ? +r.stats.encodeFps.toFixed(1) : null,
    sizeBytes: r.blob.size, mime: r.blob.type,
    container: r.stats.container, videoCodec: r.stats.videoCodecName || r.stats.videoCodec,
    audioCodec: r.stats.audioCodec, codecFallback: !!r.stats.codecFallback,
    renderer: r.stats.renderer, mode: r.stats.mode, storage: r.stats.storage,
    width: r.stats.width, height: r.stats.height, fps: r.stats.fps, frames: r.stats.frames,
    durationSec: r.stats.durationSec, memory: memSnap(),
  };
}

function envFromCaps(caps) {
  const d = caps.detail || {};
  return {
    engineVersion: DVidEngine.version || d.engineVersion,
    userAgent: navigator.userAgent,
    viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio || 1 },
    deviceMemoryGB: navigator.deviceMemory ?? d.env?.deviceMemoryGB ?? null,
    hardwareConcurrency: navigator.hardwareConcurrency ?? d.env?.hardwareConcurrency ?? null,
    platform: navigator.platform,
    language: navigator.language,
    webCodecs: d.webcodecs,
    decode: d.decode,
    encode: d.encode,
    gpu: d.gpu,
    env: d.env,
    exportOptions: caps.exportOptions || d.exportOptions,
    encoders: caps.encoders,
    decoders: caps.decoders,
    maxResolution: caps.maxResolution,
    ffmpegWasm: caps.ffmpegWasm,
    probeMs: d.probeMs,
    performanceMemory: memSnap(),
  };
}

function capsPass(env) {
  const reasons = [];
  if (!env.webCodecs?.videoDecoder) reasons.push('no VideoDecoder');
  if (!env.webCodecs?.videoEncoder) reasons.push('no VideoEncoder');
  if (!(env.encoders || []).some(c => c === 'h264' || c === 'vp9' || c === 'av1')) reasons.push('no usable video encoder');
  return { ok: reasons.length === 0, reasons };
}

let lastResults = null;
let running = false;

function setProg(frac, text) {
  $('status').textContent = text || '';
  $('prog').hidden = false;
  $('prog').querySelector('i').style.width = Math.max(0, Math.min(100, frac * 100)) + '%';
}

function renderResults(results) {
  $('out').hidden = false;
  const pass = results.tests.filter(t => t.ok && !t.skipped).length;
  const fail = results.tests.filter(t => !t.ok && !t.skipped).length;
  const skip = results.tests.filter(t => t.skipped).length;
  $('summary').textContent = fail ? `${fail} failed, ${pass} passed, ${skip} skipped` : `${pass} passed, ${skip} skipped`;
  $('summary').style.color = fail ? 'var(--fail)' : 'var(--ok)';
  const ul = $('list');
  ul.innerHTML = '';
  for (const t of results.tests) {
    const li = document.createElement('li');
    const badge = document.createElement('span');
    badge.className = 'badge ' + (t.skipped ? 'skip' : t.ok ? 'pass' : 'fail');
    badge.textContent = t.skipped ? 'skip' : t.ok ? 'pass' : 'fail';
    const body = document.createElement('div');
    const title = document.createElement('div');
    title.textContent = t.name + (t.ms != null ? `  ·  ${t.ms < 1000 ? Math.round(t.ms) + ' ms' : (t.ms / 1000).toFixed(1) + ' s'}` : '');
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = t.skipped ? (t.detail?.reason || 'Skipped') : (t.error || t.summary || '');
    body.append(title, meta);
    li.append(badge, body);
    ul.append(li);
  }
}

function summarizeSeek(d) {
  return `${d.codec} ${d.size}: ${d.wrong} wrong / ${d.seekColdKeyframeMs.n + d.seekColdMidGopMs.n + d.seekWarmMs.n} seeks. ` +
    `Cold key ${d.seekColdKeyframeMs.median} ms (p95 ${d.seekColdKeyframeMs.p95}), mid-GOP ${d.seekColdMidGopMs.median} ms (p95 ${d.seekColdMidGopMs.p95}), warm ${d.seekWarmMs.median} ms.`;
}
function summarizeExport(d) {
  return `${d.width}x${d.height}@${d.fps} ${d.container}/${d.videoCodec}+${d.audioCodec}` +
    (d.codecFallback ? ' (fell back)' : '') +
    `, ${d.renderer}/${d.mode}, ${d.encodeFps} fps encode, ${(d.sizeBytes / 1e6).toFixed(2)} MB in ${d.wallSec} s`;
}

async function runAll() {
  if (running) return;
  running = true;
  $('run').disabled = true;
  $('copy').disabled = true;
  $('save').disabled = true;
  lastResults = null;
  const skip = { '4k': $('skip4k').checked, filtered: $('skipFiltered').checked, seq: $('skipSeq').checked, hevc: $('skipHevc').checked };
  const tests = [];
  const results = {
    schema: 'dvid.diagnostics/0.1',
    engineVersion: DVidEngine.version,
    startedAt: new Date().toISOString(),
    skip,
    tests,
    env: null,
  };
  $('out').hidden = false;
  $('list').innerHTML = '';
  $('summary').textContent = 'Running…';
  $('summary').style.color = 'var(--yellow)';

  const add = (t) => { tests.push(t); renderResults(results); };

  const step = async (id, name, fn, { skipIf, skipReason, frac } = {}) => {
    setProg(frac ?? tests.length / 10, name + '…');
    const row = { id, name, ok: false, skipped: false, ms: null, summary: '', detail: null, error: null };
    if (skipIf) {
      row.skipped = true; row.ok = true; row.detail = { reason: skipReason || 'Skipped' }; add(row); return row;
    }
    const t0 = performance.now();
    try {
      const detail = await fn();
      row.ms = +(performance.now() - t0).toFixed(1);
      row.detail = detail;
      row.summary = detail && detail.summary ? detail.summary : '';
      row.ok = detail && detail.ok === false ? false : true;
      if (detail && detail.error && !row.ok) row.error = detail.error;
    } catch (e) {
      row.ms = +(performance.now() - t0).toFixed(1);
      row.ok = false;
      row.error = (e && e.code ? e.code + ': ' : '') + String(e && e.message || e);
    }
    add(row);
    return row;
  };

  let h264File = null, vp9File = null, caps = null, env = null;

  await step('probe', 'Capability probe', async () => {
    const device = await DVidEngine.probeDevice();
    caps = await DVidEngine.capabilities();
    env = envFromCaps(caps);
    env.probeDevice = device;
    results.env = env;
    const v = capsPass(env);
    const enc = (env.encoders || []).join(', ') || 'none';
    const decV = Object.entries(env.decode?.video || {}).filter(([, r]) => Object.values(r || {}).some(Boolean)).map(([k]) => k).join(', ');
    const hw = (env.encode?.h264 || []).filter(e => e.supported && e.hardware).map(e => `${e.resolution}@${e.fps}`).join(', ') || 'none detected';
    return {
      ok: v.ok, error: v.ok ? null : v.reasons.join('; '),
      summary: `Engine ${env.engineVersion}. Decode: ${decV || 'none'}. Encode: ${enc}. Max ${ (env.maxResolution || []).join('×') || '?' }. ` +
        `WebGL2 ${env.gpu?.webgl2 ? 'yes' : 'no'}${env.gpu?.renderer ? ' (' + env.gpu.renderer + ')' : ''}. ` +
        `OffscreenCanvas ${env.env?.offscreenCanvas ? 'yes' : 'no'}, Worker ${env.env?.workers ? 'yes' : 'no'}, OPFS ${env.env?.opfs ? 'yes' : 'no'}. ` +
        `HW H.264 hint: ${hw}. ${env.deviceMemoryGB ?? '?'} GB, ${env.hardwareConcurrency ?? '?'} cores.`,
      ...env,
    };
  }, { frac: 0.05 });

  await step('load-h264', 'Load H.264 1080p30 test clip', async () => {
    h264File = await fetchClip(CLIP.h264);
    const p = await DVidEngine.probe(h264File);
    return { ok: p.kind === 'video' && p.playable !== undefined, summary: `${p.videoCodec || '?'} ${p.width}x${p.height} ${p.duration?.toFixed(2)} s, playable=${p.playable}`, probe: p, bytes: h264File.size };
  }, { frac: 0.1 });

  await step('seek-h264', 'Seek accuracy — H.264 1080p (random + scrub, barcodes)', async () => {
    if (!h264File) throw new Error('H.264 clip not loaded');
    const d = await seekSuite(h264File);
    d.ok = d.wrong === 0 && d.firstFrameBarcode === 0;
    d.summary = summarizeSeek(d);
    if (!d.ok) d.error = `${d.wrong} wrong frame(s); first barcode=${d.firstFrameBarcode}`;
    return d;
  }, { frac: 0.25 });

  await step('seek-vp9', 'Seek accuracy — VP9 720p (random + scrub, barcodes)', async () => {
    vp9File = await fetchClip(CLIP.vp9);
    const d = await seekSuite(vp9File);
    d.ok = d.wrong === 0 && d.firstFrameBarcode === 0;
    d.summary = summarizeSeek(d);
    if (!d.ok) d.error = `${d.wrong} wrong frame(s); first barcode=${d.firstFrameBarcode}`;
    return d;
  }, { frac: 0.4 });

  await step('hevc', 'HEVC import (native only; no 32 MB wasm fallback)', async () => {
    const f = await fetchClip(CLIP.hevc);
    try {
      // allowFallback:false — do not pull the ~32 MB ffmpeg.wasm just to report "not native".
      const h = await DVidEngine.openMedia(f, { allowFallback: false });
      const info = h.info;
      const fr = await h.getFrameAt(0);
      const bc = readBarcode(fr, fr.displayWidth);
      fr.close(); h.close();
      return {
        ok: !info.viaFallback && bc === 0 && info.video?.decodable,
        summary: `Native HEVC ${info.video?.width}x${info.video?.height}, barcode ${bc}, viaFallback=${info.viaFallback}`,
        info: { codec: info.video?.codec, codecString: info.video?.codecString, width: info.video?.width, height: info.video?.height },
        firstFrameBarcode: bc,
        error: info.viaFallback ? 'Decoded only after transcode (not native)' : (bc !== 0 ? 'barcode mismatch' : null),
      };
    } catch (e) {
      return {
        ok: false,
        error: (e && e.code ? e.code + ': ' : '') + String(e && e.message || e),
        summary: 'HEVC is not decodable natively on this browser (common on desktop Linux Chrome; iPhone and many Androids should pass).',
      };
    }
  }, { skipIf: skip.hevc, skipReason: 'Skipped by user', frac: 0.48 });

  await step('decode-fps', 'Sequential decode fps — H.264 1080p30 5 s', async () => {
    if (!h264File) throw new Error('H.264 clip not loaded');
    const d = await decodeFps(h264File);
    d.ok = d.decodeFps > 0 && d.frames > 0;
    d.summary = `${d.decodeFps} fps (${d.frames} frames in ${d.ms} ms)`;
    return d;
  }, { skipIf: skip.seq, skipReason: 'Skipped by user', frac: 0.58 });

  await step('export-1080', 'Export 1080p30, no edits (5 s)', async () => {
    if (!h264File) throw new Error('H.264 clip not loaded');
    const d = await exportBench(h264File, { width: 1920, height: 1080, fps: 30, name: '1080p-plain' });
    d.ok = d.frames === 150 && d.width === 1920 && d.height === 1080;
    d.summary = summarizeExport(d);
    if (!d.ok) d.error = `unexpected output ${d.width}x${d.height}, ${d.frames} frames`;
    return d;
  }, { frac: 0.72 });

  await step('export-1080-filtered', 'Export 1080p30, warm filter + vignette (5 s)', async () => {
    if (!h264File) throw new Error('H.264 clip not loaded');
    const d = await exportBench(h264File, {
      width: 1920, height: 1080, fps: 30, name: '1080p-filtered',
      filter: { brightness: 0.05, contrast: 1.1, saturation: 1.2, preset: 'warm', vignette: 0.35 },
    });
    d.ok = d.frames === 150 && d.renderer != null;
    d.summary = summarizeExport(d);
    return d;
  }, { skipIf: skip.filtered, skipReason: 'Skipped by user', frac: 0.86 });

  const can4k = !!(env && (env.exportOptions?.resolutions || []).includes('4k'));
  await step('export-4k', 'Export 4K30 (upscaled 1080p source, 5 s)', async () => {
    if (!h264File) throw new Error('H.264 clip not loaded');
    const d = await exportBench(h264File, { width: 1920, height: 1080, fps: 30, resolution: '4k', name: '4k' });
    d.ok = d.width === 3840 && d.height === 2160 && d.frames === 150;
    d.summary = summarizeExport(d);
    if (!d.ok) d.error = `unexpected output ${d.width}x${d.height}, ${d.frames} frames`;
    return d;
  }, { skipIf: skip['4k'] || !can4k, skipReason: skip['4k'] ? 'Skipped by user' : '4K encode is not available on this device (capabilities.exportOptions)', frac: 0.96 });

  results.finishedAt = new Date().toISOString();
  results.elapsedMs = Date.parse(results.finishedAt) - Date.parse(results.startedAt);
  results.summary = {
    pass: tests.filter(t => t.ok && !t.skipped).length,
    fail: tests.filter(t => !t.ok && !t.skipped).length,
    skip: tests.filter(t => t.skipped).length,
  };
  lastResults = results;
  setProg(1, results.summary.fail ? 'Done — some tests failed.' : 'Done — all run tests passed.');
  renderResults(results);
  $('copy').disabled = false;
  $('save').disabled = false;
  $('run').disabled = false;
  running = false;
  return results;
}

function resultsJson() {
  return JSON.stringify(lastResults, null, 2);
}

$('run').onclick = () => runAll().catch(e => {
  running = false; $('run').disabled = false;
  $('status').textContent = 'Run failed: ' + (e && e.message || e);
});
$('copy').onclick = async () => {
  if (!lastResults) return;
  const text = resultsJson();
  try {
    await navigator.clipboard.writeText(text);
    $('status').textContent = 'Results copied to the clipboard.';
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); $('status').textContent = 'Results copied to the clipboard.'; }
    catch { $('status').textContent = 'Copy failed — use Save results file instead.'; }
    ta.remove();
  }
};
$('save').onclick = () => {
  if (!lastResults) return;
  const stamp = (lastResults.finishedAt || new Date().toISOString()).replace(/[:.]/g, '-').slice(0, 19);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([resultsJson()], { type: 'application/json' }));
  a.download = `d-vid-tools-diag-${stamp}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};

// Expose for the Playwright check and for ?run=1 / ?probe=1 auto-start.
window.__dvidDiag = { runAll, getResults: () => lastResults, DVidEngine };
const q = new URLSearchParams(location.search);
if (q.has('run') || q.get('probe') === '1') {
  if (q.get('skip4k') === '1') $('skip4k').checked = true;
  if (q.get('skipFiltered') === '1') $('skipFiltered').checked = true;
  if (q.get('skipSeq') === '1') $('skipSeq').checked = true;
  if (q.get('skipHevc') === '1') $('skipHevc').checked = true;
  runAll();
}
