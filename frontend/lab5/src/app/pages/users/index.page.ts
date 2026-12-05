import { CatalogList } from '../../components/catalog-list/catalog-list';
import { Component, DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouteMeta } from '@analogjs/router';
import { RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { ConfirmButton } from '../../components/confirm-button/confirm-button';
import { Icon } from '../../components/icon/icon';
import { AuthService } from '../../core/auth.service';
import { AuthStore } from '../../core/auth.store';
import { fullMessage } from '../../core/errors';
import { ListState } from '../../core/list-state';
import { User, USER_FIELDS, USER_FILTERS } from '../../core/models';
import { NoticeStore } from '../../core/notice.store';
import { Action } from '../../core/rx';
import { UsersApi } from '../../core/users.api';

export const routeMeta: RouteMeta = {
  title: 'Пользователи',
};

@Component({
  imports: [RouterLink, CatalogList, ConfirmButton, Icon],
  selector: 'app-users',
  templateUrl: './index.page.html',
})
export default class UsersPage {
  private readonly api = inject(UsersApi);
  private readonly notices = inject(NoticeStore);
  private readonly auth = inject(AuthService);
  protected readonly store = inject(AuthStore);

  protected readonly columns = USER_FIELDS;
  protected readonly filterFields = USER_FILTERS;

  protected readonly list = new ListState<User>({
    filterKeys: USER_FIELDS.map((field) => field.key),
    sortKeys: USER_FIELDS.map((field) => field.key),
    defaultSort: 'username',
    load: (query, fresh) => this.api.list(query, fresh),
  });

  protected readonly deleteAction = new Action((user: User) => this.api.remove(user.id).pipe(map(() => user)));

  constructor() {
    this.deleteAction.results$.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe((result) => {
      if (result.error) {
        this.notices.error(fullMessage(result.error));
      } else if (result.data?.username === this.store.user()?.username) {
        this.auth.accountDeleted();
        return;
      }
      this.list.reload();
    });
  }

  protected asUser(row: object): User {
    return row as User;
  }
}
