import test from 'node:test';
import assert from 'node:assert/strict';
import { normalisePhone, contactsFromCSV, contactsFromPaste, isOptOut } from '../app/assets/js/core/contacts.js';
import {
  emptyConfig, emptyActivity, planRun, tierLimit, messagePayload, renderBody, classifyError, applyStatus,
  audience, campaignStats, estimateDays, effectiveStatus, inWindow,
} from '../app/assets/js/core/plan.js';
import { sendBatch, applyEvents } from '../engine/run.mjs';
import { extract } from '../worker/webhook.js';

const NOON_IST = new Date('2026-12-21T06:30:00Z'); // Monday 12:00 in Kolkata
const NIGHT_IST = new Date('2026-12-21T18:30:00Z'); // Tuesday 00:00

test('phone numbers normalise to 91XXXXXXXXXX', () => {
  assert.equal(normalisePhone('98765 43210'), '919876543210');
  assert.equal(normalisePhone('+91 98765-43210'), '919876543210');
  assert.equal(normalisePhone('09876543210'), '919876543210');
  assert.equal(normalisePhone('919876543210'), '919876543210');
  assert.equal(normalisePhone('0091 9876543210'), '919876543210');
  assert.equal(normalisePhone('+971 50 123 4567'), '971501234567');
  assert.equal(normalisePhone('022 2345 6789'), ''); // Mumbai landline
  assert.equal(normalisePhone('12345'), '');
  assert.equal(normalisePhone(''), '');
});

test('CSV import maps headers, skips bad and duplicate numbers', () => {
  const csv = 'Name,Mobile Number,Project\nAsha Rao,98450 12345,Sampigehalli|Villas\nBad,12345,\nDup,+91 9845012345,\nRavi,9123456789,Plots';
  const { contacts, skipped } = contactsFromCSV(csv);
  assert.equal(contacts.length, 2);
  assert.deepEqual(contacts[0], { name: 'Asha Rao', phone: '919845012345', tags: ['Sampigehalli', 'Villas'], city: '', budget: '' });
  assert.equal(skipped.length, 2);
  assert.match(skipped[1].reason, /Duplicate/);
});

test('CSV without headers: phone first or second column', () => {
  assert.equal(contactsFromCSV('9845012345,Asha\n9123456789,Ravi').contacts.length, 2);
  assert.equal(contactsFromCSV('Asha,9845012345\nRavi,9123456789').contacts[1].name, 'Ravi');
  assert.equal(contactsFromCSV('foo,bar\nbaz,qux').noPhoneColumn, true);
});

test('paste import', () => {
  const r = contactsFromPaste('Asha, 9845012345\n9123456789\nnonsense', new Set(['919123456789']));
  assert.equal(r.contacts.length, 1);
  assert.equal(r.skipped.length, 2);
});

test('opt-out words', () => {
  for (const w of ['STOP', 'Stop.', 'stop promotions', 'Unsubscribe', 'remove me']) assert.ok(isOptOut(w), w);
  for (const w of ['stop by on Sunday?', 'yes', 'price?']) assert.ok(!isOptOut(w), w);
});

test('tier limits', () => {
  assert.equal(tierLimit('TIER_250'), 250);
  assert.equal(tierLimit('TIER_2K'), 2000);
  assert.equal(tierLimit('TIER_100K'), 100000);
  assert.equal(tierLimit('TIER_UNLIMITED'), Infinity);
  assert.equal(tierLimit(undefined), 250);
});

function setup(n = 1000) {
  const config = emptyConfig();
  config.contacts = Array.from({ length: n }, (_, i) => ({ id: `c${i}`, name: i % 2 ? `Person ${i}` : '', phone: String(919800000000 + i), tags: i < n / 2 ? ['Villas'] : ['Plots'], optIn: true }));
  config.brochures = [{ id: 'b1', name: 'DwellWell Villas.pdf', url: 'https://example.com/b.pdf' }];
  config.campaigns = [{ id: 'k1', name: 'Villas launch', status: 'sending', template: { name: 'brochure_v1', language: 'en' }, brochureId: 'b1', vars: { 1: { source: 'first_name' } }, createdAt: '2026-12-20T00:00:00Z', recipients: config.contacts.map((c) => c.phone) }];
  const activity = emptyActivity();
  activity.phone = { quality: 'GREEN', limit: 'TIER_250' };
  activity.templates = [{ name: 'brochure_v1', language: 'en', status: 'APPROVED', category: 'MARKETING', components: [{ type: 'HEADER', format: 'DOCUMENT' }, { type: 'BODY', text: 'Hi {{1}}, here is the brochure.' }] }];
  return { config, activity };
}

test('a 1,000-person campaign respects the 250 limit', () => {
  const { config, activity } = setup();
  const p = planRun(config, activity, NOON_IST);
  assert.equal(p.batch.length, 250);
  assert.equal(estimateDays(1000, 250), 4);
  assert.equal(estimateDays(1000, 2000), 1);
});

test('people messaged in the last 24h do not use new room', () => {
  const { config, activity } = setup(300);
  activity.messages.old = {};
  for (let i = 0; i < 100; i++) activity.messages.old[String(919800000000 + i)] = { s: 'delivered', at: new Date(NOON_IST - 3600e3).toISOString() };
  const p = planRun(config, activity, NOON_IST);
  // 150 new people fit, plus the 100 already counted today
  assert.equal(p.batch.length, 250);
  assert.equal(p.used, 100);
});

test('no sending outside hours, when quality is red, or after opt-out', () => {
  const { config, activity } = setup(10);
  assert.equal(planRun(config, activity, NIGHT_IST).batch.length, 0);
  activity.phone.quality = 'RED';
  assert.equal(planRun(config, activity, NOON_IST).batch.length, 0);
  activity.phone.quality = 'GREEN';
  activity.optOuts['919800000000'] = { at: 'x' };
  config.optOuts['919800000001'] = { at: 'x' };
  assert.equal(planRun(config, activity, NOON_IST).batch.length, 8);
});

test('window crossing midnight', () => {
  const s = { ...emptyConfig().settings, windowStart: '22:00', windowEnd: '02:00' };
  assert.ok(inWindow(s, NIGHT_IST));
  assert.ok(!inWindow(s, NOON_IST));
});

test('message payload has the brochure and first name', () => {
  const { config, activity } = setup(2);
  const [c0, c1] = config.contacts;
  const p = messagePayload(config.campaigns[0], activity.templates[0], c1, config.settings, config.brochures[0]);
  assert.equal(p.to, '919800000001');
  assert.equal(p.template.components[0].parameters[0].document.link, 'https://example.com/b.pdf');
  assert.equal(p.template.components[0].parameters[0].document.filename, 'DwellWell Villas.pdf');
  assert.deepEqual(p.template.components[1].parameters, [{ type: 'text', text: 'Person' }]);
  assert.equal(renderBody(activity.templates[0], config.campaigns[0], c0, config.settings), 'Hi there, here is the brochure.');
  assert.throws(() => messagePayload(config.campaigns[0], activity.templates[0], c0, config.settings, null), /brochure/);
});

test('named parameters', () => {
  const tpl = { name: 't', language: 'en', parameter_format: 'NAMED', components: [{ type: 'BODY', text: 'Hi {{first_name}}' }] };
  const p = messagePayload({ vars: { first_name: { source: 'first_name' } } }, tpl, { phone: '1', name: 'Asha Rao' }, {});
  assert.deepEqual(p.template.components[0].parameters[0], { type: 'text', parameter_name: 'first_name', text: 'Asha' });
});

test('error classes', () => {
  assert.ok(classifyError({ code: 190 }).stopRun);
  assert.ok(classifyError({ code: 130429 }).retry);
  assert.ok(classifyError({ code: 131050 }).optOut);
  assert.ok(classifyError({ code: 131048 }).pauseCampaign);
  assert.match(classifyError({ code: 999, message: 'Odd' }).msg, /Odd/);
});

test('statuses apply in order, failures stick', () => {
  const a = emptyActivity();
  a.messages.k = { 91: { s: 'sent', id: 'w1' } };
  a.wamids.w1 = ['k', '91'];
  applyStatus(a, { id: 'w1', status: 'read' });
  applyStatus(a, { id: 'w1', status: 'delivered' });
  assert.equal(a.messages.k['91'].s, 'read');
  applyStatus(a, { id: 'w1', status: 'failed', errors: [{ code: 131026 }] });
  assert.equal(a.messages.k['91'].s, 'failed');
  assert.match(a.messages.k['91'].e, /Not on WhatsApp/);
  assert.equal(applyStatus(a, { id: 'nope', status: 'read' }), false);
});

test('webhook extract and inbound opt-out', () => {
  const payload = { entry: [{ changes: [{ field: 'messages', value: {
    contacts: [{ wa_id: '919845012345', profile: { name: 'Asha' } }],
    messages: [{ id: 'm1', from: '919845012345', type: 'button', button: { text: 'Stop promotions', payload: 'Stop promotions' }, timestamp: '1766300000' },
      { id: 'm2', from: '919845012345', type: 'text', text: { body: 'Is the 3BHK still available?' }, timestamp: '1766300100', context: { id: 'w1' } }],
    statuses: [{ id: 'w1', status: 'delivered', recipient_id: '919845012345', timestamp: '1766300000' }],
  } }] }] };
  const rows = extract(payload);
  assert.deepEqual(rows.map((r) => r[0]), ['status', 'message', 'message']);
  const a = emptyActivity();
  a.messages.k = { 919845012345: { s: 'sent', id: 'w1', at: '2026-12-21T06:00:00Z' } };
  a.wamids.w1 = ['k', '919845012345'];
  const r = applyEvents(a, rows.map(([kind, data], i) => ({ id: i + 1, kind, data })));
  assert.deepEqual(r, { statuses: 1, messages: 2 });
  assert.ok(a.optOuts['919845012345']);
  assert.equal(a.inbound[1].campaignId, 'k');
  assert.equal(a.inbound[1].name, 'Asha');
  assert.equal(applyEvents(a, rows.map(([kind, data], i) => ({ id: i + 1, kind, data }))).messages, 0); // no duplicates
});

test('engine sends a batch, retries rate limits, records failures', async () => {
  const { config, activity } = setup(10);
  const batch = planRun(config, activity, NOON_IST).batch;
  let n = 0;
  const send = async (p) => {
    n++;
    if (p.to.endsWith('3')) throw Object.assign(new Error('x'), { meta: { code: 131026 } });
    if (p.to.endsWith('4')) throw Object.assign(new Error('x'), { meta: { code: 131056 } });
    return { messages: [{ id: `wamid.${p.to}` }] };
  };
  const r = await sendBatch({ config, activity, batch, send, perMinute: 60000 });
  assert.equal(n, 10);
  assert.deepEqual([r.sent, r.failed, r.retry], [8, 1, 1]);
  assert.equal(activity.messages.k1['919800000004'].s, 'queued');
  assert.equal(activity.wamids['wamid.919800000000'][1], '919800000000');
  const st = campaignStats(activity, config.campaigns[0], config);
  assert.equal(st.total, 10);
  assert.equal(st.sent, 8);
  // The retry waits its turn, then goes in a later run.
  config.settings.windowStart = '00:00';
  config.settings.windowEnd = '24:00';
  assert.equal(planRun(config, activity, new Date()).batch.length, 0);
  assert.equal(planRun(config, activity, new Date(Date.now() + 61e3)).batch.length, 1);
});

test('engine stops on an expired token and pauses on a broken template', async () => {
  const { config, activity } = setup(5);
  const batch = planRun(config, activity, NOON_IST).batch;
  const r = await sendBatch({ config, activity, batch, perMinute: 60000, concurrency: 1, send: async () => { throw Object.assign(new Error('x'), { meta: { code: 190 } }); } });
  assert.match(r.stop, /token/);
  assert.equal(r.failed, 1);
  const { config: c2, activity: a2 } = setup(5);
  const r2 = await sendBatch({ config: c2, activity: a2, batch: planRun(c2, a2, NOON_IST).batch, perMinute: 60000, concurrency: 1, send: async () => { throw Object.assign(new Error('x'), { meta: { code: 132000 } }); } });
  assert.equal(r2.failed, 1);
  assert.ok(r2.paused.k1);
});

test('high failure rate pauses the campaign', async () => {
  const { config, activity } = setup(100);
  const r = await sendBatch({ config, activity, batch: planRun(config, activity, NOON_IST).batch, perMinute: 600000, concurrency: 1, send: async (p) => { if (Number(p.to) % 2) throw Object.assign(new Error('x'), { meta: { code: 131026 } }); return { messages: [{ id: p.to }] }; } });
  assert.ok(r.paused.k1);
  assert.ok(r.sent + r.failed < 100);
});

test('paused and resumed campaigns; snapshot audience', () => {
  const { config, activity } = setup(4);
  const k = config.campaigns[0];
  activity.campaigns.k1 = { paused: { at: '2026-12-21T06:00:00Z', reason: 'x' } };
  assert.equal(effectiveStatus(k, activity), 'paused');
  assert.equal(planRun(config, activity, NOON_IST).batch.length, 0);
  k.resumedAt = '2026-12-21T06:10:00Z';
  assert.equal(effectiveStatus(k, activity), 'sending');
  config.contacts.push({ id: 'new', phone: '919811111111', tags: ['Villas'], optIn: true });
  assert.equal(audience(config, k).length, 4);
});
