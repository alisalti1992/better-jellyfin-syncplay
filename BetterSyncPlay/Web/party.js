(() => {
'use strict';
const $ = id => document.getElementById(id);
const code = location.pathname.replace(/\/+$/, '').split('/').pop().toLowerCase();
const api = p => `${code}/${p}`;           // relative to …/Together/p/
const video = $('video'), stage = $('stage');
const store = {
  get(k, d) { try { const v = localStorage.getItem('bsp-' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('bsp-' + k, JSON.stringify(v)); } catch { /* private window */ } }
};
const P = {
  play: '<path class="f" d="M7.5 4.6v14.8c0 .7.8 1.1 1.4.7l11-7.4a.85.85 0 0 0 0-1.4l-11-7.4c-.6-.4-1.4 0-1.4.7z"/>',
  pause: '<rect class="f" x="6" y="4.5" width="4.2" height="15" rx="1.2"/><rect class="f" x="13.8" y="4.5" width="4.2" height="15" rx="1.2"/>',
  back10: '<path d="M4.5 5v4.5H9"/><path d="M4.9 9.3A8 8 0 1 1 4 13"/><path stroke-width="1.6" d="M9.4 11v5M12.4 12.6a1.6 1.6 0 0 1 3.2 0v1.8a1.6 1.6 0 0 1-3.2 0z"/>',
  fwd10: '<path d="M19.5 5v4.5H15"/><path d="M19.1 9.3A8 8 0 1 0 20 13"/><path stroke-width="1.6" d="M8.6 11v5M11.6 12.6a1.6 1.6 0 0 1 3.2 0v1.8a1.6 1.6 0 0 1-3.2 0z"/>',
  sound: '<path d="M4 9.5v5h3.4l4.6 4v-13l-4.6 4z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/>',
  muted: '<path d="M4 9.5v5h3.4l4.6 4v-13l-4.6 4z"/><path d="m16 9.5 5 5m0-5-5 5"/>',
  prev: '<path class="f" d="M18.5 6v12l-9-6z"/><path d="M6 6v12"/>', next: '<path class="f" d="M5.5 6v12l9-6z"/><path d="M18 6v12"/>',
  cc: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M7 11.5h4M14 11.5h3M7 15h2M12 15h5"/>',
  tune: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  full: '<path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1"/>',
  back: '<path d="M19 12H5.5M11.5 6l-6 6 6 6"/>', close: '<path d="m6 6 12 12M18 6 6 18"/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 12.5h9.4L17.5 7M10.3 11v5M13.7 11v5"/>'
};
const icon = (el, n) => { if (el.dataset.now !== n) { el.dataset.now = n; el.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${P[n]}</svg>`; } };
for (const e of document.querySelectorAll('[data-icon]')) icon(e, e.dataset.icon);
const COLOURS = ['#c792ea', '#7fc8f8', '#ffb86b', '#8fe0a8', '#ff9eb5', '#f3e08a', '#9fb4ff', '#6fe0d2'];
const seen = [];                                    // everyone gets the next colour, so neighbours never look alike
const colour = n => { let i = seen.indexOf(n); if (i < 0) i = seen.push(n) - 1; return COLOURS[i % COLOURS.length]; };
const face = (n, cls = '') => { const f = document.createElement('span'); f.className = 'face ' + cls; f.style.setProperty('--c', colour(n)); f.textContent = ([...n.trim()][0] || '?').toUpperCase(); f.title = n; return f; };
const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props || {}); e.append(...kids.filter(k => k !== null && k !== undefined && k !== '')); return e; };

let me = null, state = null, media = null, events = null, hls = null;
let choice = { version: null, audio: null, subtitle: null, burn: null };
let loaded = { item: null, version: null, offset: 0, speed: 1, shift: 0, mode: '', reasons: '' };
let loadId = 0, retries = 0, switching = false;
let nudge = 0, subDelay = 0, subSize = store.get('size', 0), quality = store.get('quality', '');
let cues = [], dragging = false, tab = 'version';

// ---------- server calls ----------
let token = (() => {
  try {
    const own = sessionStorage.getItem('bsp-token'); if (own) return own;
    const c = JSON.parse(localStorage.getItem('jellyfin_credentials') || '{}');
    const s = (c.Servers || []).filter(x => x.AccessToken).sort((a, b) => (b.DateLastAccessed || 0) - (a.DateLastAccessed || 0))[0];
    return s ? s.AccessToken : null;
  } catch { return null; }
})();
async function call(path, body, signed) {
  const headers = { 'Content-Type': 'application/json' };
  if (token && (signed || !me)) headers.Authorization = `MediaBrowser Token="${token}"`;
  return fetch(path, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
}
async function signIn(user, pass) {
  let id = store.get('device', null); if (!id) store.set('device', id = 'bsp-' + Math.random().toString(36).slice(2));
  const r = await fetch('../../Users/AuthenticateByName', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `MediaBrowser Client="Better SyncPlay", Device="Browser", DeviceId="${id}", Version="1"` }, body: JSON.stringify({ Username: user, Pw: pass }) });
  if (!r.ok) return false;
  token = (await r.json()).AccessToken; try { sessionStorage.setItem('bsp-token', token); } catch { /* private window */ }
  return true;
}
const mine = p => api(`${me.key}/${p}`);

// ---------- shared clock ----------
// Several quick questions; the one with the shortest round trip gives the best estimate of the server's clock.
const clock = {
  offset: 0, rtt: Infinity,
  now() { return performance.timeOrigin + performance.now() + this.offset; },
  async sync(n) {
    const got = [];
    for (let i = 0; i < n; i++) {
      try {
        const a = performance.now();
        const r = await fetch('../time', { cache: 'no-store' });
        const b = performance.now();
        const t = (await r.json()).now;
        got.push({ rtt: b - a, offset: t - (performance.timeOrigin + (a + b) / 2) });
      } catch { /* try again */ }
    }
    got.sort((x, y) => x.rtt - y.rtt);
    const best = got[0];
    if (!best) return;
    // Move gently after the first time, so one odd answer cannot make the film jump.
    if (this.rtt === Infinity || Math.abs(best.offset - this.offset) > 250) this.offset = best.offset;
    else this.offset += (best.offset - this.offset) * (best.rtt <= this.rtt * 1.5 ? 0.5 : 0.15);
    this.rtt = Math.min(best.rtt, this.rtt === Infinity ? best.rtt : this.rtt * 1.2);
  }
};

// ---------- where the film should be ----------
const running = () => state && state.playing && !state.holding;
const partyMs = () => !state ? 0 : Math.min(state.durationMs || Infinity, running() ? state.posMs + Math.max(0, clock.now() - state.atMs) : state.posMs);
const wantMs = () => loaded.offset + loaded.speed * partyMs() + nudge - loaded.shift;
const filmAt = sec => (sec * 1000 + loaded.shift - loaded.offset) / loaded.speed;      // the other way round
// Up to 0.5% the sound is simply resampled (cleanest); beyond that the browser keeps the pitch.
function setRate(r) { const keep = Math.abs(r - 1) > 0.005; if (video.preservesPitch !== keep) video.preservesPitch = keep; if (Math.abs(video.playbackRate - r) > 0.0004) video.playbackRate = r; }

// ---------- keeping in step ----------
// Small differences are closed by playing up to 8% faster or slower (the pitch stays the same, nobody notices).
// Only a big difference makes the picture jump.
const sync = { correcting: false, lead: 250, aimed: 0, fresh: false, again: false, tries: 0, lastSeek: 0, target: -1, drift: null, avg: [] };
function jump(ms, lead = 0) {
  const sec = Math.max(0, (ms + lead) / 1000);
  sync.lastSeek = performance.now(); sync.target = sec; sync.aimed = lead; sync.fresh = lead > 0; sync.avg = [];
  setRate(loaded.speed); sync.correcting = false;
  try { video.currentTime = Math.min(sec, isFinite(video.duration) ? Math.max(0, video.duration - 0.05) : sec); } catch { /* not loaded yet */ }
}
function tick() {
  if (!state || !me || switching || video.readyState < 1 || phone.busy()) return;
  const want = wantMs(), at = video.currentTime * 1000, diff = at - want, since = performance.now() - sync.lastSeek;
  if (!running() || clock.now() < state.atMs) {
    if (!video.paused) video.pause();
    sync.drift = null; sync.avg = []; sync.tries = 0;
    if (Math.abs(diff) > 45 && !video.seeking && since > 300 && want / 1000 < (video.duration || Infinity)) jump(want);
    return;
  }
  if (video.ended || (isFinite(video.duration) && want / 1000 >= video.duration - 0.1)) { sync.drift = null; return; }
  if (video.paused) start();
  if (video.seeking || video.readyState < 3 || video.paused) return;
  sync.avg.push(diff); if (sync.avg.length > 5) sync.avg.shift();
  const d = [...sync.avg].sort((a, b) => a - b)[sync.avg.length >> 1], abs = Math.abs(d);
  sync.drift = d;
  if (sync.fresh && sync.avg.length >= 3) {
    // The first look after a jump tells how long jumping really takes here. If we landed far off, aim once more.
    sync.fresh = false; sync.lead = Math.max(20, Math.min(4000, sync.aimed - d));
    if (abs > 300 && sync.tries++ < 3) { jump(want, sync.lead); return; }
    sync.tries = 0;
  }
  if (sync.again && sync.avg.length >= 3) {
    // A skip made in Apple's player lands a little beside the others. Line up once, as after our own jumps.
    sync.again = false; if (abs > 300) { sync.tries = 0; jump(want, sync.lead); return; }
  }
  if (abs > 1500 && since > 2500) { sync.tries = 0; jump(want, sync.lead); return; }
  if (sync.correcting ? abs < 12 : abs < 40) { if (sync.correcting) { setRate(loaded.speed); sync.correcting = false; } return; }
  sync.correcting = true;
  setRate(loaded.speed * (1 - Math.max(-0.08, Math.min(0.08, d / 1500))));
}
let blocked = false;
function start() {
  const p = video.play();
  if (p) p.then(() => { blocked = false; }).catch(e => {
    if (e.name === 'NotAllowedError' && !blocked) { blocked = true; toast('Your browser blocked playback. Tap the picture once.', 8000); }
  });
}

// ---------- full screen on an iPhone ----------
// An iPhone lets only the film itself fill the screen, in Apple's player. Pausing and skipping there counts for the
// whole party, like our own buttons, and the subtitles are handed over because that player shows nothing of this page.
const phone = {
  can: typeof video.webkitEnterFullscreen === 'function', until: 0, at: 0, since: 0, asked: 0, track: null, timer: 0, skipped: false,
  on() { return !!video.webkitDisplayingFullscreen && !document.fullscreenElement && !document.webkitFullscreenElement; },
  busy() {
    const now = performance.now(), b = now < this.until; if (!b && !video.seeking) this.at = video.currentTime;
    if (this.track && this.track.mode === 'showing' && !video.webkitDisplayingFullscreen && now - this.asked > 3000) this.subs(false);      // closed without a word, or never opened
    return b;
  },
  mine() { return this.on() && !switching && state && !$('play').disabled && performance.now() - this.since > 900; },
  open() {
    if (three.view && three.view.mode !== 'off') { toast('An iPhone cannot show 3D films full screen. Turn it sideways for the biggest picture.', 6000); return; }
    this.subs(true);
    try { video.webkitEnterFullscreen(); } catch { this.subs(false); toast('The film is still loading. Try again in a moment.'); }
  },
  subs(show) {
    if (this.track) { this.track.mode = 'hidden'; for (const c of [...(this.track.cues || [])]) this.track.removeCue(c); this.track.mode = 'disabled'; }
    if (!show || !choice.subtitle || !cues.length || !window.VTTCue) return;
    const from = media.versions.find(v => v.id === choice.subtitle.split(':')[0]) || {};
    const at = ms => (loaded.offset + loaded.speed * (ms + subDelay - (from.offsetMs || 0)) / (from.speed || 1) - loaded.shift) / 1000;
    this.track = this.track || video.addTextTrack('subtitles', 'Subtitles', 'en'); this.track.mode = 'showing'; this.asked = performance.now();
    for (const c of cues) if (at(c.b) > 0) this.track.addCue(new VTTCue(Math.max(0, at(c.a)), at(c.b), c.text.replace(/&/g, '&amp;').replace(/</g, '&lt;')));
  },
  // Apple's player also pauses while it closes. Only a pause that stays, with the player still open, is meant for the party.
  pressed(what) {
    this.until = performance.now() + 1600; clearTimeout(this.timer);
    this.timer = setTimeout(() => { if (this.on() && video.paused === (what === 'pause') && state.playing === (what === 'pause')) cmd(what); this.until = performance.now() + 500; }, 600);
  }
};
video.addEventListener('webkitbeginfullscreen', () => { phone.since = performance.now(); phone.subs(true); });
video.addEventListener('webkitendfullscreen', () => { clearTimeout(phone.timer); phone.until = performance.now() + 400; phone.subs(false); wake(); });
video.addEventListener('pause', () => { if (phone.mine() && running() && !video.ended) phone.pressed('pause'); });
video.addEventListener('play', () => { if (phone.mine() && !state.playing) phone.pressed('play'); });
video.addEventListener('seeking', () => { if (phone.mine() && Math.abs(video.currentTime - sync.target) > 0.5 && Math.abs(video.currentTime - phone.at) > 1.5) { phone.skipped = true; phone.until = performance.now() + 4000; } });
video.addEventListener('seeked', () => { if (!phone.skipped) return; phone.skipped = false; phone.until = performance.now() + 1200; if (phone.mine()) { cmd('seek', filmAt(video.currentTime)); sync.again = true; sync.avg = []; } });

// ---------- telling the server ----------
let lastReport = 0, lastReady = null, lateSince = 0;
function report(force) {
  if (!me || !state) return;
  let ready = !switching && loaded.item === state.itemId && video.readyState >= 3 && !video.seeking && !video.error;
  if (!running() && ready && isFinite(video.duration)) ready = Math.abs(video.currentTime * 1000 - wantMs()) < 200 || wantMs() / 1000 >= video.duration - 0.2;
  // A hiccup shorter than 0.6 s is nobody else's business.
  if (!ready && lastReady && running()) { lateSince = lateSince || performance.now(); if (performance.now() - lateSince < 600) return; }
  if (ready) lateSince = 0;
  if (!force && ready === lastReady && performance.now() - lastReport < 2500) return;
  lastReady = ready; lastReport = performance.now();
  call(mine('report'), { Epoch: state.epoch, Ready: ready, Busy: switching, Drift: sync.drift === null ? null : Math.round(sync.drift), Watching: watching() })
    .then(r => { if (r.status === 404) rejoin(); }).catch(() => {});
}
const watching = () => {
  const v = version(); if (!v) return null;
  const a = v.audio.find(x => x.index === choice.audio), s = subs().find(x => x.key === (choice.subtitle || (choice.burn !== null ? `${v.id}:${choice.burn}` : '')));
  return [...new Set([label(v), a && lang(a.language), s && s.name + ' subtitles'].filter(Boolean))].join(' · ');
};
const version = () => media && media.versions.find(v => v.id === choice.version);

// ---------- loading a version ----------
const can = t => { try { return (window.MediaSource && MediaSource.isTypeSupported(t)) || (window.ManagedMediaSource && ManagedMediaSource.isTypeSupported(t)) || video.canPlayType(t) !== ''; } catch { return false; } };
const caps = {
  Video: [can('video/mp4; codecs="avc1.640029"') && 'h264', can('video/mp4; codecs="hvc1.1.6.L120.90"') && 'hevc', can('video/mp4; codecs="av01.0.08M.08"') && 'av1', can('video/webm; codecs="vp9"') && 'vp9'].filter(Boolean),
  Audio: [can('audio/mp4; codecs="mp4a.40.2"') && 'aac', can('audio/mpeg') && 'mp3', can('audio/mp4; codecs="ac-3"') && 'ac3', can('audio/mp4; codecs="ec-3"') && 'eac3', can('audio/mp4; codecs="opus"') && 'opus', can('audio/mp4; codecs="flac"') && 'flac'].filter(Boolean),
  TenBit: can('video/mp4; codecs="hvc1.2.4.L120.90"'),
  Hdr: !!(window.matchMedia && matchMedia('(dynamic-range: high)').matches)
};
async function load(forceHls) {
  const v = version(); if (!v || !state) return;
  const id = ++loadId, item = state.itemId;
  switching = true; lastReady = lastReady ? null : lastReady; report(true); paintWait();
  let r;
  try {
    r = await call(mine('play'), { VersionId: v.id, AudioIndex: choice.audio, BurnIndex: choice.burn, MaxBitrate: quality ? +quality : null, ForceHls: !!forceHls, Caps: caps });
  } catch { r = null; }
  if (id !== loadId) return;
  if (!r || !r.ok) {
    if (retries++ < 4) { setTimeout(() => id === loadId && load(forceHls), 1500 * retries); return; }
    switching = false; toast(r && r.status === 502 ? (await r.text()).replace(/^"|"$/g, '') : 'The film did not load. Check your connection and pick the version again.', 9000); return;
  }
  const how = await r.json();
  if (id !== loadId) return;
  if (hls) { hls.destroy(); hls = null; }
  loaded = { item, version: v.id, offset: v.offsetMs || 0, speed: v.speed || 1, shift: 0, mode: how.mode, reasons: how.reasons };
  const at = Math.max(0, wantMs()) / 1000, url = api(how.url); three.film(v, how.mode === 'direct' || !!(window.Hls && Hls.isSupported()));
  const ready = () => { if (id !== loadId) return; switching = false; sync.tries = 0; jump(wantMs(), running() ? sync.lead : 0); paintTech(); };
  if (how.mode === 'direct' || !(window.Hls && Hls.isSupported())) {
    video.src = url; video.addEventListener('loadedmetadata', ready, { once: true }); video.load();
  } else {
    hls = new Hls({ startPosition: at, maxBufferLength: 40, maxMaxBufferLength: 90, backBufferLength: 60, maxBufferHole: 0.5, fragLoadPolicy: { default: { maxTimeToFirstByteMs: 60000, maxLoadTimeMs: 120000, timeoutRetry: { maxNumRetry: 4, retryDelayMs: 500, maxRetryDelayMs: 4000 }, errorRetry: { maxNumRetry: 8, retryDelayMs: 800, maxRetryDelayMs: 8000 } } } });
    // A converted stream that starts in the middle is placed by the decoding time of its first picture, which is a few
    // pictures early. Without this, whoever joins late would be 40 to 80 ms behind for the whole film.
    hls.on(Hls.Events.INIT_PTS_FOUND, (_, d) => {
      const ms = d.initPTS / d.timescale * 1000;
      if (id !== loadId || !(Math.abs(ms) < 500)) return;
      loaded.shift = ms; if (!switching && !running()) jump(wantMs());
    });
    hls.on(Hls.Events.ERROR, (_, d) => {
      if (!d.fatal || id !== loadId) return;
      if (d.type === Hls.ErrorTypes.MEDIA_ERROR && retries++ < 3) hls.recoverMediaError();
      else if (retries++ < 6) setTimeout(() => id === loadId && load(forceHls), 1500);
      else toast('The film stopped loading. Pick the version again to retry.', 9000);
    });
    hls.loadSource(url); hls.attachMedia(video);
    video.addEventListener('loadedmetadata', ready, { once: true });
  }
}
video.addEventListener('error', () => {
  if (!video.error || hls) return;
  if (loaded.mode === 'direct') load(true);        // the browser refused the file itself: ask for a converted stream
  else if (retries++ < 5) setTimeout(() => load(true), 1500);
});
video.addEventListener('playing', () => { retries = 0; });

const NAMES = (() => { try { return new Intl.DisplayNames(['en'], { type: 'language' }); } catch { return null; } })();
const THREE = { eng: 'en', tha: 'th', jpn: 'ja', kor: 'ko', chi: 'zh', zho: 'zh', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', spa: 'es', ita: 'it', rus: 'ru', por: 'pt', ara: 'ar', hin: 'hi', vie: 'vi', ind: 'id', may: 'ms', msa: 'ms' };
const lang = c => { if (!c || c === 'und') return ''; const k = THREE[c.toLowerCase()] || c; try { return NAMES ? NAMES.of(k) : k; } catch { return c; } };
const option = (value, text) => { const o = document.createElement('option'); o.value = value; o.textContent = text; return o; };

async function getMedia() {
  const r = await call(mine('media')); if (!r.ok) return false;
  const m = await r.json(); media = m; return true;
}
async function openItem() {
  if (!await getMedia()) return;
  const wantLang = store.get('lang', null), wantSub = store.get('sublang', null);
  const label = store.get('version', null);
  const v = media.versions.find(x => label && x.name === label) || media.versions[0];
  if (!v) { toast('This film has no playable file.', 9000); return; }
  choice.version = v.id;
  const a = v.audio.find(x => wantLang && x.language === wantLang) || v.audio.find(x => x.isDefault) || v.audio[0];
  choice.audio = a ? a.index : null; choice.subtitle = null; choice.burn = null; nudge = 0; subDelay = 0; cues = []; pic.set(null);
  paintOptions();
  const s = wantSub && (subs().find(x => x.lang === wantSub && !x.burn && !x.pic) || subs().find(x => x.lang === wantSub && x.pic)); if (s) await pickSubtitle(s.key, false);
  $('prevEp').hidden = !(me.host && media.prev); $('nextEp').hidden = !(me.host && media.next); $('nextName').textContent = media.next || '';
  retries = 0; load(); waitForOffsets();
}
async function waitForOffsets() {                   // the server is still comparing the versions' sound
  const item = state.itemId;
  for (let i = 0; i < 90 && media && media.versions.some(v => v.checking) && item === state.itemId; i++) {
    await new Promise(r => setTimeout(r, 2000));
    if (item !== state.itemId || !await getMedia()) return;
    const v = version(); if (v && loaded.version === v.id && (loaded.offset !== (v.offsetMs || 0) || loaded.speed !== (v.speed || 1))) { loaded.offset = v.offsetMs || 0; loaded.speed = v.speed || 1; setRate(loaded.speed); }
    paintOptions();
  }
}

// ---------- subtitles ----------
const NOISE = /^(subrip|srt|ass|ssa|webvtt|vtt|mov_text|ttml|pgssub|dvdsub|dvbsub|external|default|forced|text)$/i;
const words = (t, l) => (t || '').split(' - ').filter(x => x && !NOISE.test(x.trim()) && x.trim().toLowerCase() !== (l || '').toLowerCase()).join(' · ');
function subs() {
  const v = version(), list = []; if (!v) return list;
  for (const x of [v, ...media.versions.filter(y => y !== v)]) for (const s of x.subtitles) {
    const l = lang(s.language), name = l || words(s.title) || 'Unknown language';
    const own = !s.text && pic.can && /^pgs/i.test(s.codec || '');      // Blu-ray picture subtitles: this page draws them itself
    if (!s.text && !own && x !== v) continue;      // the others the server has to add to the picture, which it can only do inside their own file
    list.push({ key: `${x.id}:${s.index}`, name, lang: s.language || '', burn: s.text || own ? null : s.index, pic: own, more: [l && words(s.title, l), s.forced && 'signs and songs only', x !== v && `from ${label(x)}`, !s.text && (own ? 'picture subtitles' : 'picture subtitles, the server adds them')].filter(Boolean).join(' · ') });
  }
  return list;
}
async function pickSubtitle(key, remember) {
  const s = subs().find(x => x.key === key), had = choice.burn;
  cues = []; pic.set(null); choice.subtitle = null; choice.burn = null;
  if (remember) store.set('sublang', s ? s.lang || null : null);
  if (s && s.burn !== null) choice.burn = s.burn;
  else if (s) {
    choice.subtitle = key;
    if (s.pic && pic.kept.key === key) pic.set(pic.kept.data);
    else {
      // The first time the server has to read them out of the film, which for a long film takes a while.
      const slow = s.pic ? setTimeout(() => toast('Getting the subtitles out of the film. The first time this can take a minute or two.', 9000), 2500) : 0;
      const [v, i] = key.split(':'), r = await call(mine(`sub/${v}/${i}`)).catch(() => null), got = r && r.ok ? await (s.pic ? r.arrayBuffer() : r.text()).catch(() => null) : null;
      clearTimeout(slow); if (choice.subtitle !== key) return;
      if (got === null) toast(s.pic ? 'These subtitles are not ready yet. Choose them again in a minute.' : 'These subtitles did not load.');
      else if (s.pic) { const data = BspPgs.read(got); if (data.sets.length) { pic.kept = { key, data }; pic.set(data); } else toast('These subtitles did not load.'); }
      else cues = parse(got);
    }
  }
  if (had !== choice.burn && remember !== false) load();
  $('openSubs').setAttribute('aria-pressed', String(!!s)); paintOptions(); lastReport = 0; if (phone.on()) phone.subs(true);
}
function parse(text) {
  const out = [], sec = s => { const p = s.trim().split(':').map(Number); return p.reduce((a, b) => a * 60 + b, 0); };
  for (const block of text.replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = block.split('\n'), at = lines.findIndex(l => l.includes('-->')); if (at < 0) continue;
    const [a, b] = lines[at].split('-->'); const body = lines.slice(at + 1).join('\n').replace(/<[^>]*>/g, '').replace(/\{\\[^}]*\}/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
    if (body) out.push({ a: sec(a) * 1000, b: sec(b.trim().split(/\s/)[0]) * 1000, text: body });
  }
  return out;
}
let shown = '';
function paintSubs() {
  let text = '', t = null;
  if (choice.subtitle && (cues.length || pic.data) && video.readyState > 0) {
    // Subtitles from another version run in that version's time.
    const from = media.versions.find(v => v.id === choice.subtitle.split(':')[0]);
    const film = filmAt(video.currentTime);
    t = (from ? (from.offsetMs || 0) + (from.speed || 1) * film : film) - subDelay;
    text = cues.filter(c => t >= c.a && t < c.b).map(c => c.text).join('\n');
  }
  if (text !== shown) { shown = text; $('subs').firstChild.textContent = text; }
  pic.paint(t);
}
// Where a picture of this shape lies in a box of that shape, in parts of the box.
const fit = (box, shape) => shape > box ? { x: 0, w: 1, h: box / shape, y: (1 - box / shape) / 2 } : { y: 0, h: 1, w: shape / box, x: (1 - shape / box) / 2 };
/* Picture subtitles (PGS). pgs.js reads them; here they are drawn on a page as large as the film's picture, which lies over the film.
   An iPhone shows films full screen in Apple's own player, where a page cannot draw: there the server still adds them. */
const pic = {
  can: !!window.BspPgs && !(phone.can && !stage.requestFullscreen && !stage.webkitRequestFullscreen),
  data: null, kept: {}, page: $('subPic'), at: -2, box: null, stamp: 0, placed: false,
  set(data) { this.data = data; this.at = -2; this.box = null; this.page.hidden = true; this.stamp++; },
  paint(t) {
    if (!this.data) return;
    const k = t === null ? -1 : this.data.at(t);
    if (k !== this.at) { this.at = k; this.box = k < 0 ? null : this.data.draw(k, this.page); this.stamp++; this.page.hidden = !this.box; this.placed = false; }
    if (!this.box || this.placed) return;
    // as wide as the film's picture and around its middle (a film cut to a wide strip still has subtitles made for the full height)
    const f = fit(video.offsetWidth / video.offsetHeight, this.shape()), w = video.offsetWidth * f.w, h = w * this.page.height / this.page.width, s = this.page.style;
    s.left = video.offsetLeft + video.offsetWidth * f.x + 'px'; s.top = video.offsetTop + video.offsetHeight * (f.y + f.h / 2) - h / 2 + 'px'; s.width = w + 'px'; s.height = h + 'px'; this.placed = true;
  },
  shape: () => video.videoWidth / video.videoHeight || 16 / 9,
  // for the 3D views, which draw the subtitles into each eye: the page, where it lies in a view of that shape, and where on it something is
  eyes(mode, view) {
    const p = this.shape(), tall = p / (this.page.width / this.page.height), to = mode === 'vr' ? { x: 0, y: 0, w: 1, h: 1 } : fit(mode === 'sbs' ? view / 2 : view, p);
    return { canvas: this.page, rect: [to.x, to.y + (1 - tall) / 2 * to.h, to.w, tall * to.h], band: this.box, stamp: this.stamp };
  }
};
if (window.ResizeObserver) new ResizeObserver(() => { pic.placed = false; }).observe(video);
video.addEventListener('resize', () => { pic.placed = false; });

// ---------- 3D ----------
// Films that hold the left and the right eye as alternating pictures (frame-sequential 3D). fs3d.js takes them apart.
const three = {
  view: null,
  film(v, exact) {
    if (!this.view) return;
    this.view.source({ fps: v.fps, exact, hint: /\b3-?d\b|fs3d|frame.?(seq|alt)/i.test(`${v.name} ${v.videoTitle || ''}`) });
    if (this.view.is3d) this.found(); else { if (this.view.mode !== 'off') this.view.set('off'); this.paint(); }
  },
  found() {
    const old = store.get('3d', null); if (!this.view.vr && this.view.mode !== (old || 'flat')) this.view.set(old || 'flat');
    if (!old) toast('This is a 3D film. Press 3D to choose how you see it.', 7000);
    this.paint();
  },
  async pick(k) {
    if (k !== 'vr') store.set('3d', k);
    if (!await this.view.set(k)) toast(k === 'vr' ? 'The headset did not start. Try again.' : 'This browser cannot show 3D.');
    this.paint();
  },
  paint() {
    const on = !!this.view && this.view.is3d; $('three').hidden = $('threeBox').hidden = !on; if (!on) return;
    choices($('threes'), 'three', BspStereo.modes(), this.view.mode, k => this.pick(k)); $('threeSwap').checked = this.view.swap;
  }
};
if (window.BspStereo && BspStereo.supported) {
  three.view = BspStereo.create(video, {
    shift: () => loaded.shift,
    overlay: m => {
      if (m === 'vr') paintSubs(); if (!/^(vr|half|sbs)$/.test(m)) return null;
      if (pic.box) { const c = three.view.canvas; return pic.eyes(m, c.clientWidth / c.clientHeight || pic.shape()); }
      return shown ? { text: shown, box: $('subBox').checked, size: 1 + subSize * 0.15 } : null;
    },
    control: (k, v) => { if (k === 'seek') { if (!$('play').disabled) cmd('seek', v * 1000); return; } const b = $({ toggle: 'play' }[k] || k); if (!b.disabled) b.click(); },
    state: () => ({ paused: !state || !state.playing, time: partyMs() / 1000, duration: state ? (state.durationMs || 0) / 1000 : 0, can: !$('play').disabled }),
    onswap: v => { store.set('3dswap', v); $('threeSwap').checked = v; },
    on3d: () => three.found(), onchange: () => three.paint(),
    onslow: () => toast('This device is too slow for this 3D film, so you see it flat.', 7000)
  });
  three.view.swap = store.get('3dswap', false);
  addEventListener('bsp-headset', () => three.paint());
}

// ---------- drawing ----------
const time = ms => { const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0'); };
const label = v => v.id === media.itemId && media.versions.length > 1 ? 'Main version' : v.name;
const size = v => !v.height ? '' : v.width >= 3800 ? '4K' : v.width >= 1900 ? '1080p' : v.width >= 1270 ? '720p' : v.height + 'p';
function choices(box, name, list, current, pick) {
  const old = box.contains(document.activeElement);
  box.replaceChildren(...list.map(o => {
    const i = el('input', { type: 'radio', name, value: o.key, checked: o.key === current, disabled: list.length < 2 }); i.onchange = () => pick(o.key);
    return el('label', { className: 'opt' }, i, el('i'), el('span', {}, el('b', { textContent: o.name }), o.more ? el('small', { textContent: o.more }) : null));
  }));
  if (old) { const c = box.querySelector(':checked'); if (c) c.focus(); }
}
function timing(v) {
  if (v.checking) return 'lining it up with the others…';
  if (v.note) return v.note;
  const f = []; if (Math.abs(v.speed - 1) > 1e-5) f.push('speed matched'); if (Math.abs(v.offsetMs) > 400) f.push(`starts ${(Math.abs(v.offsetMs) / 1000).toFixed(1)} s ${v.offsetMs > 0 ? 'later' : 'earlier'}, corrected`);
  return f.join(', ');
}
function paintOptions() {
  const v = version(); if (!v) return;
  choices($('versions'), 'version', media.versions.map(x => ({ key: x.id, name: label(x), more: [[...new Set(x.audio.map(a => lang(a.language)).filter(Boolean))].slice(0, 3).join(', '), size(x), time(x.durationMs), timing(x)].filter(Boolean).join(' · ') })), choice.version, pickVersion);
  $('audioHead').hidden = $('audios').hidden = v.audio.length < 2;
  choices($('audios'), 'audio', v.audio.map(a => { const l = lang(a.language); return { key: a.index, name: l || words(a.title) || 'Sound ' + a.index, more: l && words(a.title, l) }; }), choice.audio, pickAudio);
  const s = subs();
  choices($('subtitles'), 'subtitle', [{ key: '', name: s.length ? 'Off' : 'No subtitles for this film' }, ...s], choice.subtitle || (choice.burn !== null ? `${v.id}:${choice.burn}` : ''), k => pickSubtitle(k, true));
  if (!$('qualities').childElementCount) $('qualities').append(...[['', 'Original'], ['8000000', '8 Mbit/s'], ['4000000', '4 Mbit/s'], ['2000000', '2 Mbit/s'], ['1000000', 'Slow connection']].map(([k, n]) => { const i = el('input', { type: 'radio', name: 'quality', value: k, checked: k === quality }); i.onchange = () => pickQuality(k); return el('label', {}, i, n); }));
  paintSteps();
}
function paintSteps() {
  $('sizeOut').textContent = 100 + subSize * 15 + '%'; $('subs').style.fontSize = `calc(${(1 + subSize * 0.15).toFixed(2)} * clamp(18px, 3vw, 46px))`;
  const s = ms => (ms > 0 ? '+' : '') + (ms / 1000).toFixed(ms % 1000 ? (ms % 100 ? 2 : 1) : 0) + ' s';
  $('delayOut').textContent = s(subDelay); $('nudgeOut').textContent = s(nudge); $('subs').className = $('subBox').checked ? 'box' : '';
}
function paintTech() {
  const why = (loaded.reasons || '').toLowerCase();
  $('tech').textContent = loaded.mode === 'direct' ? 'You get the original file.' : /video|bitrate|subtitle/.test(why) ? 'The server converts this version for your browser.' : 'You get the original picture, repackaged for your browser.';
}
function paintWait() {
  let t = '', who = '';
  if (state && state.holding && state.waitingFor.length) { who = state.waitingFor[0]; t = 'Waiting for ' + state.waitingFor.join(', '); }
  else if (switching) t = 'Loading';
  else if (running() && clock.now() > state.atMs + 700 && (video.readyState < 3 || video.seeking)) t = 'Loading';
  $('waitText').textContent = t; $('wait').hidden = !t;
  $('waitFace').textContent = who ? [...who][0].toUpperCase() : ''; $('waitFace').style.setProperty('--c', who ? colour(who) : 'transparent');
  const end = state && state.durationMs > 0 && partyMs() >= state.durationMs - 1500;
  $('nextCard').hidden = !(end && me && me.host && media && media.next && !state.playing);
  $('big').hidden = !!t || !state || state.playing || $('play').disabled || !$('nextCard').hidden;
}
const how = m => { const d = m.drift === null ? null : Math.abs(m.drift); return !m.online ? ['Away', ''] : !m.ready ? ['Loading', 'off'] : d === null ? ['Ready', 'good'] : d < 100 ? ['In sync', 'good'] : [(d / 1000).toFixed(1) + ' s off', 'off']; };
function paint() {
  if (!state) return;
  document.title = $('title').textContent = state.title;
  $('total').textContent = time(state.durationMs);
  const allowed = me.host || state.everyoneControls, here = state.members.filter(m => m.online);
  for (const b of ['play', 'back', 'fwd', 'seek']) $(b).disabled = !allowed;
  icon($('play'), state.playing ? 'pause' : 'play'); $('play').setAttribute('aria-label', state.playing ? 'Pause for everyone' : 'Play for everyone');
  $('hostBox').hidden = !me.host; $('optControl').checked = state.everyoneControls; $('optWait').checked = state.waitForAll; $('optGuests').checked = state.allowGuests;
  $('faces').replaceChildren(...here.slice(0, 4).map(m => face(m.name, how(m)[1])), ...(here.length > 4 ? [el('span', { className: 'face', textContent: '+' + (here.length - 4) })] : []));
  $('faces').setAttribute('aria-label', `${here.length} watching: ${here.map(m => m.name).join(', ')}`);
  $('members').replaceChildren(...state.members.map(m => { const [t, c] = how(m); return el('li', {}, face(m.name, c), el('span', {}, m.name + (m.id === me.id ? ' (you)' : ''), el('small', { textContent: [m.host && 'Host', m.watching].filter(Boolean).join(' · ') })), el('em', { className: c, textContent: t })); }));
  if (!offline) {
    const good = here.every(m => how(m)[1] === 'good');
    $('status').textContent = here.length < 2 ? 'Only you so far. Send the invite link.' : !state.playing ? `${here.length} watching, paused` : good ? `${here.length} watching, all in sync` : `${here.length} watching`;
    $('status').className = here.length > 1 && state.playing && good ? 'good' : '';
  }
  paintWait();
}
let offline = false;
function bar() {
  const s = $('seek'); s.style.setProperty('--p', s.value / 10 + '%');
  let end = 0; for (let i = 0; i < video.buffered.length; i++) if (video.buffered.start(i) <= video.currentTime + 1) end = Math.max(end, video.buffered.end(i));
  s.style.setProperty('--b', state.durationMs ? Math.min(100, filmAt(end) / state.durationMs * 100) + '%' : '0%');
}
function frame() {
  if (state && !dragging) { const p = partyMs(); $('now').textContent = time(p); $('seek').value = state.durationMs ? p / state.durationMs * 1000 : 0; bar(); }
  paintSubs(); requestAnimationFrame(frame);
}
function toast(t, ms = 3500) { const d = el('div', { textContent: t }); $('toasts').append(d); while ($('toasts').childElementCount > 3) $('toasts').firstChild.remove(); setTimeout(() => d.remove(), ms); }
function flash(n) { const f = $('flash'); icon(f, n); f.classList.remove('on'); void f.offsetWidth; f.classList.add('on'); }

// ---------- live connection ----------
function listen() {
  if (events) events.close();
  events = new EventSource(mine('events'));
  events.addEventListener('state', e => {
    const old = state; state = JSON.parse(e.data); offline = false;
    if (!old || old.itemId !== state.itemId) openItem();
    if (old && old.epoch !== state.epoch) { lastReady = null; sync.avg = []; if (loaded.item === state.itemId && !switching) jump(wantMs()); }
    paint(); tick(); setTimeout(() => report(), 0);
  });
  events.addEventListener('did', e => {
    const d = JSON.parse(e.data), self = d.by === me.id;
    if (self) { if (d.what !== 'seek') flash(d.what); } else toast(`${d.name} ${{ play: 'pressed play', pause: 'paused', seek: 'skipped to ' + time(d.posMs) }[d.what]}`, 2600);
  });
  events.addEventListener('ended', () => { events.close(); me = null; if (hls) hls.destroy(); video.removeAttribute('src'); video.load(); closed('This party has ended'); });
  events.onerror = () => { offline = true; $('status').textContent = 'Connection lost, trying again'; $('status').className = 'bad'; if (events.readyState === 2) setTimeout(rejoin, 1500); };
}
let joining = false;
async function rejoin() {
  if (joining || !me) return; joining = true;
  try {
    const r = await call(api('join'), { Name: me.name, HostKey: store.get('host-' + code, null) }, true);
    if (r.ok) { me = await r.json(); listen(); if (loaded.item) load(loaded.mode === 'hls'); } else if (r.status === 404) closed('This party has ended'); else setTimeout(rejoin, 3000);
  } catch { setTimeout(rejoin, 3000); } finally { joining = false; }
}
const cmd = async (Type, PosMs) => { const r = await call(mine('cmd'), { Type, PosMs }).catch(() => null); if (!r) toast('No connection.'); else if (r.status === 403) toast('Only the host can do that in this party.'); else if (r.status === 404) rejoin(); };

// ---------- choosing ----------
function pickVersion(id) {
  choice.version = id; const v = version(); store.set('version', v.name);
  const l = store.get('lang', null), a = v.audio.find(x => l && x.language === l) || v.audio.find(x => x.isDefault) || v.audio[0];
  choice.audio = a ? a.index : null; choice.burn = null; nudge = 0;
  paintOptions(); retries = 0; load();
}
function pickAudio(i) { choice.audio = i; const a = version().audio.find(x => x.index === i); store.set('lang', a && a.language || null); retries = 0; load(); }
function pickQuality(q) { quality = q; store.set('quality', q); retries = 0; load(); }

// ---------- buttons ----------
function closed(title, text) { $('door').hidden = false; $('stage').inert = true; $('doorBy').textContent = ''; $('doorTitle').textContent = title; $('doorMeta').textContent = text || 'Ask for a new link if you want to keep watching.'; for (const x of ['nameRow', 'joinBtn', 'loginRow', 'doorPeople', 'doorError']) $(x).hidden = true; }
$('play').onclick = $('big').onclick = () => cmd(state.playing ? 'pause' : 'play');
$('back').onclick = () => { flash('back10'); cmd('seek', partyMs() - 10000); };
$('fwd').onclick = () => { flash('fwd10'); cmd('seek', partyMs() + 10000); };
$('seek').oninput = () => { dragging = true; $('now').textContent = time($('seek').value / 1000 * state.durationMs); $('seek').style.setProperty('--p', $('seek').value / 10 + '%'); };
$('seek').onchange = () => { dragging = false; cmd('seek', $('seek').value / 1000 * state.durationMs); };
$('seekBox').onpointermove = e => { const r = $('seek').getBoundingClientRect(), x = Math.max(0, Math.min(1, (e.clientX - r.left - 7) / (r.width - 14))); if (!state) return; $('tip').hidden = false; $('tip').textContent = time(x * state.durationMs); $('tip').style.left = Math.max(28, Math.min(r.width - 28, e.clientX - r.left)) + 'px'; };
$('seekBox').onpointerleave = () => { $('tip').hidden = true; };
const vol = () => { const m = video.muted || !video.volume; icon($('mute'), m ? 'muted' : 'sound'); $('mute').dataset.tip = m ? 'Sound on' : 'Mute'; $('mute').setAttribute('aria-label', m ? 'Sound on' : 'Mute'); $('volume').value = m ? 0 : video.volume; $('volume').style.setProperty('--p', $('volume').value * 100 + '%'); };
video.volume = store.get('volume', 1); video.onvolumechange = vol; vol();
$('volume').oninput = () => { video.muted = false; video.volume = +$('volume').value; if (video.volume) store.set('volume', video.volume); vol(); };
$('mute').onclick = () => { if (!video.volume) video.volume = store.get('volume', 1); else video.muted = !video.muted; };
$('full').hidden = !(stage.requestFullscreen || stage.webkitRequestFullscreen || phone.can);
$('full').onclick = () => {
  const ask = stage.requestFullscreen || stage.webkitRequestFullscreen;
  if (document.fullscreenElement || document.webkitFullscreenElement) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  else if (ask) { const p = ask.call(stage); if (p) p.catch(() => { if (phone.can) phone.open(); }); }
  else phone.open();
};
$('three').onclick = () => { if (isOpen('version')) { drawer(null); return; } drawer('version'); $('threeBox').scrollIntoView({ block: 'start' }); };
$('threeSwap').onchange = () => { store.set('3dswap', three.view.swap = $('threeSwap').checked); };
$('invite').onclick = async () => {
  const link = location.origin + location.pathname;
  if (navigator.share && matchMedia('(pointer:coarse)').matches) { navigator.share({ title: state.title, url: link }).catch(() => {}); return; }
  try { await navigator.clipboard.writeText(link); toast('Invite link copied'); } catch { prompt('Copy this link:', link); }
};
$('leave').onclick = () => { const id = state && state.itemId; navigator.sendBeacon(mine('leave')); if (events) events.close(); me = null; let own = false; try { own = !!localStorage.getItem('jellyfin_credentials'); } catch { /* private window */ } if (own && id) location.href = `../../web/#/details?id=${id}`; else { if (hls) hls.destroy(); video.removeAttribute('src'); video.load(); closed('You left the party', 'Open the link again to come back.'); } };

const TABS = ['version', 'subs', 'people'];
function drawer(t) {
  const open = !!t; if (t) tab = t;
  stage.classList.toggle('open', open); $('drawer').inert = !open;
  for (const x of TABS) { $('tab-' + x).setAttribute('aria-selected', String(x === tab)); $('tab-' + x).tabIndex = x === tab ? 0 : -1; $('pane-' + x).hidden = x !== tab; }
  $('openSubs').setAttribute('aria-expanded', String(open && tab === 'subs')); $('openVersion').setAttribute('aria-expanded', String(open && tab === 'version')); wake();
}
const isOpen = t => stage.classList.contains('open') && (!t || tab === t);
$('openSubs').onclick = () => drawer(isOpen('subs') ? null : 'subs'); $('openVersion').onclick = () => drawer(isOpen('version') ? null : 'version'); $('faces').onclick = () => drawer(isOpen('people') ? null : 'people');
$('closeDrawer').onclick = () => { drawer(null); $('openVersion').focus(); };
for (const x of TABS) { $('tab-' + x).onclick = () => drawer(x); $('tab-' + x).onkeydown = e => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { const n = TABS[(TABS.indexOf(x) + d + 3) % 3]; drawer(n); $('tab-' + n).focus(); e.stopPropagation(); } }; }
$('subBox').checked = store.get('box', false); $('subBox').onchange = () => { store.set('box', $('subBox').checked); paintSteps(); };
$('drawer').addEventListener('click', e => {
  const d = e.target.dataset || {};
  if (d.size) { subSize = Math.max(-3, Math.min(6, subSize + +d.size)); store.set('size', subSize); }
  if (d.delay) subDelay += +d.delay;
  if (d.nudge) nudge += +d.nudge;
  if (d.size || d.delay || d.nudge) paintSteps();
});
$('optControl').onchange = () => call(mine('settings'), { EveryoneControls: $('optControl').checked });
$('optWait').onchange = () => call(mine('settings'), { WaitForAll: $('optWait').checked });
$('optGuests').onchange = () => call(mine('settings'), { AllowGuests: $('optGuests').checked });
$('end').onclick = () => { if (confirm('Delete this party? It ends for everyone and the link stops working.')) call(mine('end'), {}); };
$('nextEp').onclick = $('nextCard').onclick = () => call(mine('episode/1'), {}); $('prevEp').onclick = () => call(mine('episode/-1'), {});
let idleTimer;
function wake() { stage.classList.remove('idle'); clearTimeout(idleTimer); idleTimer = setTimeout(() => { if (state && state.playing && !isOpen() && !dragging && !stage.querySelector('#top :focus-visible,#bottom :focus-visible')) stage.classList.add('idle'); }, 2800); }
for (const e of ['pointermove', 'pointerdown', 'keydown', 'focusin']) stage.addEventListener(e, wake);
video.addEventListener('click', () => {
  if (blocked) { start(); return; }
  if (isOpen()) { drawer(null); return; }
  if (matchMedia('(pointer:fine)').matches && !$('play').disabled) $('play').click();
});
video.addEventListener('dblclick', () => { if (!$('full').hidden) $('full').click(); });
document.addEventListener('keydown', e => {
  if (!me || !state || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Escape' && isOpen()) { drawer(null); return; }
  if (/^(INPUT|TEXTAREA)$/.test(e.target.tagName) || (e.target.tagName === 'BUTTON' && (e.key === ' ' || e.key === 'Enter'))) return;
  const k = { ' ': 'play', k: 'play', ArrowLeft: 'back', ArrowRight: 'fwd', f: 'full', m: 'mute', c: 'openSubs' }[e.key];
  if (k && !$(k).disabled) { e.preventDefault(); $(k).click(); }
});
addEventListener('pagehide', () => { if (me) navigator.sendBeacon(mine('leave')); });
addEventListener('pageshow', e => { if (e.persisted && me) rejoin(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { clock.sync(4); tick(); } });

// ---------- the door ----------
let needLogin = false;
const wrong = t => { $('doorError').textContent = t || ''; $('doorError').hidden = !t; };
async function door() {
  const r = await call(api('info')).catch(() => null);
  if (!r) { wrong('No connection to the server. Reload the page to try again.'); return; }
  if (!r.ok) { closed('This link has expired'); return; }
  const i = await r.json();
  document.title = $('doorTitle').textContent = i.title; $('doorBy').textContent = `${i.owner} invites you to watch`;
  const h = Math.floor(i.durationMs / 3600000), m = Math.round(i.durationMs / 60000) % 60; $('doorMeta').textContent = [i.durationMs && (h ? h + ' h ' : '') + m + ' min', ...i.genres].filter(Boolean).join(' · ');
  $('doorPeople').replaceChildren(...i.names.slice(0, 5).map(n => face(n)), el('span', { textContent: i.names.length === 1 ? i.names[0] + ' is already here' : i.names.length + ' people are already here' })); $('doorPeople').hidden = !i.names.length;
  if (i.user && !$('name').value) $('name').value = i.user;
  needLogin = !i.guests && !i.signedIn && !store.get('host-' + code, null); $('loginRow').hidden = !needLogin; $('user').required = needLogin;
  for (const [id, kind] of [['doorPoster', 'poster'], ['doorBack', 'backdrop']]) { const p = $(id); p.onload = () => { p.hidden = false; }; p.src = api('image/' + kind); }
}
$('name').value = store.get('name', ''); door();
$('user').onchange = () => { const u = $('user').value.trim(); if (!$('name').value && !u.includes('@')) $('name').value = u; };
$('joinForm').onsubmit = async e => {
  e.preventDefault(); $('joinBtn').disabled = true; wrong();
  video.play().catch(() => {}); video.pause();        // iOS: this tap allows playback later
  try {
    if (needLogin) { if (!await signIn($('user').value.trim(), $('pass').value)) { wrong('That username and password do not match.'); $('joinBtn').disabled = false; return; } needLogin = false; $('pass').value = ''; }
    const r = await call(api('join'), { Name: $('name').value, HostKey: store.get('host-' + code, null) }, true);
    if (r.ok) {
      store.set('name', $('name').value); me = await r.json(); await clock.sync(8);
      $('door').hidden = true; stage.inert = false; drawer(null); listen(); wake(); requestAnimationFrame(frame);
      setInterval(() => { tick(); report(); paintWait(); }, 150); setInterval(() => clock.sync(4), 20000);
    } else if (r.status === 404) closed('This party has ended'); else if (r.status === 401) { try { sessionStorage.removeItem('bsp-token'); } catch { /* private window */ } token = null; await door(); wrong('Please sign in to join this party.'); } else wrong('Could not join. Try again.');
  } catch { wrong('No connection. Try again.'); }
  $('joinBtn').disabled = false;
};
// For tests and bug reports.
window.bsp = { three, phone, pic, pickVersion, pickAudio, pickQuality, pickSubtitle, subs, drawer, get state() { return state; }, get loaded() { return loaded; }, get media() { return media; }, get choice() { return choice; }, sync, clock, partyMs, wantMs, caps };
})();
