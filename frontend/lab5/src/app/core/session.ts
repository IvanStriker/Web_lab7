export const ACCESS_COOKIE = 'students_access';
export const REFRESH_COOKIE = 'students_refresh';
export const FLASH_COOKIE = 'students_flash';

export interface FlashMessage {
  text: string;
  error: boolean;
}

export function parseFlash(value: string | null | undefined): FlashMessage[] {
  if (!value) {
    return [];
  }
  try {
    const list = JSON.parse(value);
    return Array.isArray(list) ? list.filter((item) => typeof item?.text === 'string') : [];
  } catch {
    return [];
  }
}

export function flashCookie(messages: FlashMessage[]): string {
  return serializeCookie(FLASH_COOKIE, JSON.stringify(messages), { maxAge: 60 });
}

const EXPIRY_SKEW_SECONDS = 20;

export function tokenPayload(token: string | null | undefined): Record<string, unknown> | null {
  if (!token) {
    return null;
  }
  try {
    const base64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

export function secondsLeft(token: string | null | undefined): number {
  const exp = Number(tokenPayload(token)?.['exp']);
  if (!Number.isFinite(exp)) {
    return 0;
  }
  return Math.max(0, Math.floor(exp - Date.now() / 1000));
}

export function isExpired(token: string | null | undefined): boolean {
  return secondsLeft(token) <= EXPIRY_SKEW_SECONDS;
}

export function tokenRole(token: string | null | undefined): string | null {
  const role = tokenPayload(token)?.['role'];
  return typeof role === 'string' ? role : null;
}

export function parseCookies(header: string | null | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) {
      continue;
    }
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    try {
      result[name] = decodeURIComponent(value);
    } catch {
      result[name] = value;
    }
  }
  return result;
}

export interface CookieOptions {
  maxAge: number;
  secure?: boolean;
}

export function serializeCookie(name: string, value: string, options: CookieOptions): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', `Max-Age=${options.maxAge}`, 'SameSite=Lax'];
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
}

export function tokenCookies(tokens: SessionTokens, secure = false): string[] {
  const maxAge = secondsLeft(tokens.refreshToken);
  return [
    serializeCookie(ACCESS_COOKIE, tokens.accessToken, { maxAge, secure }),
    serializeCookie(REFRESH_COOKIE, tokens.refreshToken, { maxAge, secure }),
  ];
}

export function clearedTokenCookies(): string[] {
  return [serializeCookie(ACCESS_COOKIE, '', { maxAge: 0 }), serializeCookie(REFRESH_COOKIE, '', { maxAge: 0 })];
}
