import type {AnalysisProfile, CycleView, DatasetInfo, SelectionState} from '../../components/contracts/types';

export interface PageState {
  readonly cycle: CycleView | undefined;
  readonly dataset: DatasetInfo | undefined;
  readonly profile: AnalysisProfile;
  readonly selection: SelectionState;
}

export const qualityLabels = {recorded: '录包', reconstructed: '重建', estimated: '估算', unavailable: '不可用'};
