/* Better SyncPlay: picture subtitles of the Blu-ray kind ("PGS").
   These are not text but small pictures with a time. The party page fetches them as they are in the film and draws them itself.
   Otherwise the server has to press them into the picture, which means converting the whole film. */
(() => {
'use strict';
if (window.BspPgs) return;

/* The file is a row of pieces: "PG", when (1/90000 s), a kind, a length. One subtitle change is a "display set":
   what is shown where (0x16), the colours (0x14), the pictures (0x15), the end (0x80). A set with nothing in it clears the screen.
   Colours and pictures stay valid until a set says "new start", so each set remembers which ones counted at its time. */
function read(buffer) {
  const u = new Uint8Array(buffer), d = new DataView(buffer), sets = [];
  let i = 0, set = null, palettes = {}, objects = {};
  const done = () => { if (set) sets.push(set); set = null; };
  while (i + 13 <= u.length) {
    if (u[i] !== 0x50 || u[i + 1] !== 0x47) { i++; continue; }
    const pts = d.getUint32(i + 2), kind = u[i + 10], size = d.getUint16(i + 11), at = i + 13, end = at + size; i = end; if (end > u.length) break;
    if (kind === 0x16 && size >= 11) {
      done(); if (u[at + 7] & 0xC0) { palettes = {}; objects = {}; } else { palettes = { ...palettes }; objects = { ...objects }; }
      set = { t: pts / 90, w: d.getUint16(at), h: d.getUint16(at + 2), palette: u[at + 9], items: [], palettes, objects };
      let p = at + 11;
      for (let n = u[at + 10]; n > 0 && p + 8 <= end; n--) {
        const cut = u[p + 3] & 0x80, it = { id: d.getUint16(p), x: d.getUint16(p + 4), y: d.getUint16(p + 6), cut: null }; p += 8;
        if (cut && p + 8 <= end) { it.cut = [d.getUint16(p), d.getUint16(p + 2), d.getUint16(p + 4), d.getUint16(p + 6)]; p += 8; }
        set.items.push(it);
      }
    } else if (kind === 0x14 && set && size >= 2) {                     // colours: number, brightness, red part, blue part, how solid
      const old = palettes[u[at]], pal = old ? old.slice() : new Uint8Array(1024), hd = set.h >= 600;
      for (let p = at + 2; p + 5 <= end; p += 5) {
        const y = (u[p + 1] - 16) * 1.164, cr = u[p + 2] - 128, cb = u[p + 3] - 128, o = u[p] * 4;
        pal[o] = clip(hd ? y + 1.793 * cr : y + 1.596 * cr); pal[o + 1] = clip(hd ? y - 0.213 * cb - 0.533 * cr : y - 0.392 * cb - 0.813 * cr); pal[o + 2] = clip(hd ? y + 2.112 * cb : y + 2.017 * cb); pal[o + 3] = u[p + 4];
      }
      palettes[u[at]] = pal;
    } else if (kind === 0x15 && set && size >= 4) {                     // a picture, possibly in several pieces
      const id = d.getUint16(at), first = u[at + 3] & 0x80;
      if (first && size >= 11) objects[id] = { w: d.getUint16(at + 7), h: d.getUint16(at + 9), parts: [[at + 11, end]], data: null };
      else if (!first && objects[id] && !objects[id].data) objects[id].parts.push([at + 4, end]);
    } else if (kind === 0x80) done();
  }
  done();
  const bytes = o => { if (!o.data) { if (o.parts.length === 1) o.data = u.subarray(o.parts[0][0], o.parts[0][1]); else { o.data = new Uint8Array(o.parts.reduce((n, p) => n + p[1] - p[0], 0)); let n = 0; for (const p of o.parts) { o.data.set(u.subarray(p[0], p[1]), n); n += p[1] - p[0]; } } } return o.data; };

  /* Which set is on screen at this time (ms of the film), -1 for none. */
  function at(ms) {
    let a = 0, b = sets.length - 1, k = -1;
    while (a <= b) { const m = (a + b) >> 1; if (sets[m].t <= ms) { k = m; a = m + 1; } else b = m - 1; }
    return k >= 0 && sets[k].items.length && ms - sets[k].t < 60000 ? k : -1;        // one that never ends is a broken file
  }
  /* Draws a set on a canvas as large as the film's picture. Returns where on it something is, in parts of the whole. */
  function draw(k, canvas) {
    const s = sets[k], pal = s && s.palettes[s.palette]; if (!s || !s.w || !s.h) return null;
    if (canvas.width !== s.w || canvas.height !== s.h) { canvas.width = s.w; canvas.height = s.h; }
    const g = canvas.getContext('2d'); g.clearRect(0, 0, s.w, s.h); if (!pal) return null;
    const colour = new Uint32Array(pal.buffer, pal.byteOffset, 256); let x0 = s.w, y0 = s.h, x1 = 0, y1 = 0;
    for (const it of s.items) {
      const o = s.objects[it.id]; if (!o || !o.w || !o.h || o.w * o.h > 4096 * 2304) continue;
      const img = g.createImageData(o.w, o.h), px = new Uint32Array(img.data.buffer), data = bytes(o), n = data.length;
      for (let p = 0, x = 0, y = 0; p < n && y < o.h;) {                // runs of one colour, line by line
        let c = data[p++], len = 1;
        if (c === 0) {
          const b = data[p++]; if (!b) { x = 0; y++; continue; }
          len = b & 0x3F; if (b & 0x40) len = len << 8 | data[p++]; c = b & 0x80 ? data[p++] : 0;
        }
        const e = Math.min(o.w, x + len); if (colour[c] && e > x) px.fill(colour[c], y * o.w + x, y * o.w + e); x += len;
      }
      const c = it.cut || [0, 0, o.w, o.h]; g.putImageData(img, it.x - c[0], it.y - c[1], c[0], c[1], c[2], c[3]);
      x0 = Math.min(x0, it.x); y0 = Math.min(y0, it.y); x1 = Math.max(x1, it.x + c[2]); y1 = Math.max(y1, it.y + c[3]);
    }
    x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(s.w, x1); y1 = Math.min(s.h, y1);
    return x1 > x0 && y1 > y0 ? { x: x0 / s.w, y: y0 / s.h, w: (x1 - x0) / s.w, h: (y1 - y0) / s.h } : null;
  }
  return { sets, at, draw };
}
const clip = v => v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
window.BspPgs = { read };
})();
