import {closeHintPanel, registerHintPanel} from '../../../ui/curve-source';

interface MetaPopoverEntry {
  trigger: HTMLElement;
  details: HTMLElement;
}

/** Keep the recorded status and its settings shortcut in the shared accessible popover. */
export class TimelineMetaPopovers {
  private active?: MetaPopoverEntry;

  constructor(private readonly metaRow: HTMLElement, entries: readonly MetaPopoverEntry[]) {
    for (const entry of entries) {
      registerHintPanel(entry.trigger, {
        content: entry.details,
        allowed: () => !document.documentElement.classList.contains('chart-fullscreen'),
        show: () => { this.active = entry; entry.trigger.setAttribute('aria-expanded', 'true'); },
        hide: () => { entry.trigger.setAttribute('aria-expanded', 'false'); this.active = undefined; },
      });
      entry.details.addEventListener('click', event => {
        if (event.target instanceof Element && event.target.closest('button')) this.dismiss();
      });
    }
  }
  dismiss() { if (this.active) closeHintPanel(this.active.trigger); }

  reposition() {
    if (!this.active) return;
    const box = this.active.trigger.getBoundingClientRect(), row = this.metaRow.getBoundingClientRect();
    if (document.documentElement.classList.contains('chart-fullscreen') || box.right <= row.left || box.left >= row.right) this.dismiss();
  }
}
