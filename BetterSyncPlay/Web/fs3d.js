/* Better SyncPlay: frame-sequential 3D ("FS3D").
   Such a film holds the two eyes one after the other: left, right, left, right, each a full picture, at twice the usual
   speed. This takes them apart again and shows them for the screen you have. Used by the party page and by Jellyfin's player. */
(() => {
'use strict';
if (window.BspStereo) return;
const RATES = [48000 / 1001, 48, 50, 60000 / 1001, 60];
const nearest = x => RATES.reduce((a, b) => Math.abs(b - x) < Math.abs(a - x) ? b : a);
const NEED = 2.5;                                   // evidence it takes to be sure which picture is the left one
const SW = 48, SH = 27;                             // size of the small copies used for comparing pictures

const VERTEX = 'attribute vec2 p;uniform mat4 m;varying vec2 uv;void main(){uv=vec2(p.x*.5+.5,.5-p.y*.5);gl_Position=m*vec4(p,0.,1.);}';
const HEAD = 'precision highp float;varying vec2 uv;uniform sampler2D a,b;';
const FRAGMENT = {
  plain: HEAD + 'void main(){gl_FragColor=vec4(texture2D(a,uv).rgb,1.);}',
  over: HEAD + 'void main(){gl_FragColor=texture2D(a,uv);}',
  // Red and cyan glasses, with the least-squares colours of Eric Dubois: less ghosting than simply mixing the channels.
  ana: HEAD + `void main(){vec3 l=texture2D(a,uv).rgb,r=texture2D(b,uv).rgb;gl_FragColor=vec4(clamp(vec3(
    dot(l,vec3(.456,.5,.176))-dot(r,vec3(.043,.088,.002)),
    dot(r,vec3(.378,.734,-.018))-dot(l,vec3(.04,.038,.016)),
    dot(r,vec3(-.072,-.113,1.226))-dot(l,vec3(.015,.021,.005))),0.,1.),1.);}`,
  small: HEAD + `void main(){float s=0.;for(int y=0;y<4;y++)for(int x=0;x<4;x++)
    s+=dot(texture2D(a,uv+(vec2(float(x),float(y))-1.5)*.25/vec2(${SW}.,${SH}.)).rgb,vec3(.299,.587,.114));gl_FragColor=vec4(s/16.);}`
};
const mul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]; return o; };
const flatMatrix = (w, h, x = 0, y = 0) => new Float32Array([w, 0, 0, 0, 0, h, 0, 0, 0, 0, 1, 0, x, y, 0, 1]);

let headset = false;
if (navigator.xr && navigator.xr.isSessionSupported) navigator.xr.isSessionSupported('immersive-vr').then(y => { headset = y; dispatchEvent(new Event('bsp-headset')); }).catch(() => {});

const supported = (() => {
  if (!('requestVideoFrameCallback' in HTMLVideoElement.prototype)) return false;
  try { const c = document.createElement('canvas'), g = c.getContext('webgl2') || c.getContext('webgl'); if (!g) return false; const l = g.getExtension('WEBGL_lose_context'); if (l) l.loseContext(); return true; } catch { return false; }
})();

const modes = () => [
  { key: 'flat', name: 'Flat', more: 'A normal 2D picture, from one eye' },
  headset && { key: 'vr', name: 'VR headset', more: 'A big 3D screen in front of you' },
  { key: 'half', name: 'Side by side, for a 3D TV', more: 'Set the TV to side by side' },
  { key: 'sbs', name: 'Side by side, full width', more: '3D glasses with a screen for each eye, or a phone in a viewer' },
  { key: 'shutter', name: 'Frame sequential', more: '3D projectors and screens with shutter glasses, set to 120 Hz' },
  { key: 'ana', name: 'Red and cyan glasses', more: 'Works on every screen, with weaker colours' },
  { key: 'off', name: 'As it is in the file', more: 'Both eyes at once, looks double' }
].filter(Boolean);

/* opts: overlay(mode) -> null, { text, box, size } or { canvas, rect }: subtitles for the modes that need them in each eye
         control('toggle'|'back'|'fwd'): buttons of a VR controller
         shift() -> ms to add to the video's time to get the film's own time
         on3d(), onchange(), onslow() */
function create(video, opts = {}) {
  const canvas = document.createElement('canvas'); canvas.className = 'bsp3d'; canvas.hidden = true; video.after(canvas);
  let gl = null, prog = {}, quad, front, back, small, over;
  let mode = 'off', before = 'off', swap = false, is3d = false, searching = false, dead = false;
  let fps = 0, exact = false, deltas = [], last = null, run = null, phi = 0, seenFrames = 0, flip = 0, sure = false, born = 0;
  let score = 0, prev = null, steps = [0, 0], count = 0, checking = true, checkedAt = 0;
  let pending = null, dirty = true, raf = 0, vfc = 0, frames = typeof VideoFrame === 'function', strange = 0;
  let session = null, space = null, broken = false, raw = 0, stepped = NaN, refused = 0;
  const stats = { pictures: 0, pairs: 0, alone: 0, flips: 0, lost: 0 };

  // ---------- WebGL ----------
  function texture() { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v); return t; }
  function setup() {
    const want = { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance' };
    gl = gl || canvas.getContext('webgl2', want) || canvas.getContext('webgl', want);
    if (!gl) broken = true; if (broken || gl.isContextLost()) return false;
    const shader = (type, text) => { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); return s; };
    prog = {};
    for (const k in FRAGMENT) {
      const p = gl.createProgram(); gl.attachShader(p, shader(gl.VERTEX_SHADER, VERTEX)); gl.attachShader(p, shader(gl.FRAGMENT_SHADER, FRAGMENT[k])); gl.bindAttribLocation(p, 0, 'p'); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { console.warn('Better SyncPlay 3D', gl.getProgramInfoLog(p)); broken = true; return false; }
      gl.useProgram(p); gl.uniform1i(gl.getUniformLocation(p, 'a'), 0); gl.uniform1i(gl.getUniformLocation(p, 'b'), 1); prog[k] = { p, m: gl.getUniformLocation(p, 'm') };
    }
    quad = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quad); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const eyes = () => ({ tex: [texture(), texture()], pair: [NaN, NaN], mono: 0, filled: false });
    front = eyes(); back = eyes(); pending = null; prev = null;
    small = { tex: texture(), fb: gl.createFramebuffer() }; gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, SW, SH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, small.fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, small.tex, 0); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    over = { tex: texture(), key: null, page: document.createElement('canvas'), at: 0 };
    return true;
  }
  canvas.addEventListener('webglcontextlost', e => e.preventDefault());
  canvas.addEventListener('webglcontextrestored', () => { if (!dead && setup()) dirty = true; });
  const ready = () => !broken && (gl ? !gl.isContextLost() && !!prog.plain : setup());
  function paint(name, matrix, a, b) {
    const p = prog[name]; gl.useProgram(p.p); gl.uniformMatrix4fv(p.m, false, matrix);
    if (b) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, b); }
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, a); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  // ---------- which picture is this? ----------
  function number(t) {
    const gap = last ? t - last.t : Infinity;
    if (!fps) {
      if (gap > 0 && gap < 0.1) deltas.push(gap);
      last = { t, n: 0 };
      if (deltas.length < 10) return null;
      const rate = 1 / deltas.sort((a, b) => a - b)[5]; deltas = [];
      if (rate < 40 || rate > 64) { fps = -1; searching = false; if (mode !== 'off') set('off'); return null; }     // an ordinary film
      fps = nearest(rate); last = null; return number(t);
    }
    if (fps < 0) return null;
    let n;
    if (Math.abs(gap) < 0.4) n = last.n + Math.round(gap * fps);
    else { n = Math.round(t * fps - phi); run = { t, n }; if (last) recheck(); }
    const off = t * fps - phi - n; phi += (off - Math.round(off)) * 0.08; seenFrames++;
    if (t - run.t > 3) { const r = nearest((n - run.n) / (t - run.t)); if (r !== fps) { fps = r; phi = t * fps - n; } run = { t, n }; }
    last = { t, n };
    return n;
  }
  function recheck() { score = 0; prev = null; checking = true; checkedAt = performance.now(); }
  // The film's own time says exactly which picture is which, where the browser hands over a picture together with its
  // time. A converted stream that starts in the middle can be a few pictures out, and where time and picture come
  // separately (Firefox) the time can belong to the picture next to it: then only comparing the pictures themselves
  // tells, and until they have told, the picture stays flat.
  const trusted = () => sure || (frames && ((exact && seenFrames > 8 && Math.abs(phi) < 0.08) || performance.now() - born > 6000));
  /* Two pictures of one pair show the same moment, so they differ less than the last of one pair and the first of the next. */
  function compare(n, tex) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, small.fb); gl.viewport(0, 0, SW, SH); paint('small', flatMatrix(1, 1), tex);
    const px = new Uint8Array(SW * SH * 4); gl.readPixels(0, 0, SW, SH, gl.RGBA, gl.UNSIGNED_BYTE, px); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    let d = -1;
    if (prev && n === prev.n + 1) {
      d = 0; for (let i = 0; i < px.length; i += 4) d += Math.abs(px[i] - prev.px[i]); d /= SW * SH;
      const first = ((n + flip) & 1) === 0;
      steps[first ? 0 : 1] += d; count++;
      if (prev.d >= 0) { const v = (d - prev.d) / (d + prev.d + 0.2); if (Math.abs(v) > 0.03) score = (score + (first ? v : -v)) * 0.998; }
    }
    prev = { n, d, px };
    if (score <= -NEED) { flip ^= 1; score = NEED; steps.reverse(); stats.flips++; back.pair = [NaN, NaN]; }
    if (score >= NEED) { sure = true; if (!searching) { checking = false; checkedAt = performance.now(); } }
    if (searching && count >= 100 && score >= 4 && steps[1] > steps[0] * 0.2) { searching = false; found(); }
    if (searching && count > 2500) searching = false;
  }
  function found() { is3d = true; if (opts.on3d) opts.on3d(); }

  // ---------- taking the pictures ----------
  function grab(meta) {
    if (video.readyState < 2 || !video.videoWidth) return;
    if (fps <= 0) { if (meta) number(meta.mediaTime); if (fps <= 0) return; }      // count first: most films need nothing more
    if (!ready()) return;
    let src = video, t = meta ? meta.mediaTime : null;
    if (frames) {
      try {
        src = new VideoFrame(video); refused = 0; const own = src.timestamp / 1e6;
        // Its time must fit the browser's own count. Where it does not (Firefox mixes up seconds and microseconds), the count is used.
        if (meta) { const off = (own - meta.mediaTime) * (fps > 0 ? fps : 48); strange = Math.abs(off) > 6 || (fps > 0 && Math.abs(off - Math.round(off)) > 0.2) ? strange + 1 : 0; if (strange > 2) { frames = false; last = null; deltas = []; } }
        t = frames ? own : t;
      } catch (e) {
        // No picture yet, as in the middle of a jump: nothing to take this time. Anything else, or this for too long: do without.
        src = video; if (e && e.name === 'InvalidStateError' && ++refused < 120) return; frames = false;
      }
    }
    try { if (t !== null) take(src, t, t + (opts.shift ? opts.shift() / 1000 : 0)); } catch (e) { console.warn('Better SyncPlay 3D', e); } finally { if (src !== video) src.close(); }
  }
  function take(src, own, t) {
    if (last && Math.abs(t - last.t) < 0.004) return;
    const was = last, n = number(t); if (n === null) return;
    raw = own; stats.pictures++; if (was && fps > 0 && n - was.n > 1 && n - was.n < 20) stats.lost += n - was.n - 1;
    const now = performance.now(), eye = (n + flip) & 1, pair = (n + flip) >> 1;
    if (!born) born = now;
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, back.tex[eye]); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    back.pair[eye] = pair;
    if (!checking && now - checkedAt > 30000) recheck();
    if (checking || searching) compare(n, back.tex[eye]);
    if (back.pair[0] === back.pair[1]) { [front, back] = [back, front]; back.pair = [NaN, NaN]; front.mono = trusted() ? -1 : 0; front.filled = true; pending = null; dirty = true; stats.pairs++; }
    else pending = { eye, pair, at: pending ? pending.at : now };
  }
  // A picture whose partner does not come (a device that is too slow) is shown to both eyes. While paused there is only one
  // picture, so the partner, right next to it, is fetched once.
  function lonely() {
    if (!pending) return;
    const wait = performance.now() - pending.at;
    if (video.paused && !video.seeking && wait > 120 && stepped !== pending.pair) { stepped = pending.pair; pending.at += 600; video.currentTime = Math.max(0, raw + ((pending.eye ? -1 : 1) + 0.3) / fps); return; }
    if (wait < 250) return;
    const e = pending.eye; [front.tex[e], back.tex[e]] = [back.tex[e], front.tex[e]]; back.pair[e] = NaN; front.mono = e; front.filled = true; pending = null; dirty = true; stats.alone++;
    if (!video.paused && stats.alone === 12 && opts.onslow) opts.onslow();
  }
  const eyeOf = e => front.tex[front.mono >= 0 ? front.mono : swap ? 1 - e : e];

  // ---------- subtitles inside the picture ----------
  function overlay(aspect) {
    const o = opts.overlay ? opts.overlay(mode) : null; if (!o) { if (over.key !== null) { over.key = null; dirty = true; } return null; }
    const load = c => { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, over.tex); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); dirty = true; };
    if (o.canvas) {
      if (performance.now() - over.at > 80 && o.canvas.width) { over.at = performance.now(); over.key = o.canvas; load(o.canvas); }
      const [x, y, w, h] = o.rect; return over.key ? flatMatrix(w, h, x * 2 + w - 1, 1 - y * 2 - h) : null;
    }
    const key = [o.text, o.box, o.size, aspect.toFixed(2)].join('|');
    if (key !== over.key) {
      over.key = key; const c = over.page, g = c.getContext('2d'); c.width = 1600; c.height = Math.round(1600 / aspect);
      const fs = Math.round(Math.min(c.height, 900) * 0.062 * (o.size || 1)), lines = [];
      g.font = `600 ${fs}px "Noto Sans","Noto Sans Thai",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif`;
      for (const l of o.text.split('\n')) { let row = ''; for (const w of l.split(/(?<=\s)/)) { if (row && g.measureText(row + w).width > c.width * 0.86) { lines.push(row.trim()); row = w; } else row += w; } lines.push(row.trim()); }
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
      lines.forEach((l, i) => {
        const y = c.height * 0.94 - (lines.length - i - 0.5) * fs * 1.36, w = g.measureText(l).width;
        if (o.box && l) { g.fillStyle = 'rgba(0,0,0,.72)'; g.fillRect((c.width - w) / 2 - fs * 0.4, y - fs * 0.68, w + fs * 0.8, fs * 1.36); }
        else { g.lineWidth = fs * 0.16; g.strokeStyle = 'rgba(0,0,0,.85)'; g.strokeText(l, c.width / 2, y); }
        g.fillStyle = '#fff'; g.fillText(l, c.width / 2, y);
      });
      load(c);
    }
    return flatMatrix(1, 1);
  }
  function blend(matrix) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); paint('over', matrix, over.tex); gl.disable(gl.BLEND); }

  // ---------- showing them ----------
  let ticks = 0, lastTick = 0, period = [];
  function shutterEye(ts) {                          // the eye changes with every refresh of the screen, also when a refresh was missed
    const d = ts - lastTick; lastTick = ts; if (d > 2 && d < 60) { period.push(d); if (period.length > 40) period.shift(); }
    const p = [...period].sort((a, b) => a - b)[period.length >> 1] || 16.7; ticks += Math.max(1, Math.round(d / p) || 1); return ticks & 1;
  }
  function draw(ts) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2), W = Math.min(3840, Math.round(canvas.clientWidth * dpr)), H = Math.round(canvas.clientHeight * W / (canvas.clientWidth || 1));
    if (!W || !H) return;
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; dirty = true; }
    const split = mode === 'half' || mode === 'sbs', aspect = (mode === 'sbs' ? W / 2 : W) / H, picture = video.videoWidth / video.videoHeight || 16 / 9;
    const text = overlay(aspect);
    if (mode === 'shutter') dirty = true;
    if (!dirty || !front.filled) return;
    dirty = false; gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    const m = picture > aspect ? flatMatrix(1, aspect / picture) : flatMatrix(picture / aspect, 1);
    if (split) for (const e of [0, 1]) { gl.viewport(e * (W >> 1), 0, W >> 1, H); paint('plain', m, eyeOf(e)); if (text) blend(text); }
    else {
      if (mode === 'ana') paint('ana', m, eyeOf(0), eyeOf(1)); else paint('plain', m, eyeOf(mode === 'shutter' ? shutterEye(ts) : 0));
      if (text) blend(text);
    }
  }
  function loop(ts) {
    raf = 0; if (dead || mode === 'off' || session) return;
    raf = requestAnimationFrame(loop);
    if (!ready()) return;
    if (frames) grab(null); lonely(); draw(ts);
  }
  function onFrame(_, meta) { vfc = 0; if (dead) return; if (mode !== 'off' || searching) { grab(meta); vfc = video.requestVideoFrameCallback(onFrame); } }
  function go() { if (!vfc && (mode !== 'off' || searching)) vfc = video.requestVideoFrameCallback(onFrame); if (!raf && mode !== 'off') raf = requestAnimationFrame(loop); }

  // ---------- VR ----------
  async function enterVr() {
    let s;
    try { s = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor'] }); } catch { return false; }
    try {
      if (!ready()) throw new Error('no WebGL');
      await gl.makeXRCompatible(); if (!ready()) setup();
      const best = XRWebGLLayer.getNativeFramebufferScaleFactor ? Math.min(1.5, XRWebGLLayer.getNativeFramebufferScaleFactor(s)) : 1;
      s.updateRenderState({ baseLayer: new XRWebGLLayer(s, gl, { alpha: false, framebufferScaleFactor: best }) });
      space = await s.requestReferenceSpace('local');
    } catch (e) { console.warn('Better SyncPlay 3D', e); s.end().catch(() => {}); return false; }
    before = mode === 'vr' ? before : mode; session = s; mode = 'vr'; shown(); go();
    let place = null, wide = 4.6, held = false;      // a screen 4.6 m wide, 4 m away
    s.addEventListener('select', () => opts.control && opts.control('toggle'));
    s.addEventListener('squeeze', () => { place = null; });
    s.addEventListener('end', () => { session = null; mode = before; shown(); dirty = true; go(); });
    s.requestAnimationFrame(function frame(_, f) {
      if (!session) return; s.requestAnimationFrame(frame);
      if (!ready()) return;
      grab(null); lonely();
      for (const i of s.inputSources) {
        const a = i.gamepad && i.gamepad.axes; if (!a || a.length < 4) continue;
        if (Math.abs(a[3]) > 0.5) wide = Math.max(2, Math.min(10, wide * (1 - a[3] * 0.012)));
        if (Math.abs(a[2]) > 0.8) { if (!held) { held = i; if (opts.control) opts.control(a[2] > 0 ? 'fwd' : 'back'); } } else if (held === i && Math.abs(a[2]) < 0.4) held = false;
      }
      const pose = f.getViewerPose(space), layer = s.renderState.baseLayer; if (!pose) return;
      if (!place) { const m = pose.transform.matrix, l = Math.hypot(m[8], m[10]) || 1; place = { x: m[12], y: m[13], z: m[14], s: m[8] / l, c: m[10] / l }; }
      const picture = video.videoWidth / video.videoHeight || 16 / 9, w = wide / 2, h = w / picture, far = 4, { s: sn, c: cs } = place;
      const model = new Float32Array([w * cs, 0, -w * sn, 0, 0, h, 0, 0, sn, 0, cs, 0, place.x - sn * far, place.y, place.z - cs * far, 1]);
      const text = overlay(picture);
      gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer); gl.clearColor(0.012, 0.011, 0.016, 1); gl.clear(gl.COLOR_BUFFER_BIT);
      if (!front.filled) return;
      for (const v of pose.views) {
        const p = layer.getViewport(v), m = mul(mul(v.projectionMatrix, v.transform.inverse.matrix), model);
        gl.viewport(p.x, p.y, p.width, p.height); paint('plain', m, eyeOf(v.eye === 'right' ? 1 : 0)); if (text) blend(mul(m, text));
      }
    });
    return true;
  }

  // ---------- from outside ----------
  function shown() {
    canvas.hidden = mode === 'off'; const box = canvas.parentNode; if (box) { box.classList.toggle('bsp3d-on', mode !== 'off'); box.classList.toggle('bsp3d-split', ['half', 'sbs', 'vr'].includes(mode)); }
    if (opts.onchange) opts.onchange();
  }
  async function set(m) {
    if (m === 'vr') return enterVr();
    if (session) await session.end().catch(() => {});
    if (m !== 'off' && !ready()) return false;
    mode = m; dirty = true; stats.alone = 0; if (m !== 'off') { front.filled = false; last = null; } shown(); go(); return true;
  }
  /* A new film or version. fps: pictures a second if known. hint: its name says it is 3D. exact: the video's time is the film's time. */
  function source(s = {}) {
    fps = s.fps ? (s.fps >= 40 && s.fps <= 64 ? nearest(s.fps) : -1) : 0; exact = !!s.exact; is3d = !!s.hint && fps >= 0; searching = !is3d && fps >= 0;
    last = run = null; deltas = []; phi = flip = seenFrames = count = born = 0; sure = false; steps = [0, 0]; recheck(); go();
  }
  const reset = () => { last = null; phi = flip = seenFrames = born = 0; sure = false; recheck(); };
  video.addEventListener('emptied', reset);
  source(opts.source);
  return {
    canvas, set, source, stats, found, get mode() { return mode; }, get swap() { return swap; }, set swap(v) { swap = !!v; dirty = true; }, get is3d() { return is3d; }, get searching() { return searching; }, get vr() { return !!session; },
    get debug() { return { fps, phi: +phi.toFixed(3), flip, sure, score: +score.toFixed(2), count, frames, mono: front ? front.mono : null, trusted: trusted(), exact }; },
    destroy() { dead = true; if (session) session.end().catch(() => {}); video.removeEventListener('emptied', reset); if (raf) cancelAnimationFrame(raf); if (vfc) video.cancelVideoFrameCallback(vfc); if (canvas.parentNode) canvas.parentNode.classList.remove('bsp3d-on', 'bsp3d-split'); canvas.remove(); const l = gl && gl.getExtension('WEBGL_lose_context'); if (l) l.loseContext(); gl = null; }
  };
}
window.BspStereo = { supported, modes, create };
})();
