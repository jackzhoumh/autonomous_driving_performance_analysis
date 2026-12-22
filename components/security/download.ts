import {csv} from '../../base/csv';
import {requireAccess} from './access';
import type {Scope} from './format';

export function download(name: string, content: string | Blob, mime = 'application/json', scope: Scope = 'page') {
  requireAccess(scope);
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function downloadCsv(name: string, rows: unknown[][]) {
  download(name, csv(rows), 'text/csv;charset=utf-8');
}
