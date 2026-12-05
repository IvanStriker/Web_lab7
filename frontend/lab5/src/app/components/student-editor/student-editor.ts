import { Component, computed, DestroyRef, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { of, tap } from 'rxjs';
import { Loader } from '../loader/loader';
import { StudentForm } from '../student-form/student-form';
import { Student, StudentChanges } from '../../core/models';
import { Action, LoadState, loadWith } from '../../core/rx';
import { errorStatus, ServerContext } from '../../core/server-context';
import { StudentsApi } from '../../core/students.api';

@Component({
  imports: [RouterLink, StudentForm, Loader],
  selector: 'app-student-editor',
  styleUrl: './student-editor.scss',
  templateUrl: './student-editor.html',
})
export class StudentEditor {
  readonly id = input<string>();

  private readonly api = inject(StudentsApi);
  private readonly router = inject(Router);
  private readonly server = inject(ServerContext);

  protected readonly isNew = computed(() => !this.id());
  protected readonly formError = signal('');
  protected readonly fieldErrors = signal<Record<string, string>>({});

  protected readonly state = toSignal(
    toObservable(this.id).pipe(
      loadWith((id) => (id ? this.api.getByParam(id, true) : of(null))),
      tap((state) => this.server.setStatus(errorStatus(state.error))),
    ),
    { initialValue: { loading: true, data: null, error: null } as LoadState<Student | null> },
  );

  protected readonly saveAction = new Action((student: StudentChanges) => {
    const id = this.id();
    return id ? this.api.replace(Number(id), student) : this.api.create(student);
  });

  constructor() {
    this.saveAction.results$.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe((result) => {
      if (result.error) {
        this.formError.set(result.error.message);
        this.fieldErrors.set(result.error.details);
        return;
      }
      const student = result.data as Student;
      this.router.navigate(['/students', student.id]);
    });
  }

  save(student: StudentChanges): void {
    this.formError.set('');
    this.fieldErrors.set({});
    this.saveAction.run(student);
  }

  back(): void {
    const id = this.id();
    this.router.navigate(id ? ['/students', id] : ['/students']);
  }
}
