import { html, icon, ago, $, $$, toast, raw } from '../ui.js';
import { state, update, sendReply } from '../store.js';
import { prettyPhone } from '../core/contacts.js';
import { renderBody, isOptedOut, DAY } from '../core/plan.js';
import { waFormat } from './preview.js';

let filter = 'all';

function threads() {
  const { config, activity } = state;
  const map = new Map();
  for (const m of activity.inbound) {
    const t = map.get(m.from) || { phone: m.from, name: '', msgs: [], last: '', unread: 0 };
    t.msgs.push(m);
    t.name = m.name || t.name;
    if (m.at > t.last) t.last = m.at;
    if (!config.inboxRead?.[m.id]) t.unread++;
    map.set(m.from, t);
  }
  const byPhone = new Map(config.contacts.map((c) => [c.phone, c]));
  return [...map.values()].map((t) => ({ ...t, contact: byPhone.get(t.phone), name: byPhone.get(t.phone)?.name || t.name })).sort((a, b) => b.last.localeCompare(a.last));
}

export default {
  rerenderOn: ['activity', 'config'],
  render(root, { param }) {
    const { config, activity } = state;
    let all = threads();
    if (filter === 'unread') all = all.filter((t) => t.unread);
    if (filter === 'visit') all = all.filter((t) => t.msgs.some((m) => /visit|book|yes/i.test(m.text)));
    const cur = all.find((t) => t.phone === param) || threads().find((t) => t.phone === param) || null;
    // Opening a thread marks it read.
    if (cur?.unread) setTimeout(() => update((c) => { c.inboxRead ||= {}; for (const m of cur.msgs) c.inboxRead[m.id] = 1; }), 0);

    let convo = '';
    if (cur) {
      const items = [];
      for (const [cid, byPhone] of Object.entries(activity.messages)) {
        const m = byPhone[cur.phone];
        if (!m || !m.at || m.s === 'failed') continue;
        const camp = config.campaigns.find((c) => c.id === cid);
        const tpl = (activity.templates || []).find((t) => t.name === camp?.template?.name);
        items.push({ at: m.at, out: true, text: camp && tpl ? renderBody(tpl, camp, cur.contact || { name: cur.name, phone: cur.phone }, config.settings) : `[${camp?.name || 'Campaign'}]`, tag: camp?.name, s: m.s });
      }
      for (const m of cur.msgs) items.push({ at: m.at, out: false, text: m.text || `[${m.type}]`, optOut: m.optOut });
      for (const r of config.replies || []) if (r.to === cur.phone) items.push({ at: r.at, out: true, text: r.text, s: 'sent' });
      items.sort((a, b) => a.at.localeCompare(b.at));
      const lastIn = cur.msgs.reduce((a, m) => (m.at > a ? m.at : a), '');
      const open = Date.now() - Date.parse(lastIn) < DAY;
      const out = isOptedOut(cur.phone, config, activity);
      const tick = (s) => ({ read: '✓✓ read', delivered: '✓✓', sent: '✓' }[s] || '');
      convo = html`<div class="convo">
        <div class="convo-head"><div><b>${cur.name || prettyPhone(cur.phone)}</b><div class="small muted mono">${prettyPhone(cur.phone)}</div></div>
          ${out ? html`<span class="pill failed">opted out</span>` : ''}
          <div class="right row" style="gap:6px">
            <a class="btn sm" href="https://wa.me/${cur.phone}" target="_blank" rel="noopener">${icon('ext')}Open in WhatsApp</a>
            ${out ? '' : html`<button class="btn sm ghost" id="optout">${icon('ban')}Mark opted out</button>`}
          </div></div>
        <div class="convo-body" id="cb">${items.map((it) => html`<div class="bubble ${it.out ? '' : 'in'}">${it.tag ? html`<div class="small" style="color:#667781;margin-bottom:3px">${it.tag}</div>` : ''}${raw(waFormat(it.text))}<div class="meta">${new Date(it.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} ${it.out ? tick(it.s) : ''}${it.optOut ? ' · opt-out' : ''}</div></div>`)}</div>
        <form class="convo-foot" id="rf">${open
          ? html`<textarea class="textarea" name="text" placeholder="Reply…" required maxlength="4096"></textarea><button class="btn primary" type="submit">${icon('send')}Send</button>`
          : html`<span class="small muted">More than 24 hours since their last message, so WhatsApp only allows a template now. Reply from the WhatsApp app, or include them in a campaign.</span>`}</form>
      </div>`;
    }

    root.innerHTML = html`
      <div class="page-head"><div><h1>Inbox</h1><p class="lede">Replies to your campaigns. You can answer freely for 24 hours after someone writes.</p></div>
        <div class="actions">${'Notification' in window && Notification.permission === 'default' ? html`<button class="btn" id="notif">${icon('bell')}Notify me</button>` : ''}</div></div>
      <div class="inbox">
        <div class="threads">
          <div class="row" style="padding:10px 12px;gap:6px;border-bottom:1px solid var(--line)">${[['all', 'All'], ['unread', 'Unread'], ['visit', 'Site visits']].map(([k, l]) => html`<button class="chip ${filter === k ? 'on' : ''}" data-f="${k}">${l}</button>`)}</div>
          ${all.length ? all.map((t) => html`<button class="thread ${t.unread ? 'unread' : ''}" aria-current="${cur?.phone === t.phone}" data-p="${t.phone}">
            <div class="top"><span class="who">${t.name || prettyPhone(t.phone)}</span><span class="right small muted">${ago(t.last)}</span></div>
            <div class="snip">${t.msgs[t.msgs.length - 1].text || `[${t.msgs[t.msgs.length - 1].type}]`}</div></button>`)
          : html`<div class="empty" style="padding:32px 16px">No replies yet</div>`}
        </div>
        ${cur ? convo : html`<div class="empty" style="align-self:center">Pick a conversation</div>`}
      </div>`.s;

    const cb = $('#cb');
    if (cb) cb.scrollTop = cb.scrollHeight;
    $$('[data-p]').forEach((b) => b.addEventListener('click', () => { location.hash = `#/inbox/${b.dataset.p}`; }));
    $$('[data-f]').forEach((b) => b.addEventListener('click', () => { filter = b.dataset.f; this.render(root, { param }); }));
    $('#notif')?.addEventListener('click', async () => { await Notification.requestPermission(); this.render(root, { param }); });
    $('#optout')?.addEventListener('click', () => { update((c) => { c.optOuts[cur.phone] = { at: new Date().toISOString(), reason: 'Marked by hand' }; }); toast('Won’t be messaged again'); });
    $('#rf')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = String(new FormData(e.target).get('text') || '').trim();
      if (!text) return;
      const btn = e.target.querySelector('button');
      btn.disabled = true;
      try {
        const id = await sendReply(cur.phone, text);
        update((c) => { (c.replies ||= []).push({ id, to: cur.phone, text, at: new Date().toISOString() }); });
      } catch (err) { toast(err.message); btn.disabled = false; }
    });
  },
};
