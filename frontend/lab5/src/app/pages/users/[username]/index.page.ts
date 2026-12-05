import { Component, DestroyRef, inject, input } from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { RouteMeta } from '@analogjs/router';
import { Router, RouterLink } from '@angular/router';
import { tap } from 'rxjs';
import { ConfirmButton } from '../../../components/confirm-button/confirm-button';
import { Icon } from '../../../components/icon/icon';
import { DetailCard } from '../../../components/detail-card/detail-card';
import { Loader } from '../../../components/loader/loader';
import { AuthService } from '../../../core/auth.service';
import { AuthStore } from '../../../core/auth.store';
import { fullMessage } from '../../../core/errors';
import { User, USER_FIELDS } from '../../../core/models';
import { NoticeStore } from '../../../core/notice.store';
import { Action, LoadState, loadAndPoll } from '../../../core/rx';
import { errorStatus, ServerContext } from '../../../core/server-context';
import { UsersApi } from '../../../core/users.api';

export const routeMeta: RouteMeta = {
  title: (route) => `Пользователь ${route.paramMap.get('username')}`,
};

@Component({
  imports: [RouterLink, DetailCard, ConfirmButton, Icon, Loader],
  selector: 'app-user-detail',
  styleUrl: '../../../styles/detail.scss',
  templateUrl: './index.page.html',
})
export default class UserPage {
  readonly username = input.required<string>();

  private readonly api = inject(UsersApi);
  private readonly router = inject(Router);
  private readonly notices = inject(NoticeStore);
  private readonly server = inject(ServerContext);
  private readonly store = inject(AuthStore);
  private readonly auth = inject(AuthService);
  protected readonly fields = USER_FIELDS;

  protected readonly state = toSignal(
    toObservable(this.username).pipe(
      loadAndPoll((username, fresh) => this.api.findByUsername(username, fresh)),
      tap((state) => this.server.setStatus(errorStatus(state.error))),
    ),
    { initialValue: { loading: true, data: null, error: null } as LoadState<User> },
  );

  protected readonly deleteAction = new Action((user: User) => this.api.remove(user.id));

  constructor() {
    this.deleteAction.results$.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe((result) => {
      if (result.error) {
        this.notices.error(fullMessage(result.error));
        return;
      }
      if (this.username() === this.store.user()?.username) {
        this.auth.accountDeleted();
        return;
      }
      this.router.navigate(['/users']);
    });
  }
}
