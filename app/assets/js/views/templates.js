import { html, icon, $, $$, dialog, toast, esc } from '../ui.js';
import { state, loadTemplates, createTemplate } from '../store.js';
import { bubble, phone } from './preview.js';
import { templateVars } from '../core/plan.js';

const STATUS_TEXT = { APPROVED: 'Approved', PENDING: 'In review', REJECTED: 'Rejected', PAUSED: 'Paused by Meta', DISABLED: 'Disabled', IN_APPEAL: 'In appeal' };

function defaultBody() {
  const b = state.config.settings.businessName;
  return `Hi {{1}}, thank you for your interest in ${b}.\n\nHere is our brochure, with floor plans, prices and amenities.\n\nWould you like to see the homes in person? Tap *Book a site visit* and we’ll call you to fix a time.`;
}

async function newTemplate() {
  const s = state.config.settings;
  const brochures = state.config.brochures;
  const body = html`
    <div class="grid-2" style="align-items:start">
      <div class="stack" style="gap:12px">
        <label class="field"><span>Name</span><input class="input mono" name="name" required pattern="[a-z0-9_]{1,512}" value="${s.businessName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}_brochure"><span class="hint">Lowercase letters, numbers and _ only</span></label>
        <div class="grid-2">
          <label class="field"><span>Language</span><select class="select" name="language"><option value="en">English</option><option value="en_US">English (US)</option><option value="hi">Hindi</option><option value="kn">Kannada</option><option value="ta">Tamil</option><option value="te">Telugu</option></select></label>
          <label class="field"><span>Category</span><select class="select" name="category"><option value="MARKETING">Marketing</option><option value="UTILITY">Utility</option></select></label>
        </div>
        <label class="field"><span>Brochure at the top</span><select class="select" name="header"><option value="doc">PDF document</option><option value="none">No brochure (text only)</option></select></label>
        <label class="field" id="sample-wrap"><span>Sample PDF for Meta’s review</span>
          <select class="select" name="sample">${brochures.map((b) => html`<option value="${b.id}">${b.name}</option>`)}<option value="file">Choose a file…</option></select>
          <input type="file" accept="application/pdf" name="samplefile" style="display:none;margin-top:6px">
          <span class="hint">Meta needs one example. Each campaign can attach any brochure</span></label>
        <label class="field"><span>Message</span><textarea class="textarea" name="body" required maxlength="1024" style="min-height:170px">${defaultBody()}</textarea><span class="hint">{{1}} becomes each person’s first name. *bold*, _italic_. Up to 1,024 characters</span></label>
        <label class="field"><span>Footer</span><input class="input" name="footer" maxlength="60" value="Tap Stop promotions to stop these messages"></label>
        <label class="field"><span>Buttons</span>
          <input class="input" name="b1" maxlength="25" value="Book a site visit" placeholder="Quick reply 1">
          <input class="input" name="b2" maxlength="25" value="Stop promotions" placeholder="Quick reply 2">
          <input class="input" name="url" placeholder="Optional website button: https://…">
          <span class="hint">Keep “Stop promotions”. An easy way out keeps reports and blocks down, and that protects the number’s quality</span></label>
      </div>
      <div style="position:sticky;top:0" id="pv"></div>
    </div>`;
  const preview = (form) => {
    const f = new FormData(form);
    const btns = [f.get('b1'), f.get('b2')].filter(Boolean).map((t) => ({ type: 'QUICK_REPLY', text: t }));
    if (f.get('url')) btns.push({ type: 'URL', text: 'Visit website', url: f.get('url') });
    const tpl = { components: [f.get('header') === 'doc' ? { type: 'HEADER', format: 'DOCUMENT' } : null, { type: 'BODY', text: f.get('body') }, f.get('footer') ? { type: 'FOOTER', text: f.get('footer') } : null, btns.length ? { type: 'BUTTONS', buttons: btns } : null].filter(Boolean) };
    const b = brochures.find((x) => x.id === f.get('sample'));
    $('#pv').innerHTML = phone(s, bubble({ template: tpl, campaign: { vars: { 1: { source: 'first_name' } } }, brochure: b, settings: s })).s;
  };
  setTimeout(() => {
    const form = $('dialog form');
    form.closest('dialog').classList.add('wide');
    form.addEventListener('input', () => preview(form));
    form.sample?.addEventListener('change', () => { form.samplefile.style.display = form.sample.value === 'file' ? '' : 'none'; });
    form.header.addEventListener('change', () => { $('#sample-wrap').style.display = form.header.value === 'doc' ? '' : 'none'; });
    if (!brochures.length) form.samplefile.style.display = '';
    preview(form);
  });
  await dialog({
    title: 'New template', body, submit: 'Submit for review',
    onSubmit: async (form) => {
      const f = new FormData(form);
      const btn = form.querySelector('[type=submit]');
      try {
        let headerFile = null;
        if (f.get('header') === 'doc') {
          const pick = f.get('sample');
          if (pick && pick !== 'file') {
            const b = brochures.find((x) => x.id === pick);
            const blob = await (await fetch(b.url)).blob();
            headerFile = new File([blob], b.name, { type: 'application/pdf' });
          } else headerFile = form.samplefile.files[0];
          if (!headerFile) { toast('Choose a sample PDF'); return false; }
        }
        const bodyText = String(f.get('body'));
        const vars = templateVars(bodyText);
        const buttons = [f.get('b1'), f.get('b2')].filter(Boolean).map((t) => ({ type: 'QUICK_REPLY', text: String(t) }));
        if (f.get('url')) buttons.push({ type: 'URL', text: 'Visit website', url: String(f.get('url')) });
        btn.disabled = true; btn.textContent = 'Submitting';
        await createTemplate({ name: f.get('name'), language: f.get('language'), category: f.get('category'), headerFile, body: bodyText, footer: f.get('footer'), buttons, examples: vars.map((_, i) => ['Asha', 'Sampigehalli', '3BHK'][i] || 'example') });
        toast('Submitted. Meta usually reviews templates within a few minutes');
        return true;
      } catch (e) {
        btn.disabled = false; btn.textContent = 'Submit for review';
        toast(e.message);
        return false;
      }
    },
  });
}

export default {
  rerenderOn: ['activity', 'config'],
  render(root) {
    const { activity, config } = state;
    const list = [...(activity.templates || [])].sort((a, b) => (a.status === 'APPROVED' ? -1 : 1) - (b.status === 'APPROVED' ? -1 : 1));
    root.innerHTML = html`
      <div class="page-head">
        <div><h1>Templates</h1><p class="lede">Meta only lets a business start a WhatsApp conversation with a template it has approved. Write one per kind of message, then reuse it across campaigns.</p></div>
        <div class="actions"><button class="btn" id="refresh">${icon('refresh')}Refresh</button><button class="btn primary" id="new">${icon('plus')}New template</button></div>
      </div>
      ${list.length ? html`<div class="grid-2">${list.map((t) => {
        const brochure = config.brochures[0];
        return html`<div class="card"><div class="card-head"><div><h3 class="mono" style="font-stretch:100%;letter-spacing:0">${t.name}</h3><span class="small muted">${t.language} · ${t.category?.toLowerCase()}</span></div><span class="right pill ${t.status}">${STATUS_TEXT[t.status] || t.status}</span></div>
          <div class="card-pad">${phone(config.settings, bubble({ template: t, campaign: { vars: Object.fromEntries(templateVars((t.components || []).find((c) => c.type === 'BODY')?.text).map((v) => [v, { source: 'first_name' }])) }, brochure, settings: config.settings }))}
          ${t.rejected_reason && t.rejected_reason !== 'NONE' ? html`<div class="note err small" style="margin-top:10px">Rejected: ${t.rejected_reason.toLowerCase().replace(/_/g, ' ')}. Edit the wording and submit it under a new name.</div>` : ''}
          ${t.quality && t.quality !== 'UNKNOWN' ? html`<div class="small muted" style="margin-top:8px">Quality: <span class="pill ${t.quality}">${t.quality}</span></div>` : ''}</div></div>`;
      })}</div>`
      : html`<div class="card"><div class="empty"><h3>No templates yet</h3><p>Start with a brochure template: the PDF on top, a short hello with the person’s name, and buttons for a site visit and for stopping messages.</p><button class="btn primary" id="new2">${icon('plus')}New brochure template</button></div></div>`}
      <div class="note small" style="margin-top:20px"><b>Getting approved first time:</b> say who you are, keep it about the project, no ALL CAPS or “last chance” pressure, and fill every {{variable}} with a real example. Marketing templates cost ₹0.86 per delivered message in India; utility templates are for updates to an existing enquiry, like a confirmed site visit.</div>`.s;
    $('#new').addEventListener('click', newTemplate);
    $('#new2')?.addEventListener('click', newTemplate);
    $('#refresh').addEventListener('click', async (e) => {
      e.currentTarget.disabled = true;
      try { await loadTemplates(); toast('Templates refreshed'); } catch (err) { toast(err.message); }
      e.currentTarget.disabled = false;
    });
    void $$; void esc;
  },
};
