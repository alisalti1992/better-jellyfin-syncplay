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

// c = half the width, half the height and how much it bends (1 / radius): a flat page, or a piece of a cylinder around the viewer
const VERTEX = 'attribute vec2 p;uniform mat4 m;uniform vec3 c;varying vec2 uv;void main(){uv=vec2(p.x*.5+.5,.5-p.y*.5);float a=p.x*c.x;vec3 q=c.z>.0001?vec3(sin(a*c.z)/c.z,p.y*c.y,(1.-cos(a*c.z))/c.z):vec3(a,p.y*c.y,0.);gl_Position=m*vec4(q,1.);}';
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
    s+=dot(texture2D(a,uv+(vec2(float(x),float(y))-1.5)*.25/vec2(${SW}.,${SH}.)).rgb,vec3(.299,.587,.114));gl_FragColor=vec4(s/16.);}`,
  // in a headset: the line from a controller, fading away from the hand, and the dot where it lands
  ray: HEAD + 'uniform vec4 k;void main(){gl_FragColor=k*(1.-uv.x*.8);}',
  dot: HEAD + 'uniform vec4 k;void main(){float d=length(uv-.5)*2.,e=smoothstep(1.,.86,d);gl_FragColor=vec4(k.rgb*smoothstep(.78,.64,d)*e,e)*k.a;}'
};
const mul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]; return o; };
const flatMatrix = (w, h, x = 0, y = 0) => new Float32Array([w, 0, 0, 0, 0, h, 0, 0, 0, 0, 1, 0, x, y, 0, 1]);
const FLAT = [1, 1, 0], STRIP = 48;                 // the curved screen is made of 48 upright strips
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], mul3 = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len3 = a => Math.hypot(a[0], a[1], a[2]), norm3 = a => { const l = len3(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const frame = (x, y, z, o) => new Float32Array([x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, o[0], o[1], o[2], 1]);

/* How the room in a headset is set up. Kept in the browser, for the party page and Jellyfin's player alike.
   wide, far: the screen in metres. curve: 0 flat .. 1 a circle around you. room: 'dark' or 'see' (your own room), light: how bright that is.
   subs: 'below', 'over' or 'above' the picture, subSize, subNear: how much nearer than the screen (0 .. 0.5). */
const ROOM = { wide: 4.6, far: 4, curve: 0, room: 'dark', light: 0.6, subs: 'below', subSize: 1, subNear: 0 };
const LIMIT = { wide: [1.2, 14], far: [1, 12], curve: [0, 1], light: [0.1, 1], subSize: [0.5, 2.5], subNear: [0, 0.5] };
const R = (() => {
  let s = {}; try { s = JSON.parse(localStorage.getItem('bsp-vr') || '{}') || {}; } catch { s = {}; }
  const o = { ...ROOM }; for (const k in LIMIT) if (Number.isFinite(s[k])) o[k] = clamp(s[k], ...LIMIT[k]);
  if (s.room === 'see') o.room = 'see'; if (['below', 'over', 'above'].includes(s.subs)) o.subs = s.subs; return o;
})();
let keeping = 0;
const keep = () => { clearTimeout(keeping); keeping = setTimeout(() => { try { localStorage.setItem('bsp-vr', JSON.stringify(R)); } catch { /* a private window */ } }, 250); };

let headset = false, seeRoom = false;
const STANDALONE = /OculusBrowser|Quest|Pico|Wolvic/i.test(navigator.userAgent) || !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
if (navigator.xr && navigator.xr.isSessionSupported) {
  navigator.xr.isSessionSupported('immersive-vr').then(y => { headset = y; dispatchEvent(new Event('bsp-headset')); }).catch(() => {});
  navigator.xr.isSessionSupported('immersive-ar').then(y => { seeRoom = y; }).catch(() => {});
}

const supported = (() => {
  if (!('requestVideoFrameCallback' in HTMLVideoElement.prototype)) return false;
  try { const c = document.createElement('canvas'), g = c.getContext('webgl2') || c.getContext('webgl'); if (!g) return false; const l = g.getExtension('WEBGL_lose_context'); if (l) l.loseContext(); return true; } catch { return false; }
})();

const modes = () => [
  { key: 'flat', name: 'Flat', more: 'A normal 2D picture, from one eye' },
  headset && { key: 'vr', name: 'VR headset', more: 'A big 3D screen in a dark room or in your own, with controls' },
  { key: 'half', name: 'Side by side, for a 3D TV', more: 'Set the TV to side by side' },
  { key: 'sbs', name: 'Side by side, full width', more: '3D glasses with a screen for each eye, or a phone in a viewer' },
  { key: 'shutter', name: 'Frame sequential', more: '3D projectors and screens with shutter glasses, set to 120 Hz' },
  { key: 'ana', name: 'Red and cyan glasses', more: 'Works on every screen, with weaker colours' },
  { key: 'off', name: 'As it is in the file', more: 'Both eyes at once, looks double' }
].filter(Boolean);

/* opts: overlay(mode) -> null, { text, box, size } or { canvas, rect, band?, stamp? }: subtitles for the modes that need them in each eye
         control('toggle'|'back'|'fwd'): buttons of a VR controller
         shift() -> ms to add to the video's time to get the film's own time
         on3d(), onchange(), onslow() */
function create(video, opts = {}) {
  const canvas = document.createElement('canvas'); canvas.className = 'bsp3d'; canvas.hidden = true; video.after(canvas);
  let gl = null, prog = {}, quad, strip, pane, word, front, back, small, over;
  let mode = 'off', before = 'off', swap = false, is3d = false, searching = false, dead = false;
  let fps = 0, exact = false, deltas = [], last = null, run = null, phi = 0, seenFrames = 0, flip = 0, sure = false, born = 0;
  let score = 0, prev = null, steps = [0, 0], count = 0, checking = true, checkedAt = 0;
  let pending = null, dirty = true, raf = 0, vfc = 0, frames = typeof VideoFrame === 'function', strange = 0;
  let session = null, broken = false, raw = 0, stepped = NaN, refused = 0;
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
      gl.useProgram(p); gl.uniform1i(gl.getUniformLocation(p, 'a'), 0); gl.uniform1i(gl.getUniformLocation(p, 'b'), 1); prog[k] = { p, m: gl.getUniformLocation(p, 'm'), c: gl.getUniformLocation(p, 'c'), k: gl.getUniformLocation(p, 'k') };
    }
    quad = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quad); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const eyes = () => ({ tex: [texture(), texture()], pair: [NaN, NaN], mono: 0, filled: false });
    front = eyes(); back = eyes(); pending = null; prev = null;
    small = { tex: texture(), fb: gl.createFramebuffer() }; gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, SW, SH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, small.fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, small.tex, 0); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    over = { tex: texture(), key: null, page: document.createElement('canvas'), at: 0 };
    const cols = []; for (let i = 0; i <= STRIP; i++) cols.push(i / STRIP * 2 - 1, -1, i / STRIP * 2 - 1, 1);
    strip = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, strip); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(cols), gl.STATIC_DRAW); lay(quad, 4);
    pane = texture(); word = texture(); if (vr) { vr.board.sig = ''; vr.words.key = undefined; }
    return true;
  }
  canvas.addEventListener('webglcontextlost', e => e.preventDefault());
  canvas.addEventListener('webglcontextrestored', () => { if (!dead && setup()) dirty = true; });
  const ready = () => !broken && (gl ? !gl.isContextLost() && !!prog.plain : setup());
  let points = 4;
  function lay(buffer, n) { gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); points = n; }
  function paint(name, matrix, a, b, c, k) {
    const p = prog[name]; gl.useProgram(p.p); gl.uniformMatrix4fv(p.m, false, matrix); gl.uniform3fv(p.c, c || FLAT); if (k) gl.uniform4fv(p.k, k);
    if (b) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, b); }
    gl.activeTexture(gl.TEXTURE0); if (a) gl.bindTexture(gl.TEXTURE_2D, a); gl.drawArrays(gl.TRIANGLE_STRIP, 0, points);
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
      const fresh = o.stamp === undefined ? performance.now() - over.at > 80 : over.key !== o.canvas || over.stamp !== o.stamp;      // a page that says when it changed is fetched only then
      if (fresh && o.canvas.width) { over.at = performance.now(); over.key = o.canvas; over.stamp = o.stamp; load(o.canvas); }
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

  // ---------- VR: a screen in a room, pointers, a board of controls, subtitles of their own ----------
  let vr = null;
  const shape = () => { const w = R.wide / 2, h = w / (video.videoWidth / video.videoHeight || 16 / 9); return { w, h, k: Math.min(R.curve / R.far, 1.45 / w) }; };
  // A place on the screen, from -1..1 both ways, in the screen's own measure: x to the right, y up, z towards the viewer.
  const onScreen = (ax, ay, s) => s.k > 1e-4 ? [Math.sin(ax * s.w * s.k) / s.k, ay * s.h, (1 - Math.cos(ax * s.w * s.k)) / s.k] : [ax * s.w, ay * s.h, 0];
  const world = l => { const s = vr.screen; return add3(s.pos, add3(mul3(s.r, l[0]), add3(mul3(s.u, l[1]), mul3(s.n, l[2])))); };
  const own = (p, dir) => { const s = vr.screen, d = dir ? p : sub3(p, s.pos); return [dot3(d, s.r), dot3(d, s.u), dot3(d, s.n)]; };
  const wake = (ms = 5000) => { vr.until = Math.max(vr.until, performance.now() + ms); };
  function face(c) {                                 // the screen at c, turned to the viewer
    const hm = vr.head.m, n = norm3(sub3(vr.head.p, c)); let r = cross3([0, 1, 0], n);
    if (len3(r) < 0.2) r = [hm[0], hm[1], hm[2]];    // straight above or below there is no "level" to go by: the head's is used
    r = norm3(r); vr.screen = { pos: c, r, u: cross3(n, r), n };
  }
  function centre() {
    const hm = vr.head.m; let f = norm3([-hm[8], -hm[9], -hm[10]]);
    if (Math.abs(f[1]) < 0.42) f = norm3([f[0], 0, f[2]]);                 // looking about level: upright and at eye height
    face(add3(vr.head.p, mul3(f, R.far)));
  }
  // Where a pointer meets the board or the screen.
  function cast(o, d) {
    const lo = own(o), ld = own(d, true), s = shape(), b = vr.board;
    if (b.top !== null && Math.abs(ld[2]) > 1e-5) {  // also while it is hidden: pointing at its place brings it back. Its buttons count once it has been seen
      const t = (b.z - lo[2]) / ld[2], x = (lo[0] + t * ld[0]) / b.w, y = (lo[1] + t * ld[1] - b.y) / b.h;
      if (t > 0 && Math.abs(x) <= 1 && Math.abs(y) <= 1) { const hit = { what: 'board', t, x: (x + 1) / 2 * b.cw, y: (1 - y) / 2 * b.ch }; hit.id = b.shown && performance.now() - b.since > 400 ? spot(hit) : null; return hit; }
    }
    let t = -1;
    if (s.k > 1e-4) {                                // a piece of a cylinder around the viewer
      const r = 1 / s.k, oz = lo[2] - r, A = ld[0] * ld[0] + ld[2] * ld[2], B = 2 * (lo[0] * ld[0] + oz * ld[2]), D = B * B - 4 * A * (lo[0] * lo[0] + oz * oz - r * r);
      if (A < 1e-9 || D < 0) return null;
      t = (-B + Math.sqrt(D)) / (2 * A); if (t <= 0) return null;
      const ax = Math.atan2(lo[0] + t * ld[0], r - lo[2] - t * ld[2]) / (s.w * s.k), ay = (lo[1] + t * ld[1]) / s.h;
      return Math.abs(ax) <= 1 && Math.abs(ay) <= 1 ? { what: 'screen', t, ax, ay } : null;
    }
    if (ld[2] > -1e-5) return null;
    t = -lo[2] / ld[2]; const ax = (lo[0] + t * ld[0]) / s.w, ay = (lo[1] + t * ld[1]) / s.h;
    return t > 0 && Math.abs(ax) <= 1 && Math.abs(ay) <= 1 ? { what: 'screen', t, ax, ay } : null;
  }
  const spot = hit => { const p = vr.board.spots.find(q => hit.x >= q.x && hit.x <= q.x + q.w && hit.y >= q.y && hit.y <= q.y + q.h); return p ? p.id : null; };
  function hold(h, by, hit) {                        // take the screen as if by a long stick: from now on it follows the pointer, without a jump
    if (!h.o) return;
    const len = hit ? hit.t : clamp(len3(sub3(vr.screen.pos, h.o)), 0.5, 14);
    vr.grab = { h, by, l: own(add3(h.o, mul3(h.d, len))), len };
  }
  function drop() { vr.grab = null; keep(); }
  function act(id, hit) {
    const st = opts.state ? opts.state() : null, step = (k, f, plus) => { R[k] = clamp(plus ? Math.round((R[k] + f) * 100) / 100 : R[k] * f, ...LIMIT[k]); keep(); };
    const tell = k => { if (opts.control) opts.control(k); };
    if (id === 'play') tell('toggle'); else if (id === 'back' || id === 'fwd') tell(id);
    else if (id === 'seek') { if (st && st.duration && opts.control) opts.control('seek', clamp((hit.x - SEEK[0]) / (SEEK[1] - SEEK[0]), 0, 1) * st.duration); }
    else if (id === 'centre') centre(); else if (id === 'gear') vr.board.open = !vr.board.open; else if (id === 'leave') vr.s.end().catch(() => {});
    else if (id === 'size-' || id === 'size+') step('wide', id === 'size+' ? 1.08 : 1 / 1.08);
    else if (id === 'far-' || id === 'far+') { step('far', id === 'far+' ? 1.08 : 1 / 1.08); face(add3(vr.head.p, mul3(norm3(sub3(vr.screen.pos, vr.head.p)), R.far))); }
    else if (id === 'curve-' || id === 'curve+') step('curve', id === 'curve+' ? 0.1 : -0.1, true);
    else if (id === 'dark' || id === 'see') { R.room = id; keep(); } else if (id === 'light-' || id === 'light+') step('light', id === 'light+' ? 0.1 : -0.1, true);
    else if (id === 'swap') { swap = !swap; if (opts.onswap) opts.onswap(swap); }
    else if (id === 'below' || id === 'over' || id === 'above') { R.subs = id; keep(); }
    else if (id === 'ssize-' || id === 'ssize+') step('subSize', id === 'ssize+' ? 0.1 : -0.1, true);
    else if (id === 'near-' || id === 'near+') step('subNear', id === 'near+' ? 0.05 : -0.05, true);
  }
  const clock = s => { s = Math.max(0, Math.round(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0'); };
  const SEEK = [150, 874];                           // where the time line starts and ends on the board
  function load(tex, c) {                            // a drawn page as a picture for the room, with smaller copies so that it does not shimmer
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.generateMipmap(gl.TEXTURE_2D);
  }
  const FONT = 'system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans","Noto Sans Thai",sans-serif';

  // The board: time line, play and skip, and behind "Settings" everything about the screen, the room and the subtitles.
  function board() {
    const b = vr.board, st = (opts.state && opts.state()) || { paused: video.paused, time: video.currentTime, duration: video.duration || 0, can: true };
    const hot = [], down = []; let tip = -1;
    for (const h of vr.hands.values()) { if (h.live && h.hit && h.hit.what === 'board' && h.hit.id) { hot.push(h.hit.id); if (h.hit.id === 'seek') tip = Math.round(h.hit.x / 6) * 6; } if (h.press) down.push(h.press); }
    const sig = [b.open, hot, down, tip, st.paused, Math.floor(st.time), Math.round(st.duration), st.can, JSON.stringify(R), swap, vr.mixed].join('|');
    if (sig === b.sig) return; b.sig = sig;
    const W = 1024, H = b.open ? 512 : 256, c = b.page; b.cw = c.width = W; b.ch = c.height = H; b.spots = [];
    const g = c.getContext('2d'), box = (x, y, w, h, r) => { g.beginPath(); if (g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h); };
    const font = (px, bold) => { g.font = `${bold ? 600 : 500} ${px}px ${FONT}`; }, write = (t, x, y, a, col) => { g.textAlign = a; g.fillStyle = col; g.fillText(t, x, y); };
    box(0, 0, W, H, 30); g.fillStyle = 'rgba(21,20,29,.92)'; g.fill(); g.textBaseline = 'middle';
    const key = (id, x, y, w, h, text, o = {}) => {
      b.spots.push({ id, x, y, w, h }); box(x, y, w, h, 16);
      g.fillStyle = o.off ? 'rgba(255,255,255,.05)' : down.includes(id) || o.on ? '#8a5cf0' : hot.includes(id) ? 'rgba(255,255,255,.28)' : 'rgba(255,255,255,.11)'; g.fill();
      if (text) { font(o.px || 30, true); write(text, x + w / 2, y + h / 2 + 1, 'center', o.off ? 'rgba(255,255,255,.35)' : '#fff'); }
    };
    // the time line
    const [x0, x1] = SEEK, part = st.duration ? clamp(st.time / st.duration, 0, 1) : 0;
    font(28); write(clock(st.time), 28, 62, 'left', '#fff'); write(clock(st.duration), W - 28, 62, 'right', 'rgba(255,255,255,.7)');
    b.spots.push({ id: 'seek', x: x0 - 8, y: 34, w: x1 - x0 + 16, h: 56 });
    box(x0, 57, x1 - x0, 10, 5); g.fillStyle = 'rgba(255,255,255,.22)'; g.fill(); box(x0, 57, (x1 - x0) * part, 10, 5); g.fillStyle = '#b08cff'; g.fill();
    g.beginPath(); g.arc(x0 + (x1 - x0) * part, 62, hot.includes('seek') ? 16 : 13, 0, 7); g.fillStyle = '#fff'; g.fill();
    if (tip >= 0 && st.duration) { const x = clamp(tip, x0, x1); box(x - 62, 6, 124, 36, 12); g.fillStyle = '#8a5cf0'; g.fill(); font(24, true); write(clock((x - x0) / (x1 - x0) * st.duration), x, 25, 'center', '#fff'); }
    // play and skip, and the three buttons about the room
    key('back', 28, 104, 130, 100, '\u221210 s', { off: !st.can }); key('play', 170, 104, 170, 100, '', { off: !st.can }); key('fwd', 352, 104, 130, 100, '+10 s', { off: !st.can });
    g.fillStyle = st.can ? '#fff' : 'rgba(255,255,255,.35)';
    if (st.paused) { g.beginPath(); g.moveTo(238, 128); g.lineTo(238, 180); g.lineTo(282, 154); g.closePath(); g.fill(); } else { g.fillRect(236, 130, 14, 48); g.fillRect(262, 130, 14, 48); }
    key('centre', 560, 104, 140, 100, 'Centre', { px: 28 }); key('gear', 712, 104, 150, 100, 'Settings', { px: 28, on: b.open }); key('leave', 874, 104, 122, 100, 'Leave', { px: 28 });
    font(21); write('Trigger: press \u00b7 Hold the grip and move: place the screen \u00b7 Stick: skip, size', W / 2, 231, 'center', 'rgba(255,255,255,.55)');
    if (b.open) {
      const label = (t, y) => { font(24); write(t, 28, y + 34, 'left', 'rgba(255,255,255,.6)'); };
      const steps = (id, x, y, name, value) => { font(22); write(name, x, y + 34, 'left', 'rgba(255,255,255,.75)'); key(id + '-', x + 84, y + 6, 52, 56, '\u2212', { px: 34 }); font(24, true); write(value, x + 174, y + 35, 'center', '#fff'); key(id + '+', x + 212, y + 6, 52, 56, '+', { px: 34 }); };
      const pct = v => Math.round(v * 100) + '%';
      label('Screen', 268); steps('size', 160, 268, 'Size', R.wide.toFixed(1) + ' m'); steps('far', 440, 268, 'Away', R.far.toFixed(1) + ' m'); steps('curve', 720, 268, 'Curve', pct(R.curve));
      if (vr.mixed) {
        label('Room', 346); key('dark', 160, 352, 104, 56, 'Dark', { px: 24, on: R.room !== 'see' }); key('see', 272, 352, 152, 56, 'Your room', { px: 24, on: R.room === 'see' });
        if (R.room === 'see') steps('light', 440, 346, 'Light', pct(R.light));
        key('swap', 756, 352, 228, 56, 'Swap the eyes', { px: 24, on: swap });
      } else { label('Picture', 346); key('swap', 160, 352, 228, 56, 'Swap the eyes', { px: 24, on: swap }); }
      label('Subtitles', 424); key('below', 160, 430, 96, 56, 'Below', { px: 24, on: R.subs === 'below' }); key('over', 262, 430, 84, 56, 'Over', { px: 24, on: R.subs === 'over' }); key('above', 352, 430, 96, 56, 'Above', { px: 24, on: R.subs === 'above' });
      steps('ssize', 464, 424, 'Size', pct(R.subSize)); steps('near', 740, 424, 'Nearer', pct(R.subNear));
    }
    load(pane, c);
  }

  // Subtitles get a sheet of their own, below or above the screen or floating before it, so that they do not lie in the film's depth.
  function words(s) {
    const w = vr.words, o = opts.overlay ? opts.overlay('vr') : null, now = performance.now();
    const wide = 2 * (s.k > 1e-4 ? Math.sin(s.w * s.k) / s.k : s.w) * 0.94, px = w.cw / wide;        // the sheet is as wide as the screen; px = pixels to a metre
    let key = null;
    if (o && o.canvas) {                             // picture subtitles on a page of their own: where on it are they? Some pages say so, the others are searched
      if (o.band !== undefined) w.band = o.band && { ...o.band, sum: o.stamp };
      else if (now - w.at > 100) {
        w.at = now; if (!w.tiny) { w.tiny = document.createElement('canvas'); w.tiny.width = 128; w.tiny.height = 72; }
        const g = w.tiny.getContext('2d', { willReadFrequently: true }); g.clearRect(0, 0, 128, 72); w.band = null;
        try {
          g.drawImage(o.canvas, 0, 0, 128, 72); const d = g.getImageData(0, 0, 128, 72).data; let a = 128, b = -1, c = 72, e = -1, sum = 0;
          for (let y = 0, i = 3; y < 72; y++) for (let x = 0; x < 128; x++, i += 4) if (d[i] > 24) { if (x < a) a = x; if (x > b) b = x; if (y < c) c = y; if (y > e) e = y; sum = (sum * 31 + d[i] + x * 7 + y * 13) >>> 0; }
          if (b >= 0) w.band = { x: Math.max(0, a - 1) / 128, y: Math.max(0, c - 1) / 72, w: (Math.min(128, b + 2) - Math.max(0, a - 1)) / 128, h: (Math.min(72, e + 2) - Math.max(0, c - 1)) / 72, sum };
        } catch { /* a canvas that may not be read */ }
      }
      if (w.band) key = ['c', w.band.sum, R.subSize, R.subs, wide.toFixed(2)].join('|');
    } else if (o && o.text) key = [o.text, o.box, o.size, R.subSize, R.subs, wide.toFixed(2), s.h.toFixed(2)].join('|');
    if (key !== w.key) {
      w.key = key;
      if (key) {
        const c = w.page, top = R.subs === 'below', fit = n => { let p = 128; while (p < n && p < 1024) p *= 2; return p; };
        if (o.canvas) {
          const q = w.band, sc = o.canvas, r = o.rect || [0, 0, 1, 1];
          let dw = q.w * r[2] * 2 * s.w * R.subSize * px, dh = q.h * r[3] * 2 * s.h * R.subSize * px; const f = Math.min(1, w.cw * 0.98 / dw, 1016 / dh); dw *= f; dh *= f;
          c.width = w.cw; c.height = w.ch = fit(dh + 8); const g = c.getContext('2d');
          g.drawImage(sc, q.x * sc.width, q.y * sc.height, q.w * sc.width, q.h * sc.height, (w.cw - dw) / 2, top ? 4 : w.ch - dh - 4, dw, dh);
        } else {
          const g = c.getContext('2d'), lines = []; let fs = 0.062 * 2 * s.h * (o.size || 1) * R.subSize * px;
          for (let n = 0; n < 4; n++) {              // lines too long are broken; if the sheet gets too high the letters get smaller
            lines.length = 0; g.font = `600 ${fs}px ${FONT}`;
            for (const l of o.text.split('\n')) { let row = ''; for (const t of l.split(/(?<=\s)/)) { if (row && g.measureText(row + t).width > w.cw * 0.94) { lines.push(row.trim()); row = t; } else row += t; } lines.push(row.trim()); }
            if (lines.length * fs * 1.36 + fs * 0.5 <= 1024) break; fs *= 0.8;
          }
          c.width = w.cw; c.height = w.ch = fit(lines.length * fs * 1.36 + fs * 0.5); g.font = `600 ${fs}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
          const first = top ? fs * 0.25 : w.ch - fs * 0.25 - lines.length * fs * 1.36;
          lines.forEach((l, i) => {
            const y = first + (i + 0.5) * fs * 1.36, m = g.measureText(l).width;
            if (o.box && l) { g.fillStyle = 'rgba(0,0,0,.72)'; g.fillRect((w.cw - m) / 2 - fs * 0.4, y - fs * 0.68, m + fs * 0.8, fs * 1.36); }
            else { g.lineWidth = fs * 0.16; g.strokeStyle = 'rgba(0,0,0,.85)'; g.strokeText(l, w.cw / 2, y); }
            g.fillStyle = '#fff'; g.fillText(l, w.cw / 2, y);
          });
        }
        load(word, c);
      }
    }
    if (!key) return null;
    // Nearer to the viewer it is made smaller by as much, so it looks the same size and sits at the same place, only before the screen.
    const near = 1 - R.subNear, hw = wide / 2, hh = hw * w.ch / w.cw, gap = 0.012 * R.far;
    const y = R.subs === 'below' ? -s.h - gap - hh : R.subs === 'above' ? s.h + gap + hh : -s.h * 0.86 + hh, S = vr.screen;
    w.at3 = [0, y * near, R.subNear * R.far + (R.subs === 'over' ? 0.004 * R.far : 0)]; w.half = [hw * near, hh * near];
    return frame(mul3(S.r, hw * near), mul3(S.u, hh * near), S.n, world(w.at3));
  }

  function vrFrame(_, f) {
    if (!vr) return; vr.s.requestAnimationFrame(vrFrame);
    if (!ready()) return;
    grab(null); lonely();
    const pose = f.getViewerPose(vr.space), layer = vr.s.renderState.baseLayer; if (!pose) return;
    const hm = pose.transform.matrix, now = performance.now(), b = vr.board, dt = Math.min(0.05, (now - (vr.last || now)) / 1000); vr.last = now;
    vr.head = { m: hm, p: [hm[12], hm[13], hm[14]] }; if (!vr.screen) centre();
    // the pointers
    for (const src of vr.s.inputSources) {
      const h = hand(src), p = src.targetRaySpace && f.getPose(src.targetRaySpace, vr.space);
      if (!p) { h.o = null; h.hit = null; h.live = false; continue; }
      const m = p.transform.matrix, o = [m[12], m[13], m[14]], d = norm3([-m[8], -m[9], -m[10]]), g = vr.grab && vr.grab.h === h ? vr.grab : null;
      // A controller lying on the sofa points somewhere too. Only one that moves, or is being pressed, counts.
      if (!h.d0 || dot3(h.d0, d) < 0.99998 || len3(sub3(h.o0, o)) > 0.004) { h.d0 = d; h.o0 = o; h.moved = now; }
      h.o = o; h.d = d; h.gaze = src.targetRayMode !== 'tracked-pointer'; h.live = now - h.moved < 4000 || !!h.down || !!g;
      if (g) {                                       // the screen comes along, the held place stays under the pointer, and it keeps facing the viewer
        const P = add3(o, mul3(d, g.len)); let c = vr.screen.pos;
        for (let i = 0; i < 3; i++) { face(c); const S = vr.screen; c = sub3(P, add3(mul3(S.r, g.l[0]), add3(mul3(S.u, g.l[1]), mul3(S.n, g.l[2])))); }
        face(c); R.far = clamp(len3(sub3(vr.head.p, c)), ...LIMIT.far);
      }
      h.hit = h.live ? cast(o, d) : null; if (h.hit || g) wake();
      if (h.down && !vr.grab && h.down.hit && h.down.hit.what === 'screen' && dot3(h.down.d, d) < 0.99905) hold(h, 'select', h.down.hit);      // pressed on the screen and moved: that is a drag
      if (h.press && now - h.down.at > 450 && now - (h.rep || 0) > 130 && /[+-]$/.test(h.press) && h.hit && h.hit.id === h.press) { h.rep = now; act(h.press, h.hit); }
      const pad = src.gamepad, a = pad && pad.axes;
      if (a && a.length >= 4) {
        const up = Math.abs(a[3]) > Math.abs(a[2]);
        if (g) { if (up && Math.abs(a[3]) > 0.3) g.len = clamp(g.len * Math.exp(-a[3] * dt), 0.5, 14); }
        else {
          if (up && Math.abs(a[3]) > 0.5) { R.wide = clamp(R.wide * Math.exp(-a[3] * 0.6 * dt), ...LIMIT.wide); keep(); }
          if (!up && Math.abs(a[2]) > 0.8) { if (!h.skip) { h.skip = true; if (opts.control) opts.control(a[2] > 0 ? 'fwd' : 'back'); } } else if (Math.abs(a[2]) < 0.4) h.skip = false;
        }
      }
      if (pad && pad.buttons) {                      // A or X: the settings. B or Y: the screen back before you
        const A = !!(pad.buttons[4] && pad.buttons[4].pressed), B = !!(pad.buttons[5] && pad.buttons[5].pressed);
        if (A && !h.keys[0]) { b.open = !(b.open && b.shown); wake(); } if (B && !h.keys[1]) { centre(); wake(); } h.keys = [A, B];
      }
    }
    const seen = b.shown; b.shown = now < vr.until; if (!b.shown) b.open = false; else if (!seen) b.since = now;
    const s = shape(), S = vr.screen;
    if (b.shown) board();
    // The board hangs below the screen (and below the subtitles, if they are there). While somebody points at it it stays where it is,
    // also when the screen under it changes: a button must not slip away from under the pointer. Measured in distances to the screen.
    const top = (-s.h - (R.subs === 'below' ? 0.062 * 2 * s.h * R.subSize * 3.4 : 0)) / R.far - 0.035;
    let busy = false; for (const h of vr.hands.values()) if (h.hit && h.hit.what === 'board') busy = true;
    if (b.top === null || !b.shown) b.top = top; else if (!busy) b.top += (top - b.top) * Math.min(1, dt * 6);
    b.w = 0.27 * R.far; b.h = b.w * b.ch / b.cw; b.z = 0.03 * R.far; b.y = b.top * R.far - b.h;
    const sheet = words(s), SM = frame(S.r, S.u, S.n, S.pos), BM = frame(mul3(S.r, b.w), mul3(S.u, b.h), S.n, world([0, b.y, b.z]));
    // the room: dark, or your own room as bright as you like (the less of our black, the more of the room)
    vr.clear = vr.mixed && R.room === 'see' ? [0, 0, 0, 1 - R.light] : [0.012, 0.011, 0.016, 1];
    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer); gl.clearColor(...vr.clear); gl.clear(gl.COLOR_BUFFER_BIT);
    for (const v of pose.views) {
      const port = layer.getViewport(v), PV = mul(v.projectionMatrix, v.transform.inverse.matrix), vm = v.transform.matrix, eye = [vm[12], vm[13], vm[14]];
      gl.viewport(port.x, port.y, port.width, port.height);
      if (front.filled) { lay(strip, STRIP * 2 + 2); paint('plain', mul(PV, SM), eyeOf(v.eye === 'right' ? 1 : 0), null, [s.w, s.h, s.k]); lay(quad, 4); }
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      if (sheet) paint('over', mul(PV, sheet), word);
      if (b.shown) paint('over', mul(PV, BM), pane);
      for (const h of vr.hands.values()) {
        if (!h.live || !h.o) continue;
        const end = add3(h.o, mul3(h.d, h.hit ? h.hit.t : 1.2));
        if (!h.gaze) { const along = mul3(sub3(end, h.o), 0.5), mid = add3(h.o, along); paint('ray', mul(PV, frame(along, mul3(norm3(cross3(along, sub3(mid, eye))), 0.0022), [0, 0, 0], mid)), null, null, null, h.hit ? [0.75, 0.75, 0.75, 0.75] : [0.3, 0.3, 0.3, 0.3]); }
        if (h.hit) { const at = sub3(end, mul3(h.d, 0.02)), size = 0.0075 * len3(sub3(at, eye)); paint('dot', mul(PV, frame(mul3([vm[0], vm[1], vm[2]], size), mul3([vm[4], vm[5], vm[6]], size), [0, 0, 0], at)), null, null, null, h.hit.id || vr.grab ? [0.72, 0.58, 1, 1] : [1, 1, 1, 1]); }
      }
      gl.disable(gl.BLEND);
    }
  }
  const hand = src => { let h = vr.hands.get(src); if (!h) vr.hands.set(src, h = { o: null, d: null, d0: null, o0: null, moved: 0, live: false, hit: null, down: null, press: null, rep: 0, skip: false, keys: [false, false], gaze: false }); return h; };

  async function enterVr() {
    let s = null; const ask = { optionalFeatures: ['local-floor', 'hand-tracking'] };
    // With a session that can show the room, dark and room can be changed while watching. A phone held up is not a headset.
    if (seeRoom && STANDALONE) try { s = await navigator.xr.requestSession('immersive-ar', ask); } catch { s = null; }
    if (!s) try { s = await navigator.xr.requestSession('immersive-vr', ask); } catch { return false; }
    let space, mixed;
    try {
      if (!ready()) throw new Error('no WebGL');
      await gl.makeXRCompatible(); if (!ready()) setup();
      mixed = !!s.environmentBlendMode && s.environmentBlendMode !== 'opaque';
      const best = XRWebGLLayer.getNativeFramebufferScaleFactor ? Math.min(1.5, XRWebGLLayer.getNativeFramebufferScaleFactor(s)) : 1;
      s.updateRenderState({ baseLayer: new XRWebGLLayer(s, gl, { alpha: mixed, framebufferScaleFactor: best }) });
      space = await s.requestReferenceSpace('local');
    } catch (e) { console.warn('Better SyncPlay 3D', e); s.end().catch(() => {}); return false; }
    before = mode === 'vr' ? before : mode; session = s; mode = 'vr';
    vr = { s, space, mixed, head: null, screen: null, grab: null, hands: new Map(), until: performance.now() + 12000, clear: null,
      board: { open: false, shown: true, since: 0, cw: 1024, ch: 256, w: 1, h: 1, y: 0, z: 0, top: null, spots: [], sig: '', page: document.createElement('canvas') },
      words: { key: undefined, at: 0, band: null, tiny: null, cw: 2048, ch: 256, at3: null, half: null, page: document.createElement('canvas') } };
    shown(); go();
    s.addEventListener('selectstart', e => { if (!vr) return; const h = hand(e.inputSource); wake(); h.moved = performance.now(); h.hit = h.o ? cast(h.o, h.d) : null; h.down = { at: h.moved, d: h.d || [0, 0, -1], hit: h.hit }; h.press = h.hit && h.hit.what === 'board' ? h.hit.id : null; h.rep = 0; });
    s.addEventListener('selectend', e => {
      if (!vr) return; const h = hand(e.inputSource), was = h.down, id = h.press; h.down = null; h.press = null; wake();
      if (vr.grab && vr.grab.h === h) { if (vr.grab.by === 'select') drop(); return; }               // it was a drag
      if (!was) return;
      if (was.hit && was.hit.what === 'board') { if (id && !h.rep && h.hit && h.hit.id === id) act(id, h.hit); return; }
      if (e.inputSource.hand && !(was.hit && was.hit.what === 'screen')) return;     // fingers also meet when reaching for a glass: a hand has to point at the screen
      if (opts.control) opts.control('toggle');      // anywhere else: pause and play
    });
    s.addEventListener('squeezestart', e => { if (!vr) return; const h = hand(e.inputSource); wake(); h.moved = performance.now(); hold(h, 'squeeze', h.o ? cast(h.o, h.d) : null); });
    s.addEventListener('squeezeend', e => { if (vr && vr.grab && vr.grab.h === hand(e.inputSource) && vr.grab.by === 'squeeze') drop(); });
    s.addEventListener('inputsourceschange', e => { if (!vr) return; for (const src of e.removed || []) { if (vr.grab && vr.grab.h === vr.hands.get(src)) drop(); vr.hands.delete(src); } });
    if (space.addEventListener) space.addEventListener('reset', () => { if (vr) { vr.screen = null; vr.grab = null; wake(); } });
    s.addEventListener('end', () => { session = null; vr = null; keep(); mode = before; shown(); dirty = true; go(); });
    s.requestAnimationFrame(vrFrame);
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
    // The room in the headset, for tests and bug reports. point(id, x, y): where a button of the board (x across it, 0..1) or a place on the 'screen' (-1..1) is.
    get room() { return vr && { settings: { ...R }, kind: vr.mixed ? 'room' : 'dark only', clear: vr.clear, screen: vr.screen, shape: shape(), holding: vr.grab ? vr.grab.by : null, board: { shown: vr.board.shown, open: vr.board.open, spots: vr.board.spots.map(q => q.id) }, subs: vr.words.key ? { where: R.subs, at: vr.words.at3, half: vr.words.half } : null, head: vr.head && vr.head.p, hands: [...vr.hands].map(([src, h]) => ({ side: src.handedness, at: h.o, live: h.live, hit: h.hit && (h.hit.id || h.hit.what) })),
      point(id, x = 0.5, y = 0) { if (id === 'screen') return world(onScreen(x, y, shape())); const b = vr.board, q = b.spots.find(v => v.id === id); return q ? world([((q.x + q.w * x) / b.cw * 2 - 1) * b.w, b.y + (1 - (q.y + q.h / 2) / b.ch * 2) * b.h, b.z]) : null; } }; },
    get debug() { return { fps, phi: +phi.toFixed(3), flip, sure, score: +score.toFixed(2), count, frames, mono: front ? front.mono : null, trusted: trusted(), exact }; },
    destroy() { dead = true; if (session) session.end().catch(() => {}); video.removeEventListener('emptied', reset); if (raf) cancelAnimationFrame(raf); if (vfc) video.cancelVideoFrameCallback(vfc); if (canvas.parentNode) canvas.parentNode.classList.remove('bsp3d-on', 'bsp3d-split'); canvas.remove(); const l = gl && gl.getExtension('WEBGL_lose_context'); if (l) l.loseContext(); gl = null; }
  };
}
window.BspStereo = { supported, modes, create };
})();
