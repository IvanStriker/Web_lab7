import { HttpClient } from '@angular/common/http';
import { effect, inject, Injectable, signal } from '@angular/core';
import { firstValueFrom, Subject, timeout } from 'rxjs';
import { ApiCache } from './api-cache';
import { AuthStore } from './auth.store';
import { NoticeStore } from './notice.store';
import { injectIsBrowser } from './server-context';

export interface AuditEvent {
  sequence: number;
  eventId: string;
  action: keyof typeof auditActions;
  entity: keyof typeof auditEntities;
  subjectId?: number;
  userLogin?: string;
  batchCount?: number;
  telegramKey?: string;
  actor: string;
  at: string;
}

export const auditActions = {
  created: 'Создание', updated: 'Изменение', deleted: 'Удаление', imported: 'Импорт CSV',
  uploaded: 'Загрузка JSON',
};

export const auditEntities = { student: 'Студент', user: 'Пользователь', telegram: 'Выгрузка JSON' };

export type CsvEntity = 'students' | 'users';

export interface TelegramIndexingStatus {
  key: string;
  jobId: string;
  state: 'queued' | 'running' | 'completed' | 'cancelled' | 'failed';
  percent: number;
}

@Injectable({ providedIn: 'root' })
export class StudentLive {
  private readonly auth = inject(AuthStore);
  private readonly http = inject(HttpClient);
  private readonly cache = inject(ApiCache);
  private readonly notices = inject(NoticeStore);
  private readonly seen = new Set<string>();
  readonly connected = signal(false);
  readonly csvProgress = new Subject<{ id: string; percent: number }>();
  readonly telegramProgress = new Subject<{ id: string; percent: number }>();
  readonly telegramIndexing = new Subject<TelegramIndexingStatus>();
  readonly changes = signal(0);
  readonly telegramFileChanges = signal(0);

  constructor() {
    if (!injectIsBrowser()) return;
    effect(onCleanup => {
      const token = this.auth.accessToken();
      if (!token) {
        this.seen.clear();
        return;
      }

      let peer: RTCPeerConnection | undefined;
      let stopped = false;
      let timer: ReturnType<typeof setTimeout>;
      let delay = 1000;
      let heartbeat: ReturnType<typeof setTimeout>;

      const retry = (current?: RTCPeerConnection) => {
        if (stopped || current !== peer) return;
        peer = undefined;
        current?.close();
        this.connected.set(false);
        clearTimeout(timer);
        clearTimeout(heartbeat);
        timer = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 15000);
      };

      const connect = async () => {
        let current: RTCPeerConnection | undefined;
        try {
          const iceServers = await firstValueFrom(this.http.get<RTCIceServer[]>('/live/ice').pipe(timeout(8000)));
          if (stopped) return;
          current = new RTCPeerConnection({ iceServers });
          peer = current;
          const channel = current.createDataChannel('students', { ordered: true });
          timer = setTimeout(() => retry(current), 30000);
          const expectHeartbeat = () => {
            clearTimeout(heartbeat);
            heartbeat = setTimeout(() => retry(current), 16000);
          };
          channel.onopen = () => {
            if (stopped || current !== peer) return;
            clearTimeout(timer);
            delay = 1000;
            this.connected.set(true);
            expectHeartbeat();
            this.invalidate();
            this.telegramFileChanges.update(value => value + 1);
          };
          channel.onclose = () => retry(current);
          current.onconnectionstatechange = () => {
            if (current && ['failed', 'disconnected', 'closed'].includes(current.connectionState)) retry(current);
          };
          channel.onmessage = ({ data }) => {
            if (stopped || current !== peer || typeof data !== 'string') return;
            const message = JSON.parse(data);
            expectHeartbeat();
            if (message.type === 'csv-progress') this.csvProgress.next(message);
            if (message.type === 'tg-progress') this.telegramProgress.next(message);
            if (message.type === 'tg-indexing') this.onTelegramIndexing(message);
            if (message.type !== 'audit') return;
            this.onAudit(message.event);
          };

          await current.setLocalDescription(await current.createOffer());
          if (current.iceGatheringState !== 'complete') {
            await new Promise<void>((resolve, reject) => {
              const gathering = current!;
              const limit = setTimeout(() => reject(new Error('ICE timeout')), 9000);
              gathering.onicegatheringstatechange = () => {
                if (gathering.iceGatheringState === 'complete') {
                  clearTimeout(limit);
                  resolve();
                }
              };
            });
          }
          if (stopped || current !== peer) return;
          const answer = await firstValueFrom(this.http.post<RTCSessionDescriptionInit>(
            '/live/connections', current.localDescription!.toJSON(),
          ).pipe(timeout(26000)));
          if (!stopped && current === peer) await current.setRemoteDescription(answer);
        } catch {
          retry(current);
        }
      };
      void connect();
      onCleanup(() => {
        stopped = true;
        clearTimeout(timer);
        clearTimeout(heartbeat);
        peer?.close();
        this.connected.set(false);
      });
    });
  }

  private onAudit(event: AuditEvent): void {
    if (!Object.hasOwn(auditActions, event.action) || !this.remember(event.eventId)) return;
    this.invalidate(event.entity);
    const noticeGroup = `${event.entity}:${event.action}`;
    if (event.entity === 'telegram') {
      this.telegramFileChanges.update(value => value + 1);
      this.notices.liveEvent(
        `${event.action === 'deleted' ? 'Удаление JSON' : auditActions[event.action]} ${event.telegramKey}`, noticeGroup,
      );
      return;
    }
    const subject = event.entity === 'user' ? 'пользователя' : 'студента';
    const group = event.entity === 'user' ? 'пользователей' : 'студентов';
    const target = event.entity === 'user'
      ? event.userLogin ?? '(логин не записан)'
      : `№${event.subjectId}`;
    const notice = event.action === 'imported'
      ? `Импорт CSV завершён. Сохранено ${group}: ${event.batchCount}`
      : `${auditActions[event.action]} ${subject} ${target}`;
    this.notices.liveEvent(notice, noticeGroup);
  }

  private onTelegramIndexing(status: TelegramIndexingStatus): void {
    this.telegramIndexing.next(status);
    if (status.state === 'completed' && this.remember(`indexing:${status.jobId}`)) {
      this.notices.liveEvent('Индексация завершена');
    }
  }

  private remember(id: string): boolean {
    if (this.seen.has(id)) return false;
    this.seen.add(id);
    if (this.seen.size > 2000) this.seen.delete(this.seen.values().next().value!);
    return true;
  }

  private invalidate(entity?: AuditEvent['entity']): void {
    if (!entity || entity === 'student') this.cache.invalidate('/api/requests');
    if (!entity || entity === 'user') this.cache.invalidateAfterChange('/api/users');
    this.changes.update(value => value + 1);
  }
}
