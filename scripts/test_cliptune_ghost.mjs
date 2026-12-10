// Tests for site/cliptune/ghost.js, the JavaScript port of tiktok-quality (MIT, Bastien GIMBERT).
// The first eight are its tests/test_mp4.py, checked against the port. Then a whole small MP4 built here
// goes through ghostFrames() and every step of the transformation is checked in the output.
// The last one, when given a file, compares the port's output byte for byte with the original Python's:
//   node scripts/test_cliptune_ghost.mjs [input.mp4 python-output.mp4 comment multiplier]
// The bytes match only for inputs inside the original's assumptions: a constant frame rate (one stts
// entry), a 1000 movie timescale, and an avcC without the High profile bytes (the Python appends them
// even when they are already there, the port does not). ffmpeg writes those bytes, so strip them from a
// test file first (four bytes at the end of avcC, and the sizes of the boxes around it).
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const src = readFileSync(new URL('../site/cliptune/ghost.js', import.meta.url), 'utf8');
const G = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));

const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const u32at = (b, o) => new DataView(b.buffer, b.byteOffset).getUint32(o);
const includes = (hay, needle) => Buffer.from(hay).includes(Buffer.from(needle));

let passed = 0;
const test = async (name, f) => { await f(); passed++; console.log('ok -', name); };

// tests/test_mp4.py
await test('build_box', () => {
  const box = G.buildBox('test', Uint8Array.of(1, 2, 3));
  assert.equal(box.length, 11);
  assert.equal(u32at(box, 0), 11);
  assert.deepEqual(box.subarray(4, 8), ascii('test'));
  assert.deepEqual(box.subarray(8), Uint8Array.of(1, 2, 3));
});
await test('build_ftyp', () => {
  const ftyp = G.buildFtyp();
  assert.equal(ftyp.length, 32);
  assert.deepEqual(ftyp.subarray(8, 12), ascii('isom'));
});
await test('build_stts', () => {
  const stts = G.buildStts([[1494, 1500], [13446, 1500]]);
  assert.equal(stts.length, 32); // header(8) + version/flags(4) + count(4) + 2*8
  assert.equal(u32at(stts, 0), 32);
});
await test('build_stco', () => {
  assert.equal(G.buildStco([100, 200, 300]).length, 28); // header(8) + version/flags(4) + count(4) + 3*4
});
await test('build_udta_comment', () => {
  const udta = G.buildUdtaComment('TestTag123');
  assert.ok(includes(udta, ascii('TestTag123')));
  assert.ok(includes(udta, Uint8Array.of(0xa9, 0x63, 0x6d, 0x74)));
});
await test('find_box', () => {
  const box1 = G.buildBox('aaaa', new Uint8Array(4));
  const box2 = G.buildBox('bbbb', new Uint8Array(8).fill(1));
  const data = Uint8Array.from([...box1, ...box2]);
  const [pos, size] = G.findBox(data, 'bbbb');
  assert.equal(pos, box1.length);
  assert.equal(size, box2.length);
});
await test('parse_stts', () => {
  const entries = [[1494, 1500], [13446, 1500]];
  assert.deepEqual(G.parseStts(G.buildStts(entries), 0), entries);
});
await test('parse_stsz', () => {
  const sizes = [519, 145, 67, 67, 190];
  assert.deepEqual(G.parseStsz(G.buildStsz(sizes), 0), sizes);
});

// The filler NAL and defaults named in the original's README.
await test('padding NAL and default multiplier', () => {
  assert.deepEqual(G.PADDING_NAL, Uint8Array.of(0, 0, 0, 4, 0, 0, 0, 0));
  assert.equal(G.DEFAULT_MULTIPLIER, 10);
});

// A whole file: ftyp, mdat, moov with a variable frame rate H.264 track (SEI + IDR first sample) and an
// AAC-like audio track with a priming edit, interleaved in four chunks.
const U = (...v) => { const b = Buffer.alloc(4 * v.length); v.forEach((x, i) => b.writeUInt32BE(x, 4 * i)); return b; };
const bx = (type, ...parts) => { const body = Buffer.concat(parts.map((x) => Buffer.from(x))); return Buffer.concat([U(8 + body.length), Buffer.from(type, 'latin1'), body]); };
const fb = (type, ...parts) => bx(type, Buffer.alloc(4), ...parts);
const nal = (type, len) => Buffer.concat([U(len), Buffer.from([type, ...new Array(len - 1).fill(0xab + type)])]);
function buildFixture() {
  const v0 = Buffer.concat([nal(6, 5), nal(5, 6)]), v1 = nal(1, 4), v2 = Buffer.concat([nal(1, 7)]);
  const a = [Buffer.alloc(10, 1), Buffer.alloc(10, 2), Buffer.alloc(10, 3)];
  const ftyp = bx('ftyp', 'mp42', U(0), 'mp42isom');
  const chunks = [Buffer.concat([v0, v1]), Buffer.concat([a[0], a[1]]), v2, a[2]];
  const mdat = bx('mdat', Buffer.concat(chunks));
  const base = ftyp.length + 8;
  const off = []; let o = base; for (const c of chunks) { off.push(o); o += c.length; }
  const avcC = bx('avcC', Buffer.from([1, 100, 0, 40, 0xff, 0xe1, 0, 4, 0x67, 0x64, 0, 40, 1, 0, 3, 0x68, 0xee, 0x3c]));
  const avc1 = bx('avc1', Buffer.alloc(6), Buffer.from([0, 1]), Buffer.alloc(16), Buffer.from([0, 64, 0, 36]), U(0x480000, 0x480000, 0), Buffer.from([0, 1]), Buffer.alloc(32), Buffer.from([0, 24, 0xff, 0xff]), avcC, bx('btrt', U(0, 9000, 8000)));
  const vstbl = bx('stbl', fb('stsd', U(1), avc1), fb('stts', U(2, 2, 1, 1, 2)), fb('stss', U(1, 1)), fb('stsc', U(2, 1, 2, 1, 2, 1, 1)), fb('stsz', U(0, 3, v0.length, v1.length, v2.length)), fb('stco', U(2, off[0], off[2])));
  const tkhd = (id) => fb('tkhd', U(0, 0, id, 0, 100), Buffer.alloc(60));
  const mdhd = (ts, d) => fb('mdhd', U(0, 0, ts, d), Buffer.from([0x15, 0xc7, 0, 0])); // language 'eng'
  const dinf = bx('dinf', fb('dref', U(1), fb('url ', Buffer.alloc(0)).fill(1, 11, 12)));
  const vtrak = bx('trak', tkhd(1), bx('mdia', mdhd(30, 4), fb('hdlr', U(0), 'vide', Buffer.alloc(12), 'Video\0'), bx('minf', fb('vmhd', Buffer.alloc(8)), dinf, vstbl)));
  const esds = fb('esds', Buffer.from([3, 25, 0, 2, 0, 4, 17, 0x40, 0x15, 0, 0, 0]), U(2000, 2000), Buffer.from([5, 2, 0x11, 0x90, 6, 1, 2]));
  const mp4a = bx('mp4a', Buffer.alloc(6), Buffer.from([0, 1]), Buffer.alloc(8), Buffer.from([0, 2, 0, 16, 0, 0, 0, 0]), U(1000 << 16), esds);
  const astbl = bx('stbl', fb('stsd', U(1), mp4a), fb('stts', U(1, 3, 40)), fb('stsc', U(2, 1, 2, 1, 2, 1, 1)), fb('stsz', U(0, 3, 10, 10, 10)), fb('stco', U(2, off[1], off[3])));
  const atrak = bx('trak', tkhd(2), bx('edts', fb('elst', U(1, 100, 5), Buffer.from([0, 1, 0, 0]))), bx('mdia', mdhd(1000, 120), fb('hdlr', U(0), 'soun', Buffer.alloc(12), 'Audio\0'), bx('minf', fb('smhd', Buffer.alloc(4)), dinf, astbl)));
  const moov = bx('moov', fb('mvhd', U(0, 0, 1000, 100), Buffer.alloc(80)), vtrak, atrak);
  return { file: Buffer.concat([ftyp, mdat, moov]), v: [v0, v1, v2], a };
}
const find = (buf, type, from = 0) => { const i = buf.indexOf(Buffer.from(type, 'latin1'), from); return i < 0 ? -1 : i - 4; };
const sttsOf = (b, at) => { const n = b.readUInt32BE(at + 12), out = []; for (let i = 0; i < n; i++) out.push([b.readUInt32BE(at + 16 + 8 * i), b.readUInt32BE(at + 20 + 8 * i)]); return out; };
const listOf = (b, at, skip, w = 4) => { const n = b.readUInt32BE(at + 12 + skip), out = []; for (let i = 0; i < n; i++) out.push(b.readUInt32BE(at + 16 + skip + w * i)); return out; };

await test('end to end: ghostFrames() on a small variable frame rate file', async () => {
  const fx = buildFixture();
  const { parts, size, stats } = await G.ghostFrames(G.bytesSource(new Uint8Array(fx.file)), { multiplier: 10 });
  const out = Buffer.concat(parts.map((p) => (p instanceof Uint8Array ? Buffer.from(p) : fx.file.subarray(p.from, p.to))));
  assert.equal(out.length, size);
  // 1, 2: isom brand, then free, moov, mdat
  assert.equal(out.toString('latin1', 4, 12), 'ftypisom');
  assert.equal(out.toString('latin1', 36, 40), 'free');
  assert.equal(out.toString('latin1', 44, 48), 'moov');
  const moovEnd = 40 + out.readUInt32BE(40);
  assert.equal(out.toString('latin1', moovEnd + 4, moovEnd + 8), 'mdat');
  assert.equal(moovEnd + out.readUInt32BE(moovEnd), out.length);
  const moov = out.subarray(0, moovEnd);
  // 5: real frames keep their own durations (1, 1, 2); 27 ghost frames at the first duration
  const vstts = find(moov, 'stts');
  assert.deepEqual(sttsOf(moov, vstts), [[2, 1], [1, 2], [27, 1]]);
  // 6: sizes: first sample without its SEI, then the others, then 27 x 8
  const sizes = listOf(moov, find(moov, 'stsz'), 4);
  assert.equal(sizes.length, 30);
  assert.deepEqual(sizes.slice(0, 3), [10, fx.v[1].length, fx.v[2].length]);
  assert.ok(sizes.slice(3).every((x) => x === 8));
  // 7: one more stsc entry for the padding chunks
  const stsc = find(moov, 'stsc');
  assert.equal(moov.readUInt32BE(stsc + 12), 3);
  assert.deepEqual([moov.readUInt32BE(stsc + 40), moov.readUInt32BE(stsc + 44)], [3, 1]);
  // 8, 9: ghost chunks all point at the 8-byte filler at the end of mdat
  const vco = listOf(moov, find(moov, 'stco'), 0);
  assert.equal(vco.length, 29);
  assert.ok(vco.slice(2).every((x) => x === out.length - 8));
  assert.deepEqual([...out.subarray(out.length - 8)], [0, 0, 0, 4, 0, 0, 0, 0]);
  // 3: the first sample is the IDR alone; the real samples are where stco says
  assert.deepEqual(out.subarray(vco[0], vco[0] + 10), nal(5, 6));
  assert.deepEqual(out.subarray(vco[0] + 10, vco[0] + 10 + fx.v[1].length), fx.v[1]);
  assert.deepEqual(out.subarray(vco[1], vco[1] + fx.v[2].length), fx.v[2]);
  assert.equal(stats.sei_removed, 9);
  // 4: avcC gets the High profile bytes
  const avcC = find(moov, 'avcC');
  assert.deepEqual([...moov.subarray(avcC + moov.readUInt32BE(avcC) - 4, avcC + moov.readUInt32BE(avcC))], [0xfd, 0xf8, 0xf8, 0x00]);
  // audio: same bytes at the new offsets, handler, und, last sample trimmed to the edit (100 + 5 - 80 = 25)
  const atrak = find(moov, 'trak', find(moov, 'trak') + 8);
  const aco = listOf(moov, find(moov, 'stco', atrak), 0);
  assert.deepEqual(out.subarray(aco[0], aco[0] + 20), Buffer.concat([fx.a[0], fx.a[1]]));
  assert.deepEqual(out.subarray(aco[1], aco[1] + 10), fx.a[2]);
  assert.deepEqual(sttsOf(moov, find(moov, 'stts', atrak)), [[2, 40], [1, 25]]);
  assert.ok(moov.includes(Buffer.from('SoundHandler\0')));
  const amdhd = find(moov, 'mdhd', atrak);
  assert.equal(moov.readUInt16BE(amdhd + 28), 0x55c4);
  assert.equal(moov.readUInt32BE(amdhd + 24), 100);
  // 13: audio bitrate in esds: 30 bytes over 105 ms
  const esds = find(moov, 'esds', atrak);
  assert.equal(moov.readUInt32BE(esds + 8 + 4 + 12 + 4), Math.floor(30 * 8 * 1000 / 105)); // avgBitrate (maxBitrate had the same value, so it changes too, as in the original)
  // 12: comment
  assert.ok(moov.includes(Buffer.from('ClipTune')));
  assert.deepEqual([stats.original_frames, stats.declared_frames, stats.ghost_frames], [3, 30, 27]);
});

await test('broken inputs are refused with a clear code', async () => {
  const fx = buildFixture();
  await assert.rejects(G.ghostFrames(G.bytesSource(new Uint8Array(fx.file.subarray(0, fx.file.length - 10)))), /ghost-truncated/);
  const noMvhd = Buffer.from(fx.file); const m = find(noMvhd, 'mvhd'); noMvhd.write('xxxx', m + 4, 'latin1');
  await assert.rejects(G.ghostFrames(G.bytesSource(new Uint8Array(noMvhd))), /ghost-no-tables/);
  const emptyEdit = Buffer.from(fx.file); const e = find(emptyEdit, 'elst'); emptyEdit.writeInt32BE(-1, e + 20);
  const r = await G.ghostFrames(G.bytesSource(new Uint8Array(emptyEdit)));
  assert.ok(r.size > 0); // an empty first edit: the audio timing is left as it was
});

// Byte-for-byte against the Python on a real file, when one is given.
const [inPath, pyPath, comment, mult] = process.argv.slice(2);
if (inPath) {
  await test('same bytes as the Python on ' + inPath, async () => {
    const input = readFileSync(inPath);
    const want = readFileSync(pyPath);
    const { parts, size, stats } = await G.ghostFrames(G.bytesSource(new Uint8Array(input.buffer, input.byteOffset, input.length)), { multiplier: Number(mult || 10), comment: comment || 'ClipTune' });
    const got = Buffer.concat(parts.map((p) => (p instanceof Uint8Array ? Buffer.from(p) : input.subarray(p.from, p.to))));
    assert.equal(got.length, size);
    console.log('   ', JSON.stringify(stats));
    if (!got.equals(want)) {
      let i = 0; while (i < got.length && got[i] === want[i]) i++;
      assert.fail('differs at byte ' + i + ' (lengths ' + got.length + ' / ' + want.length + ')');
    }
  });
}
console.log(passed + ' passed');
