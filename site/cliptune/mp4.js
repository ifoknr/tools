// MP4 (ISO/IEC 14496-12) box work done after Mediabunny has written the file:
// 1. Fast start: the file is written as ftyp, mdat, moov; here the moov box moves in front of mdat and
//    every chunk offset (stco / co64) moves with it, so a player or an upload can start before the end.
// 2. The optional frame-rate header: the timescale of mvhd and of the video mdhd is multiplied by one
//    ratio, and every duration counted in those timescales (mvhd, tkhd, the edit list segment
//    durations, the video mdhd) is rescaled so each declared length keeps its seconds. The sound's
//    mdhd is not touched. The video samples keep their tick durations, so the headers no longer match
//    them (see scaleTimescales).
// Written from the box layouts in ISO/IEC 14496-12 (8.2.2 mvhd, 8.3.2 tkhd, 8.6.6 elst, 8.4.2 mdhd,
// 8.4.3 hdlr, 8.7.5 stco/co64).

// Boxes that hold only other boxes, on the way from moov to the chunk offsets and media headers.
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf', 'mvex']);
const U32_MAX = 0xffffffff;

const type4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

function readU64(view, o) {
  const v = view.getUint32(o) * 2 ** 32 + view.getUint32(o + 4);
  if (!Number.isSafeInteger(v)) throw new Error('A 64-bit value in the file is too large');
  return v;
}

function writeU64(view, o, v) {
  view.setUint32(o, Math.floor(v / 2 ** 32));
  view.setUint32(o + 4, v % 2 ** 32);
}

/** The boxes in bytes[start, end): { type, start, size, header } where header is 8 or 16 bytes. */
export function listBoxes(bytes, start = 0, end = bytes.length) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = [];
  let o = start;
  while (o + 8 <= end) {
    let size = view.getUint32(o), header = 8;
    const type = type4(bytes, o + 4);
    if (size === 1) {
      if (o + 16 > end) throw new Error('Truncated box header (' + type + ')');
      size = readU64(view, o + 8); header = 16;
    } else if (size === 0) {
      size = end - o;
    }
    if (size < header || o + size > end) throw new Error('Box ' + type + ' does not fit its parent');
    out.push({ type, start: o, size, header });
    o += size;
  }
  if (o !== end) throw new Error('Trailing bytes after the last box');
  return out;
}

/** The header of the box at offset o: { type, start, size, header }; the box itself may run past bytes. */
export function boxHeaderAt(bytes, o) {
  if (o + 8 > bytes.length) throw new Error('No box header at ' + o);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let size = view.getUint32(o), header = 8;
  if (size === 1) {
    if (o + 16 > bytes.length) throw new Error('No box header at ' + o);
    size = readU64(view, o + 8); header = 16;
  }
  return { type: type4(bytes, o + 4), start: o, size, header };
}

/** Parses a box (normally moov) into a tree: containers get children, every other box keeps its bytes. */
export function parseTree(bytes) {
  const top = listBoxes(bytes);
  if (top.length !== 1) throw new Error('Expected exactly one box');
  return toNode(bytes, top[0]);
}

function toNode(bytes, b) {
  const node = { type: b.type };
  if (CONTAINERS.has(b.type)) {
    node.children = listBoxes(bytes, b.start + b.header, b.start + b.size).map((c) => toNode(bytes, c));
  } else {
    // A copy, so edits never touch the caller's buffer.
    node.payload = bytes.slice(b.start + b.header, b.start + b.size);
  }
  return node;
}

export function treeSize(node) {
  const body = node.children ? node.children.reduce((s, c) => s + treeSize(c), 0) : node.payload.length;
  return (body + 8 > U32_MAX ? 16 : 8) + body;
}

export function serializeTree(node) {
  const out = new Uint8Array(treeSize(node));
  write(node, out, 0);
  return out;
}

function write(node, out, o) {
  const size = treeSize(node);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  let p = o;
  if (size > U32_MAX) { view.setUint32(p, 1); p += 4; } else { view.setUint32(p, size); p += 4; }
  for (let i = 0; i < 4; i++) out[p + i] = node.type.charCodeAt(i);
  p += 4;
  if (size > U32_MAX) { writeU64(view, p, size); p += 8; }
  if (node.children) {
    for (const c of node.children) p = write(c, out, p);
  } else {
    out.set(node.payload, p); p += node.payload.length;
  }
  return p;
}

export const child = (node, type) => (node.children || []).find((c) => c.type === type) || null;
export const children = (node, type) => (node.children || []).filter((c) => c.type === type);
export const pview = (payload) => new DataView(payload.buffer, payload.byteOffset, payload.byteLength);

function stblsOf(moov) {
  return children(moov, 'trak').map((t) => child(child(child(t, 'mdia') || {}, 'minf') || {}, 'stbl')).filter(Boolean);
}

/** The handler type of a trak ('vide', 'soun', ...): hdlr is version/flags, pre_defined, handler_type. */
export function handlerOf(trak) {
  const hdlr = child(child(trak, 'mdia') || {}, 'hdlr');
  return hdlr && hdlr.payload.length >= 12 ? type4(hdlr.payload, 8) : null;
}

/** Every chunk offset of a stbl, as numbers. */
export function chunkOffsets(stbl) {
  const box = child(stbl, 'stco') || child(stbl, 'co64');
  if (!box) return [];
  const v = pview(box.payload), n = v.getUint32(4), out = [];
  for (let i = 0; i < n; i++) out.push(box.type === 'stco' ? v.getUint32(8 + 4 * i) : readU64(v, 8 + 8 * i));
  return out;
}

export function setChunkOffsets(stbl, offsets) {
  const idx = stbl.children.findIndex((c) => c.type === 'stco' || c.type === 'co64');
  const needs64 = offsets.some((x) => x > U32_MAX);
  const type = needs64 || stbl.children[idx].type === 'co64' ? 'co64' : 'stco';
  const w = type === 'co64' ? 8 : 4;
  const payload = new Uint8Array(8 + w * offsets.length);
  const v = pview(payload);
  v.setUint32(4, offsets.length); // version 0, flags 0, entry_count
  offsets.forEach((x, i) => (w === 8 ? writeU64(v, 8 + 8 * i, x) : v.setUint32(8 + 4 * i, x)));
  stbl.children[idx] = { type, payload };
}

/**
 * Moves every chunk offset in the moov tree by delta bytes (an stco becomes a co64 when an offset
 * no longer fits in 32 bits).
 */
export function shiftChunkOffsets(moov, delta) {
  for (const stbl of stblsOf(moov)) {
    if (child(stbl, 'stco') || child(stbl, 'co64')) setChunkOffsets(stbl, chunkOffsets(stbl).map((x) => x + delta));
  }
}

/** Timescale and duration of an mvhd or mdhd payload (versions 0 and 1). */
export function readTiming(payload) {
  const v = pview(payload), version = payload[0];
  if (version === 1) return { version, timescale: v.getUint32(20), duration: readU64(v, 24) };
  if (version === 0) return { version, timescale: v.getUint32(12), duration: v.getUint32(16) };
  throw new Error('Unknown header version ' + version);
}

function writeTiming(payload, timescale, duration) {
  const v = pview(payload), version = payload[0];
  if (version === 1) {
    v.setUint32(20, timescale); writeU64(v, 24, duration);
  } else {
    // A version 0 box keeps its 32-bit fields; ratios below 1 only make these smaller.
    if (duration > U32_MAX) throw new Error('The duration no longer fits a version 0 header');
    v.setUint32(12, timescale); v.setUint32(16, duration);
  }
}

/** Duration of a tkhd payload (movie timescale): version 0 at 20 (32-bit), version 1 at 28 (64-bit). */
export function readTkhdDuration(payload) {
  const v = pview(payload);
  if (payload[0] === 1) return readU64(v, 28);
  if (payload[0] === 0) return v.getUint32(20);
  throw new Error('Unknown tkhd version ' + payload[0]);
}

function writeTkhdDuration(payload, d) {
  const v = pview(payload);
  if (payload[0] === 1) writeU64(v, 28, d);
  else { if (d > U32_MAX) throw new Error('The duration no longer fits a version 0 header'); v.setUint32(20, d); }
}

/** Edit list entries: [{ segmentDuration (movie timescale), mediaTime (media timescale, -1 = empty) }]. */
export function readElst(payload) {
  const v = pview(payload), version = payload[0], n = v.getUint32(4), out = [];
  for (let i = 0; i < n; i++) {
    if (version === 1) {
      const o = 8 + 20 * i, hi = v.getInt32(o + 8), lo = v.getUint32(o + 12);
      out.push({ segmentDuration: readU64(v, o), mediaTime: hi === -1 && lo === U32_MAX ? -1 : hi * 2 ** 32 + lo });
    } else {
      const o = 8 + 12 * i;
      out.push({ segmentDuration: v.getUint32(o), mediaTime: v.getInt32(o + 4) });
    }
  }
  return out;
}

function writeElstSegment(payload, i, d) {
  const v = pview(payload);
  if (payload[0] === 1) writeU64(v, 8 + 20 * i, d);
  else { if (d > U32_MAX) throw new Error('The duration no longer fits a version 0 edit list'); v.setUint32(8 + 12 * i, d); }
}

/**
 * The frame-rate header change: multiplies the timescale of mvhd and of the video mdhd by ratio (rounded
 * to a whole number) and rescales every duration counted in them, so each keeps its seconds: mvhd and
 * video mdhd durations, and, in the movie timescale, every tkhd duration and edit list segment duration.
 * Edit list media times (in the media's own ticks) and the sample tables stay as written.
 * The audio mdhd is left alone, so the sound keeps its own timing and every packet.
 * Note what this means for the video: its samples keep their tick durations, so with half the
 * timescale they add up to twice the length the headers declare. A player that follows the headers and
 * the edit list shows only the first part of the frames, at the declared rate; one that ignores the
 * edit list plays the frames slower. That is the header trick itself, not a side effect of this code.
 * Returns what changed, for display and tests.
 */
export function scaleTimescales(moov, ratio) {
  if (!(ratio > 0 && ratio < 1)) throw new Error('The ratio must be between 0 and 1');
  const changes = [];
  const apply = (box, what) => {
    const before = readTiming(box.payload);
    const timescale = Math.max(1, Math.round(before.timescale * ratio));
    const duration = Math.round(before.duration * timescale / before.timescale);
    writeTiming(box.payload, timescale, duration);
    changes.push({ box: what, version: before.version, before: { timescale: before.timescale, duration: before.duration }, after: { timescale, duration } });
    return { from: before.timescale, to: timescale };
  };
  const mvhd = child(moov, 'mvhd');
  if (!mvhd) throw new Error('No mvhd box');
  const mv = apply(mvhd, 'mvhd');
  const movie = (d) => Math.round(d * mv.to / mv.from);
  for (const trak of children(moov, 'trak')) {
    const h = handlerOf(trak);
    const name = h === 'vide' ? 'video' : h === 'soun' ? 'audio' : h || 'track';
    const tkhd = child(trak, 'tkhd');
    if (tkhd) {
      const d = readTkhdDuration(tkhd.payload);
      writeTkhdDuration(tkhd.payload, movie(d));
      changes.push({ box: 'tkhd (' + name + ')', version: tkhd.payload[0], before: { duration: d }, after: { duration: movie(d) } });
    }
    const elst = child(child(trak, 'edts') || {}, 'elst');
    if (elst) {
      readElst(elst.payload).forEach((e, i) => {
        writeElstSegment(elst.payload, i, movie(e.segmentDuration));
        changes.push({ box: 'elst (' + name + ') #' + (i + 1), version: elst.payload[0], before: { duration: e.segmentDuration }, after: { duration: movie(e.segmentDuration) } });
      });
    }
    if (h !== 'vide') continue;
    const mdhd = child(child(trak, 'mdia'), 'mdhd');
    if (mdhd) apply(mdhd, 'mdhd (' + name + ')');
  }
  return changes;
}

/**
 * Builds the fast-start layout from a file written as [ftyp][mdat][moov]:
 * returns { head, moovBytes, mdatStart, mdatEnd, changes } where the new file is
 * head (ftyp) + moovBytes + the original bytes [mdatStart, mdatEnd).
 * ftypBytes: the ftyp box; moovBytes: the moov box as written; mdatStart/mdatEnd: where mdat sits.
 */
export function fastStart({ ftypBytes, moovBytes, mdatStart, mdatEnd, fpsRatio = null }) {
  const moov = parseTree(moovBytes);
  if (moov.type !== 'moov') throw new Error('Expected a moov box');
  const changes = fpsRatio ? scaleTimescales(moov, fpsRatio) : [];
  // The new offset of mdat depends on the moov size, which can grow if an stco must become co64,
  // so repeat until the size stops changing (it only ever grows, so this ends).
  const original = stblsOf(moov).map((s) => chunkOffsets(s));
  let size = treeSize(moov), prev = -1;
  while (size !== prev) {
    prev = size;
    const delta = ftypBytes.length + size - mdatStart;
    stblsOf(moov).forEach((s, i) => { if (original[i].length) setChunkOffsets(s, original[i].map((x) => x + delta)); });
    size = treeSize(moov);
  }
  return { head: ftypBytes, moovBytes: serializeTree(moov), mdatStart, mdatEnd, changes };
}

/**
 * Summary of a moov box for checks: movie and media timescales and durations per handler, the tkhd
 * duration and the edit list, with every length also in seconds.
 */
export function describeMoov(moovBytes) {
  const moov = parseTree(moovBytes);
  const mvhd = readTiming(child(moov, 'mvhd').payload);
  const out = { mvhd: { ...mvhd, seconds: mvhd.duration / mvhd.timescale }, tracks: [] };
  for (const trak of children(moov, 'trak')) {
    const mdhd = readTiming(child(child(trak, 'mdia'), 'mdhd').payload);
    const tkhd = child(trak, 'tkhd'), elst = child(child(trak, 'edts') || {}, 'elst');
    const tk = tkhd ? readTkhdDuration(tkhd.payload) : null;
    out.tracks.push({
      handler: handlerOf(trak),
      mdhd: { ...mdhd, seconds: mdhd.duration / mdhd.timescale },
      tkhd: tk === null ? null : { duration: tk, seconds: tk / mvhd.timescale },
      elst: elst ? readElst(elst.payload).map((e) => ({ ...e, seconds: e.segmentDuration / mvhd.timescale })) : null,
    });
  }
  return out;
}
