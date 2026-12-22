/* Better SyncPlay: adds "Watch together" to Jellyfin Web. */
(() => {
'use strict';
const REPLACE = __REPLACE__, THREE = __THREE__;
const root = new URL('../Together/', location.href.split('#')[0]).href;
const auth = () => ({ 'Content-Type': 'application/json', Authorization: `MediaBrowser Token="${window.ApiClient.accessToken()}"` });
const css = document.createElement('style');
css.textContent = `
.bsp-hide{display:none!important}
.bsp-head,.bsp-head *,.bsp-watch,.bsp-watch *{color:#c792ea!important}
.bsp3d{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;background:#000}
.bsp3d-split .videoSubtitles,.bsp3d-split canvas:not(.bsp3d){visibility:hidden!important}
.bsp-three b{display:block;font-size:19px;line-height:1.26;min-width:1.26em;font-weight:700;letter-spacing:-.02em}
#bspDialog{--panel:#17151d;--raise:#24212d;--line:#3b3646;--dim:#b0a9bd;--accent:#c792ea;--bad:#ff8d8d;color-scheme:dark;border:0;border-radius:16px;background:var(--panel);color:#f4f2f8;width:min(520px,calc(100vw - 24px));max-height:calc(100dvh - 32px);padding:0;font:15px/1.45 "Noto Sans","Noto Sans Thai",system-ui,"Segoe UI",Roboto,sans-serif;box-shadow:0 24px 70px rgba(0,0,0,.6);overflow:auto}
#bspDialog *{box-sizing:border-box}
#bspDialog::backdrop{background:rgba(6,5,9,.72)}
#bspDialog .b-in{padding:24px;display:grid;gap:18px}
#bspDialog .b-top{display:flex;gap:18px;align-items:center;padding-right:36px}
#bspDialog .b-top img{width:84px;aspect-ratio:2/3;object-fit:cover;border-radius:8px;flex:none}
#bspDialog h2{margin:0;font-size:22px;line-height:1.22;font-weight:700;text-wrap:balance}
#bspDialog p{margin:4px 0 0;color:var(--dim);text-wrap:pretty}
#bspDialog button{font:inherit;font-weight:650;color:inherit;background:var(--raise);border:0;border-radius:22px;height:44px;padding:0 20px;cursor:pointer;white-space:nowrap}
#bspDialog button:hover{background:var(--line)}
#bspDialog button:disabled{opacity:.5;cursor:default}
#bspDialog button.b-main{background:var(--accent);color:#1d0f2a}
#bspDialog button.b-main:hover{background:#d8aef3}
#bspDialog button.b-red{background:var(--bad);color:#2b0909}
#bspDialog button.b-red:hover{background:#ffa8a8}
#bspDialog button.b-icon{width:44px;padding:0;background:none;display:grid;place-items:center;border-radius:50%;flex:none}
#bspDialog button.b-icon:hover{background:var(--raise)}
#bspDialog button.b-trash{color:var(--bad)}
#bspDialog button.b-trash:hover{background:rgba(255,120,120,.16)}
#bspDialog button.b-x{position:absolute;right:14px;top:14px;color:var(--dim)}
#bspDialog svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
#bspDialog :focus-visible{outline:2px solid var(--accent);outline-offset:2px}
#bspDialog .b-opt{display:grid;grid-template-columns:24px 1fr;gap:0 14px;align-items:start;padding:14px 0;cursor:pointer}
#bspDialog .b-opt+.b-opt{border-top:1px solid var(--line)}
#bspDialog .b-opt input{-webkit-appearance:none;appearance:none;width:24px;height:24px;margin:0;border-radius:7px;border:2px solid var(--dim);cursor:pointer;display:grid;place-items:center}
#bspDialog .b-opt input:checked{background:var(--accent);border-color:var(--accent)}
#bspDialog .b-opt input:checked::after{content:"";width:6px;height:11px;margin-top:-3px;border:solid #1d0f2a;border-width:0 2.6px 2.6px 0;transform:rotate(45deg)}
#bspDialog .b-round input{border-radius:50%}
#bspDialog .b-round input:checked{background:none;border-width:7px}
#bspDialog .b-round input:checked::after{display:none}
#bspDialog .b-opt b{display:block;font-weight:600}
#bspDialog small{font-size:13.5px;color:var(--dim)}
#bspDialog .b-link{display:flex;gap:8px;background:#0c0b10;border-radius:26px;padding:5px 5px 5px 0}
#bspDialog .b-link input{flex:1;min-width:0;border:0;background:none;color:inherit;font:inherit;padding:0 4px 0 20px;outline:none;height:42px}
#bspDialog .b-link:focus-within{outline:2px solid var(--accent)}
#bspDialog .b-link button{height:42px}
#bspDialog .b-end{display:flex;gap:10px;align-items:center;justify-content:flex-end;flex-wrap:wrap}
#bspDialog .b-end .b-left{margin-right:auto}
#bspDialog .b-err{color:var(--bad)}
#bspDialog ul{list-style:none;margin:0 -10px;padding:0;display:grid;gap:2px}
#bspDialog li{display:flex;gap:14px;align-items:center;padding:8px 10px;border-radius:12px;min-height:88px}
#bspDialog li:hover{background:rgba(255,255,255,.04)}
#bspDialog li img,#bspDialog li .b-none{width:48px;height:72px;object-fit:cover;border-radius:6px;flex:none;background:var(--raise)}
#bspDialog li>div{flex:1;min-width:0}
#bspDialog li b{display:block;font-weight:600;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
#bspDialog li .b-in-row{display:flex;gap:2px;align-items:center}
@media (max-width:460px){#bspDialog .b-in{padding:20px 16px}#bspDialog .b-top img{width:64px}#bspDialog li{gap:10px;flex-wrap:wrap}#bspDialog li>div{flex:1 1 60%}#bspDialog li .b-in-row{width:100%;justify-content:flex-end}}`;
document.head.append(css);

const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props || {}); e.append(...kids.filter(k => k)); return e; };
const PATH = {
  x: '<path d="m6 6 12 12M18 6 6 18"/>', link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1"/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 12.5h9.4L17.5 7M10.3 11v5M13.7 11v5"/>', ok: '<path d="m5 12.5 4.5 4.5L19 7.5"/>'
};
const svg = n => `<svg viewBox="0 0 24 24" aria-hidden="true">${PATH[n]}</svg>`;
const iconButton = (n, label, cls, onclick) => el('button', { type: 'button', className: 'b-icon ' + cls, title: label, ariaLabel: label, innerHTML: svg(n), onclick });
function dialog(title, ...kids) {
  const old = document.getElementById('bspDialog'), d = old || el('dialog', { id: 'bspDialog' });
  d.replaceChildren(el('div', { className: 'b-in' }, ...kids), iconButton('x', 'Close', 'b-x', () => d.close()));
  d.setAttribute('aria-label', title);
  if (!old) {
    d.addEventListener('close', () => d.remove());
    d.addEventListener('pointerdown', e => { if (e.target === d) d.close(); });
    document.body.append(d); d.showModal();
  }
  return d;
}
const linkOf = code => `${root}p/${code}`;
const save = (k, v) => { try { localStorage.setItem('bsp-' + k, JSON.stringify(v)); } catch { /* private window */ } };
const saved = (k, d) => { try { const v = localStorage.getItem('bsp-' + k); return v === null ? d : JSON.parse(v); } catch { return d; } };
const remember = p => save('host-' + p.code, p.hostKey);
const open = code => { location.href = linkOf(code); };
async function api(method, path, body) {
  try { const r = await fetch(root + path, { method, headers: auth(), body: body && JSON.stringify(body) }); return r.ok ? (r.status === 204 ? true : await r.json()) : null; } catch { return null; }
}
async function copy(text, done) {
  try { await navigator.clipboard.writeText(text); }
  catch { const f = el('textarea', { value: text }); (document.getElementById('bspDialog') || document.body).append(f); f.select(); document.execCommand('copy'); f.remove(); }
  done();
}
const top = (img, title, text) => el('div', { className: 'b-top' }, img && el('img', { src: img, alt: '', onerror: e => e.target.remove() }), el('div', {}, el('h2', { textContent: title }), text && el('p', { textContent: text })));
const option = (checked, title, text, onchange) => { const i = el('input', { type: 'checkbox', checked, onchange }); return { i, row: el('label', { className: 'b-opt' }, i, el('span', {}, el('b', { textContent: title }), el('small', { textContent: text }))) }; };
const poster = item => { const id = item.Type === 'Episode' && item.SeriesPrimaryImageTag ? item.SeriesId : item.Id; return window.ApiClient.getUrl(`Items/${id}/Images/Primary`, { maxWidth: 240 }); };

// ---- start a party
async function create(itemId) {
  const [item, list] = await Promise.all([window.ApiClient.getItem(window.ApiClient.getCurrentUserId(), itemId), api('GET', 'Parties')]);
  const running = (list || []).find(p => p.itemId === itemId);
  if (running) { remember(running); ready(item, running, true); return; }
  const guests = option(saved('guests', false), 'Friends can join without a Jellyfin account', 'Anyone with the link can watch this film or series until the party ends. They see nothing else on your server.');
  const all = option(saved('everyone', true), 'Everyone can pause and skip', 'If you turn this off, only you can.');
  const err = el('p', { className: 'b-err', hidden: true, textContent: 'The party could not be created. Reload Jellyfin and try again.' });
  const go = el('button', { type: 'button', className: 'b-main', textContent: 'Create the party', onclick: async () => {
    go.disabled = true; err.hidden = true;
    const p = await api('POST', 'Parties', { ItemId: itemId, PositionMs: 0, AllowGuests: guests.i.checked, EveryoneControls: all.i.checked });
    if (!p) { err.hidden = false; go.disabled = false; return; }
    save('guests', guests.i.checked); save('everyone', all.i.checked); remember(p); ready(item, { ...p, allowGuests: guests.i.checked });
  } });
  dialog('Watch together', top(poster(item), item.Name, 'Start a watch party'), el('div', {}, guests.row, all.row), err, el('div', { className: 'b-end' }, go));
  go.focus();
}
function ready(item, p, old) {
  const link = linkOf(p.code), field = el('input', { value: link, readOnly: true, ariaLabel: 'Invite link', onfocus: e => e.target.select() });
  const text = g => g ? 'Send this link to your friends. It opens in any browser, no account needed.' : 'Send this link to your friends. They sign in with their account on this server.';
  const info = el('p', { textContent: text(p.allowGuests), style: 'margin:0' });
  const guests = option(p.allowGuests, 'Friends can join without a Jellyfin account', 'You can change this at any time.', async () => {
    const on = guests.i.checked; if (await api('POST', 'Parties', { ItemId: p.itemId || item.Id, PositionMs: 0, AllowGuests: on })) { save('guests', on); info.textContent = text(on); } else guests.i.checked = !on;
  });
  const c = el('button', { type: 'button', textContent: 'Copy', onclick: () => copy(link, () => { c.textContent = 'Copied'; setTimeout(() => { c.textContent = 'Copy'; }, 2000); }) });
  const end = el('div', { className: 'b-end' });
  const normal = () => end.replaceChildren(iconButton('trash', 'Delete this party', 'b-trash b-left', ask), el('button', { type: 'button', className: 'b-main', textContent: 'Open the party', onclick: () => open(p.code) }));
  const ask = () => { const yes = el('button', { type: 'button', className: 'b-red', textContent: 'Delete', onclick: async () => { yes.disabled = true; if (await api('DELETE', 'Parties/' + p.code)) document.getElementById('bspDialog').close(); else { yes.disabled = false; yes.textContent = 'Try again'; } } }); end.replaceChildren(el('span', { className: 'b-left', textContent: 'Delete this party for everyone?' }), el('button', { type: 'button', textContent: 'Keep', onclick: normal }), yes); yes.focus(); };
  normal();
  dialog('Your watch party', top(poster(item), item.Name, old ? 'Your party for this is still open' : 'Your party is ready'), info, el('div', { className: 'b-link' }, field, c), guests.row, end);
  end.lastChild.focus();
}

// ---- the header button: your parties, and joining with a link
async function lobby() {
  const list = await api('GET', 'Parties') || []; list.forEach(remember);
  const field = el('input', { placeholder: 'Paste an invite link', ariaLabel: 'Invite link' });
  const go = () => { const code = field.value.trim().replace(/[/?#]+$/, '').split('/').pop(); if (code) open(encodeURIComponent(code)); };
  field.onkeydown = e => { if (e.key === 'Enter') go(); };
  const ul = el('ul'), empty = el('p', { textContent: 'You have no party open. Go to a film or an episode and press the purple icon to start one.', style: 'margin:0' });
  const check = () => { empty.hidden = !!ul.childElementCount; ul.hidden = !ul.childElementCount; };
  for (const p of list) {
    const li = el('li'), who = p.names.length ? p.names.slice(0, 3).join(', ') + (p.names.length > 3 ? ` and ${p.names.length - 3} more` : '') + (p.names.length === 1 ? ' is watching' : ' are watching') : 'Nobody is in it right now';
    const pic = el('img', { src: linkOf(p.code) + '/image/poster', alt: '', onerror: e => e.target.replaceWith(el('span', { className: 'b-none' })) });
    const say = (t, s) => el('div', {}, el('b', { textContent: t }), el('small', { textContent: s }));
    const normal = () => {
      const c = iconButton('link', 'Copy the invite link', '', () => copy(linkOf(p.code), () => { c.innerHTML = svg('ok'); setTimeout(() => { c.innerHTML = svg('link'); }, 1800); }));
      li.replaceChildren(pic, say(p.title, who), el('span', { className: 'b-in-row' }, iconButton('trash', `Delete the party for ${p.title}`, 'b-trash', ask), c, el('button', { type: 'button', textContent: 'Open', onclick: () => open(p.code) })));
    };
    const ask = () => {
      const yes = el('button', { type: 'button', className: 'b-red', textContent: 'Delete', onclick: async () => { yes.disabled = true; if (await api('DELETE', 'Parties/' + p.code)) { li.remove(); check(); } else { yes.disabled = false; yes.textContent = 'Try again'; } } });
      li.replaceChildren(pic, say('Delete this party?', p.names.length ? 'It ends for everyone in it, and the link stops working.' : 'The link stops working.'), el('span', { className: 'b-in-row', style: 'gap:8px' }, el('button', { type: 'button', textContent: 'Keep', onclick: normal }), yes)); yes.focus();
    };
    normal(); ul.append(li);
  }
  check();
  dialog('Watch together', top(null, 'Watch together', list.length ? 'Your parties' : ''), ul, empty, el('div', { className: 'b-link' }, field, el('button', { type: 'button', textContent: 'Join', onclick: go })));
}

// Only films and episodes get the button.
const kinds = new Map();
async function playable(id) {
  if (!kinds.has(id)) kinds.set(id, window.ApiClient.getItem(window.ApiClient.getCurrentUserId(), id).then(i => i.MediaType === 'Video' && !i.IsFolder && i.Type !== 'TvChannel' && i.Type !== 'Program').catch(() => { kinds.delete(id); return false; }));
  return kinds.get(id);
}
async function detail() {
  if (!/^#\/details/.test(location.hash)) return;
  const id = new URLSearchParams(location.hash.split('?')[1]).get('id');
  const bar = [...document.querySelectorAll('.page:not(.hide) .mainDetailButtons')].pop();
  if (!id || !bar) return;
  let b = bar.querySelector('.bsp-watch');
  if (b && b.dataset.id === id) return;
  if (!b) {
    b = document.createElement('button');
    b.type = 'button'; b.className = 'button-flat detailButton emby-button bsp-watch bsp-hide'; b.title = 'Watch together';
    b.innerHTML = '<div class="detailButton-content"><span class="material-icons detailButton-icon groups" aria-hidden="true"></span></div>';
    b.setAttribute('aria-label', 'Watch together');
    b.onclick = () => create(b.dataset.id).catch(e => console.warn('Better SyncPlay', e));
    const after = bar.querySelector('.btnReplay') || bar.querySelector('.btnPlay');
    if (after) after.after(b); else bar.prepend(b);
  }
  b.dataset.id = id; b.classList.add('bsp-hide');
  if (await playable(id) && b.dataset.id === id) b.classList.remove('bsp-hide');
}
function header() {
  if (!REPLACE) return;
  const old = [...document.querySelectorAll('.headerSyncButton, button[aria-controls="app-sync-play-menu"]')];
  for (const o of old) {
    if (o.dataset.bsp) continue;
    o.dataset.bsp = 1;
    const n = document.createElement('button');
    n.type = 'button'; n.className = o.className.replace(/headerSyncButton|syncButton/g, '').trim() + ' bsp-head'; n.title = 'Watch together'; n.setAttribute('aria-label', 'Watch together');
    n.innerHTML = o.innerHTML; n.onclick = lobby;
    o.after(n); o.classList.add('bsp-hide');
  }
  for (const n of document.querySelectorAll('.bsp-head')) {
    const signedIn = !!(window.ApiClient && window.ApiClient.accessToken && window.ApiClient.accessToken());
    n.classList.toggle('hide', !signedIn);
    if (!n.previousElementSibling || !n.previousElementSibling.dataset.bsp) n.remove();
  }
}

// ---- frame-sequential 3D films in Jellyfin's own player
const loadThree = () => window.BspStereo ? Promise.resolve() : new Promise((ok, no) => document.head.append(el('script', { src: root + 'assets/fs3d.js?v=__V__', onload: ok, onerror: no })));
let film = null;                                     // { video, view }
async function hint() {                              // is it called 3D? The player's page does not say which file is playing, the session does
  try {
    const A = window.ApiClient, s = (await A.getJSON(A.getUrl('Sessions', { deviceId: A.deviceId() }))).find(x => x.NowPlayingItem); if (!s) return null;
    const i = await A.getItem(A.getCurrentUserId(), s.NowPlayingItem.Id), m = (i.MediaSources || []).find(x => x.Id === (s.PlayState || {}).MediaSourceId) || (i.MediaSources || [])[0], v = m && (m.MediaStreams || []).find(x => x.Type === 'Video');
    return v ? { id: m.Id, length: (m.RunTimeTicks || 0) / 1e7, fps: v.RealFrameRate, hint: /\b3-?d\b|fs3d|frame.?(seq|alt)/i.test(`${m.Name} ${v.Title || ''}`) } : null;
  } catch { return null; }
}
function nativeCues(video) { const t = []; for (const k of video.textTracks || []) if (k.mode === 'showing') for (const c of k.activeCues || []) t.push((c.text || '').replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')); return t.join('\n'); }
async function player() {
  const video = document.querySelector('.videoPlayerContainer video.htmlvideoplayer');
  if (film && film.video !== video) { film.view.destroy(); film = null; document.querySelectorAll('.bsp-three').forEach(b => b.remove()); }
  if (!video || film || !THREE || player.busy) { threeButton(); return; }
  player.busy = true;
  try { await loadThree(); } catch { return; } finally { player.busy = false; }
  if (!window.BspStereo.supported || film || !video.isConnected) return;
  const press = s => { const b = document.querySelector('#videoOsdPage:not(.hide) ' + s); if (b) b.click(); return !!b; };
  const seek = s => {                                // what the browser has it goes to itself; for the rest Jellyfin's own time line is moved, which fetches it
    const d = video.duration, r = video.seekable, bar = document.querySelector('#videoOsdPage:not(.hide) .osdPositionSlider'); s = Math.max(0, d > 0 && Number.isFinite(d) ? Math.min(s, d - 0.5) : s);
    for (let i = 0; i < r.length; i++) if (s >= r.start(i) && s <= r.end(i)) { video.currentTime = s; return; }
    if (bar && d > 0 && Number.isFinite(d)) { bar.value = s / d * 100; bar.dispatchEvent(new Event('change', { bubbles: true })); } else video.currentTime = s;
  };
  const view = window.BspStereo.create(video, {
    overlay(mode) {
      const box = video.parentNode, own = nativeCues(video);
      if (own) return { text: own };                                   // these are drawn by the video itself, under our picture
      if (!/^(vr|half|sbs)$/.test(mode)) return null;                   // the others lie on top of it and are fine
      const s = box.querySelector('.videoSubtitles'), c = [...box.querySelectorAll('canvas')].find(x => x !== view.canvas);
      if (s && s.innerText.trim()) return { text: s.innerText.trim() };
      if (!c || !c.width) return null;
      const a = c.getBoundingClientRect(), b = view.canvas.getBoundingClientRect(), p = video.videoWidth / video.videoHeight;
      if (!a.width || !b.width) return null;
      // In a half as wide as the screen the picture has another shape, so place the subtitles relative to the picture.
      const from = fit(b.width / b.height, p), to = mode === 'sbs' ? fit(b.width / 2 / b.height, p) : mode === 'vr' ? { x: 0, y: 0, w: 1, h: 1 } : from;
      const X = v => to.x + (v - from.x) / from.w * to.w, Y = v => to.y + (v - from.y) / from.h * to.h, l = (a.left - b.left) / b.width, t = (a.top - b.top) / b.height;
      return { canvas: c, rect: [X(l), Y(t), a.width / b.width / from.w * to.w, a.height / b.height / from.h * to.h] };
    },
    control: (k, v) => {                             // Jellyfin's own pause button where it is there, so that its player knows; else the film itself
      if (k === 'seek') seek(v); else if (k === 'back' || k === 'fwd') seek(video.currentTime + (k === 'fwd' ? 10 : -10));
      else if (k === 'toggle' && !press('.btnPause')) { if (video.paused) video.play().catch(() => {}); else video.pause(); }
    },
    state: () => ({ paused: video.paused, time: video.currentTime, duration: video.duration || 0, can: true }),
    onswap: v => save('3dswap', v),
    on3d: () => start3d(), onchange: threeButton
  });
  view.swap = saved('3dswap', false); film = { video, view, id: null };
  const look = async () => { const h = await hint(); if (!film || film.view !== view || !h || Math.abs(h.length - video.duration) > 3) return false; if (film.id === h.id) return true;     // the session can still name the film before this one
    film.id = h.id; view.source(h); if (view.is3d) start3d(); else if (view.mode !== 'off') view.set('off'); threeButton(); return true; };
  const again = () => { let n = 0; const go = async () => { if (film && film.view === view && !await look() && ++n < 6) setTimeout(go, 1500); }; setTimeout(go, 800); };
  video.addEventListener('loadstart', () => { if (film && film.view === view) { film.id = null; view.source(); threeButton(); } });
  video.addEventListener('loadedmetadata', again); if (video.readyState) again();
}
window.bspFilm = () => film;                         // for tests and bug reports
const fit = (view, pic) => pic > view ? { x: 0, w: 1, h: view / pic, y: (1 - view / pic) / 2 } : { y: 0, h: 1, w: pic / view, x: (1 - pic / view) / 2 };
function start3d() { const old = saved('3d', null); if (!film.view.vr && film.view.mode !== (old || 'flat')) film.view.set(old || 'flat'); threeButton(); }
function threeButton() {
  const bar = document.querySelector('#videoOsdPage:not(.hide) .videoOsdBottom .buttons'), on = !!film && film.view.is3d;
  let b = bar && bar.querySelector('.bsp-three');
  if (!bar || !on) { if (b) b.classList.add('hide'); return; }
  if (!b) { b = el('button', { type: 'button', className: 'paper-icon-button-light autoSize bsp-three', title: '3D picture', ariaLabel: '3D picture', onclick: threeDialog }, el('b', { textContent: '3D' })); const next = bar.querySelector('.btnVideoOsdSettings'); if (next) next.before(b); else bar.append(b); }
  b.classList.remove('hide');
}
function threeDialog() {
  const view = film.view, err = el('p', { className: 'b-err', hidden: true, textContent: 'That did not start. Try again.', style: 'margin:0' });
  const rows = window.BspStereo.modes().map(m => el('label', { className: 'b-opt b-round' }, el('input', { type: 'radio', name: 'bsp3d', checked: view.mode === m.key, onclick: async () => { if (m.key !== 'vr') save('3d', m.key); if (await view.set(m.key)) d.close(); else err.hidden = false; } }), el('span', {}, el('b', { textContent: m.name }), el('small', { textContent: m.more }))));
  const swap = option(view.swap, 'Swap the eyes', 'If near things look far away', () => { view.swap = swap.i.checked; save('3dswap', swap.i.checked); });
  const d = dialog('3D picture', top(null, '3D picture', 'This film holds both eyes one after the other. How do you watch it?'), el('div', {}, ...rows, swap.row), err);
}

let queued = false;
const run = () => { queued = false; try { header(); if (window.ApiClient) { detail(); player(); } } catch (e) { console.warn('Better SyncPlay', e); } };
new MutationObserver(() => { if (!queued) { queued = true; setTimeout(run, 120); } }).observe(document.documentElement, { childList: true, subtree: true });
addEventListener('hashchange', () => setTimeout(run, 50));
run();
})();
