import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Component, DestroyRef, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom } from 'rxjs';
import { ApiCache } from '../../core/api-cache';
import { AuthStore } from '../../core/auth.store';
import { downloadFile, transferId } from '../../core/file-transfer';
import { type CsvEntity, StudentLive } from '../../core/student-live';

interface ImportResult { saved: number; unchanged: number }

@Component({
  selector: 'app-csv-transfer',
  templateUrl: './csv-transfer.html',
  styleUrl: './csv-transfer.scss',
})
export class CsvTransfer {
  private readonly destroy = inject(DestroyRef);
  private readonly http = inject(HttpClient);
  private readonly cache = inject(ApiCache);
  protected readonly canImport = inject(AuthStore).isAdmin;
  readonly entity = input.required<CsvEntity>();
  protected readonly allowEditing = signal(false);
  protected readonly selected = signal<File | null>(null);
  readonly imported = output<void>();
  protected readonly busy = signal(false);
  protected readonly downloading = signal(false);
  protected readonly downloadPercent = signal<number | null>(null);
  protected readonly downloadError = signal('');
  protected readonly uploadPercent = signal<number | null>(null);
  protected readonly transferError = signal('');
  protected readonly result = signal<ImportResult | null>(null);

  private uploadId?: string;
  private downloadId?: string;

  constructor() {
    inject(StudentLive).csvProgress.pipe(takeUntilDestroyed()).subscribe(({ id, percent }) => {
      if (id === this.uploadId) this.uploadPercent.set(percent);
      if (id === this.downloadId) this.downloadPercent.set(percent);
    });
  }

  protected choose(event: Event): void {
    this.selected.set((event.target as HTMLInputElement).files?.item(0) ?? null);
  }

  protected async start(file: File): Promise<void> {
    if (!this.canImport() || this.busy()) return;
    this.busy.set(true);
    this.uploadPercent.set(null);
    this.transferError.set('');
    this.result.set(null);
    try {
      this.uploadId = transferId();
      const response = await firstValueFrom(this.http.post<ImportResult>('/transfers/journal/csv_file', file, {
        headers: { 'X-Transfer-Id': this.uploadId },
        params: new HttpParams().set('entity', this.entity()).set('allowEditing', this.allowEditing()),
      }).pipe(takeUntilDestroyed(this.destroy)));
      this.result.set(response);
      this.cache.invalidateAfterChange(this.entity() === 'users' ? '/api/users' : '/api/requests');
      this.imported.emit();
    } catch (error) {
      this.transferError.set(this.message(error));
    } finally {
      this.uploadId = undefined;
      this.busy.set(false);
    }
  }

  protected async download(): Promise<void> {
    if (this.downloading()) return;
    this.downloading.set(true);
    this.downloadPercent.set(null);
    this.downloadError.set('');
    try {
      this.downloadId = transferId();
      const blob = await firstValueFrom(this.http.get('/transfers/journal/csv_file', {
        headers: { 'X-Transfer-Id': this.downloadId },
        responseType: 'blob',
        params: { entity: this.entity() },
      }).pipe(takeUntilDestroyed(this.destroy)));
      downloadFile(blob, this.entity() + '.csv');
    } catch (error) {
      this.downloadError.set(error instanceof HttpErrorResponse && error.status === 429
        ? 'Слишком много одновременных выгрузок. Попробуйте чуть позже.'
        : 'Не удалось скачать CSV. Запустите скачивание заново.');
    } finally {
      this.downloadId = undefined;
      this.downloading.set(false);
    }
  }

  private message(error: unknown): string {
    if (error instanceof HttpErrorResponse && [0, 502, 504].includes(error.status)) {
      return 'Результат импорта неизвестен. Проверьте данные и журнал перед повторной загрузкой.';
    }
    return error instanceof HttpErrorResponse
      ? error.error?.message ?? 'Ошибка HTTP ' + error.status
      : 'Не удалось выполнить запрос';
  }
}
