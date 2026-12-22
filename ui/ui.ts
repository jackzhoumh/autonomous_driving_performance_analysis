import {renderMessageTree} from './message-tree';
import { t } from '../base/i18n/i18n';
export const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
export const inputById = $<HTMLInputElement>;
export const selectById = $<HTMLSelectElement>;
export const buttonById = $<HTMLButtonElement>;
export const dialogById = $<HTMLDialogElement>;
export const textareaById = $<HTMLTextAreaElement>;
export const text = (tag: string, content: string, className = ''): HTMLElement => { const e = document.createElement(tag); e.textContent = content; e.className = className; return e; };
export const numberText = (n: unknown, digits = 4) => typeof n === 'number' && Number.isFinite(n) ? n.toFixed(digits) : '—';
export function onDialogBackdropClick(dialog: HTMLDialogElement, close: () => void) {
  const outside = (event: MouseEvent) => {
    if (event.target !== dialog) return false;
    const bounds = dialog.getBoundingClientRect();
    return event.clientX < bounds.left || event.clientX >= bounds.right || event.clientY < bounds.top || event.clientY >= bounds.bottom;
  };
  let pressedOutside = false;
  dialog.addEventListener('pointerdown', event => { pressedOutside = event.isPrimary && event.button === 0 && outside(event); });
  dialog.addEventListener('pointercancel', () => { pressedOutside = false; });
  dialog.addEventListener('click', event => {
    const clickedOutside = pressedOutside && event.detail > 0 && outside(event);
    pressedOutside = false;
    if (clickedOutside) close();
  });
}
export function tree(container: HTMLElement, value: unknown, name = 'message') {
  renderMessageTree(container,value,name);
}

export function appendCells(row: HTMLElement, ...cells: (string | HTMLElement)[]) {
  row.append(...cells.map(cell => typeof cell === 'string' ? text('td', cell) : cell));
}

export function appendHeaders(row: HTMLElement, labels: readonly string[]) {
  for (const label of labels) row.append(text('th', t(label)));
}
