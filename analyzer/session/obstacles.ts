import {errorNotice, message, type UiMessage} from '../../base/i18n/i18n';
import {lowerBound} from '../../base/util';
import type {IndexedMessage, Message} from '../../components/contracts/types';
import type {RecordedFile} from '../../components/recording/readers';
import type {RecordingTimeIndex} from '../../components/recording/time-index';
import {gearDirection} from '../../components/analysis/heading/display';
import {
  angleDelta,
  closest,
  egoAt,
  finite,
  footprint,
  intersects,
  withinGap,
} from '../../components/analysis/obstacles/geometry';
import {
  compareNs,
  inspectionSettings,
  recordingSegments,
  type Catalog,
  type Coverage,
  type FileSpan,
  type FrameContext,
  type FrameRef,
  type InspectionEvent,
  type InspectionResult,
  type InspectionSettings,
  type Obstacle,
  type Pose,
  type Scene,
  type Target,
  type XY,
} from '../../components/analysis/obstacles/model';
import {inspectFrames, lineSummary} from '../../components/analysis/obstacles/rules';

const obstacleRoles = ['perception', 'prediction', 'localization', 'chassis'] as const;
type Role = (typeof obstacleRoles)[number];
const chassisGearFields = Object.freeze(['gear_location']);
const perceptionFields = Object.freeze([
  'error_code',
  'perception_obstacle.id',
  'perception_obstacle.type',
  'perception_obstacle.position.x',
  'perception_obstacle.position.y',
  'perception_obstacle.velocity.x',
  'perception_obstacle.velocity.y',
  'perception_obstacle.theta',
  'perception_obstacle.length',
  'perception_obstacle.width',
  'perception_obstacle.polygon_point.x',
  'perception_obstacle.polygon_point.y',
]);
const predictionFields = Object.freeze([
  'perception_error_code',
  'prediction_obstacle.perception_obstacle.id',
  'prediction_obstacle.trajectory.trajectory_point.path_point.x',
  'prediction_obstacle.trajectory.trajectory_point.path_point.y',
]);
interface Prediction {
  id?: number;
  lines: XY[][];
}
interface PerceptionData {
  objects: Obstacle[];
  status?: string | number;
  error?: UiMessage;
}
interface PredictionData {
  objects: Prediction[];
  status?: string | number;
  error?: UiMessage;
}
interface RunIndex {
  frames: FrameRef[];
  predictions: FrameRef[];
  chassis: FrameRef[];
  times: Map<number, FrameRef | null>;
  forecast: Map<number, FrameRef | null>;
  poses: {t: number; pose?: Pose; frame: FrameRef}[];
  counters: Set<number>;
}
const goodId = (id: unknown): id is number =>
  typeof id === 'number' && Number.isSafeInteger(id) && id >= 0;
const xy = (point?: Message): XY => [point?.x ?? NaN, point?.y ?? NaN];
const ok = (value: unknown) => value === undefined || value === 0 || value === 'OK';
function unique<T>(items: T[], getKey: (item: T) => number | undefined) {
  const byKey = new Map<number, T | null>();
  for (const item of items) {
    const key = getKey(item);
    if (finite(key)) byKey.set(key, byKey.has(key) ? null : item);
  }
  return byKey;
}
function interpolated(
  run: RunIndex,
  time: number,
  gap: number,
): {pose: Pose; sources: FrameRef[]} | undefined {
  const i = lowerBound(run.poses, time, (p) => p.t),
    next = run.poses[i],
    prev = run.poses[i - 1];
  if (next?.t === time) return next.pose && {pose: next.pose, sources: [next.frame]};
  if (!prev?.pose || !next?.pose || !withinGap(prev.t, next.t, gap)) return;
  const k = (time - prev.t) / (next.t - prev.t),
    a = prev.pose,
    b = next.pose;
  return {
    pose: {
      x: a.x + k * (b.x - a.x),
      y: a.y + k * (b.y - a.y),
      heading: a.heading + k * angleDelta(a.heading, b.heading),
    },
    sources: [prev.frame, next.frame],
  };
}
const physical = (a: IndexedMessage, b: IndexedMessage) =>
  a.file - b.file || a.chunk - b.chunk || a.entry - b.entry;
const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Dataset-owned projections. Both foreground scenes and parameter trials use the same decoded observations. */
export class ObstacleSession {
  readonly catalog: Catalog;
  private readonly refs = new Map<string, IndexedMessage>();
  private readonly framesByFile: Record<Role, FrameRef[][]> = {
    perception: [],
    prediction: [],
    localization: [],
    chassis: [],
  };
  private readonly observations = new Map<string, Promise<PerceptionData>>();
  private readonly forecasts = new Map<string, Promise<PredictionData>>();
  private grouped?: {key: string; runs: RunIndex[]; byFrame: Map<string, RunIndex>};

  constructor(
    private readonly files: RecordedFile[],
    paths: string[],
    timeIndex: RecordingTimeIndex,
    roles: Map<string, IndexedMessage[]>,
    private readonly maxChassisAge: number | undefined,
  ) {
    const spans: FileSpan[] = files.map((file, i) => {
      const path = paths[i] || file.file.name,
        refs = timeIndex.perFile[i]!,
        header = file.recordHeader;
      const bound = (field: string, fallback?: bigint) =>
        String(header && Object.hasOwn(header, field) ? header[field] : (fallback ?? 0n));
      return {
        fileId: i,
        skippedBlocks: file.skippedBlocks,
        name: path,
        group: path.slice(0, Math.max(0, path.lastIndexOf('/'))),
        isolated:
          file.scanFailed ||
          !!file.skippedBlocks.length ||
          file.warnings.some((w) => w.key.includes('不完整数据块')),
        beginNs: bound('begin_time', refs[0]?.time),
        endNs: bound('end_time', refs.at(-1)?.time),
      };
    });
    for (const span of spans)
      if (files.some((f, i) => f.scanFailed && !f.recordHeader && spans[i]!.group === span.group))
        span.isolated = true;
    for (const role of obstacleRoles) {
      const groups = (this.framesByFile[role] = spans.map(() => [] as FrameRef[]));
      for (const ref of [...(roles.get(role) ?? [])].sort(physical)) {
        const file = files[ref.file]!,
          span = spans[ref.file]!,
          ch = file.channels.get(ref.channel)!;
        const part = lowerBound(file.skippedBlocks, ref.chunk, (n) => n),
          group = groups[ref.file]!;
        const t = role === 'localization' ? ref.inspectionPose?.t : ref.stamp;
        group.push({
          id: ref.id,
          channel: ref.channel,
          fileId: ref.file,
          file: span.name,
          index: group.length + 1,
          topic: ch.topic,
          ns: String(ref.time),
          beginNs: span.beginNs,
          seq: ref.seq,
          t,
          part,
          definition: ch.definitionTopic ?? (ch.schema?.source === 'project' ? 'project' : ch.topic),
        });
        this.refs.set(ref.id, ref);
      }
    }
    this.catalog = {
      files: spans,
      frames: this.framesByFile.perception.flat(),
      headerClockCycles: new Set(
        (roles.get('control') ?? []).filter((ref) => ref.usesHeaderClock).map((ref) => ref.id),
      ),
    };
  }
  private groups(settings: InspectionSettings) {
    const key = JSON.stringify([settings.join, settings.segmentGap]);
    if (this.grouped?.key === key) return this.grouped;
    const runs: RunIndex[] = [],
      byFrame = new Map<string, RunIndex>();
    for (const members of recordingSegments(this.catalog.files, settings)) {
      const partitions = new Map<number, Record<Role, FrameRef[]>>();
      for (const member of members)
        for (const role of obstacleRoles) {
          for (const frame of this.framesByFile[role][member.fileId]!) {
            const part = partitions.get(frame.part) ?? {
              perception: [],
              prediction: [],
              localization: [],
              chassis: [],
            };
            part[role].push(frame);
            partitions.set(frame.part, part);
          }
        }
      for (const part of partitions.values()) {
        const poses = new Map<number, RunIndex['poses'][number]>();
        for (const frame of part.localization) {
          if (!finite(frame.t)) continue;
          const p = this.refs.get(frame.id)!.inspectionPose;
          const pose =
            p && finite(p.x) && finite(p.y) && finite(p.heading)
              ? {x: p.x, y: p.y, heading: p.heading}
              : undefined;
          const prior = poses.get(frame.t);
          if (!prior) poses.set(frame.t, {t: frame.t, frame, pose});
          else if (
            !prior.pose ||
            !pose ||
            prior.pose.x !== pose.x ||
            prior.pose.y !== pose.y ||
            prior.pose.heading !== pose.heading
          )
            prior.pose = undefined;
        }
        const seqs = new Map<number, number[]>(),
          combined = new Set<number>();
        for (const f of part.perception)
          if (goodId(f.seq) && f.seq < 2 ** 32) {
            const values = seqs.get(f.fileId) ?? [];
            values.push(f.seq);
            seqs.set(f.fileId, values);
            combined.add(f.seq);
          }
        const counters = new Set(
          [...seqs]
            .filter(([, v]) => new Set(v).size > 1 || (v.length === 1 && combined.size > 1))
            .map(([id]) => id),
        );
        const run: RunIndex = {
          frames: part.perception,
          predictions: part.prediction,
          chassis: part.chassis.sort((a, b) => compareNs(a.ns, b.ns)),
          times: unique(part.perception, (f) => f.t),
          forecast: unique(part.prediction, (f) => f.t),
          poses: [...poses.values()].sort((a, b) => a.t - b.t),
          counters,
        };
        for (const f of run.frames) byFrame.set(f.id, run);
        runs.push(run);
      }
    }
    return (this.grouped = {key, runs, byFrame});
  }
  private perception(frame: FrameRef) {
    let result = this.observations.get(frame.id);
    if (!result) {
      const ref = this.refs.get(frame.id)!,
        file = this.files[ref.file]!;
      result = (async (): Promise<PerceptionData> => {
        try {
          if (!file.hasField(ref.channel, 'perception_obstacle'))
            throw Error('缺少 perception_obstacle 字段');
          const raw = await file.projectedMessage(ref, perceptionFields, true);
          const objects: Obstacle[] = (raw.perception_obstacle ?? []).map(
            (o: Message, ordinal: number) => ({
              ordinal,
              id: goodId(o.id) ? o.id : undefined,
              type: o.type,
              x: o.position?.x,
              y: o.position?.y,
              vx: o.velocity?.x,
              vy: o.velocity?.y,
              theta: o.theta,
              length: o.length,
              width: o.width,
              poly: (o.polygon_point ?? []).map(xy),
            }),
          );
          return {objects, status: file.enumNumber(ref.channel, 'error_code', raw.error_code)};
        } catch (err) {
          return {objects: [], error: errorNotice(err)};
        }
      })();
      this.observations.set(frame.id, result);
    }
    return result;
  }
  private prediction(frame: FrameRef) {
    let result = this.forecasts.get(frame.id);
    if (!result) {
      const ref = this.refs.get(frame.id)!,
        file = this.files[ref.file]!;
      result = (async (): Promise<PredictionData> => {
        try {
          if (!file.hasField(ref.channel, 'prediction_obstacle'))
            throw Error('缺少 prediction_obstacle 字段');
          const raw = await file.projectedMessage(ref, predictionFields, true);
          return {
            status: file.enumNumber(ref.channel, 'perception_error_code', raw.perception_error_code),
            objects: (raw.prediction_obstacle ?? []).map((o: Message) => ({
              id: goodId(o.perception_obstacle?.id) ? o.perception_obstacle.id : undefined,
              lines: (o.trajectory ?? []).map((line: Message) =>
                (line.trajectory_point ?? []).map((p: Message) => xy(p.path_point)),
              ),
            })),
          };
        } catch (err) {
          return {objects: [], error: errorNotice(err)};
        }
      })();
      this.forecasts.set(frame.id, result);
    }
    return result;
  }
  private async context(frame: FrameRef, run: RunIndex, s: InspectionSettings): Promise<FrameContext> {
    const observed = await this.perception(frame),
      notes: UiMessage[] = [];
    const goodTime = finite(frame.t) && !!run.times.get(frame.t);
    const reliable = goodTime && !observed.error && ok(observed.status);
    const pose = reliable ? interpolated(run, frame.t!, s.maxPoseGap) : undefined;
    const ego = pose && egoAt(pose.pose, s);
    if (observed.error) notes.push(message('感知消息无法解码 {0}', observed.error));
    else if (!ok(observed.status)) notes.push(message('感知错误码 {0}', String(observed.status)));
    else if (!goodTime) notes.push(message('缺少或重复感知采样时间'));
    else if (!ego) notes.push(message('定位缺失、冲突或超出插值时间窗'));
    const match = reliable ? run.forecast.get(frame.t!) : undefined;
    const pred = match ? await this.prediction(match) : undefined;
    const paired = match && pred && !pred.error && ok(pred.status) ? match : undefined;
    if (reliable && !paired && s.enabled.prediction) {
      if (pred?.error) notes.push(message('预测消息无法解码 {0}', pred.error));
      else if (pred && !ok(pred.status)) notes.push(message('预测感知错误码 {0}', String(pred.status)));
      else
        notes.push(message(match === null ? '同一采样时刻存在多个预测帧' : '缺少同一采样时刻的预测帧'));
    }
    const entries = paired ? pred!.objects : [],
      byPred = unique(entries, (o) => o.id);
    const unknownPred = entries.some((o) => o.id === undefined);
    if (unknownPred) notes.push(message('预测帧含未知目标 ID'));
    if ([...byPred.values()].includes(null)) notes.push(message('预测帧内目标 ID 重复'));
    const objects: Target[] = observed.objects.map((o) => {
      const geometry = footprint(o),
        entry = o.id === undefined ? undefined : byPred.get(o.id);
      const lines = entry?.lines,
        speed = finite(o.vx) && finite(o.vy) ? Math.hypot(o.vx, o.vy) : undefined;
      const summary = lineSummary(lines, s);
      const predictionState = !paired
        ? '预测帧不可用'
        : entry === null || o.id === undefined || (!entry && unknownPred)
          ? '预测目标身份不唯一'
          : !entry
            ? '同帧缺目标条目'
            : !summary.points
              ? '空轨迹或无有效点'
              : summary.hasLine
                ? '具有实际线段'
                : '预测点未构成有效线段';
      return {
        ...o,
        ...geometry,
        speed,
        inside: ego && geometry.shape ? intersects(ego.roi, geometry.shape) : undefined,
        lines,
        predictionState,
      };
    });
    const byId = unique(objects, (o) => o.id),
      missingId = objects.some((o) => o.id === undefined);
    for (const o of objects) {
      if (o.id === undefined) notes.push(message('障碍物 ID 缺失或无效'));
      if (!o.shape) notes.push(message('障碍物缺少可用轮廓'));
    }
    for (const item of byId.values()) if (item === null) notes.push(message('同帧重复障碍物 ID'));
    return {
      frame,
      objects,
      ego,
      poseSources: pose?.sources,
      prediction: paired,
      notes,
      overlays: [],
      byId,
      missingId,
      valid: !!ego,
      sequenceActive: run.counters.has(frame.fileId),
    };
  }
  private async travel(frame: FrameRef, run: RunIndex): Promise<Scene['travel']> {
    if (this.maxChassisAge === undefined) return;
    const frames = run.chassis;
    const time = BigInt(frame.ns);
    let lo = 0;
    let hi = frames.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (BigInt(frames[mid]!.ns) <= time) lo = mid + 1;
      else hi = mid;
    }
    const source = frames[lo - 1];
    if (!source || Number(time - BigInt(source.ns)) / 1e9 > this.maxChassisAge) return;

    const readGear = async (ref: FrameRef): Promise<unknown> =>
      (await this.files[ref.fileId]!.projectedMessage(this.refs.get(ref.id)!, chassisGearFields)).gear_location;
    try {
      const gear = await readGear(source);
      if (typeof gear !== 'string' && typeof gear !== 'number') return;
      const direction = gearDirection(gear);
      if (!direction) return;
      for (let i = lo - 2; i >= 0 && frames[i]!.ns === source.ns; i--) {
        if (await readGear(frames[i]!) !== gear) return;
      }
      return {direction, gear, source};
    } catch {
      // An unreadable gear sample leaves the direction unavailable for this frame.
      return;
    }
  }
  async scene(id: string, settings: InspectionSettings, event?: InspectionEvent): Promise<Scene> {
    const groups = this.groups(settings),
      run = groups.byFrame.get(id);
    const frame = run?.frames.find((f) => f.id === id);
    if (!frame || !run) throw Error('感知帧不存在');
    const {
      frame: meta,
      objects,
      ego,
      poseSources,
      prediction,
      notes,
      overlays,
    } = await this.context(frame, run, settings);
    if (event) {
      const ids = event.ids,
        item = objects.find((o) => o.id === ids[0]);
      const before = event.evidence.find((e) => e.role === '前一帧');
      if (before && (meta.id === event.frame.id || meta.id === before.frame.id)) {
        const prior = (await this.perception(before.frame)).objects.find((o) => o.id === ids[0]);
        const current = (await this.perception(event.frame)).objects.find((o) => o.id === ids[0]);
        const poly = prior && footprint(prior).shape?.poly;
        if (poly) overlays.push({points: [...poly, poly[0]!], label: '前帧轮廓', kind: 'previous'});
        if (
          event.rule === 'position' &&
          prior &&
          current &&
          finite(prior.x) &&
          finite(prior.y) &&
          finite(current.x) &&
          finite(current.y)
        ) {
          overlays.push({
            points: [
              [prior.x, prior.y],
              [current.x, current.y],
            ],
            label: '两帧位移',
            kind: 'distance',
          });
        }
      }
      if (event.rule === 'late' || event.rule === 'disappearance') {
        const source =
          event.rule === 'late'
            ? event.frame
            : event.evidence.filter((e) => ['本段首次观测帧', '消失前最后一帧'].includes(e.role)).at(-1)
                ?.frame;
        if (!item && source) {
          const obstacle = (await this.perception(source)).objects.find((o) => o.id === ids[0]);
          const poly = obstacle && footprint(obstacle).shape?.poly;
          if (poly) overlays.push({points: [...poly, poly[0]!], label: '证据轮廓', kind: 'previous'});
        }
      }
      const other =
        event.rule === 'conflict'
          ? objects.find((o) => o.id === ids[1])?.shape
          : event.rule === 'late'
            ? ego
            : undefined;
      if (item?.shape && other) {
        const near = closest(item.shape, other);
        overlays.push({points: [near.a, near.b], label: '最近边缘连线', kind: 'distance'});
      }
    }
    const travel = ego && await this.travel(meta, run);
    return {frame: meta, objects, ego, poseSources, travel, prediction, notes, overlays};
  }
  async check(
    input: InspectionSettings,
    progress: (fraction: number) => void,
    cancelled: () => boolean,
  ): Promise<InspectionResult> {
    const settings = inspectionSettings(input),
      events: InspectionEvent[] = [],
      coverage = new Map<string, Coverage>();
    const stats = {frames: this.catalog.frames.length, paired: 0, checked: 0, targets: 0, inside: 0};
    const add = (file: FileSpan, reason: UiMessage, frame?: number) => {
      const key = JSON.stringify([file.fileId, reason]),
        row = coverage.get(key) ?? {file: file.name, fileId: file.fileId, reason, count: 0};
      row.count++;
      if (frame !== undefined) {
        row.first ??= frame;
        row.last = frame;
      }
      coverage.set(key, row);
    };
    for (const file of this.catalog.files)
      for (const warning of this.files[file.fileId]!.warnings) add(file, warning);
    const checkpoint = async () => {
      await yieldTask();
      if (cancelled()) throw Error('操作已取消');
    };
    let processed = 0,
      segment = 0;
    for (const run of this.groups(settings).runs) {
      const contexts: FrameContext[] = [];
      for (const frame of run.frames) {
        if (processed % 32 === 0) {
          await checkpoint();
          progress(processed / Math.max(1, stats.frames));
        }
        const ctx = await this.context(frame, run, settings);
        contexts.push(ctx);
        processed++;
        if (ctx.prediction) stats.paired++;
        if (ctx.valid) stats.checked++;
        stats.targets += ctx.objects.length;
        stats.inside += ctx.objects.filter((o) => o.inside).length;
      }
      segment = await inspectFrames(contexts, settings, events, segment, checkpoint);
      for (const ctx of contexts)
        for (const note of ctx.notes) add(this.catalog.files[ctx.frame.fileId]!, note, ctx.frame.index);
      for (const pred of run.predictions)
        if (!finite(pred.t) || !run.times.has(pred.t))
          add(this.catalog.files[pred.fileId]!, message('预测帧无同刻感知帧'));
    }
    await checkpoint();
    events.sort(
      (a, b) =>
        compareNs(a.frame.ns, b.frame.ns) ||
        a.frame.fileId - b.frame.fileId ||
        a.frame.index - b.frame.index,
    );
    events.forEach((e, i) => (e.number = 'E' + String(i + 1).padStart(6, '0')));
    progress(1);
    return {events, coverage: [...coverage.values()], stats, settings};
  }
}
