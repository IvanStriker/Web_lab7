import { Component, input } from '@angular/core';

@Component({
  selector: 'app-icon',
  styleUrl: './icon.scss',
  templateUrl: './icon.html',
})
export class Icon {
  readonly name = input.required<'students' | 'journal' | 'users' | 'profile' | 'logout' | 'register' | 'download' | 'trash' | 'check' | 'edit'>();
}
