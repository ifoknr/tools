// Tests for site/cliptune/mp4.js (fast start and the frame-rate header), with boxes built here.
// Run: node scripts/test_cliptune_mp4.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

// The site's scripts are browser modules without a package.json, so load it as a module from text.
const src = readFileSync(new URL('../site/cliptune/mp4.js', import.meta.url), 'utf8');
const M = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));

const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u64 = (n) => [...u32(Math.floor(n / 2 ** 32)), ...u32(n % 2 ** 32)];
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const box = (type, ...parts) => { const body = parts.flat(); return [...u32(8 + body.length), ...ascii(type), ...body]; };
const full = (type, version, ...parts) => box(type, [version, 0, 0, 0], ...parts);
// mvhd / mdhd: version 0 has 32-bit times and duration, version 1 has 64-bit ones.
const header = (type, version, timescale, duration, extra) => version === 1
  ? full(type, 1, u64(0), u64(0), u32(timescale), u64(duration), extra)
  : full(type, 0, u32(0), u32(0), u32(timescale), u32(duration), extra);
const mvhd = (v, ts, d) => header('mvhd', v, ts, d, new Array(80).fill(0));
const mdhd = (v, ts, d) => header('mdhd', v, ts, d, [0, 0, 0, 0]);
const hdlr = (h) => full('hdlr', 0, u32(0), ascii(h), new Array(12).fill(0), [0]);
const stco = (offs) => full('stco', 0, u32(offs.length), ...offs.map(u32));
const co64 = (offs) => full('co64', 0, u32(offs.length), ...offs.map(u64));
const trak = (h, mdhdBox, offsBox) => box('trak', box('tkhd', new Array(84).fill(0)), box('mdia', mdhdBox, hdlr(h), box('minf', box('stbl', box('stsd', [0, 0, 0, 0, 0, 0, 0, 0]), offsBox))));
// tkhd as written: version 0 (32-bit times, duration at payload offset 20) or 1 (64-bit, at 28).
const tkhd = (v, id, d) => v === 1
  ? full('tkhd', 1, u64(0), u64(0), u32(id), u32(0), u64(d), new Array(60).fill(0))
  : full('tkhd', 0, u32(0), u32(0), u32(id), u32(0), u32(d), new Array(60).fill(0));
// elst: version 0 entries are (u32 segment_duration, i32 media_time, rate), version 1 (u64, i64, rate).
const elst = (v, entries) => full('elst', v, u32(entries.length), ...entries.map(([d, t]) => (v === 1
  ? [...u64(d), ...(t === -1 ? [255, 255, 255, 255, 255, 255, 255, 255] : u64(t)), 0, 1, 0, 0]
  : [...u32(d), ...(t === -1 ? [255, 255, 255, 255] : u32(t)), 0, 1, 0, 0])));
const trakFull = (h, v, id, tkDur, edits, mdhdBox, offsBox) => box('trak', tkhd(v, id, tkDur), box('edts', elst(v, edits)),
  box('mdia', mdhdBox, hdlr(h), box('minf', box('stbl', box('stsd', [0, 0, 0, 0, 0, 0, 0, 0]), offsBox))));

let passed = 0;
const test = (name, f) => { f(); passed++; console.log('ok -', name); };

test('version 0: 60 fps declared as 30 keeps every header length; audio mdhd untouched', () => {
  const moov = new Uint8Array(box('moov', mvhd(0, 57600, 576000), trak('vide', mdhd(0, 60, 600), stco([48, 1000])), trak('soun', mdhd(0, 48000, 480000), stco([500]))));
  const tree = M.parseTree(moov);
  const changes = M.scaleTimescales(tree, 30 / 60);
  assert.deepEqual(changes.filter((c) => !c.box.startsWith('tkhd')).map((c) => [c.box, c.after.timescale, c.after.duration]), [['mvhd', 28800, 288000], ['mdhd (video)', 30, 300]]);
  const d = M.describeMoov(M.serializeTree(tree));
  assert.equal(d.mvhd.timescale, 28800); assert.equal(d.mvhd.duration / d.mvhd.timescale, 10);
  assert.equal(d.tracks[0].mdhd.duration / d.tracks[0].mdhd.timescale, 10);
  // the sound keeps its own timescale and duration (its packets keep their timing)
  assert.deepEqual([d.tracks[1].mdhd.timescale, d.tracks[1].mdhd.duration], [48000, 480000]);
});

test('version 1 boxes with 64-bit durations', () => {
  const big = 2 ** 33 + 6;
  const moov = new Uint8Array(box('moov', mvhd(1, 57600, big), trak('vide', mdhd(1, 60000, big), co64([2 ** 32 + 10]))));
  const tree = M.parseTree(moov);
  M.scaleTimescales(tree, 0.5);
  const d = M.describeMoov(M.serializeTree(tree));
  assert.deepEqual([d.mvhd.version, d.mvhd.timescale, d.mvhd.duration], [1, 28800, big / 2]);
  assert.deepEqual([d.tracks[0].mdhd.version, d.tracks[0].mdhd.timescale, d.tracks[0].mdhd.duration], [1, 30000, big / 2]);
});

test('other tracks (hint, text) keep their media timescale; their tkhd keeps its seconds', () => {
  const moov = new Uint8Array(box('moov', mvhd(0, 1000, 5000), trakFull('text', 0, 3, 5000, [[5000, 0]], mdhd(0, 1000, 5000), stco([1]))));
  const tree = M.parseTree(moov);
  assert.deepEqual(M.scaleTimescales(tree, 0.5).map((c) => c.box), ['mvhd', 'tkhd (text)', 'elst (text) #1']);
  const d = M.describeMoov(M.serializeTree(tree));
  assert.equal(d.tracks[0].mdhd.timescale, 1000);
  assert.equal(d.tracks[0].tkhd.seconds, 5);
  assert.equal(d.tracks[0].elst[0].seconds, 5);
});

for (const v of [0, 1]) {
  test(`version ${v} tkhd and edit lists keep every length in seconds (4 s clip, 60 -> 30 fps)`, () => {
    // An audio priming edit (media_time 1024 ticks), and a video edit list with an empty first edit.
    const moov = new Uint8Array(box('moov', mvhd(v, 57600, 230400),
      trakFull('vide', v, 1, 230400, [[576, -1], [229824, 0]], mdhd(v, 60, 240), stco([48])),
      trakFull('soun', v, 2, 230400, [[230400, 1024]], mdhd(v, 48000, 193024), stco([500]))));
    const before = M.describeMoov(moov);
    const tree = M.parseTree(moov);
    M.scaleTimescales(tree, 0.5);
    const d = M.describeMoov(M.serializeTree(tree));
    assert.equal(d.mvhd.timescale, 28800);
    assert.equal(d.mvhd.seconds, 4);
    for (const [i, t] of d.tracks.entries()) {
      assert.equal(t.tkhd.seconds, 4, t.handler + ' tkhd');
      assert.equal(t.mdhd.seconds, before.tracks[i].mdhd.seconds, t.handler + ' mdhd');
      assert.deepEqual(t.elst.map((e) => e.seconds), before.tracks[i].elst.map((e) => e.seconds), t.handler + ' elst seconds');
      assert.deepEqual(t.elst.map((e) => e.mediaTime), before.tracks[i].elst.map((e) => e.mediaTime), t.handler + ' media_time untouched');
    }
    assert.deepEqual(d.tracks[0].elst.map((e) => e.mediaTime), [-1, 0]);
    assert.equal(d.tracks[1].elst[0].mediaTime, 1024);
    assert.deepEqual(d.tracks.map((t) => t.mdhd.timescale), [30, 48000]);
  });
}

test('ratios outside (0, 1) are refused', () => {
  const tree = M.parseTree(new Uint8Array(box('moov', mvhd(0, 1000, 5000))));
  assert.throws(() => M.scaleTimescales(tree, 1));
  assert.throws(() => M.scaleTimescales(tree, 2));
});

test('fast start: moov goes in front and every chunk offset moves with mdat', () => {
  const ftyp = new Uint8Array(box('ftyp', ascii('isom'), u32(512), ascii('isomavc1')));
  const mdatStart = ftyp.length, mdatEnd = mdatStart + 16 + 100;
  const offs = [mdatStart + 16, mdatStart + 60];
  const moov = new Uint8Array(box('moov', mvhd(0, 1000, 5000), trak('vide', mdhd(0, 30, 150), stco(offs)), trak('soun', mdhd(0, 48000, 240000), co64([mdatStart + 40]))));
  const r = M.fastStart({ ftypBytes: ftyp, moovBytes: moov, mdatStart, mdatEnd });
  const shift = ftyp.length + r.moovBytes.length - mdatStart;
  const tree = M.parseTree(r.moovBytes);
  const stbls = tree.children.filter((c) => c.type === 'trak').map((t) => t.children[1].children[2].children[0]);
  assert.deepEqual(M.chunkOffsets(stbls[0]), offs.map((x) => x + shift));
  assert.deepEqual(M.chunkOffsets(stbls[1]), [mdatStart + 40 + shift]);
  assert.equal(r.moovBytes.length, moov.length);
});

test('fast start: an stco whose offsets pass 4 GiB becomes co64, and the shift counts the bigger box', () => {
  const ftyp = new Uint8Array(box('ftyp', ascii('isom'), u32(512)));
  const near = 0xffffffff - 20;
  const moov = new Uint8Array(box('moov', mvhd(0, 1000, 5000), trak('vide', mdhd(0, 30, 150), stco([ftyp.length + 16, near]))));
  const r = M.fastStart({ ftypBytes: ftyp, moovBytes: moov, mdatStart: ftyp.length, mdatEnd: near + 100 });
  const tree = M.parseTree(r.moovBytes);
  const stbl = tree.children[1].children[1].children[2].children[0];
  assert.equal(stbl.children[1].type, 'co64');
  const shift = r.moovBytes.length; // ftyp stays, mdat moves back by the whole moov
  assert.equal(r.moovBytes.length, moov.length + 8); // two entries, four bytes more each
  assert.deepEqual(M.chunkOffsets(stbl), [ftyp.length + 16 + shift, near + shift]);
});

test('broken boxes are reported, not misread', () => {
  assert.throws(() => M.parseTree(new Uint8Array([0, 0, 0, 50, ...ascii('moov')])));
  assert.throws(() => M.listBoxes(new Uint8Array([0, 0, 0, 4, ...ascii('free')])));
});

console.log(passed + ' tests passed');
