import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable, throwError } from 'rxjs';
import { cacheContext, ITEM_TTL, LIST_TTL } from './api-cache';
import { listParams } from './list-params';
import { ListQuery, Page, Student, StudentChanges } from './models';

@Injectable({ providedIn: 'root' })
export class StudentsApi {
  private readonly http = inject(HttpClient);
  private readonly url = '/api/requests';

  list(query: ListQuery, fresh = false): Observable<Page<Student>> {
    return this.http.get<Page<Student>>(this.url, { params: listParams(query), context: cacheContext(LIST_TTL, fresh) });
  }

  get(id: number, fresh = false): Observable<Student> {
    return this.http.get<Student>(`${this.url}/${id}`, { context: cacheContext(ITEM_TTL, fresh) });
  }

  getByParam(id: string, fresh = false): Observable<Student> {
    const number = Number(id);
    if (!Number.isInteger(number) || number <= 0) {
      return throwError(
        () => new HttpErrorResponse({ status: 404, error: { error: `Некорректный номер ИСУ: ${id}` } }),
      );
    }
    return this.get(number, fresh);
  }

  create(student: StudentChanges): Observable<Student> {
    return this.http.post<Student>(this.url, student);
  }

  replace(id: number, student: StudentChanges): Observable<Student> {
    return this.http.put<Student>(`${this.url}/${id}`, student);
  }

  remove(id: number): Observable<void> {
    return this.http.delete<void>(`${this.url}/${id}`);
  }
}
