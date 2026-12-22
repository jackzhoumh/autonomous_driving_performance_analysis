import type {UiMessage} from '../../../base/i18n/i18n';
import {message, UiError} from '../../../base/i18n/i18n';
import type {CycleMeta, HeadingDirection} from '../../contracts/types';

export const ruleNames = {
  position: '位置跳动',
  heading: '航向跳动',
  disappearance: '疑似误检或突然消失',
  late: '疑似漏检或出现过晚',
  conflict: '邻近目标动静冲突',
  prediction: '预测线错误',
  velocity: '障碍物无速度',
} as const;
export type Rule = keyof typeof ruleNames;
export const ruleKeys = Object.keys(ruleNames) as Rule[];
export const parameterNames = {
  roiLength: '检测框长度 (m)',
  roiWidth: '检测框宽度 (m)',
  egoLength: '车身长度 (m)',
  egoWidth: '车身宽度 (m)',
  egoOffsetX: '定位点至车身中心纵向偏移 (m)',
  egoOffsetY: '定位点至车身中心横向偏移 (m)',
  maxFrameGap: '最大感知帧间隔 (s)',
  maxPoseGap: '最大定位插值间隔 (s)',
  segmentGap: '最大分包间隔 (s)',
  positionSpeed: '位置检查动静分界 (m/s)',
  movingJump: '运动位置跳动阈值 (m)',
  staticJump: '静止位置跳动阈值 (m)',
  headingJump: '航向跳动阈值 (°)',
  shortFrames: '短暂出现最多帧数',
  missingFrames: '消失确认帧数',
  lateFrames: '连续检出确认帧数',
  nearDistance: '近车净距阈值 (m)',
  pairDistance: '目标间净距阈值 (m)',
  pairSpeed: '邻近目标动静分界 (m/s)',
  predictionSpeed: '预测动静分界 (m/s)',
  linePoints: '有效预测线最少连续点数',
  lineLength: '有效预测线最小长度 (m)',
} as const;
export type Parameter = keyof typeof parameterNames;
export type InspectionSettings = Record<Parameter, number> & {
  join: boolean;
  enabled: Record<Rule, boolean>;
};
export const defaultInspection: InspectionSettings = {
  enabled: {
    position: true,
    heading: true,
    disappearance: true,
    late: true,
    conflict: true,
    prediction: true,
    velocity: true,
  },
  join: true,
  roiLength: 60,
  roiWidth: 60,
  egoLength: 15,
  egoWidth: 3.2,
  egoOffsetX: 0,
  egoOffsetY: 0,
  maxFrameGap: 0.15,
  maxPoseGap: 0.1,
  segmentGap: 0.15,
  positionSpeed: 0.1,
  movingJump: 2,
  staticJump: 0.2,
  headingJump: 2,
  shortFrames: 1,
  missingFrames: 1,
  lateFrames: 10,
  nearDistance: 20,
  pairDistance: 0.5,
  pairSpeed: 0.1,
  predictionSpeed: 0.1,
  linePoints: 2,
  lineLength: 0,
};
export function inspectionSettings(value?: unknown): InspectionSettings {
  const result = structuredClone(defaultInspection);
  if (value === undefined) return result;
  const fail = (key: string): never => {
    throw new UiError(message('障碍物检查参数无效 {0}', key));
  };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('obstacleInspection');
  const input = value as Record<string, unknown>;
  if ('join' in input) {
    if (typeof input.join !== 'boolean') return fail('join');
    result.join = input.join;
  }
  if ('enabled' in input) {
    if (!input.enabled || typeof input.enabled !== 'object' || Array.isArray(input.enabled))
      return fail('enabled');
    const flags = input.enabled as Record<string, unknown>;
    for (const key of ruleKeys) {
      if (!(key in flags)) continue;
      const flag = flags[key];
      if (typeof flag !== 'boolean') return fail(key);
      result.enabled[key] = flag;
    }
  }
  for (const key of Object.keys(parameterNames) as Parameter[]) {
    if (!(key in input)) continue;
    const n = input[key];
    if (typeof n !== 'number' || !Number.isFinite(n)) return fail(key);
    if (['shortFrames', 'missingFrames', 'lateFrames', 'linePoints'].includes(key)) {
      if (!Number.isSafeInteger(n) || n < (key === 'linePoints' ? 2 : 1)) return fail(key);
    } else if (
      ['egoWidth', 'egoLength', 'roiWidth', 'roiLength', 'maxFrameGap', 'maxPoseGap'].includes(key)
    ) {
      if (n <= 0) return fail(key);
    } else if (key !== 'egoOffsetX' && key !== 'egoOffsetY' && n < 0) return fail(key);
    result[key] = n;
  }
  return result;
}

export type XY = [number, number];
export interface Pose {
  x: number;
  y: number;
  heading: number;
}
export interface Shape {
  poly: XY[];
  bounds: number[];
}
export interface Ego extends Pose, Shape {
  roi: Shape;
}
export interface Obstacle {
  ordinal: number;
  id?: number;
  type?: string | number;
  x?: number;
  y?: number;
  theta?: number;
  vx?: number;
  vy?: number;
  length?: number;
  width?: number;
  poly: XY[];
}
export interface Target extends Obstacle {
  shape?: Shape;
  source?: string;
  inside?: boolean;
  speed?: number;
  lines?: XY[][];
  predictionState: string;
}
export interface FileSpan {
  fileId: number;
  name: string;
  group: string;
  beginNs: string;
  endNs: string;
  isolated: boolean;
  skippedBlocks?: number[];
}
export interface FrameRef {
  id: string;
  fileId: number;
  file: string;
  index: number;
  topic: string;
  ns: string;
  beginNs: string;
  seq?: number | string;
  t?: number;
  part: number;
  channel?: string;
  definition?: string;
}
export interface Catalog {
  files: FileSpan[];
  frames: FrameRef[];
  headerClockCycles?: Set<string>;
}
export type Clock = 'record' | 'sample';
export interface Scene {
  frame: FrameRef;
  ego?: Ego;
  poseSources?: FrameRef[];
  travel?: {direction: HeadingDirection; gear: number | string; source: FrameRef};
  objects: Target[];
  prediction?: FrameRef;
  notes: UiMessage[];
  overlays: {points: XY[]; label: string; kind: 'previous' | 'distance'}[];
}
export interface FrameContext extends Scene {
  byId: Map<number, Target | null>;
  missingId: boolean;
  valid: boolean;
  sequenceActive: boolean;
}
export interface Evidence {
  frame: FrameRef;
  role: string;
  observations: {id: number; target?: Obstacle; duplicate?: boolean}[];
}
export interface InspectionEvent {
  number: string;
  rule: Rule;
  subtype: string;
  frame: FrameRef;
  ids: number[];
  ordinal?: number;
  ambiguousId?: boolean;
  details: Record<string, number | string | null>;
  evidence: Evidence[];
  prediction?: FrameRef;
  continuity: number;
}
export interface Coverage {
  file: string;
  fileId: number;
  reason: UiMessage;
  count: number;
  first?: number;
  last?: number;
}
export interface InspectionResult {
  settings: InspectionSettings;
  events: InspectionEvent[];
  coverage: Coverage[];
  stats: {frames: number; paired: number; checked: number; targets: number; inside: number};
}
export function recordingSegments(files: FileSpan[], settings: InspectionSettings): FileSpan[][] {
  const groups = new Map<string, FileSpan[]>();
  for (const file of files) {
    const members = groups.get(file.group) ?? [];
    members.push(file);
    groups.set(file.group, members);
  }
  const runs: FileSpan[][] = [];
  for (const members of groups.values()) {
    let previous: FileSpan | undefined;
    for (const file of members.sort((a, b) => compareNs(a.beginNs, b.beginNs) || a.fileId - b.fileId)) {
      const gap = previous && Number(BigInt(file.beginNs) - BigInt(previous.endNs)) / 1e9;
      if (
        !settings.join ||
        file.isolated ||
        previous?.isolated ||
        gap === undefined ||
        gap < 0 ||
        gap > settings.segmentGap
      )
        runs.push([]);
      runs[runs.length - 1]!.push(file);
      previous = file;
    }
  }
  return runs;
}
export function compareNs(a: string, b: string) {
  return BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0;
}
export function packageSeconds(ref: Pick<FrameRef, 'ns' | 'beginNs'>) {
  const diff = BigInt(ref.ns) - BigInt(ref.beginNs),
    value = diff < 0n ? -diff : diff;
  return (
    (diff < 0n ? '-' : '') + value / 1000000000n + '.' + String(value % 1000000000n).padStart(9, '0')
  );
}
export function beijingTime(ns: string) {
  const value = BigInt(ns);
  return (
    new Date(Number(value / 1000000n) + 28800000).toISOString().slice(0, 19).replace('T', ' ') +
    '.' +
    String(value % 1000000000n).padStart(9, '0') +
    ' UTC+8'
  );
}
export function alignedFrame(
  catalog: Catalog,
  settings: InspectionSettings,
  cycle: Pick<CycleMeta, 'file' | 'id' | 'logNs' | 'solve'> | undefined,
  clock: Clock,
): {frame?: FrameRef; ambiguous?: boolean} {
  if (!cycle) return {frame: catalog.frames[0]};
  const members = recordingSegments(catalog.files, settings).find((group) =>
    group.some((file) => file.fileId === cycle.file),
  );
  const ids = new Set(members?.map((file) => file.fileId));
  const blocks = catalog.files[cycle.file]?.skippedBlocks;
  const chunk = Number(cycle.id.split(':')[1]);
  const part =
    blocks?.length && Number.isInteger(chunk)
      ? blocks.filter((block) => block < chunk).length
      : undefined;
  const cutoff = clock === 'record' ? BigInt(cycle.logNs) : cycle.solve;
  if (cutoff === undefined) return {};
  let best: FrameRef | undefined,
    latest: number | bigint | undefined,
    ambiguous = false;
  for (const frame of catalog.frames) {
    if (!ids.has(frame.fileId) || (part !== undefined && frame.part !== part)) continue;
    const time = clock === 'record' ? BigInt(frame.ns) : frame.t;
    if (time === undefined || time > cutoff || (latest !== undefined && time < latest)) continue;
    if (time === latest && clock === 'sample') {
      ambiguous = true;
      continue;
    }
    latest = time;
    best = frame;
    ambiguous = false;
  }
  return ambiguous ? {ambiguous} : {frame: best};
}
