import { Component, input } from '@angular/core';
import { RouteMeta } from '@analogjs/router';
import { StudentEditor } from '../../../components/student-editor/student-editor';
import { adminGuard } from '../../../core/guards';

export const routeMeta: RouteMeta = {
  title: (route) => `Редактирование студента ${route.paramMap.get('id')}`,
  canActivate: [adminGuard],
};

@Component({
  imports: [StudentEditor],
  selector: 'app-student-edit-page',
  template: `<app-student-editor [id]="id()" />`,
})
export default class StudentEditPage {
  readonly id = input.required<string>();
}
