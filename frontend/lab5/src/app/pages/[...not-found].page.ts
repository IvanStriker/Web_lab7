import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { RouteMeta } from '@analogjs/router';
import { ServerContext } from '../core/server-context';

export const routeMeta: RouteMeta = {
  title: 'Страница не найдена',
};

@Component({
  imports: [RouterLink],
  selector: 'app-not-found',
  template: `
    <section class="panel narrow">
      <h1>404</h1>
      <p>Такой страницы нет.</p>
      <a routerLink="/" class="btn">На главную</a>
    </section>
  `,
})
export default class NotFoundPage {
  constructor() {
    inject(ServerContext).setStatus(404);
  }
}
