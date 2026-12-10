// The picture work, on the GPU (WebGL 2), one frame at a time:
//   1. read the decoded frame, turn it upright, and bring HDR (PQ or HLG, BT.2020) down to SDR BT.709;
//   2. resize to the output size with a Lanczos-3 filter in two passes (wide enough to average every
//      source pixel when shrinking, so 4K and 2K come down without aliasing);
//   3. optional light sharpening, held back on edges that are already strong so it does not halo;
//   4. convert to 8-bit 4:2:0 BT.709 limited range (Y'CbCr) and read it back as one I420 buffer.
// The tone curve is the EETF of ITU-R BT.2390, with the SDR peak at the BT.2408 reference white (203 nits).

const VS = `#version 300 es
in vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp usampler2D;
out vec4 o;
`;

// Pass 1: orientation and colour. Two variants share the colour code: RGB from the browser, or Y'CbCr planes.
const COLOR = `
uniform int uTf;        // 0 SDR (BT.1886), 1 PQ, 2 HLG
uniform int u2020;      // 1: BT.2020 primaries, convert to BT.709
uniform float uPeak;    // source peak in nits (PQ, HLG)
const float m1 = 0.1593017578125, m2 = 78.84375, c1 = 0.8359375, c2 = 18.8515625, c3 = 18.6875;
vec3 pqToNits(vec3 e) { vec3 p = pow(max(e, 0.0), vec3(1.0 / m2)); return 10000.0 * pow(max(p - c1, 0.0) / (c2 - c3 * p), vec3(1.0 / m1)); }
float nitsToPq(float n) { float y = pow(max(n, 0.0) / 10000.0, m1); return pow((c1 + c2 * y) / (1.0 + c3 * y), m2); }
float pqToNits1(float e) { float p = pow(max(e, 0.0), 1.0 / m2); return 10000.0 * pow(max(p - c1, 0.0) / (c2 - c3 * p), 1.0 / m1); }
vec3 hlgToNits(vec3 e) {
  const float a = 0.17883277, b = 0.28466892, c = 0.55991073;
  vec3 lo = e * e / 3.0, hi = (exp((e - c) / a) + b) / 12.0;
  vec3 s = mix(lo, hi, step(vec3(0.5), e));                    // scene light, 0..1
  float ys = dot(s, vec3(0.2627, 0.6780, 0.0593));
  return uPeak * pow(max(ys, 1e-6), 0.2) * s;                    // HLG OOTF, system gamma 1.2
}
// BT.2390 EETF: source [0, uPeak] nits onto [0, 203] nits, linear below the knee.
float eetf(float nits) {
  float src = nitsToPq(uPeak), e1 = nitsToPq(nits) / src, maxL = nitsToPq(203.0) / src;
  if (maxL >= 1.0) return nits;
  float ks = 1.5 * maxL - 0.5, e2 = e1;
  if (e1 > ks) {
    float t = (e1 - ks) / (1.0 - ks), t2 = t * t, t3 = t2 * t;
    e2 = (2.0 * t3 - 3.0 * t2 + 1.0) * ks + (t3 - 2.0 * t2 + t) * (1.0 - ks) + (-2.0 * t3 + 3.0 * t2) * maxL;
  }
  return pqToNits1(min(e2, 1.0) * src);
}
vec3 toSdr(vec3 rgb) {   // gamma-coded R'G'B' of the source -> gamma-coded BT.709 R'G'B'
  vec3 lin;
  if (uTf == 0) {
    lin = pow(clamp(rgb, 0.0, 1.0), vec3(2.4));
  } else {
    vec3 n = uTf == 1 ? pqToNits(rgb) : hlgToNits(clamp(rgb, 0.0, 1.0));
    float m = max(max(n.r, n.g), n.b);
    lin = m > 0.0 ? n * (eetf(m) / m) / 203.0 : vec3(0.0);   // max-RGB keeps the hue of highlights
  }
  if (u2020 == 1) lin = mat3(1.6605, -0.1246, -0.0182, -0.5876, 1.1329, -0.1006, -0.0728, -0.0083, 1.1187) * lin;
  return pow(clamp(lin, 0.0, 1.0), vec3(1.0 / 2.4));         // BT.1886 display, so the SDR file looks the same
}
uniform ivec2 uRaw;      // raw frame size (before rotation)
uniform int uRot;        // clockwise rotation 0, 90, 180, 270
uniform int uFlip;
ivec2 rawCoord() {
  ivec2 d = ivec2(gl_FragCoord.xy);
  ivec2 ds = (uRot == 90 || uRot == 270) ? uRaw.yx : uRaw;
  if (uFlip == 1) d.x = ds.x - 1 - d.x;
  if (uRot == 90) return ivec2(d.y, uRaw.y - 1 - d.x);
  if (uRot == 180) return ivec2(uRaw.x - 1 - d.x, uRaw.y - 1 - d.y);
  if (uRot == 270) return ivec2(uRaw.x - 1 - d.y, d.x);
  return d;
}
`;

const FS_RGB = HEAD + COLOR + `
uniform sampler2D uSrc;
void main() { vec3 c = texelFetch(uSrc, rawCoord(), 0).rgb; o = vec4(uTf == 0 && u2020 == 0 ? c : toSdr(c), 1.0); }`;

const FS_YUV = HEAD + COLOR + `
uniform usampler2D uY, uU, uV;
uniform ivec2 uCs;       // chroma plane size
uniform vec2 uCsc;       // chroma / luma size
uniform vec4 uRange;     // y offset, y scale, c offset, c scale (code values)
uniform vec2 uK;         // Kr, Kb
float chroma(usampler2D t, vec2 c) {
  vec2 f = floor(c); vec2 w = c - f; ivec2 i = ivec2(f); ivec2 mx = uCs - 1;
  float a = float(texelFetch(t, clamp(i, ivec2(0), mx), 0).r), b = float(texelFetch(t, clamp(i + ivec2(1, 0), ivec2(0), mx), 0).r);
  float cc = float(texelFetch(t, clamp(i + ivec2(0, 1), ivec2(0), mx), 0).r), d = float(texelFetch(t, clamp(i + ivec2(1, 1), ivec2(0), mx), 0).r);
  return mix(mix(a, b, w.x), mix(cc, d, w.x), w.y);
}
void main() {
  ivec2 r = rawCoord();
  // 4:2:0 chroma sits with the even luma columns, and halfway between two luma rows.
  vec2 c = vec2(float(r.x) * uCsc.x, (float(r.y) + 0.5) * uCsc.y - 0.5);
  float y = (float(texelFetch(uY, r, 0).r) - uRange.x) / uRange.y;
  float cb = (chroma(uU, c) - uRange.z) / uRange.w, cr = (chroma(uV, c) - uRange.z) / uRange.w;
  float kr = uK.x, kb = uK.y, kg = 1.0 - kr - kb;
  vec3 rgb = vec3(y + 2.0 * (1.0 - kr) * cr, 0.0, y + 2.0 * (1.0 - kb) * cb);
  rgb.g = (y - kr * rgb.r - kb * rgb.b) / kg;
  o = vec4(toSdr(rgb), 1.0);
}`;

// Pass 2: Lanczos-3 along one axis. When shrinking, the kernel is stretched by the scale (area-correct).
const FS_RESIZE = HEAD + `
uniform sampler2D uSrc; uniform ivec2 uSrcSize; uniform int uAxis; uniform float uScale;
const float PI = 3.14159265358979;
float lz(float x) { x = abs(x); if (x < 1e-5) return 1.0; if (x >= 3.0) return 0.0; float p = PI * x; return 3.0 * sin(p) * sin(p / 3.0) / (p * p); }
void main() {
  ivec2 d = ivec2(gl_FragCoord.xy);
  float c = (float(uAxis == 0 ? d.x : d.y) + 0.5) * uScale - 0.5;
  float fs = max(uScale, 1.0), sup = 3.0 * fs;
  int i0 = int(floor(c - sup)) + 1, i1 = int(floor(c + sup)), last = (uAxis == 0 ? uSrcSize.x : uSrcSize.y) - 1;
  vec3 sum = vec3(0.0); float ws = 0.0;
  for (int i = i0; i <= i1; i++) {
    float w = lz((float(i) - c) / fs);
    int k = clamp(i, 0, last);
    sum += w * texelFetch(uSrc, uAxis == 0 ? ivec2(k, d.y) : ivec2(d.x, k), 0).rgb; ws += w;
  }
  o = vec4(clamp(sum / ws, 0.0, 1.0), 1.0);
}`;

// Pass 3: light sharpening (an unsharp mask that backs off on strong edges and is kept inside the
// local minimum and maximum, so edges get crisper without bright or dark outlines).
const FS_SHARPEN = HEAD + `
uniform sampler2D uSrc; uniform ivec2 uSize; uniform float uAmount;
vec3 px(ivec2 p) { return texelFetch(uSrc, clamp(p, ivec2(0), uSize - 1), 0).rgb; }
void main() {
  ivec2 d = ivec2(gl_FragCoord.xy);
  vec3 c = px(d), n = px(d + ivec2(0, -1)), s = px(d + ivec2(0, 1)), e = px(d + ivec2(1, 0)), w = px(d + ivec2(-1, 0));
  vec3 ne = px(d + ivec2(1, -1)), nw = px(d + ivec2(-1, -1)), se = px(d + ivec2(1, 1)), sw = px(d + ivec2(-1, 1));
  vec3 blur = (4.0 * c + 2.0 * (n + s + e + w) + ne + nw + se + sw) / 16.0;
  vec3 mn = min(c, min(min(n, s), min(e, w))), mx = max(c, max(max(n, s), max(e, w)));
  vec3 rg = mx - mn; float range = max(rg.r, max(rg.g, rg.b));
  float k = uAmount * (1.0 - 0.6 * smoothstep(0.15, 0.5, range));
  o = vec4(clamp(c + k * (c - blur), mn, mx), 1.0);
}`;

// Pass 4: R'G'B' -> 8-bit Y'CbCr BT.709 limited range, written straight in I420 byte order:
// the target is (W/2) x ceil(3H/4) RGBA pixels, four bytes each, which read back is the I420 buffer.
const FS_PACK = HEAD + `
uniform sampler2D uSrc; uniform ivec2 uSize; uniform int uFbW;
vec3 px(int x, int y) { return texelFetch(uSrc, ivec2(clamp(x, 0, uSize.x - 1), clamp(y, 0, uSize.y - 1)), 0).rgb; }
const vec3 K = vec3(0.2126, 0.7152, 0.0722);
float byteAt(int i) {
  int W = uSize.x, H = uSize.y, ysz = W * H, cw = W / 2, csz = cw * (H / 2);
  if (i < ysz) return 16.0 + 219.0 * dot(px(i % W, i / W), K);
  int j = i - ysz; bool v = j >= csz; if (v) j -= csz;
  if (j >= csz) return 0.0;
  int cx = (j % cw) * 2, cy = (j / cw) * 2;
  // Chroma sited with the even column (H.264 default): [1 2 1] across, the two rows averaged.
  vec3 a = 0.25 * px(cx - 1, cy) + 0.5 * px(cx, cy) + 0.25 * px(cx + 1, cy);
  vec3 b = 0.25 * px(cx - 1, cy + 1) + 0.5 * px(cx, cy + 1) + 0.25 * px(cx + 1, cy + 1);
  vec3 rgb = 0.5 * (a + b); float y = dot(rgb, K);
  return 128.0 + 224.0 * (v ? (rgb.r - y) / 1.5748 : (rgb.b - y) / 1.8556);
}
void main() {
  ivec2 d = ivec2(gl_FragCoord.xy); int base = (d.y * uFbW + d.x) * 4;
  vec4 b = vec4(byteAt(base), byteAt(base + 1), byteAt(base + 2), byteAt(base + 3));
  o = floor(clamp(b, 0.0, 255.0) + 0.5) / 255.0;
}`;

export const KR_KB = { bt709: [0.2126, 0.0722], bt2020: [0.2627, 0.0593], 'bt2020-ncl': [0.2627, 0.0593], smpte170m: [0.299, 0.114], bt470bg: [0.299, 0.114], fcc: [0.3, 0.11], smpte240m: [0.212, 0.087] };
const PLANAR_HIGH = { I420P10: [10, 2, 2], I420P12: [12, 2, 2], I422P10: [10, 2, 1], I422P12: [12, 2, 1], I444P10: [10, 1, 1], I444P12: [12, 1, 1] };

export function glSupport() {
  try {
    const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    return !!c.getContext('webgl2');
  } catch (e) { return false; }
}

export class Processor {
  /** outW, outH: output size; sharpen: 0 (off) to 1; peak: assumed peak of PQ sources in nits. */
  constructor({ outW, outH, sharpen = 0.6, peak = 1000 }) {
    if (outW % 2 || outH % 2) throw new Error('Output size must be even');
    this.W = outW; this.H = outH; this.sharpen = sharpen; this.peak = peak;
    this.canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    const gl = this.gl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL 2 is not available');
    this.float = !!gl.getExtension('EXT_color_buffer_float');
    this.prog = { rgb: this.program(FS_RGB), yuv: this.program(FS_YUV), resize: this.program(FS_RESIZE), sharpen: this.program(FS_SHARPEN), pack: this.program(FS_PACK) };
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.fbW = outW / 2; this.fbH = Math.ceil(outH * 3 / 4);
    this.out = new Uint8Array(this.fbW * this.fbH * 4);
    this.targets = {};
    this.src = { rgb: this.texture(), y: this.texture(true), u: this.texture(true), v: this.texture(true) };
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
    this.lastPath = null;
  }

  program(fs) {
    const gl = this.gl;
    const sh = (type, text) => {
      const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('Shader: ' + gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, 'p'); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Program: ' + gl.getProgramInfoLog(p));
    const loc = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const u = gl.getActiveUniform(p, i); loc[u.name] = gl.getUniformLocation(p, u.name); }
    return { p, loc };
  }

  texture() {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  // A render target, kept between frames while its size stays the same.
  target(name, w, h, rgba8 = false) {
    const gl = this.gl;
    let t = this.targets[name];
    if (t && t.w === w && t.h === h) return t;
    if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
    const tex = this.texture();
    const fmt = rgba8 || !this.float ? gl.RGBA8 : gl.RGBA16F;
    gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, w, h);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Framebuffer incomplete');
    return (this.targets[name] = { tex, fb, w, h });
  }

  draw(prog, target, uniforms, textures) {
    const gl = this.gl;
    gl.useProgram(prog.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fb);
    gl.viewport(0, 0, target.w, target.h);
    let unit = 0;
    for (const [name, tex] of Object.entries(textures)) {
      gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(prog.loc[name], unit++);
    }
    for (const [name, v] of Object.entries(uniforms)) {
      const l = prog.loc[name];
      if (l === undefined || l === null) continue;
      const [kind, ...vals] = v;
      gl['uniform' + kind](l, ...vals);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /**
   * One decoded Mediabunny VideoSample in, one I420 BT.709 buffer (W x H x 1.5 bytes, the start of
   * this.out) out. The colour space comes from the sample, with track-level fallbacks in hint.
   */
  async process(sample, hint = {}) {
    const gl = this.gl;
    const cs = sample.colorSpace || {};
    const transfer = cs.transfer || hint.transfer || 'bt709';
    const primaries = cs.primaries || hint.primaries || 'bt709';
    const tf = transfer === 'pq' ? 1 : transfer === 'hlg' ? 2 : 0;
    const is2020 = primaries === 'bt2020' ? 1 : 0;
    const rot = ((sample.rotation % 360) + 360) % 360;
    const color = { uTf: ['1i', tf], u2020: ['1i', is2020], uPeak: ['1f', tf === 2 ? 1000 : this.peak], uRot: ['1i', rot], uFlip: ['1i', sample.flip ? 1 : 0] };
    const planar = PLANAR_HIGH[sample.format];
    let raw;
    if (planar && !hint.forceBrowser) {
      // 10/12-bit planes: our own Y'CbCr conversion, so HDR is read exactly (no browser tone mapping).
      const [bits, sx, sy] = planar;
      const vr = sample.visibleRect || { width: sample.codedWidth, height: sample.codedHeight };
      const w = vr.width, h = vr.height, cw = Math.ceil(w / sx), ch = Math.ceil(h / sy);
      const size = sample.allocationSize();
      if (!this.planeBuf || this.planeBuf.byteLength < size) this.planeBuf = new ArrayBuffer(size);
      const layout = await sample.copyTo(this.planeBuf);
      const u16 = new Uint16Array(this.planeBuf);
      const up = (tex, pl, pw, ph) => {
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_ROW_LENGTH, pl.stride / 2);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16UI, pw, ph, 0, gl.RED_INTEGER, gl.UNSIGNED_SHORT, u16, pl.offset / 2);
      };
      up(this.src.y, layout[0], w, h); up(this.src.u, layout[1], cw, ch); up(this.src.v, layout[2], cw, ch);
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
      const s = 1 << (bits - 8), full = cs.fullRange === true;
      const range = full ? [0, (1 << bits) - 1, 1 << (bits - 1), (1 << bits) - 1] : [16 * s, 219 * s, 128 * s, 224 * s];
      const k = KR_KB[cs.matrix || hint.matrix || (is2020 ? 'bt2020-ncl' : 'bt709')] || KR_KB.bt709;
      raw = [w, h];
      const t0 = this.target('t0', rot % 180 ? h : w, rot % 180 ? w : h);
      this.draw(this.prog.yuv, t0, { ...color, uRaw: ['2i', w, h], uCs: ['2i', cw, ch], uCsc: ['2f', 1 / sx, 1 / sy], uRange: ['4f', ...range], uK: ['2f', k[0], k[1]] }, { uY: this.src.y, uU: this.src.u, uV: this.src.v });
      this.lastPath = 'planes-' + bits + 'bit';
    } else {
      // 8-bit (or a frame the browser keeps on the GPU): the browser converts Y'CbCr to RGB for us, and
      // with it the colour: texImage2D(VideoFrame) gives RGB already in the page's sRGB / BT.709 space,
      // tone mapped by the browser if the frame was HDR. So it is treated as SDR BT.709 from here on
      // (no PQ / HLG curve and no BT.2020 matrix a second time).
      const frame = sample.toVideoFrame();
      try {
        raw = [frame.displayWidth, frame.displayHeight];
        gl.bindTexture(gl.TEXTURE_2D, this.src.rgb);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, frame);
      } finally { frame.close(); }
      const t0 = this.target('t0', rot % 180 ? raw[1] : raw[0], rot % 180 ? raw[0] : raw[1]);
      this.draw(this.prog.rgb, t0, { ...color, uTf: ['1i', 0], u2020: ['1i', 0], uRaw: ['2i', raw[0], raw[1]] }, { uSrc: this.src.rgb });
      this.lastPath = tf || is2020 ? 'browser-hdr' : 'browser'; // browser-hdr: the browser did the HDR to SDR
    }
    const t0 = this.targets.t0;
    const W = this.W, H = this.H;
    const t1 = this.target('t1', W, t0.h);
    this.draw(this.prog.resize, t1, { uSrcSize: ['2i', t0.w, t0.h], uAxis: ['1i', 0], uScale: ['1f', t0.w / W] }, { uSrc: t0.tex });
    const t2 = this.target('t2', W, H);
    this.draw(this.prog.resize, t2, { uSrcSize: ['2i', W, t0.h], uAxis: ['1i', 1], uScale: ['1f', t0.h / H] }, { uSrc: t1.tex });
    let last = t2;
    if (this.sharpen > 0) {
      const t3 = this.target('t3', W, H);
      this.draw(this.prog.sharpen, t3, { uSize: ['2i', W, H], uAmount: ['1f', this.sharpen] }, { uSrc: t2.tex });
      last = t3;
    }
    const pk = this.target('pack', this.fbW, this.fbH, true);
    this.draw(this.prog.pack, pk, { uSize: ['2i', W, H], uFbW: ['1i', this.fbW] }, { uSrc: last.tex });
    gl.readPixels(0, 0, this.fbW, this.fbH, gl.RGBA, gl.UNSIGNED_BYTE, this.out);
    return this.out.subarray(0, W * H * 3 / 2);
  }

  destroy() {
    const ext = this.gl.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
  }
}
