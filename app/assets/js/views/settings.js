import { html, icon, $, $$, toast, confirmDialog, ago } from '../ui.js';
import { state, update, setSecret, verifyWhatsApp, rememberWaToken, waToken, runEngine, refreshSecrets, forgetConnection, loadTemplates, emit } from '../store.js';
import { randomId } from '../core/crypto.js';
import { tierLimit } from '../core/plan.js';

const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];

function copyBtn(text) { return html`<button type="button" class="btn sm ghost icon" data-copy="${text}" aria-label="Copy">${icon('copy')}</button>`; }

export default {
  rerenderOn: ['secrets', 'config'],
  render(root) {
    const { config, activity } = state;
    const s = config.settings;
    const demo = state.mode === 'demo';
    const connected = demo || (state.secrets.has('WA_TOKEN') && s.phoneNumberId);
    const hasLocal = !!waToken();
    const webhookUrl = s.workerUrl ? `${s.workerUrl.replace(/\/+$/, '')}/webhook` : 'https://wave-webhook.<you>.workers.dev/webhook';
    root.innerHTML = html`
      <div class="page-head"><div><h1>Settings</h1><p class="lede">Connect the WhatsApp number, receipts and replies, and when messages may go out.</p></div></div>
      <div class="stack" style="max-width:820px">

      <form class="card" id="wa">
        <div class="card-head"><h2>WhatsApp number</h2>${connected ? html`<span class="right pill done">Connected</span>` : html`<span class="right pill draft">Not connected</span>`}</div>
        <div class="card-pad stack">
          ${activity.phone ? html`<dl class="kv"><dt>Name</dt><dd>${activity.phone.name}</dd><dt>Number</dt><dd class="mono">${activity.phone.display}</dd><dt>Quality</dt><dd><span class="pill ${activity.phone.quality}">${activity.phone.quality}</span></dd><dt>Meta’s limit</dt><dd>${tierLimit(activity.phone.limit) === Infinity ? 'Unlimited' : `${tierLimit(activity.phone.limit).toLocaleString('en-IN')} people / 24h`}</dd></dl>` : ''}
          <details ${connected ? '' : 'open'}><summary style="cursor:pointer;font-weight:700">How to get these from Meta (about 20 minutes, once)</summary>
            <ol class="small" style="margin:10px 0 0;padding-left:18px;line-height:1.7">
              <li>At <a href="https://developers.facebook.com/apps" target="_blank" rel="noopener">developers.facebook.com/apps</a>, create an app of type <b>Business</b>, then add the <b>WhatsApp</b> product.</li>
              <li>In WhatsApp → API Setup, add the business phone number and verify it by SMS. <b>A number that’s on the WhatsApp Business app must be removed from the app first</b> (or use a new number), unless Meta offers you coexistence.</li>
              <li>Copy the <b>Phone number ID</b> and <b>WhatsApp Business Account ID</b> from that page.</li>
              <li>For a token that doesn’t expire: Meta Business Settings → Users → <b>System users</b> → Add (Admin) → Add assets (the app and the WhatsApp account, full control) → <b>Generate token</b> with <span class="mono">whatsapp_business_messaging</span> and <span class="mono">whatsapp_business_management</span>, set to never expire.</li>
              <li>Add a payment method in WhatsApp Manager → Payment settings, and verify the business in Business Settings → Security Centre to lift the limit from 250 to 2,000 people a day.</li>
            </ol></details>
          <label class="field"><span>Access token</span><input class="input mono" name="token" type="password" placeholder="${connected ? (hasLocal ? 'Saved on this device and in GitHub' : 'Saved in GitHub. Paste again to use test sends and replies here') : 'EAAG…'}" autocomplete="off"><span class="hint">Stored as a GitHub secret for the engine and on this device for test sends and replies. Never in the repository.</span></label>
          <div class="grid-2">
            <label class="field"><span>Phone number ID</span><input class="input mono" name="phoneNumberId" value="${s.phoneNumberId}" placeholder="1098765432101" inputmode="numeric"></label>
            <label class="field"><span>WhatsApp Business Account ID</span><input class="input mono" name="wabaId" value="${s.wabaId}" placeholder="Found automatically if left blank" inputmode="numeric"></label>
          </div>
          <label class="field"><span>Business name</span><input class="input" name="businessName" value="${s.businessName}"></label>
          <div id="wa-msg"></div>
        </div>
        <div class="card-foot"><button class="btn primary" type="submit">${icon('check')}Verify and save</button>${connected && !demo ? html`<button class="btn ghost" type="button" id="dry">${icon('eye')}Dry run</button>` : ''}</div>
      </form>

      <form class="card" id="wh">
        <div class="card-head"><h2>Receipts, replies and STOP</h2>${s.workerUrl && s.workerToken ? html`<span class="right pill done">On</span>` : html`<span class="right pill draft">Off</span>`}</div>
        <div class="card-pad stack">
          <p class="small" style="margin:0">Meta reports delivered, read, failed and every reply to a webhook. WAVE’s is a small Cloudflare Worker (free plan) with a D1 database, in <span class="mono">worker/</span> of this repository. Without it campaigns still send, but you won’t see receipts or replies, and STOP replies won’t remove people automatically.</p>
          <details ${s.workerUrl ? '' : 'open'}><summary style="cursor:pointer;font-weight:700">Set it up</summary>
          <ol class="small" style="margin:10px 0 0;padding-left:18px;line-height:1.8">
            <li>Cloudflare dashboard → Storage → <b>D1</b> → Create database <span class="mono">wave-events</span>.</li>
            <li>Workers → Create → Hello World → name it <span class="mono">wave-webhook</span> → Deploy → Edit code, paste <span class="mono">worker/webhook.js</span>, Deploy.</li>
            <li>Worker → Settings → Bindings → add D1 database, variable name <span class="mono">DB</span>, database <span class="mono">wave-events</span>.</li>
            <li>Worker → Settings → Variables and secrets → add these as <b>Secret</b>:
              <div class="code" style="margin:6px 0"><span>VERIFY_TOKEN = ${s.verifyToken || '(click Generate)'}</span>${s.verifyToken ? copyBtn(s.verifyToken) : ''}</div>
              <div class="code" style="margin:6px 0"><span>READ_TOKEN = ${s.workerToken || '(click Generate)'}</span>${s.workerToken ? copyBtn(s.workerToken) : ''}</div>
              <div style="margin-top:4px">and <span class="mono">APP_SECRET</span> = your Meta app’s secret (App settings → Basic). It proves each call comes from Meta.</div></li>
            <li>Paste the worker’s URL below and save.</li>
            <li>Meta app → WhatsApp → <b>Configuration</b> → Webhook → Edit: callback URL <span class="mono">${webhookUrl}</span> ${copyBtn(webhookUrl)}, verify token as above → Verify and save. Then under Webhook fields, <b>Subscribe</b> to <span class="mono">messages</span>.</li>
          </ol></details>
          <div class="row"><button class="btn sm" type="button" id="gen">${icon('refresh')}Generate tokens</button></div>
          <label class="field"><span>Worker URL</span><input class="input mono" name="workerUrl" value="${s.workerUrl}" placeholder="https://wave-webhook.<you>.workers.dev"></label>
          <div class="grid-2">
            <label class="field"><span>VERIFY_TOKEN</span><input class="input mono" name="verifyToken" type="password" value="${s.verifyToken || ''}" autocomplete="off"><span class="hint">Leave as is, or paste the one already set on the worker</span></label>
            <label class="field"><span>READ_TOKEN</span><input class="input mono" name="workerToken" type="password" value="${s.workerToken || ''}" autocomplete="off"><span class="hint">Must match the worker’s READ_TOKEN secret</span></label>
          </div>
          <div id="wh-msg"></div>
        </div>
        <div class="card-foot"><button class="btn primary" type="submit">Save</button><button class="btn ghost" type="button" id="check">Check worker</button></div>
      </form>

      <form class="card" id="send">
        <div class="card-head"><h2>Sending</h2></div>
        <div class="card-pad stack">
          <div class="grid-2">
            <label class="field"><span>Start sending at</span><input class="input" type="time" name="windowStart" value="${s.windowStart}"></label>
            <label class="field"><span>Stop sending at</span><input class="input" type="time" name="windowEnd" value="${s.windowEnd}"></label>
          </div>
          <div class="field"><span>Days</span><div class="row" style="gap:6px">${DAYS.map(([d, l]) => html`<label class="chip ${s.days.includes(d) ? 'on' : ''}" style="cursor:pointer"><input type="checkbox" name="d${d}" ${s.days.includes(d) ? 'checked' : ''} style="display:none">${l}</label>`)}</div><span class="hint">India time. Brochures read best mid-morning and early evening</span></div>
          <div class="grid-2">
            <label class="field"><span>Your own daily cap</span><input class="input" type="number" min="0" name="dailyCap" value="${s.dailyCap || ''}" placeholder="Follow Meta’s limit"><span class="hint">People per 24 hours. Blank follows Meta’s limit</span></label>
            <label class="field"><span>Pause a campaign if failures pass</span><select class="select" name="pauseFailRate">${[0.1, 0.2, 0.3, 0.5].map((v) => html`<option value="${v}" ${Number(s.pauseFailRate) === v ? 'selected' : ''}>${v * 100}%</option>`)}</select></label>
          </div>
        </div>
        <div class="card-foot"><button class="btn primary" type="submit">Save</button></div>
      </form>

      <div class="card"><div class="card-head"><h2>This device</h2></div>
        <div class="card-pad stack small">
          ${state.conn ? html`<p style="margin:0">Repository <span class="mono">${state.conn.owner}/${state.conn.repo}</span>. Engine secrets: ${['WAVE_PASSPHRASE', 'WA_TOKEN'].map((n) => html`<span class="chip ${state.secrets.has(n) ? 'on' : ''}">${n}</span> `)}</p>` : ''}
          ${state.lastRun?.url ? html`<p style="margin:0">Last engine run ${ago(state.lastRun.at)}: <a href="${state.lastRun.url}" target="_blank" rel="noopener">view log</a></p>` : ''}
          <div class="row"><button class="btn sm" id="signout">Sign out on this device</button></div>
        </div></div>
      </div>`.s;

    $$('[data-copy]').forEach((b) => b.addEventListener('click', () => { navigator.clipboard.writeText(b.dataset.copy).then(() => toast('Copied')); }));
    $$('#send label.chip input').forEach((i) => i.addEventListener('change', () => i.parentElement.classList.toggle('on', i.checked)));

    $('#wa').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const token = String(f.get('token') || '').trim() || waToken();
      const phoneNumberId = String(f.get('phoneNumberId')).trim();
      const msg = $('#wa-msg');
      const businessName = String(f.get('businessName')).trim() || s.businessName;
      if (demo) { update((c) => { c.settings.businessName = businessName; }); toast('Sample data: nothing is saved'); return; }
      if (!token || !phoneNumberId) {
        update((c) => { c.settings.businessName = businessName; c.settings.phoneNumberId = phoneNumberId; c.settings.wabaId = String(f.get('wabaId')).trim(); });
        msg.innerHTML = html`<div class="note warn">Saved. Paste the access token to verify the connection.</div>`.s;
        return;
      }
      const btn = e.target.querySelector('[type=submit]');
      btn.disabled = true;
      msg.innerHTML = html`<div class="note">Checking with Meta…</div>`.s;
      try {
        const r = await verifyWhatsApp({ token, phoneNumberId, wabaId: String(f.get('wabaId')).trim() });
        rememberWaToken(token);
        if (String(f.get('token') || '').trim()) await setSecret('WA_TOKEN', token);
        update((c) => {
          Object.assign(c.settings, { phoneNumberId, wabaId: r.wabaId || c.settings.wabaId, appId: r.appId || c.settings.appId, businessName: businessName || r.phone.verified_name });
        }, { now: true });
        state.activity.phone = { name: r.phone.verified_name, display: r.phone.display_phone_number, quality: r.phone.quality_rating, limit: state.activity.phone?.limit || 'TIER_250', status: r.phone.status, at: new Date().toISOString() };
        emit('activity');
        loadTemplates().catch(() => {});
        msg.innerHTML = html`<div class="note ok"><b>Connected to ${r.phone.verified_name}, ${r.phone.display_phone_number}.</b> ${r.wabaId ? '' : 'Add the WhatsApp Business Account ID to manage templates. '}${r.phone.name_status && r.phone.name_status !== 'APPROVED' ? `Display name is ${r.phone.name_status.toLowerCase().replace(/_/g, ' ')} at Meta.` : ''}</div>`.s;
      } catch (err) {
        msg.innerHTML = html`<div class="note err"><b>Meta said:</b> ${err.message}</div>`.s;
      }
      btn.disabled = false;
    });

    $('#gen').addEventListener('click', async () => {
      if (s.workerToken && !(await confirmDialog('Make new tokens?', 'The worker’s VERIFY_TOKEN and READ_TOKEN secrets must then be updated to the new values.', 'Generate'))) return;
      update((c) => { c.settings.verifyToken = randomId(16); c.settings.workerToken = randomId(24); });
    });
    $('#wh').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const url = String(f.get('workerUrl')).trim().replace(/\/+$/, '').replace(/\/webhook$/, '');
      if (url && !/^https:\/\//.test(url)) { toast('The URL starts with https://'); return; }
      const vt = String(f.get('verifyToken') || '').trim();
      const rt = String(f.get('workerToken') || '').trim();
      update((c) => {
        c.settings.workerUrl = url;
        if (vt) c.settings.verifyToken = vt;
        if (rt) c.settings.workerToken = rt;
        if (url && !c.settings.workerToken) { c.settings.verifyToken = randomId(16); c.settings.workerToken = randomId(24); }
      });
      toast('Saved');
    });
    $('#check').addEventListener('click', async () => {
      const msg = $('#wh-msg');
      if (!s.workerUrl) { msg.innerHTML = html`<div class="note warn">Add the worker URL first.</div>`.s; return; }
      try {
        const h = await (await fetch(`${s.workerUrl}/health`)).json();
        const r = await fetch(`${s.workerUrl}/events?after=0&limit=1`, { headers: { Authorization: `Bearer ${s.workerToken}` } });
        const missing = [!h.db && 'the D1 binding named DB', !h.verify && 'VERIFY_TOKEN', !h.read && 'READ_TOKEN', !h.signed && 'APP_SECRET (optional)'].filter(Boolean);
        msg.innerHTML = html`<div class="note ${r.ok && h.db ? 'ok' : 'err'}">${r.ok && h.db ? html`<b>Worker is up</b> and WAVE can read it.` : html`<b>Worker answered, but ${r.status === 401 ? 'READ_TOKEN doesn’t match' : 'something’s missing'}.</b>`} ${missing.length ? `Missing: ${missing.join(', ')}.` : ''}</div>`.s;
      } catch (err) { msg.innerHTML = html`<div class="note err">Couldn’t reach the worker: ${err.message}</div>`.s; }
    });
    $('#send').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const days = DAYS.map(([d]) => d).filter((d) => f.get(`d${d}`));
      if (!days.length) { toast('Pick at least one day'); return; }
      update((c) => Object.assign(c.settings, { windowStart: f.get('windowStart'), windowEnd: f.get('windowEnd'), days, dailyCap: Number(f.get('dailyCap')) || 0, pauseFailRate: Number(f.get('pauseFailRate')) }));
      toast('Saved');
    });
    $('#dry')?.addEventListener('click', async () => { try { await runEngine(true); toast('Dry run started. The log shows who would get a message'); } catch (err) { toast(err.message); } });
    $('#signout').addEventListener('click', () => { forgetConnection(); location.reload(); });
    void refreshSecrets;
  },
};
