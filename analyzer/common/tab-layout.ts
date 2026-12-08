import type { AnalysisTab } from '../../components/contracts/types';

export interface TabLayout {
  tabOrder: AnalysisTab[];
  hiddenTabs: AnalysisTab[];
  startupTab: AnalysisTab;
}

export function normalizeTabLayout(value: unknown, defaultOrder: readonly AnalysisTab[]): TabLayout {
  const saved = (value ?? {}) as Partial<Record<keyof TabLayout, unknown>>;
  const knownTab = (id: unknown): id is AnalysisTab => defaultOrder.some(tab => tab === id);
  const order = Array.isArray(saved.tabOrder) ? saved.tabOrder.filter(knownTab) : [];
  const hidden = Array.isArray(saved.hiddenTabs) ? saved.hiddenTabs : [];
  return {
    tabOrder: [...new Set([...order, ...defaultOrder])],
    hiddenTabs: defaultOrder.filter(id => hidden.includes(id)),
    startupTab: knownTab(saved.startupTab) ? saved.startupTab : 'trajectory',
  };
}
