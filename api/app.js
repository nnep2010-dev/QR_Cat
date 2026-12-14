// Interactive app data + saving: GET /api/app (data), POST /api/app (save the visitor)
import { appData, appSave } from '../lib/bot.js';

export function GET() {
  return appData();
}

export async function POST(request) {
  let body = {};
  try { body = await request.json(); } catch {}
  return appSave(body);
}
