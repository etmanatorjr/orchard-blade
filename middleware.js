// Vercel Routing Middleware: guards the private ESP32 dev page.
// Without a valid session cookie every /esp32 URL (and the function that serves
// the page) answers with the login page, so the dev page never reaches the browser.
import { next } from '@vercel/functions';
import { isAuthorized, loginResponse, PRIVATE_HEADERS } from './lib/esp32-auth.js';

export const config = {
  matcher: ['/esp32', '/esp32/:path*', '/esp32.html', '/api/esp32'],
};

export default async function middleware(request) {
  if (await isAuthorized(request)) return next({ headers: PRIVATE_HEADERS });
  return loginResponse();
}
