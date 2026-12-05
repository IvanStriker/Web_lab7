import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { RouteMeta } from '@analogjs/router';
import { adminGuard } from '../core/guards';

export const routeMeta: RouteMeta = {
  canActivate: [adminGuard],
};

@Component({
  imports: [RouterOutlet],
  selector: 'app-users-layout',
  template: `<router-outlet />`,
})
export default class UsersLayout {}
