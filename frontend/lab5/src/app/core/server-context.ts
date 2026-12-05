import { isPlatformBrowser } from '@angular/common';
import { inject, Injectable, PLATFORM_ID } from '@angular/core';
import { injectRequest, injectResponse } from '@analogjs/router/tokens';
import { AppError } from './models';

export function injectIsBrowser(): boolean {
  return isPlatformBrowser(inject(PLATFORM_ID));
}

export function errorStatus(error: AppError | null): number {
  if (!error) {
    return 200;
  }
  if (error.status === 404 || error.status === 403) {
    return error.status;
  }
  if (error.status === 0) {
    return 503;
  }
  return error.status >= 500 ? 502 : 200;
}

@Injectable({ providedIn: 'root' })
export class ServerContext {
  readonly request = injectRequest();
  private readonly response = injectResponse();

  cookieHeader(): string {
    const header = this.request?.headers.cookie;
    return Array.isArray(header) ? header.join('; ') : (header ?? '');
  }

  setStatus(status: number): void {
    const response = this.response;
    if (response && !response.headersSent && response.statusCode < 300) {
      response.statusCode = status;
    }
  }

  appendSetCookie(cookies: string[]): void {
    const response = this.response;
    if (!response || response.headersSent) {
      return;
    }
    const current = response.getHeader('set-cookie');
    const list = current === undefined ? [] : Array.isArray(current) ? current : [String(current)];
    response.setHeader('set-cookie', [...list, ...cookies]);
  }
}
