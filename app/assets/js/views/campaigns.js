import { html, icon, fmt, pct, ago, $, $$, dialog, toast, confirmDialog, download } from '../ui.js';
import { state, update, newId, runEngine, saveNow, sendPayload } from '../store.js';
import {
  matching, audience, campaignStats, effectiveStatus, capFor, usedLast24h, estimateDays, templateVars,
  FIELD_OPTIONS, messagePayload, MARKETING_RATE_INR, UTILITY_RATE_INR, tierLimit,
} from '../core/plan.js';
import { prettyPhone, normalisePhone } from '../core/contacts.js';
import { bubble, phone } from './preview.js';

const STATUS = { draft: 'Draft', scheduled: 'Scheduled', sending: 'Sending', paused: 'Paused', done: 'Done', cancelled: 'Cancelled' };
let step = 0;
let draft = null;

// --- list -----------------------------------------------------------------------------------
function list(root) {
  const { config, activity } = state;
  const camps = [...config.campaigns].sort((a, b) => (b.startedAt || b.createdAt).localeCompare(a.startedAt || a.createdAt));
  root.innerHTML = html`
    <div class="page-head">
      <div><h1>Campaigns</h1><p class="lede">One template and brochure to a group of contacts. Large lists go out in daily batches within Meta’s limit.</p></div>
      <div class="actions"><a class="btn primary" href="#/campaigns/new">${icon('plus')}New campaign</a></div>
    </div>
    <div class="card">${camps.length ? html`<div class="table-wrap"><table class="t">
      <thead><tr><th>Campaign</th><th>Status</th><th style="width:28%">Progress</th><th class="num hide-sm">Delivered</th><th class="num hide-sm">Read</th><th class="num hide-sm">Replies</th></tr></thead>
      <tbody>${camps.map((c) => {
        const s = effectiveStatus(c, activity);
        const st = campaignStats(activity, c, config);
        const w = (n) => (st.total ? (n / st.total) * 100 : 0);
        return html`<tr class="link" data-href="#/campaigns/${c.id}">
          <td><b>${c.name}</b><div class="small muted">${c.startedAt ? `Started ${ago(c.startedAt)}` : `Created ${ago(c.createdAt)}`}</div></td>
          <td><span class="pill ${s}">${STATUS[s] || s}</span></td>
          <td>${s === 'draft' ? html`<span class="small muted">${fmt(matching(config, c.audience?.tags || [], activity).length)} people match</span>` : html`<div class="bar"><i class="read" style="width:${w(st.read)}%"></i><i class="delivered" style="width:${w(st.delivered)}%"></i><i class="sent" style="width:${w(st.sent)}%"></i><i class="failed" style="width:${w(st.failed)}%"></i></div><div class="small muted mono" style="margin-top:4px">${fmt(st.done)} / ${fmt(st.total)}</div>`}</td>
          <td class="num mono hide-sm">${s === 'draft' ? '—' : pct(st.deliveredAll, st.accepted + st.failed)}</td>
          <td class="num mono hide-sm">${s === 'draft' ? '—' : pct(st.read, st.deliveredAll)}</td>
          <td class="num mono hide-sm">${s === 'draft' ? '—' : fmt(st.replies)}</td></tr>`;
      })}</tbody></table></div>`
      : html`<div class="empty"><h3>No campaigns yet</h3><p>Send a brochure to everyone who enquired about a project, a price update to past site visitors, or an invite to an open house.</p><a class="btn primary" href="#/campaigns/new">${icon('plus')}New campaign</a></div>`}
    </div>`.s;
  $$('tr[data-href]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.href; }));
}

// --- builder ----------------------------------------------------------------------------------
const approved = () => (state.activity.templates || []).filter((t) => t.status === 'APPROVED');
const tplOf = (c) => (state.activity.templates || []).find((t) => t.name === c.template?.name && t.language === c.template?.language);
const needsDoc = (t) => (t?.components || []).some((c) => c.type === 'HEADER' && ['DOCUMENT', 'IMAGE', 'VIDEO'].includes(c.format));
const bodyVars = (t) => templateVars((t?.components || []).find((c) => c.type === 'BODY')?.text);

function startDraft(param) {
  const existing = state.config.campaigns.find((c) => c.id === param && c.status === 'draft');
  if (existing) { draft = structuredClone(existing); return; }
  if (draft && draft.id === param) return;
  const t = approved()[0];
  draft = {
    id: newId(), name: '', status: 'draft', createdAt: new Date().toISOString(),
    template: t ? { name: t.name, language: t.language } : null,
    brochureId: state.config.brochures[state.config.brochures.length - 1]?.id || null,
    vars: {}, audience: { tags: [] }, scheduleAt: null,
  };
  for (const v of bodyVars(t)) draft.vars[v] = { source: v === '1' || /first/.test(v) ? 'first_name' : 'text', fallback: 'there' };
  step = 0;
}

function preflight(t, people) {
  const s = state.config.settings;
  const issues = [];
  const warns = [];
  if (state.mode === 'github' && !(state.secrets.has('WA_TOKEN') && s.phoneNumberId)) issues.push(html`WhatsApp isn’t connected. <a href="#/settings">Connect it in Settings</a>`);
  if (!t) issues.push('Pick a template');
  else if (t.status !== 'APPROVED') issues.push(`The template is ${t.status.toLowerCase()}, not approved yet`);
  if (needsDoc(t) && !state.config.brochures.find((b) => b.id === draft.brochureId)) issues.push('This template has a brochure slot: pick a brochure');
  for (const v of bodyVars(t)) if (draft.vars[v]?.source === 'text' && !String(draft.vars[v]?.text || '').trim()) issues.push(`Fill in the text for {{${v}}}`);
  if (!people.length) issues.push('No one matches the audience');
  if (!draft.name.trim()) issues.push('Give the campaign a name');
  if (state.mode === 'github' && !(s.workerUrl && s.workerToken)) warns.push(html`Receipts and replies are off, so STOP replies won’t be caught automatically. <a href="#/settings">Set up the webhook</a>`);
  if (state.activity.phone?.quality === 'YELLOW') warns.push('The number’s quality is Medium. Keep this send to people who know you, and watch the replies.');
  if (state.activity.phone?.quality === 'RED') issues.push('The number’s quality is Low. Meta may restrict it. Wait for it to recover before sending more marketing');
  return { issues, warns };
}

function builder(root, param) {
  startDraft(param);
  const { config, activity } = state;
  const s = config.settings;
  const t = tplOf(draft);
  const brochure = config.brochures.find((b) => b.id === draft.brochureId);
  const people = matching(config, draft.audience.tags, activity);
  const tags = [...new Set(config.contacts.flatMap((c) => c.tags || []))].sort();
  const cap = capFor(config, activity);
  const used = usedLast24h(activity).size;
  const days = estimateDays(people.length, cap, used);
  const rate = t?.category === 'UTILITY' ? UTILITY_RATE_INR : MARKETING_RATE_INR;
  const sampleContact = people.find((p) => p.name) || people[0] || { name: 'Asha Rao', phone: '919845012345' };
  const STEPS = ['Message', 'Brochure & name', 'Audience', 'Review & send'];

  const stepBody = [
    () => html`<div class="card"><div class="card-head"><h2>Which template?</h2><a class="right btn sm ghost" href="#/templates">Manage templates</a></div><div class="card-pad">
      ${approved().length ? html`<div class="opt-list">${approved().map((x) => html`<label class="opt ${draft.template?.name === x.name && draft.template?.language === x.language ? 'on' : ''}"><input type="radio" name="tpl" value="${x.name}|${x.language}" ${draft.template?.name === x.name && draft.template?.language === x.language ? 'checked' : ''}><div><div class="t1 mono">${x.name}</div><div class="t2">${x.language} · ${x.category.toLowerCase()}${needsDoc(x) ? ' · with brochure' : ''}</div></div></label>`)}</div>`
      : html`<div class="note warn">No approved templates yet. <a href="#/templates">Create one</a>: Meta usually approves within minutes.</div>`}
      ${(activity.templates || []).filter((x) => x.status === 'PENDING').length ? html`<p class="small muted" style="margin-top:10px">${(activity.templates || []).filter((x) => x.status === 'PENDING').length} more in review at Meta</p>` : ''}
    </div></div>`,
    () => html`<div class="card"><div class="card-head"><h2>Brochure and fields</h2></div><div class="card-pad stack">
      <label class="field"><span>Campaign name</span><input class="input" id="name" value="${draft.name}" placeholder="e.g. Villas brochure, January"><span class="hint">Only you see this</span></label>
      ${needsDoc(t) ? html`<label class="field"><span>Brochure</span><select class="select" id="brochure"><option value="">Choose…</option>${config.brochures.map((b) => html`<option value="${b.id}" ${b.id === draft.brochureId ? 'selected' : ''}>${b.name}</option>`)}</select>${!config.brochures.length ? html`<span class="hint"><a href="#/brochures">Upload a brochure first</a></span>` : ''}</label>` : ''}
      ${bodyVars(t).map((v) => { const m = draft.vars[v] || {}; return html`<div class="field"><span>{{${v}}} in the message</span><div class="grid-2">
        <select class="select" data-var="${v}">${FIELD_OPTIONS.map(([k, l]) => html`<option value="${k}" ${m.source === k ? 'selected' : ''}>${l}</option>`)}</select>
        ${m.source === 'text' ? html`<input class="input" data-text="${v}" value="${m.text || ''}" placeholder="Text for everyone">` : html`<input class="input" data-fb="${v}" value="${m.fallback || ''}" placeholder="If missing, e.g. there">`}
      </div></div>`; })}
    </div></div>`,
    () => html`<div class="card"><div class="card-head"><h2>Who gets it?</h2><span class="right small muted">${fmt(people.length)} people</span></div><div class="card-pad stack">
      <div class="row" style="gap:6px"><button class="chip ${!draft.audience.tags.length ? 'on' : ''}" data-tag="">Everyone</button>${tags.map((x) => html`<button class="chip ${draft.audience.tags.includes(x) ? 'on' : ''}" data-tag="${x}">${x} <span class="muted">${config.contacts.filter((c) => (c.tags || []).includes(x)).length}</span></button>`)}</div>
      <p class="small muted" style="margin:0">Pick one or more tags: anyone with any of them is included. Opted-out numbers are always left out${Object.keys({ ...config.optOuts, ...activity.optOuts }).length ? ` (${Object.keys({ ...config.optOuts, ...activity.optOuts }).length} so far)` : ''}.</p>
      ${!config.contacts.length ? html`<div class="note warn">No contacts yet. <a href="#/contacts">Import them first</a>.</div>` : ''}
      <div class="field"><span>When</span>
        <div class="opt-list">
          <label class="opt ${!draft.scheduleAt ? 'on' : ''}"><input type="radio" name="when" value="now" ${!draft.scheduleAt ? 'checked' : ''}><div><div class="t1">Send now</div><div class="t2">Starts within a minute or two, between ${s.windowStart} and ${s.windowEnd}</div></div></label>
          <label class="opt ${draft.scheduleAt ? 'on' : ''}"><input type="radio" name="when" value="later" ${draft.scheduleAt ? 'checked' : ''}><div style="flex:1"><div class="t1">Schedule</div><input class="input" type="datetime-local" id="at" value="${draft.scheduleAt ? new Date(Date.parse(draft.scheduleAt) - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 16) : ''}" style="margin-top:6px;max-width:260px"></div></label>
        </div></div>
    </div></div>`,
    () => {
      const { issues, warns } = preflight(t, people);
      return html`<div class="card"><div class="card-head"><h2>Review</h2></div><div class="card-pad stack">
        <dl class="kv"><dt>Campaign</dt><dd>${draft.name || '—'}</dd><dt>Template</dt><dd class="mono">${t?.name || '—'}</dd>${needsDoc(t) ? html`<dt>Brochure</dt><dd>${brochure?.name || '—'}</dd>` : ''}<dt>People</dt><dd>${fmt(people.length)}</dd><dt>Starts</dt><dd>${draft.scheduleAt ? new Date(draft.scheduleAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'Now'}</dd>
        <dt>Meta’s cost</dt><dd>about ₹${fmt(people.length * rate)} <span class="muted small">+ GST, only for delivered</span></dd></dl>
        <div class="note ${days > 1 ? 'warn' : 'ok'}"><b>${days > 1 ? `Goes out over ${days} days.` : 'Fits in one go.'}</b> Meta lets this number start conversations with ${cap === Infinity ? 'unlimited' : fmt(cap)} people per 24 hours${used ? ` (${fmt(used)} used right now)` : ''}. ${days > 1 ? `WAVE sends the first ${fmt(Math.max(0, cap - used))}, then continues as room frees up.${tierLimit(activity.phone?.limit) <= 250 ? ' Verifying the business with Meta lifts the limit to 2,000.' : ''}` : ''}</div>
        ${issues.length ? html`<div class="note err"><b>Before you can send:</b><ul>${issues.map((x) => html`<li>${x}</li>`)}</ul></div>` : ''}
        ${warns.map((w) => html`<div class="note warn">${w}</div>`)}
        <div class="field"><span>Send a test to your own number</span><div class="row"><input class="input mono" id="testno" placeholder="98450 12345" style="max-width:220px" value="${localStorage.getItem('wave:testno') || ''}"><button class="btn" id="test" ${t ? '' : 'disabled'}>${icon('send')}Send test</button></div><span class="hint">The number must have messaged the business number before, or the test may not arrive</span></div>
        <label class="check"><input type="checkbox" id="consent" ${issues.length ? 'disabled' : ''}><span>Everyone on this list agreed to get WhatsApp messages from ${s.businessName}</span></label>
      </div><div class="card-foot"><button class="btn ghost" id="save-draft">Save draft</button><button class="btn primary right" id="launch" disabled>${icon('send')}${draft.scheduleAt ? 'Schedule' : `Send to ${fmt(people.length)} people`}</button></div></div>`;
    },
  ];

  root.innerHTML = html`
    <a class="back" href="#/campaigns">${icon('left')}Campaigns</a>
    <div class="page-head"><div><h1>${draft.name || 'New campaign'}</h1></div></div>
    <div class="steps">${STEPS.map((x, i) => html`<button data-step="${i}" aria-current="${i === step ? 'step' : 'false'}" class="${i < step ? 'done' : ''}"><span class="n">0${i + 1}</span>${x}</button>`)}</div>
    <div class="grid-main">
      <div class="stack">${stepBody[step]()}
        ${step < 3 ? html`<div class="row">${step ? html`<button class="btn" id="back">Back</button>` : ''}<button class="btn dark right" id="next">Next</button></div>` : ''}
      </div>
      <div class="stack" style="position:sticky;top:20px">
        ${phone(s, bubble({ template: t, campaign: draft, contact: sampleContact, settings: s, brochure }))}
        <p class="small muted" style="margin:0">Preview for ${sampleContact.name || prettyPhone(sampleContact.phone)}</p>
      </div>
    </div>`.s;

  const again = () => builder(root, draft.id);
  $$('[data-step]').forEach((b) => b.addEventListener('click', () => { step = Number(b.dataset.step); again(); }));
  $('#next')?.addEventListener('click', () => { step++; again(); });
  $('#back')?.addEventListener('click', () => { step--; again(); });
  $$('input[name=tpl]').forEach((r) => r.addEventListener('change', () => {
    const [name, language] = r.value.split('|');
    draft.template = { name, language };
    const nt = tplOf(draft);
    for (const v of bodyVars(nt)) draft.vars[v] ||= { source: v === '1' || /first/.test(v) ? 'first_name' : 'text', fallback: 'there' };
    again();
  }));
  $('#name')?.addEventListener('input', (e) => { draft.name = e.target.value; $('.page-head h1').textContent = draft.name || 'New campaign'; });
  $('#brochure')?.addEventListener('change', (e) => { draft.brochureId = e.target.value || null; again(); });
  $$('[data-var]').forEach((sel) => sel.addEventListener('change', () => { draft.vars[sel.dataset.var] = { ...draft.vars[sel.dataset.var], source: sel.value }; again(); }));
  $$('[data-text]').forEach((i) => i.addEventListener('change', () => { draft.vars[i.dataset.text].text = i.value; again(); }));
  $$('[data-fb]').forEach((i) => i.addEventListener('change', () => { draft.vars[i.dataset.fb].fallback = i.value; again(); }));
  $$('[data-tag]').forEach((b) => b.addEventListener('click', () => {
    const x = b.dataset.tag;
    if (!x) draft.audience.tags = [];
    else draft.audience.tags = draft.audience.tags.includes(x) ? draft.audience.tags.filter((y) => y !== x) : [...draft.audience.tags, x];
    again();
  }));
  $$('input[name=when]').forEach((r) => r.addEventListener('change', () => {
    if (r.value === 'now') draft.scheduleAt = null;
    else draft.scheduleAt = new Date(Date.now() + 36e5).toISOString();
    again();
  }));
  $('#at')?.addEventListener('change', (e) => { if (e.target.value) { draft.scheduleAt = new Date(e.target.value).toISOString(); again(); } });
  $('#consent')?.addEventListener('change', (e) => { $('#launch').disabled = !e.target.checked; });
  $('#save-draft')?.addEventListener('click', () => {
    update((c) => { const i = c.campaigns.findIndex((x) => x.id === draft.id); if (i >= 0) c.campaigns[i] = structuredClone(draft); else c.campaigns.push(structuredClone(draft)); });
    toast('Draft saved');
    location.hash = '#/campaigns';
  });
  $('#test')?.addEventListener('click', async (e) => {
    const to = normalisePhone($('#testno').value, s.defaultCountry);
    if (!to) { toast('Enter your WhatsApp number'); return; }
    try { localStorage.setItem('wave:testno', $('#testno').value); } catch { /* blocked */ }
    e.currentTarget.disabled = true;
    try {
      const me = config.contacts.find((c) => c.phone === to) || { name: sampleContact.name, phone: to };
      await sendPayload(messagePayload(draft, t, { ...me, phone: to }, s, brochure));
      toast('Test sent. Check your WhatsApp');
    } catch (err) { toast(err.message); }
    e.currentTarget.disabled = false;
  });
  $('#launch')?.addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    const c = structuredClone(draft);
    c.status = c.scheduleAt ? 'scheduled' : 'sending';
    c.recipients = people.map((p) => p.phone);
    c.startedAt = new Date().toISOString();
    c.resumedAt = c.startedAt;
    update((cfg) => { const i = cfg.campaigns.findIndex((x) => x.id === c.id); if (i >= 0) cfg.campaigns[i] = c; else cfg.campaigns.push(c); });
    draft = null;
    try {
      await saveNow(`Launch campaign ${c.name}`);
      if (state.mode === 'github' && !c.scheduleAt) await runEngine(false);
      toast(c.scheduleAt ? 'Scheduled' : state.mode === 'github' ? 'Sending. The first messages go out in a minute or two' : 'Sample data: nothing is really sent');
    } catch (err) { toast(err.message); }
    location.hash = `#/campaigns/${c.id}`;
  });
}

// --- detail ---------------------------------------------------------------------------------
function detail(root, c) {
  const { config, activity } = state;
  const s = effectiveStatus(c, activity);
  const st = campaignStats(activity, c, config);
  const t = tplOf(c);
  const brochure = config.brochures.find((b) => b.id === c.brochureId);
  const msgs = activity.messages[c.id] || {};
  const byPhone = new Map(config.contacts.map((x) => [x.phone, x]));
  const failures = Object.entries(msgs).filter(([, m]) => m.s === 'failed');
  const reasons = {};
  for (const [, m] of failures) reasons[m.e || 'Unknown'] = (reasons[m.e || 'Unknown'] || 0) + 1;
  const replies = activity.inbound.filter((m) => m.campaignId === c.id).slice(-8).reverse();
  const paused = activity.campaigns?.[c.id]?.paused;
  const pending = audience(config, c, activity).filter((p) => !msgs[p.phone] || msgs[p.phone].s === 'queued').length;
  const cap = capFor(config, activity);
  const w = (n) => (st.total ? (n / st.total) * 100 : 0);
  const cost = st.deliveredAll * (t?.category === 'UTILITY' ? UTILITY_RATE_INR : MARKETING_RATE_INR);

  root.innerHTML = html`
    <a class="back" href="#/campaigns">${icon('left')}Campaigns</a>
    <div class="page-head">
      <div><div class="row"><h1>${c.name}</h1><span class="pill ${s}">${STATUS[s] || s}</span></div>
      <p class="lede">${c.template?.name}${brochure ? ` · ${brochure.name}` : ''} · ${c.scheduleAt && s === 'scheduled' ? `starts ${new Date(c.scheduleAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}` : `started ${ago(c.startedAt)}`}</p></div>
      <div class="actions">
        ${s === 'sending' || s === 'scheduled' ? html`<button class="btn" id="pause">${icon('pause')}Pause</button>` : ''}
        ${s === 'paused' ? html`<button class="btn primary" id="resume">${icon('play')}Resume</button>` : ''}
        ${s !== 'done' && s !== 'cancelled' ? html`<button class="btn ghost danger" id="cancel">Stop for good</button>` : ''}
        <button class="btn ghost" id="export">${icon('download')}Results</button>
      </div>
    </div>
    ${paused && s === 'paused' ? html`<div class="note err" style="margin-bottom:16px"><b>Paused by WAVE:</b> ${paused.reason}</div>` : ''}
    <div class="kpis">
      <div class="kpi"><div class="label">Sent</div><div class="value">${fmt(st.accepted)} <small>/ ${fmt(st.total)}</small></div><div class="sub">${pending ? `${fmt(pending)} still to go` : 'Everyone reached'}</div></div>
      <div class="kpi"><div class="label">Delivered</div><div class="value">${pct(st.deliveredAll, st.accepted + st.failed)}</div><div class="sub">${fmt(st.deliveredAll)} phones</div></div>
      <div class="kpi"><div class="label">Read</div><div class="value">${pct(st.read, st.deliveredAll)}</div><div class="sub">${fmt(st.read)} opened it</div></div>
      <div class="kpi ${st.replies ? 'hot' : ''}"><div class="label">Replies</div><div class="value">${fmt(st.replies)}</div><div class="sub">₹${fmt(cost)} Meta cost so far</div></div>
    </div>
    <div class="grid-main">
      <div class="stack">
        <div class="card"><div class="card-head"><h2>Progress</h2>${pending && cap !== Infinity && s === 'sending' ? html`<span class="right small muted">about ${estimateDays(pending, cap, usedLast24h(activity).size)} more day${estimateDays(pending, cap, usedLast24h(activity).size) > 1 ? 's' : ''} at ${fmt(cap)} / 24h</span>` : ''}</div>
          <div class="card-pad"><div class="bar" style="height:16px"><i class="read" style="width:${w(st.read)}%"></i><i class="delivered" style="width:${w(st.delivered)}%"></i><i class="sent" style="width:${w(st.sent)}%"></i><i class="failed" style="width:${w(st.failed)}%"></i></div>
          <div class="legend"><span><i style="background:var(--ink)"></i>Read ${fmt(st.read)}</span><span><i style="background:#6b6b6b"></i>Delivered ${fmt(st.delivered)}</span><span><i style="background:#bdbdbd"></i>Sent ${fmt(st.sent)}</span><span><i style="background:var(--red)"></i>Failed ${fmt(st.failed)}</span><span><i style="background:var(--soft);border:1px solid var(--line)"></i>Waiting ${fmt(pending)}</span></div></div></div>
        ${failures.length ? html`<div class="card"><div class="card-head"><h2>Why some failed</h2><span class="right small muted">${fmt(failures.length)}</span></div>
          <table class="t"><tbody>${Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([r, n]) => html`<tr><td>${r}</td><td class="num mono">${fmt(n)}</td></tr>`)}</tbody></table></div>` : ''}
        <div class="card"><div class="card-head"><h2>Latest replies</h2><a class="right btn sm ghost" href="#/inbox">Inbox</a></div>
          ${replies.length ? html`<table class="t"><tbody>${replies.map((m) => html`<tr class="link" data-href="#/inbox/${m.from}"><td><b>${m.name || prettyPhone(m.from)}</b><div class="small ${m.optOut ? 'red' : 'muted'}">${m.text || `[${m.type}]`}</div></td><td class="num small muted">${ago(m.at)}</td></tr>`)}</tbody></table>`
          : html`<div class="empty" style="padding:28px">No replies yet</div>`}</div>
      </div>
      <div class="stack">${phone(config.settings, bubble({ template: t, campaign: c, contact: byPhone.get(c.recipients?.[0]) || undefined, settings: config.settings, brochure }))}</div>
    </div>`.s;

  $$('tr[data-href]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.href; }));
  const set = (patch, msg) => { update((cfg) => Object.assign(cfg.campaigns.find((x) => x.id === c.id), patch), { now: true }); toast(msg); };
  $('#pause')?.addEventListener('click', () => set({ status: 'paused' }, 'Paused. Nothing more goes out until you resume'));
  $('#resume')?.addEventListener('click', async () => {
    set({ status: c.scheduleAt && Date.parse(c.scheduleAt) > Date.now() ? 'scheduled' : 'sending', resumedAt: new Date().toISOString() }, 'Resumed');
    if (state.mode === 'github') runEngine(false).catch(() => {});
  });
  $('#cancel')?.addEventListener('click', async () => {
    if (!(await confirmDialog('Stop this campaign for good?', `The ${fmt(pending)} people not reached yet won’t get it. Receipts and replies keep coming in.`, 'Stop campaign'))) return;
    set({ status: 'cancelled' }, 'Campaign stopped');
  });
  $('#export').addEventListener('click', () => {
    const rows = [['Name', 'Phone', 'Status', 'Time', 'Reason']];
    for (const p of c.recipients || []) { const m = msgs[p]; rows.push([byPhone.get(p)?.name || '', `+${p}`, m?.s || 'waiting', m?.at || '', m?.e || '']); }
    download(`${c.name.replace(/[^\w]+/g, '-')}-results.csv`, rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n'));
  });
  void dialog;
}

export default {
  rerenderOn: ['activity', 'config', 'secrets'],
  render(root, { param }) {
    if (!param) { draft = null; return list(root); }
    if (param === 'new' || state.config.campaigns.find((c) => c.id === param && c.status === 'draft') || draft?.id === param) return builder(root, param === 'new' ? draft?.id || 'new' : param);
    const c = state.config.campaigns.find((x) => x.id === param);
    if (!c) { root.innerHTML = html`<div class="empty"><h3>Campaign not found</h3><a class="btn" href="#/campaigns">Back</a></div>`.s; return null; }
    return detail(root, c);
  },
};
