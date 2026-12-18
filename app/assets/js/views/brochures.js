import { html, icon, fmt, $, $$, toast, confirmDialog, ago } from '../ui.js';
import { state, update, uploadBrochure, deleteBrochure } from '../store.js';
import { fmtSize } from './preview.js';

const MAX = 50 * 1048576;

async function upload(files) {
  for (const file of files) {
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { toast(`${file.name} isn’t a PDF`); continue; }
    if (file.size > MAX) { toast(`${file.name} is over 50 MB. Compress it first (Preview → Export → Reduce file size)`); continue; }
    toast(`Uploading ${file.name}`);
    try {
      const b = await uploadBrochure(file);
      update((c) => { c.brochures.push(b); }, { now: true });
      toast(state.mode === 'github' ? `${file.name} uploaded. Its link works in about a minute` : `${file.name} added (sample data, not saved)`);
    } catch (e) { toast(e.message); }
  }
}

export default {
  rerenderOn: ['config'],
  render(root) {
    const { config } = state;
    const usedBy = (id) => config.campaigns.filter((c) => c.brochureId === id);
    root.innerHTML = html`
      <div class="page-head">
        <div><h1>Brochures</h1><p class="lede">PDFs sent as the document at the top of a template message. People tap to open them inside WhatsApp.</p></div>
      </div>
      <div class="grid-main">
        <div class="card">
          ${config.brochures.length ? html`<div>${config.brochures.map((b) => html`
            <div class="tile"><div class="pdf">PDF</div>
              <div class="grow"><b>${b.name}</b><span class="small muted">${fmtSize(b.size)} · added ${ago(b.addedAt)}${usedBy(b.id).length ? ` · in ${usedBy(b.id).length} campaign${usedBy(b.id).length > 1 ? 's' : ''}` : ''}</span></div>
              ${b.size > 16 * 1048576 ? html`<span class="pill paused" title="Large files take long to download on mobile data">large</span>` : ''}
              <a class="btn sm ghost icon" href="${b.url}" target="_blank" rel="noopener" aria-label="Open">${icon('ext')}</a>
              <button class="btn sm ghost icon" data-del="${b.id}" aria-label="Delete">${icon('trash')}</button>
            </div>`)}</div>`
          : html`<div class="empty"><h3>No brochures yet</h3><p>Upload the project brochure, price sheet or floor plans as a PDF.</p></div>`}
          <div class="card-pad" style="border-top:1px solid var(--line)">
            <label class="drop" id="drop">${icon('upload')}<div style="margin-top:6px"><b>Upload PDF</b> or drop it here</div><div class="small">Up to 50 MB. Under 10 MB opens fastest on mobile data</div><input type="file" accept="application/pdf,.pdf" multiple id="file"></label>
          </div>
        </div>
        <div class="card"><div class="card-head"><h2>Good to know</h2></div><div class="card-pad small stack" style="gap:10px">
          <p><b>The file name is what people see.</b> Name it like “DwellWell Sampigehalli Villas.pdf”, not “final_v3.pdf”.</p>
          <p><b>Brochures are public links.</b> They’re stored in the repository and served by GitHub Pages, which is how WhatsApp fetches them. Don’t upload anything private.</p>
          <p><b>WhatsApp allows documents up to 100 MB</b>, but buyers on mobile data give up on big files. Aim for under 10 MB.</p>
        </div></div>
      </div>`.s;
    $('#file').addEventListener('change', (e) => upload([...e.target.files]));
    const drop = $('#drop');
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); upload([...e.dataTransfer.files]); });
    $$('[data-del]').forEach((btn) => btn.addEventListener('click', async () => {
      const b = config.brochures.find((x) => x.id === btn.dataset.del);
      const live = usedBy(b.id).filter((c) => c.status === 'sending' || c.status === 'scheduled');
      if (live.length) { toast(`“${live[0].name}” is still sending this brochure. Pause it first`); return; }
      if (!(await confirmDialog('Delete brochure?', `${b.name} will stop opening for people who already got it.`))) return;
      try { await deleteBrochure(b); } catch (e) { toast(e.message); return; }
      update((c) => { c.brochures = c.brochures.filter((x) => x.id !== b.id); });
    }));
    void fmt;
  },
};
