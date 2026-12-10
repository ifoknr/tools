// ClipTune's engine: reads a video in the browser, makes the upload copy, and writes an MP4.
// Mediabunny (MPL-2.0, vendor/mediabunny) reads and writes the files; WebCodecs decodes and encodes;
// gl.js does the picture work; mp4.js moves the index to the front and, if asked, sets the frame-rate header;
// ghost.js (a port of Bastien GIMBERT's MIT tiktok-quality) adds the optional ghost frames.
// Two modes: 'copy' puts the same video and audio samples in a clean MP4 (remux.js; no decoding, no
// encoding); 'encode' makes a new 1080p H.264 picture (and maps HDR to SDR).
// Nothing is uploaded: the file is read in pieces from the disk. The re-encoded file is written to the
// browser's private storage (OPFS) where it can be, otherwise kept as Blobs.
// Mediabunny (about 740 KB) loads only when it is first needed (a file is picked), not with the page.
let MB = null;
export async function loadMediabunny() {
  if (!MB) MB = await import('./vendor/mediabunny/mediabunny.min.js');
  return MB;
}
import { Processor, glSupport } from './gl.js';
import { boxHeaderAt, fastStart, describeMoov } from './mp4.js';
import { ghostFrames, blobSource, partsToBlob, DEFAULT_MULTIPLIER, GhostError } from './ghost.js';
import { remuxCopy, RemuxError } from './remux.js';

// Mediabunny's timer worker, from this site instead of a blob: URL (the site's CSP allows only 'self').
globalThis[Symbol.for('mediabunny:workerUrl')] = new URL('./vendor/mediabunny/mediabunny.worker.js', import.meta.url).href;

export const BT709 = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false };
const COMMON_FPS = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 90, 100, 119.88, 120, 240];
export const MAX_FPS = 60;
export const DECLARED_FPS = 30; // what the optional header declares for sources above 30 fps

export class UserError extends Error {
  constructor(code, detail) { super(code + (detail ? ': ' + detail : '')); this.code = code; this.detail = detail || ''; }
}

/** What this browser lacks for a mode ('copy' or 'encode'), as codes the page explains. */
export function missingFeatures(mode = 'encode') {
  const miss = [];
  if (typeof WritableStream === 'undefined' || typeof Blob === 'undefined') miss.push('streams');
  if (mode === 'copy') return miss;
  if (typeof VideoDecoder === 'undefined' || typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') miss.push('webcodecs');
  if (!glSupport()) miss.push('webgl2');
  return miss;
}

/** A frame rate as measured, snapped to the nearest common rate (29.97, 30, 59.94, ...) when it is close. */
export function snapFps(f) {
  if (!isFinite(f) || f <= 0) return 30;
  let best = null;
  for (const c of COMMON_FPS) if (Math.abs(f - c) / c < 0.015 && (best === null || Math.abs(f - c) < Math.abs(f - best))) best = c;
  return best !== null ? best : Math.round(f * 100) / 100;
}

/**
 * The frame rate the video was recorded at: from the most common gap between frames (in display order)
 * among the first few hundred, read from the file's index without decoding. Phones record at a slightly
 * variable rate, and an average over the whole file is thrown off by the last frame.
 */
async function nominalFps(track, fallback) {
  const ts = [];
  const sink = new MB.EncodedPacketSink(track);
  for await (const pk of sink.packets(undefined, undefined, { metadataOnly: true })) {
    ts.push(pk.timestamp);
    if (ts.length >= 241) break;
  }
  ts.sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i < ts.length; i++) if (ts[i] > ts[i - 1]) gaps.push(ts[i] - ts[i - 1]);
  if (gaps.length < 2) return snapFps(fallback);
  gaps.sort((a, b) => a - b);
  return snapFps(1 / gaps[gaps.length >> 1]);
}

/** The output size: fits 1920 x 1080 (or 1080 x 1920 upright), never larger than the source, even numbers. */
export function outputSize(w, h) {
  const long = Math.max(w, h), short = Math.min(w, h);
  const s = Math.min(1, 1920 / long, 1080 / short);
  const even = (x) => Math.max(2, 2 * Math.round(x / 2));
  return { w: even(w * s), h: even(h * s), scaled: s < 1 };
}

function profileName(codecString) {
  const m = /^avc[13]\.([0-9a-f]{2})/i.exec(codecString || '');
  if (m) return { 66: 'Baseline', 77: 'Main', 88: 'Extended', 100: 'High', 110: 'High 10', 122: 'High 4:2:2', 244: 'High 4:4:4' }[parseInt(m[1], 16)] || '';
  const h = /^(hev1|hvc1)\.[A-C]?(\d)/i.exec(codecString || '');
  if (h) return { 1: 'Main', 2: 'Main 10', 3: 'Main Still', 4: 'Range extensions' }[h[2]] || '';
  return '';
}

/**
 * HDR, from one signal used everywhere (the inspector, the plan and the picture work): the transfer
 * function in the track's colour information. PQ (HDR10) and HLG are what gl.js converts.
 */
export function hdrOf(cs) {
  const t = cs && cs.transfer;
  const hdrKind = t === 'pq' ? 'pq' : t === 'hlg' ? 'hlg' : '';
  return { hdr: !!hdrKind, hdrKind };
}

const openInput = (file) => new MB.Input({ source: new MB.BlobSource(file), formats: MB.ALL_FORMATS });

/** The inspector: what the file is, read from its headers and packet index (no decoding). */
export async function inspect(file) {
  await loadMediabunny();
  const input = openInput(file);
  try {
    let format;
    try { format = await input.getFormat(); } catch (e) { throw new UserError('not-video', e.message); }
    const v = await input.getPrimaryVideoTrack();
    if (!v) throw new UserError('no-video');
    const a = await input.getPrimaryAudioTrack();
    const duration = await input.computeDuration();
    const stats = await v.computePacketStats(600);
    const cs = await v.getColorSpace();
    const cfg = await v.getDecoderConfig();
    const info = {
      name: file.name, size: file.size, container: format && format.name, duration,
      video: {
        codec: v.codec, codecString: cfg && cfg.codec, profile: profileName(cfg && cfg.codec),
        codedWidth: v.codedWidth, codedHeight: v.codedHeight, width: v.displayWidth, height: v.displayHeight,
        rotation: v.rotation, fps: await nominalFps(v, stats.averagePacketRate), fpsAverage: stats.averagePacketRate,
        bitrate: stats.averageBitrate, colorSpace: cs, ...hdrOf(cs),
        canDecode: await v.canDecode(),
      },
      audio: null,
      bitrate: duration > 0 ? file.size * 8 / duration : 0,
    };
    if (a) {
      const as = await a.computePacketStats(200);
      info.audio = { codec: a.codec, sampleRate: a.sampleRate, channels: a.numberOfChannels, bitrate: as.averageBitrate, canDecode: await a.canDecode() };
    }
    return info;
  } finally {
    input.dispose();
  }
}

/** H.264 level for the size, rate and bitrate (Table A-1 of H.264: 4.0 to 4.2 cover 1080p up to 60 fps). */
function avcLevel(w, h, fps, bitrate) {
  const mbps = Math.ceil(w / 16) * Math.ceil(h / 16) * fps;
  if (mbps <= 245760 && bitrate <= 25e6) return 0x28;      // 4.0 (High: 25 Mb/s x 1.25)
  if (mbps <= 245760 && bitrate <= 50e6) return 0x29;      // 4.1
  if (mbps <= 522240) return 0x2a;                          // 4.2 (1080p60, 62.5 Mb/s with High)
  return 0x32;                                              // 5.0
}

/**
 * The best encoder setting this browser accepts, trying in order: High at the chosen bitrate with constant
 * bitrate, then variable bitrate, then Main, then lower bitrates. Returns the config and what had to give.
 */
export async function pickEncoder({ w, h, fps, bitrate }) {
  const notes = [];
  const rates = [bitrate, ...[50e6, 25e6, 15e6, 10e6, 8e6].filter((r) => r < bitrate)];
  for (const br of rates) {
    for (const [profile, pid] of [['High', '64'], ['Main', '4d']]) {
      const lvl = avcLevel(w, h, fps, br).toString(16).padStart(2, '0');
      const codec = 'avc1.' + pid + (pid === '4d' ? '40' : '00') + lvl;
      for (const bitrateMode of ['constant', 'variable']) {
        const config = { codec, width: w, height: h, bitrate: br, framerate: fps, bitrateMode, latencyMode: 'quality', avc: { format: 'avc' }, hardwareAcceleration: 'no-preference' };
        let ok = false;
        try { ok = (await VideoEncoder.isConfigSupported(config)).supported; } catch (e) { ok = false; }
        if (ok) {
          if (profile !== 'High') notes.push('main-profile');
          if (bitrateMode !== 'constant') notes.push('variable-bitrate');
          if (br !== bitrate) notes.push('lower-bitrate');
          return { config, profile, notes };
        }
      }
    }
  }
  return null;
}

/** How the audio is handled: re-encoded to AAC 48 kHz, copied as it is, or left out (and why). */
export async function planAudio(info) {
  await loadMediabunny();
  const a = info.audio;
  if (!a) return { mode: 'none', reason: 'no-audio' };
  const isAac = a.codec === 'aac';
  if (isAac && a.sampleRate === 48000) return { mode: 'copy', reason: 'already-aac48' };
  const channels = Math.min(2, a.channels || 2);
  let canAac = false;
  try { canAac = await MB.canEncodeAudio('aac', { numberOfChannels: channels, sampleRate: 48000, bitrate: 192000 }); } catch (e) { canAac = false; }
  if (canAac && a.canDecode) return { mode: 'encode', channels };
  if (isAac) return { mode: 'copy', reason: 'no-aac-encoder' };
  return { mode: 'none', reason: canAac ? 'cannot-decode' : 'no-aac-encoder' };
}

/** Whether the video can go into the new file as it is (no re-encoding): H.264 or HEVC. */
export const canCopy = (info) => info.video.codec === 'avc' || info.video.codec === 'hevc';

/** Whether ghost frames can be added in a mode: they need H.264 stored as avc1 (the re-encode always is). */
export const canGhost = (info, mode) => mode === 'encode' || (info.video.codec === 'avc' && /^avc1/i.test(info.video.codecString || ''));

// Ghost frames write 32-bit chunk offsets (stco), so the whole output must stay under 4 GiB, with room
// for the larger index.
const GHOST_MAX_BYTES = 0xffffffff - (256 << 20);
const GB = 1e9;

/** Whether this browser can write the re-encoded file to its private storage (OPFS) instead of memory. */
export function hasOpfsWritable() {
  return !!(globalThis.navigator && navigator.storage && navigator.storage.getDirectory
    && globalThis.FileSystemFileHandle && 'createWritable' in FileSystemFileHandle.prototype);
}
const isWebKit = () => { const ua = (globalThis.navigator && navigator.userAgent) || ''; return /AppleWebKit/.test(ua) && !/(Chrome|Chromium|Edg)\//.test(ua); };

/**
 * The full plan for a file and the user's options:
 * { mode: 'copy' | 'encode', bitrate, sharpen, fpsHeader, ghost }. The two experimental options are
 * mutually exclusive: ghost frames add samples at the source frame duration, and the frame-rate header
 * would then declare a timescale that no longer matches them. Everything ghost frames need is checked
 * here, before any work starts; ghostNo says why they are off when they were asked for.
 */
export async function plan(info, opts) {
  const v = info.video;
  const mode = opts.mode === 'copy' ? 'copy' : 'encode';
  if (opts.ghost && opts.fpsHeader) throw new UserError('both-experimental');
  let p;
  if (mode === 'copy') {
    if (!canCopy(info)) throw new UserError('cannot-copy', v.codec);
    const trick = !!opts.fpsHeader && v.fps > DECLARED_FPS;
    const audio = info.audio ? { mode: 'copy', reason: 'copy-mode' } : { mode: 'none', reason: 'no-audio' };
    p = { mode, size: { w: v.width, h: v.height, scaled: false }, fps: v.fps, audio, hdr: v.hdr, trick, fpsRatio: trick ? DECLARED_FPS / v.fps : null, estBytes: info.size };
  } else {
    const size = outputSize(v.width, v.height);
    const fps = Math.min(v.fps, MAX_FPS);
    const enc = await pickEncoder({ w: size.w, h: size.h, fps, bitrate: opts.bitrate });
    const audio = await planAudio(info);
    const trick = !!opts.fpsHeader && fps > DECLARED_FPS;
    const br = enc ? enc.config.bitrate : (opts.bitrate || 25e6);
    const estBytes = Math.ceil((br + 320e3) * (info.duration || 0) / 8 * 1.1);
    p = { mode, size, fps, enc, audio, hdr: v.hdr, sharpen: !!opts.sharpen, trick, fpsRatio: trick ? DECLARED_FPS / fps : null, bitrate: br, estBytes };
  }
  p.ghost = null; p.ghostNo = null;
  if (opts.ghost) {
    if (!canGhost(info, mode)) p.ghostNo = 'codec';
    else if (p.estBytes > GHOST_MAX_BYTES) p.ghostNo = 'too-large';
    else p.ghost = { multiplier: DEFAULT_MULTIPLIER };
  }
  // Where the output is kept: OPFS for the re-encode when the browser allows it. Copies are made of
  // pieces of your own file, so they need no extra memory.
  p.storage = mode === 'copy' ? 'input' : hasOpfsWritable() ? 'opfs' : 'memory';
  p.memoryWarning = mode === 'encode' && p.storage === 'memory' && isWebKit() && Math.max(info.size, p.estBytes) > GB;
  return p;
}

// Collects what Mediabunny writes (in order, with one early rewrite of the mdat header) as Blob parts,
// so a long video never has to sit in one JavaScript buffer. The first bytes stay editable.
// (Blobs made in a page are kept in memory by some browsers, WebKit among them: OpfsCollector is used
// where it can be.)
class BlobCollector {
  constructor() {
    this.HEAD = 1 << 16;
    this.head = new Uint8Array(this.HEAD);
    this.parts = []; // { pos, size, blob }
    this.end = 0;
    this.pending = []; this.pendingSize = 0; this.pendingPos = 0;
    this.writable = new WritableStream({ write: (chunk) => this.write(chunk) });
  }
  write({ data, position }) {
    const headEnd = Math.min(this.HEAD, position + data.length);
    if (position < headEnd) this.head.set(data.subarray(0, headEnd - position), position);
    if (position === this.end) {
      if (!this.pendingSize) this.pendingPos = position;
      this.pending.push(data.slice()); this.pendingSize += data.length; this.end += data.length;
      if (this.pendingSize >= 8 << 20) this.flush();
    } else if (position + data.length > this.HEAD) {
      throw new Error('Unexpected write at ' + position + ' (file end ' + this.end + ')');
    }
  }
  flush() {
    if (!this.pendingSize) return;
    this.parts.push({ pos: this.pendingPos, size: this.pendingSize, blob: new Blob(this.pending) });
    this.pending = []; this.pendingSize = 0;
  }
  async close() { this.flush(); }
  async discard() { this.parts = []; this.pending = []; }
  /** Blob parts for bytes [from, to), with the edited head used for the first bytes. */
  slice(from, to) {
    this.flush();
    const out = [];
    if (from < this.HEAD) { out.push(this.head.slice(from, Math.min(to, this.HEAD))); from = Math.min(to, this.HEAD); }
    for (const p of this.parts) {
      const a = Math.max(from, p.pos), b = Math.min(to, p.pos + p.size);
      if (a < b) out.push(p.blob.slice(a - p.pos, b - p.pos));
    }
    return out;
  }
}

const OPFS_PREFIX = 'cliptune-';

// Writes what Mediabunny writes into a file in the origin private file system (written at the positions
// it gives, so the early rewrite of the mdat header lands in place). After close(), slices of that file
// are read from disk. The first bytes are also kept here, to read the box headers without a read.
class OpfsCollector {
  static async create() {
    const dir = await navigator.storage.getDirectory();
    const name = OPFS_PREFIX + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.mp4';
    const handle = await dir.getFileHandle(name, { create: true });
    const w = await handle.createWritable();
    return new OpfsCollector(dir, name, handle, w);
  }
  constructor(dir, name, handle, w) {
    Object.assign(this, { dir, name, handle, w, file: null, end: 0 });
    this.HEAD = 1 << 16;
    this.head = new Uint8Array(this.HEAD);
    this.writable = new WritableStream({ write: (chunk) => this.write(chunk) });
  }
  async write({ data, position }) {
    const headEnd = Math.min(this.HEAD, position + data.length);
    if (position < headEnd) this.head.set(data.subarray(0, headEnd - position), position);
    await this.w.write({ type: 'write', position, data });
    this.end = Math.max(this.end, position + data.length);
  }
  async close() { await this.w.close(); this.w = null; this.file = await this.handle.getFile(); }
  async discard() {
    try { if (this.w) await this.w.abort(); } catch (e) { /* already closed */ }
    try { await this.dir.removeEntry(this.name); } catch (e) { /* already gone */ }
  }
  slice(from, to) { return [this.file.slice(from, to)]; }
}

/** Removes ClipTune's files from the browser's private storage (left by an earlier result or visit). */
export async function cleanupStorage(keep = null) {
  if (!hasOpfsWritable()) return;
  try {
    const dir = await navigator.storage.getDirectory();
    for await (const name of dir.keys()) {
      if (name.startsWith(OPFS_PREFIX) && name !== keep) await dir.removeEntry(name).catch(() => {});
    }
  } catch (e) { /* storage not available (private mode, ...) */ }
}

async function makeCollector(p) {
  if (p.storage === 'opfs') {
    try { return await OpfsCollector.create(); } catch (e) { p.storage = 'memory'; }
  }
  return new BlobCollector();
}

const abortError = () => new DOMException('Canceled', 'AbortError');

/**
 * Runs the job. opts: { mode, bitrate, sharpen, fpsHeader, ghost }. onProgress({ done, total, fraction,
 * etaSeconds, phase }). signal: AbortSignal. Returns { blob, plan, moov, changes, ghost, notes, storage,
 * frames, seconds, path }.
 */
export async function run(file, info, opts, onProgress, signal) {
  await loadMediabunny();
  const p = await plan(info, opts);
  if (p.mode === 'copy') return runCopy(file, p, onProgress, signal);
  if (!p.enc) throw new UserError('no-encoder');
  const { w: W, h: H } = p.size, fps = p.fps;
  const started = performance.now();
  let input = null, output = null, audioConv = null, proc = null, encoder = null, collector = null;
  let prev = null, pending = null, k = 0, moov = null;
  try {
    input = openInput(file);
    const vTrack = await input.getPrimaryVideoTrack();
    const aTrack = p.audio.mode !== 'none' ? await input.getPrimaryAudioTrack() : null;
    const t0 = Math.max(0, await input.getFirstTimestamp(aTrack ? [vTrack, aTrack] : [vTrack]));
    const vEnd = await vTrack.computeDuration();
    const total = Math.max(1, Math.round((vEnd - t0) * fps));
    collector = await makeCollector(p);
    output = new MB.Output({
      format: new MB.Mp4OutputFormat({ fastStart: false, onMoov: (data, position) => { moov = { data: data.slice(), position }; } }),
      target: new MB.StreamTarget(collector.writable, { chunked: true, chunkSize: 4 << 20 }),
    });
    const videoSource = new MB.EncodedVideoPacketSource('avc');
    output.addVideoTrack(videoSource, { frameRate: fps });

    if (aTrack) {
      const audio = p.audio.mode === 'copy'
        ? { codec: 'aac' }
        : { codec: 'aac', sampleRate: 48000, numberOfChannels: p.audio.channels, bitrate: 192000, forceTranscode: true };
      audioConv = await MB.Conversion.init({
        input, output, composable: true, tracks: 'primary', showWarnings: false,
        video: { discard: true }, audio, trim: { start: t0 },
        copy: p.audio.mode === 'copy' ? { mode: 'forced', shiftTolerance: Infinity } : false,
      });
      if (!audioConv.utilizedTracks.length) { audioConv = null; p.audio = { mode: 'none', reason: 'cannot-decode' }; }
    }
    await output.start();

    proc = new Processor({ outW: W, outH: H, sharpen: p.sharpen ? 0.6 : 0 });
    const vcs = info.video.colorSpace || {};
    const hint = { transfer: vcs.transfer, primaries: vcs.primaries, matrix: vcs.matrix, forceBrowser: !!opts.forceBrowser };
    let encError = null, chain = Promise.resolve(), sentConfig = false, packets = 0;
    encoder = new VideoEncoder({
      output: (chunk, meta) => {
        const packet = MB.EncodedPacket.fromEncodedChunk(chunk);
        let m = meta;
        if (meta && meta.decoderConfig) {
          // The pixels are BT.709 limited range (gl.js wrote them so); say so in the file, whatever the encoder reports.
          m = { ...meta, decoderConfig: { ...meta.decoderConfig, colorSpace: BT709 } };
          sentConfig = true;
        }
        packets++;
        chain = chain.then(() => videoSource.add(packet, m)).catch((e) => { encError = encError || e; });
      },
      error: (e) => { encError = encError || e; },
    });
    encoder.configure(p.enc.config);

    const gop = Math.max(1, Math.round(fps * 2)); // a key frame every 2 seconds
    const layout = [{ offset: 0, stride: W }, { offset: W * H, stride: W / 2 }, { offset: W * H * 5 / 4, stride: W / 2 }];
    let lastBuf = null, lastSample = null;
    const report = (phase) => {
      const fraction = Math.min(1, k / total), el = (performance.now() - started) / 1000;
      onProgress && onProgress({ done: k, total, fraction, elapsed: el, etaSeconds: fraction > 0.02 ? el * (1 - fraction) / fraction : null, phase, path: proc.lastPath });
    };
    // Waits until the encoder has room, or the job is canceled, or the encoder failed: on its dequeue
    // event, on the abort signal, and on a short timer in case an event is missed.
    const waitEncoder = () => new Promise((resolve, reject) => {
      let timer = null;
      const done = () => { clearInterval(timer); encoder.removeEventListener('dequeue', check); if (signal) signal.removeEventListener('abort', check); };
      function check() {
        if (signal && signal.aborted) { done(); reject(abortError()); }
        else if (encError) { done(); reject(encError); }
        else if (encoder.state === 'closed') { done(); reject(new UserError('encode-failed', 'the encoder closed')); }
        else if (encoder.encodeQueueSize <= 3) { done(); resolve(); }
      }
      timer = setInterval(check, 50);
      encoder.addEventListener('dequeue', check);
      if (signal) signal.addEventListener('abort', check);
      check();
    });
    const emit = async (sample) => {
      if (signal && signal.aborted) throw abortError();
      if (sample !== lastSample) { lastBuf = await proc.process(sample, hint); lastSample = sample; }
      await waitEncoder();
      const frame = new VideoFrame(lastBuf, { format: 'I420', codedWidth: W, codedHeight: H, timestamp: Math.round(k * 1e6 / fps), duration: Math.round(1e6 / fps), colorSpace: BT709, layout });
      encoder.encode(frame, { keyFrame: k % gop === 0 });
      frame.close();
      k++;
      if (audioConv && k % Math.max(1, Math.round(fps / 2)) === 0) await audioConv.execute({ until: k / fps + 0.5 });
      if (k % 4 === 0) report('video');
    };

    // Constant frame rate output: output frame k shows at k / fps and takes the source frame nearest to it
    // (phones record at a slightly variable rate; above 60 fps, frames in between are left out).
    const sink = new MB.VideoSampleSink(vTrack);
    for await (const s of sink.samples(t0)) {
      pending = s; // closed by the catch below if anything fails before it becomes prev
      if (signal && signal.aborted) throw abortError();
      const t = s.timestamp - t0;
      if (prev) {
        const mid = (prev.t + t) / 2;
        while (k < total && k / fps < mid) await emit(prev.s);
        prev.s.close(); prev = null;
      }
      prev = { s, t }; pending = null;
      if (k >= total) break;
    }
    if (prev) {
      while (k < total) await emit(prev.s);
      prev.s.close(); prev = null;
    }
    report('finishing');
    await encoder.flush();
    await chain;
    if (encError) throw encError;
    if (!sentConfig || !packets) throw new UserError('encode-failed', 'no output from the encoder');
    videoSource.close();
    if (audioConv) await audioConv.execute();
    await output.finalize();
    output = null;
    await collector.close();
  } catch (e) {
    if (pending) { try { pending.close(); } catch (x) { /* closed */ } }
    if (prev) { try { prev.s.close(); } catch (x) { /* closed */ } }
    try { if (encoder && encoder.state !== 'closed') encoder.close(); } catch (x) { /* already closed */ }
    try { if (audioConv) await audioConv.cancel(); } catch (x) { /* ignore */ }
    try { if (output) await output.cancel(); } catch (x) { /* ignore */ }
    if (proc) proc.destroy();
    if (input) input.dispose();
    if (collector) await collector.discard();
    throw signal && signal.aborted ? abortError() : e;
  }
  if (encoder.state !== 'closed') encoder.close();
  proc.destroy(); input.dispose();

  const out = await finish(collector, moov, p);
  const discard = () => collector.discard();
  return { ...out, plan: p, frames: k, seconds: (performance.now() - started) / 1000, path: proc.lastPath, storage: p.storage, discard };
}

/** Ghost frames on a finished file; when they cannot be added, the file is kept and the reason given. */
async function withGhost(blob, p, base) {
  if (!p.ghost) return base;
  try {
    const g = await ghostFrames(blobSource(blob), { multiplier: p.ghost.multiplier });
    const moovBytes = g.parts[2];
    if (g.parts[0].length + g.parts[1].length !== 40 || boxHeaderAt(moovBytes, 0).type !== 'moov') throw new Error('Unexpected ghost layout');
    return { ...base, blob: partsToBlob(g.parts, blob), moov: describeMoov(moovBytes), changes: [], ghost: g.stats };
  } catch (e) {
    if (!(e instanceof GhostError)) throw e;
    return { ...base, ghostError: e.code };
  }
}

/** Mediabunny wrote [ftyp][mdat][moov] into the collector; returns the final file and what changed. */
async function finish(collector, moov, p) {
  if (!moov) throw new Error('The muxer did not write a moov box');
  const ftyp = boxHeaderAt(collector.head, 0), mdat = boxHeaderAt(collector.head, ftyp.size);
  if (ftyp.type !== 'ftyp' || mdat.type !== 'mdat') throw new Error('Unexpected file layout');
  if (mdat.start + mdat.size !== moov.position) throw new Error('mdat does not end at moov');
  // [ftyp][mdat][moov] -> [ftyp][moov][mdat], with the frame-rate header if chosen.
  const fs = fastStart({
    ftypBytes: collector.head.slice(0, ftyp.size), moovBytes: moov.data,
    mdatStart: mdat.start, mdatEnd: moov.position, fpsRatio: p.fpsRatio,
  });
  const blob = new Blob([fs.head, fs.moovBytes, ...collector.slice(mdat.start, moov.position)], { type: 'video/mp4' });
  return withGhost(blob, p, { blob, moov: describeMoov(fs.moovBytes), changes: fs.changes, ghost: null, notes: [] });
}

/**
 * No re-encode: remux.js rebuilds the file from its own boxes (every sample, its timing and the edit
 * lists stay exactly as they were); the output is made of pieces of your file plus a new index.
 * A fragmented MP4 (rare from phones) goes through Mediabunny's copy instead.
 */
async function runCopy(file, p, onProgress, signal) {
  const started = performance.now();
  if (signal && signal.aborted) throw abortError();
  onProgress && onProgress({ done: 0, total: 0, fraction: 0, elapsed: 0, etaSeconds: null, phase: 'copy', path: 'copy' });
  let r;
  try {
    r = await remuxCopy(blobSource(file), { fpsRatio: p.fpsRatio });
  } catch (e) {
    if (e instanceof RemuxError && e.code === 'remux-fragmented') return runCopyMediabunny(file, p, onProgress, signal, started);
    if (e instanceof RemuxError) throw new UserError('cannot-copy', e.code);
    throw e;
  }
  if (signal && signal.aborted) throw abortError();
  if (p.audio.mode === 'copy' && !r.audio) p.audio = { mode: 'none', reason: 'cannot-copy-audio' };
  const blob = partsToBlob(r.parts, file);
  const base = { blob, moov: describeMoov(r.moovBytes), changes: r.changes, ghost: null, notes: r.notes };
  const out = await withGhost(blob, p, base);
  if (signal && signal.aborted) throw abortError();
  onProgress && onProgress({ done: 0, total: 0, fraction: 1, elapsed: (performance.now() - started) / 1000, etaSeconds: 0, phase: 'finishing', path: 'copy' });
  return { ...out, plan: p, frames: null, seconds: (performance.now() - started) / 1000, path: 'copy-boxes', storage: 'input' };
}

/** The copy through Mediabunny, for fragmented files. Audio priming may be trimmed here (see notes). */
async function runCopyMediabunny(file, p, onProgress, signal, started) {
  await loadMediabunny();
  let input = null, output = null, conv = null, collector = null, moov = null;
  const onAbort = () => { if (conv) conv.cancel().catch(() => {}); };
  try {
    input = openInput(file);
    collector = new BlobCollector();
    output = new MB.Output({
      format: new MB.Mp4OutputFormat({ fastStart: false, onMoov: (data, position) => { moov = { data: data.slice(), position }; } }),
      target: new MB.StreamTarget(collector.writable, { chunked: true, chunkSize: 4 << 20 }),
    });
    conv = await MB.Conversion.init({
      input, output, tracks: 'primary', showWarnings: false, tags: {},
      copy: { mode: 'forced', shiftTolerance: Infinity },
    });
    const kinds = conv.utilizedTracks.map((t) => t.type);
    if (!kinds.includes('video')) throw new UserError('cannot-copy', (conv.discardedTracks[0] || {}).reason || '');
    if (p.audio.mode === 'copy' && !kinds.includes('audio')) p.audio = { mode: 'none', reason: 'cannot-copy-audio' };
    conv.onProgress = (fraction) => {
      const el = (performance.now() - started) / 1000;
      onProgress && onProgress({ done: 0, total: 0, fraction, elapsed: el, etaSeconds: fraction > 0.02 ? el * (1 - fraction) / fraction : null, phase: 'copy', path: 'copy' });
    };
    if (signal) { if (signal.aborted) throw abortError(); signal.addEventListener('abort', onAbort); }
    await conv.execute();
    output = null;
    if (signal && signal.aborted) throw abortError();
  } catch (e) {
    try { if (output) await output.cancel(); } catch (x) { /* ignore */ }
    if (input) input.dispose();
    throw signal && signal.aborted ? abortError() : e;
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
  }
  input.dispose();
  const out = await finish(collector, moov, p);
  return { ...out, notes: [...out.notes, 'fragmented-copy'], plan: p, frames: null, seconds: (performance.now() - started) / 1000, path: 'copy-mediabunny', storage: 'memory' };
}
