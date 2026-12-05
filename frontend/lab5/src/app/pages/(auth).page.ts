import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { RouteMeta } from '@analogjs/router';
import { guestGuard } from '../core/guards';

export const routeMeta: RouteMeta = {
  canActivate: [guestGuard],
};

@Component({
  imports: [RouterOutlet],
  selector: 'app-auth-layout',
  template: `<router-outlet />`,
})
export default class AuthLayout {}
