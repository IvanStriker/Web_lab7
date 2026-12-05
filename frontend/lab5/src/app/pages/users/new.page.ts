import { Component } from '@angular/core';
import { RouteMeta } from '@analogjs/router';
import { UserEditor } from '../../components/user-editor/user-editor';

export const routeMeta: RouteMeta = {
  title: 'Новый пользователь',
};

@Component({
  imports: [UserEditor],
  selector: 'app-user-new-page',
  template: `<app-user-editor />`,
})
export default class UserNewPage {}
