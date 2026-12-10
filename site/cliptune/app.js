// ClipTune page: picking a file, the inspector, the options, the plan, progress and the result.
// The text in the HTML switches language through common.js; the text made here comes from T.
import { loadMediabunny, inspect, plan, run, missingFeatures, canCopy, canGhost, cleanupStorage, UserError, DECLARED_FPS, MAX_FPS } from './engine.js';

const $ = (id) => document.getElementById(id);
const en = () => window.IF && IF.lang() === 'en';
const T = {
  res: ['الأبعاد', 'Resolution'], fps: ['الإطارات', 'Frame rate'], codec: ['الترميز', 'Codec'], bitrate: ['معدل البت', 'Bitrate'],
  dur: ['المدة', 'Duration'], hdr: ['HDR', 'HDR'], color: ['الألوان', 'Colour'], size: ['الحجم', 'File size'], audio: ['الصوت', 'Audio'],
  container: ['الحاوية', 'Container'], yes: ['نعم', 'Yes'], no: ['لا', 'No'], none: ['ما فيه', 'None'], upright: ['بالطول', 'upright'],
  faststart: ['الفهرس في البداية', 'Index at the front'], header: ['رأس التوقيت', 'Timing header'],
  rotated: ['مسجّل بتدوير {r}°', 'stored rotated {r}°'],
  hdrOn: ['نعم، {k}', 'Yes, {k}'],
  noDecode: ['هذا المتصفح ما يقدر يفك ترميز {c} في هذا الجهاز. جرّب Chrome أو Safari على جهاز يدعمه، أو صدّر المقطع بصيغة H.264.', 'This browser cannot decode {c} on this device. Try Chrome or Safari on a device that supports it, or export the video as H.264.'],
  pScale: ['يصغر من {a} إلى {b}', 'Scaled from {a} to {b}'],
  tScale: ['التصغير: مرشّح Lanczos', 'Scaling: Lanczos filter'],
  pKeep: ['يبقى {a}: أصغر من 1080p، وما يتكبّر', 'Kept at {a}: smaller than 1080p, never enlarged'],
  pSame: ['يبقى {a}', 'Kept at {a}'],
  pHdr: ['{k} إلى SDR ‏BT.709 (منحنى BT.2390)', '{k} to SDR BT.709 (BT.2390 tone curve)'],
  pSdr: ['ألوان BT.709 ومعلّمة في الملف', 'BT.709 colour, tagged in the file'],
  pHdrPlain: ['ألوان HDR تتحوّل لألوان عادية (SDR) تطلع صح في التطبيقات', 'HDR colours turned into normal (SDR) colours that look right in the apps'],
  pSdrPlain: ['الألوان معلّمة صح عشان تطلع زي ما هي', 'Colours marked correctly so the apps show them as they are'],
  pEncPlain: ['صورة جديدة بجودة عالية ({b} Mb/s)', 'A new picture in high quality ({b} Mb/s)'],
  aEncPlain: ['الصوت بالصيغة اللي تستخدمها التطبيقات', 'Sound in the format the apps use'],
  aKeepPlain: ['الصوت يبقى زي ما هو', 'Sound kept as it is'],
  fastPlain: ['الملف جاهز للتشغيل السريع', 'The file is ready to play straight away'],
  cSameAV: ['الصورة والصوت بدون أي تغيير', 'Picture and sound unchanged'],
  cSameV: ['الصورة بدون أي تغيير', 'Picture unchanged'],
  unchanged: ['بدون تغيير', 'unchanged'],
  pFps: ['{f} إطار بالثانية، ثابتة', '{f} fps, constant'],
  pFpsCap: ['{s} إطار تنزل لـ {f} (الحد الأعلى 60)', '{s} fps brought to {f} fps (60 at most)'],
  pEnc: ['H.264 {p}، ‏{b} Mb/s {m}، ‏8-bit 4:2:0', 'H.264 {p}, {b} Mb/s {m}, 8-bit 4:2:0'],
  cbr: ['ثابت', 'constant'], vbr: ['متغير', 'variable'],
  nMain: ['هذا المتصفح ما يدعم H.264 High بهذي الإعدادات، فبيستخدم Main.', 'This browser does not offer H.264 High for these settings, so Main is used.'],
  nVbr: ['المعدل الثابت غير مدعوم هنا، فبيكون متغير بنفس المتوسط.', 'Constant bitrate is not offered here, so it is variable at the same average.'],
  nLow: ['هذا المتصفح ما يقبل {b} Mb/s، فبينزل لـ {c} Mb/s.', 'This browser does not accept {b} Mb/s, so {c} Mb/s is used.'],
  aEnc: ['الصوت: AAC بتردد 48 kHz و 192 kb/s', 'Sound: AAC, 48 kHz, 192 kb/s'],
  aCopy48: ['الصوت: AAC بتردد 48 kHz أصلاً، ينسخ زي ما هو', 'Sound: already AAC at 48 kHz, copied as it is'],
  aCopyNoEnc: ['الصوت: هذا المتصفح ما يرمّز AAC، فينسخ صوتك (AAC، {r} kHz) زي ما هو', 'Sound: this browser cannot encode AAC, so your sound (AAC, {r} kHz) is copied as it is'],
  aNone: ['بدون صوت: المقطع ما فيه صوت', 'No sound: the video has none'],
  aDrop: ['بدون صوت: هذا المتصفح ما يقدر يحوّل صوت {c} إلى AAC', 'No sound: this browser cannot turn {c} sound into AAC'],
  pSharp: ['توضيح خفيف بعد التصغير', 'Light sharpening after scaling'],
  pNoSharp: ['بدون توضيح', 'No sharpening'],
  pFast: ['الفهرس (moov) في بداية الملف', 'Index (moov) at the start of the file'],
  pTrick: ['رأس التوقيت يعلن {d} إطار بنفس المدة (تجريبي)', 'Timing headers declare {d} fps at the same length (experimental)'],
  pTrickNo: ['رأس 60 إطار للمقاطع اللي فوق 30 إطار بس، فما بيتغير شيء هنا', 'The 60 fps header is only for videos above 30 fps, so nothing changes here'],
  noEnc: ['هذا المتصفح ما يقدر يرمّز H.264 بدقة {s}. جرّب Chrome أو Edge أو Safari الحديث.', 'This browser cannot encode H.264 at {s}. Try a recent Chrome, Edge or Safari.'],
  frames: ['الإطار {a} من {b}', 'Frame {a} of {b}'],
  eta: ['باقي تقريباً {t}', 'About {t} left'], starting: ['يبدأ…', 'Starting…'], finishing: ['يكمّل الملف…', 'Finishing the file…'],
  doneIn: ['خلص في {t}', 'Done in {t}'], doneFast: ['خلص في أقل من ثانية', 'Done in <1 s'], canceled: ['انلغى.', 'Canceled.'],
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
  cHdr: ['ألوان HDR تبقى زي ما هي، والتطبيق يحوّلها بنفسه. لو تبي تحوّلها هنا لألوان عادية، اختر 1080p.', 'HDR colours stay as they are, and the app converts them itself. To turn them into normal colours here, choose 1080p.'],
  pGhost: ['إطارات وهمية: الفهرس يعلن {m} أضعاف الإطارات الحقيقية (تجريبي)', 'Ghost frames: the index declares {m} times the real frames (experimental)'],
  pGhostNo: ['الإطارات الوهمية لمقاطع H.264 بس', 'Ghost frames are for H.264 only'],
  pGhostBig: ['الإطارات الوهمية تحتاج ملف أصغر من 4 GB، فما بتنضاف هنا', 'Ghost frames need a file under 4 GB, so they are not added here'],
  nMem: ['هذا المتصفح بيحفظ النسخة الجديدة في الذاكرة، وهي هنا أكبر من 1 GB: ممكن يقفل الصفحة. على جهاز ذاكرته قليلة جرّب مقطع أقصر أو كمبيوتر.', 'This browser keeps the new copy in memory, and here it is over 1 GB: the page may be closed. On a device with little memory, try a shorter video or a computer.'],
  gErr: ['ما قدرت أضيف الإطارات الوهمية ({m})، فهذا الملف العادي بدونها.', 'Ghost frames could not be added ({m}), so this is the normal file without them.'],
  oFrag: ['ملف مجزّأ: انسخ عن طريق Mediabunny، فممكن بداية الصوت تختلف شوي.', 'A fragmented file: copied through Mediabunny, so the start of the sound may differ slightly.'],
  oDropped: ['انشالت مسارات ثانية ما يحتاجها الرفع ({m}).', 'Other tracks the upload does not need were left out ({m}).'],
  tracks: ['طول الصورة والصوت (tkhd)', 'Picture and sound lengths (tkhd)'],
  progPct: ['{p}% خلص', '{p}% done'],
  ghostRow: ['الإطارات المعلنة', 'Declared frames'],
  ghostVal: ['{n} ({r} حقيقي × {m})', '{n} ({r} real × {m})'],
  copying: ['ينسخ', 'Copying'],
  dimsUp: ['{d} (بالطول)', '{d} (upright)'],
  colGuess: ['غالبًا BT.709', 'BT.709 (probably)'], fullRange: ['نطاق كامل', 'full range'],
  mono: ['مونو', 'mono'], stereo: ['ستيريو', 'stereo'], chans: ['{n} قنوات', '{n} channels'],
  fpsVal: ['{f} إطار/ث', '{f} fps'],
  fpsTrick: ['{f} إطار/ث، والرؤوس تعلن {d}', '{f} fps, the headers declare {d}'],
  trVideo: ['الصورة {s} ث', 'picture {s} s'], trAudio: ['الصوت {s} ث', 'sound {s} s'],
  whyGhostCodec: ['يحتاج مقطع H.264، أو اختر طريقة 1080p', 'Needs an H.264 video, or choose the 1080p mode'],
  whyGhostOther: ['طفّ خيار 60 إطار أول', 'Turn off the 60 fps option first'],
  whyFpsLow: ['للمقاطع اللي فوق 30 إطار بالثانية بس', 'Only for videos above 30 fps'],
  whyFpsOther: ['طفّ الإطارات الوهمية أول', 'Turn off ghost frames first'],
  e_memory: ['الجهاز ما عنده ذاكرة كافية لهذا المقطع. سكّر التبويبات الثانية وجرّب، أو استخدم كمبيوتر.', 'The device ran out of memory for this video. Close other tabs and try again, or use a computer.'],
};
const t = (k, vars) => { let s = (T[k] || [k, k])[en() ? 1 : 0]; for (const [a, b] of Object.entries(vars || {})) s = s.split('{' + a + '}').join(b); return s; };
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
// Latin text and numbers inside Arabic: each run ("HEVC (H.265) Main 10", "3840 × 2160", "67 Mb/s",
// "1080p") goes in its own <bdi dir="ltr">, so it keeps its order, and the Arabic around it (and the
// punctuation between them) stays outside and keeps the paragraph's direction.
const WORD = String.raw`[A-Za-z0-9]+(?:[.:/+\-_%][A-Za-z0-9]+)*%?(?:\s?\([A-Za-z0-9.:/+\- ]+\))?`;
const LATIN_RUN = new RegExp(WORD + String.raw`(?:(?:\s*[×x,]\s*|\s+)` + WORD + ')*', 'g');
const valueHtml = (v) => {
  const s = String(v == null ? '' : v);
  let out = '', last = 0;
  for (const m of s.matchAll(LATIN_RUN)) {
    out += esc(s.slice(last, m.index)) + '<bdi dir="ltr">' + esc(m[0]) + '</bdi>';
    last = m.index + m[0].length;
  }
  return out + esc(s.slice(last));
};
// The page's own Arabic text (set by common.js as plain text) gets the same treatment.
function isolateLatin() {
  if (en()) return;
  document.querySelectorAll('[data-en]').forEach((n) => {
    if (n.children.length || !/[؀-ۿ]/.test(n.textContent) || !/[A-Za-z0-9]/.test(n.textContent)) return;
    // one span, so a flex or grid parent (the tick lists) still gets a single item
    n.innerHTML = '<span>' + valueHtml(n.textContent) + '</span>';
  });
}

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
  if (!cs || !cs.primaries) return t('colGuess');
  const p = { bt709: 'BT.709', bt2020: 'BT.2020', smpte170m: 'BT.601', bt470bg: 'BT.601', smpte432: 'Display P3' }[cs.primaries] || cs.primaries;
  return cs.fullRange ? [p, t('fullRange')].join(sep()) : p;
}

// List parts are joined with the language's own comma, so each Latin part gets its own isolate in Arabic.
const sep = () => (en() ? ', ' : '، ');
const audioName = (a) => [codecName(a.codec), (a.sampleRate / 1000) + ' kHz', a.channels === 1 ? t('mono') : a.channels === 2 ? t('stereo') : t('chans', { n: a.channels })]
  .concat(a.bitrate && isFinite(a.bitrate) ? [fmtMb(a.bitrate)] : []).join(sep());

const state = { file: null, info: null, plan: null, mode: 'copy', modesOk: null, rate: 25, running: null, result: null, url: null, outInfo: null, error: null };

function specRows(rows) {
  return rows.map(([k, v, cls]) => '<div' + (cls ? ' class="' + cls + '"' : '') + '><dt>' + esc(t(k)) + '</dt><dd>' + valueHtml(v) + '</dd></div>').join('');
}

function renderSpecs() {
  const i = state.info;
  if (!i) return;
  const v = i.video, a = i.audio;
  const wh = v.width + ' × ' + v.height, dims = v.height > v.width ? t('dimsUp', { d: wh }) : wh;
  const rows = [
    ['res', dims],
    ['fps', t('fpsVal', { f: fmtFps(v.fps) })],
    ['codec', codecName(v.codec) + (v.profile ? ' ' + v.profile : '')],
    ['bitrate', fmtMb(v.bitrate)],
    ['dur', fmtTime(i.duration)],
    ['hdr', v.hdr ? t('hdrOn', { k: hdrName(v) }) : t('no'), v.hdr ? 'hi' : ''],
    ['color', colorName(v.colorSpace)],
    ['size', fmtSize(i.size)],
    ['audio', a ? audioName(a) : t('none')],
  ];
  $('specs').innerHTML = specRows(rows);
  $('fname').textContent = i.name;
  $('srcNote').innerHTML = v.rotation ? valueHtml(t('rotated', { r: v.rotation })) : '';
}

function renderPlan() {
  const p = state.plan, i = state.info;
  if (!p || !i) { $('plan').innerHTML = ''; return; }
  const v = i.video, items = [];
  const a = v.width + ' × ' + v.height, b = p.size.w + ' × ' + p.size.h;
  if (p.mode === 'copy') { renderCopyPlan(p, i); return; }
  const tech = [];
  items.push([p.size.scaled ? t('pScale', { a, b }) : (Math.max(v.width, v.height) < 1920 && Math.min(v.width, v.height) < 1080 ? t('pKeep', { a: b }) : t('pSame', { a: b }))]);
  if (p.size.scaled) tech.push([t('tScale')]);
  items.push([p.hdr ? t('pHdrPlain') : t('pSdrPlain')]);
  tech.push([p.hdr ? t('pHdr', { k: hdrName(v) }) : t('pSdr')]);
  items.push([v.fps > MAX_FPS ? t('pFpsCap', { s: fmtFps(v.fps), f: fmtFps(p.fps) }) : t('pFps', { f: fmtFps(p.fps) })]);
  if (p.enc) {
    items.push([t('pEncPlain', { b: Math.round(p.enc.config.bitrate / 1e6) })]);
    tech.push([t('pEnc', { p: p.enc.profile, b: Math.round(p.enc.config.bitrate / 1e6), m: t(p.enc.config.bitrateMode === 'constant' ? 'cbr' : 'vbr') })]);
    if (p.enc.notes.includes('main-profile')) items.push([t('nMain'), 'note']);
    if (p.enc.notes.includes('variable-bitrate')) items.push([t('nVbr'), 'note']);
    if (p.enc.notes.includes('lower-bitrate')) items.push([t('nLow', { b: state.rate, c: Math.round(p.enc.config.bitrate / 1e6) }), 'note']);
  } else {
    items.push([t('noEnc', { s: b }), 'note']);
  }
  const au = p.audio;
  if (au.mode === 'encode') { items.push([t('aEncPlain')]); tech.push([t('aEnc')]); }
  else if (au.mode === 'copy' && au.reason === 'already-aac48') { items.push([t('aKeepPlain')]); tech.push([t('aCopy48')]); }
  else if (au.mode === 'copy') items.push([t('aCopyNoEnc', { r: (i.audio.sampleRate / 1000) }), 'note']);
  else items.push([au.reason === 'no-audio' ? t('aNone') : t('aDrop', { c: codecName(i.audio && i.audio.codec) }), au.reason === 'no-audio' ? '' : 'note']);
  items.push([p.sharpen ? t('pSharp') : t('pNoSharp')]);
  items.push([t('fastPlain')]);
  tech.push([t('pFast')]);
  experimentalItems(p, i, items);
  showPlan(items, tech);
  $('start').disabled = !p.enc || !!state.running;
}

function experimentalItems(p, i, items) {
  if ($('ghost').checked) {
    items.push(p.ghost ? [t('pGhost', { m: p.ghost.multiplier }), 'note'] : [t(p.ghostNo === 'too-large' ? 'pGhostBig' : 'pGhostNo'), 'note']);
  }
  if ($('fpsHeader').checked) items.push(p.trick ? [t('pTrick', { d: DECLARED_FPS }), 'note'] : [t('pTrickNo'), 'note']);
  if (p.memoryWarning) items.push([t('nMem'), 'note']);
}

const planLis = (items) => items.map(([s, cls]) => '<li' + (cls ? ' class="' + cls + '"' : '') + '><span>' + valueHtml(s) + '</span></li>').join('');
// Plain lines first; the format details (codec names, boxes, filters) sit in a closed block under them.
function showPlan(items, tech) {
  $('plan').innerHTML = planLis(items);
  $('planTech').hidden = !tech.length;
  $('planTechList').innerHTML = planLis(tech);
}

function renderCopyPlan(p, i) {
  const v = i.video, items = [], tech = [];
  tech.push([t('cCopyV', { c: codecName(v.codec) + (v.profile ? ' ' + v.profile : ''), d: v.width + ' × ' + v.height, f: fmtFps(v.fps), b: fmtMb(v.bitrate) })]);
  if (p.audio.mode === 'copy') { items.push([t('cSameAV')]); tech.push([t('cCopyA', { c: codecName(i.audio.codec) })]); }
  else { items.push([t('cSameV')]); items.push([p.audio.reason === 'no-audio' ? t('aNone') : t('aDrop', { c: codecName(i.audio && i.audio.codec) }), p.audio.reason === 'no-audio' ? '' : 'note']); }
  items.push([t('fastPlain')]);
  tech.push([t('cClean', { h: v.codec === 'hevc' ? t('cHvc1') : '' })]);
  items.push([t('cMeta')]);
  if (p.hdr) items.push([t('cHdr'), 'note']);
  experimentalItems(p, i, items);
  showPlan(items, tech);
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

const motion = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
function showError(key, vars) {
  state.error = [key, vars];
  renderError();
  // the error sits under the tool; after "Another video" the page may be scrolled far below it
  $('err').scrollIntoView({ behavior: motion(), block: 'nearest' });
}
function renderError() {
  const el = $('err');
  if (!state.error) { el.hidden = true; return; }
  el.hidden = false; el.innerHTML = valueHtml(t(state.error[0], state.error[1]));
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
  $('preview').removeAttribute('src'); $('preview').load(); $('preview').hidden = true; $('noPreview').hidden = true;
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
  $('work').scrollIntoView({ behavior: motion(), block: 'start' });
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
  // Why a switch cannot be used right now, under it (nothing while a file is being made).
  const why = (id, key) => { const el = $(id); el.hidden = busy || !key || !i; el.textContent = key ? t(key) : ''; };
  why('ghostWhy', !ghostable ? 'whyGhostCodec' : $('fpsHeader').checked ? 'whyGhostOther' : null);
  why('fpsWhy', !trickable ? 'whyFpsLow' : $('ghost').checked ? 'whyFpsOther' : null);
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
  $('progBar').firstElementChild.style.transform = 'scaleX(' + (pct / 100) + ')';
  $('progBar').setAttribute('aria-valuenow', String(Math.round(pct)));
  state.progress = pr;
  renderProgress();
}
function renderProgress() {
  const pr = state.progress;
  if (!pr) { $('progTx').textContent = t('starting'); $('eta').textContent = ''; return; }
  $('progTx').innerHTML = valueHtml(pr.phase === 'finishing' ? t('finishing') : (pr.phase === 'copy' ? t('copying') : t('frames', { a: pr.done, b: pr.total })) + ' · ' + Math.round(pr.fraction * 100) + '%');
  $('eta').innerHTML = pr.phase === 'finishing' || pr.etaSeconds == null ? '' : valueHtml(t('eta', { t: fmtTime(pr.etaSeconds) }));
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
  $('start').disabled = true; $('change').disabled = true; $('prog').hidden = false; renderProgress(); $('prog').scrollIntoView({ behavior: motion(), block: 'nearest' });
  $('progBar').firstElementChild.style.transform = 'scaleX(0)';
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
    const shown = showPreview(state.url);
    try { state.outInfo = await inspect(new File([r.blob], $('dl').download, { type: 'video/mp4' })); } catch (e) { state.outInfo = null; }
    renderDone();
    $('done').hidden = false;
    await shown;
    $('prog').hidden = true; // before the scroll: hiding it later would pull the result up under the bar
    $('done').scrollIntoView({ behavior: motion(), block: 'start' });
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

// The preview shows only once the browser has decoded a picture; when it cannot play the file
// (HEVC in many desktop browsers), a short note says so instead of an empty black player.
// Resolves once the player or the "cannot play here" note is showing (or after 3 s), so the page
// scrolls to the result after it has its final height.
function showPreview(url) {
  const v = $('preview'), note = $('noPreview');
  v.hidden = true; note.hidden = true;
  return new Promise((done) => {
    const fail = () => { if (v.hidden) note.hidden = false; done(); };
    v.onloadeddata = () => { if (v.videoWidth > 0) { v.hidden = false; note.hidden = true; done(); } else fail(); };
    v.onerror = fail;
    setTimeout(done, 3000);
    v.src = url;
  });
}

function renderDone() {
  const r = state.result, o = state.outInfo;
  if (!r) return;
  const rows = [], tech = [];
  if (o) {
    const v = o.video;
    rows.push(['res', v.width + ' × ' + v.height]);
    tech.push(['codec', codecName(v.codec) + (v.profile ? ' ' + v.profile : '')]);
    rows.push(['fps', r.plan.trick ? t('fpsTrick', { f: fmtFps(r.plan.fps), d: DECLARED_FPS }) : t('fpsVal', { f: fmtFps(r.ghost ? r.plan.fps : v.fps) })]);
    if (r.ghost) rows.push(['ghostRow', t('ghostVal', { n: r.ghost.declared_frames, r: r.ghost.original_frames, m: r.ghost.multiplier })]);
    if (!r.ghost) tech.push(['bitrate', fmtMb(v.bitrate)]);
    tech.push(['color', colorName(v.colorSpace)]);
    if (r.plan.mode === 'copy') rows.push(['audio', o.audio ? t('unchanged') : t('none')]);
    tech.push(['audio', o.audio ? codecName(o.audio.codec) + ', ' + (o.audio.sampleRate / 1000) + ' kHz' + (o.audio.bitrate && isFinite(o.audio.bitrate) ? ', ' + fmtMb(o.audio.bitrate) : '') : t('none')]);
    // The declared length (mvhd): with the experimental options the sample tables add up to more on purpose.
    const mv = r.moov && r.moov.mvhd;
    rows.push(['dur', fmtTime(mv && mv.timescale ? mv.duration / mv.timescale : o.duration)]);
  }
  const tk = r.moov && r.moov.tracks.filter((x) => x.tkhd && (x.handler === 'vide' || x.handler === 'soun'));
  if (tk && tk.length) tech.push(['tracks', tk.map((x) => t(x.handler === 'vide' ? 'trVideo' : 'trAudio', { s: x.tkhd.seconds.toFixed(3) })).join(' · ')]);
  tech.push(['faststart', t('yes')]);
  rows.push(['size', fmtSize(r.blob.size)]);
  $('outTechList').innerHTML = specRows(tech);
  $('outSpecs').innerHTML = specRows(rows) + '<div><dt>' + valueHtml(r.seconds < 1 ? t('doneFast') : t('doneIn', { t: fmtTime(r.seconds) })) + '</dt><dd></dd></div>';
  const notes = [];
  if (r.ghostError) notes.push(t('gErr', { m: r.ghostError.replace(/^ghost-/, '') }));
  for (const n of r.notes || []) {
    if (n === 'fragmented-copy') notes.push(t('oFrag'));
    else if (n.startsWith('dropped-tracks:')) notes.push(t('oDropped', { m: n.slice(15) }));
  }
  $('outNote').innerHTML = valueHtml(notes.join(' '));
  $('outNote').hidden = !notes.length;
}

function init() {
  cleanupStorage(); // files an earlier visit left in the browser's private storage
  const miss = missingFeatures('copy');
  if (miss.length) {
    const el = $('unsupported');
    const show = () => { el.innerHTML = valueHtml(miss.map((m) => t('e_' + m)).join(' ')); };
    el.hidden = false; show(); IF.onLang(show);
    $('drop').classList.add('off');
    $('file').disabled = true;
    return;
  }
  $('file').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; pick(f); });
  const drop = $('drop');
  // start fetching the MP4 library as soon as the user heads for the picker
  ['pointerenter', 'focusin', 'touchstart'].forEach((n) => drop.addEventListener(n, () => { loadMediabunny().catch(() => {}); }, { once: true, passive: true }));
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
  isolateLatin();
  IF.onLang(() => { isolateLatin(); syncToggles(); renderSpecs(); renderPlan(); renderError(); renderDone(); if (state.running) renderProgress(); });
  window.addEventListener('beforeunload', (e) => { if (state.running) { e.preventDefault(); e.returnValue = ''; } });
}
init();
