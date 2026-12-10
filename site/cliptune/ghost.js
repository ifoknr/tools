// Ghost frames: a JavaScript port of tiktok-quality by Bastien GIMBERT.
// Source: https://github.com/BastienGimbert/tiktok-quality (v1.0.0: src/tiktok_quality/transform.py,
// mp4/parser.py and mp4/builder.py).
//
// MIT License
//
// Copyright (c) 2026 Bastien GIMBERT
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
//
// (The licence text is also in vendor/tiktok-quality/LICENSE.)
//
// What it does, as in the original's README: the brand becomes isom, moov goes before mdat, SEI is
// stripped from the first frame, the High profile bytes are added to avcC, and the video sample tables
// get (multiplier - 1) x frames extra "ghost" samples that all point at one 8-byte filler NAL at the end of
// mdat (00 00 00 04 00 00 00 00). The audio handler is renamed, its language set to und, its last sample
// trimmed to the edit list, an ilst comment is added and the bitrates are recalculated. Pixels and audio
// frames are not touched.
//
// Differences from the Python, all for files the original does not expect (its source files come from
// one server and have a 1000 timescale, 32-bit boxes and an audio edit list):
// - reads the file in pieces (a browser cannot hold a 4K file in one buffer); the output is the same bytes;
// - the movie timescale is read from mvhd instead of assumed to be 1000 (the same result when it is 1000);
// - version 1 mvhd/tkhd/mdhd/elst boxes and 64-bit box sizes are read correctly instead of misread;
// - with no audio edit list the audio timing is left as it is (the original's fallback) instead of failing;
// - the High profile bytes (fd f8 f8 00: 4:2:0, 8-bit) are added only to a High (100) avcC that lacks them,
//   not appended a second time or added to other profiles where they would be wrong;
// - the audio bitrate is patched only in the esds/btrt boxes, not wherever its 4 bytes happen to appear;
// - the comment tag defaults to "ClipTune" instead of the original server's signature string;
// - the real frames keep their own stts entries (the original rewrites them all to the first frame's
//   duration, which retimes a variable frame rate video); only the ghost entry uses that duration;
// - an audio edit list whose first edit is empty (media_time -1) is treated like no edit list;
// - inputs it cannot handle (co64, avc3, NAL length other than 4 bytes...) are refused with a clear error.

export const PADDING_NAL = Uint8Array.of(0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0x00);
export const PADDING_SIZE = 8;
export const DEFAULT_MULTIPLIER = 10;
export const DEFAULT_COMMENT = 'ClipTune';
// NALU types kept in the first sample (SEI and the rest are stripped): non-IDR slice, IDR slice.
const KEEP_NALU_TYPES = new Set([1, 5]);
// ISO 639-2/T packed 'und'
const LANG_UND = 0x55c4;
const U32_MAX = 0xffffffff;

export class GhostError extends Error {
  constructor(code, detail) { super('ghost-' + code + (detail ? ': ' + detail : '')); this.code = 'ghost-' + code; }
}

const enc = new TextEncoder();
const latin1 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

function concat(parts) {
  const n = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

const dv = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);

// ---- parser.py ----------------------------------------------------------------------------------

export function readU32(data, offset) { return dv(data).getUint32(offset); }
export function readU16(data, offset) { return dv(data).getUint16(offset); }
function readU64(data, offset) {
  const v = readU32(data, offset) * 2 ** 32 + readU32(data, offset + 4);
  if (!Number.isSafeInteger(v)) throw new GhostError('too-large');
  return v;
}
const type4 = (d, o) => String.fromCharCode(d[o], d[o + 1], d[o + 2], d[o + 3]);

/** Find a box by type at the current level. Returns [position, size] or [null, null]. */
export function findBox(data, boxType, offset = 0, end = data.length) {
  let pos = offset;
  while (pos + 8 <= end) {
    const size = readU32(data, pos);
    if (size < 8) break;
    if (type4(data, pos + 4) === boxType) return [pos, size];
    pos += size;
  }
  return [null, null];
}

/** Navigate nested container boxes to find a target, e.g. ['mdia', 'minf', 'stbl']. */
export function findBoxPath(data, path, offset = 0, end = data.length) {
  let curOff = offset, curEnd = end;
  for (let i = 0; i < path.length; i++) {
    const [pos, size] = findBox(data, path[i], curOff, curEnd);
    if (pos === null) return [null, null];
    if (i === path.length - 1) return [pos, size];
    curOff = pos + 8; curEnd = pos + size;
  }
  return [null, null];
}

/** Find a track by handler type ('vide', 'soun'). */
export function findTrackByHandler(data, moovOffset, moovSize, handler) {
  let pos = moovOffset + 8;
  const end = moovOffset + moovSize;
  while (pos + 8 <= end) {
    const size = readU32(data, pos);
    if (size < 8) break;
    if (type4(data, pos + 4) === 'trak') {
      const [hdlrPos] = findBoxPath(data, ['mdia', 'hdlr'], pos + 8, pos + size);
      if (hdlrPos !== null && type4(data, hdlrPos + 16) === handler) return [pos, size];
    }
    pos += size;
  }
  return [null, null];
}

/** Time-to-sample entries: [[sample_count, sample_delta], ...]. */
export function parseStts(data, offset) {
  const n = readU32(data, offset + 12), out = [];
  for (let i = 0; i < n; i++) out.push([readU32(data, offset + 16 + i * 8), readU32(data, offset + 20 + i * 8)]);
  return out;
}

/** Per-sample sizes. */
export function parseStsz(data, offset) {
  const uniform = readU32(data, offset + 12), count = readU32(data, offset + 16);
  if (uniform !== 0) return new Array(count).fill(uniform);
  const out = new Array(count);
  for (let i = 0; i < count; i++) out[i] = readU32(data, offset + 20 + i * 4);
  return out;
}

/** Sample-to-chunk entries: [[first_chunk, samples_per_chunk, desc_idx], ...]. */
export function parseStsc(data, offset) {
  const n = readU32(data, offset + 12), out = [];
  for (let i = 0; i < n; i++) out.push([readU32(data, offset + 16 + i * 12), readU32(data, offset + 20 + i * 12), readU32(data, offset + 24 + i * 12)]);
  return out;
}

/** Chunk offsets. */
export function parseStco(data, offset) {
  const n = readU32(data, offset + 12), out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = readU32(data, offset + 16 + i * 4);
  return out;
}

/** NALUs of an AVC sample (4-byte length prefixes): [[type, length, bytes with prefix], ...]. */
export function parseNaluList(sample) {
  const out = [];
  let pos = 0;
  while (pos + 4 <= sample.length) {
    const len = readU32(sample, pos);
    if (pos + 4 + len > sample.length) break;
    out.push([sample[pos + 4] & 0x1f, len, sample.subarray(pos, pos + 4 + len)]);
    pos += 4 + len;
  }
  return out;
}

// ---- builder.py ---------------------------------------------------------------------------------

function u32(...vals) { const b = new Uint8Array(4 * vals.length), v = dv(b); vals.forEach((x, i) => v.setUint32(4 * i, x)); return b; }

/** A box: [size:4][type:4][content]. */
export function buildBox(type, content) {
  if (8 + content.length > U32_MAX) throw new GhostError('too-large');
  return concat([u32(8 + content.length), latin1(type), content]);
}

export function buildFtyp(brand = 'isom', minorVersion = 512, compatible = 'isomiso2avc1mp41') {
  return buildBox('ftyp', concat([latin1(brand), u32(minorVersion), latin1(compatible)]));
}

export function buildFree() { return concat([u32(8), latin1('free')]); }

// The duration of a full box (mvhd, tkhd, mdhd) written into a copy of its bytes; version 0 or 1.
// at0/at1: where the duration sits in the box (header included) for versions 0 and 1.
function patchDuration(box, at0, at1, duration) {
  const out = box.slice(), v = dv(out);
  if (out[8] === 1) { v.setUint32(at1, Math.floor(duration / 2 ** 32)); v.setUint32(at1 + 4, duration % 2 ** 32); }
  else { if (duration > U32_MAX) throw new GhostError('too-large'); v.setUint32(at0, duration); }
  return out;
}
const readDuration = (box, at0, at1) => (box[8] === 1 ? readU64(box, at1) : readU32(box, at0));
const timescaleOf = (box) => readU32(box, box[8] === 1 ? 28 : 20); // mvhd and mdhd

/** mvhd with a new duration (in the movie timescale). Takes the whole box. */
export function buildMvhd(box, duration) { return patchDuration(box, 24, 32, duration); }

/** mdhd with a new duration and/or language. Takes the whole box. */
export function buildMdhd(box, duration = null, language = null) {
  let out = duration === null ? box.slice() : patchDuration(box, 24, 32, duration);
  if (language !== null) dv(out).setUint16(out[8] === 1 ? 40 : 28, language);
  return out;
}

/** tkhd with a new duration (in the movie timescale). Takes the whole box. */
export function buildTkhd(box, duration = null) { return duration === null ? box.slice() : patchDuration(box, 28, 36, duration); }

export function buildHdlr(handlerType, name) {
  return buildBox('hdlr', concat([u32(0, 0), latin1(handlerType), new Uint8Array(12), enc.encode(name), Uint8Array.of(0)]));
}

export function buildStts(entries) {
  return buildBox('stts', concat([u32(0, entries.length), ...entries.map(([c, d]) => u32(c, d))]));
}

export function buildStsc(entries) {
  return buildBox('stsc', concat([u32(0, entries.length), ...entries.map((e) => u32(...e))]));
}

export function buildStsz(sizes) {
  const body = new Uint8Array(12 + 4 * sizes.length), v = dv(body);
  v.setUint32(8, sizes.length);
  sizes.forEach((s, i) => v.setUint32(12 + 4 * i, s));
  return buildBox('stsz', body);
}

export function buildStco(offsets) {
  const body = new Uint8Array(8 + 4 * offsets.length), v = dv(body);
  v.setUint32(4, offsets.length);
  offsets.forEach((o, i) => { if (o > U32_MAX) throw new GhostError('too-large'); v.setUint32(8 + 4 * i, o); });
  return buildBox('stco', body);
}

export function buildStsdVideo(fixedFields, avcc, colr, pasp, btrt) {
  const avc1 = buildBox('avc1', concat([fixedFields, avcc, colr, pasp, btrt]));
  return buildBox('stsd', concat([u32(0, 1), avc1]));
}

/** avcC with the High profile extension (chroma 4:2:0, 8-bit luma and chroma, no SPS extensions). */
export function buildAvcc(content, addHighExt = true) {
  return buildBox('avcC', addHighExt ? concat([content, Uint8Array.of(0xfd, 0xf8, 0xf8, 0x00)]) : content);
}

export function buildBtrt(bufferSizeDb, maxBitrate, avgBitrate) { return buildBox('btrt', u32(bufferSizeDb, maxBitrate, avgBitrate)); }

/** udta with an iTunes-style comment. */
export function buildUdtaComment(comment) {
  const metaHdlr = buildBox('hdlr', concat([u32(0, 0), latin1('mdir'), latin1('appl'), new Uint8Array(8), Uint8Array.of(0)]));
  const data = buildBox('data', concat([u32(1, 0), enc.encode(comment)]));
  const cmt = concat([u32(8 + data.length), Uint8Array.of(0xa9), latin1('cmt'), data]);
  const ilst = buildBox('ilst', cmt);
  const meta = buildBox('meta', concat([u32(0), metaHdlr, ilst]));
  return buildBox('udta', meta);
}

// ---- helpers for the port ---------------------------------------------------------------------

/** Whether an avcC payload already carries bytes after its parameter sets, and its profile. */
function avccInfo(c) {
  let p = 5;
  const nSps = c[p++] & 0x1f;
  for (let i = 0; i < nSps; i++) p += 2 + readU16(c, p);
  const nPps = c[p++];
  for (let i = 0; i < nPps; i++) p += 2 + readU16(c, p);
  return { profile: c[1], lengthSize: (c[4] & 3) + 1, hasExt: p < c.length };
}

/** The child boxes of a sample entry after its first `skip` bytes: { type: bytes }. */
function childBoxes(entry, skip) {
  const out = {};
  let p = 8 + skip;
  while (p + 8 <= entry.length) {
    const s = readU32(entry, p);
    if (s < 8 || p + s > entry.length) break;
    const t = type4(entry, p + 4);
    if (!(t in out)) out[t] = entry.subarray(p, p + s);
    p += s;
  }
  return out;
}

/** Writes newVal over oldVal (4 bytes) inside the esds and btrt boxes of an audio stsd, in place. */
function patchAudioBitrate(stsd, oldBr, newBr) {
  const find = (from, type) => { for (let i = from; i + 4 <= stsd.length; i++) if (type4(stsd, i) === type) return i - 4; return -1; };
  for (const type of ['esds', 'btrt']) {
    const at = find(16, type);
    if (at < 0) continue;
    const end = Math.min(stsd.length, at + readU32(stsd, at));
    for (let i = at + 8; i + 4 <= end; i++) {
      if (readU32(stsd, i) === oldBr) { dv(stsd).setUint32(i, newBr); i += 3; }
    }
  }
}

/** Top-level boxes of a file read through src.read: [{ type, pos, size, header }]. */
async function topBoxes(src) {
  const out = [];
  let pos = 0;
  while (pos + 8 <= src.size) {
    const h = await src.read(pos, Math.min(16, src.size - pos));
    let size = readU32(h, 0), header = 8;
    if (size === 1) { size = readU64(h, 8); header = 16; } else if (size === 0) size = src.size - pos;
    if (size < header) break;
    if (pos + size > src.size) throw new GhostError('truncated');
    out.push({ type: type4(h, 4), pos, size, header });
    pos += size;
  }
  return out;
}

// ---- transform.py -------------------------------------------------------------------------------

/**
 * The transformation. src: { size, read(offset, length) -> Promise<Uint8Array> } over the input MP4
 * (H.264, avc1). Returns { parts, size, stats }: the output is the concatenation of parts, where a part
 * is a Uint8Array or { from, to }, a byte range of the input.
 */
export async function ghostFrames(src, { multiplier = DEFAULT_MULTIPLIER, comment = DEFAULT_COMMENT } = {}) {
  if (!(Number.isInteger(multiplier) && multiplier >= 2)) throw new GhostError('bad-multiplier');
  const top = await topBoxes(src);
  const moovBox = top.find((b) => b.type === 'moov'), mdatBox = top.find((b) => b.type === 'mdat');
  if (!moovBox || !mdatBox) throw new GhostError('no-moov-mdat');
  if (top.filter((b) => b.type === 'mdat').length !== 1) throw new GhostError('several-mdat');
  if (moovBox.header !== 8) throw new GhostError('too-large');
  // The moov box in memory: `data` holds it at offset 0, so box positions below are moov-relative.
  const data = await src.read(moovBox.pos, moovBox.size);
  const moovPos = 0, moovSize = moovBox.size;
  const mdatDataStart = mdatBox.pos + mdatBox.header, mdatEnd = mdatBox.pos + mdatBox.size;

  // Video track
  const [vtPos, vtSize] = findTrackByHandler(data, moovPos, moovSize, 'vide');
  if (vtPos === null) throw new GhostError('no-video');
  const vtStart = vtPos + 8, vtEnd = vtPos + vtSize;
  const [stblPos, stblSize] = findBoxPath(data, ['mdia', 'minf', 'stbl'], vtStart, vtEnd);
  if (stblPos === null) throw new GhostError('no-tables', 'stbl');
  const sbStart = stblPos + 8, sbEnd = stblPos + stblSize;
  const get = (type, s = sbStart, e = sbEnd) => findBox(data, type, s, e);
  const [stcoPos] = get('stco'), [stszPos] = get('stsz'), [stscPos] = get('stsc'), [sttsPos] = get('stts');
  const [stsdPos, stsdSize] = get('stsd');
  const [stssPos, stssSize] = get('stss'), [sdtpPos, sdtpSize] = get('sdtp'), [cttsPos, cttsSize] = get('ctts');
  if (stcoPos === null) throw new GhostError(get('co64')[0] !== null ? 'co64' : 'no-tables');
  if (stszPos === null || stscPos === null || sttsPos === null || stsdPos === null) throw new GhostError('no-tables');

  const videoChunks = parseStco(data, stcoPos);
  const videoSizes = parseStsz(data, stszPos);
  const videoStsc = parseStsc(data, stscPos);
  const videoStts = parseStts(data, sttsPos);

  const origFrames = videoSizes.length;
  if (!origFrames || !videoStts.length) throw new GhostError('no-frames');
  const timeDelta = videoStts[0][1]; // the ghost frames' duration
  const padCount = origFrames * (multiplier - 1);
  const totalFrames = origFrames + padCount;

  const [vMdhdPos, vMdhdSize] = findBoxPath(data, ['mdia', 'mdhd'], vtStart, vtEnd);
  if (vMdhdPos === null) throw new GhostError('no-tables', 'mdhd');
  const videoMdhd = data.subarray(vMdhdPos, vMdhdPos + vMdhdSize);
  const vTimescale = timescaleOf(videoMdhd);
  const vDuration = readDuration(videoMdhd, 24, 32);
  const vDurationSec = vDuration / vTimescale;

  // The sample entry must be avc1 with 4-byte NAL lengths.
  const stsdContent = data.subarray(stsdPos + 8, stsdPos + stsdSize);
  if (readU32(stsdContent, 4) !== 1 || type4(stsdContent, 12) !== 'avc1') throw new GhostError('not-avc1');
  const avc1 = stsdContent.subarray(8, 8 + readU32(stsdContent, 8));
  const kids = childBoxes(avc1, 78);
  if (!kids.avcC) throw new GhostError('not-avc1');
  const avccContent = kids.avcC.subarray(8);
  const avcc = avccInfo(avccContent);
  if (avcc.lengthSize !== 4) throw new GhostError('nal-length');

  // Strip SEI from the first sample
  const firstOff = videoChunks[0];
  const firstSize = videoSizes[0];
  if (firstOff < mdatDataStart || firstOff + firstSize > mdatEnd) throw new GhostError('outside-mdat');
  const firstSample = await src.read(firstOff, firstSize);
  const kept = parseNaluList(firstSample).filter(([t]) => KEEP_NALU_TYPES.has(t)).map(([, , d]) => d);
  const newFirst = kept.length ? concat(kept) : firstSample;
  const newFirstSize = newFirst.length;
  const seiRemoved = firstSize - newFirstSize;

  // Movie timescale (the original assumes 1000).
  const [mvhdPos, mvhdSize] = findBox(data, 'mvhd', moovPos + 8, moovPos + moovSize);
  if (mvhdPos === null) throw new GhostError('no-tables', 'mvhd');
  const mvhdBox = data.subarray(mvhdPos, mvhdPos + mvhdSize);
  const movieTs = timescaleOf(mvhdBox);

  // Audio track
  const [atPos, atSize] = findTrackByHandler(data, moovPos, moovSize, 'soun');
  const hasAudio = atPos !== null;
  let a = null;
  if (hasAudio) {
    const atStart = atPos + 8, atEnd = atPos + atSize;
    const [aStblPos, aStblSize] = findBoxPath(data, ['mdia', 'minf', 'stbl'], atStart, atEnd);
    if (aStblPos === null) throw new GhostError('no-tables', 'audio stbl');
    const s = aStblPos + 8, e = aStblPos + aStblSize;
    const [aStcoPos] = findBox(data, 'stco', s, e);
    const [aStszPos, aStszSize] = findBox(data, 'stsz', s, e);
    const [aStscPos, aStscSize] = findBox(data, 'stsc', s, e);
    const [aSttsPos] = findBox(data, 'stts', s, e);
    const [aStsdPos, aStsdSize] = findBox(data, 'stsd', s, e);
    const [aSgpdPos, aSgpdSize] = findBox(data, 'sgpd', s, e);
    const [aSbgpPos, aSbgpSize] = findBox(data, 'sbgp', s, e);
    if (aStcoPos === null) throw new GhostError(findBox(data, 'co64', s, e)[0] !== null ? 'co64' : 'no-tables');
    const [aMdhdPos, aMdhdSize] = findBoxPath(data, ['mdia', 'mdhd'], atStart, atEnd);
    const [aTkhdPos, aTkhdSize] = findBox(data, 'tkhd', atStart, atEnd);
    if (aTkhdPos === null || aStszPos === null || aStscPos === null || aSttsPos === null || aStsdPos === null || aMdhdPos === null) throw new GhostError('no-tables', 'audio');

    const audioChunks = parseStco(data, aStcoPos);
    const audioSizes = parseStsz(data, aStszPos);
    const audioStts = parseStts(data, aSttsPos);

    const aMdhd = data.subarray(aMdhdPos, aMdhdPos + aMdhdSize);
    const aTimescale = timescaleOf(aMdhd);

    // Audio edit list, for the timing alignment
    let newAudioDurMv, newAudioDur, newASTts = null;
    const [aElstPos] = findBoxPath(data, ['edts', 'elst'], atStart, atEnd);
    const elstV1 = aElstPos !== null && data[aElstPos + 8] === 1;
    // media_time is signed; -1 marks an empty edit (64-bit all ones in version 1).
    const mediaTime = aElstPos === null ? -1 : elstV1
      ? (dv(data).getInt32(aElstPos + 24) === -1 && readU32(data, aElstPos + 28) === U32_MAX ? -1 : readU64(data, aElstPos + 24))
      : dv(data).getInt32(aElstPos + 20);
    if (aElstPos !== null && readU32(data, aElstPos + 12) >= 1 && mediaTime >= 0) {
      const segDur = elstV1 ? readU64(data, aElstPos + 16) : readU32(data, aElstPos + 16); // movie timescale
      newAudioDurMv = segDur;
      newAudioDur = Math.floor(segDur * aTimescale / movieTs);
      // STTS: align to mdhd + media_time
      const aDelta = audioStts[0][1];
      const mainN = audioSizes.length - 1;
      const lastDelta = newAudioDur + mediaTime - mainN * aDelta;
      if (lastDelta > 0 && lastDelta <= aDelta) newASTts = [[mainN, aDelta], [1, lastDelta]];
    }
    if (!newASTts) {
      newASTts = audioStts;
      newAudioDur = readDuration(aMdhd, 24, 32);
      newAudioDurMv = Math.floor(newAudioDur * movieTs / aTimescale);
    }

    // Bitrates
    const totalABytes = audioSizes.reduce((x, y) => x + y, 0);
    const ticks = (stts) => stts.reduce((x, [c, d]) => x + c * d, 0);
    const oldABr = Math.floor(totalABytes * 8 * aTimescale / ticks(audioStts));
    const newABr = Math.floor(totalABytes * 8 * aTimescale / ticks(newASTts));

    const [aEdtsPos, aEdtsSize] = findBox(data, 'edts', atStart, atEnd);
    const [smhdPos, smhdSize] = findBoxPath(data, ['mdia', 'minf', 'smhd'], atStart, atEnd);
    const [aDinfPos, aDinfSize] = findBoxPath(data, ['mdia', 'minf', 'dinf'], atStart, atEnd);
    const audioStsd = data.slice(aStsdPos, aStsdPos + aStsdSize);
    patchAudioBitrate(audioStsd, oldABr, newABr);
    a = {
      chunks: audioChunks,
      tkhd: buildTkhd(data.subarray(aTkhdPos, aTkhdPos + aTkhdSize), newAudioDurMv),
      edts: aEdtsPos !== null ? data.subarray(aEdtsPos, aEdtsPos + aEdtsSize) : new Uint8Array(0),
      mdhd: buildMdhd(aMdhd, newAudioDur, LANG_UND),
      hdlr: buildHdlr('soun', 'SoundHandler'),
      smhd: smhdPos !== null ? data.subarray(smhdPos, smhdPos + smhdSize) : new Uint8Array(0),
      dinf: aDinfPos !== null ? data.subarray(aDinfPos, aDinfPos + aDinfSize) : new Uint8Array(0),
      stsd: audioStsd,
      stts: buildStts(newASTts),
      stsc: data.subarray(aStscPos, aStscPos + aStscSize),
      stsz: data.subarray(aStszPos, aStszPos + aStszSize),
      sgpd: aSgpdPos !== null ? data.subarray(aSgpdPos, aSgpdPos + aSgpdSize) : new Uint8Array(0),
      sbgp: aSbgpPos !== null ? data.subarray(aSbgpPos, aSbgpPos + aSbgpSize) : new Uint8Array(0),
      durMv: newAudioDurMv, oldBr: oldABr, newBr: newABr,
    };
  }

  // The new mdat: [before the first sample][first sample without SEI][after it][filler NAL]
  const mdatContentLen = (firstOff - mdatDataStart) + newFirstSize + (mdatEnd - firstOff - firstSize) + PADDING_SIZE;
  if (8 + mdatContentLen > U32_MAX) throw new GhostError('too-large');

  const ftyp = buildFtyp();
  const free = buildFree();

  // mvhd
  const [vTkhdPos, vTkhdSize] = findBox(data, 'tkhd', vtStart, vtEnd);
  if (vTkhdPos === null) throw new GhostError('no-tables', 'tkhd');
  const videoTkhd = data.subarray(vTkhdPos, vTkhdPos + vTkhdSize);
  const vTkhdDur = readDuration(videoTkhd, 28, 36);
  const mvhd = buildMvhd(mvhdBox, hasAudio ? Math.max(vTkhdDur, a.durMv) : vTkhdDur);

  // Video track parts
  const [edtsPos, edtsSize] = findBox(data, 'edts', vtStart, vtEnd);
  const videoEdts = edtsPos !== null ? data.subarray(edtsPos, edtsPos + edtsSize) : new Uint8Array(0);
  const [vHdlrPos, vHdlrSize] = findBoxPath(data, ['mdia', 'hdlr'], vtStart, vtEnd);
  const videoHdlr = data.subarray(vHdlrPos, vHdlrPos + vHdlrSize);
  const [vmhdPos, vmhdSize] = findBoxPath(data, ['mdia', 'minf', 'vmhd'], vtStart, vtEnd);
  if (vHdlrPos === null || vmhdPos === null) throw new GhostError('no-tables', 'hdlr/vmhd');
  const videoVmhd = data.subarray(vmhdPos, vmhdPos + vmhdSize);
  const [dinfPos, dinfSize] = findBoxPath(data, ['mdia', 'minf', 'dinf'], vtStart, vtEnd);
  const videoDinf = dinfPos !== null ? data.subarray(dinfPos, dinfPos + dinfSize) : new Uint8Array(0);

  // Video stsd (avcC and btrt patched)
  const avc1Fixed = avc1.subarray(8, 86);
  const avccNew = buildAvcc(avccContent, avcc.profile === 100 && !avcc.hasExt);
  const colrBox = kids.colr || new Uint8Array(0);
  const paspBox = kids.pasp || new Uint8Array(0);
  const totalVBytes = videoSizes.reduce((x, y) => x + y, 0) - firstSize + newFirstSize;
  const newVAvgBr = Math.floor(totalVBytes * 8 / vDurationSec);
  const maxBr = kids.btrt ? readU32(kids.btrt, 12) : newVAvgBr;
  const videoStsdNew = buildStsdVideo(avc1Fixed, avccNew, colrBox, paspBox, buildBtrt(0, maxBr, newVAvgBr));

  // Video tables
  const vStblParts = [videoStsdNew, buildStts([...videoStts, [padCount, timeDelta]])];
  if (stssPos !== null) vStblParts.push(data.subarray(stssPos, stssPos + stssSize));
  if (sdtpPos !== null) vStblParts.push(data.subarray(sdtpPos, sdtpPos + sdtpSize));
  if (cttsPos !== null) vStblParts.push(data.subarray(cttsPos, cttsPos + cttsSize));
  vStblParts.push(buildStsc([...videoStsc, [videoChunks.length + 1, 1, 1]]));
  vStblParts.push(buildStsz([newFirstSize, ...videoSizes.slice(1), ...new Array(padCount).fill(PADDING_SIZE)]));
  const stcoIdx = vStblParts.length;

  const videoTrak = (stco) => {
    vStblParts[stcoIdx] = stco;
    const stbl = buildBox('stbl', concat(vStblParts));
    const minf = buildBox('minf', concat([videoVmhd, videoDinf, stbl]));
    const mdia = buildBox('mdia', concat([videoMdhd, videoHdlr, minf]));
    return buildBox('trak', concat([videoTkhd, videoEdts, mdia]));
  };
  const audioTrak = (stco) => {
    if (!a) return new Uint8Array(0);
    const stbl = buildBox('stbl', concat([a.stsd, a.stts, a.stsc, a.stsz, stco, a.sgpd, a.sbgp]));
    const minf = buildBox('minf', concat([a.smhd, a.dinf, stbl]));
    const mdia = buildBox('mdia', concat([a.mdhd, a.hdlr, minf]));
    return buildBox('trak', concat([a.tkhd, a.edts, mdia]));
  };
  const udta = buildUdtaComment(comment);

  // First pass with zeroed stco boxes of the final size, to learn the moov size.
  const zeroStco = (n) => buildStco(new Array(n).fill(0));
  const totalVChunks = videoChunks.length + padCount;
  const moovSizeFinal = buildBox('moov', concat([mvhd, videoTrak(zeroStco(totalVChunks)), audioTrak(zeroStco(a ? a.chunks.length : 0)), udta])).length;

  // Fill the stco offsets
  const newMdatStart = ftyp.length + free.length + moovSizeFinal + 8;
  const firstVideoRel = firstOff - mdatDataStart;
  const padAbs = newMdatStart + mdatContentLen - PADDING_SIZE;
  const inMdat = (off) => { if (off < mdatDataStart || off > mdatEnd) throw new GhostError('outside-mdat'); return off - mdatDataStart; };
  const newV = videoChunks.map((off) => { const rel = inMdat(off); return rel <= firstVideoRel ? newMdatStart + rel : newMdatStart + rel - seiRemoved; });
  for (let i = 0; i < padCount; i++) newV.push(padAbs);
  const newA = a ? a.chunks.map((off) => { const rel = inMdat(off); return rel < firstVideoRel ? newMdatStart + rel : newMdatStart + rel - seiRemoved; }) : [];

  const moov = buildBox('moov', concat([mvhd, videoTrak(buildStco(newV)), audioTrak(buildStco(newA)), udta]));
  if (moov.length !== moovSizeFinal) throw new Error('moov size changed');

  const parts = [ftyp, free, moov, u32(8 + mdatContentLen), latin1('mdat'),
    { from: mdatDataStart, to: firstOff }, newFirst, { from: firstOff + firstSize, to: mdatEnd }, PADDING_NAL];
  const size = ftyp.length + free.length + moov.length + 8 + mdatContentLen;
  return {
    parts, size,
    stats: {
      input_size: src.size, output_size: size, size_delta: size - src.size,
      original_frames: origFrames, declared_frames: totalFrames, ghost_frames: padCount, multiplier,
      sei_removed: seiRemoved, high_ext_added: avcc.profile === 100 && !avcc.hasExt,
      audio: a ? { old_bitrate: a.oldBr, new_bitrate: a.newBr } : null,
    },
  };
}

/** A src over bytes in memory (for tests and small files). */
export function bytesSource(bytes) {
  return { size: bytes.length, read: async (o, n) => bytes.subarray(o, o + n) };
}

/** A src over a Blob or File. */
export function blobSource(blob) {
  return { size: blob.size, read: async (o, n) => new Uint8Array(await blob.slice(o, o + n).arrayBuffer()) };
}

/** The output as a Blob, taking the byte ranges from the input Blob. */
export function partsToBlob(parts, input, type = 'video/mp4') {
  return new Blob(parts.map((p) => (p instanceof Uint8Array ? p : input.slice(p.from, p.to))), { type });
}
