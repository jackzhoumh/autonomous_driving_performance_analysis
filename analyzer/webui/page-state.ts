import type {AnalysisProfile, CycleView, DatasetInfo, SelectionState} from '../../components/contracts/types';

export interface PageState {
  readInputs?(id:string):Promise<import('../../components/analysis/statistics/control-errors').ReadingInputs|undefined>;
  readonly localizationHeadings?: import('../session/localization-headings').LocalizationHeadingWindow;
  readonly cycle: CycleView | undefined;
  readonly dataset: DatasetInfo | undefined;
  readonly profile: AnalysisProfile;
  readonly selection: SelectionState;
}

export const qualityLabels = {recorded: '录包', reconstructed: '重建', estimated: '估算', unavailable: '不可用'};
