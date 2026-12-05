import { defineEventHandler, getRequestURL, H3Event, sendRedirect, setResponseHeader } from 'h3';
import {
  ACCESS_COOKIE,
  clearedTokenCookies,
  flashCookie,
  isExpired,
  parseCookies,
  REFRESH_COOKIE,
  SessionTokens,
  tokenCookies,
  tokenRole,
} from '../../app/core/session';

const BACKEND_URL = (process.env['BACKEND_URL'] ?? 'http://localhost:8080').replace(/\/$/, '');

const PROTECTED = [/^\/student-journal\/?$/, /^\/students(\/|$)/, /^\/users(\/|$)/, /^\/profile\/?$/];
const ADMIN_ONLY = [/^\/users(\/|$)/, /^\/students\/new\/?$/, /^\/students\/[^/]+\/edit\/?$/];
const GUEST_ONLY = [/^\/login\/?$/, /^\/register\/?$/];

function isPageRequest(event: H3Event, path: string): boolean {
  if (event.method !== 'GET') {
    return false;
  }
  if (/^\/(api|ssr|_analog|_nitro|@|src\/|node_modules\/|__)/.test(path)) {
    return false;
  }
  return !/\.[a-z0-9]+$/i.test(path);
}

type RefreshResult = { tokens: SessionTokens } | 'rejected' | 'unavailable';

async function refreshTokens(refreshToken: string): Promise<RefreshResult> {
  try {
    const response = await fetch(`${BACKEND_URL}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok) {
      return { tokens: (await response.json()) as SessionTokens };
    }
    return response.status >= 500 ? 'unavailable' : 'rejected';
  } catch {
    return 'unavailable';
  }
}

function replaceRequestCookies(event: H3Event, changes: Record<string, string | null>): void {
  const cookies = parseCookies(event.node.req.headers.cookie);
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) {
      delete cookies[name];
    } else {
      cookies[name] = value;
    }
  }
  event.node.req.headers.cookie = Object.entries(cookies)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join('; ');
}

function appendSetCookie(event: H3Event, cookies: string[]): void {
  const current = event.node.res.getHeader('set-cookie');
  const list = current === undefined ? [] : Array.isArray(current) ? current : [String(current)];
  event.node.res.setHeader('set-cookie', [...list, ...cookies]);
}

function isSecure(event: H3Event): boolean {
  return event.node.req.headers['x-forwarded-proto'] === 'https';
}

async function redirect(event: H3Event, location: string): Promise<string> {
  await sendRedirect(event, location, 302);
  return 'redirect';
}

export default defineEventHandler(async (event) => {
  const url = getRequestURL(event);
  const path = url.pathname;
  if (!isPageRequest(event, path)) {
    return;
  }

  setResponseHeader(event, 'cache-control', 'private, no-store');

  const cookies = parseCookies(event.node.req.headers.cookie);
  let access: string | null = cookies[ACCESS_COOKIE] || null;
  let refresh: string | null = cookies[REFRESH_COOKIE] || null;

  if (refresh && isExpired(refresh)) {
    appendSetCookie(event, clearedTokenCookies());
    replaceRequestCookies(event, { [ACCESS_COOKIE]: null, [REFRESH_COOKIE]: null });
    access = refresh = null;
  } else if (refresh && isExpired(access)) {
    const result = await refreshTokens(refresh);
    if (result === 'rejected') {
      appendSetCookie(event, [
        ...clearedTokenCookies(),
        flashCookie([{ text: 'Сессия истекла, войдите снова', error: true }]),
      ]);
      replaceRequestCookies(event, { [ACCESS_COOKIE]: null, [REFRESH_COOKIE]: null });
      access = refresh = null;
    } else if (result !== 'unavailable') {
      appendSetCookie(event, tokenCookies(result.tokens, isSecure(event)));
      replaceRequestCookies(event, {
        [ACCESS_COOKIE]: result.tokens.accessToken,
        [REFRESH_COOKIE]: result.tokens.refreshToken,
      });
      access = result.tokens.accessToken;
      refresh = result.tokens.refreshToken;
    }
  }

  const loggedIn = refresh !== null;
  const returnUrl = path + url.search;

  if (!loggedIn && PROTECTED.some((pattern) => pattern.test(path))) {
    return redirect(event, `/login?returnUrl=${encodeURIComponent(returnUrl)}`);
  }
  if (loggedIn && tokenRole(access) !== 'ADMIN' && ADMIN_ONLY.some((pattern) => pattern.test(path))) {
    appendSetCookie(event, [
      flashCookie([{ text: 'Недостаточно прав: страница доступна только администратору', error: true }]),
    ]);
    return redirect(event, '/students');
  }
  if (loggedIn && GUEST_ONLY.some((pattern) => pattern.test(path))) {
    return redirect(event, '/profile');
  }
  return;
});
