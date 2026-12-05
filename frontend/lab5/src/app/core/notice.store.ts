import { effect, inject, Injectable, signal, untracked } from '@angular/core';
import { AuthStore } from './auth.store';
import { injectIsBrowser, ServerContext } from './server-context';
import { FlashMessage, flashCookie } from './session';

interface Notice extends FlashMessage {
  id: number;
}

interface PendingNotice extends FlashMessage {
  group?: string;
  count?: number;
}

@Injectable({ providedIn: 'root' })
export class NoticeStore {
  readonly current = signal<Notice | null>(null);
  private readonly auth = inject(AuthStore);
  private readonly isBrowser = injectIsBrowser();
  private readonly server = inject(ServerContext);
  private readonly pending: PendingNotice[] = [];
  private nextId = 1;
  private timer?: ReturnType<typeof setTimeout>;

  constructor() {
    if (this.isBrowser) {
      effect(() => {
        if (this.auth.user()?.notificationsEnabled === false) {
          untracked(() => this.clearLiveEvents());
        }
      });
    }
  }

  liveEvent(text: string, group?: string): void {
    this.add(text, false, group);
  }

  error(text: string): void {
    this.add(text, true);
  }

  remove(id: number): void {
    if (this.current()?.id !== id) return;
    clearTimeout(this.timer);
    this.current.set(null);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.showNext();
    }, 500);
  }

  clear(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending.length = 0;
    this.current.set(null);
  }

  showAll(messages: FlashMessage[]): void {
    messages.filter((message) => message.error).forEach((message) => this.error(message.text));
  }

  private add(text: string, error: boolean, group?: string): void {
    if (!error && this.auth.user()?.notificationsEnabled === false) return;
    const waiting = this.isBrowser && group ? this.pending.find(message => message.group === group) : undefined;
    if (waiting) {
      waiting.text = text;
      waiting.count = (waiting.count ?? 1) + 1;
      return;
    }
    this.pending.push({ text, error, group });
    if (this.isBrowser) {
      this.showNext();
    } else {
      this.server.appendSetCookie([flashCookie(this.pending)]);
    }
  }

  private clearLiveEvents(): void {
    for (let index = this.pending.length - 1; index >= 0; index--) {
      if (!this.pending[index].error) this.pending.splice(index, 1);
    }
    const current = this.current();
    if (current && !current.error) this.remove(current.id);
  }

  private showNext(): void {
    if (this.timer !== undefined || this.current()) return;
    if (this.auth.user()?.notificationsEnabled === false) this.clearLiveEvents();
    const message = this.pending.shift();
    if (!message) return;
    const id = this.nextId++;
    const text = message.count ? `${message.text}. Ещё событий этого типа: ${message.count - 1}` : message.text;
    this.current.set({ text, error: message.error, id });
    this.timer = setTimeout(() => this.remove(id), message.error ? 8000 : 4000);
  }
}
