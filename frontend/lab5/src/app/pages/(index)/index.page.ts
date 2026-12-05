import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { RouteMeta } from '@analogjs/router';
import { AuthStore } from '../../core/auth.store';

export const routeMeta: RouteMeta = {
  title: 'CRM студентов',
  meta: [{ name: 'description', content: 'Учёт студентов, заселяющихся в общежития ИТМО' }],
};

@Component({
  imports: [RouterLink],
  selector: 'app-home',
  styleUrl: './index.page.scss',
  templateUrl: './index.page.html',
})
export default class HomePage {
  protected readonly store = inject(AuthStore);
}
