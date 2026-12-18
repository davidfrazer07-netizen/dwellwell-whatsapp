# WAVE · WhatsApp campaigns by Pipeline & Co.

Bulk WhatsApp brochure campaigns on Meta's official **WhatsApp Cloud API**: approved templates, PDF brochures, delivery and read receipts, a replies inbox, and automatic STOP handling. Built for DwellWell Estates.

- **Dashboard**: a static site on GitHub Pages (`app/`). Try it with sample data: `…/?demo`
- **Engine**: a GitHub Actions job (`engine/`) that runs every 15 minutes, and straight away when a campaign is launched. It sends within Meta's 24-hour limit and the sending hours, retries rate limits, and pauses a campaign if failures spike or the number's quality turns red
- **Webhook**: a Cloudflare Worker with a D1 database (`worker/`), free plan. It receives delivered, read and failed receipts, replies, and STOP
- **Data**: `data/*.enc.json`, AES-256-GCM encrypted with your passphrase, because the repo is public. The WhatsApp token is a GitHub Actions secret, never in the repo. Brochures in `app/brochures/` are public on purpose: WhatsApp fetches them from their link

## Set up (about 45 minutes, once)

1. **GitHub token.** Settings → Developer settings → Fine-grained token, for this repository only, with **Contents**, **Actions** and **Secrets** set to read and write. Open the dashboard, paste it, choose a passphrase (12+ characters, keep it in a password manager).
2. **WhatsApp number.** Follow Settings → WhatsApp number → "How to get these from Meta": create a Business app, add WhatsApp, register the number, create a system-user token that never expires, add a payment method. Paste the token and phone number ID, then **Verify and save**.
3. **Webhook.** Follow Settings → Receipts, replies and STOP. It's all in the Cloudflare dashboard, no command line needed. If you'd rather use the CLI: `cd worker && npx wrangler d1 create wave-events && npx wrangler deploy`, then `npx wrangler secret put VERIFY_TOKEN` / `READ_TOKEN` / `APP_SECRET`.
4. **Brochure → template → contacts → campaign.** Upload the PDF, submit a template (pre-filled with a brochure layout), import contacts who opted in, send a test to your own number, then launch.

## Meta's limits (December 2026)

| | |
|---|---|
| **Messaging limit** | Unique people you can **start** conversations with per moving 24 hours, per business portfolio (shared by all its numbers). New: **250**. Business verification (or 2,000 good-quality sends in 30 days) → **2,000**. Then automatic: 10,000 → 100,000 → unlimited, based on quality and using at least half the limit. Replies within 24 hours of someone writing don't count |
| **What 1,000 brochures means** | At 250/day: 4 days. At 2,000/day: one go. WAVE spreads it automatically and shows the estimate before you launch |
| **Throughput** | 80 messages per second per number. WAVE sends at 10/second |
| **Per-person marketing cap** | Meta quietly holds back marketing messages to people who've had many recently (error 131049). Not billed; WAVE shows them as "held back" |
| **Quality rating** | Blocks and reports in the last 7 days. Low (red) quality can cut the limit and pause templates; WAVE stops sending while it's red |
| **Templates** | Required to start a conversation. Reviewed by Meta, usually in minutes. Marketing templates cost ₹0.8631 per delivered message in India (ex GST); utility ₹0.115 |
| **Documents** | Up to 100 MB; keep brochures under 10 MB for mobile data |
| **Opt-in** | Required. Every import asks for confirmation and the source. "Stop promotions" button and STOP replies opt people out automatically |

## Develop

```sh
npm test          # core, engine and webhook tests (Node 22+)
npm run serve     # http://localhost:5173/?demo
```
