// WAVE engine. Runs on GitHub Actions every 15 minutes, and straight away when the dashboard
// launches a campaign. It reads delivery receipts and replies from the webhook worker, checks the
// number's health and Meta's limit, sends what fits, and saves data/activity.enc.json.
import { readFile, writeFile } from 'node:fs/promises';
import { encryptJSON, decryptJSON } from '../app/assets/js/core/crypto.js';
import { applyEvents } from '../app/assets/js/core/events.js';
import {
  emptyActivity, planRun, messagePayload, classifyError, audience, effectiveStatus, DAY,
} from '../app/assets/js/core/plan.js';

const ROOT = new URL('..', import.meta.url).pathname;
const CONFIG = `${ROOT}data/config.enc.json`;
const ACTIVITY = `${ROOT}data/activity.enc.json`;
const PASS = process.env.WAVE_PASSPHRASE;
const TOKEN = process.env.WA_TOKEN;
const DRY = process.env.DRY_RUN === '1';
const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function load(path) {
  try { return await decryptJSON(JSON.parse(await readFile(path, 'utf8')), PASS); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

export async function graph(settings, path, { method = 'GET', body, token = TOKEN, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`https://graph.facebook.com/${settings.graphVersion || 'v23.0'}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok || data.error) {
    const err = new Error(data.error?.message || `HTTP ${res.status}`);
    err.meta = data.error || { code: res.status, message: res.statusText };
    throw err;
  }
  return data;
}

// --- webhook events -----------------------------------------------------------------------

async function pullEvents(settings, activity) {
  if (!settings.workerUrl || !settings.workerToken) return { statuses: 0, messages: 0, last: 0 };
  const base = settings.workerUrl.replace(/\/+$/, '');
  let after = activity.events.cursor || 0;
  const all = [];
  for (let page = 0; page < 20; page++) {
    const res = await fetch(`${base}/events?after=${after}&limit=5000`, { headers: { Authorization: `Bearer ${settings.workerToken}` } });
    if (!res.ok) throw new Error(`Webhook worker: HTTP ${res.status}`);
    const r = await res.json();
    all.push(...r.events);
    after = r.last;
    if (!r.more) break;
  }
  const out = applyEvents(activity, all);
  activity.events.cursor = after;
  return { ...out, last: after };
}

// --- number health and templates ----------------------------------------------------------

async function refreshPhone(settings, activity) {
  const fieldSets = [
    'verified_name,display_phone_number,quality_rating,whatsapp_business_manager_messaging_limit,status,name_status,throughput',
    'verified_name,display_phone_number,quality_rating,messaging_limit_tier,status',
  ];
  for (const fields of fieldSets) {
    try {
      const p = await graph(settings, `${settings.phoneNumberId}?fields=${fields}`);
      const lim = p.whatsapp_business_manager_messaging_limit;
      activity.phone = {
        name: p.verified_name, display: p.display_phone_number, quality: p.quality_rating,
        limit: (typeof lim === 'object' ? lim?.messaging_limit || lim?.tier : lim) || p.messaging_limit_tier || activity.phone?.limit || 'TIER_250',
        status: p.status, nameStatus: p.name_status, at: new Date().toISOString(),
      };
      return;
    } catch (e) {
      if (e.meta?.code === 190) throw e;
      if (fields === fieldSets[fieldSets.length - 1]) throw e;
    }
  }
}

async function refreshTemplates(settings, activity) {
  if (!settings.wabaId) return;
  const r = await graph(settings, `${settings.wabaId}/message_templates?fields=name,language,status,category,components,parameter_format,rejected_reason,quality_score&limit=200`);
  activity.templates = (r.data || []).map((t) => ({ id: t.id, name: t.name, language: t.language, status: t.status, category: t.category, components: t.components, parameter_format: t.parameter_format, rejected_reason: t.rejected_reason, quality: t.quality_score?.score }));
}

// --- sending ------------------------------------------------------------------------------

export async function sendBatch({ config, activity, batch, send, now = () => new Date(), perMinute = 600, concurrency = 8 }) {
  const result = { sent: 0, failed: 0, retry: 0, stop: null, paused: {} };
  const byCampaign = new Map();
  const gap = Math.ceil(60000 / Math.max(1, perMinute)) * concurrency;
  let i = 0;
  const pausedNow = new Set();
  async function worker() {
    while (i < batch.length && !result.stop) {
      const { campaign, contact } = batch[i++];
      if (pausedNow.has(campaign.id)) continue;
      const tpl = activity.templates.find((t) => t.name === campaign.template?.name && t.language === campaign.template?.language);
      const brochure = config.brochures.find((b) => b.id === campaign.brochureId);
      const slot = (activity.messages[campaign.id] ||= {});
      const prev = slot[contact.phone];
      const started = Date.now();
      try {
        if (!tpl) throw Object.assign(new Error('template'), { meta: { code: 132001, message: 'Template not found or not approved' } });
        if (tpl.status !== 'APPROVED') throw Object.assign(new Error('template'), { meta: { code: 132001, message: `Template is ${tpl.status}` } });
        const payload = messagePayload(campaign, tpl, contact, config.settings, brochure);
        const r = await send(payload);
        const wamid = r.messages?.[0]?.id;
        slot[contact.phone] = { id: wamid, s: 'sent', at: now().toISOString() };
        if (wamid) activity.wamids[wamid] = [campaign.id, contact.phone];
        result.sent++;
      } catch (e) {
        const c = e.meta ? classifyError(e.meta) : { msg: e.message, pauseCampaign: true };
        const tries = (prev?.tries || 0) + 1;
        if (c.retry && tries < 4) {
          slot[contact.phone] = { s: 'queued', tries, e: c.msg, retryAt: new Date(Date.now() + tries * 60000).toISOString() };
          result.retry++;
          if (c.code === 130429 || c.code === 4 || c.code === 80007) await sleep(5000);
        } else {
          slot[contact.phone] = { s: 'failed', at: now().toISOString(), e: c.msg, code: c.code };
          result.failed++;
          if (c.optOut) activity.optOuts[contact.phone] = { at: now().toISOString(), reason: c.msg };
        }
        if (c.stopRun) result.stop = c.msg;
        if (c.pauseCampaign) { pausedNow.add(campaign.id); result.paused[campaign.id] = c.msg; }
      }
      const st = byCampaign.get(campaign.id) || { n: 0, f: 0 };
      st.n++; if (slot[contact.phone].s === 'failed') st.f++;
      byCampaign.set(campaign.id, st);
      const limit = config.settings.pauseFailRate ?? 0.2;
      if (st.n >= 40 && st.f / st.n > limit && !pausedNow.has(campaign.id)) {
        pausedNow.add(campaign.id);
        result.paused[campaign.id] = `More than ${Math.round(limit * 100)}% of the first ${st.n} messages failed. Paused to protect the number`;
      }
      const wait = gap - (Date.now() - started);
      if (wait > 0) await sleep(wait);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, batch.length) }, worker));
  return result;
}

function markDone(config, activity, now) {
  for (const c of config.campaigns) {
    const st = effectiveStatus(c, activity);
    if (st !== 'sending' && !(st === 'scheduled' && c.scheduleAt && Date.parse(c.scheduleAt) <= now.getTime())) continue;
    const sent = activity.messages[c.id] || {};
    const left = audience(config, c, activity).filter((p) => !sent[p.phone] || sent[p.phone].s === 'queued').length;
    if (!left) (activity.campaigns[c.id] ||= {}).done = now.toISOString();
  }
}

function tidy(activity, now) {
  // wamid index only matters while receipts can still arrive.
  const cutoff = now.getTime() - 30 * DAY;
  for (const [id, [cid, phone]] of Object.entries(activity.wamids)) {
    const m = activity.messages[cid]?.[phone];
    if (!m || (m.at && Date.parse(m.at) < cutoff)) delete activity.wamids[id];
  }
  activity.runs = activity.runs.slice(-200);
}

export async function main() {
  if (!PASS) { log('WAVE_PASSPHRASE is not set. Open the dashboard once to create it.'); return; }
  const config = await load(CONFIG);
  if (!config) { log('No config yet. Open the dashboard to set up.'); return; }
  const activity = { ...emptyActivity(), ...((await load(ACTIVITY)) || {}) };
  for (const k of ['optOuts', 'campaigns', 'wamids', 'messages']) activity[k] ||= {};
  const now = new Date();
  const s = config.settings;
  const run = { at: now.toISOString(), sent: 0, failed: 0, note: '' };

  try {
    const ev = await pullEvents(s, activity);
    run.receipts = ev.statuses; run.replies = ev.messages;
    log(`Webhook: ${ev.statuses} receipts, ${ev.messages} messages`);
  } catch (e) { run.note = `Couldn’t read the webhook worker: ${e.message}`; log(run.note); }

  if (!TOKEN || !s.phoneNumberId) {
    run.note ||= 'WhatsApp isn’t connected yet';
    log(run.note);
  } else {
    try {
      await refreshPhone(s, activity);
      await refreshTemplates(s, activity);
      log(`Number ${activity.phone.display} · quality ${activity.phone.quality} · limit ${activity.phone.limit}`);
      const plan = planRun(config, activity, now);
      log(`Plan: ${plan.batch.length} to send (${plan.used} used of ${plan.cap} in 24h). ${plan.reason}`);
      if (plan.reason && !plan.batch.length) run.note = plan.reason;
      if (DRY) {
        run.note = `Dry run: would send ${plan.batch.length}. ${plan.reason}`.trim();
        for (const { campaign, contact } of plan.batch.slice(0, 20)) log(`  ${campaign.name} → ${contact.phone}`);
      } else if (plan.batch.length) {
        const r = await sendBatch({
          config, activity, batch: plan.batch, perMinute: s.perMinute || 600,
          send: (payload) => graph(s, `${s.phoneNumberId}/messages`, { method: 'POST', body: payload }),
        });
        run.sent = r.sent; run.failed = r.failed;
        for (const [cid, reason] of Object.entries(r.paused)) (activity.campaigns[cid] ||= {}).paused = { at: new Date().toISOString(), reason };
        if (r.stop) run.note = r.stop;
        log(`Sent ${r.sent}, failed ${r.failed}, will retry ${r.retry}${r.stop ? `. Stopped: ${r.stop}` : ''}`);
      }
      markDone(config, activity, new Date());
    } catch (e) {
      const c = e.meta ? classifyError(e.meta) : { msg: e.message };
      run.note = c.msg;
      log(`Error: ${c.msg}`);
    }
  }

  tidy(activity, now);
  activity.runs.push(run);
  await writeFile(ACTIVITY, JSON.stringify(await encryptJSON(activity, PASS)));

  // Clear what's now saved from the worker (it keeps two days anyway).
  if (s.workerUrl && s.workerToken && activity.events.cursor) {
    fetch(`${s.workerUrl.replace(/\/+$/, '')}/prune?upto=${activity.events.cursor}`, { method: 'POST', headers: { Authorization: `Bearer ${s.workerToken}` } }).catch(() => {});
  }
}

export { applyEvents };

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
