# NNEP Exhibition WhatsApp Bot (Vercel + Supabase)

The visitor scans the QR code, WhatsApp opens with "Hi, please send me the catalogue", and they tap Send.
The bot sends the welcome message and the **catalogue PDF**, then asks **6 tap-to-answer questions**,
then sends a thank-you message. The lead is saved in Supabase and can be downloaded as an Excel-ready CSV file.

It shares the WhatsApp number (9943991015) with the task manager **without changing the
task manager's code**. This bot becomes the webhook, handles exhibition visitors, and passes
everything else (staff messages, delivery receipts) to the task manager unchanged.

```
Meta ──► expo bot (/api/webhook) ──┬─► visitor sent "catalogue" / is mid-chat → handled here
                                   └─► everything else → task manager webhook (unchanged)
```

No npm packages are needed.

## What's inside
| Path | What it is |
|---|---|
| `lib/flow.js` | **All the messages and questions**. Edit this to change the conversation |
| `public/files/catalogue.pdf` | The catalogue the bot sends (compressed to 1.2 MB) |
| `supabase.sql` | Creates the 3 `expo_` tables + a readable leads view |
| `api/webhook.js` | WhatsApp webhook |
| `api/leads.js` | Leads download (`/leads.csv?key=…`) |
| `api/qr.js` | QR landing link (`/`), which redirects to WhatsApp |
| `.env.example` | List of the Vercel environment variables to set |
| `test/test.js` | Local test with fake WhatsApp/Supabase: `npm test` |

## Setup (about 30 minutes)
1. **Supabase:** open the task manager's Supabase project → SQL Editor → paste `supabase.sql` → Run.
   (The tables all start with `expo_`, so they don't touch the task manager's tables.)
2. **Vercel:** push this folder to a new GitHub repo → Vercel → Add New Project → import it.
   Framework preset: **Other**. Add the environment variables from `.env.example`, then deploy.
   - The WhatsApp token, Phone Number ID and App Secret are the same ones in the task manager's Vercel settings.
   - SUPABASE_URL: Supabase → Project Settings → Data API → Project URL. SUPABASE_SERVICE_ROLE_KEY: Project Settings → API Keys → Secret keys (`sb_secret_…`).
3. **Check it:** open `https://<project>.vercel.app/files/catalogue.pdf`. The PDF should open.
4. **Copy the task manager's current webhook URL** from Meta Developers → your app → WhatsApp →
   Configuration into `FORWARD_URL` in Vercel, then redeploy.
5. **Switch:** on the same Meta page, set the Callback URL to `https://<project>.vercel.app/api/webhook`
   with your `VERIFY_TOKEN`. Keep the `messages` field subscribed.
6. **Test:**
   - A staff member sends a normal task message. The task manager should work as before.
   - Put your own number in `TEST_NUMBERS`, redeploy, and send "catalogue". You should get the full exhibition flow.

**Undo at any time:** put the task manager's old webhook URL back in Meta.

## QR code
The QR code should point to the project's main link: `https://<project>.vercel.app/` (or a custom domain
such as `expo.nnepindia.com`). That link redirects to WhatsApp with the message already typed.
When you move to a new number, change `WA_DISPLAY_NUMBER` in Vercel. **Printed QR codes keep working.**

## Moving to the new number later
Add the new number to the same Meta app. In Vercel, change `PHONE_NUMBER_ID`, `WA_DISPLAY_NUMBER`
(and `WA_TOKEN` if it's different), and remove `FORWARD_URL`. Then point the new number's webhook at this bot.
Put the task manager's webhook URL back on 9943991015.

## Leads
- Download: `https://<project>.vercel.app/leads.csv?key=ADMIN_KEY` (opens in Excel).
- Or view them live in Supabase → Table Editor → `expo_leads_view`.
- Optional Google Sheet: deploy `google-sheet-script.gs`, then set `SHEET_WEBHOOK_URL`.
- Optional WhatsApp alert for each lead: set `SALES_NOTIFY_NUMBERS`. WhatsApp only delivers
  these if that staff member has messaged the number in the last 24 hours, so ask them to send
  "hi" each morning of the fair.

## Notes
- Visitors see the business name and photo set on 9943991015, so set them to **N N Engineering Products** and the NNEP logo.
- If a staff member's number is in `STAFF_NUMBERS`, they never get the exhibition flow (unless they're also in `TEST_NUMBERS`).

## Machine lists from the Commodity Process Library
The product and machine questions are built from `data/commodity-process-library.json`.
- Product groups (max 10) are set in `lib/flow.js` → `groups`. Each library commodity goes to the
  group that lists its name, otherwise the group matching its **Group** field, otherwise "Others".
- Machines for a commodity = the machine steps of its processes (elevators/conveyors hidden,
  names tidied, e.g. "3 IN 1 (ADG)" → "3-in-1 Cleaner"), plus Dryer, Elevator / Conveyor,
  Complete cleaning plant and Not sure – advise me.
- A commodity with no process yet (e.g. Carbon) shows the standard list: Destoner, Grader, Aspirator + the four above.

**To update:** open the Commodity Process Library → **Export backup** → upload the downloaded
`commodity-process-library.json` into this repo's `data/` folder (replace the old one) → Commit.
Vercel redeploys and the bot uses the new lists.

## Interactive app (expo.nnepindia.com/app)
Tablet/phone kiosk: welcome → 4 short "without / with NNEP" scenes → choose product → impurities → animated cleaning plant → machines + capacity → name & WhatsApp number.
- Saved as a lead with Source "Interactive app" (shows in leads.csv and /manage). Catalogue goes by the CATALOGUE_TEMPLATE template if set.
- Impurities come from data/contaminants.json (export of the "Commodity Contaminants" sheet). Machines come from the Commodity Process Library.
- Leaves itself after 2½ minutes idle and returns to the welcome screen. If the internet drops, entries are kept on the tablet and sent when it's back.
- Text is in one place (STR in public/app/index.html) so more languages can be added.
