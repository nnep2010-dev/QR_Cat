// Live stats page: https://<your-domain>/stats?key=ADMIN_KEY
import { statsPage } from '../lib/bot.js';

export function GET(request) {
  return statsPage(new URL(request.url).searchParams.get('key'));
}
