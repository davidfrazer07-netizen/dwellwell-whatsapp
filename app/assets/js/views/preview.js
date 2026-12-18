// A WhatsApp-style preview of one template message, as the person will see it.
import { html, esc, raw } from '../ui.js';
import { renderBody } from '../core/plan.js';

const fmtSize = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} kB`);
export { fmtSize };

/** WhatsApp formatting: *bold*, _italic_, ~strike~. Input is escaped first. */
export function waFormat(text) {
  return esc(text)
    .replace(/\*([^*\n]+)\*/g, '<b>$1</b>')
    .replace(/(^|\s)_([^_\n]+)_/g, '$1<i>$2</i>')
    .replace(/~([^~\n]+)~/g, '<s>$1</s>');
}

export function bubble({ template, campaign = {}, contact = { name: 'Asha Rao', phone: '919845012345' }, settings = {}, brochure = null, time = '11:42' }) {
  if (!template) return html`<div class="bubble"><span class="muted">Pick a template to see the message</span></div>`;
  const comps = template.components || [];
  const header = comps.find((c) => c.type === 'HEADER');
  const footer = comps.find((c) => c.type === 'FOOTER');
  const buttons = comps.find((c) => c.type === 'BUTTONS')?.buttons || [];
  const text = renderBody(template, campaign, contact, settings);
  const doc = header?.format === 'DOCUMENT'
    ? html`<div class="doc"><span class="pdf">PDF</span><div><div style="font-weight:600">${brochure?.name || 'No brochure attached'}</div><div class="small" style="color:#667781">${brochure?.size ? `${fmtSize(brochure.size)} · PDF` : 'PDF'}</div></div></div>`
    : header?.format === 'TEXT' ? html`<div style="font-weight:700;margin-bottom:4px">${header.text}</div>`
    : header?.format ? html`<div class="doc">${header.format.toLowerCase()} header</div>` : '';
  return html`<div class="bubble">${doc}${raw(waFormat(text))}${footer ? html`<div class="foot">${footer.text}</div>` : ''}<div class="meta">${time}</div>${buttons.length ? html`<div class="btns">${buttons.map((b) => html`<div>${b.text}</div>`)}</div>` : ''}</div>`;
}

export function phone(settings, inner) {
  const name = settings?.businessName || 'Your business';
  return html`<div class="phone"><div class="phone-top"><span class="av">${name.slice(0, 1)}</span>${name}</div>${inner}</div>`;
}
