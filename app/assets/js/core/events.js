// Apply webhook events (receipts, replies, quality changes) to the activity.
// Shared by the engine and the dashboard, which applies them live between engine runs.
import { isOptOut } from './contacts.js';
import { applyStatus } from './plan.js';

export function applyEvents(activity, events, now = new Date()) {
  let statuses = 0;
  let messages = 0;
  const seenInbound = new Set(activity.inbound.map((m) => m.id));
  const lastCampaignFor = (phone) => {
    let best = null;
    for (const [cid, byPhone] of Object.entries(activity.messages)) {
      const m = byPhone[phone];
      if (m?.at && (!best || m.at > best.at)) best = { cid, at: m.at };
    }
    return best?.cid || null;
  };
  for (const ev of events) {
    if (ev.kind === 'status') { if (applyStatus(activity, ev.data)) statuses++; continue; }
    if (ev.kind === 'message') {
      const m = ev.data;
      if (seenInbound.has(m.id)) continue;
      seenInbound.add(m.id);
      const ref = m.context ? activity.wamids[m.context] : null;
      const at = m.ts ? new Date(Number(m.ts) * 1000).toISOString() : now.toISOString();
      const optOut = isOptOut(m.text) || /stop/i.test(m.payload || '');
      activity.inbound.push({ id: m.id, from: m.from, name: m.name, type: m.type, text: String(m.text || '').slice(0, 2000), at, campaignId: ref?.[0] || lastCampaignFor(m.from), optOut });
      if (optOut) activity.optOuts[m.from] = { at, reason: `Replied “${String(m.text).slice(0, 40)}”` };
      messages++;
      continue;
    }
    if (ev.kind === 'phone_number_quality_update' && activity.phone) {
      activity.phone.event = ev.data.event;
      if (ev.data.current_limit) activity.phone.limit = ev.data.current_limit;
      if (ev.data.event === 'FLAGGED' || ev.data.event === 'DOWNGRADE') activity.phone.quality = activity.phone.quality === 'GREEN' ? 'YELLOW' : activity.phone.quality;
    }
  }
  activity.inbound = activity.inbound.slice(-3000);
  return { statuses, messages };
}
