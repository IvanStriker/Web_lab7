import { inject, Injectable } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, EMPTY, filter, finalize, map, Observable, of, shareReplay, switchMap, tap, throwError } from 'rxjs';
import { ApiCache } from './api-cache';
import { AuthApi } from './auth.api';
import { AuthStore } from './auth.store';
import { toAppError } from './errors';
import { ProfileChanges, User } from './models';
import { NoticeStore } from './notice.store';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly api = inject(AuthApi);
  private readonly store = inject(AuthStore);
  private readonly notices = inject(NoticeStore);
  private readonly router = inject(Router);
  private readonly cache = inject(ApiCache);
  private refreshing: { token: string; response: Observable<string> } | null = null;

  login(username: string, password: string): Observable<User> {
    return this.api.login(username, password).pipe(
      tap((tokens) => {
        this.cache.clear();
        this.store.setTokens(tokens);
      }),
      switchMap(() => this.loadMe()),
    );
  }

  register(username: string, email: string, password: string): Observable<User> {
    return this.api.register(username, email, password).pipe(switchMap(() => this.login(username, password)));
  }

  loadMe(): Observable<User> {
    return this.api.loadMe().pipe(tap((user) => this.store.setUser(user)));
  }

  updateProfile(changes: ProfileChanges): Observable<User> {
    return this.api.updateProfile(changes).pipe(
      tap((tokens) => this.store.setTokens(tokens)),
      switchMap(() => this.loadMe()),
    );
  }

  setNotifications(enabled: boolean): Observable<User> {
    return this.api.setNotifications(enabled).pipe(tap((user) => {
      if (this.store.user()?.id === user.id) this.store.setUser(user);
    }));
  }

  deleteMe(): Observable<void> {
    return this.api.deleteMe();
  }

  accountDeleted(): void {
    this.clearSession();
    this.router.navigate(['/login']);
  }

  restoreSession(): Observable<unknown> {
    if (!this.store.hasTokens()) {
      return of(null);
    }
    return this.loadMe().pipe(
      catchError((error) => {
        const user = this.store.userFromToken();
        if (user && toAppError(error).status !== 401) {
          this.store.setUser(user);
          this.notices.error(toAppError(error).message);
        }
        return of(null);
      }),
    );
  }

  refresh(): Observable<string> {
    const refreshToken = this.store.refreshToken();
    if (!refreshToken) {
      return throwError(() => new Error('Нет refresh-токена'));
    }
    if (this.refreshing?.token !== refreshToken) {
      const current = () => this.store.refreshToken() === refreshToken;
      const response = this.api.refresh(refreshToken).pipe(
        catchError((error) => current() ? throwError(() => error) : EMPTY),
        filter(current),
        tap((tokens) => this.store.setTokens(tokens)),
        map((tokens) => tokens.accessToken),
        finalize(() => {
          if (this.refreshing?.response === response) this.refreshing = null;
        }),
        shareReplay(1),
      );
      this.refreshing = { token: refreshToken, response };
    }
    return this.refreshing.response;
  }

  logout(): Observable<unknown> {
    const refreshToken = this.store.refreshToken();
    this.clearSession();
    if (!refreshToken) {
      return of(null);
    }
    return this.api.logout(refreshToken).pipe(catchError(() => of(null)));
  }

  clearSession(): void {
    this.notices.clear();
    this.store.clear();
    this.cache.clear();
  }

  expireSession(message: string): void {
    const wasLoggedIn = this.store.hasTokens();
    this.clearSession();
    if (wasLoggedIn) {
      this.notices.error(message);
    }
    const returnUrl = this.router.url.startsWith('/login') ? null : this.router.url;
    this.router.navigate(['/login'], { queryParams: { returnUrl } });
  }
}
