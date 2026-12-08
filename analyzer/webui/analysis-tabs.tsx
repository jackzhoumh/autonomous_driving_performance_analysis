import type {AnalysisTab} from '../../components/contracts/types';
import {t} from '../../base/i18n/i18n';
import {createWorkbenchTabs} from '../../ui/workbench-tabs';
import {$} from '../../ui/ui';
import {analysisTabs, analysisTabLayout} from './appearance';

export function createAnalysisTabs(host: HTMLElement, choose: (tab: AnalysisTab) => void) {
  const render = createWorkbenchTabs(host, $('analysisWorkspace'), 'analysis', choose);
  return (active: AnalysisTab | null) => {
    const {tabOrder, hiddenTabs} = analysisTabLayout();
    const items = tabOrder.filter(key => !hiddenTabs.includes(key)).map(key => {
      const {label, page} = analysisTabs.get(key)!;
      return {key, label: t(label), panel: page};
    });
    render(items, active);
  };
}
