// Phone numbers and contact import. Pure functions, shared by the dashboard, the engine and the tests.

/**
 * Normalise a phone number to WhatsApp's format: country code + number, digits only.
 * Indian numbers written as 10 digits, 0XXXXXXXXXX or +91 XXXXX XXXXX all become 91XXXXXXXXXX.
 * Returns '' when it can't be a valid mobile number.
 */
export function normalisePhone(input, defaultCountry = '91') {
  let s = String(input ?? '').trim();
  if (!s) return '';
  const plus = s.startsWith('+') || s.startsWith('00');
  let d = s.replace(/\D/g, '');
  if (s.startsWith('00')) d = d.slice(2);
  if (!plus) {
    if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
    if (d.length === 10) d = defaultCountry + d;
  }
  if (d.length < 10 || d.length > 15) return '';
  // Indian mobiles start with 6, 7, 8 or 9 after the 91.
  if (d.startsWith('91') && d.length === 12 && !/^91[6-9]/.test(d)) return '';
  if (d.startsWith('91') && d.length !== 12) return '';
  return d;
}

/** +91 98765 43210 style, for display. */
export function prettyPhone(d) {
  d = String(d || '');
  if (d.startsWith('91') && d.length === 12) return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
  return d ? `+${d}` : '';
}

export function parseCSV(text, delim = ',') {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

function detectDelimiter(text) {
  const first = String(text).split(/\r?\n/, 1)[0] || '';
  const counts = [',', ';', '\t'].map((d) => [d, first.split(d).length]);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 1 ? counts[0][0] : ',';
}

const ALIASES = {
  name: ['name', 'full name', 'customer name', 'contact name', 'lead name', 'client name'],
  firstName: ['first name', 'firstname', 'first', 'first_name', 'given name'],
  lastName: ['last name', 'lastname', 'last', 'last_name', 'surname'],
  phone: ['phone', 'phone number', 'mobile', 'mobile number', 'whatsapp', 'whatsapp number', 'number', 'phone num', 'contact', 'contact number', 'phone no', 'mobile no', 'cell'],
  tags: ['tags', 'tag', 'group', 'list', 'segment', 'project', 'interest'],
  city: ['city', 'location', 'area', 'locality'],
  budget: ['budget', 'price range'],
};

export function mapHeaders(headers) {
  const map = {};
  headers.forEach((h, idx) => {
    const key = String(h).trim().toLowerCase().replace(/[_\s]+/g, ' ');
    for (const [field, names] of Object.entries(ALIASES)) {
      if (map[field] === undefined && names.includes(key)) map[field] = idx;
    }
  });
  return map;
}

const clean = (v) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
export const splitTags = (v) => String(v || '').split(/[|;,/]/).map((t) => t.trim()).filter(Boolean).slice(0, 10);

/**
 * Contacts from a CSV. Needs a phone column; everything else is optional.
 * If there is no header row (first cell is a number), the first column is the phone and the second the name.
 * Returns { contacts, skipped: [{ line, reason }] }.
 */
export function contactsFromCSV(text, existingPhones = new Set(), defaultCountry = '91') {
  const rows = parseCSV(text, detectDelimiter(text));
  if (!rows.length) return { contacts: [], skipped: [], noPhoneColumn: false };
  let map = mapHeaders(rows[0]);
  let body = rows.slice(1);
  let firstLine = 2;
  if (map.phone === undefined) {
    if (normalisePhone(rows[0][0], defaultCountry)) { map = { phone: 0, name: rows[0].length > 1 ? 1 : undefined }; body = rows; firstLine = 1; }
    else if (normalisePhone(rows[0][1], defaultCountry)) { map = { name: 0, phone: 1 }; body = rows; firstLine = 1; }
    else return { contacts: [], skipped: [], noPhoneColumn: true };
  }
  const seen = new Set(existingPhones);
  const contacts = [];
  const skipped = [];
  body.forEach((r, i) => {
    const line = i + firstLine;
    const get = (f) => (map[f] === undefined ? '' : clean(r[map[f]]));
    const rawPhone = get('phone');
    const phone = normalisePhone(rawPhone, defaultCountry);
    if (!phone) return skipped.push({ line, reason: rawPhone ? `Not a mobile number: “${rawPhone}”` : 'No phone number' });
    if (seen.has(phone)) return skipped.push({ line, reason: `Duplicate ${prettyPhone(phone)}` });
    seen.add(phone);
    const name = get('name') || [get('firstName'), get('lastName')].filter(Boolean).join(' ');
    contacts.push({ name, phone, tags: splitTags(get('tags')), city: get('city'), budget: get('budget') });
  });
  return { contacts, skipped, noPhoneColumn: false };
}

/** Pasted numbers: one per line, optionally "name, number" or "number, name". */
export function contactsFromPaste(text, existingPhones = new Set(), defaultCountry = '91') {
  const contacts = [];
  const skipped = [];
  const seen = new Set(existingPhones);
  String(text).split(/\r?\n/).forEach((lineText, i) => {
    const t = lineText.trim();
    if (!t) return;
    const parts = t.split(/[,\t;]/).map((p) => p.trim());
    let phone = '';
    let name = '';
    for (const p of parts) {
      const n = normalisePhone(p, defaultCountry);
      if (n && !phone) phone = n; else if (p && !name) name = clean(p);
    }
    if (!phone) return skipped.push({ line: i + 1, reason: `Not a mobile number: “${t.slice(0, 40)}”` });
    if (seen.has(phone)) return skipped.push({ line: i + 1, reason: `Duplicate ${prettyPhone(phone)}` });
    seen.add(phone);
    contacts.push({ name, phone, tags: [], city: '', budget: '' });
  });
  return { contacts, skipped };
}

export const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';

const STOP_WORDS = ['stop', 'stop promotions', 'unsubscribe', 'unsub', 'opt out', 'optout', 'remove', 'remove me', 'cancel', 'no more', 'dont message', "don't message", 'band karo', 'mat bhejo'];
/** True when an incoming message asks not to be messaged again. */
export function isOptOut(text) {
  const t = String(text || '').trim().toLowerCase().replace(/[.!\s]+$/g, '').replace(/\s+/g, ' ');
  return STOP_WORDS.includes(t);
}
