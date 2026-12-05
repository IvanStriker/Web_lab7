import { DOCUMENT } from '@angular/common';
import { FetchBackend, HttpBackend, HttpEvent, HttpRequest } from '@angular/common/http';
import { ApplicationConfig, inject, Injectable, mergeApplicationConfig } from '@angular/core';
import { BEFORE_APP_SERIALIZED, provideServerRendering } from '@angular/platform-server';
import { Router } from '@angular/router';
import { injectRequest, injectResponse } from '@analogjs/router/tokens';
import { Observable } from 'rxjs';
import { appConfig } from './app.config';

const BACKEND_URL = (process.env['BACKEND_URL'] ?? 'http://localhost:8080').replace(/\/$/, '');
const JOURNAL_PROXY_URL = (process.env['JOURNAL_PROXY_URL'] ?? 'http://localhost:8000').replace(/\/$/, '');

@Injectable()
class BackendFetch extends FetchBackend {
  private readonly pageOrigin = inject(DOCUMENT).location.origin;

  override handle(request: HttpRequest<unknown>): Observable<HttpEvent<unknown>> {
    const url = new URL(request.url, this.pageOrigin);
    if (url.origin === this.pageOrigin) {
      if (url.pathname === '/live/history/page') {
        request = request.clone({ url: `${BACKEND_URL}/api/journal-support/history/page${url.search}` });
      } else if (url.pathname.startsWith('/api/')) {
        request = request.clone({ url: `${BACKEND_URL}${url.pathname}${url.search}` });
      } else if (url.pathname === '/transfers/tg/json_files') {
        request = request.clone({ url: `${JOURNAL_PROXY_URL}${url.pathname}${url.search}` });
      }
    }
    return super.handle(request);
  }
}

function redirectOnServerNavigation(): () => void {
  const router = inject(Router);
  const request = injectRequest();
  const response = injectResponse();
  return () => {
    if (!request || !response || response.headersSent) {
      return;
    }
    const requested = router.serializeUrl(router.parseUrl(request.originalUrl ?? request.url ?? '/'));
    const actual = router.url;
    if (actual !== requested) {
      response.statusCode = 302;
      response.setHeader('location', actual);
    }
  };
}

const serverConfig: ApplicationConfig = {
  providers: [
    provideServerRendering(),
    BackendFetch,
    { provide: HttpBackend, useExisting: BackendFetch },
    { provide: BEFORE_APP_SERIALIZED, multi: true, useFactory: redirectOnServerNavigation },
  ],
};

export const config = mergeApplicationConfig(appConfig, serverConfig);
