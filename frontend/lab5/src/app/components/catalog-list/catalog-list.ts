import { KeyValuePipe } from '@angular/common';
import { Component, input, signal, TemplateRef } from '@angular/core';
import { ListState } from '../../core/list-state';
import { Column, FilterField } from '../../core/models';
import { CsvEntity } from '../../core/student-live';
import { CsvTransfer } from '../csv-transfer/csv-transfer';
import { DataTable } from '../data-table/data-table';
import { FilterPanel } from '../filter-panel/filter-panel';
import { ListToolbar } from '../list-toolbar/list-toolbar';
import { Loader } from '../loader/loader';
import { Pagination } from '../pagination/pagination';

@Component({
  selector: 'app-catalog-list',
  imports: [KeyValuePipe, CsvTransfer, DataTable, FilterPanel, ListToolbar, Loader, Pagination],
  styleUrl: '../../styles/list.scss',
  templateUrl: './catalog-list.html',
})
export class CatalogList<T extends object> {
  readonly heading = input.required<string>();
  readonly placeholder = input.required<string>();
  readonly emptyText = input.required<string>();
  readonly list = input.required<ListState<T>>();
  readonly fields = input.required<FilterField[]>();
  readonly columns = input.required<Column[]>();
  readonly actions = input<TemplateRef<{ $implicit: object }>>();
  readonly cells = input<Partial<Record<string, TemplateRef<{ $implicit: object }>>>>({});
  readonly csv = input<CsvEntity>();
  protected readonly showFilters = signal(false);
}
