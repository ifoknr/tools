// ClipTune page: picking a file, the inspector, the options, the plan, progress and the result.
// The text in the HTML switches language through common.js; the text made here comes from T.
import { inspect, plan, run, missingFeatures, canCopy, canGhost, cleanupStorage, UserError, DECLARED_FPS, MAX_FPS } from './engine.js';

const $ = (id) => document.getElementById(id);
const en = () => window.IF && IF.lang() === 'en';
const T = {
  res: ['الأبعاد', 'Resolution'], fps: ['الإطارات', 'Frame rate'], codec: ['الترميز', 'Codec'], bitrate: ['معدل البت', 'Bitrate'],
  dur: ['المدة', 'Duration'], hdr: ['HDR', 'HDR'], color: ['الألوان', 'Colour'], size: ['الحجم', 'File size'], audio: ['الصوت', 'Audio'],
  container: ['الحاوية', 'Container'], yes: ['نعم', 'Yes'], no: ['لا', 'No'], none: ['ما فيه', 'None'], upright: ['بالطول', 'upright'],
  faststart: ['الفهرس في البداية', 'Index at the front'], header: ['رأس التوقيت', 'Timing header'],
  rotated: ['مسجّل بتدوير {r}°', 'stored rotated {r}°'],
  hdrOn: ['نعم، {k}', 'Yes, {k}'],
  noDecode: ['هذا المتصفح ما يقدر يفك ترميز {c} في هذا الجهاز. جرّب Chrome أو Safari على جهاز يدعمه، أو صدّر المقطع بـ H.264.', 'This browser cannot decode {c} on this device. Try Chrome or Safari on a device that supports it, or export the video as H.264.'],
  pScale: ['يصغر من {a} إلى {b} (Lanczos)', 'Scaled from {a} to {b} (Lanczos)'],
  pKeep: ['يبقى {a}: أصغر من 1080p، وما يتكبّر', 'Kept at {a}: smaller than 1080p, never enlarged'],
  pSame: ['يبقى {a}', 'Kept at {a}'],
  pHdr: ['{k} إلى SDR ‏BT.709 (منحنى BT.2390)', '{k} to SDR BT.709 (BT.2390 tone curve)'],
  pSdr: ['ألوان BT.709 ومعلّمة في الملف', 'BT.709 colour, tagged in the file'],
  pFps: ['{f} إطار بالثانية، ثابتة', '{f} fps, constant'],
  pFpsCap: ['{s} إطار تنزل لـ {f} (الحد الأعلى 60)', '{s} fps brought to {f} fps (60 at most)'],
  pEnc: ['H.264 {p}، ‏{b} Mb/s {m}، ‏8-bit 4:2:0', 'H.264 {p}, {b} Mb/s {m}, 8-bit 4:2:0'],
  cbr: ['ثابت', 'constant'], vbr: ['متغير', 'variable'],
  nMain: ['هذا المتصفح ما يدعم H.264 High بهذي الإعدادات، فبيستخدم Main.', 'This browser does not offer H.264 High for these settings, so Main is used.'],
  nVbr: ['المعدل الثابت غير مدعوم هنا، فبيكون متغير بنفس المتوسط.', 'Constant bitrate is not offered here, so it is variable at the same average.'],
  nLow: ['هذا المتصفح ما يقبل {b} Mb/s، فبينزل لـ {c} Mb/s.', 'This browser does not accept {b} Mb/s, so {c} Mb/s is used.'],
  aEnc: ['الصوت: AAC بتردد 48 kHz و192 kb/s', 'Sound: AAC, 48 kHz, 192 kb/s'],
  aCopy48: ['الصوت: AAC بتردد 48 kHz أصلاً، ينسخ زي ما هو', 'Sound: already AAC at 48 kHz, copied as it is'],
  aCopyNoEnc: ['الصوت: هذا المتصفح ما يرمّز AAC، فينسخ صوتك (AAC، {r} kHz) زي ما هو', 'Sound: this browser cannot encode AAC, so your sound (AAC, {r} kHz) is copied as it is'],
  aNone: ['بدون صوت: المقطع ما فيه صوت', 'No sound: the video has none'],
  aDrop: ['بدون صوت: هذا المتصفح ما يقدر يحوّل صوت {c} إلى AAC', 'No sound: this browser cannot turn {c} sound into AAC'],
  pSharp: ['توضيح خفيف بعد التصغير', 'Light sharpening after scaling'],
  pNoSharp: ['بدون توضيح', 'No sharpening'],
  pFast: ['الفهرس (moov) في بداية الملف', 'Index (moov) at the start of the file'],
  pTrick: ['رأس التوقيت يعلن {d} إطار بنفس المدة (تجريبي)', 'Timing headers declare {d} fps at the same length (experimental)'],
  pTrickNo: ['رأس الـ 60 إطار للمقاطع اللي فوق 30 إطار بس، فما بيتغير شيء هنا', 'The 60 fps header is only for videos above 30 fps, so nothing changes here'],
  noEnc: ['هذا المتصفح ما يقدر يرمّز H.264 بدقة {s}. جرّب Chrome أو Edge أو Safari الحديث.', 'This browser cannot encode H.264 at {s}. Try a recent Chrome, Edge or Safari.'],
  frames: ['الإطار {a} من {b}', 'Frame {a} of {b}'],
  eta: ['باقي تقريباً {t}', 'About {t} left'], starting: ['يبدأ…', 'Starting…'], finishing: ['يكمّل الملف…', 'Finishing the file…'],
  doneIn: ['خلص في {t}', 'Done in {t}'], canceled: ['انلغى.', 'Canceled.'],
  e_webcodecs: ['هذا المتصفح ما فيه WebCodecs اللي تحتاجه الأداة لفك وترميز الفيديو. استخدم Chrome أو Edge أو Safari 16.4 وأحدث.', 'This browser lacks WebCodecs, which the tool needs to decode and encode video. Use Chrome, Edge, or Safari 16.4 or later.'],
  e_webgl2: ['هذا المتصفح أو الجهاز ما يدعم WebGL 2 اللي تحتاجه الأداة لمعالجة الصورة.', 'This browser or device does not support WebGL 2, which the tool needs for the picture work.'],
  e_streams: ['هذا المتصفح قديم على الأداة. حدّثه وجرّب مرة ثانية.', 'This browser is too old for the tool. Update it and try again.'],
  'e_not-video': ['ما قدرت أقرا هذا الملف كفيديو. استخدم MP4 أو MOV.', 'This file could not be read as a video. Use MP4 or MOV.'],
  'e_no-video': ['هذا الملف ما فيه مسار فيديو.', 'This file has no video track.'],
  'e_no-encoder': ['هذا المتصفح ما يقدر يرمّز H.264 بهذي الدقة.', 'This browser cannot encode H.264 at this size.'],
  'e_encode-failed': ['الترميز فشل في هذا المتصفح.', 'Encoding failed in this browser.'],
  e_generic: ['صار خطأ: {m}', 'Something went wrong: {m}'],
  'e_cannot-copy': ['هذا الفيديو ما ينفع ينسخ زي ما هو. اختر طريقة 1080p.', 'This video cannot be copied as it is. Choose the 1080p mode.'],
  'e_both-experimental': ['الخياران التجريبيان ما يجتمعون: اختر واحد.', 'The two experimental options cannot be combined: choose one.'],
  e_ghost: ['الإطارات الوهمية ما تنفع مع هذا الملف ({m}). طفّها وجرّب مرة ثانية.', 'Ghost frames do not work with this file ({m}). Turn them off and try again.'],
  noDecodeCopy: ['هذا المتصفح ما يقدر يفك ترميز {c} في هذا الجهاز، فطريقة 1080p مو متاحة هنا. طريقة بدون إعادة ترميز تشتغل.', 'This browser cannot decode {c} on this device, so the 1080p mode is not available here. The no re-encode mode works.'],
  cCopyV: ['الفيديو ينسخ زي ما هو: {c}، ‏{d}، ‏{f} إطار، ‏{b}', 'Video copied as it is: {c}, {d}, {f} fps, {b}'],
  cCopyA: ['الصوت ينسخ زي ما هو: {c}', 'Sound copied as it is: {c}'],
  cClean: ['ملف MP4 نظيف: علامة isom، والفهرس (moov) في البداية{h}', 'Clean MP4: isom brand, index (moov) at the start{h}'],
  cHvc1: ['، ووسم hvc1', ', hvc1 tag'],
  cMeta: ['بدون الموقع والعنوان والوسوم الثانية', 'Location, title and other tags left out'],
  cHdr: ['الـ HDR يبقى HDR (التطبيق يحوّله بنفسه). اختر طريقة 1080p لو تبي تحوّله هنا لـ SDR.', 'HDR stays HDR (the app converts it itself). Choose the 1080p mode to bring it to SDR here.'],
  pGhost: ['إطارات وهمية: الفهرس يعلن {m} أضعاف الإطارات الحقيقية (تجريبي)', 'Ghost frames: the index declares {m} times the real frames (experimental)'],
  pGhostNo: ['الإطارات الوهمية لـ H.264 بس', 'Ghost frames are for H.264 only'],
  pGhostBig: ['الإطارات الوهمية تحتاج ملف أصغر من 4 GB، فما بتنضاف هنا', 'Ghost frames need a file under 4 GB, so they are not added here'],
  nMem: ['هذا المتصفح بيحفظ النسخة الجديدة في الذاكرة، وهي هنا أكبر من 1 GB: ممكن يقفل الصفحة. على جهاز ذاكرته قليلة جرّب مقطع أقصر أو كمبيوتر.', 'This browser keeps the new copy in memory, and here it is over 1 GB: the page may be closed. On a device with little memory, try a shorter video or a computer.'],
  gErr: ['ما قدرت أضيف الإطارات الوهمية ({m})، فهذا الملف العادي بدونها.', 'Ghost frames could not be added ({m}), so this is the normal file without them.'],
  oFrag: ['ملف مجزّأ: انسخ عن طريق Mediabunny، فممكن بداية الصوت تختلف شوي.', 'A fragmented file: copied through Mediabunny, so the start of the sound may differ slightly.'],
  oDropped: ['انشالت مسارات ثانية ما يحتاجها الرفع ({m}).', 'Other tracks the upload does not need were left out ({m}).'],
  tracks: ['طول المسارات (tkhd)', 'Track lengths (tkhd)'],
  progPct: ['{p}% خلص', '{p}% done'],
  ghostRow: ['الإطارات المعلنة', 'Declared frames'],
  ghostVal: ['{n} ({r} حقيقي × {m})', '{n} ({r} real × {m})'],
  copying: ['ينسخ', 'Copying'],
  e_memory: ['الجهاز ما عنده ذاكرة كافية لهذا المقطع. سكّر التبويبات الثانية وجرّب، أو استخدم كمبيوتر.', 'The device ran out of memory for this video. Close other tabs and try again, or use a computer.'],
};
const t = (k, vars) => { let s = (T[k] || [k, k])[en() ? 1 : 0]; for (const [a, b] of Object.entries(vars || {})) s = s.split('{' + a + '}').join(b); return s; };
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
// A value for a spec row: numbers and Latin text in <bdi dir="ltr"> runs, so "1920 × 1080" keeps its order
// inside Arabic, and the row's own direction follows its first Arabic or Latin letter (dir="auto").
const valueHtml = (v) => String(v == null ? '' : v).split(/([\u0600-\u06FF][\u0600-\u06FF\s،]*)/).map((part) => {
  if (/[\u0600-\u06FF]/.test(part) || !/[0-9A-Za-z]/.test(part)) return esc(part);
  const m = /^(\s*)(.*?)(\s*)$/s.exec(part);
  return m[1] + '<bdi dir="ltr">' + esc(m[2]) + '</bdi>' + m[3];
}).join('');

const fmtMb = (bps) => (bps >= 1e6 ? (bps / 1e6).toFixed(bps >= 1e7 ? 0 : 1) + ' Mb/s' : Math.round(bps / 1e3) + ' kb/s');
const fmtSize = (b) => (b >= 1e9 ? (b / 1e9).toFixed(2) + ' GB' : (b / 1e6).toFixed(1) + ' MB');
const fmtFps = (f) => (Math.abs(f - Math.round(f)) < 0.005 ? String(Math.round(f)) : f.toFixed(2));
function fmtTime(s) {
  if (!isFinite(s)) return '—';
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0');
}
const CODEC = { avc: 'H.264', hevc: 'HEVC (H.265)', vp9: 'VP9', av1: 'AV1', vp8: 'VP8', aac: 'AAC', opus: 'Opus', mp3: 'MP3', ac3: 'AC-3', eac3: 'E-AC-3', flac: 'FLAC', alac: 'ALAC' };
const codecName = (c) => CODEC[c] || (c ? String(c).toUpperCase() : '—');
// HDR comes from one signal (engine.js hdrOf: the transfer function), the same for the specs and the plan.
const hdrName = (v) => ({ pq: 'HDR10 (PQ)', hlg: 'HLG' }[v && v.hdrKind] || '');
function colorName(cs) {
  if (!cs || !cs.primaries) return 'BT.709 ?';
  const p = { bt709: 'BT.709', bt2020: 'BT.2020', smpte170m: 'BT.601', bt470bg: 'BT.601', smpte432: 'Display P3' }[cs.primaries] || cs.primaries;
  return p + (cs.fullRange ? ', full range' : '');
}

const state = { file: null, info: null, plan: null, mode: 'copy', modesOk: null, rate: 25, running: null, result: null, url: null, outInfo: null, error: null };

function specRows(rows) {
  return rows.map(([k, v, cls]) => '<div' + (cls ? ' class="' + cls + '"' : '') + '><dt>' + esc(t(k)) + '</dt><dd dir="auto">' + valueHtml(v) + '</dd></div>').join('');
}

function renderSpecs() {
  const i = state.info;
  if (!i) return;
  const v = i.video, a = i.audio;
  const dims = v.width + ' × ' + v.height + (v.height > v.width ? ' (' + t('upright') + ')' : '');
  const rows = [
    ['res', dims],
    ['fps', fmtFps(v.fps) + ' fps'],
    ['codec', codecName(v.codec) + (v.profile ? ' ' + v.profile : '')],
    ['bitrate', fmtMb(v.bitrate)],
    ['dur', fmtTime(i.duration)],
    ['hdr', v.hdr ? t('hdrOn', { k: hdrName(v) }) : t('no'), v.hdr ? 'hi' : ''],
    ['color', colorName(v.colorSpace)],
    ['size', fmtSize(i.size)],
    ['audio', a ? codecName(a.codec) + ', ' + (a.sampleRate / 1000) + ' kHz, ' + (a.channels === 1 ? 'mono' : a.channels === 2 ? 'stereo' : a.channels + ' ch') + (a.bitrate && isFinite(a.bitrate) ? ', ' + fmtMb(a.bitrate) : '') : t('none')],
  ];
  $('specs').innerHTML = specRows(rows);
  $('fname').textContent = i.name;
  $('srcNote').textContent = v.rotation ? t('rotated', { r: v.rotation }) : '';
}

function renderPlan() {
  const p = state.plan, i = state.info;
  if (!p || !i) { $('plan').innerHTML = ''; return; }
  const v = i.video, items = [];
  const a = v.width + ' × ' + v.height, b = p.size.w + ' × ' + p.size.h;
  if (p.mode === 'copy') { renderCopyPlan(p, i); return; }
  items.push([p.size.scaled ? t('pScale', { a, b }) : (Math.max(v.width, v.height) < 1920 && Math.min(v.width, v.height) < 1080 ? t('pKeep', { a: b }) : t('pSame', { a: b }))]);
  items.push([p.hdr ? t('pHdr', { k: hdrName(v) }) : t('pSdr')]);
  items.push([v.fps > MAX_FPS ? t('pFpsCap', { s: fmtFps(v.fps), f: fmtFps(p.fps) }) : t('pFps', { f: fmtFps(p.fps) })]);
  if (p.enc) {
    items.push([t('pEnc', { p: p.enc.profile, b: Math.round(p.enc.config.bitrate / 1e6), m: t(p.enc.config.bitrateMode === 'constant' ? 'cbr' : 'vbr') })]);
    if (p.enc.notes.includes('main-profile')) items.push([t('nMain'), 'note']);
    if (p.enc.notes.includes('variable-bitrate')) items.push([t('nVbr'), 'note']);
    if (p.enc.notes.includes('lower-bitrate')) items.push([t('nLow', { b: state.rate, c: Math.round(p.enc.config.bitrate / 1e6) }), 'note']);
  } else {
    items.push([t('noEnc', { s: b }), 'note']);
  }
  const au = p.audio;
  if (au.mode === 'encode') items.push([t('aEnc')]);
  else if (au.mode === 'copy') items.push([au.reason === 'already-aac48' ? t('aCopy48') : t('aCopyNoEnc', { r: (i.audio.sampleRate / 1000) }), au.reason === 'already-aac48' ? '' : 'note']);
  else items.push([au.reason === 'no-audio' ? t('aNone') : t('aDrop', { c: codecName(i.audio && i.audio.codec) }), au.reason === 'no-audio' ? '' : 'note']);
  items.push([p.sharpen ? t('pSharp') : t('pNoSharp')]);
  items.push([t('pFast')]);
  experimentalItems(p, i, items);
  showPlan(items);
  $('start').disabled = !p.enc || !!state.running;
}

function experimentalItems(p, i, items) {
  if ($('ghost').checked) {
    items.push(p.ghost ? [t('pGhost', { m: p.ghost.multiplier }), 'note'] : [t(p.ghostNo === 'too-large' ? 'pGhostBig' : 'pGhostNo'), 'note']);
  }
  if ($('fpsHeader').checked) items.push(p.trick ? [t('pTrick', { d: DECLARED_FPS }), 'note'] : [t('pTrickNo'), 'note']);
  if (p.memoryWarning) items.push([t('nMem'), 'note']);
}

function showPlan(items) {
  $('plan').innerHTML = items.map(([s, cls]) => '<li' + (cls ? ' class="' + cls + '"' : '') + '><span>' + valueHtml(s) + '</span></li>').join('');
}

function renderCopyPlan(p, i) {
  const v = i.video, items = [];
  items.push([t('cCopyV', { c: codecName(v.codec) + (v.profile ? ' ' + v.profile : ''), d: v.width + ' × ' + v.height, f: fmtFps(v.fps), b: fmtMb(v.bitrate) })]);
  if (p.audio.mode === 'copy') items.push([t('cCopyA', { c: codecName(i.audio.codec) })]);
  else items.push([p.audio.reason === 'no-audio' ? t('aNone') : t('aDrop', { c: codecName(i.audio && i.audio.codec) }), p.audio.reason === 'no-audio' ? '' : 'note']);
  items.push([t('cClean', { h: v.codec === 'hevc' ? t('cHvc1') : '' })]);
  items.push([t('cMeta')]);
  if (p.hdr) items.push([t('cHdr'), 'note']);
  experimentalItems(p, i, items);
  showPlan(items);
  $('start').disabled = !!state.running;
}

const options = () => ({ mode: state.mode, bitrate: state.rate * 1e6, sharpen: $('sharpen').checked, fpsHeader: $('fpsHeader').checked, ghost: $('ghost').checked });

let planSeq = 0;
async function replan() {
  if (!state.info) return;
  const seq = ++planSeq;
  const p = await plan(state.info, options());
  if (seq !== planSeq) return;
  state.plan = p;
  renderPlan();
}

function showError(key, vars) {
  state.error = [key, vars];
  renderError();
}
function renderError() {
  const el = $('err');
  if (!state.error) { el.hidden = true; return; }
  el.hidden = false; el.textContent = t(state.error[0], state.error[1]);
}
function errorKey(e) {
  if (e instanceof UserError && T['e_' + e.code]) return ['e_' + e.code];
  if (e && /^ghost-/.test(e.code || '')) return ['e_ghost', { m: e.code.slice(6) }];
  const m = String(e && (e.message || e.name) || e);
  if (/memory|allocation/i.test(m)) return ['e_memory'];
  return ['e_generic', { m }];
}

function resetResult() {
  if (state.url) URL.revokeObjectURL(state.url);
  if (state.result && state.result.discard) state.result.discard().catch(() => {});
  state.url = null; state.result = null; state.outInfo = null;
  $('preview').removeAttribute('src'); $('preview').load();
  $('done').hidden = true;
}

async function pick(file) {
  if (!file || state.running) return;
  resetResult();
  state.error = null; renderError();
  state.file = file; state.info = null; state.plan = null;
  $('work').hidden = false;
  $('fname').textContent = file.name;
  $('specs').innerHTML = ''; $('plan').innerHTML = ''; $('srcNote').textContent = '';
  $('start').disabled = true;
  try {
    state.info = await inspect(file);
  } catch (e) {
    showError(...errorKey(e));
    return;
  }
  renderSpecs();
  const v = state.info.video, cname = codecName(v.codec) + (v.profile ? ' ' + v.profile : '');
  const copyOk = canCopy(state.info) && !missingFeatures('copy').length;
  const encOk = v.canDecode && !missingFeatures('encode').length;
  if (!copyOk && !encOk) {
    showError(v.canDecode ? 'e_' + (missingFeatures('encode')[0] || 'streams') : 'noDecode', { c: cname });
    return;
  }
  if (copyOk && !v.canDecode) showError('noDecodeCopy', { c: cname });
  state.modesOk = { copy: copyOk, encode: encOk };
  setMode(copyOk ? 'copy' : 'encode');
  await replan();
  $('work').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function syncWarn() {
  $('fpsWarn').hidden = !$('fpsHeader').checked;
  $('ghostWarn').hidden = !$('ghost').checked;
}

/** Which options apply to the file and the mode; the two experimental ones exclude each other. */
function syncToggles() {
  const i = state.info, busy = !!state.running;
  const trickable = !!i && (state.mode === 'copy' ? i.video.fps : Math.min(i.video.fps, MAX_FPS)) > DECLARED_FPS;
  const ghostable = !!i && canGhost(i, state.mode);
  if (!trickable) $('fpsHeader').checked = false;
  if (!ghostable) $('ghost').checked = false;
  $('fpsHeader').disabled = busy || !trickable || $('ghost').checked;
  $('ghost').disabled = busy || !ghostable || $('fpsHeader').checked;
  $('modes').querySelectorAll('button').forEach((b) => (b.disabled = busy || !(state.modesOk && state.modesOk[b.dataset.m])));
  document.querySelectorAll('#rates button, #sharpen').forEach((b) => (b.disabled = busy));
  syncWarn();
}

function setMode(m) {
  state.mode = m;
  $('modes').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.m === m)));
  $('encOpts').hidden = m !== 'encode';
  $('modeCopy').hidden = m !== 'copy';
  $('modeEnc').hidden = m !== 'encode';
  syncToggles();
}

function progress(pr) {
  const pct = Math.round(pr.fraction * 1000) / 10;
  $('progBar').firstElementChild.style.width = pct + '%';
  $('progBar').setAttribute('aria-valuenow', String(Math.round(pct)));
  state.progress = pr;
  renderProgress();
}
function renderProgress() {
  const pr = state.progress;
  if (!pr) { $('progTx').textContent = t('starting'); $('eta').textContent = ''; return; }
  $('progTx').textContent = pr.phase === 'finishing' ? t('finishing') : (pr.phase === 'copy' ? t('copying') : t('frames', { a: pr.done, b: pr.total })) + ' · ' + Math.round(pr.fraction * 100) + '%';
  $('eta').textContent = pr.phase === 'finishing' || pr.etaSeconds == null ? '' : t('eta', { t: fmtTime(pr.etaSeconds) });
  // The live region speaks only every 10% and at the finishing step, not on every frame.
  const step = pr.phase === 'finishing' ? 'f' : String(Math.floor(pr.fraction * 10));
  if (step !== state.spoken) { state.spoken = step; $('progLive').textContent = pr.phase === 'finishing' ? t('finishing') : t('progPct', { p: Math.floor(pr.fraction * 10) * 10 }); }
}

async function start() {
  if (!state.info || !state.plan || (state.plan.mode === 'encode' && !state.plan.enc) || state.running) return;
  resetResult();
  state.error = null; renderError();
  const ac = new AbortController();
  state.running = ac; state.progress = null; state.spoken = null;
  $('start').disabled = true; $('change').disabled = true; $('prog').hidden = false; renderProgress();
  $('progBar').firstElementChild.style.width = '0%';
  syncToggles();
  let lock = null;
  try { lock = navigator.wakeLock ? await navigator.wakeLock.request('screen') : null; } catch (e) { lock = null; }
  try {
    const opts = { ...options(), forceBrowser: /[?&]browsercolor\b/.test(location.search) };
    const r = await run(state.file, state.info, opts, progress, ac.signal);
    state.result = r;
    state.url = URL.createObjectURL(r.blob);
    const base = state.file.name.replace(/\.[^.]+$/, '') || 'video';
    $('dl').href = state.url; $('dl').download = base + '-cliptune' + (r.plan.mode === 'copy' ? '-copy' : '') + (r.plan.trick ? '-30h' : '') + (r.ghost ? '-ghost' : '') + '.mp4';
    $('preview').src = state.url;
    try { state.outInfo = await inspect(new File([r.blob], $('dl').download, { type: 'video/mp4' })); } catch (e) { state.outInfo = null; }
    renderDone();
    $('done').hidden = false;
    window.__cliptune = { ok: true, mode: r.plan.mode, seconds: r.seconds, frames: r.frames, path: r.path, storage: r.storage, notes: r.notes, ghostError: r.ghostError || null, moov: r.moov, changes: r.changes, ghost: r.ghost, plan: { size: r.plan.size, fps: r.plan.fps, enc: r.plan.enc && r.plan.enc.config, audio: r.plan.audio } };
  } catch (e) {
    if (e && e.name === 'AbortError') { state.error = ['canceled']; renderError(); }
    else { console.error(e); showError(...errorKey(e)); }
    window.__cliptune = { ok: false, error: String(e && e.stack || e) };
  } finally {
    if (lock) lock.release().catch(() => {});
    state.running = null;
    $('prog').hidden = true; $('change').disabled = false;
    syncToggles();
    renderPlan();
  }
}

function renderDone() {
  const r = state.result, o = state.outInfo;
  if (!r) return;
  const rows = [];
  if (o) {
    const v = o.video;
    rows.push(['res', v.width + ' × ' + v.height]);
    rows.push(['codec', codecName(v.codec) + (v.profile ? ' ' + v.profile : '')]);
    rows.push(['fps', r.plan.trick ? fmtFps(r.plan.fps) + ' fps → ' + DECLARED_FPS + ' (' + t('header') + ')' : fmtFps(r.ghost ? r.plan.fps : v.fps) + ' fps']);
    if (r.ghost) rows.push(['ghostRow', t('ghostVal', { n: r.ghost.declared_frames, r: r.ghost.original_frames, m: r.ghost.multiplier })]);
    if (!r.ghost) rows.push(['bitrate', fmtMb(v.bitrate)]);
    rows.push(['color', colorName(v.colorSpace)]);
    rows.push(['audio', o.audio ? codecName(o.audio.codec) + ', ' + (o.audio.sampleRate / 1000) + ' kHz' + (o.audio.bitrate && isFinite(o.audio.bitrate) ? ', ' + fmtMb(o.audio.bitrate) : '') : t('none')]);
    // The declared length (mvhd): with the experimental options the sample tables add up to more on purpose.
    const mv = r.moov && r.moov.mvhd;
    rows.push(['dur', fmtTime(mv && mv.timescale ? mv.duration / mv.timescale : o.duration)]);
  }
  const tk = r.moov && r.moov.tracks.filter((x) => x.tkhd && (x.handler === 'vide' || x.handler === 'soun'));
  if (tk && tk.length) rows.push(['tracks', tk.map((x) => (x.handler === 'vide' ? 'video ' : 'audio ') + x.tkhd.seconds.toFixed(3) + ' s').join(' · ')]);
  rows.push(['faststart', t('yes')]);
  rows.push(['size', fmtSize(r.blob.size)]);
  $('outSpecs').innerHTML = specRows(rows) + '<div><dt>' + esc(t('doneIn', { t: fmtTime(r.seconds) })) + '</dt><dd></dd></div>';
  const notes = [];
  if (r.ghostError) notes.push(t('gErr', { m: r.ghostError.replace(/^ghost-/, '') }));
  for (const n of r.notes || []) {
    if (n === 'fragmented-copy') notes.push(t('oFrag'));
    else if (n.startsWith('dropped-tracks:')) notes.push(t('oDropped', { m: n.slice(15) }));
  }
  $('outNote').textContent = notes.join(' ');
  $('outNote').hidden = !notes.length;
}

function init() {
  cleanupStorage(); // files an earlier visit left in the browser's private storage
  const miss = missingFeatures('copy');
  if (miss.length) {
    const el = $('unsupported');
    const show = () => { el.textContent = miss.map((m) => t('e_' + m)).join(' '); };
    el.hidden = false; show(); IF.onLang(show);
    $('drop').classList.add('off');
    $('file').disabled = true;
    return;
  }
  $('file').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; pick(f); });
  const drop = $('drop');
  ['dragenter', 'dragover'].forEach((n) => drop.addEventListener(n, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((n) => drop.addEventListener(n, () => drop.classList.remove('over')));
  drop.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) pick(f); });
  // A file dropped anywhere else on the page should not open in the tab.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) pick(f); });
  $('change').addEventListener('click', () => $('file').click());
  $('again').addEventListener('click', () => $('file').click());
  $('rates').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-r]');
    if (!b || b.disabled) return;
    state.rate = +b.dataset.r;
    $('rates').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    replan();
  });
  $('modes').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-m]');
    if (!b || b.disabled || state.running) return;
    setMode(b.dataset.m);
    replan();
  });
  $('sharpen').addEventListener('change', replan);
  $('fpsHeader').addEventListener('change', () => { syncToggles(); replan(); });
  $('ghost').addEventListener('change', () => { syncToggles(); replan(); });
  $('start').addEventListener('click', start);
  $('cancel').addEventListener('click', () => { if (state.running) state.running.abort(); });
  IF.onLang(() => { renderSpecs(); renderPlan(); renderError(); renderDone(); if (state.running) renderProgress(); });
  window.addEventListener('beforeunload', (e) => { if (state.running) { e.preventDefault(); e.returnValue = ''; } });
}
init();
