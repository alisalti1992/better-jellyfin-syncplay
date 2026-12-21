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
const ICON = {
  play: '<svg viewBox="0 0 24 24"><path d="M7 4.5v15l12.5-7.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M6 4.5h4v15H6zm8 0h4v15h-4z"/></svg>',
  sound: '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4.5v-15L8 9zm11.5-.8v7.6a4.5 4.5 0 0 0 0-7.6z"/></svg>',
  muted: '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4.5v-15L8 9zm17.4.9-1.3-1.3-2.1 2.1-2.1-2.1-1.3 1.3 2.1 2.1-2.1 2.1 1.3 1.3 2.1-2.1 2.1 2.1 1.3-1.3-2.1-2.1z"/></svg>',
  full: '<svg viewBox="0 0 24 24"><path d="M4 4h6v2H6v4H4zm10 0h6v6h-2V6h-4zM4 14h2v4h4v2H4zm14 0h2v6h-6v-2h4z"/></svg>'
};

let me = null, state = null, media = null, events = null, hls = null;
let choice = { version: null, audio: null, subtitle: null, burn: null };
let loaded = { item: null, version: null, offset: 0, mode: '', reasons: '' };
let loadId = 0, retries = 0, switching = false;
let nudge = 0, subDelay = 0, subSize = store.get('size', 0), quality = store.get('quality', '');
let cues = [], dragging = false;

// ---------- server calls ----------
const token = (() => {
  try {
    const c = JSON.parse(localStorage.getItem('jellyfin_credentials') || '{}');
    const s = (c.Servers || []).filter(x => x.AccessToken).sort((a, b) => (b.DateLastAccessed || 0) - (a.DateLastAccessed || 0))[0];
    return s ? s.AccessToken : null;
  } catch { return null; }
})();
async function call(path, body, method) {
  const headers = { 'Content-Type': 'application/json' };
  if (token && !me) headers.Authorization = `MediaBrowser Token="${token}"`;
  return fetch(path, { method: method || (body ? 'POST' : 'GET'), headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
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
const wantMs = () => partyMs() + loaded.offset + nudge;

// ---------- keeping in step ----------
// Small differences are closed by playing up to 8% faster or slower (the pitch stays the same, nobody notices).
// Only a big difference makes the picture jump.
const sync = { correcting: false, lead: 250, aimed: 0, fresh: false, tries: 0, lastSeek: 0, drift: null, avg: [] };
function jump(ms, lead = 0) {
  const sec = Math.max(0, (ms + lead) / 1000);
  sync.lastSeek = performance.now(); sync.aimed = lead; sync.fresh = lead > 0; sync.avg = [];
  video.playbackRate = 1; sync.correcting = false;
  try { video.currentTime = Math.min(sec, isFinite(video.duration) ? Math.max(0, video.duration - 0.05) : sec); } catch { /* not loaded yet */ }
}
function tick() {
  if (!state || !me || switching || video.readyState < 1) return;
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
  if (abs > 1500 && since > 2500) { sync.tries = 0; jump(want, sync.lead); return; }
  if (sync.correcting ? abs < 12 : abs < 40) { if (sync.correcting) { video.playbackRate = 1; sync.correcting = false; } return; }
  sync.correcting = true;
  const rate = 1 - Math.max(-0.08, Math.min(0.08, d / 1500));
  if (Math.abs(video.playbackRate - rate) > 0.003) video.playbackRate = rate;
}
let blocked = false;
function start() {
  const p = video.play();
  if (p) p.then(() => { blocked = false; }).catch(e => {
    if (e.name === 'NotAllowedError' && !blocked) { blocked = true; toast('Your browser blocked playback. Tap the picture once.', 8000); }
  });
}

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
  const a = v.audio.find(x => x.index === choice.audio), s = $('subtitle').selectedOptions[0];
  return [a && (lang(a.language) || a.title), s && s.value ? 'subtitles: ' + s.dataset.short : null].filter(Boolean).join(' · ') || v.name;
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
  loaded = { item, version: v.id, offset: v.offsetMs || 0, mode: how.mode, reasons: how.reasons };
  const at = Math.max(0, wantMs()) / 1000, url = api(how.url);
  const ready = () => { if (id !== loadId) return; switching = false; sync.tries = 0; jump(wantMs(), running() ? sync.lead : 0); paintTech(); };
  if (how.mode === 'direct' || !(window.Hls && Hls.isSupported())) {
    video.src = url; video.addEventListener('loadedmetadata', ready, { once: true }); video.load();
  } else {
    hls = new Hls({ startPosition: at, maxBufferLength: 40, maxMaxBufferLength: 90, backBufferLength: 60, maxBufferHole: 0.5, fragLoadPolicy: { default: { maxTimeToFirstByteMs: 60000, maxLoadTimeMs: 120000, timeoutRetry: { maxNumRetry: 4, retryDelayMs: 500, maxRetryDelayMs: 4000 }, errorRetry: { maxNumRetry: 8, retryDelayMs: 800, maxRetryDelayMs: 8000 } } } });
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
  choice.audio = a ? a.index : null; choice.subtitle = null; choice.burn = null; nudge = 0; subDelay = 0; cues = [];
  paintOptions();
  if (wantSub) { const o = [...$('subtitle').options].find(x => x.dataset.lang === wantSub && !x.dataset.burn); if (o) { $('subtitle').value = o.value; await pickSubtitle(false); } }
  $('prevEp').hidden = !(me.host && media.prev); $('nextEp').hidden = !(me.host && media.next);
  retries = 0; load(); waitForOffsets();
}
async function waitForOffsets() {                   // the server is still comparing the versions' sound
  const item = state.itemId;
  for (let i = 0; i < 90 && media && media.versions.some(v => v.checking) && item === state.itemId; i++) {
    await new Promise(r => setTimeout(r, 2000));
    if (item !== state.itemId || !await getMedia()) return;
    const v = version(); if (v && loaded.version === v.id) loaded.offset = v.offsetMs || 0;
    paintNote();
  }
}

// ---------- subtitles ----------
async function pickSubtitle(remember) {
  const o = $('subtitle').selectedOptions[0], had = choice.burn;
  cues = []; choice.subtitle = null; choice.burn = null;
  if (remember) store.set('sublang', o && o.dataset.lang ? o.dataset.lang : null);
  if (o && o.value) {
    const [v, i] = o.value.split(':');
    if (o.dataset.burn) choice.burn = +i;
    else {
      choice.subtitle = o.value;
      const r = await call(mine(`sub/${v}/${i}`)).catch(() => null);
      if (choice.subtitle !== o.value) return;
      if (r && r.ok) cues = parse(await r.text()); else toast('These subtitles did not load.');
    }
  }
  if (had !== choice.burn && remember !== false) load();
  lastReport = 0;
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
  let text = '';
  if (choice.subtitle && cues.length && video.readyState > 0) {
    // Subtitles from another version run in that version's time.
    const from = media.versions.find(v => v.id === choice.subtitle.split(':')[0]);
    const t = video.currentTime * 1000 - loaded.offset + (from ? from.offsetMs || 0 : 0) - subDelay;
    text = cues.filter(c => t >= c.a && t < c.b).map(c => c.text).join('\n');
  }
  if (text !== shown) { shown = text; $('subs').textContent = text; }
}

// ---------- drawing ----------
const time = ms => { const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0'); };
const spoken = v => { const l = [...new Set(v.audio.map(a => lang(a.language)).filter(Boolean))]; return l.length && !l.some(x => v.name.toLowerCase().includes(x.toLowerCase())) ? l.slice(0, 3).join(', ') : ''; };
function paintOptions() {
  const same = new Set(media.versions.map(v => v.name)).size < media.versions.length;
  $('version').replaceChildren(...media.versions.map(v => option(v.id, [v.name, spoken(v), v.height && `${v.width >= 3800 ? '4K' : v.width >= 1900 ? '1080p' : v.width >= 1270 ? '720p' : v.height + 'p'}`, same && time(v.durationMs)].filter(Boolean).join(' · '))));
  $('version').value = choice.version;
  const v = version();
  $('audio').replaceChildren(...v.audio.map(a => option(a.index, a.title || lang(a.language) || 'Sound ' + a.index))); if (choice.audio !== null) $('audio').value = choice.audio;
  $('audio').disabled = v.audio.length < 2;
  const list = [option('', 'Off')], old = $('subtitle').value;
  for (const x of [v, ...media.versions.filter(y => y !== v)]) for (const s of x.subtitles) {
    if (!s.text && x !== v) continue;              // picture subtitles only exist inside their own file
    const name = lang(s.language) || s.title || 'Unknown', o = option(`${x.id}:${s.index}`, (s.title || name) + (x !== v ? ` (from ${x.name})` : '') + (s.text ? '' : ' (picture, needs conversion)'));
    o.dataset.short = name; o.dataset.lang = s.language || ''; if (!s.text) o.dataset.burn = 1; list.push(o);
  }
  $('subtitle').replaceChildren(...list); $('subtitle').value = [...$('subtitle').options].some(o => o.value === old) ? old : '';
  $('subtitle').disabled = list.length < 2; $('quality').value = quality;
  paintNote(); paintSteps();
}
function paintNote() {
  const v = version(), n = $('versionNote'); if (!v) return;
  const t = v.checking ? 'Lining this version up with the others…' : v.note || (Math.abs(v.offsetMs) > 40 ? `Runs ${(Math.abs(v.offsetMs) / 1000).toFixed(1)} s ${v.offsetMs > 0 ? 'later' : 'earlier'} than the main version. Corrected for you.` : '');
  n.textContent = t; n.hidden = !t;
}
function paintSteps() {
  $('sizeOut').textContent = 100 + subSize * 15 + '%'; $('subs').style.fontSize = `calc(${(1 + subSize * 0.15).toFixed(2)} * clamp(18px, 3.1vw, 46px))`;
  const s = ms => (ms > 0 ? '+' : '') + (ms / 1000).toFixed(ms % 1000 ? (ms % 100 ? 2 : 1) : 0) + ' s';
  $('delayOut').textContent = s(subDelay); $('nudgeOut').textContent = s(nudge);
}
function paintTech() {
  const why = (loaded.reasons || '').toLowerCase();
  $('tech').textContent = loaded.mode === 'direct' ? 'Playing the original file.' : /video|bitrate|subtitle/.test(why) ? 'The server converts this version for your browser.' : 'Original picture, repackaged for your browser.';
}
function paintWait() {
  let t = '';
  if (state && state.holding && state.waitingFor.length) t = 'Waiting for ' + state.waitingFor.join(', ') + '…';
  else if (switching) t = 'Loading…';
  else if (running() && clock.now() > state.atMs + 700 && (video.readyState < 3 || video.seeking)) t = 'Loading…';
  $('waitText').textContent = t; $('wait').hidden = !t;
}
function paint() {
  if (!state) return;
  document.title = $('title').textContent = state.title;
  $('total').textContent = time(state.durationMs);
  $('count').textContent = state.members.filter(m => m.online).length;
  const allowed = me.host || state.everyoneControls;
  for (const b of ['play', 'back', 'fwd', 'seek']) $(b).disabled = !allowed;
  $('play').innerHTML = state.playing ? ICON.pause : ICON.play; $('play').setAttribute('aria-label', state.playing ? 'Pause for everyone' : 'Play for everyone');
  $('hostBox').hidden = !me.host; $('optControl').checked = state.everyoneControls; $('optWait').checked = state.waitForAll;
  $('members').replaceChildren(...state.members.map(m => {
    const li = document.createElement('li'), n = document.createElement('span'), s = document.createElement('span'), w = document.createElement('small');
    n.textContent = m.name + (m.id === me.id ? ' (you)' : '') + (m.host ? ' · host' : '');
    const d = m.drift === null ? null : Math.abs(m.drift);
    s.textContent = !m.online ? 'Away' : !m.ready ? 'Loading' : d === null ? 'Ready' : d < 100 ? 'In sync' : (d / 1000).toFixed(1) + ' s off'; s.className = m.online && m.ready && (d === null || d < 100) ? 'good' : 'off';
    w.textContent = m.watching || ''; li.append(n, s, w); return li;
  }));
  paintWait();
}
function frame() {
  if (state && !dragging) { const p = partyMs(); $('now').textContent = time(p); $('seek').value = state.durationMs ? p / state.durationMs * 1000 : 0; }
  paintSubs(); requestAnimationFrame(frame);
}
let toastTimer;
function toast(t, ms = 3500) { $('toast').textContent = t; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, ms); }
function status(t) { $('status').textContent = t || ''; $('status').className = t ? 'bad' : ''; }

// ---------- live connection ----------
function listen() {
  if (events) events.close();
  events = new EventSource(mine('events'));
  events.addEventListener('state', e => {
    const old = state; state = JSON.parse(e.data); status('');
    if (!old || old.itemId !== state.itemId) openItem();
    if (old && old.epoch !== state.epoch) { lastReady = null; sync.avg = []; if (loaded.item === state.itemId && !switching) jump(wantMs()); }
    paint(); tick(); setTimeout(() => report(), 0);
  });
  events.addEventListener('ended', () => { events.close(); me = null; if (hls) hls.destroy(); video.removeAttribute('src'); video.load(); closed('This party has ended.'); });
  events.onerror = () => { status('Connection lost, trying again…'); if (events.readyState === 2) setTimeout(rejoin, 1500); };
}
let joining = false;
async function rejoin() {
  if (joining || !me) return; joining = true;
  try {
    const r = await call(api('join'), { Name: me.name, HostKey: store.get('host-' + code, null) });
    if (r.ok) { me = await r.json(); listen(); if (loaded.item) load(loaded.mode === 'hls'); } else if (r.status === 404) closed('This party has ended.'); else setTimeout(rejoin, 3000);
  } catch { setTimeout(rejoin, 3000); } finally { joining = false; }
}
const cmd = async (Type, PosMs) => { const r = await call(mine('cmd'), { Type, PosMs }).catch(() => null); if (!r) toast('No connection.'); else if (r.status === 403) toast('Only the host can do that in this party.'); else if (r.status === 404) rejoin(); };

// ---------- buttons ----------
function closed(text) { $('door').hidden = false; $('doorTitle').textContent = text; $('doorText').textContent = 'Ask for a new link if you want to keep watching.'; $('nameRow').hidden = true; $('joinBtn').hidden = true; }
$('mute').innerHTML = ICON.sound; $('full').innerHTML = ICON.full;
$('play').onclick = () => cmd(state.playing ? 'pause' : 'play');
$('back').onclick = () => cmd('seek', partyMs() - 10000);
$('fwd').onclick = () => cmd('seek', partyMs() + 10000);
$('seek').oninput = () => { dragging = true; $('now').textContent = time($('seek').value / 1000 * state.durationMs); };
$('seek').onchange = () => { dragging = false; cmd('seek', $('seek').value / 1000 * state.durationMs); };
video.volume = store.get('volume', 1); $('volume').value = video.volume;
$('volume').oninput = () => { video.volume = +$('volume').value; video.muted = false; store.set('volume', video.volume); };
$('mute').onclick = () => { video.muted = !video.muted; };
video.onvolumechange = () => { const m = video.muted || !video.volume; $('mute').innerHTML = m ? ICON.muted : ICON.sound; $('mute').setAttribute('aria-label', m ? 'Sound on' : 'Mute'); };
$('full').onclick = () => {
  const el = document.fullscreenElement || document.webkitFullscreenElement;
  if (el) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  else if (stage.requestFullscreen) stage.requestFullscreen().catch(() => {}); else if (stage.webkitRequestFullscreen) stage.webkitRequestFullscreen();
  else toast('On iPhone, turn the phone sideways to fill the screen.');
};
$('invite').onclick = async () => {
  const link = location.origin + location.pathname;
  if (navigator.share && matchMedia('(pointer:coarse)').matches) { navigator.share({ title: state.title, url: link }).catch(() => {}); return; }
  try { await navigator.clipboard.writeText(link); toast('Invite link copied.'); } catch { prompt('Copy this link:', link); }
};
const panels = [['peopleBtn', 'people'], ['optionsBtn', 'options']];
for (const [b, p] of panels) $(b).onclick = () => { const open = $(p).hidden; for (const [x, y] of panels) { $(y).hidden = true; $(x).setAttribute('aria-expanded', 'false'); } $(p).hidden = !open; $(b).setAttribute('aria-expanded', String(open)); wake(); };
$('version').onchange = () => {
  choice.version = $('version').value; const v = version(); store.set('version', v.name);
  const l = store.get('lang', null), a = v.audio.find(x => l && x.language === l) || v.audio.find(x => x.isDefault) || v.audio[0];
  choice.audio = a ? a.index : null; if (choice.burn !== null) choice.burn = null;
  paintOptions(); retries = 0; load();
};
$('audio').onchange = () => { choice.audio = +$('audio').value; const a = version().audio.find(x => x.index === choice.audio); store.set('lang', a && a.language || null); retries = 0; load(); };
$('subtitle').onchange = () => pickSubtitle(true);
$('quality').onchange = () => { quality = $('quality').value; store.set('quality', quality); retries = 0; load(); };
$('options').addEventListener('click', e => {
  const d = e.target.dataset || {};
  if (d.size) { subSize = Math.max(-3, Math.min(6, subSize + +d.size)); store.set('size', subSize); }
  if (d.delay) subDelay += +d.delay;
  if (d.nudge) nudge += +d.nudge;
  paintSteps();
});
$('optControl').onchange = () => call(mine('settings'), { EveryoneControls: $('optControl').checked });
$('optWait').onchange = () => call(mine('settings'), { WaitForAll: $('optWait').checked });
$('end').onclick = () => { if (confirm('End the party for everyone? The link stops working.')) call(mine('end'), {}); };
$('nextEp').onclick = () => call(mine('episode/1'), {}); $('prevEp').onclick = () => call(mine('episode/-1'), {});
let idleTimer;
function wake() { stage.classList.remove('idle'); clearTimeout(idleTimer); idleTimer = setTimeout(() => { if (state && state.playing && $('people').hidden && $('options').hidden && !dragging) stage.classList.add('idle'); }, 3000); }
for (const e of ['pointermove', 'pointerdown', 'keydown', 'focusin']) stage.addEventListener(e, wake);
let wasIdle = false;
stage.addEventListener('pointerdown', () => { wasIdle = stage.classList.contains('idle'); }, true);
video.addEventListener('click', () => {
  if (blocked) { start(); return; }
  if (!$('people').hidden || !$('options').hidden) { for (const [x, y] of panels) { $(y).hidden = true; $(x).setAttribute('aria-expanded', 'false'); } return; }
  if (matchMedia('(pointer:fine)').matches && (me.host || state.everyoneControls)) $('play').click();
});
document.addEventListener('keydown', e => {
  if (!me || !state || /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(e.target.tagName) && e.key !== 'f') return;
  const k = { ' ': () => $('play').click(), k: () => $('play').click(), ArrowLeft: () => $('back').click(), ArrowRight: () => $('fwd').click(), f: () => $('full').click(), m: () => $('mute').click() }[e.key];
  if (k) { e.preventDefault(); k(); }
});
addEventListener('pagehide', () => { if (me) navigator.sendBeacon(mine('leave')); });
addEventListener('pageshow', e => { if (e.persisted && me) rejoin(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { clock.sync(4); tick(); } });

// ---------- the door ----------
$('name').value = store.get('name', '');
(async () => {
  const r = await call(api('info')).catch(() => null);
  if (!r) { $('doorText').textContent = 'No connection to the server.'; return; }
  if (!r.ok) { closed('This link does not work any more.'); return; }
  const i = await r.json();
  $('doorTitle').textContent = i.title; $('doorText').textContent = `${i.owner} invites you to watch together.`;
  if (i.user) $('name').value = $('name').value || i.user;
  if (!i.guests && !i.signedIn) { $('nameRow').hidden = true; $('joinBtn').hidden = true; $('doorText').textContent = 'This server asks you to sign in to Jellyfin first. Sign in, then open this link again.'; }
})();
$('joinForm').onsubmit = async e => {
  e.preventDefault(); $('joinBtn').disabled = true;
  video.play().catch(() => {}); video.pause();        // iOS: this tap allows playback later
  try {
    const r = await call(api('join'), { Name: $('name').value, HostKey: store.get('host-' + code, null) });
    if (r.ok) {
      store.set('name', $('name').value); me = await r.json(); await clock.sync(8);
      $('door').hidden = true; listen(); wake(); requestAnimationFrame(frame);
      setInterval(() => { tick(); report(); paintWait(); }, 150); setInterval(() => clock.sync(4), 20000);
    } else if (r.status === 404) closed('This party has ended.'); else toast('Could not join. Try again.');
  } catch { toast('No connection. Try again.'); }
  $('joinBtn').disabled = false;
};
// For tests and bug reports.
window.bsp = { get state() { return state; }, get loaded() { return loaded; }, get media() { return media; }, get choice() { return choice; }, sync, clock, partyMs, wantMs, caps };
})();
