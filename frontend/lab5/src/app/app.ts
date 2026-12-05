import { Component, inject } from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { NavigationCancel, NavigationEnd, NavigationError, NavigationStart, Router, RouterOutlet } from '@angular/router';
import { catchError, EMPTY, exhaustMap, filter, map, switchMap } from 'rxjs';
import { Navbar } from './components/navbar/navbar';
import { Notice } from './components/notice/notice';
import { RagChat } from './components/rag-chat/rag-chat';
import { Stars } from './components/stars/stars';
import { AuthService } from './core/auth.service';
import { AuthStore } from './core/auth.store';
import { NoticeStore } from './core/notice.store';
import { poll } from './core/rx';
import { injectIsBrowser } from './core/server-context';
import { TokenStorage } from './core/token-storage';
import { StudentLive } from './core/student-live';

@Component({
  imports: [RouterOutlet, Navbar, Stars, Notice, RagChat],
  selector: 'app-root',
  styleUrl: './app.scss',
  templateUrl: './app.html',
})
export class App {
  private readonly auth = inject(AuthService);
  private readonly store = inject(AuthStore);
  protected readonly loggedIn = this.store.isLoggedIn;

  protected readonly navigating = toSignal(
    inject(Router).events.pipe(
      filter(
        (event) =>
          event instanceof NavigationStart ||
          event instanceof NavigationEnd ||
          event instanceof NavigationCancel ||
          event instanceof NavigationError,
      ),
      map((event) => event instanceof NavigationStart && event.id > 1),
    ),
    { initialValue: false },
  );

  constructor() {
    inject(StudentLive);
    if (injectIsBrowser()) {
      inject(NoticeStore).showAll(inject(TokenStorage).takeFlash());
    }

    const ticks$ = poll();
    toObservable(this.store.isLoggedIn)
      .pipe(
        switchMap((loggedIn) => (loggedIn ? ticks$ : EMPTY)),
        exhaustMap(() => this.auth.loadMe().pipe(catchError(() => EMPTY))),
        takeUntilDestroyed(),
      )
      .subscribe();
  }
}
