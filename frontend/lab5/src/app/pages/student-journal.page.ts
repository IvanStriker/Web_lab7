import { formatDate } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, effect, inject, LOCALE_ID } from '@angular/core';
import { RouteMeta } from '@analogjs/router';
import { map } from 'rxjs';
import { CatalogList } from '../components/catalog-list/catalog-list';
import { AuthStore } from '../core/auth.store';
import { adminGuard } from '../core/guards';
import { listParams } from '../core/list-params';
import { ListState } from '../core/list-state';
import { Column, FilterField, Page } from '../core/models';
import { injectIsBrowser } from '../core/server-context';
import { auditActions, auditEntities, AuditEvent, StudentLive } from '../core/student-live';

export const routeMeta: RouteMeta = { title: 'Журнал действий', canActivate: [adminGuard] };

interface JournalRow {
  id: number;
  at: string;
  action: string;
  subject: number | string | null;
  entity: string;
  actor: string;
}

@Component({
  imports: [CatalogList],
  templateUrl: './student-journal.html',
  styleUrl: './student-journal.scss',
})
export default class StudentJournalPage {
  private readonly http = inject(HttpClient);
  private readonly locale = inject(LOCALE_ID);
  protected readonly auth = inject(AuthStore);
  protected readonly live = inject(StudentLive);
  protected readonly columns: Column[] = [
    { key: 'at', title: 'Время' },
    { key: 'action', title: 'Действие' },
    { key: 'entity', title: 'Объект' },
    { key: 'subject', title: 'ID, логин, объём или ключ' },
    { key: 'actor', title: 'Автор' },
  ];
  protected readonly fields: FilterField[] = [
    { key: 'action', title: 'Действие', type: 'checkboxes', options: Object.values(auditActions) },
    { key: 'entity', title: 'Объект', type: 'checkboxes', options: Object.values(auditEntities) },
    { key: 'subject', title: 'ID, логин, объём или ключ', type: 'list', placeholder: '501492, ivan_petrov' },
    { key: 'actor', title: 'Автор', type: 'list', placeholder: 'admin, ivan_petrov' },
  ];
  protected readonly list = new ListState<JournalRow>({
    filterKeys: this.fields.map(field => field.key),
    sortKeys: this.columns.map(column => column.key),
    defaultSort: '-at',
    load: query => this.http.get<Page<AuditEvent>>('/api/journal-support/history/page', { params: listParams(query) }).pipe(
      map(page => ({
        ...page,
        items: page.items.map(row => ({
          id: row.sequence,
          at: formatDate(row.at, 'dd.MM.yyyy HH:mm:ss', this.locale),
          action: auditActions[row.action],
          entity: auditEntities[row.entity],
          subject: row.action === 'imported'
            ? `${row.batchCount} записей`
            : row.telegramKey ?? (row.entity === 'user' ? row.userLogin ?? 'Логин не записан' : row.subjectId ?? null),
          actor: row.actor,
        })),
      })),
    ),
  });

  constructor() {
    if (!injectIsBrowser()) return;
    effect(() => {
      if (this.live.changes() > 0) this.list.reload();
    });
  }
}
