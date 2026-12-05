import { Component } from '@angular/core';
import { RouteMeta } from '@analogjs/router';
import { StudentEditor } from '../../components/student-editor/student-editor';
import { adminGuard } from '../../core/guards';

export const routeMeta: RouteMeta = {
  title: 'Новый студент',
  canActivate: [adminGuard],
};

@Component({
  imports: [StudentEditor],
  selector: 'app-student-new-page',
  template: `<app-student-editor />`,
})
export default class StudentNewPage {}
