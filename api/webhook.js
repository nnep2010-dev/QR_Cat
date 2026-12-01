// Meta WhatsApp webhook: https://<your-domain>/api/webhook
import { verify, handleWebhook } from '../lib/bot.js';

export function GET(request) {
  return verify(new URL(request.url).searchParams);
}

export async function POST(request) {
  const raw = await request.text();
  return handleWebhook(raw, request.headers.get('x-hub-signature-256'));
}
