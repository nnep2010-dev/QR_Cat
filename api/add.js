// Staff entry form for visitors who don't want to scan: https://<your-domain>/add?key=ADMIN_KEY
import { staffPage, staffAdd } from '../lib/bot.js';

export function GET(request) {
  return staffPage(new URL(request.url).searchParams.get('key'));
}

export async function POST(request) {
  let body = {};
  try { body = await request.json(); } catch {}
  return staffAdd(new URL(request.url).searchParams.get('key'), body);
}
