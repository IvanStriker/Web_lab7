import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import { HttpClient, HttpEventType } from '@angular/common/http';
import { afterNextRender, afterRenderEffect, Component, computed, DestroyRef, Directive, effect, ElementRef, inject, Injector, input, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import MarkdownIt from 'markdown-it';
import { firstValueFrom, lastValueFrom, tap } from 'rxjs';
import { Icon } from '../icon/icon';
import { ConfirmButton } from '../confirm-button/confirm-button';
import { AuthStore } from '../../core/auth.store';
import { toAppError, toPublicAppError } from '../../core/errors';

interface Chat {
  id: number;
  name: string | null;
}

interface ToolEvent {
  phase: 'call' | 'result';
  callId: string;
  batchId: string;
  query: string;
  name?: 'rag_search' | 'rag_message_context' | null;
}

interface ChatMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  matches?: Match[] | null;
  tool?: ToolEvent | null;
}

interface Message {
  source: { id: number; author: string | null; date: string | null };
  text: string;
}

interface Match extends Message {
  id: string;
  preview: string;
  truncated: boolean;
  replies?: (Message & { matched: boolean })[];
  following?: Message[];
  preceding?: Message[];
  parents?: Message[];
}

type DisplayMessage = ChatMessage & { renderedContent: string };

type ChatEvent =
  | { type: 'status'; message: string }
  | { type: 'match'; match: Match }
  | { type: 'delta'; text: string }
  | { type: 'saved'; message: ChatMessage }
  | { type: 'done' }
  | { type: 'error'; message: string };

interface Turn {
  id: number;
  renderedQuery: string;
  llm: boolean;
  streaming: boolean;
  userMessageId?: number;
  assistantMessageId?: number;
  toolMessages?: DisplayMessage[];
  status?: string;
  renderedAnswer?: string;
  matches?: Match[];
  error?: string;
}

const markdownRenderer = new MarkdownIt({ html: false, breaks: true, linkify: true });

function displayMessage(message: ChatMessage): DisplayMessage {
  return { ...message, renderedContent: message.matches ? '' : markdownRenderer.render(message.content) };
}

const promptHighlighting = HighlightStyle.define([
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: [tags.heading, tags.quote, tags.processingInstruction], color: 'var(--color-accent)' },
  { tag: [tags.monospace, tags.link], color: '#b7eaff' },
]);

const promptTheme = EditorView.theme({
  '&': { color: 'var(--color-text)', fontSize: '.95rem' },
  '&.cm-focused': { outline: '1px solid var(--color-accent)' },
  '.cm-content': { padding: '.55rem .65rem', fontFamily: 'inherit', caretColor: 'var(--color-text)' },
  '.cm-line': { padding: '0' },
  '.cm-scroller': { minHeight: '4.4rem', maxHeight: '8rem', overflow: 'auto', fontFamily: 'inherit' },
  '.cm-placeholder': { color: 'var(--color-muted)' },
}, { dark: true });

@Directive({
  selector: '[chatNameTooltip]',
  host: { '(pointerenter)': 'refreshTooltip()' },
})
class ChatNameTooltip {
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  readonly chatNameTooltip = input.required<string>();

  constructor() {
    afterRenderEffect(onCleanup => {
      this.refreshTooltip();
      const observer = new ResizeObserver(() => this.refreshTooltip());
      observer.observe(this.element);
      onCleanup(() => observer.disconnect());
    });
  }

  protected refreshTooltip(): void {
    const name = this.chatNameTooltip();
    if (this.element.scrollWidth > this.element.clientWidth) this.element.title = name;
    else this.element.removeAttribute('title');
  }
}

@Component({
  selector: 'app-rag-chat',
  imports: [ChatNameTooltip, ConfirmButton, Icon, NgTemplateOutlet],
  templateUrl: './rag-chat.html',
  styleUrl: './rag-chat.scss',
})
export class RagChat {
  private readonly http = inject(HttpClient);
  private readonly destroy = inject(DestroyRef);
  private readonly auth = inject(AuthStore);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly panel = viewChild.required<ElementRef<HTMLElement>>('panel');
  private chatRevision = 0;
  private drag?: { pointerId: number; x: number; width: number };
  private readonly launcher = viewChild<ElementRef<HTMLButtonElement>>('launcher');
  private readonly editorHost = viewChild<ElementRef<HTMLElement>>('editorHost');
  private readonly history = viewChild<ElementRef<HTMLDivElement>>('history');
  private readonly nameInput = viewChild<ElementRef<HTMLInputElement>>('nameInput');
  private editor?: EditorView;
  private nextTurn = 1;

  protected readonly opened = signal(false);
  protected readonly draft = signal('');
  protected readonly llmEnabled = signal(false);
  protected readonly options = [3, 5, 10] as const;
  protected readonly k = signal<3 | 5 | 10>(5);
  private readonly turnsByChat = signal(new Map<number, Turn[]>());
  protected readonly turns = computed(() => this.turnsByChat().get(this.activeId() ?? 0) ?? []);
  protected readonly chats = signal<Chat[]>([]);
  protected readonly activeId = signal<number | null>(null);
  protected readonly activeChat = computed(() => this.chats().find(chat => chat.id === this.activeId()));
  private readonly storedMessages = signal<ChatMessage[]>([]);
  private readonly renderedHistory = computed(() => this.storedMessages().map(displayMessage));
  protected readonly messages = computed(() => {
    const visibleTurns = new Set(this.turns().flatMap(turn => [
      turn.userMessageId, turn.assistantMessageId, ...(turn.toolMessages ?? []).map(message => message.id),
    ]));
    return this.renderedHistory().filter(message => !visibleTurns.has(message.id));
  });
  protected readonly loadingChats = signal(false);
  protected readonly loadingMessages = signal(false);
  protected readonly creating = signal(false);
  protected readonly deleting = signal(new Set<number>());
  protected readonly panelWidth = signal<number | null>(null);
  protected readonly chatError = signal('');
  protected readonly editing = signal<{ id: number; location: 'sidebar' | 'header' } | null>(null);
  protected readonly savingName = signal(false);
  protected readonly renameError = signal('');
  protected readonly historyError = signal('');
  protected readonly sending = signal(false);
  constructor() {
    this.destroy.onDestroy(() => this.editor?.destroy());
    afterNextRender(() => {
      const key = this.storageKey();
      if (!key) return;
      try {
        if (localStorage.getItem(`${key}.expanded`) === 'true') this.open();
      } catch {
        // Storage can be disabled by the browser.
      }
    });

    afterRenderEffect(() => {
      const input = this.nameInput()?.nativeElement;
      input?.focus();
      input?.select();
    });
    afterRenderEffect(() => {
      if (!this.opened() || this.activeId() === null) return;
      const host = this.editorHost()?.nativeElement;
      if (!host) return;
      this.editor ??= new EditorView({
        parent: host,
        doc: untracked(() => this.draft()),
        extensions: [
          history(),
          keymap.of([
            {
              key: 'Enter',
              run: view => {
                if (view.compositionStarted) return false;
                void this.send();
                return true;
              },
            },
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          markdown({ base: markdownLanguage, completeHTMLTags: false }),
          syntaxHighlighting(promptHighlighting),
          promptTheme,
          placeholder('Например, **велосипед** до 5000 рублей'),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({
            spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off', 'aria-labelledby': 'rag-chat-query-label',
          }),
          EditorState.changeFilter.of(transaction => transaction.newDoc.length <= 1500),
          EditorView.updateListener.of(update => {
            if (update.docChanged) this.draft.set(update.state.doc.toString());
          }),
        ],
      });
      this.editor.focus();
    });
    afterRenderEffect(() => {
      this.turns();
      this.messages();
      const history = this.history()?.nativeElement;
      if (history) history.scrollTop = history.scrollHeight;
    });
    effect(onCleanup => {
      const id = this.activeId();
      this.storedMessages.set([]);
      this.historyError.set('');
      this.loadingMessages.set(id !== null);
      if (id === null) return;
      const request = this.http.get<ChatMessage[]>(`/api/chats/${id}/messages`).subscribe({
        next: messages => {
          this.mergeHistory(messages);
          this.loadingMessages.set(false);
        },
        error: error => {
          this.historyError.set(toPublicAppError(error).message);
          this.loadingMessages.set(false);
        },
      });
      onCleanup(() => request.unsubscribe());
    });
  }

  protected toggle(): void {
    if (this.opened()) this.close();
    else this.open();
  }

  private open(): void {
    this.opened.set(true);
    this.rememberPanel(true);
    void this.loadChats();
  }

  protected close(): void {
    this.cancelRename(false);
    this.opened.set(false);
    this.rememberPanel(false);
    this.launcher()?.nativeElement.focus();
  }

  private rememberPanel(expanded: boolean): void {
    const key = this.storageKey();
    if (!key) return;
    try {
      if (expanded) localStorage.setItem(`${key}.expanded`, 'true');
      else localStorage.removeItem(`${key}.expanded`);
    } catch {
      // The panel remains usable without storage.
    }
  }

  protected async loadChats(): Promise<void> {
    if (this.loadingChats()) return;
    const revision = this.chatRevision;
    this.loadingChats.set(true);
    this.chatError.set('');
    try {
      const chats = await firstValueFrom(this.http.get<Chat[]>('/api/chats', { timeout: 10000 }).pipe(takeUntilDestroyed(this.destroy)));
      if (revision !== this.chatRevision) return;
      this.chats.set(chats);
      const savedId = this.activeId() ?? this.savedChatId();
      this.selectChat(chats.find(chat => chat.id === savedId)?.id ?? chats[0]?.id ?? null);
    } catch (error) {
      this.chatError.set(toPublicAppError(error).message);
    } finally {
      this.loadingChats.set(false);
      if (!this.destroy.destroyed && revision !== this.chatRevision) void this.loadChats();
    }
  }

  protected selectChat(id: number | null): void {
    if (this.activeId() !== id) {
      if (this.editing()?.location === 'header') this.cancelRename(false);
      this.editor?.destroy();
      this.editor = undefined;
      this.draft.set('');
      this.activeId.set(id);
    }
    const key = this.storageKey();
    if (!key) return;
    try {
      if (id === null) localStorage.removeItem(key);
      else localStorage.setItem(key, String(id));
    } catch {
      // The chat remains selectable when the browser disables storage.
    }
  }

  protected async createChat(): Promise<void> {
    if (this.creating()) return;
    this.creating.set(true);
    this.chatError.set('');
    try {
      const chat = await firstValueFrom(this.http.post<Chat>('/api/chats', {}, { timeout: 12000 }).pipe(takeUntilDestroyed(this.destroy)));
      this.chatRevision++;
      this.chats.update(chats => [chat, ...chats.filter(item => item.id !== chat.id)]);
      this.selectChat(chat.id);
    } catch (error) {
      this.chatError.set(toAppError(error).message);
    } finally {
      this.creating.set(false);
    }
  }

  protected async deleteChat(id: number): Promise<void> {
    if (this.deleting().has(id)) return;
    this.deleting.update(ids => new Set(ids).add(id));
    this.chatError.set('');
    try {
      await firstValueFrom(this.http.delete<void>(`/api/chats/${id}`, { timeout: 12000 })
        .pipe(takeUntilDestroyed(this.destroy)));
      this.chatRevision++;
      this.chats.update(chats => chats.filter(chat => chat.id !== id));
      this.turnsByChat.update(previous => {
        const next = new Map(previous);
        next.delete(id);
        return next;
      });
      if (this.editing()?.id === id) this.cancelRename(false);
      if (this.activeId() === id) this.selectChat(this.chats()[0]?.id ?? null);
    } catch (error) {
      this.chatError.set(toAppError(error).message);
    } finally {
      this.deleting.update(ids => new Set([...ids].filter(pending => pending !== id)));
    }
  }

  protected startResize(event: PointerEvent): void {
    if (event.button !== 0 || !event.isPrimary) return;
    const handle = event.currentTarget as HTMLElement;
    this.drag = { pointerId: event.pointerId, x: event.clientX, width: this.panel().nativeElement.offsetWidth };
    handle.setPointerCapture(event.pointerId);
  }

  protected resize(event: PointerEvent): void {
    if (this.drag?.pointerId !== event.pointerId) return;
    this.setPanelWidth(this.drag.width + this.drag.x - event.clientX);
  }

  protected stopResize(event: PointerEvent): void {
    if (this.drag?.pointerId === event.pointerId) this.drag = undefined;
  }

  protected resizeWithKey(event: KeyboardEvent): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = event.key === 'ArrowLeft' ? 32 : -32;
    this.setPanelWidth(this.panel().nativeElement.offsetWidth + step);
  }

  private setPanelWidth(width: number): void {
    const viewport = this.document.documentElement;
    const right = this.panel().nativeElement.getBoundingClientRect().right;
    const max = right * 2 - viewport.clientWidth;
    const min = 24 * parseFloat(getComputedStyle(viewport).fontSize);
    this.panelWidth.set(Math.min(max, Math.max(min, width)));
  }

  protected editName(id: number, location: 'sidebar' | 'header'): void {
    if (this.savingName()) return;
    this.renameError.set('');
    this.editing.set({ id, location });
  }

  protected cancelRename(restoreFocus = true): void {
    if (this.savingName()) return;
    this.finishRename(restoreFocus);
  }

  private finishRename(restoreFocus: boolean): void {
    const edit = this.editing();
    this.renameError.set('');
    this.editing.set(null);
    if (!edit || !restoreFocus) return;
    const target = edit.location === 'header' ? 'rag-chat-heading-edit' : `rag-chat-select-${edit.id}`;
    afterNextRender(() => {
      if (this.opened() && this.editing() === null) this.document.getElementById(target)?.focus();
    }, { injector: this.injector });
  }

  protected async renameChat(id: number, input: HTMLInputElement, restoreFocus = true): Promise<void> {
    if (this.editing()?.id !== id || this.savingName()) return;
    const name = input.value.trim();
    if (name && name === this.chats().find(chat => chat.id === id)?.name) {
      this.cancelRename(restoreFocus);
      return;
    }
    if (!name && !restoreFocus) {
      this.cancelRename(false);
      return;
    }
    if (!name) {
      this.renameError.set('Введите название чата');
      input.focus();
      return;
    }
    this.savingName.set(true);
    this.renameError.set('');
    try {
      const updated = await firstValueFrom(
        this.http.patch<Chat>(`/api/chats/${id}`, { name }).pipe(takeUntilDestroyed(this.destroy)),
      );
      this.chatRevision++;
      this.chats.update(chats => chats.map(chat => chat.id === id ? updated : chat));
      this.finishRename(restoreFocus);
    } catch (error) {
      this.renameError.set(toAppError(error).message);
    } finally {
      this.savingName.set(false);
    }
  }

  private storageKey(): string | null {
    const user = this.auth.user();
    return user ? `rag.activeChat.${user.id}` : null;
  }

  private savedChatId(): number | null {
    const key = this.storageKey();
    if (!key) return null;
    try {
      const id = Number(localStorage.getItem(key));
      return Number.isSafeInteger(id) && id > 0 ? id : null;
    } catch {
      return null;
    }
  }

  private mergeHistory(messages: ChatMessage[]): void {
    this.storedMessages.update(previous => {
      const byId = new Map(previous.map(message => [message.id, message]));
      for (const message of messages) byId.set(message.id, message);
      return [...byId.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id - b.id);
    });
  }

  private updateTurns(chatId: number, update: (turns: Turn[]) => Turn[]): void {
    if (!this.chats().some(chat => chat.id === chatId)) return;
    this.turnsByChat.update(previous => new Map(previous).set(chatId, update(previous.get(chatId) ?? [])));
  }

  protected changeCount(value: string): void {
    const count = Number(value);
    if (count === 3 || count === 5 || count === 10) this.k.set(count);
  }

  protected async send(): Promise<void> {
    const message = this.draft().trim();
    const chatId = this.activeId();
    if (chatId === null || !message || this.sending()) return;
    const llm = this.llmEnabled();
    const id = this.nextTurn++;
    this.updateTurns(chatId, turns => [...turns, {
      id, llm, streaming: true, renderedQuery: markdownRenderer.render(message),
    }]);
    if (this.editor) this.editor.dispatch({ changes: { from: 0, to: this.editor.state.doc.length, insert: '' } });
    this.sending.set(true);

    const updateTurn = (patch: Partial<Turn>) => {
      this.updateTurns(chatId, turns => turns.map(turn => turn.id === id ? { ...turn, ...patch } : turn));
    };
    let offset = 0;
    let finished = false;
    let answer = '';
    let answerSaved = false;
    const matches: Match[] = [];
    const tools: DisplayMessage[] = [];
    const consume = (text: string) => {
      if (finished) return;
      const patch: Partial<Turn> = {};
      const saved: ChatMessage[] = [];
      const previousMatchCount = matches.length;
      const previousAnswer = answer;
      for (let end = text.indexOf('\n', offset); end !== -1; end = text.indexOf('\n', offset)) {
        const line = text.slice(offset, end).trim();
        offset = end + 1;
        if (!line) continue;
        const event = JSON.parse(line) as ChatEvent;
        switch (event.type) {
          case 'status': patch.status = event.message; break;
          case 'match': matches.push(event.match); break;
          case 'delta': answer += event.text; break;
          case 'saved':
            saved.push(event.message);
            if (event.message.tool) {
              tools.push(displayMessage(event.message));
              patch.toolMessages = [...tools];
              if (event.message.tool.phase === 'call') answer = '';
            } else if (event.message.role === 'user') {
              patch.userMessageId = event.message.id;
            } else {
              patch.assistantMessageId = event.message.id;
              answerSaved = true;
            }
            break;
          case 'error': patch.error = event.message; finished = true; break;
          case 'done': finished = true; break;
          default: throw new Error('Неизвестный ответ чата');
        }
        if (finished) break;
      }
      if (matches.length !== previousMatchCount || (finished && !llm && !patch.error)) {
        patch.matches = [...matches];
      }
      if (answer !== previousAnswer) patch.renderedAnswer = answer ? markdownRenderer.render(answer) : undefined;
      if (saved.length && this.activeId() === chatId) this.mergeHistory(saved);
      if (finished && answerSaved && !patch.error) {
        this.updateTurns(chatId, turns => turns.filter(turn => turn.id !== id));
      } else {
        if (finished) patch.streaming = false;
        if (Object.keys(patch).length) updateTurn(patch);
      }
    };

    try {
      const body = { message, chat_id: chatId, llm };
      await lastValueFrom(this.http.post('/rag/chat', llm ? body : { ...body, k: this.k() }, {
        observe: 'events', responseType: 'text', reportDownloadProgress: true,
      }).pipe(
        takeUntilDestroyed(this.destroy),
        tap(event => {
          if (event.type === HttpEventType.DownloadProgress) consume(event.partialText ?? '');
          if (event.type === HttpEventType.Response) consume(event.body ?? '');
        }),
      ));
      if (!finished) updateTurn({ error: 'Поток ответа оборвался', streaming: false });
    } catch (error) {
      const prefix = llm ? 'Не удалось получить ответ модели.' : 'Не удалось найти сообщения.';
      if (!finished) updateTurn({ error: prefix + ' ' + toPublicAppError(error).message, streaming: false });
    } finally {
      this.sending.set(false);
    }
  }
}
