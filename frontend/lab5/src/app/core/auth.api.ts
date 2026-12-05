import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { ProfileChanges, TokenResponse, User } from './models';

@Injectable({ providedIn: 'root' })
export class AuthApi {
  private readonly http = inject(HttpClient);
  private readonly url = '/api/auth';

  login(username: string, password: string): Observable<TokenResponse> {
    return this.http.post<TokenResponse>(`${this.url}/login`, { username, password });
  }

  register(username: string, email: string, password: string): Observable<User> {
    return this.http.post<User>(`${this.url}/register`, { username, email, password });
  }

  loadMe(): Observable<User> {
    return this.http.get<User>(`${this.url}/me`);
  }

  updateProfile(changes: ProfileChanges): Observable<TokenResponse> {
    return this.http.patch<TokenResponse>(`${this.url}/me`, changes);
  }

  setNotifications(enabled: boolean): Observable<User> {
    return this.http.put<User>(`${this.url}/me/notifications`, { enabled });
  }

  deleteMe(): Observable<void> {
    return this.http.delete<void>(`${this.url}/me`);
  }

  refresh(refreshToken: string): Observable<TokenResponse> {
    return this.http.post<TokenResponse>(`${this.url}/refresh`, { refreshToken });
  }

  logout(refreshToken: string): Observable<unknown> {
    return this.http.post(`${this.url}/logout`, { refreshToken });
  }
}
