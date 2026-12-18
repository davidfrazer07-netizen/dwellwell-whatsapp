// App state, GitHub sync and the WhatsApp Cloud API. The dashboard writes the config, the engine
// writes the activity. Both are AES-encrypted with the passphrase, because the repo is public.
import { encryptJSON, decryptJSON, randomId, b64 } from './core/crypto.js';
import { emptyActivity, emptyConfig } from './core/plan.js';
import { applyEvents } from './core/events.js';
import { dialog } from './ui.js';

const API = 'https://api.github.com';
const CONFIG_PATH = 'data/config.enc.json';
const ACTIVITY_PATH = 'data/activity.enc.json';
const LS_KEY = 'wave:conn';
const LS_WA = 'wave:wa-token';

const listeners = new Set();
export const state = {
  mode: null, // 'github' | 'demo'
  conn: null, // { owner, repo, token, passphrase }
  config: null,
  activity: null,
  sha: { config: null, activity: null },
  etag: null,
  etagConfig: null,
  sync: 'idle',
  syncError: '',
  secrets: new Set(),
  lastRun: null,
  live: 0, // webhook events applied since the last engine run
};

export const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
export const emit = (what) => listeners.forEach((fn) => fn(what));

function lsGet(k, store = localStorage) { try { return JSON.parse(store.getItem(k) || 'null'); } catch { return null; } }
function lsSet(k, v, store = localStorage) { try { store.setItem(k, JSON.stringify(v)); } catch { /* blocked */ } }
function lsDel(k) { try { localStorage.removeItem(k); sessionStorage.removeItem(k); } catch { /* blocked */ } }

export function savedConnection() { return lsGet(LS_KEY) || lsGet(LS_KEY, sessionStorage); }
export function forgetConnection() { lsDel(LS_KEY); lsDel(LS_WA); }

export function guessRepo() {
  const m = location.hostname.match(/^([a-z0-9-]+)\.github\.io$/i);
  const repo = location.pathname.split('/').filter(Boolean)[0];
  return m ? { owner: m[1], repo: repo || `${m[1]}.github.io` } : { owner: '', repo: '' };
}
export const pagesBase = () => (state.conn ? `https://${state.conn.owner.toLowerCase()}.github.io/${state.conn.repo}` : location.origin);

async function gh(path, { method = 'GET', body, headers = {} } = {}) {
  const { token, owner, repo } = state.conn;
  const url = path.startsWith('http') ? path : `${API}/repos/${owner}/${repo}${path}`;
  const res = await fetch(url, {
    method,
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', ...headers },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  if (res.status === 304) return { status: 304 };
  if (res.status === 404) return { status: 404 };
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).message || msg; } catch { /* not json */ }
    if (res.status === 403 && /personal access token/i.test(msg)) {
      const need = path.includes('/secrets') ? 'Secrets' : path.includes('/actions') ? 'Actions' : 'Contents';
      msg = `the token isn’t allowed to ${method === 'GET' ? 'read' : 'write'} ${need}. Give it ${need}: Read and write on ${repo}`;
    }
    const err = new Error(`GitHub: ${msg} (${res.status})`);
    err.status = res.status;
    throw err;
  }
  if (res.status === 204) return { status: 204 };
  return { status: res.status, data: await res.json(), etag: res.headers.get('ETag') };
}

async function readEncrypted(path, etag) {
  const r = await gh(`/contents/${path}?ref=main&t=${Date.now()}`, { headers: etag ? { 'If-None-Match': etag } : {} });
  if (r.status === 404 || r.status === 304) return r;
  let content = r.data.content;
  if (!content && r.data.sha) content = (await gh(`/git/blobs/${r.data.sha}`)).data.content; // over 1 MB
  const box = JSON.parse(new TextDecoder().decode(b64.fromB64(content.replace(/\n/g, ''))));
  return { status: 200, sha: r.data.sha, etag: r.etag, data: await decryptJSON(box, state.conn.passphrase) };
}

function migrate(cfg) {
  const base = emptyConfig();
  return { ...base, ...cfg, settings: { ...base.settings, ...(cfg.settings || {}) } };
}
function migrateActivity(a) {
  const base = emptyActivity();
  return { ...base, ...a, events: { ...base.events, ...(a?.events || {}) } };
}

export async function connect({ owner, repo, token, passphrase, remember }) {
  state.conn = { owner: owner.trim(), repo: repo.trim(), token: token.trim(), passphrase };
  const info = await gh('');
  if (info.status === 404) throw new Error('Repository not found, or the token can’t see it');
  if (!info.data.permissions?.push) throw new Error('The token needs write access to this repository');
  const cfg = await readEncrypted(CONFIG_PATH);
  state.config = cfg.status === 404 ? emptyConfig() : migrate(cfg.data);
  state.sha.config = cfg.sha || null;
  state.etagConfig = cfg.etag || null;
  const act = await readEncrypted(ACTIVITY_PATH);
  state.activity = migrateActivity(act.status === 404 ? null : act.data);
  state.sha.activity = act.sha || null;
  state.etag = act.etag || null;
  state.mode = 'github';
  lsSet(LS_KEY, state.conn, remember ? localStorage : sessionStorage);
  if (remember) { try { sessionStorage.removeItem(LS_KEY); } catch { /* blocked */ } }
  if (cfg.status === 404) await saveNow('Create WAVE config');
  refreshSecrets().then(async () => {
    if (!state.secrets.has('WAVE_PASSPHRASE')) await setSecret('WAVE_PASSPHRASE', passphrase).catch(() => {});
  }).catch(() => {});
  refreshRun().catch(() => {});
  pullLive().catch(() => {});
  emit('all');
}

export function startDemo(demo) {
  state.mode = 'demo';
  state.conn = null;
  state.config = demo.config;
  state.activity = demo.activity;
  state.lastRun = { status: 'completed', conclusion: 'success', at: new Date(Date.now() - 6 * 60000).toISOString() };
  emit('all');
}

// --- saving ---------------------------------------------------------------------------------
let saveTimer = null;
let saving = null;
export function update(mutator, { silent = false, now = false } = {}) {
  mutator(state.config);
  if (!silent) emit('config');
  if (state.mode !== 'github') return Promise.resolve();
  state.sync = 'pending';
  emit('sync');
  clearTimeout(saveTimer);
  if (now) return saveNow();
  saveTimer = setTimeout(() => saveNow().catch(() => {}), 1200);
  return Promise.resolve();
}

async function putConfig(message) {
  const box = await encryptJSON(state.config, state.conn.passphrase);
  const content = b64.toB64(new TextEncoder().encode(JSON.stringify(box)));
  const r = await gh(`/contents/${CONFIG_PATH}`, { method: 'PUT', body: { message, content, branch: 'main', ...(state.sha.config ? { sha: state.sha.config } : {}) } });
  state.sha.config = r.data.content.sha;
  state.etagConfig = null;
  state.sync = 'saved';
  state.syncError = '';
}

async function loadLatestConfig() {
  const r = await readEncrypted(CONFIG_PATH);
  state.config = migrate(r.data);
  state.sha.config = r.sha;
  state.etagConfig = r.etag;
  state.sync = 'saved';
  emit('all');
}

async function resolveConflict(message) {
  const keep = await dialog({
    title: 'Saved somewhere else too',
    body: '<p class="sec" style="margin:0">WAVE was saved from another tab or device after this page loaded. Keep what’s on this screen (replaces the other changes), or load the newer version (drops changes made here).</p>',
    submit: 'Keep this version',
    cancel: 'Load newer version',
  });
  if (keep) {
    state.sha.config = (await gh(`/contents/${CONFIG_PATH}?ref=main&t=${Date.now()}`)).data?.sha || null;
    await putConfig(message);
  } else await loadLatestConfig();
}

export async function saveNow(message = 'Update WAVE config') {
  if (state.mode !== 'github') return;
  clearTimeout(saveTimer);
  if (saving) await saving.catch(() => {});
  state.sync = 'saving';
  emit('sync');
  saving = (async () => {
    try {
      await putConfig(message);
    } catch (err) {
      if (err.status !== 409 && err.status !== 422) { state.sync = 'error'; state.syncError = err.message; throw err; }
      try { await resolveConflict(message); } catch (e2) { state.sync = 'error'; state.syncError = e2.message; throw e2; }
    } finally {
      saving = null;
      emit('sync');
    }
  })();
  return saving;
}

export async function refreshConfig() {
  if (state.mode !== 'github' || state.sync === 'pending' || state.sync === 'saving' || saving) return;
  const r = await readEncrypted(CONFIG_PATH, state.etagConfig);
  if (r.status !== 200) return;
  state.etagConfig = r.etag;
  if (r.sha === state.sha.config) return;
  state.config = migrate(r.data);
  state.sha.config = r.sha;
  emit('all');
}

/** Reload the engine's activity file, then layer on webhook events that came in since. */
export async function refreshActivity() {
  if (state.mode !== 'github') return [];
  const before = new Set(state.activity.inbound.map((m) => m.id));
  const r = await readEncrypted(ACTIVITY_PATH, state.etag);
  if (r.status === 200) {
    state.activity = migrateActivity(r.data);
    state.sha.activity = r.sha;
    state.etag = r.etag;
    state.live = 0;
  }
  await pullLive().catch(() => {});
  emit('activity');
  return state.activity.inbound.filter((m) => !before.has(m.id));
}

/** Receipts and replies straight from the webhook worker, so the screen doesn't wait for the engine. */
export async function pullLive() {
  const s = state.config?.settings;
  if (state.mode !== 'github' || !s?.workerUrl || !s?.workerToken) return 0;
  const res = await fetch(`${s.workerUrl.replace(/\/+$/, '')}/events?after=${state.activity.events.cursor || 0}&limit=5000`, { headers: { Authorization: `Bearer ${s.workerToken}` }, cache: 'no-store' });
  if (!res.ok) throw new Error(`Webhook worker: HTTP ${res.status}`);
  const r = await res.json();
  if (!r.events.length) return 0;
  applyEvents(state.activity, r.events);
  state.activity.events.cursor = r.last; // in memory only; the engine keeps its own cursor
  state.live += r.events.length;
  return r.events.length;
}

export async function refreshSecrets() {
  if (state.mode !== 'github') return;
  const r = await gh('/actions/secrets?per_page=100');
  state.secrets = new Set((r.data?.secrets || []).map((s) => s.name));
  emit('secrets');
}

export async function refreshRun() {
  if (state.mode !== 'github') return;
  const r = await gh('/actions/workflows/engine.yml/runs?per_page=1');
  const run = r.data?.workflow_runs?.[0];
  state.lastRun = run ? { status: run.status, conclusion: run.conclusion, at: run.updated_at, url: run.html_url } : null;
  emit('run');
}

export async function runEngine(dryRun = false) {
  if (state.mode !== 'github') throw new Error('Connect a repository to run the engine');
  await saveNow();
  await gh('/actions/workflows/engine.yml/dispatches', { method: 'POST', body: { ref: 'main', inputs: { dry_run: dryRun } } });
  setTimeout(() => refreshRun().catch(() => {}), 4000);
}

/** Encrypt a value with the repo's public key (libsodium sealed box) and store it as an Actions secret. */
export async function setSecret(name, value) {
  if (state.mode !== 'github') throw new Error('Connect a repository first');
  const { default: sodium } = await import('https://esm.sh/libsodium-wrappers@0.7.15');
  await sodium.ready;
  const key = (await gh('/actions/secrets/public-key')).data;
  const sealed = sodium.crypto_box_seal(sodium.from_string(value), sodium.from_base64(key.key, sodium.base64_variants.ORIGINAL));
  await gh(`/actions/secrets/${name}`, { method: 'PUT', body: { encrypted_value: sodium.to_base64(sealed, sodium.base64_variants.ORIGINAL), key_id: key.key_id } });
  state.secrets.add(name);
  emit('secrets');
}

// --- brochures --------------------------------------------------------------------------------
const slug = (s) => String(s).toLowerCase().replace(/\.pdf$/i, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'brochure';

/**
 * Brochures are public marketing files, so they're committed unencrypted to app/brochures/ and
 * served by GitHub Pages. WhatsApp fetches each one from that link when a message goes out.
 */
export async function uploadBrochure(file) {
  const id = randomId(4);
  const fileName = `${slug(file.name)}-${id}.pdf`;
  const meta = { id, name: file.name.replace(/[^\w .()&-]/g, '').slice(0, 80) || 'Brochure.pdf', file: fileName, size: file.size, addedAt: new Date().toISOString() };
  if (state.mode !== 'github') return { ...meta, url: '#demo' };
  const content = b64.toB64(new Uint8Array(await file.arrayBuffer()));
  await gh(`/contents/app/brochures/${fileName}`, { method: 'PUT', body: { message: `Add brochure ${meta.name}`, content, branch: 'main' } });
  return { ...meta, url: `${pagesBase()}/brochures/${fileName}` };
}

export async function deleteBrochure(b) {
  if (state.mode !== 'github' || !b.file) return;
  const path = `/contents/app/brochures/${b.file}`;
  const r = await gh(`${path}?ref=main&t=${Date.now()}`);
  if (r.status === 404) return;
  await gh(path, { method: 'DELETE', body: { message: `Remove brochure ${b.name}`, sha: r.data.sha, branch: 'main' } });
}

// --- WhatsApp Cloud API -------------------------------------------------------------------------
// The access token stays on this device and in the WA_TOKEN Actions secret: never in the repo.
export const waToken = () => lsGet(LS_WA) || lsGet(LS_WA, sessionStorage) || '';
export function rememberWaToken(t) { lsSet(LS_WA, t, savedConnection() && localStorage.getItem(LS_KEY) ? localStorage : sessionStorage); }

export async function graph(path, { method = 'GET', body, token = waToken(), form } = {}) {
  if (state.mode === 'demo') throw new Error('Sample data: connect a real WhatsApp number to do this');
  if (!token) throw new Error('Paste the WhatsApp access token in Settings on this device first');
  const v = state.config?.settings?.graphVersion || 'v23.0';
  const res = await fetch(`https://graph.facebook.com/${v}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: form || (body ? JSON.stringify(body) : undefined),
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok || data.error) {
    const e = data.error || {};
    const err = new Error(e.error_user_msg || e.error_data?.details || e.message || `Meta: HTTP ${res.status}`);
    err.meta = e;
    throw err;
  }
  return data;
}

/** Check a token + phone number ID, and find the WhatsApp Business Account behind it. */
export async function verifyWhatsApp({ token, phoneNumberId, wabaId }) {
  const phone = await graph(`${phoneNumberId}?fields=verified_name,display_phone_number,quality_rating,status,name_status`, { token });
  let waba = wabaId;
  if (!waba) {
    try {
      const dbg = await graph(`debug_token?input_token=${encodeURIComponent(token)}`, { token });
      const scope = (dbg.data?.granular_scopes || []).find((g) => g.scope === 'whatsapp_business_management');
      waba = scope?.target_ids?.[0] || '';
    } catch { /* fill in by hand */ }
  }
  let appId = '';
  try { appId = (await graph('app', { token })).id || ''; } catch { /* only needed to create templates with a brochure */ }
  return { phone, wabaId: waba, appId };
}

export async function loadTemplates() {
  const s = state.config.settings;
  if (!s.wabaId) throw new Error('Add the WhatsApp Business Account ID in Settings');
  const r = await graph(`${s.wabaId}/message_templates?fields=name,language,status,category,components,parameter_format,rejected_reason,quality_score&limit=200`);
  state.activity.templates = (r.data || []).map((t) => ({ id: t.id, name: t.name, language: t.language, status: t.status, category: t.category, components: t.components, parameter_format: t.parameter_format, rejected_reason: t.rejected_reason, quality: t.quality_score?.score }));
  emit('activity');
  return state.activity.templates;
}

/** Upload a sample file with the Resumable Upload API, for a template's example header. */
async function uploadExample(file) {
  const s = state.config.settings;
  let appId = s.appId;
  if (!appId) { appId = (await graph('app')).id; update((c) => { c.settings.appId = appId; }); }
  const session = await graph(`${appId}/uploads?file_name=${encodeURIComponent(file.name)}&file_length=${file.size}&file_type=${encodeURIComponent(file.type || 'application/pdf')}`, { method: 'POST' });
  const v = s.graphVersion || 'v23.0';
  const res = await fetch(`https://graph.facebook.com/${v}/${session.id}`, { method: 'POST', headers: { Authorization: `OAuth ${waToken()}`, file_offset: '0' }, body: file });
  const data = await res.json();
  if (!res.ok || !data.h) throw new Error(data.error?.message || 'Upload of the example brochure failed');
  return data.h;
}

/** Submit a template for Meta's review. */
export async function createTemplate({ name, language, category, headerFile, headerText, body, footer, buttons, examples }) {
  const s = state.config.settings;
  const components = [];
  if (headerFile) components.push({ type: 'HEADER', format: 'DOCUMENT', example: { header_handle: [await uploadExample(headerFile)] } });
  else if (headerText) components.push({ type: 'HEADER', format: 'TEXT', text: headerText });
  components.push({ type: 'BODY', text: body, ...(examples?.length ? { example: { body_text: [examples] } } : {}) });
  if (footer) components.push({ type: 'FOOTER', text: footer });
  if (buttons?.length) components.push({ type: 'BUTTONS', buttons });
  const r = await graph(`${s.wabaId}/message_templates`, { method: 'POST', body: { name, language, category, components } });
  await loadTemplates().catch(() => {});
  return r;
}

/** Free-form reply inside the 24-hour customer service window. */
export async function sendReply(to, text) {
  const s = state.config.settings;
  const r = await graph(`${s.phoneNumberId}/messages`, { method: 'POST', body: { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { body: text, preview_url: true } } });
  return r.messages?.[0]?.id;
}

/** One template message, for a test send to your own number. */
export async function sendPayload(payload) {
  const s = state.config.settings;
  return graph(`${s.phoneNumberId}/messages`, { method: 'POST', body: payload });
}

export const newId = () => randomId(6);
