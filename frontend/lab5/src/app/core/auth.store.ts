import { computed, inject, Injectable, signal } from '@angular/core';
import { Role, TokenResponse, User } from './models';
import { ACCESS_COOKIE, REFRESH_COOKIE, tokenPayload } from './session';
import { TokenStorage } from './token-storage';

@Injectable({ providedIn: 'root' })
export class AuthStore {
  private readonly storage = inject(TokenStorage);

  readonly user = signal<User | null>(null);
  readonly accessToken = signal<string | null>(this.storage.read(ACCESS_COOKIE));
  readonly refreshToken = signal<string | null>(this.storage.read(REFRESH_COOKIE));

  readonly isLoggedIn = computed(() => this.user() !== null);
  readonly isAdmin = computed(() => this.user()?.role === 'ADMIN');
  readonly hasTokens = computed(() => this.refreshToken() !== null);

  setTokens(tokens: TokenResponse): void {
    this.storage.save(tokens);
    this.accessToken.set(tokens.accessToken);
    this.refreshToken.set(tokens.refreshToken);
  }

  setUser(user: User): void {
    this.user.set(user);
  }

  userFromToken(): User | null {
    const payload = tokenPayload(this.accessToken());
    if (!payload) {
      return null;
    }
    return { id: Number(payload['uid']), username: String(payload['sub']), email: '', role: payload['role'] as Role };
  }

  clear(): void {
    this.storage.clear();
    this.accessToken.set(null);
    this.refreshToken.set(null);
    this.user.set(null);
  }
}
