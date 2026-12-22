import type {AnalysisProfile, FileLike, ProjectProtoInput, FaultFilter, FaultFormat, TimelineFrame} from '../../components/contracts/types';
import type {FaultHistoryQuery} from '../../components/analysis/faults/fault-history';
import type {UiMessage} from '../../base/i18n/i18n';
/** Indices refer to the selected File list, including the retained prefix on append. */
export interface RecordingIntake {
  retained: number;
  accepted: number[];
  duplicates: number[];
  failures: {index: number; reason: UiMessage}[];
}
export interface WorkerRequest { id: number; actionId?: number; retainedFileCount?: number; paths?: string[]; frameId?: string; inspection?: import('../../components/analysis/obstacles/model').InspectionSettings; obstacleEvent?: import('../../components/analysis/obstacles/model').InspectionEvent; kind: 'timelineFrames' | 'cancelTimelineFrames' | 'localizationPose' | 'cancelLocalizationPose' | 'obstacleCatalog' | 'obstacleScene' | 'obstacleCheck' | 'cancelObstacleCheck' | 'registeredInput' | 'registeredSolve' | 'chartSamples' | 'open' | 'stateEvents' | 'cancelStateEvents' | 'cycle' | 'cycleRaw' | 'cilqrCost' | 'configure' | 'commitConfiguration' | 'cancelConfiguration' | 'fields' | 'close' | 'cancel' | 'cancelStatistics' | 'controlErrors' | 'cancelControlErrors' | 'statistics' | 'timing' | 'cancelTiming' | 'mpcRecorded' | 'solve' | 'exportFaults' | 'cancelFaultExport'
  | 'timingPoints' | 'readingInputs' | 'roadMap' | 'roadHeadings' | 'localizationHeadings' | 'faultHistorySummary' | 'faultHistoryEvents' | 'cancelFaultHistory';
  reuse?: boolean; spectrumStream?: string; roadMap?: File; faultHistory?: FaultHistoryQuery; cursor?: TimelineFrame; duration?: number; modelId?:string; inputs?:import('../../components/analysis/mpc/registered-solver').RegisteredInputs; samples?:import('../../components/recording/query-database').PixelSamples; configurationId?: number; files?: FileLike[]; profile?: AnalysisProfile; projectProto?: ProjectProtoInput; reloadProto?: boolean; cycleId?: string; role?: string; machine?: import('../../components/analysis/runtime_state/state-machine').StateMachine; channelId?: string; start?: number; end?: number; fileId?: number; options?: any; format?: FaultFormat; filter?: FaultFilter; sink?: WritableStream<Uint8Array>; }
export interface WorkerResponse { id: number; kind: 'progress' | 'result' | 'error'; data?: any; message?: UiMessage; }
