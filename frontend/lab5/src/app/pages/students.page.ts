import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { RouteMeta } from '@analogjs/router';
import { authGuard } from '../core/guards';

export const routeMeta: RouteMeta = {
  canActivate: [authGuard],
};

@Component({
  imports: [RouterOutlet],
  selector: 'app-students-layout',
  template: `<router-outlet />`,
})
export default class StudentsLayout {}
