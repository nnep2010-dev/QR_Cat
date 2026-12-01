// The QR code points here (https://<your-domain>/). Redirects to WhatsApp with the message pre-typed.
// Changing number later = change WA_DISPLAY_NUMBER in Vercel; printed QR codes keep working.
import { qrRedirect } from '../lib/bot.js';

export function GET() {
  return qrRedirect();
}
