import { Component, input } from '@angular/core';
import { RouteMeta } from '@analogjs/router';
import { UserEditor } from '../../../components/user-editor/user-editor';

export const routeMeta: RouteMeta = {
  title: (route) => `Редактирование: ${route.paramMap.get('username')}`,
};

@Component({
  imports: [UserEditor],
  selector: 'app-user-edit-page',
  template: `<app-user-editor [username]="username()" />`,
})
export default class UserEditPage {
  readonly username = input.required<string>();
}
