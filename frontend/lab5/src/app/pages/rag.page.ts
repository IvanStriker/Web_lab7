import { formatDate } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, DestroyRef, effect, inject, LOCALE_ID, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouteMeta } from '@analogjs/router';
import { firstValueFrom, map } from 'rxjs';
import { CatalogList } from '../components/catalog-list/catalog-list';
import { ConfirmButton } from '../components/confirm-button/confirm-button';
import { Icon } from '../components/icon/icon';
import { toPublicAppError } from '../core/errors';
import { downloadFile, transferId } from '../core/file-transfer';
import { adminGuard } from '../core/guards';
import { listParams } from '../core/list-params';
import { ListState } from '../core/list-state';
import { Column, FilterField, Page } from '../core/models';
import { StudentLive, TelegramIndexingStatus } from '../core/student-live';

export const routeMeta: RouteMeta = { title: 'RAG', canActivate: [adminGuard] };

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const FILE_LIMIT_MESSAGE = 'Файл слишком большой. Максимальный размер — 20 МиБ';
const UPLOAD_ERRORS: Partial<Record<number, string>> = {
  400: 'Проверьте, что файл содержит корректный JSON в кодировке UTF-8',
  413: 'Сервер отклонил файл из-за ограничения размера',
  422: 'Выберите JSON-выгрузку Telegram с массивом сообщений',
};

interface TelegramFile {
  key: string;
  uploadedAt: string;
  uploadedBy: string | null;
  indexing?: TelegramIndexingStatus | null;
}

interface TelegramFileRow extends TelegramFile {
  id: string;
  indexingReadAt: number;
}

@Component({
  imports: [CatalogList, ConfirmButton, Icon],
  templateUrl: './rag.html',
  styleUrls: ['../components/csv-transfer/csv-transfer.scss', './rag.scss'],
})
export default class RagPage {
  private readonly http = inject(HttpClient);
  private readonly destroy = inject(DestroyRef);
  private readonly locale = inject(LOCALE_ID);
  private uploadId?: string;
  private selectedTransferId?: string;
  private indexingRevision = 0;
  private readonly indexingUpdates = signal(new Map<string, { revision: number; status: TelegramIndexingStatus }>());

  protected readonly columns: Column[] = [
    { key: 'key', title: 'Ключ JSON' },
    { key: 'uploadedAt', title: 'Время загрузки' },
    { key: 'uploadedBy', title: 'Администратор' },
    { key: 'progress', title: 'Индексация', sortable: false },
  ];
  protected readonly fields: FilterField[] = [
    { key: 'uploadedBy', title: 'Администратор', type: 'list', placeholder: 'admin, ivan_petrov' },
  ];
  protected readonly list = new ListState<TelegramFileRow>({
    filterKeys: this.fields.map(field => field.key),
    sortKeys: this.columns.filter(column => column.sortable !== false).map(column => column.key),
    defaultSort: '-uploadedAt',
    mapError: error => {
      const failure = toPublicAppError(error);
      return {
        ...failure,
        message: failure.status === 400
          ? 'Проверьте параметры поиска или сбросьте фильтры'
          : `Не удалось загрузить список выгрузок. ${failure.message}`,
      };
    },
    load: query => {
      const indexingReadAt = this.indexingRevision;
      return this.http.get<Page<TelegramFile>>('/transfers/tg/json_files', {
        params: listParams(query)
          .set('sort', query.sort.replace(/^-/, ''))
          .set('direction', query.sort.startsWith('-') ? 'desc' : 'asc'),
      }).pipe(map(page => ({
        ...page,
        items: page.items.map(file => ({
          ...file,
          id: file.key,
          indexingReadAt,
          uploadedAt: formatDate(file.uploadedAt, 'dd.MM.yyyy HH:mm:ss', this.locale),
          uploadedBy: file.uploadedBy ?? '—',
        })),
      })));
    },
  });
  protected readonly file = signal<File | null>(null);
  protected readonly uploading = signal(false);
  protected readonly downloading = signal(new Set<string>());
  protected readonly deleting = signal(new Set<string>());
  protected readonly uploadPercent = signal<number | null>(null);
  protected readonly uploadError = signal('');
  protected readonly downloadError = signal('');
  protected readonly deleteError = signal('');
  protected readonly uploadedKey = signal('');

  constructor() {
    const live = inject(StudentLive);
    live.telegramProgress.pipe(takeUntilDestroyed()).subscribe(({ id, percent }) => {
      if (id === this.uploadId) this.uploadPercent.set(percent);
    });
    live.telegramIndexing.pipe(takeUntilDestroyed()).subscribe(status => {
      const revision = ++this.indexingRevision;
      this.indexingUpdates.update(previous => {
        const next = new Map(previous);
        next.delete(status.key);
        next.set(status.key, { revision, status });
        if (next.size > 500) next.delete(next.keys().next().value!);
        return next;
      });
    });
    effect(() => {
      if (live.telegramFileChanges() > 0) this.list.reload();
    });
  }

  protected indexingFor(row: TelegramFileRow): TelegramIndexingStatus | null | undefined {
    const update = this.indexingUpdates().get(row.key);
    if (row.indexing?.state === 'completed') return row.indexing;
    if (update && (row.indexing === undefined || update.revision > row.indexingReadAt)) return update.status;
    return row.indexing;
  }

  protected selectFile(input: HTMLInputElement): void {
    const file = input.files?.item(0) ?? null;
    this.selectedTransferId = undefined;
    this.uploadedKey.set('');
    this.uploadError.set('');
    if (file && file.size > MAX_FILE_BYTES) {
      input.value = '';
      this.file.set(null);
      this.uploadError.set(FILE_LIMIT_MESSAGE);
      return;
    }
    this.file.set(file);
  }

  protected async upload(input: HTMLInputElement): Promise<void> {
    const file = this.file();
    if (!file || this.uploading()) return;
    this.uploading.set(true);
    this.uploadError.set('');
    this.uploadedKey.set('');
    this.uploadPercent.set(null);
    try {
      this.uploadId = this.selectedTransferId ??= transferId();
      const result = await firstValueFrom(this.http.post<{ key: string }>('/transfers/tg/json_file', file, {
        headers: { 'Content-Type': 'application/json', 'X-Transfer-Id': this.uploadId },
      }).pipe(takeUntilDestroyed(this.destroy)));
      this.uploadedKey.set(result.key);
      this.file.set(null);
      this.selectedTransferId = undefined;
      input.value = '';
      this.list.reload();
    } catch (error) {
      const failure = toPublicAppError(error);
      this.uploadError.set(UPLOAD_ERRORS[failure.status] ?? `Не удалось загрузить JSON. ${failure.message}`);
    } finally {
      this.uploadId = undefined;
      this.uploading.set(false);
    }
  }

  protected async download(key: string): Promise<void> {
    if (this.downloading().has(key)) return;
    this.downloading.update(keys => new Set(keys).add(key));
    this.downloadError.set('');
    try {
      const blob = await firstValueFrom(this.http.get('/transfers/tg/json_file', {
        params: { key }, responseType: 'blob',
      }).pipe(takeUntilDestroyed(this.destroy)));
      downloadFile(blob, key);
    } catch (error) {
      const failure = toPublicAppError(error);
      this.downloadError.set(failure.status === 404
        ? 'Выгрузка больше недоступна. Обновите список'
        : `Не удалось скачать JSON. ${failure.message}`);
    } finally {
      this.downloading.update(keys => {
        const remaining = new Set(keys);
        remaining.delete(key);
        return remaining;
      });
    }
  }

  protected async deleteFile(key: string): Promise<void> {
    if (this.deleting().has(key)) return;
    this.deleting.update(keys => new Set(keys).add(key));
    this.deleteError.set('');
    try {
      await firstValueFrom(this.http.delete<void>('/transfers/tg/json_file', {
        params: { key },
      }).pipe(takeUntilDestroyed(this.destroy)));
      this.list.reload();
    } catch (error) {
      this.deleteError.set(`Не удалось удалить JSON. ${toPublicAppError(error).message}`);
    } finally {
      this.deleting.update(keys => {
        const remaining = new Set(keys);
        remaining.delete(key);
        return remaining;
      });
    }
  }
}
