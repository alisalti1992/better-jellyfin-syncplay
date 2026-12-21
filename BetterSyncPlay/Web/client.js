/* Better SyncPlay: adds "Watch together" to Jellyfin Web. */
(() => {
'use strict';
const REPLACE = __REPLACE__;
const root = new URL('../Together/', location.href.split('#')[0]).href;
const auth = () => ({ 'Content-Type': 'application/json', Authorization: `MediaBrowser Token="${window.ApiClient.accessToken()}"` });
const css = document.createElement('style');
css.textContent = `
.bsp-hide{display:none!important}
#bspDialog{border:1px solid #333a42;border-radius:12px;background:#171b20;color:#eef1f4;width:min(440px,calc(100vw - 32px));padding:20px;font:15px/1.45 system-ui,"Segoe UI",Roboto,"Noto Sans Thai",sans-serif}
#bspDialog::backdrop{background:rgba(0,0,0,.7)}
#bspDialog h2{margin:0 0 6px;font-size:20px}
#bspDialog p{margin:0 0 14px;color:#a3adb8}
#bspDialog .bsp-row{display:flex;gap:8px;margin:0 0 12px}
#bspDialog input{flex:1;min-width:0;min-height:42px;box-sizing:border-box;border:1px solid #333a42;border-radius:6px;background:#0b0d10;color:inherit;padding:0 10px;font:inherit}
#bspDialog button{min-height:42px;border-radius:6px;border:1px solid #333a42;background:none;color:inherit;padding:0 14px;font:inherit;cursor:pointer;white-space:nowrap}
#bspDialog button:hover{background:rgba(255,255,255,.1)}
#bspDialog button.bsp-main{background:#00a4dc;border-color:#00a4dc;color:#00131b;font-weight:600}
#bspDialog :focus-visible{outline:2px solid #00a4dc;outline-offset:2px}
#bspDialog .bsp-end{display:flex;justify-content:flex-end;gap:8px;margin-top:4px}
#bspDialog ul{list-style:none;padding:0;margin:0 0 14px}
#bspDialog li{display:flex;gap:10px;align-items:center;justify-content:space-between;padding:6px 0}`;
document.head.append(css);

const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
function dialog(...kids) {
  document.getElementById('bspDialog')?.remove();
  const d = el('dialog', { id: 'bspDialog' }, ...kids);
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', e => { if (e.target === d) d.close(); });
  document.body.append(d); d.showModal(); return d;
}
const linkOf = code => `${root}p/${code}`;
function remember(p) { try { localStorage.setItem('bsp-host-' + p.code, JSON.stringify(p.hostKey)); } catch { /* private window */ } }

async function create(itemId) {
  let r;
  try { r = await fetch(root + 'Parties', { method: 'POST', headers: auth(), body: JSON.stringify({ ItemId: itemId, PositionMs: 0 }) }); } catch { r = null; }
  if (!r || !r.ok) { dialog(el('h2', { textContent: 'The party could not be created' }), el('p', { textContent: 'Reload Jellyfin and try again.' }), el('div', { className: 'bsp-end' }, el('button', { textContent: 'Close', onclick: e => e.target.closest('dialog').close() }))); return; }
  const p = await r.json(); remember(p);
  const link = linkOf(p.code), field = el('input', { value: link, readOnly: true, ariaLabel: 'Invite link', onfocus: e => e.target.select() });
  const copy = el('button', { textContent: 'Copy', onclick: async () => { try { await navigator.clipboard.writeText(link); copy.textContent = 'Copied'; } catch { field.select(); document.execCommand('copy'); copy.textContent = 'Copied'; } } });
  dialog(el('h2', { textContent: 'Your watch party is ready' }), el('p', { textContent: 'Send this link to your friends. It opens in any browser, and only shows this film or series.' }),
    el('div', { className: 'bsp-row' }, field, copy),
    el('div', { className: 'bsp-end' }, el('button', { textContent: 'Close', onclick: e => e.target.closest('dialog').close() }), el('button', { className: 'bsp-main', textContent: 'Open the party', onclick: () => { location.href = link; } })));
}
async function lobby() {
  let list = [];
  try { const r = await fetch(root + 'Parties', { headers: auth() }); if (r.ok) list = await r.json(); } catch { /* show the rest */ }
  list.forEach(remember);
  const field = el('input', { placeholder: 'Paste an invite link', ariaLabel: 'Invite link' });
  const go = () => { const code = field.value.trim().replace(/[/?#]+$/, '').split('/').pop(); if (code) location.href = linkOf(encodeURIComponent(code)); };
  field.onkeydown = e => { if (e.key === 'Enter') go(); };
  dialog(el('h2', { textContent: 'Watch together' }),
    el('p', { textContent: 'Open a film or an episode and choose “Watch together” to start a party.' }),
    ...(list.length ? [el('ul', {}, ...list.map(p => el('li', {}, el('span', { textContent: `${p.title} (${p.people} watching)` }), el('button', { textContent: 'Open', onclick: () => { location.href = linkOf(p.code); } }))))] : []),
    el('div', { className: 'bsp-row' }, field, el('button', { textContent: 'Join', onclick: go })),
    el('div', { className: 'bsp-end' }, el('button', { textContent: 'Close', onclick: e => e.target.closest('dialog').close() })));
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
    b.onclick = () => create(b.dataset.id);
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
let queued = false;
const run = () => { queued = false; try { header(); if (window.ApiClient) detail(); } catch (e) { console.warn('Better SyncPlay', e); } };
new MutationObserver(() => { if (!queued) { queued = true; setTimeout(run, 120); } }).observe(document.documentElement, { childList: true, subtree: true });
addEventListener('hashchange', () => setTimeout(run, 50));
run();
})();
