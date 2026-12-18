// Sample data: a DwellWell-sized list, one finished campaign, one still sending. Nothing is saved.
import { emptyConfig, emptyActivity } from './core/plan.js';

const FIRST = ['Asha', 'Ravi', 'Priya', 'Karthik', 'Divya', 'Suresh', 'Meera', 'Arjun', 'Kavya', 'Rahul', 'Sneha', 'Vikram', 'Ananya', 'Rohit', 'Lakshmi', 'Naveen', 'Pooja', 'Manoj', 'Deepa', 'Sanjay', 'Nisha', 'Harish', 'Shruti', 'Ganesh', 'Rekha', 'Aditya', 'Bhavana', 'Imran', 'Fatima', 'Joseph'];
const LAST = ['Rao', 'Reddy', 'Iyer', 'Nair', 'Shetty', 'Gowda', 'Kumar', 'Sharma', 'Menon', 'Patil', 'Hegde', 'Pillai', 'Das', 'Khan', 'D’Souza', 'Murthy'];
const CITIES = ['Yelahanka', 'Hebbal', 'Sampigehalli', 'Jakkur', 'Thanisandra', 'Hennur', 'Devanahalli'];

function rng(seed) { return () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }; }

export function makeDemo() {
  const r = rng(42);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const now = Date.now();
  const iso = (msAgo) => new Date(now - msAgo).toISOString();
  const config = emptyConfig();
  config.settings = { ...config.settings, phoneNumberId: '1098765432101', wabaId: '2233445566778', workerUrl: 'https://wave-webhook.example.workers.dev', workerToken: 'demo' };
  const seen = new Set();
  for (let i = 0; i < 960; i++) {
    let phone;
    do phone = `91${pick(['98', '99', '97', '96', '90', '88', '81', '70', '63'])}${String(Math.floor(r() * 1e8)).padStart(8, '0')}`; while (seen.has(phone));
    seen.add(phone);
    const tags = [r() < 0.55 ? 'Villas' : 'Plots'];
    if (r() < 0.25) tags.push('Site visit done');
    config.contacts.push({ id: `c${i}`, name: r() < 0.9 ? `${pick(FIRST)} ${pick(LAST)}` : '', phone, tags, city: pick(CITIES), budget: pick(['60L–80L', '80L–1.2Cr', '1.2Cr+', '']), optIn: true, source: 'Site visit register', addedAt: iso(20 * 864e5) });
  }
  config.brochures = [
    { id: 'b1', name: 'DwellWell Sampigehalli Villas.pdf', file: 'demo.pdf', size: 6.4 * 1048576, url: '#demo', addedAt: iso(9 * 864e5) },
    { id: 'b2', name: 'DwellWell Plots Price Sheet.pdf', file: 'demo2.pdf', size: 1.1 * 1048576, url: '#demo', addedAt: iso(3 * 864e5) },
  ];
  const villas = config.contacts.filter((c) => c.tags.includes('Villas')).map((c) => c.phone);
  const plots = config.contacts.filter((c) => c.tags.includes('Plots')).map((c) => c.phone);
  config.campaigns = [
    { id: 'k1', name: 'Villas brochure, December', status: 'sending', template: { name: 'dwellwell_brochure', language: 'en' }, brochureId: 'b1', vars: { 1: { source: 'first_name', fallback: 'there' } }, audience: { tags: ['Villas'] }, recipients: villas, createdAt: iso(26 * 36e5), startedAt: iso(26 * 36e5) },
    { id: 'k2', name: 'Plots price sheet', status: 'sending', template: { name: 'dwellwell_brochure', language: 'en' }, brochureId: 'b2', vars: { 1: { source: 'first_name', fallback: 'there' } }, audience: { tags: ['Plots'] }, recipients: plots.slice(0, 200), createdAt: iso(4 * 864e5), startedAt: iso(4 * 864e5) },
    { id: 'k3', name: 'New year site-visit weekend', status: 'draft', template: { name: 'site_visit_invite', language: 'en' }, brochureId: null, vars: { 1: { source: 'first_name' } }, audience: { tags: ['Site visit done'] }, createdAt: iso(2 * 36e5) },
  ];
  const activity = emptyActivity();
  activity.phone = { name: 'DwellWell Estates', display: '+91 91485 02930', quality: 'GREEN', limit: 'TIER_2K', status: 'CONNECTED', at: iso(6 * 6e4) };
  activity.templates = [
    { name: 'dwellwell_brochure', language: 'en', status: 'APPROVED', category: 'MARKETING', components: [
      { type: 'HEADER', format: 'DOCUMENT' },
      { type: 'BODY', text: 'Hi {{1}}, thank you for your interest in DwellWell Estates.\n\nHere is the brochure for our homes in Sampigehalli, North Bengaluru: floor plans, prices and amenities are inside.\n\nWould you like to see the homes in person? Tap *Book a site visit* and we’ll call you to fix a time.' },
      { type: 'FOOTER', text: 'Tap Stop promotions to stop these messages' },
      { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Book a site visit' }, { type: 'QUICK_REPLY', text: 'Stop promotions' }] },
    ] },
    { name: 'site_visit_invite', language: 'en', status: 'PENDING', category: 'MARKETING', components: [
      { type: 'BODY', text: 'Hi {{1}}, our sample villa is open this weekend, 10am to 6pm. Shall we keep a slot for you?' },
      { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Yes, book me' }, { type: 'QUICK_REPLY', text: 'Stop promotions' }] },
    ] },
  ];
  // k1: 2,000 a day, villas mostly sent within the last day
  activity.messages.k1 = {};
  villas.forEach((p, i) => {
    if (i > villas.length * 0.82) return;
    const x = r();
    const s = x < 0.03 ? 'failed' : x < 0.14 ? 'sent' : x < 0.44 ? 'delivered' : 'read';
    activity.messages.k1[p] = { s, at: iso(20 * 36e5 - i * 60000), id: `w${i}`, ...(s === 'failed' ? { e: x < 0.02 ? 'Not on WhatsApp, or hasn’t accepted WhatsApp’s latest terms' : 'Meta held this one back: the person has had many marketing messages lately. Try again in a few days' } : {}) };
  });
  activity.messages.k2 = {};
  plots.slice(0, 200).forEach((p, i) => { const x = r(); activity.messages.k2[p] = { s: x < 0.02 ? 'failed' : x < 0.4 ? 'delivered' : 'read', at: iso(4 * 864e5 - i * 4000), ...(x < 0.02 ? { e: 'Not on WhatsApp, or hasn’t accepted WhatsApp’s latest terms' } : {}) }; });
  activity.campaigns = { k2: { done: iso(4 * 864e5 - 900e3) } };
  const msgs = ['Book a site visit', 'What is the price of the 3BHK villa?', 'Is there a home loan tie-up?', 'Book a site visit', 'Stop promotions', 'Can I visit on Sunday?', 'Please share the location', 'Thanks, will check', 'Is it BMRDA approved?', 'Book a site visit'];
  const sent = Object.entries(activity.messages.k1).filter(([, m]) => m.s === 'read').slice(0, msgs.length * 2);
  msgs.forEach((text, i) => {
    const [from, m] = sent[i * 2];
    const c = config.contacts.find((x) => x.phone === from);
    const at = new Date(Date.parse(m.at) + (20 + i * 13) * 6e4).toISOString();
    const optOut = text === 'Stop promotions';
    activity.inbound.push({ id: `in${i}`, from, name: c?.name || '', type: text.startsWith('Book') || optOut ? 'button' : 'text', text, at, campaignId: 'k1', optOut });
    if (optOut) activity.optOuts[from] = { at, reason: 'Replied “Stop promotions”' };
  });
  activity.runs = Array.from({ length: 12 }, (_, i) => ({ at: iso(i * 15 * 6e4 + 6 * 6e4), sent: i === 11 ? 1640 : 0, failed: i === 11 ? 52 : 0, receipts: 40 + i, replies: i % 3 }));
  activity.runs.reverse();
  config.replies = [];
  return { config, activity };
}
