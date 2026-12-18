// WAVE webhook receiver: a Cloudflare Worker (free plan) with a D1 database bound as DB.
//
// Meta calls  GET  /webhook  once to verify (hub.verify_token must equal VERIFY_TOKEN),
// then        POST /webhook  for every delivery status and incoming message.
// The engine and the dashboard read them with  GET /events?after=<id>  (Bearer READ_TOKEN)
// and clear what they've saved with  POST /prune?upto=<id>.
//
// Secrets (Workers → Settings → Variables): VERIFY_TOKEN, READ_TOKEN, APP_SECRET (optional but
// recommended: Meta app → App settings → Basic → App secret; used to check each call is from Meta).

let ready = false;
async function init(db) {
  if (ready) return;
  await db.prepare('CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL)').run();
  ready = true;
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', ...CORS } });

function safeEqual(a, b) {
  a = String(a || ''); b = String(b || '');
  if (!a || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function validSignature(body, header, secret) {
  if (!secret) return true;
  if (!header?.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  const hex = Array.from(sig, (x) => x.toString(16).padStart(2, '0')).join('');
  return safeEqual(hex, header.slice(7));
}

/** Pull statuses and messages out of one Meta webhook call. */
export function extract(payload) {
  const out = [];
  for (const entry of payload?.entry || []) {
    for (const change of entry.changes || []) {
      const v = change.value || {};
      const names = Object.fromEntries((v.contacts || []).map((c) => [c.wa_id, c.profile?.name || '']));
      for (const s of v.statuses || []) {
        out.push(['status', { id: s.id, status: s.status, to: s.recipient_id, ts: s.timestamp, errors: s.errors, pricing: s.pricing, conversation: s.conversation }]);
      }
      for (const m of v.messages || []) {
        const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title
          ?? m.image?.caption ?? m.document?.caption ?? m.video?.caption ?? '';
        out.push(['message', { id: m.id, from: m.from, name: names[m.from] || '', type: m.type, text, ts: m.timestamp, context: m.context?.id || null, payload: m.button?.payload || null }]);
      }
      if (change.field === 'account_update' || change.field === 'phone_number_quality_update' || change.field === 'message_template_status_update') {
        out.push([change.field, v]);
      }
    }
  }
  return out;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });

    if (url.pathname === '/webhook' && request.method === 'GET') {
      const ok = url.searchParams.get('hub.mode') === 'subscribe' && safeEqual(url.searchParams.get('hub.verify_token'), env.VERIFY_TOKEN);
      return ok ? new Response(url.searchParams.get('hub.challenge') || '') : new Response('Forbidden', { status: 403 });
    }

    if (url.pathname === '/webhook' && request.method === 'POST') {
      const body = await request.text();
      if (!(await validSignature(body, request.headers.get('X-Hub-Signature-256'), env.APP_SECRET))) return new Response('Bad signature', { status: 401 });
      let payload;
      try { payload = JSON.parse(body); } catch { return new Response('ok'); }
      const rows = extract(payload);
      if (rows.length) {
        await init(env.DB);
        const now = Date.now();
        const stmt = env.DB.prepare('INSERT INTO events (kind, data, at) VALUES (?, ?, ?)');
        await env.DB.batch(rows.map(([k, d]) => stmt.bind(k, JSON.stringify(d), now)));
      }
      return new Response('ok'); // Meta retries anything that isn't a 200
    }

    if (url.pathname === '/health') return json({ ok: true, db: !!env.DB, verify: !!env.VERIFY_TOKEN, read: !!env.READ_TOKEN, signed: !!env.APP_SECRET });

    // Everything below needs the read token.
    const auth = request.headers.get('Authorization') || '';
    if (!env.READ_TOKEN || !safeEqual(auth.replace(/^Bearer\s+/i, ''), env.READ_TOKEN)) return json({ error: 'unauthorised' }, 401);
    await init(env.DB);

    if (url.pathname === '/events' && request.method === 'GET') {
      const after = Number(url.searchParams.get('after')) || 0;
      const limit = Math.min(Number(url.searchParams.get('limit')) || 2000, 5000);
      const { results } = await env.DB.prepare('SELECT id, kind, data, at FROM events WHERE id > ? ORDER BY id LIMIT ?').bind(after, limit).all();
      const events = results.map((r) => ({ id: r.id, kind: r.kind, at: r.at, data: JSON.parse(r.data) }));
      return json({ events, last: events.length ? events[events.length - 1].id : after, more: events.length === limit });
    }

    if (url.pathname === '/prune' && request.method === 'POST') {
      const upto = Number(url.searchParams.get('upto')) || 0;
      // Keep two days of history even after it's saved, so a second device can still catch up.
      const r = await env.DB.prepare('DELETE FROM events WHERE id <= ? AND at < ?').bind(upto, Date.now() - 2 * 86400000).run();
      return json({ deleted: r.meta?.changes || 0 });
    }

    return json({ error: 'not found' }, 404);
  },
};
