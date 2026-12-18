import { html, icon, fmt, pct, ago, $ } from '../ui.js';
import { state, waToken } from '../store.js';
import { usedLast24h, capFor, campaignStats, effectiveStatus, tierLimit, DAY, MARKETING_RATE_INR } from '../core/plan.js';
import { prettyPhone } from '../core/contacts.js';

export const LIMIT_TEXT = {
  250: 'New accounts start here. Verifying the business in Meta Business Settings raises it to 2,000.',
  2000: 'Meta raises this to 10,000 automatically when you use half of it with good quality.',
  10000: 'Meta raises this to 100,000 automatically with steady, good-quality sending.',
  100000: 'Meta raises this to unlimited automatically with steady, good-quality sending.',
};

export function setupSteps() {
  const s = state.config.settings;
  const demo = state.mode === 'demo';
  return [
    { done: demo || (state.secrets.has('WA_TOKEN') && !!s.phoneNumberId), t: 'Connect the WhatsApp number', d: 'Access token and phone number ID from Meta', href: '#/settings' },
    { done: demo || !!(s.workerUrl && s.workerToken), t: 'Turn on receipts and replies', d: 'The webhook worker records delivered, read, replies and STOP', href: '#/settings' },
    { done: state.config.brochures.length > 0, t: 'Upload a brochure', d: 'PDF, up to 50 MB', href: '#/brochures' },
    { done: (state.activity.templates || []).some((t) => t.status === 'APPROVED'), t: 'Get a template approved', d: 'Meta reviews it, usually within minutes', href: '#/templates' },
    { done: state.config.contacts.length > 0, t: 'Add contacts who agreed to hear from you', d: 'CSV or paste numbers', href: '#/contacts' },
    { done: state.config.campaigns.some((c) => c.status !== 'draft'), t: 'Send your first campaign', d: 'Test it on your own number first', href: '#/campaigns/new' },
  ];
}

export default {
  rerenderOn: ['activity', 'config', 'secrets'],
  render(root) {
    const { config, activity } = state;
    const now = Date.now();
    const used = usedLast24h(activity, now).size;
    const cap = capFor(config, activity);
    const metaLimit = tierLimit(activity.phone?.limit);
    const all = Object.values(activity.messages).flatMap((m) => Object.values(m));
    const recent = all.filter((m) => m.at && now - Date.parse(m.at) < 30 * DAY);
    const accepted = recent.filter((m) => ['sent', 'delivered', 'read'].includes(m.s)).length;
    const delivered = recent.filter((m) => m.s === 'delivered' || m.s === 'read').length;
    const read = recent.filter((m) => m.s === 'read').length;
    const failed = recent.filter((m) => m.s === 'failed').length;
    const unread = activity.inbound.filter((m) => !config.inboxRead?.[m.id]).length;
    const replies30 = activity.inbound.filter((m) => now - Date.parse(m.at) < 30 * DAY);
    const optOuts = Object.keys({ ...config.optOuts, ...activity.optOuts }).length;
    const steps = setupSteps();
    const left = steps.filter((x) => !x.done).length;
    const ph = activity.phone;
    // Sends per day, last 14 days
    const days = Array.from({ length: 14 }, (_, i) => { const d = new Date(now - (13 - i) * DAY); return d.toISOString().slice(0, 10); });
    const perDay = Object.fromEntries(days.map((d) => [d, 0]));
    for (const m of all) if (m.at && perDay[m.at.slice(0, 10)] !== undefined && m.s !== 'failed') perDay[m.at.slice(0, 10)]++;
    const maxDay = Math.max(1, ...Object.values(perDay));
    const camps = [...config.campaigns].sort((a, b) => (b.startedAt || b.createdAt).localeCompare(a.startedAt || a.createdAt)).slice(0, 6);

    root.innerHTML = html`
      <div class="page-head">
        <div><h1>${config.settings.businessName}</h1><p class="lede">WhatsApp campaigns, last 30 days</p></div>
        <div class="actions"><a class="btn primary" href="#/campaigns/new">${icon('plus')}New campaign</a></div>
      </div>
      ${left && state.mode !== 'demo' ? html`
      <div class="card" style="margin-bottom:20px">
        <div class="card-head"><h2>Set up</h2><span class="right muted small">${steps.length - left} of ${steps.length} done</span></div>
        <ul class="checklist">${steps.map((x, i) => html`<li class="${x.done ? 'ok' : ''}"><span class="tick">${x.done ? icon('check') : i + 1}</span><div class="body"><b>${x.t}</b><span class="muted small">${x.d}</span></div>${x.done ? '' : html`<a class="btn sm" href="${x.href}">Open</a>`}</li>`)}</ul>
      </div>` : ''}
      <div class="kpis">
        <div class="kpi"><div class="label">Sent, last 24 hours</div><div class="value">${fmt(used)} <small>/ ${cap === Infinity ? 'no limit' : fmt(cap)}</small></div>
          <div class="meter" style="margin-top:8px"><i class="${cap !== Infinity && used / cap > 0.9 ? 'red' : ''}" style="width:${cap === Infinity ? 2 : Math.min(100, (used / cap) * 100)}%"></i></div></div>
        <div class="kpi"><div class="label">Delivered</div><div class="value">${pct(delivered, accepted + failed)}</div><div class="sub">${fmt(delivered)} of ${fmt(accepted + failed)} messages</div></div>
        <div class="kpi"><div class="label">Read</div><div class="value">${pct(read, delivered)}</div><div class="sub">${fmt(read)} people opened it</div></div>
        <div class="kpi ${unread ? 'hot' : ''}"><div class="label">Replies</div><div class="value">${fmt(replies30.length)}</div><div class="sub">${unread ? html`<a href="#/inbox">${unread} unread</a>` : 'All read'} · ${fmt(optOuts)} opted out</div></div>
      </div>
      <div class="grid-main">
        <div class="stack">
          <div class="card">
            <div class="card-head"><h2>Campaigns</h2><a class="right btn sm ghost" href="#/campaigns">All campaigns</a></div>
            ${camps.length ? html`<div class="table-wrap"><table class="t">
              <thead><tr><th>Campaign</th><th>Status</th><th class="num">Sent</th><th class="num hide-sm">Read</th><th class="num hide-sm">Replies</th></tr></thead>
              <tbody>${camps.map((c) => { const st = campaignStats(activity, c, config); const s = effectiveStatus(c, activity); return html`<tr class="link" data-href="#/campaigns/${c.id}"><td><b>${c.name}</b><div class="muted small">${c.template?.name || 'No template'}</div></td><td><span class="pill ${s}">${s}</span></td><td class="num mono">${fmt(st.accepted)}<span class="muted"> / ${fmt(st.total)}</span></td><td class="num mono hide-sm">${pct(st.read, st.deliveredAll)}</td><td class="num mono hide-sm">${fmt(st.replies)}</td></tr>`; })}</tbody>
            </table></div>` : html`<div class="empty"><h3>No campaigns yet</h3><p>Pick a template and a brochure, choose who gets it, and send.</p><a class="btn primary" href="#/campaigns/new">${icon('plus')}New campaign</a></div>`}
          </div>
          <div class="card">
            <div class="card-head"><h2>Messages per day</h2><span class="right muted small">14 days</span></div>
            <div class="card-pad"><div class="spark">${days.map((d, i) => html`<i class="${i === 13 ? 'today' : ''}" title="${d}: ${perDay[d]}" style="height:${(perDay[d] / maxDay) * 100}%"></i>`)}</div>
            <div class="row muted small" style="margin-top:6px"><span>${days[0].slice(5)}</span><span class="right">Today</span></div></div>
          </div>
        </div>
        <div class="stack">
          <div class="card signal">
            <div class="card-pad stack" style="gap:12px">
              <div class="row"><span class="muted small">WhatsApp number</span>${ph?.quality ? html`<span class="pill ${ph.quality} right">${{ GREEN: 'High quality', YELLOW: 'Medium quality', RED: 'Low quality' }[ph.quality] || ph.quality}</span>` : ''}</div>
              ${ph ? html`<div><div class="display" style="font-size:22px">${ph.name || config.settings.businessName}</div><div class="mono" style="margin-top:2px">${ph.display || ''}</div></div>
              <div><div class="row small"><span class="muted">Meta’s limit</span><span class="right mono">${metaLimit === Infinity ? 'Unlimited' : `${fmt(metaLimit)} people / 24h`}</span></div>
              <p class="small muted" style="margin:6px 0 0">${LIMIT_TEXT[metaLimit] || ''}</p></div>
              <div class="small muted">Checked ${ago(ph.at)}</div>`
              : html`<div class="display" style="font-size:20px">Not connected</div><p class="small muted">Connect the number in Settings. WAVE uses Meta’s official Cloud API, so the number won’t be banned for bulk sending.</p><a class="btn" style="background:transparent;color:inherit;border-color:currentColor" href="#/settings">Connect WhatsApp</a>`}
            </div>
          </div>
          <div class="card">
            <div class="card-head"><h2>Cost, last 30 days</h2></div>
            <div class="card-pad"><div class="display" style="font-size:26px">₹${fmt(delivered * MARKETING_RATE_INR)}</div>
            <p class="small muted" style="margin:4px 0 0">${fmt(delivered)} delivered marketing messages at ₹${MARKETING_RATE_INR} each, Meta’s India rate, before GST. Meta charges only for delivered messages.</p></div>
          </div>
          <div class="card">
            <div class="card-head"><h2>Engine</h2></div>
            <div class="card-pad small stack" style="gap:6px">${activity.runs.slice(-5).reverse().map((r) => html`<div class="row"><span class="mono muted">${ago(r.at)}</span><span>${r.sent ? `Sent ${fmt(r.sent)}` : r.note || 'Checked, nothing due'}</span>${r.failed ? html`<span class="red right">${fmt(r.failed)} failed</span>` : ''}</div>`)}
            ${!activity.runs.length ? html`<span class="muted">Runs every 15 minutes once set up.</span>` : ''}</div>
          </div>
        </div>
      </div>`.s;
    root.querySelectorAll('tr[data-href]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.href; }));
  },
};
