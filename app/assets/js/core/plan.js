// Campaign planning: who gets a message, how many fit in Meta's 24-hour limit, what each
// message looks like, and what Meta's error codes mean. Pure functions, shared by the
// dashboard (previews and estimates), the engine (sending) and the tests.
import { firstName } from './contacts.js';

export const DAY = 86400000;
export const MARKETING_RATE_INR = 0.8631; // Meta India marketing rate per delivered message, ex GST (from Oct 2026)
export const UTILITY_RATE_INR = 0.115;

export function emptyConfig() {
  return {
    v: 1,
    settings: {
      businessName: 'DwellWell Estates',
      phoneNumberId: '',
      wabaId: '',
      appId: '',
      graphVersion: 'v23.0',
      defaultCountry: '91',
      timeZone: 'Asia/Kolkata',
      windowStart: '09:00',
      windowEnd: '20:00',
      days: [1, 2, 3, 4, 5, 6, 0],
      dailyCap: 0, // 0 = follow Meta's limit for the number
      perMinute: 600,
      workerUrl: '',
      workerToken: '',
      pauseFailRate: 0.2,
    },
    contacts: [],
    optOuts: {}, // phone -> { at, reason }
    brochures: [],
    campaigns: [],
    inboxRead: {},
  };
}

export function emptyActivity() {
  return {
    v: 1,
    messages: {}, // campaignId -> { phone -> { id, s, at, e } }   s: queued|sent|delivered|read|failed|skipped
    wamids: {}, // wamid -> [campaignId, phone]
    inbound: [], // { id, from, name, text, type, at, campaignId }
    optOuts: {}, // phone -> { at, reason }, found by the engine (STOP replies, error 131050)
    campaigns: {}, // campaignId -> { done: iso, paused: { at, reason } }
    events: { cursor: 0 },
    phone: null, // { name, display, quality, limit, status, at }
    templates: [],
    runs: [],
  };
}

/** Meta's messaging limit, as unique people per moving 24 hours. */
export function tierLimit(tier) {
  if (tier == null || tier === '') return 250;
  if (typeof tier === 'number') return tier;
  const t = String(tier).toUpperCase();
  if (t.includes('UNLIMITED')) return Infinity;
  const m = t.match(/(\d+)\s*(K)?/);
  if (!m) return 250;
  return Number(m[1]) * (m[2] ? 1000 : 1);
}

export const isOptedOut = (phone, config, activity) => !!(config.optOuts?.[phone] || activity?.optOuts?.[phone]);

/** Contacts matching a tag filter, before launch. */
export function matching(config, tags = [], activity = null) {
  return config.contacts.filter((c) => {
    if (isOptedOut(c.phone, config, activity)) return false;
    if (c.optIn === false) return false;
    if (!tags.length) return true;
    return tags.some((t) => (c.tags || []).includes(t));
  });
}

/**
 * People this campaign is for. A launched campaign has a frozen recipient list, so contacts
 * added later don't join it; people who opt out after launch are still dropped.
 */
export function audience(config, campaign, activity = null) {
  if (!campaign.recipients) return matching(config, campaign.audience?.tags || [], activity);
  const byPhone = new Map(config.contacts.map((c) => [c.phone, c]));
  return campaign.recipients.map((p) => byPhone.get(p)).filter((c) => c && !isOptedOut(c.phone, config, activity));
}

/** Status after the engine's own pauses and completions are taken into account. */
export function effectiveStatus(campaign, activity) {
  const st = activity?.campaigns?.[campaign.id];
  if (campaign.status === 'sending' || campaign.status === 'scheduled') {
    if (st?.paused && Date.parse(st.paused.at) > Date.parse(campaign.resumedAt || 0)) return 'paused';
    if (st?.done && Date.parse(st.done) > Date.parse(campaign.resumedAt || 0)) return 'done';
  }
  return campaign.status;
}

/** Unique numbers that received a business-initiated message in the last 24 hours. */
export function usedLast24h(activity, now = Date.now()) {
  const used = new Set();
  for (const byPhone of Object.values(activity.messages || {})) {
    for (const [phone, m] of Object.entries(byPhone)) {
      if (m.s !== 'failed' && m.s !== 'skipped' && m.s !== 'queued' && m.at && now - Date.parse(m.at) < DAY) used.add(phone);
    }
  }
  return used;
}

export function capFor(config, activity) {
  const metaLimit = tierLimit(activity.phone?.limit);
  const own = Number(config.settings.dailyCap) || 0;
  return own ? Math.min(own, metaLimit) : metaLimit;
}

/** Minutes since midnight in a time zone, plus the weekday (0 = Sunday). */
export function localClock(now, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  const days = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { minutes: Number(get('hour')) * 60 + Number(get('minute')), day: days[get('weekday')] };
}
const toMin = (hhmm) => { const [h, m] = String(hhmm || '0:0').split(':').map(Number); return h * 60 + (m || 0); };

export function inWindow(settings, now = new Date()) {
  const { minutes, day } = localClock(now, settings.timeZone || 'Asia/Kolkata');
  if (settings.days && !settings.days.includes(day)) return false;
  const a = toMin(settings.windowStart);
  const b = toMin(settings.windowEnd);
  return a <= b ? minutes >= a && minutes < b : minutes >= a || minutes < b;
}

/**
 * Who to message in this run, across all sending campaigns, oldest first.
 * Returns { batch: [{ campaign, contact }], room, used, reason }.
 */
export function planRun(config, activity, now = new Date()) {
  const used = usedLast24h(activity, now.getTime());
  const cap = capFor(config, activity);
  let room = cap === Infinity ? Infinity : Math.max(0, cap - used.size);
  const live = config.campaigns
    .filter((c) => {
      const st = effectiveStatus(c, activity);
      return st === 'sending' || (st === 'scheduled' && c.scheduleAt && Date.parse(c.scheduleAt) <= now.getTime());
    })
    .sort((a, b) => Date.parse(a.startedAt || a.scheduleAt || a.createdAt) - Date.parse(b.startedAt || b.scheduleAt || b.createdAt));
  if (!live.length) return { batch: [], room, used: used.size, cap, reason: 'Nothing to send' };
  if (!inWindow(config.settings, now)) return { batch: [], room, used: used.size, cap, reason: 'Outside the sending hours', live };
  if (activity.phone?.quality === 'RED') return { batch: [], room, used: used.size, cap, reason: 'The number’s quality is Low (red). Sending is paused to protect it', live };
  const batch = [];
  const thisRun = new Set();
  for (const campaign of live) {
    const sent = activity.messages?.[campaign.id] || {};
    for (const contact of audience(config, campaign, activity)) {
      if (sent[contact.phone] && sent[contact.phone].s !== 'queued') continue;
      if (sent[contact.phone]?.retryAt && Date.parse(sent[contact.phone].retryAt) > now.getTime()) continue;
      // Someone already messaged today (or earlier in this run) still counts once: no new room needed.
      const counted = used.has(contact.phone) || thisRun.has(contact.phone);
      if (!counted && room <= 0) break;
      if (!counted) room--;
      thisRun.add(contact.phone);
      batch.push({ campaign, contact });
    }
  }
  return { batch, room, used: used.size, cap, reason: batch.length ? '' : room <= 0 ? 'Meta’s 24-hour limit is used up. The rest go out as room frees up' : 'Everyone has been sent', live };
}

/** How long a campaign of n people takes under the current limit. */
export function estimateDays(n, cap, usedNow = 0) {
  if (!n) return 0;
  if (cap === Infinity) return 1;
  const first = Math.max(0, cap - usedNow);
  if (n <= first) return 1;
  return 1 + Math.ceil((n - first) / cap);
}

// Template variables: {{1}}, {{2}} or named {{first_name}}.
export function templateVars(text) {
  const out = [];
  String(text || '').replace(/\{\{\s*([\w]+)\s*\}\}/g, (_, v) => { if (!out.includes(v)) out.push(v); return ''; });
  return out;
}

export const FIELD_OPTIONS = [
  ['first_name', 'First name'],
  ['name', 'Full name'],
  ['city', 'City'],
  ['budget', 'Budget'],
  ['business', 'Business name'],
  ['text', 'Fixed text'],
];

/** Value for one variable for one contact. map = { source, text, fallback } */
export function fieldValue(map, contact, settings) {
  const src = map?.source || 'text';
  let v = '';
  if (src === 'first_name') v = firstName(contact.name);
  else if (src === 'name') v = contact.name;
  else if (src === 'city') v = contact.city;
  else if (src === 'budget') v = contact.budget;
  else if (src === 'business') v = settings?.businessName;
  else v = map?.text;
  v = String(v || '').trim() || String(map?.fallback || '').trim() || (src === 'first_name' || src === 'name' ? 'there' : '');
  // WhatsApp rejects parameters with newlines, tabs or more than 4 spaces in a row.
  return v.replace(/[\n\t]+/g, ' ').replace(/ {4,}/g, '   ').slice(0, 300);
}

/** Text the person will see, for previews. */
export function renderBody(template, campaign, contact, settings) {
  const body = (template?.components || []).find((c) => c.type === 'BODY')?.text || '';
  return body.replace(/\{\{\s*([\w]+)\s*\}\}/g, (_, v) => fieldValue(campaign.vars?.[v], contact, settings) || `{{${v}}}`);
}

/** The Cloud API request body for one message. */
export function messagePayload(campaign, template, contact, settings, brochure) {
  const components = [];
  const header = (template?.components || []).find((c) => c.type === 'HEADER');
  if (header && ['DOCUMENT', 'IMAGE', 'VIDEO'].includes(header.format)) {
    const kind = header.format.toLowerCase();
    if (!brochure?.url) throw new Error('This template needs a brochure, and none is attached');
    const media = { link: brochure.url };
    if (kind === 'document') media.filename = brochure.name || 'Brochure.pdf';
    components.push({ type: 'header', parameters: [{ type: kind, [kind]: media }] });
  } else if (header?.format === 'TEXT' && templateVars(header.text).length) {
    const v = templateVars(header.text)[0];
    components.push({ type: 'header', parameters: [param(v, fieldValue(campaign.vars?.[`h_${v}`] || campaign.vars?.[v], contact, settings), template)] });
  }
  const body = (template?.components || []).find((c) => c.type === 'BODY');
  const vars = templateVars(body?.text);
  if (vars.length) components.push({ type: 'body', parameters: vars.map((v) => param(v, fieldValue(campaign.vars?.[v], contact, settings), template)) });
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: contact.phone,
    type: 'template',
    template: { name: template.name, language: { code: template.language || 'en' }, ...(components.length ? { components } : {}) },
  };
}
function param(name, text, template) {
  const named = template?.parameter_format === 'NAMED' || !/^\d+$/.test(name);
  return named ? { type: 'text', parameter_name: name, text } : { type: 'text', text };
}

/**
 * What a Cloud API error means for us.
 * Returns { msg, stopRun, pauseCampaign, retry, optOut }.
 */
export function classifyError(err) {
  const code = Number(err?.code);
  const sub = err?.error_subcode;
  const detail = err?.error_data?.details || err?.message || '';
  const known = {
    190: { msg: 'The WhatsApp access token has expired or was revoked. Paste a new one in Settings', stopRun: true },
    10: { msg: 'The access token is missing a permission (whatsapp_business_messaging)', stopRun: true },
    200: { msg: 'The access token is missing a permission (whatsapp_business_messaging)', stopRun: true },
    100: { msg: `Meta rejected the request: ${detail}`, pauseCampaign: true },
    368: { msg: 'Meta has temporarily blocked this number for policy reasons. Check WhatsApp Manager', stopRun: true },
    130429: { msg: 'Sending too fast. Slowing down', retry: true },
    131056: { msg: 'Too many messages to this person in a short time', retry: true },
    131048: { msg: 'Meta limited sending because people reported or blocked messages. Campaign paused', stopRun: true, pauseCampaign: true },
    131049: { msg: 'Meta held this one back: the person has had many marketing messages lately. Try again in a few days' },
    131026: { msg: 'Not on WhatsApp, or hasn’t accepted WhatsApp’s latest terms' },
    131050: { msg: 'This person turned off marketing messages from businesses', optOut: true },
    131047: { msg: 'More than 24 hours since their last message: only an approved template can be sent' },
    131051: { msg: 'Message type not supported' },
    131053: { msg: 'WhatsApp couldn’t fetch the brochure. Check the link opens as a PDF', pauseCampaign: true },
    132000: { msg: 'The template’s variables don’t match. Check the campaign’s fields', pauseCampaign: true },
    132001: { msg: 'Template not found in this language, or not approved yet', pauseCampaign: true },
    132005: { msg: 'A variable is too long', pauseCampaign: false },
    132007: { msg: 'The template breaks a WhatsApp policy and was disabled', pauseCampaign: true },
    132012: { msg: 'A variable is in the wrong format (for example a brochure where text was expected)', pauseCampaign: true },
    132015: { msg: 'The template is paused by Meta for low quality', pauseCampaign: true },
    132016: { msg: 'The template is disabled by Meta for low quality', pauseCampaign: true },
    133010: { msg: 'The phone number isn’t registered with the Cloud API yet', stopRun: true },
    131042: { msg: 'Payment problem on the WhatsApp account. Add a payment method in Meta Business settings', stopRun: true },
    131031: { msg: 'The WhatsApp account is locked or restricted', stopRun: true },
    131000: { msg: 'Something went wrong at Meta. Will retry', retry: true },
    1: { msg: 'Something went wrong at Meta. Will retry', retry: true },
    2: { msg: 'Meta is temporarily unavailable. Will retry', retry: true },
    4: { msg: 'Too many API calls. Slowing down', retry: true },
    80007: { msg: 'Too many API calls for this account. Slowing down', retry: true },
  }[code];
  if (known) return { code, ...known };
  return { code, sub, msg: err?.message ? `${err.message}${detail && detail !== err.message ? `: ${detail}` : ''}` : 'Unknown error' };
}

/** Totals for one campaign. */
export function campaignStats(activity, campaign, config) {
  const msgs = Object.values(activity.messages?.[campaign.id] || {});
  const by = { sent: 0, delivered: 0, read: 0, failed: 0, skipped: 0, queued: 0 };
  for (const m of msgs) by[m.s] = (by[m.s] || 0) + 1;
  const accepted = by.sent + by.delivered + by.read;
  const delivered = by.delivered + by.read;
  const pending = config ? audience(config, campaign, activity).filter((c) => !activity.messages?.[campaign.id]?.[c.phone] || activity.messages[campaign.id][c.phone].s === 'queued').length : 0;
  const total = by.sent + by.delivered + by.read + by.failed + by.skipped + pending;
  const replies = (activity.inbound || []).filter((r) => r.campaignId === campaign.id).length;
  return { ...by, accepted, deliveredAll: delivered, total, done: msgs.filter((m) => m.s !== 'queued').length, replies };
}

const ORDER = { queued: 0, sent: 1, delivered: 2, read: 3, failed: 4 };
/** Apply one webhook status to the activity. Statuses can arrive out of order. */
export function applyStatus(activity, st) {
  const ref = activity.wamids?.[st.id];
  if (!ref) return false;
  const [cid, phone] = ref;
  const m = activity.messages?.[cid]?.[phone];
  if (!m) return false;
  const s = st.status;
  if (s === 'failed') {
    m.s = 'failed';
    const e = st.errors?.[0];
    if (e) m.e = classifyError(e).msg;
  } else if (ORDER[s] !== undefined && m.s !== 'failed' && ORDER[s] > (ORDER[m.s] ?? 0)) m.s = s;
  if (st.pricing?.billable === false || st.conversation?.origin?.type === 'free') m.free = true;
  return true;
}
