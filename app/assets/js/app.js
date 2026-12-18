// Shell, router, polling and reply notifications.
import { state, onChange, savedConnection, connect, refreshActivity, refreshConfig, refreshRun, runEngine, startDemo } from './store.js';
import { html, icon, brand, $, ago, toast } from './ui.js';
import { prettyPhone } from './core/contacts.js';
import { makeDemo } from './demo.js';
import connectView from './views/connect.js';
import overview from './views/overview.js';
import contacts from './views/contacts.js';
import campaigns from './views/campaigns.js';
import templates from './views/templates.js';
import brochures from './views/brochures.js';
import inbox from './views/inbox.js';
import settings from './views/settings.js';

const ROUTES = [
  { path: '', view: overview, label: 'Overview', icon: 'overview' },
  { path: 'campaigns', view: campaigns, label: 'Campaigns', icon: 'megaphone' },
  { path: 'inbox', view: inbox, label: 'Inbox', icon: 'msg' },
  { path: 'contacts', view: contacts, label: 'Contacts', icon: 'users' },
  { path: 'brochures', view: brochures, label: 'Brochures', icon: 'book' },
  { path: 'templates', view: templates, label: 'Templates', icon: 'file' },
  { path: 'settings', view: settings, label: 'Settings', icon: 'sliders', group: 'end' },
];

const app = document.getElementById('app');
let current = null;
let cleanup = null;

function parseHash() {
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  return { path: parts[0] || '', param: parts[1] ? decodeURIComponent(parts[1]) : null };
}

export const unreadCount = () => {
  const read = state.config?.inboxRead || {};
  return (state.activity?.inbound || []).filter((m) => !read[m.id]).length;
};

function shell() {
  const { path } = parseHash();
  const unread = unreadCount();
  const link = (r) => html`<a href="#/${r.path}" aria-current="${r.path === path ? 'page' : 'false'}">${icon(r.icon)}<span>${r.label}</span>${r.path === 'inbox' && unread ? html`<span class="count">${unread}</span>` : ''}</a>`;
  app.innerHTML = html`
    <div class="shell">
      <aside class="side" id="side">
        ${brand()}
        <nav class="nav" aria-label="Main">${ROUTES.filter((r) => !r.group).map(link)}</nav>
        <div class="nav-label">${state.config?.settings?.businessName || 'Workspace'}</div>
        <nav class="nav" aria-label="Workspace" style="margin-top:0">${ROUTES.filter((r) => r.group).map(link)}</nav>
        <div class="side-foot" id="side-foot"></div>
      </aside>
      <div class="main">
        <div class="mob-bar"><button class="btn ghost icon" id="menu" aria-label="Menu">${icon('menu')}</button>${brand()}</div>
        <main class="page" id="view"></main>
      </div>
    </div>`.s;
  $('#menu').addEventListener('click', () => $('#side').classList.toggle('open'));
  $('#side').addEventListener('click', (e) => { if (e.target.closest('a')) $('#side').classList.remove('open'); });
  footer();
}

function footer() {
  const el = $('#side-foot');
  if (!el) return;
  const demo = state.mode === 'demo';
  const sync = { idle: ['ok', 'Saved'], pending: ['busy', 'Unsaved changes'], saving: ['busy', 'Saving'], saved: ['ok', 'Saved to GitHub'], error: ['err', 'Save failed'] }[state.sync] || ['ok', 'Saved'];
  const run = state.lastRun;
  const runTone = !run ? '' : run.status !== 'completed' ? 'busy' : run.conclusion === 'success' ? 'ok' : 'err';
  const runText = !run ? 'Engine hasn’t run yet' : run.status !== 'completed' ? 'Engine running' : `Engine ran ${ago(run.at)}`;
  const ph = state.activity?.phone;
  const dark = document.documentElement.classList.contains('dark');
  el.innerHTML = html`
    ${ph ? html`<div class="status-line"><span class="dot ${ph.quality === 'GREEN' ? 'ok' : ph.quality === 'RED' ? 'err' : 'busy'}"></span>${ph.display || prettyPhone(ph.phone) || 'WhatsApp number'}</div>` : html`<div class="status-line"><span class="dot"></span>WhatsApp not connected</div>`}
    ${demo ? html`<div class="status-line"><span class="dot busy"></span>Sample data, not saved</div>`
    : html`<div class="status-line" title="${state.syncError}"><span class="dot ${sync[0]}"></span>${sync[1]}</div>`}
    <div class="status-line"><span class="dot ${runTone}"></span>${runText}</div>
    <div class="row" style="gap:6px">
      ${demo ? html`<button class="btn sm" data-exit-demo>Sign in</button>`
      : html`<button class="btn sm" id="run-now" title="Send what’s due and fetch receipts now">${icon('play')}Run now</button>`}
      <button class="btn sm ghost icon right" id="theme" aria-label="${dark ? 'Light' : 'Dark'} mode" title="${dark ? 'Light' : 'Dark'} mode">${icon(dark ? 'sun' : 'moon')}</button>
    </div>`.s;
  $('#run-now')?.addEventListener('click', async (ev) => {
    ev.currentTarget.disabled = true;
    try { await runEngine(false); toast('Engine started. Results show in a minute or two'); } catch (err) { toast(err.message); }
  });
  $('#theme').addEventListener('click', () => {
    const on = document.documentElement.classList.toggle('dark');
    try { localStorage.setItem('wave:theme', on ? 'dark' : 'light'); } catch { /* blocked */ }
    footer();
  });
  $('[data-exit-demo]')?.addEventListener('click', () => { state.mode = null; location.hash = ''; boot(); });
}

function navCounts() {
  const a = $('a[href="#/inbox"]');
  if (!a) return;
  const n = unreadCount();
  let c = a.querySelector('.count');
  if (n && !c) { c = document.createElement('span'); c.className = 'count'; a.append(c); }
  if (c) { if (n) c.textContent = n; else c.remove(); }
}

function route() {
  if (!state.mode) return;
  const { path, param } = parseHash();
  const r = ROUTES.find((x) => x.path === path) || ROUTES[0];
  if (!$('#view')) shell();
  document.querySelectorAll('.nav a').forEach((a) => a.setAttribute('aria-current', a.getAttribute('href') === `#/${r.path}` ? 'page' : 'false'));
  if (cleanup) cleanup();
  current = r;
  const root = $('#view');
  root.classList.remove('enter');
  void root.offsetWidth;
  root.classList.add('enter');
  document.title = `${r.label} · WAVE`;
  cleanup = r.view.render(root, { param }) || null;
  window.scrollTo(0, 0);
}

function rerender(what) {
  if (!current || !state.mode) return;
  const on = current.view.rerenderOn || ['activity', 'config'];
  const typing = document.activeElement?.closest?.('#view') && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
  if (what !== 'all' && typing) return;
  if (document.querySelector('dialog[open]') && what !== 'all') return;
  if (what === 'all' || on.includes(what)) {
    if (cleanup) cleanup();
    cleanup = current.view.render($('#view'), parseHash()) || null;
  }
}

onChange((what) => {
  if (what === 'all') { shell(); route(); return; }
  if (['sync', 'run', 'secrets'].includes(what)) { footer(); if (current?.view.rerenderOn?.includes(what)) rerender(what); return; }
  navCounts();
  if (what === 'activity') footer();
  rerender(what);
});

function notify(newOnes) {
  for (const m of newOnes.slice(-5)) {
    const title = `${m.optOut ? 'Opt-out' : 'Reply'} from ${m.name || prettyPhone(m.from)}`;
    toast(title);
    try {
      if ('Notification' in window && Notification.permission === 'granted') {
        const n = new Notification(title, { body: String(m.text).slice(0, 140), tag: m.id });
        n.onclick = () => { window.focus(); location.hash = `#/inbox/${m.from}`; };
      }
    } catch { /* not supported */ }
  }
}

// Live receipts and replies every 30 seconds while the dashboard is open.
setInterval(async () => {
  if (state.mode !== 'github' || document.hidden) return;
  try { notify(await refreshActivity()); } catch { /* offline */ }
}, 30000);
setInterval(async () => {
  if (state.mode !== 'github' || document.hidden) return;
  try { await refreshConfig(); } catch { /* offline */ }
  refreshRun().catch(() => {});
}, 90000);

const VERSION = document.querySelector('meta[name="app-version"]')?.content || 'dev';
let updateShown = false;
async function checkVersion() {
  if (VERSION === 'dev' || updateShown || document.hidden) return;
  try {
    const page = await (await fetch(`./?check=${Date.now()}`, { cache: 'no-store' })).text();
    const live = page.match(/name="app-version" content="([^"]+)"/)?.[1];
    if (live && live !== VERSION) { updateShown = true; toast('A newer version of WAVE is out. Reload the page to get it'); }
  } catch { /* offline */ }
}
setInterval(checkVersion, 300000);
document.addEventListener('visibilitychange', () => { checkVersion(); if (!document.hidden) refreshConfig().catch(() => {}); });

window.addEventListener('hashchange', route);
// Views don't redraw under an open dialog, so catch up when it closes.
window.addEventListener('wave:dialog-closed', () => rerender('config'));
window.addEventListener('beforeunload', (e) => { if (state.sync === 'pending' || state.sync === 'saving') e.preventDefault(); });

export async function boot() {
  if (new URLSearchParams(location.search).has('demo')) { startDemo(makeDemo()); return; }
  const saved = savedConnection();
  if (saved?.token && saved?.passphrase) {
    app.innerHTML = '<div class="empty" style="padding-top:30vh">Opening WAVE</div>';
    let remember = false;
    try { remember = !!localStorage.getItem('wave:conn'); } catch { /* blocked */ }
    try { await connect({ ...saved, remember }); return; } catch (err) {
      connectView.render(app, { error: err.message, prefill: saved });
      return;
    }
  }
  connectView.render(app, {});
}

boot();
