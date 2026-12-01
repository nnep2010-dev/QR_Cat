// Download leads as CSV (opens in Excel): https://<your-domain>/leads.csv?key=ADMIN_KEY
import { leadsCsv } from '../lib/bot.js';

export function GET(request) {
  return leadsCsv(new URL(request.url).searchParams.get('key'));
}
