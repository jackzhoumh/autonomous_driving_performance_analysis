import type {Message, Binding, Anchor, NativeFrame, Point} from '../../base/types';
export type {Message, NativeFrame, Binding, Anchor, Point} from '../../base/types';
import type {IntegrationStatus, JerkMethod, PlanningInput} from '../analysis/trajectory/planning-motion';
import type { UiMessage } from '../../base/i18n/i18n';
export type Quality = 'recorded' | 'reconstructed' | 'estimated' | 'unavailable';
export const integrationAnchors = { planning: '规划起始点', time: '时间匹配点', position: '位置匹配点' } as const;
export type IntegrationAnchor = keyof typeof integrationAnchors;
export type SpeedIntegrationAnchor = IntegrationAnchor;
export const integrationSettingKeys = ['trajectoryIntegrationAnchor', 'headingIntegrationAnchor', 'speedIntegrationAnchor'] as const;
export type IntegrationSetting = typeof integrationSettingKeys[number];
export type IntegrationSettings = Record<IntegrationSetting, IntegrationAnchor>;
export interface SourceProfile { topics: string[]; type: string; header: string; timestamp: string; sequence: string; maxAge: number; timeUnit?: 's' | 'ms' | 'ns'; }
export interface FaultRule { source: string; path: string; label: string; kind: 'value' | 'bitmap' | 'tree'; normal: (string | number | boolean)[]; dictionary?: string; offset?: number; physicalMeaning?: string; }
export type TimingGroup = 'component' | 'planning' | 'control';
export interface TimingSignal {
  topic: string;
  path: string;
  label: string;
  component: string;
  group: TimingGroup;
  unit: 's' | 'ms' | 'us' | 'ns';
}
export interface AnalysisProfile {
  version: 1; name: string; sources: Record<string, SourceProfile>; bindings: Record<string, Binding>;
  /** Fixed curve names retained in version 1 configuration exports. */
  readonly labels: Readonly<Record<string, string>>;
  faults: FaultRule[]; dictionaries: Record<string, Record<string, string>>;
  timingSignals?: TimingSignal[];
  obstacleInspection?: import('../analysis/obstacles/model').InspectionSettings;
  defaults: { step: number; nodes: number; frontLength: number; rearLength: number; cacheMiB: number; tooltipDelaySec: number; localizationPoseDurationSec: number; logging?: import('../logging/runtime-log').LogSettings } & IntegrationSettings;
}
export interface FileLike { name: string; size: number; slice(start?: number, end?: number): Blob; }
export interface ProjectProtoFile { path: string; file: Blob; }
export type ProjectProtoInput = { name: string } & (
  { handle: FileSystemDirectoryHandle } | { files: ProjectProtoFile[] } | { issue: UiMessage });
export type SchemaSource = 'recorded' | 'combined' | 'project';
export interface SchemaInfo { source?: SchemaSource; added?: number; notes: UiMessage[]; }
export interface Channel { id: string; topic: string; type: string; schemaId: string; encoding: string; fields?: string[]; error?: string; schema?: SchemaInfo; definitionTopic?: string; }
export interface ProjectProtoReport { directoryVersion?:string; name: string; files: number; issues: UiMessage[]; }
export interface MessageRef { file: number; channel: string; chunk: number; entry: number; time: bigint; id: string; }
export type AebLevel = 'LOW' | 'MEDIUM' | 'HIGH';
export type TimelineSource = 'planning' | 'aeb';
export interface IndexedMessage extends MessageRef { usesHeaderClock?: boolean; inspectionPose?: {t?: number; measured?: boolean; x?: number; y?: number; heading?: number}; consumedHeaders?: Record<string, Message>; seq?: number | string; stamp?: number; role: string; state?: string; planningDirection?: HeadingDirection; planningReplan?: boolean; aebLevel?: AebLevel; }
export interface ReplanEndpoint {
  kind: 'single' | 'start' | 'end'; messageId: string; file: number; seq?: number | string; logNs: string;
  target?: { index: number; mode: 'consumed' | 'time' };
}
export interface TimelineMoment {
  messageId: string; segment: number; position: ReplanEndpoint['kind'] | 'middle'; level?: AebLevel; previousLevel?: AebLevel;
}
export interface TimelineEndpoint extends Omit<ReplanEndpoint, 'kind'> {
  kind: TimelineMoment['position']; segment: number; level?: AebLevel; previousLevel?: AebLevel;
}
export interface TimelineEvents { endpoints: TimelineEndpoint[]; byCycle: Record<number, TimelineMoment>; }
export interface TimelineFrame { id: string; file: number; seq?: number | string; logNs: string; t: number; channel?: string; }
export interface TimelineSignalSource { role: string; count: number; }
export interface CycleMeta extends TimelineFrame { index: number; solve?: number; state?: string; hasFault?: boolean; hasBlockingFault?: boolean; previousControlIndex?: number; }
export type StateSample = Pick<CycleMeta, 'file' | 'seq' | 'logNs' | 'state'>;
export interface StateObservation { current: StateSample; previous?: StateSample; }
export interface ObservedStateGraph { states: string[]; transitions: [string, string][]; }
export type TrajectoryKind = 'planning' | 'reference' | 'target';
export type TrajectorySequenceKind = TrajectoryKind | 'integratedPlanning';
export interface TrajectorySource extends IntegrationStatus {
  quality: Quality;
  note: string;
  evidenceOnly?: boolean;
  /** Absolute time represented by t = 0 in this source's preview points. */
  timeBase?: number;
  /** Continuous planning XY support, in local node time, when the source has gaps. */
  coordinateSupport?: [number, number][];
  binding?: 'planningPoints' | 'referencePoints' | 'targetPoints' | 'cilqrInitialState' | 'timeMatchPoint' | 'positionMatchPoint';
  path?: string;
}
export type HeadingBasis = 'planning' | 'vehicle';
export type HeadingDirection = 'forward' | 'reverse';
export interface NodeEvidence {
  breakBefore?: boolean;
  quality: Quality; source: string;
  basis?: HeadingBasis; direction?: HeadingDirection;
  integration?: {input: PlanningInput; dt: number; initial: number; delta: number};
  inputs?:Record<string,number>;
  projection?: import('../analysis/heading/road-headings').RoadProjection;
  rawHeading?: number; rawFrame?: NativeFrame; rawPath?: string;
}
export interface Series extends IntegrationStatus { key: string; label: string; quality: Quality; note: string; t: number[]; values: (number | null)[]; evidence?: NodeEvidence[]; allowXY?: boolean; }
export interface DisplayHeadings {
  series: Series[];
  integrated: Record<IntegrationAnchor, Series[]>;
  controlGear?: HeadingDirection;
}
export interface SpeedSample {
  breakBefore?: boolean;
  t: number; v?: number; quality: Quality; source: string;
  residual?: {reference:number;delta:number};
  step?: {input: PlanningInput; v: number; dt: number};
  recordedJerk?: number; jerk?: number; jerkMethod?: JerkMethod;
}
export interface SpeedIntegral extends IntegrationStatus {
  points: SpeedSample[];
  initial?: { t: number; v: number; a?: number; timeSource: string; vSource: string; aSource: string };
  differences: [number, number][];
}
export interface SpeedSequences {
  planning: SpeedSample[]; reference: SpeedSample[]; target: SpeedSample[];
  integrated: Record<SpeedIntegrationAnchor, SpeedIntegral>;
}
export interface Association { role: string; channel?: string; topic?: string; file?: string; fileIndex?: number; sequence?: number | string; timestamp?: number; headerTimeSec?: number; age?: number; logNs?: string; messageId?: string; stale: boolean; mode: 'consumed' | 'time' | 'missing' | 'ambiguous' | 'recorded'; data?: Message; note?: string; }
export type MpcDiagnosticSchema = { kind: 'legacy' } | { kind: 'tiered'; faults: Record<number, string>; info: Record<number, string> };
export interface FaultEpisode { signal: string; reasons: string; startSec: string; durationSec: string; count: string; detail: string; }
export interface FaultRow {
  source: string; path: string; name: string; value: unknown; component: string; physicalMeaning: string;
  state: 'abnormal' | 'normal' | 'unknown'; bit?: number; level?: string; blocking?: boolean;
  slotGroup?: 'fault' | 'info'; slotId?: string; unit?: string; episode?: FaultEpisode; conflict?: { path: string; value: unknown };
}
export interface FaultFilter { sources: string[]; state: 'all' | 'info' | FaultRow['state']; search: string; blocking?: 'all' | 'yes' | 'no' | 'unknown'; }
export type FaultFormat = 'csv' | 'json';
export interface PredictionState {
  position?: { x: number; y: number; frame: 'map' | 'ego' };
  speed?: number;
  acceleration?: number;
  front?: number;
  rear?: number;
  bodyHeading?: number;
  travelHeading?: number;
  slip?: number;
  bodyCurvature?: number;
}
export interface PredictionPair {
  t: number;
  reference: PredictionState;
  target: PredictionState;
  axleDistances: [number, number];
}
export type SolveValidity = 'success' | 'legacy' | 'failed' | 'idle' | 'conflict' | 'unknown';
export interface CycleSnapshot {
  solveValidity?: SolveValidity;
  meta: CycleMeta; anchor?: Anchor; horizon: number; series: Series[];
  headingDisplay: DisplayHeadings;
  speed: SpeedSequences;
  planningIntegrals: Record<IntegrationAnchor, { origin?: import('../analysis/trajectory/integration-start').IntegrationStart; start?: number; coordinates: import('../analysis/trajectory/cilqr-trajectory').Coordinates; headings: Series[] }>;
  planning: Point[]; integratedPlanning: Point[]; reference: Point[]; target: Point[]; prediction: PredictionPair[]; referenceStart?: number;
  trajectorySources: Record<TrajectorySequenceKind, TrajectorySource>;
  associations: Association[]; faults: FaultRow[]; notes: string[]; raw: Message;
}
export interface CycleView extends Omit<CycleSnapshot, 'raw' | 'associations'> {
  associations: Omit<Association, 'data'>[];
  vehiclePoses?: import('../analysis/localization/vehicle-poses').VehiclePoses;
  controlErrors?: import('../analysis/statistics/control-errors').ControlErrorReading;
  componentStates: Record<string, StateObservation>;
  planningModeValue?: unknown; planningReplan?: boolean; planningReplanValue?: unknown; historyReference: boolean; initialHeading?: number;
}
export interface RecordingMetadata { topics: string[]; firstNs?: string; lastNs?: string }
export interface DatasetInfo { perceptionFrameCount?: number; files: { name: string; size: number; format: string; count: number; failed?: boolean; warnings: UiMessage[]; metadata?: RecordingMetadata }[]; channels: Channel[]; cycles: CycleMeta[]; replans: ReplanEndpoint[]; timelineEvents: Record<TimelineSource, TimelineEvents>; timelineSources?: TimelineSignalSource[]; originNs: string; totalMessages: number; projectProto?: ProjectProtoReport; observedStates?: Record<string, ObservedStateGraph>; }
export type AnalysisTab = 'heading' | 'speed' | 'controlErrors' | 'obstacles' | 'trajectory' | 'localizationPose' | 'trajectorySequence' | 'faults' | 'statistics' | 'runtimeState' | 'timing' | 'cilqrCost' | 'solver';
export type LoadState = 'loading' | 'ready' | 'failed' | 'cancelled';
export interface SelectionState { primary: string | null; pinned: string[]; tab: AnalysisTab | null; frame: 'map' | 'ego'; fullPlanning: boolean; visible: Record<string, boolean>; }
