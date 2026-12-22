// Session handling for the private /esp32 dev page.
//
// The admin password lives only in the ESP32_ADMIN_PASSWORD environment variable.
// A successful login gets an HttpOnly cookie "<expiry>.<signature>", where the
// signature is an HMAC-SHA256 keyed from the password. Changing the password
// therefore logs every existing session out.
//
// Uses only Web Crypto, so it runs in Routing Middleware and in Vercel Functions.
import { LOGIN_HTML } from './login-page.js';

export const COOKIE_NAME = 'esp32_session';
export const MAX_AGE = 60 * 60 * 24 * 30; // 30 days
export const WRONG_PASSWORD_DELAY_MS = 1200;

const enc = new TextEncoder();
const password = () => process.env.ESP32_ADMIN_PASSWORD || '';

async function hmac(keyBytes, message) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}
async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}
function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
// Constant-time comparison of equal-length byte arrays / strings.
function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (typeof a === 'string' ? a.charCodeAt(i) ^ b.charCodeAt(i) : a[i] ^ b[i]);
  return diff === 0;
}
async function signature(exp) {
  const key = await hmac(enc.encode(password()), 'orchard-blade/esp32-session/v1');
  return b64url(await hmac(key, `esp32:${exp}`));
}

export function isConfigured() { return password().length > 0; }

export async function checkPassword(attempt) {
  if (!isConfigured() || typeof attempt !== 'string' || attempt.length === 0 || attempt.length > 256) return false;
  const [a, b] = await Promise.all([sha256(attempt), sha256(password())]);
  return sameBytes(a, b);
}

export async function createSessionToken(now = Date.now()) {
  const exp = Math.floor(now / 1000) + MAX_AGE;
  return `${exp}.${await signature(exp)}`;
}

export async function verifySessionToken(token, now = Date.now()) {
  if (!isConfigured() || typeof token !== 'string') return false;
  const m = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!m) return false;
  const exp = Number(m[1]), nowS = Math.floor(now / 1000);
  if (exp <= nowS || exp > nowS + MAX_AGE + 60) return false;
  return sameBytes(m[2], await signature(exp));
}

export function readCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export async function isAuthorized(request) {
  return verifySessionToken(readCookie(request, COOKIE_NAME));
}

export function sessionCookie(token) {
  return `${COOKIE_NAME}=${token}; Path=/; Max-Age=${MAX_AGE}; HttpOnly; Secure; SameSite=Strict`;
}
export function clearedCookie() {
  return `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}

export const PRIVATE_HEADERS = {
  'Cache-Control': 'private, no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

// The login page. It contains nothing from the dev page.
export function loginResponse() {
  return new Response(LOGIN_HTML, {
    status: 401,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...PRIVATE_HEADERS },
  });
}

// Rejects cross-site form posts: the Origin header, when present, must match the host.
export function sameOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host') || '';
  try { return new URL(origin).host === host || new URL(origin).host === new URL(request.url).host; } catch (e) { return false; }
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));
