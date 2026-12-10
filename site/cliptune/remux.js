// The no re-encode mode: a new MP4 made from the input's own boxes (ISO/IEC 14496-12; 14496-15 for the
// hvc1 sample entry). The sample tables of the primary video and audio tracks are kept exactly as they
// are (every packet, its timing, composition offsets and edit lists), only the chunk offsets change:
//   [ftyp isom][moov: mvhd + the two traks][mdat: the chunks those traks use, in their original order]
// Dropped: other tracks (timecode, metadata, ...), and udta / meta / tref boxes (location, titles, tags).
// The sample entry hev1 is renamed hvc1 (Apple's players refuse hev1); nothing else in it changes.
// Bytes are read from the input in pieces and the output names byte ranges of the input, so a large file
// never has to sit in memory.
import { parseTree, serializeTree, treeSize, child, children, pview, handlerOf, chunkOffsets, setChunkOffsets, scaleTimescales } from './mp4.js';

const U32_MAX = 0xffffffff;

export class RemuxError extends Error {
  constructor(code, detail) { super('remux-' + code + (detail ? ': ' + detail : '')); this.code = 'remux-' + code; }
}

const type4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const latin1 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

/** Top-level boxes of src ({ size, read(offset, length) }): [{ type, pos, size, header }]. */
export async function topLevel(src) {
  const out = [];
  let pos = 0;
  while (pos + 8 <= src.size) {
    const h = await src.read(pos, Math.min(16, src.size - pos));
    const v = pview(h);
    let size = v.getUint32(0), header = 8;
    if (size === 1) { size = v.getUint32(8) * 2 ** 32 + v.getUint32(12); header = 16; } else if (size === 0) size = src.size - pos;
    if (size < header || pos + size > src.size) throw new RemuxError('truncated', type4(h, 4));
    out.push({ type: type4(h, 4), pos, size, header });
    pos += size;
  }
  return out;
}

/** Sample sizes from stsz (stz2 is not handled). */
function sampleSizes(stbl) {
  const stsz = child(stbl, 'stsz');
  if (!stsz) throw new RemuxError('tables', child(stbl, 'stz2') ? 'stz2' : 'stsz');
  const v = pview(stsz.payload), uniform = v.getUint32(4), n = v.getUint32(8);
  if (uniform) return { n, at: () => uniform };
  return { n, at: (i) => v.getUint32(12 + 4 * i) };
}

/** Byte size of every chunk of a track, from stsc (samples per chunk) and stsz. */
export function chunkSizes(stbl, chunkCount) {
  const stsc = child(stbl, 'stsc');
  if (!stsc) throw new RemuxError('tables', 'stsc');
  const v = pview(stsc.payload), entries = v.getUint32(4);
  const sizes = sampleSizes(stbl), out = new Array(chunkCount).fill(0);
  let sample = 0;
  for (let e = 0; e < entries; e++) {
    const first = v.getUint32(8 + 12 * e), per = v.getUint32(12 + 12 * e);
    const next = e + 1 < entries ? v.getUint32(8 + 12 * (e + 1)) : chunkCount + 1;
    for (let c = first; c < next && c <= chunkCount; c++) {
      let bytes = 0;
      for (let k = 0; k < per; k++) {
        if (sample >= sizes.n) throw new RemuxError('tables', 'stsc and stsz disagree');
        bytes += sizes.at(sample++);
      }
      out[c - 1] = bytes;
    }
  }
  if (sample !== sizes.n) throw new RemuxError('tables', 'stsc and stsz disagree');
  return out;
}

function renameHev1(stbl) {
  const stsd = child(stbl, 'stsd');
  if (!stsd) throw new RemuxError('tables', 'stsd');
  const p = stsd.payload, v = pview(p), n = v.getUint32(4);
  let o = 8, renamed = false;
  for (let i = 0; i < n && o + 8 <= p.length; i++) {
    if (type4(p, o + 4) === 'hev1') { p.set(latin1('hvc1'), o + 4); renamed = true; }
    o += v.getUint32(o);
  }
  return renamed;
}

/** The sample entry type of a track ('avc1', 'hvc1', 'mp4a', ...). */
export function sampleEntryOf(trak) {
  const stbl = child(child(child(trak, 'mdia') || {}, 'minf') || {}, 'stbl');
  const stsd = stbl && child(stbl, 'stsd');
  return stsd && stsd.payload.length >= 16 ? type4(stsd.payload, 12) : null;
}

/**
 * The copy. src: { size, read(offset, length) -> Promise<Uint8Array> }. opts.fpsRatio: the optional
 * frame-rate header. Returns { parts, size, changes, notes }: the output is parts in order, each a
 * Uint8Array or { from, to } (a byte range of the input). Throws RemuxError('fragmented') for fragmented
 * files, which the caller handles another way.
 */
export async function remuxCopy(src, opts = {}) {
  const top = await topLevel(src);
  if (top.some((b) => b.type === 'moof')) throw new RemuxError('fragmented');
  const moovs = top.filter((b) => b.type === 'moov');
  if (moovs.length !== 1) throw new RemuxError('no-moov');
  const moovBytes = await src.read(moovs[0].pos, moovs[0].size);
  const moov = parseTree(moovBytes);
  if (child(moov, 'mvex')) throw new RemuxError('fragmented');
  const mvhd = child(moov, 'mvhd');
  if (!mvhd) throw new RemuxError('tables', 'mvhd');
  const traks = children(moov, 'trak');
  const video = traks.find((t) => handlerOf(t) === 'vide');
  const audio = traks.find((t) => handlerOf(t) === 'soun');
  if (!video) throw new RemuxError('no-video');
  const kept = traks.filter((t) => t === video || t === audio);
  const notes = [];
  if (traks.length > kept.length) notes.push('dropped-tracks:' + traks.filter((t) => !kept.includes(t)).map((t) => handlerOf(t)).join(','));
  for (const t of kept) t.children = t.children.filter((c) => !['udta', 'meta', 'tref'].includes(c.type));
  const out = { type: 'moov', children: [mvhd, ...kept] };

  // Every chunk the kept tracks use, as byte ranges of the input.
  const stbls = kept.map((t) => child(child(child(t, 'mdia'), 'minf'), 'stbl'));
  const chunks = [];
  stbls.forEach((stbl, ti) => {
    if (!stbl) throw new RemuxError('tables', 'stbl');
    const offs = chunkOffsets(stbl), sizes = chunkSizes(stbl, offs.length);
    offs.forEach((o, i) => {
      if (o + sizes[i] > src.size) throw new RemuxError('truncated', 'chunk past the end');
      chunks.push({ ti, i, from: o, to: o + sizes[i] });
    });
  });
  if (renameHev1(stbls[0])) notes.push('hev1-to-hvc1');
  const entry = sampleEntryOf(video);

  // Merge chunks that touch or overlap into segments, in input order; mdat is the segments end to end.
  const sorted = [...chunks].sort((a, b) => a.from - b.from || b.to - a.to);
  const segs = [];
  for (const c of sorted) {
    const last = segs[segs.length - 1];
    if (last && c.from <= last.to) last.to = Math.max(last.to, c.to);
    else segs.push({ from: c.from, to: c.to });
  }
  let pos = 0;
  for (const s of segs) { s.at = pos; pos += s.to - s.from; }
  const mdatBody = pos;
  const segOf = (from) => { // binary search: the segment holding byte `from`
    let lo = 0, hi = segs.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (segs[mid].from <= from) lo = mid; else hi = mid - 1; }
    return segs[lo];
  };
  const rel = stbls.map(() => []);
  for (const c of chunks) { const s = segOf(c.from); rel[c.ti][c.i] = s.at + (c.from - s.from); }

  const changes = opts.fpsRatio ? scaleTimescales(out, opts.fpsRatio) : [];

  const brands = ['isom', 'iso2', ...(entry === 'avc1' || entry === 'avc3' ? ['avc1'] : []), 'mp41'];
  const ftyp = new Uint8Array(16 + 4 * brands.length);
  pview(ftyp).setUint32(0, ftyp.length); ftyp.set(latin1('ftypisom'), 4); pview(ftyp).setUint32(12, 512);
  brands.forEach((b, i) => ftyp.set(latin1(b), 16 + 4 * i));
  const mdatHeader = mdatBody + 8 > U32_MAX ? 16 : 8;

  // The moov size depends on the offsets (stco may have to become co64), so repeat until it settles.
  let size = treeSize(out), prev = -1;
  while (size !== prev) {
    prev = size;
    const base = ftyp.length + size + mdatHeader;
    stbls.forEach((stbl, ti) => setChunkOffsets(stbl, rel[ti].map((x) => base + x)));
    size = treeSize(out);
  }
  const moovOut = serializeTree(out);
  const head = new Uint8Array(mdatHeader), hv = pview(head);
  if (mdatHeader === 16) { hv.setUint32(0, 1); head.set(latin1('mdat'), 4); hv.setUint32(8, Math.floor((mdatBody + 16) / 2 ** 32)); hv.setUint32(12, (mdatBody + 16) % 2 ** 32); }
  else { hv.setUint32(0, mdatBody + 8); head.set(latin1('mdat'), 4); }
  const parts = [ftyp, moovOut, head, ...segs.map((s) => ({ from: s.from, to: s.to }))];
  return { parts, size: ftyp.length + moovOut.length + mdatHeader + mdatBody, moovBytes: moovOut, changes, notes, entry, audio: !!audio };
}
