import { html, icon, fmt, $, $$, dialog, toast, confirmDialog, download, ago, esc } from '../ui.js';
import { state, update, newId } from '../store.js';
import { contactsFromCSV, contactsFromPaste, prettyPhone, splitTags } from '../core/contacts.js';
import { isOptedOut } from '../core/plan.js';

let q = '';
let tag = '';
let page = 0;
const selected = new Set();
const PER = 100;

const allTags = () => [...new Set(state.config.contacts.flatMap((c) => c.tags || []))].sort();

async function importDialog() {
  let parsed = null;
  const existing = new Set(state.config.contacts.map((c) => c.phone));
  const cc = state.config.settings.defaultCountry || '91';
  const body = html`
    <div class="note small">Columns WAVE understands: <b>Name</b>, <b>Phone</b> (or Mobile, WhatsApp), <b>Tags</b> (or Project, Group), <b>City</b>, <b>Budget</b>. 10-digit numbers get +91.</div>
    <label class="drop" id="drop">${icon('upload')}<div style="margin-top:6px"><b>Choose a CSV file</b> or drop it here</div><div class="small">Excel: File → Save As → CSV</div><input type="file" accept=".csv,text/csv,.txt" id="file"></label>
    <label class="field"><span>…or paste numbers</span><textarea class="textarea mono" id="paste" placeholder="Asha Rao, 98450 12345&#10;9123456789" style="min-height:90px"></textarea></label>
    <label class="field"><span>Tag everyone in this import</span><input class="input" id="tags" placeholder="e.g. Villas, Expo Dec 2026" list="taglist"><datalist id="taglist">${allTags().map((t) => html`<option value="${t}">`)}</datalist><span class="hint">Separate with commas. Tags pick who gets a campaign</span></label>
    <label class="field"><span>Where did these numbers come from?</span><input class="input" id="source" placeholder="e.g. Site visit register, website enquiry form, 99acres leads" required></label>
    <label class="check"><input type="checkbox" id="consent" required><span><b>These people agreed to get WhatsApp messages from ${state.config.settings.businessName}.</b> <span class="muted">Meta requires opt-in. Messaging people who never agreed gets the number reported, then limited or banned.</span></span></label>
    <div id="result"></div>`;
  const show = () => {
    const el = $('#result');
    if (!parsed) { el.innerHTML = ''; return; }
    if (parsed.noPhoneColumn) { el.innerHTML = '<div class="note err">No phone column found. Name a column “Phone” or “Mobile”.</div>'; return; }
    el.innerHTML = html`<div class="note ${parsed.contacts.length ? 'ok' : 'warn'}"><b>${fmt(parsed.contacts.length)} new contacts ready.</b>${parsed.skipped.length ? html` ${fmt(parsed.skipped.length)} skipped:<ul>${parsed.skipped.slice(0, 6).map((s) => html`<li>Line ${s.line}: ${s.reason}</li>`)}${parsed.skipped.length > 6 ? html`<li>…and ${parsed.skipped.length - 6} more</li>` : ''}</ul>` : ''}</div>`.s;
  };
  setTimeout(() => {
    const read = async (file) => { parsed = contactsFromCSV(await file.text(), existing, cc); $('#paste').value = ''; show(); $('#drop div b').textContent = file.name; };
    $('#file').addEventListener('change', (e) => e.target.files[0] && read(e.target.files[0]));
    const drop = $('#drop');
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) read(e.dataTransfer.files[0]); });
    $('#paste').addEventListener('input', (e) => { parsed = e.target.value.trim() ? contactsFromPaste(e.target.value, existing, cc) : null; show(); });
  });
  const n = await dialog({
    title: 'Import contacts', body, submit: 'Import',
    onSubmit: (form) => {
      if (!parsed?.contacts?.length) { toast('Nothing to import yet'); return false; }
      const extra = splitTags($('#tags', form).value);
      const source = $('#source', form).value.trim();
      const at = new Date().toISOString();
      update((c) => {
        for (const x of parsed.contacts) c.contacts.push({ id: newId(), ...x, tags: [...new Set([...(x.tags || []), ...extra])], optIn: true, source, addedAt: at });
      }, { now: true });
      return parsed.contacts.length;
    },
  });
  if (n) toast(`Imported ${fmt(n)} contacts`);
}

async function editDialog(c) {
  const isNew = !c;
  c ||= { name: '', phone: '', tags: [], city: '', budget: '' };
  const r = await dialog({
    title: isNew ? 'Add contact' : 'Edit contact',
    body: html`
      <label class="field"><span>Name</span><input class="input" name="name" value="${c.name}"></label>
      <label class="field"><span>WhatsApp number</span><input class="input mono" name="phone" value="${c.phone ? prettyPhone(c.phone) : ''}" required placeholder="98450 12345"></label>
      <label class="field"><span>Tags</span><input class="input" name="tags" value="${(c.tags || []).join(', ')}"></label>
      <div class="grid-2"><label class="field"><span>City</span><input class="input" name="city" value="${c.city || ''}"></label><label class="field"><span>Budget</span><input class="input" name="budget" value="${c.budget || ''}"></label></div>
      ${isNew ? html`<label class="check"><input type="checkbox" name="consent" required><span>This person agreed to get WhatsApp messages from us</span></label>` : ''}`,
    onSubmit: (form) => {
      const f = new FormData(form);
      const parsed = contactsFromPaste(String(f.get('phone')), new Set(state.config.contacts.filter((x) => x.id !== c.id).map((x) => x.phone)), state.config.settings.defaultCountry);
      if (!parsed.contacts.length) { toast(parsed.skipped[0]?.reason || 'Not a valid number'); return false; }
      return { name: String(f.get('name')).trim(), phone: parsed.contacts[0].phone, tags: splitTags(f.get('tags')), city: String(f.get('city')).trim(), budget: String(f.get('budget')).trim() };
    },
  });
  if (!r) return;
  update((cfg) => {
    if (isNew) cfg.contacts.push({ id: newId(), ...r, optIn: true, source: 'Added by hand', addedAt: new Date().toISOString() });
    else Object.assign(cfg.contacts.find((x) => x.id === c.id), r);
  });
}

function filtered() {
  const needle = q.toLowerCase().replace(/[\s+-]/g, '');
  return state.config.contacts.filter((c) => {
    if (tag === '__optout') { if (!isOptedOut(c.phone, state.config, state.activity)) return false; } else if (tag && !(c.tags || []).includes(tag)) return false;
    if (!needle) return true;
    return (c.name || '').toLowerCase().replace(/\s/g, '').includes(needle) || c.phone.includes(needle) || (c.city || '').toLowerCase().includes(needle);
  });
}

export default {
  rerenderOn: ['config', 'activity'],
  render(root) {
    const { config, activity } = state;
    const tags = allTags();
    const list = filtered();
    const pages = Math.max(1, Math.ceil(list.length / PER));
    if (page >= pages) page = pages - 1;
    const shown = list.slice(page * PER, page * PER + PER);
    const optCount = config.contacts.filter((c) => isOptedOut(c.phone, config, activity)).length;
    const lastIn = new Map();
    for (const m of activity.inbound) lastIn.set(m.from, m.at);

    root.innerHTML = html`
      <div class="page-head">
        <div><h1>Contacts</h1><p class="lede">${fmt(config.contacts.length)} people · ${fmt(optCount)} opted out and never messaged again</p></div>
        <div class="actions">
          <button class="btn" id="add">${icon('plus')}Add</button>
          <button class="btn primary" id="import">${icon('upload')}Import</button>
        </div>
      </div>
      <div class="card">
        <div class="card-head" style="flex-wrap:wrap">
          <div class="search" style="width:260px;max-width:100%">${icon('search')}<input class="input" id="q" placeholder="Search name, number, city" value="${q}"></div>
          <div class="row" style="gap:6px">
            <button class="chip ${!tag ? 'on' : ''}" data-tag="">All</button>
            ${tags.map((t) => html`<button class="chip ${tag === t ? 'on' : ''}" data-tag="${t}">${t} <span class="muted">${config.contacts.filter((c) => (c.tags || []).includes(t)).length}</span></button>`)}
            ${optCount ? html`<button class="chip ${tag === '__optout' ? 'on' : ''}" data-tag="__optout">Opted out</button>` : ''}
          </div>
          <div class="right">
            ${selected.size ? html`<span class="small muted">${selected.size} selected</span><button class="btn sm" id="tag-sel">${icon('tag')}Tag</button><button class="btn sm danger" id="del-sel">${icon('trash')}Delete</button>` : ''}
            <button class="btn sm ghost" id="export" title="Download CSV">${icon('download')}</button>
          </div>
        </div>
        ${config.contacts.length ? html`<div class="table-wrap"><table class="t">
          <thead><tr><th style="width:36px"><input type="checkbox" id="all" aria-label="Select all shown" ${shown.length && shown.every((c) => selected.has(c.id)) ? 'checked' : ''}></th><th>Name</th><th>WhatsApp</th><th class="hide-sm">Tags</th><th class="hide-sm">Source</th><th class="hide-sm">Last reply</th><th></th></tr></thead>
          <tbody>${shown.map((c) => { const out = isOptedOut(c.phone, config, activity); return html`<tr>
            <td><input type="checkbox" data-sel="${c.id}" ${selected.has(c.id) ? 'checked' : ''} aria-label="Select"></td>
            <td><b>${c.name || '—'}</b>${c.city ? html`<div class="muted small">${c.city}${c.budget ? ` · ${c.budget}` : ''}</div>` : ''}</td>
            <td class="mono">${prettyPhone(c.phone)} ${out ? html`<span class="pill failed" title="${(config.optOuts[c.phone] || activity.optOuts[c.phone])?.reason || ''}">opted out</span>` : ''}</td>
            <td class="hide-sm">${(c.tags || []).map((t) => html`<span class="chip">${t}</span> `)}</td>
            <td class="hide-sm small muted">${c.source || ''}</td>
            <td class="hide-sm small">${lastIn.get(c.phone) ? html`<a href="#/inbox/${c.phone}">${ago(lastIn.get(c.phone))}</a>` : html`<span class="muted">—</span>`}</td>
            <td class="num"><button class="btn sm ghost icon" data-edit="${c.id}" aria-label="Edit">${icon('pen')}</button></td></tr>`; })}</tbody>
        </table></div>
        ${pages > 1 ? html`<div class="card-foot"><span class="small muted">${fmt(page * PER + 1)}–${fmt(Math.min(list.length, (page + 1) * PER))} of ${fmt(list.length)}</span><span class="right row"><button class="btn sm" id="prev" ${page ? '' : 'disabled'}>Previous</button><button class="btn sm" id="next" ${page < pages - 1 ? '' : 'disabled'}>Next</button></span></div>` : ''}`
        : html`<div class="empty"><h3>No contacts yet</h3><p>Import a CSV from Excel or your CRM, or paste numbers. Only add people who agreed to hear from you on WhatsApp.</p><button class="btn primary" id="import2">${icon('upload')}Import contacts</button></div>`}
      </div>`.s;

    const rerender = () => this.render(root);
    $('#import').addEventListener('click', importDialog);
    $('#import2')?.addEventListener('click', importDialog);
    $('#add').addEventListener('click', () => editDialog(null));
    $('#q').addEventListener('input', (e) => { q = e.target.value; page = 0; const pos = e.target.selectionStart; rerender(); const i = $('#q'); i.focus(); i.setSelectionRange(pos, pos); });
    $$('[data-tag]').forEach((b) => b.addEventListener('click', () => { tag = b.dataset.tag; page = 0; rerender(); }));
    $$('[data-sel]').forEach((b) => b.addEventListener('change', () => { if (b.checked) selected.add(b.dataset.sel); else selected.delete(b.dataset.sel); rerender(); }));
    $('#all')?.addEventListener('change', (e) => { for (const c of shown) if (e.target.checked) selected.add(c.id); else selected.delete(c.id); rerender(); });
    $$('[data-edit]').forEach((b) => b.addEventListener('click', () => editDialog(config.contacts.find((c) => c.id === b.dataset.edit))));
    $('#prev')?.addEventListener('click', () => { page--; rerender(); });
    $('#next')?.addEventListener('click', () => { page++; rerender(); });
    $('#del-sel')?.addEventListener('click', async () => {
      if (!(await confirmDialog(`Delete ${selected.size} contacts?`, 'They’re removed from the list and from campaigns that haven’t reached them yet. Opt-outs are kept, so they can’t be re-added by mistake.'))) return;
      update((c) => { c.contacts = c.contacts.filter((x) => !selected.has(x.id)); });
      selected.clear();
    });
    $('#tag-sel')?.addEventListener('click', async () => {
      const t = await dialog({ title: `Tag ${selected.size} contacts`, body: html`<label class="field"><span>Tags to add</span><input class="input" name="t" list="tl" required><datalist id="tl">${tags.map((x) => html`<option value="${x}">`)}</datalist></label>`, submit: 'Add tags', onSubmit: (f) => splitTags(new FormData(f).get('t')) });
      if (!t?.length) return;
      update((c) => { for (const x of c.contacts) if (selected.has(x.id)) x.tags = [...new Set([...(x.tags || []), ...t])]; });
      selected.clear();
    });
    $('#export').addEventListener('click', () => {
      const rows = [['Name', 'Phone', 'Tags', 'City', 'Budget', 'Source', 'Opted out']].concat(list.map((c) => [c.name, `+${c.phone}`, (c.tags || []).join('|'), c.city, c.budget, c.source, isOptedOut(c.phone, config, activity) ? 'yes' : '']));
      download('contacts.csv', rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n'));
    });
    void esc;
  },
};
