// Ends the ESP32 dev session by clearing the cookie.
import { clearedCookie, sameOrigin, PRIVATE_HEADERS } from '../lib/esp32-auth.js';

export async function POST(request) {
  if (!sameOrigin(request)) return new Response(null, { status: 403 });
  return new Response(JSON.stringify({ ok: true }), {
    headers: { 'Content-Type': 'application/json', 'Set-Cookie': clearedCookie(), ...PRIVATE_HEADERS },
  });
}
