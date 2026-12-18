import { html, icon, brand, $ } from '../ui.js';
import { connect, startDemo, guessRepo } from '../store.js';
import { makeDemo } from '../demo.js';
import { bubble, phone } from './preview.js';

const sample = {
  name: 'dwellwell_brochure', language: 'en', components: [
    { type: 'HEADER', format: 'DOCUMENT' },
    { type: 'BODY', text: 'Hi {{1}}, thank you for your interest in DwellWell Estates.\n\nHere is the brochure for our homes in Sampigehalli: floor plans, prices and amenities are inside.' },
    { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Book a site visit' }, { type: 'QUICK_REPLY', text: 'Stop promotions' }] },
  ],
};

export default {
  render(root, { error, prefill } = {}) {
    const g = { ...guessRepo(), ...(prefill || {}) };
    root.innerHTML = html`
    <div class="connect">
      <div class="pane">
        ${brand('padding:0')}
        <h1>Brochures to a thousand buyers, from your own WhatsApp number</h1>
        <p class="lede">Bulk WhatsApp campaigns on Meta’s official Cloud API: approved templates, PDF brochures, delivery and read receipts, replies in one inbox, and STOP handled for you.</p>
        <form class="stack" id="cf" autocomplete="off">
          <div class="grid-2">
            <label class="field"><span>GitHub owner</span><input class="input" name="owner" required value="${g.owner}" placeholder="your-username"></label>
            <label class="field"><span>Repository</span><input class="input" name="repo" required value="${g.repo}" placeholder="dwellwell-whatsapp"></label>
          </div>
          <label class="field"><span>Access token</span><input class="input" name="token" type="password" required value="${g.token || ''}" placeholder="github_pat_…">
            <span class="hint">Fine-grained token for this repository only: Contents, Actions and Secrets set to Read and write</span></label>
          <label class="field"><span>Passphrase</span><input class="input" name="passphrase" type="password" required minlength="12" value="${g.passphrase || ''}">
            <span class="hint">Encrypts your contacts before they reach GitHub. At least 12 characters. It can’t be recovered, so keep it in a password manager</span></label>
          <label class="check"><input type="checkbox" name="remember" checked> Remember on this device</label>
          ${error ? html`<div class="note err">${error}</div>` : ''}
          <div class="row" style="margin-top:4px">
            <button class="btn primary" type="submit" style="height:42px;padding:0 22px">${icon('lock')}<span>Open WAVE</span></button>
            <button class="btn ghost" type="button" id="demo" style="height:42px">Try with sample data</button>
          </div>
        </form>
      </div>
      <div class="aside">${phone({ businessName: 'DwellWell Estates' }, bubble({ template: sample, campaign: { vars: { 1: { source: 'first_name' } } }, brochure: { name: 'DwellWell Sampigehalli Villas.pdf', size: 6.4 * 1048576 } }))}</div>
    </div>`.s;

    $('#cf').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const f = new FormData(ev.target);
      const btn = ev.target.querySelector('[type=submit]');
      btn.disabled = true;
      btn.querySelector('span').textContent = 'Opening';
      try {
        await connect({ owner: f.get('owner'), repo: f.get('repo'), token: f.get('token'), passphrase: f.get('passphrase'), remember: !!f.get('remember') });
      } catch (err) {
        btn.disabled = false;
        btn.querySelector('span').textContent = 'Open WAVE';
        let note = ev.target.querySelector('.note.err');
        if (!note) { note = document.createElement('div'); note.className = 'note err'; btn.parentElement.before(note); }
        note.textContent = err.message === 'Wrong passphrase' ? 'That passphrase doesn’t match the one your data was encrypted with' : err.message;
      }
    });
    $('#demo').addEventListener('click', () => { location.hash = '#/'; startDemo(makeDemo()); });
  },
};
