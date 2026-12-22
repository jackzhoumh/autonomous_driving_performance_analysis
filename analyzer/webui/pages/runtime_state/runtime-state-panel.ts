import { t } from '../../../../base/i18n/i18n';
import type { LoadState } from '../../../../components/contracts/types';
import { $, text } from '../../../../ui/ui';
import { sourceNames } from '../../../../components/analysis/faults/faults';
import { ComponentStateCard, type StateContext } from './component-state-card';

import type { StateNavigation } from './state-navigator';

const roleName = (role: string) => Object.hasOwn(sourceNames, role) ? t(sourceNames[role]!) : role;

export class RuntimeStatePanel {
  private readonly menu = $<HTMLDetailsElement>('stateMachineComponent');
  private readonly options = $('stateComponentOptions');
  private readonly cards = new Map<string, ComponentStateCard>();
  private readonly selected = new Set(['control']);
  private optionKey = '';
  private visibleKey = '';

  constructor(private context: () => StateContext, private actions: StateNavigation, private onControlDefinitionChange: () => void) {
    this.options.onchange = event => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement)) return;
      if (input.checked) this.selected.add(input.value); else this.selected.delete(input.value);
      this.refresh();
    };
    this.menu.onkeydown = event => {
      if (event.key === 'Escape') { this.menu.open = false; this.menu.querySelector('summary')?.focus(); }
    };
    document.addEventListener('pointerdown', event => {
      if (this.menu.open && event.target instanceof Node && !this.menu.contains(event.target)) this.menu.open = false;
    });
  }

  releaseDataset() { for (const card of this.cards.values()) card.releaseDataset(); }
  get controlDefinition() { return this.cards.get('control')?.selectedDefinition; }
  get loadState(): LoadState {
    const states = [...this.cards.values()].filter(card => card.root.isConnected).map(card => card.loadState);
    if (states.includes('failed')) return 'failed';
    return states.includes('loading') ? 'loading' : 'ready';
  }

  preserveReadingPosition(update: () => void) {
    const container = $('stateMachineCards'), focus = document.activeElement;
    const anchor = focus instanceof HTMLElement && container.contains(focus) ? focus : undefined;
    const top = anchor?.getBoundingClientRect().top;
    update();
    if (top === undefined || !anchor?.isConnected || top < 0 || top >= innerHeight) return;
    const shift = anchor.getBoundingClientRect().top - top;
    if (Math.abs(shift) > .5) window.scrollBy({ top: shift, behavior: 'instant' });
  }

  refresh() {
    const sources = this.context().profile.sources;
    const roles = Object.keys(sources), locale = document.documentElement.lang;
    const key = JSON.stringify([locale, roles]);
    if (this.optionKey !== key) {
      this.options.replaceChildren(...roles.map(role => {
        const label = document.createElement('label'), input = document.createElement('input');
        input.type = 'checkbox'; input.value = role; input.checked = this.selected.has(role);
        label.append(input, text('span', roleName(role)));
        return label;
      }));
      this.optionKey = key;
    }
    const visible = [...this.selected].filter(role => Object.hasOwn(sources, role)), multiple = visible.length > 1;
    const names = visible.map(roleName);
    $('stateComponentSelection').textContent = names.length > 2 ? t('已选 {0} 项', names.length) : names.join(' · ') || t('请选择组件');
    this.menu.querySelector('summary')!.title = names.join(' · ');
    $('stateNoComponents').hidden = visible.length > 0;
    const container = $('stateMachineCards');
    container.classList.toggle('is-comparison', multiple);
    const cards = visible.map(role => {
      let card = this.cards.get(role);
      if (!card) {
        card = new ComponentStateCard(role, this.cards.size, this.context, this.actions, role === 'control' ? this.onControlDefinitionChange : undefined);
        this.cards.set(role, card);
      }
      return card;
    });
    const visibleKey = JSON.stringify(visible);
    if (this.visibleKey !== visibleKey) {
      for (const [role, card] of this.cards) {
        if (!visible.includes(role)) card.root.remove();
      }
      cards.forEach((card, index) => {
        const current = container.children.item(index);
        if (current !== card.root) container.insertBefore(card.root, current);
      });
      this.visibleKey = visibleKey;
    }
    cards.forEach(card => card.refresh(roleName(card.role), multiple));
    this.actions.loadChanged();
  }
}
