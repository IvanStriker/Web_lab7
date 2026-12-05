import { DOCUMENT } from '@angular/common';
import { inject, Injectable } from '@angular/core';
import { injectIsBrowser, ServerContext } from './server-context';
import {
  clearedTokenCookies,
  FLASH_COOKIE,
  FlashMessage,
  parseCookies,
  parseFlash,
  serializeCookie,
  SessionTokens,
  tokenCookies,
} from './session';

@Injectable({ providedIn: 'root' })
export class TokenStorage {
  private readonly document = inject(DOCUMENT);
  private readonly server = inject(ServerContext);
  private readonly isBrowser = injectIsBrowser();

  read(name: string): string | null {
    const header = this.isBrowser ? this.document.cookie : this.server.cookieHeader();
    return parseCookies(header)[name] || null;
  }

  save(tokens: SessionTokens): void {
    this.write(tokenCookies(tokens, this.isSecure()));
  }

  clear(): void {
    this.write(clearedTokenCookies());
  }

  takeFlash(): FlashMessage[] {
    if (!this.isBrowser) {
      return [];
    }
    const value = this.read(FLASH_COOKIE);
    if (value) {
      this.write([serializeCookie(FLASH_COOKIE, '', { maxAge: 0 })]);
    }
    return parseFlash(value);
  }

  private write(cookies: string[]): void {
    if (this.isBrowser) {
      for (const cookie of cookies) {
        this.document.cookie = cookie;
      }
    } else {
      this.server.appendSetCookie(cookies);
    }
  }

  private isSecure(): boolean {
    return this.isBrowser && this.document.location?.protocol === 'https:';
  }
}
