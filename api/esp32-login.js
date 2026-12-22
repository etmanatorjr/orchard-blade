// Checks the admin password on the server and starts a 30-day session.
import {
  checkPassword, createSessionToken, isConfigured, sameOrigin, sessionCookie, sleep,
  PRIVATE_HEADERS, WRONG_PASSWORD_DELAY_MS,
} from '../lib/esp32-auth.js';

const json = (body, status, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...PRIVATE_HEADERS, ...extra } });

export async function POST(request) {
  if (!sameOrigin(request)) return json({ ok: false }, 403);
  if (!isConfigured()) return json({ ok: false, error: 'Login is not configured' }, 503);
  let attempt = '';
  try { attempt = String((await request.json()).password ?? ''); } catch (e) {}
  if (await checkPassword(attempt)) {
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(await createSessionToken()) });
  }
  await sleep(WRONG_PASSWORD_DELAY_MS); // slow down guessing
  return json({ ok: false, error: 'Wrong password' }, 401);
}
