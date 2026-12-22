// Serves the ESP32 dev page (vercel.json rewrites /esp32 here). The middleware
// already checked the session; this checks again so the page is never served
// without it, even if the route is reached some other way.
import { readFile } from 'node:fs/promises';
import { isAuthorized, loginResponse, PRIVATE_HEADERS } from '../lib/esp32-auth.js';

export async function GET(request) {
  if (!(await isAuthorized(request))) return loginResponse();
  const html = await readFile(new URL('../private/esp32.html', import.meta.url), 'utf8');
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', ...PRIVATE_HEADERS } });
}
