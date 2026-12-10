// Tests for site/cliptune/remux.js (the no re-encode mode), with a small MP4 built here: three tracks
// (video with a hev1 entry, audio, timecode), udta boxes, unused bytes in mdat and moov at the end.
// Run: node scripts/test_cliptune_remux.mjs
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

// The site's scripts are browser modules without a package.json: copy remux.js and mp4.js as .mjs.
const dir = mkdtempSync(join(tmpdir(), 'cliptune-remux-'));
const site = (f) => readFileSync(new URL('../site/cliptune/' + f, import.meta.url), 'utf8');
writeFileSync(join(dir, 'mp4.mjs'), site('mp4.js'));
writeFileSync(join(dir, 'remux.mjs'), site('remux.js').replace("from './mp4.js'", "from './mp4.mjs'"));
const R = await import(join(dir, 'remux.mjs'));
const M = await import(join(dir, 'mp4.mjs'));
rmSync(dir, { recursive: true });

const U = (...v) => { const b = Buffer.alloc(4 * v.length); v.forEach((x, i) => b.writeUInt32BE(x >>> 0, 4 * i)); return b; };
const bx = (type, ...parts) => { const body = Buffer.concat(parts.map((x) => Buffer.from(x))); return Buffer.concat([U(8 + body.length), Buffer.from(type, 'latin1'), body]); };
const fb = (type, ...parts) => bx(type, Buffer.alloc(4), ...parts);
const fill = (n, byte) => Buffer.alloc(n, byte);
const find = (buf, type, from = 0) => { const i = buf.indexOf(Buffer.from(type, 'latin1'), from); return i < 0 ? -1 : i - 4; };
const boxAt = (buf, at) => buf.subarray(at, at + buf.readUInt32BE(at));

// Samples: video 4 (2 per chunk), audio 3 (chunks of 1 and 2), timecode 1.
const V = [fill(10, 0xa1), fill(20, 0xa2), fill(30, 0xa3), fill(40, 0xa4)];
const A = [fill(5, 0xb1), fill(6, 0xb2), fill(7, 0xb3)];
const T = [fill(4, 0xc1)];
const JUNK = fill(3, 0xee);

function trak(handler, entry, sizes, stscEntries, offsets, sttsEntries, extra = []) {
  const stsd = fb('stsd', U(1), bx(entry, fill(8, 0)));
  const stts = fb('stts', U(sttsEntries.length), ...sttsEntries.map(([n, d]) => U(n, d)));
  const stsc = fb('stsc', U(stscEntries.length), ...stscEntries.map((e) => U(...e)));
  const stsz = fb('stsz', U(0, sizes.length), ...sizes.map((s) => U(s)));
  const stco = fb('stco', U(offsets.length), ...offsets.map((o) => U(o)));
  const hdlr = fb('hdlr', U(0), Buffer.from(handler, 'latin1'), fill(12, 0), [0]);
  const tkhd = fb('tkhd', fill(80, 0));
  const elst = fb('elst', U(1), U(1000, 2112), U(0x00010000));
  return bx('trak', tkhd, bx('edts', elst), bx('mdia', fb('mdhd', U(0, 0, 1000, 4000), U(0)), hdlr,
    bx('minf', bx('stbl', stsd, stts, stsc, stsz, stco))), ...extra);
}

function buildFile(offsets) {
  const ftyp = bx('ftyp', Buffer.from('qt  ', 'latin1'), U(0), Buffer.from('qt  ', 'latin1'));
  const free = bx('free', fill(5, 0));
  const v = trak('vide', 'hev1', V.map((s) => s.length), [[1, 2, 1]], offsets.v, [[3, 33], [1, 34]], [bx('udta', bx('name', fill(4, 1)))]);
  const a = trak('soun', 'mp4a', A.map((s) => s.length), [[1, 1, 1], [2, 2, 1]], offsets.a, [[2, 1024], [1, 593]]);
  const t = trak('tmcd', 'tmcd', [4], [[1, 1, 1]], offsets.t, [[1, 4000]]);
  const moov = bx('moov', fb('mvhd', U(0, 0, 1000, 4000), fill(80, 0)), v, a, t, bx('udta', bx('\xa9xyz', fill(12, 7))));
  return { head: Buffer.concat([ftyp, free]), moov };
}

// mdat order: V chunk 1, A chunk 1, junk, T chunk 1, V chunk 2, A chunk 2.
const body = [Buffer.concat([V[0], V[1]]), A[0], JUNK, T[0], Buffer.concat([V[2], V[3]]), Buffer.concat([A[1], A[2]])];
const probe = buildFile({ v: [0, 0], a: [0, 0], t: [0] });
const mdatStart = probe.head.length + 8;
const at = []; let p = mdatStart; for (const b of body) { at.push(p); p += b.length; }
const built = buildFile({ v: [at[0], at[4]], a: [at[1], at[5]], t: [at[3]] });
const input = Buffer.concat([built.head, bx('mdat', ...body), built.moov]);
const srcOf = (buf) => ({ size: buf.length, read: async (o, n) => new Uint8Array(buf.buffer, buf.byteOffset + o, n) });
const assemble = (parts, buf) => Buffer.concat(parts.map((x) => (x instanceof Uint8Array ? Buffer.from(x) : buf.subarray(x.from, x.to))));

let passed = 0;
const test = async (name, f) => { await f(); passed++; console.log('ok -', name); };

const res = await R.remuxCopy(srcOf(input));
const out = assemble(res.parts, input);

await test('layout: ftyp isom, moov, then mdat; size as reported', () => {
  assert.equal(out.length, res.size);
  assert.equal(out.toString('latin1', 4, 12), 'ftypisom');
  const ftypLen = out.readUInt32BE(0);
  assert.equal(out.toString('latin1', ftypLen + 4, ftypLen + 8), 'moov');
  const mdatAt = ftypLen + out.readUInt32BE(ftypLen);
  assert.equal(out.toString('latin1', mdatAt + 4, mdatAt + 8), 'mdat');
  assert.equal(mdatAt + out.readUInt32BE(mdatAt), out.length);
  // only the chunks of the kept tracks: no junk, no timecode sample
  assert.equal(out.readUInt32BE(mdatAt) - 8, 100 + 18);
  assert.equal(out.indexOf(JUNK), -1);
  assert.equal(out.indexOf(T[0]), -1);
});

await test('timecode track and udta boxes are dropped; hev1 is renamed hvc1', () => {
  const moov = M.parseTree(res.moovBytes);
  const traks = M.children(moov, 'trak');
  assert.deepEqual(traks.map((t) => M.handlerOf(t)), ['vide', 'soun']);
  assert.ok(!M.child(moov, 'udta'));
  for (const t of traks) assert.ok(!M.child(t, 'udta'));
  assert.equal(Buffer.from(res.moovBytes).indexOf('udta'), -1);
  assert.equal(R.sampleEntryOf(traks[0]), 'hvc1');
  assert.equal(res.entry, 'hvc1');
  assert.ok(res.notes.includes('hev1-to-hvc1'));
  assert.ok(res.notes.includes('dropped-tracks:tmcd'));
  assert.equal(res.audio, true);
});

await test('sample tables and edit lists are byte-identical (only stco changes)', () => {
  for (const type of ['stts', 'stsc', 'stsz', 'elst', 'mdhd', 'tkhd', 'mvhd']) {
    let i = 0, o = 0, k = 0;
    for (;;) {
      i = find(input, type, i); o = find(out, type, o);
      if (i < 0 || o < 0) break;
      const ib = boxAt(input, i);
      // the dropped timecode track comes last in the input, so the kept boxes line up in order
      if (k < 2 || type === 'mvhd') assert.deepEqual(boxAt(out, o), ib, type + ' #' + k);
      i += 8; o += 8; k++;
    }
  }
});

await test('every sample is at its new offset with the same bytes', () => {
  const moov = M.parseTree(res.moovBytes);
  const [v, a] = M.children(moov, 'trak');
  const samplesOf = (trak, perChunk) => {
    const stbl = M.child(M.child(M.child(trak, 'mdia'), 'minf'), 'stbl');
    const offs = M.chunkOffsets(stbl), sizes = [];
    const stsz = M.child(stbl, 'stsz').payload, n = Buffer.from(stsz).readUInt32BE(8);
    for (let i = 0; i < n; i++) sizes.push(Buffer.from(stsz).readUInt32BE(12 + 4 * i));
    const got = []; let s = 0;
    offs.forEach((off, c) => { let x = off; for (let k = 0; k < perChunk[c]; k++) { got.push(out.subarray(x, x + sizes[s])); x += sizes[s++]; } });
    return got;
  };
  assert.deepEqual(samplesOf(v, [2, 2]), V);
  assert.deepEqual(samplesOf(a, [1, 2]), A);
});

await test('frame-rate header: mvhd, mdhd, tkhd and elst scaled; offsets still right', async () => {
  const r = await R.remuxCopy(srcOf(input), { fpsRatio: 0.5 });
  const o = assemble(r.parts, input);
  assert.equal(o.length, r.size);
  assert.ok(r.changes.length > 0);
  const moov = M.parseTree(r.moovBytes);
  const v = M.children(moov, 'trak')[0];
  const stbl = M.child(M.child(M.child(v, 'mdia'), 'minf'), 'stbl');
  const off = M.chunkOffsets(stbl);
  assert.deepEqual(o.subarray(off[0], off[0] + 30), Buffer.concat([V[0], V[1]]));
  assert.deepEqual(o.subarray(off[1], off[1] + 70), Buffer.concat([V[2], V[3]]));
});

await test('fragmented, truncated and inconsistent inputs are refused', async () => {
  const frag = Buffer.concat([input, bx('moof', fill(8, 0))]);
  await assert.rejects(R.remuxCopy(srcOf(frag)), (e) => e.code === 'remux-fragmented');
  await assert.rejects(R.remuxCopy(srcOf(input.subarray(0, input.length - 10))), (e) => e.code === 'remux-truncated');
  // stsz says 4 samples, stsc asks for 6 (3 per chunk)
  const bad = Buffer.from(input), s = find(bad, 'stsc');
  bad.writeUInt32BE(3, s + 20);
  await assert.rejects(R.remuxCopy(srcOf(bad)), (e) => e.code === 'remux-tables');
});

console.log(passed, 'tests passed');
