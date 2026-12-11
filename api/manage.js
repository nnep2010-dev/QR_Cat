// Edit leads + sales follow-up: https://<your-domain>/manage?key=ADMIN_KEY
import { managePage, manageData, manageAction } from '../lib/bot.js';

export function GET(request) {
  const u = new URL(request.url);
  const key = u.searchParams.get('key');
  return u.searchParams.get('data') ? manageData(key) : managePage(key);
}

export async function POST(request) {
  let body = {};
  try { body = await request.json(); } catch {}
  return manageAction(new URL(request.url).searchParams.get('key'), body);
}
