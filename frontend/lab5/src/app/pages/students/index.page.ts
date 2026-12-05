import { CatalogList } from '../../components/catalog-list/catalog-list';
import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouteMeta } from '@analogjs/router';
import { RouterLink } from '@angular/router';
import { ConfirmButton } from '../../components/confirm-button/confirm-button';
import { Icon } from '../../components/icon/icon';
import { AuthStore } from '../../core/auth.store';
import { fullMessage } from '../../core/errors';
import { ListState } from '../../core/list-state';
import { STUDENT_FIELDS, STUDENT_FILTERS, Student } from '../../core/models';
import { NoticeStore } from '../../core/notice.store';
import { Action } from '../../core/rx';
import { StudentsApi } from '../../core/students.api';

export const routeMeta: RouteMeta = {
  title: 'Студенты',
};

@Component({
  imports: [RouterLink, CatalogList, ConfirmButton, Icon],
  selector: 'app-students',
  templateUrl: './index.page.html',
})
export default class StudentsPage {
  private readonly api = inject(StudentsApi);
  private readonly notices = inject(NoticeStore);
  protected readonly store = inject(AuthStore);

  protected readonly filterFields = STUDENT_FILTERS;
  protected readonly showExtra = signal(false);

  protected readonly columns = computed(() =>
    this.showExtra() ? STUDENT_FIELDS : STUDENT_FIELDS.filter((field) => ['id', 'name', 'group'].includes(field.key)),
  );

  protected readonly list = new ListState<Student>({
    filterKeys: STUDENT_FIELDS.map((field) => field.key),
    sortKeys: STUDENT_FIELDS.map((field) => field.key),
    defaultSort: 'id',
    load: (query, fresh) => this.api.list(query, fresh),
  });

  protected readonly deleteAction = new Action((student: Student) => this.api.remove(student.id));

  constructor() {
    this.deleteAction.results$.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe((result) => {
      if (result.error) {
        this.notices.error(fullMessage(result.error));
      }
      this.list.reload();
    });
  }

  protected prefetch(student: Student): void {
    this.api.get(student.id).subscribe({ error: () => undefined });
  }

  protected asStudent(row: object): Student {
    return row as Student;
  }
}
