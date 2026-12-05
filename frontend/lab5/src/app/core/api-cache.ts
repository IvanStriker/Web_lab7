import { HttpContext, HttpContextToken, HttpInterceptorFn, HttpResponse } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { of, tap } from 'rxjs';
import { injectIsBrowser } from './server-context';

export interface CacheOptions {
  ttl: number;
  refresh: boolean;
}

export const CACHE = new HttpContextToken<CacheOptions | null>(() => null);

export const LIST_TTL = 30_000;
export const ITEM_TTL = 60_000;

export function cacheContext(ttl: number, refresh = false): HttpContext {
  return new HttpContext().set(CACHE, { ttl, refresh });
}

interface Entry {
  response: HttpResponse<unknown>;
  savedAt: number;
}

const DEPENDENCIES: [prefix: string, invalidates: string[]][] = [
  ['/api/requests', ['/api/requests']],
  ['/api/users', ['/api/users', '/api/auth/me']],
  ['/api/auth/me', ['/api/auth/me', '/api/users']],
];

@Injectable({ providedIn: 'root' })
export class ApiCache {
  private readonly entries = new Map<string, Entry>();
  private generation = 0;
  hits = 0;
  misses = 0;

  get(key: string, ttl: number): HttpResponse<unknown> | null {
    const entry = this.entries.get(key);
    if (entry && Date.now() - entry.savedAt < ttl) {
      this.hits++;
      return entry.response;
    }
    this.entries.delete(key);
    this.misses++;
    return null;
  }

  trackResponse(key: string): (response: HttpResponse<unknown>) => void {
    const generation = this.generation;
    return (response) => {
      if (this.generation === generation) {
        this.entries.set(key, { response, savedAt: Date.now() });
      }
    };
  }

  invalidate(prefix: string): void {
    this.generation++;
    for (const key of this.entries.keys()) {
      if (key === prefix || key.startsWith(`${prefix}/`) || key.startsWith(`${prefix}?`)) {
        this.entries.delete(key);
      }
    }
  }

  invalidateAfterChange(url: string): void {
    for (const [prefix, targets] of DEPENDENCIES) {
      if (url === prefix || url.startsWith(`${prefix}/`)) {
        targets.forEach((target) => this.invalidate(target));
      }
    }
  }

  clear(): void {
    this.generation++;
    this.entries.clear();
  }
}

export const cacheInterceptor: HttpInterceptorFn = (request, next) => {
  const cache = inject(ApiCache);

  if (request.method !== 'GET') {
    return next(request).pipe(tap((event) => {
      if (event instanceof HttpResponse) cache.invalidateAfterChange(request.url);
    }));
  }

  const options = request.context.get(CACHE);
  if (!options || !injectIsBrowser()) {
    return next(request);
  }

  const key = request.urlWithParams;
  if (!options.refresh) {
    const hit = cache.get(key, options.ttl);
    if (hit) {
      return of(hit.clone());
    }
  }
  const save = cache.trackResponse(key);
  return next(request).pipe(
    tap((event) => {
      if (event instanceof HttpResponse) {
        save(event);
      }
    }),
  );
};
