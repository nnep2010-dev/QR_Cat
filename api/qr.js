// The QR code points here (https://<your-domain>/). Counts the scan, then redirects to WhatsApp
// with the message pre-typed. Changing number later = change WA_DISPLAY_NUMBER in Vercel.
import { qrRedirect, recordScan } from '../lib/bot.js';

export async function GET(request) {
  await recordScan(request.headers.get('user-agent') || '');
  return qrRedirect();
}
