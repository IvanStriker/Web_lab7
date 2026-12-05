import { Component, input, output, signal } from '@angular/core';
import { Icon } from '../icon/icon';

@Component({
  selector: 'app-confirm-button',
  imports: [Icon],
  styles: `
    .icon-only.action-compact {
      padding: .3rem;
      border: 0;
      background: transparent;
      color: inherit;
    }
    .icon-only.action-compact .action-icon {
      display: inline-flex;
      width: .9rem;
      height: .9rem;
    }
  `,
  template: `
    @let label = busy() ? busyText() : armed() ? confirmText() : text();
    <button
      type="button"
      class="btn btn-del action-compact"
      [class.confirm]="armed()"
      [class.icon-only]="iconOnly()"
      [disabled]="busy()"
      [attr.aria-label]="label"
      [title]="label"
      (click)="click()"
      (blur)="armed.set(false)"
    >
      <app-icon class="action-icon" [name]="armed() ? 'check' : 'trash'" />
      @if (!iconOnly()) { <span class="action-label">{{ label }}</span> }
    </button>
  `,
})
export class ConfirmButton {
  readonly text = input('Удалить');
  readonly confirmText = input('Точно удалить?');
  readonly busyText = input('Удаление...');
  readonly busy = input(false);
  readonly iconOnly = input(false);
  readonly confirmed = output<void>();

  protected readonly armed = signal(false);

  click(): void {
    if (!this.armed()) {
      this.armed.set(true);
      return;
    }
    this.armed.set(false);
    this.confirmed.emit();
  }
}
