import {message} from '../../../base/i18n/i18n';
import {
  angleDelta,
  boundsDistance,
  closest,
  egoPoint,
  finite,
  intersects,
  shape,
  validPoint,
  withinGap,
} from './geometry';
import type {
  Evidence,
  FrameContext,
  InspectionEvent,
  InspectionSettings,
  Rule,
  Target,
  XY,
} from './model';

export function lineSummary(lines: XY[][] | undefined, s: InspectionSettings) {
  let points = 0,
    maxLength = 0,
    hasLine = false;
  for (const line of lines ?? []) {
    let previous: XY | undefined,
      count = 0,
      length = 0;
    for (const point of line) {
      if (!validPoint(point)) {
        previous = undefined;
        count = 0;
        length = 0;
        continue;
      }
      if (previous) length += Math.hypot(point[0] - previous[0], point[1] - previous[1]);
      previous = point;
      points++;
      count++;
      maxLength = Math.max(maxLength, length);
      if (count >= s.linePoints && length > s.lineLength) hasLine = true;
    }
  }
  return {points, maxLength, hasLine};
}

function adjacent(a: FrameContext, b: FrameContext, s: InspectionSettings) {
  if (!a.valid || !b.valid || !finite(a.frame.t) || !finite(b.frame.t)) return false;
  if (
    a.frame.topic !== b.frame.topic ||
    (a.frame.fileId === b.frame.fileId &&
      (a.frame.part !== b.frame.part || a.frame.channel !== b.frame.channel))
  )
    return false;
  if (BigInt(b.frame.ns) <= BigInt(a.frame.ns) || !withinGap(a.frame.t, b.frame.t, s.maxFrameGap))
    return false;
  if (!a.sequenceActive || !b.sequenceActive) return true;
  const from = a.frame.seq,
    to = b.frame.seq;
  return (
    typeof from === 'number' &&
    Number.isInteger(from) &&
    from >= 0 &&
    from < 2 ** 32 &&
    to === (from + 1) % 2 ** 32
  );
}

type Details = InspectionEvent['details'];
type Anchor = [FrameContext, string];
function event(
  ctx: FrameContext,
  rule: Rule,
  subtype: string,
  ids: number[],
  details: Details,
  anchors: Anchor[] = [[ctx, '触发帧']],
): InspectionEvent {
  const evidence: Evidence[] = anchors.map(([source, role]) => ({
    frame: source.frame,
    role,
    observations: ids.map((id) => {
      const found = source.byId.get(id);
      if (!found) return {id, duplicate: found === null};
      const {shape: _shape, lines: _lines, poly: _poly, ...raw} = found;
      return {id, target: {...raw, poly: []}};
    }),
  }));
  return {number: '', rule, subtype, ids, frame: ctx.frame, details, evidence, continuity: 0};
}

function inFrame(ctx: FrameContext, s: InspectionSettings, events: InspectionEvent[]) {
  const candidates: Target[] = [];
  for (const o of ctx.objects) {
    if (!o.inside) continue;
    const id = o.id;
    if (o.speed === undefined && s.enabled.velocity) {
      const missing = ['vx', 'vy'].filter((key) => !finite(o[key as 'vx' | 'vy']));
      const hit = event(ctx, 'velocity', '障碍物无速度', id === undefined ? [] : [id], {
        '数组位置（从 1 开始）': o.ordinal + 1,
        缺失或无效分量: missing.join(', '),
        'vx (m/s)': o.vx ?? null,
        'vy (m/s)': o.vy ?? null,
      });
      hit.ordinal = o.ordinal;
      hit.ambiguousId = id === undefined || ctx.byId.get(id) !== o;
      events.push(hit);
    }
    if (id === undefined || ctx.byId.get(id) !== o || o.speed === undefined) continue;
    candidates.push(o);
    if (!s.enabled.prediction || !ctx.prediction || o.predictionState === '预测目标身份不唯一')
      continue;
    const line = lineSummary(o.lines, s),
      moving = o.speed >= s.predictionSpeed;
    if (moving === line.hasLine) {
      if (!moving && line.points) ctx.notes.push(message('低速档预测仅含退化线形'));
      continue;
    }
    const hit = event(ctx, 'prediction', moving ? '运动目标无有效预测线' : '静止目标有预测线', [id], {
      '目标速度 (m/s)': o.speed,
      预测条目: o.predictionState,
      轨迹条数: o.lines?.length ?? 0,
      '有效 XY 点总数': line.points,
      '最长连续折线 (m)': line.maxLength,
      '预测速度阈值 (m/s)': s.predictionSpeed,
    });
    hit.prediction = ctx.prediction;
    events.push(hit);
  }
  if (!s.enabled.conflict) return;
  candidates.sort((a, b) => a.shape!.bounds[0]! - b.shape!.bounds[0]! || a.id! - b.id!);
  for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      let a = candidates[i]!,
        b = candidates[j]!;
      if (b.shape!.bounds[0]! - a.shape!.bounds[2]! > s.pairDistance + 1e-9) break;
      if (
        a.speed! >= s.pairSpeed === b.speed! >= s.pairSpeed ||
        boundsDistance(a.shape!.bounds, b.shape!.bounds) > s.pairDistance + 1e-9
      )
        continue;
      if (a.id! > b.id!) [a, b] = [b, a];
      const gap = closest(a.shape!, b.shape!).distance;
      if (gap <= s.pairDistance + 1e-9)
        events.push(
          event(ctx, 'conflict', '邻近目标动静冲突', [a.id!, b.id!], {
            '两目标净距 (m)': gap,
            '距离阈值 (m)': s.pairDistance,
            '目标 A 速度 (m/s)': a.speed!,
            '目标 B 速度 (m/s)': b.speed!,
            '速度分界 (m/s)': s.pairSpeed,
          }),
        );
    }
  }
}
function jumps(
  prev: FrameContext,
  ctx: FrameContext,
  a: Target,
  b: Target,
  s: InspectionSettings,
  events: InspectionEvent[],
) {
  const anchors: Anchor[] = [
      [prev, '前一帧'],
      [ctx, '当前帧'],
    ],
    ids = [b.id!];
  if (s.enabled.position && b.speed !== undefined) {
    if (finite(a.x) && finite(a.y) && finite(b.x) && finite(b.y)) {
      const limit = b.speed >= s.positionSpeed ? s.movingJump : s.staticJump;
      const delta = Math.hypot(b.x - a.x, b.y - a.y);
      const tolerance =
        4 *
        Number.EPSILON *
        Math.max(1, Math.abs(a.x), Math.abs(a.y), Math.abs(b.x), Math.abs(b.y), limit);
      if (delta - limit > tolerance)
        events.push(
          event(
            ctx,
            'position',
            '位置跳动',
            ids,
            {
              '原始位移 (m)': delta,
              '位移阈值 (m)': limit,
              '目标速度 (m/s)': b.speed,
              '速度分界 (m/s)': s.positionSpeed,
              '帧间隔 (s)': ctx.frame.t! - prev.frame.t!,
            },
            anchors,
          ),
        );
    } else ctx.notes.push(message('位置规则缺少相邻两帧有限 XY'));
  }
  if (s.enabled.heading) {
    if (finite(a.theta) && finite(b.theta)) {
      const delta = (angleDelta(a.theta, b.theta) * 180) / Math.PI;
      if (Math.abs(delta) + 1e-12 >= s.headingJump)
        events.push(
          event(
            ctx,
            'heading',
            '航向跳动',
            ids,
            {
              '有符号最短角差 (°)': delta,
              '航向阈值 (°)': s.headingJump,
            },
            anchors,
          ),
        );
    } else ctx.notes.push(message('航向规则缺少相邻两帧有限航向'));
  }
}

function confirmed(run: FrameContext[], start: number, count: number, id: number, present: boolean) {
  for (let i = start; i < start + count; i++) {
    const ctx = run[i];
    if (!ctx) {
      run[start]!.notes.push(
        message(present ? '近车新目标的后续连续帧不足' : '消失确认需要的后续帧不足'),
      );
      return;
    }
    if (present ? !ctx.byId.get(id)?.inside : ctx.missingId || ctx.byId.has(id)) return;
  }
  return run[start + count - 1];
}
function late(
  run: FrameContext[],
  i: number,
  target: Target,
  prior: FrameContext | undefined,
  s: InspectionSettings,
  events: InspectionEvent[],
) {
  const ctx = run[i]!,
    prev = run[i - 1]!,
    id = target.id!;
  if (
    prev.missingId ||
    prev.byId.has(id) ||
    boundsDistance(ctx.ego!.bounds, target.shape!.bounds) > s.nearDistance + 1e-9
  )
    return;
  const gap = closest(ctx.ego!, target.shape!).distance;
  if (gap > s.nearDistance + 1e-9) return;
  const last = confirmed(run, i, s.lateFrames, id, true);
  if (!last) return;
  const evidence: Anchor[] = [
    [prev, '最后缺失帧'],
    [ctx, prior ? '重新检出帧' : '首次检出帧'],
    [last, '连续检出确认帧'],
  ];
  if (prior) evidence.unshift([prior, '缺失前同 ID 观测']);
  events.push(
    event(
      ctx,
      'late',
      prior ? '近车缺失后重新检出' : '近车首次检出',
      [id],
      {
        '首次车身净距 (m)': gap,
        '近车阈值 (m)': s.nearDistance,
        连续检出帧数: s.lateFrames,
      },
      evidence,
    ),
  );
}
function disappearance(
  run: FrameContext[],
  i: number,
  target: Target,
  s: InspectionSettings,
  events: InspectionEvent[],
) {
  const ctx = run[i]!,
    prev = run[i - 1]!,
    id = target.id!;
  if (ctx.missingId || ctx.byId.has(id)) return;
  const last = confirmed(run, i, s.missingFrames, id, false);
  if (!last) return;
  let start = i - 1;
  while (start > 0 && run[start - 1]!.byId.get(id)?.inside) start--;
  const count = i - start,
    short = count <= s.shortFrames,
    prior = run[start - 1];
  if (short && (!prior || prior.missingId || prior.byId.has(id))) {
    ctx.notes.push(message('短时出现缺少可信的前置空帧，或由检测框外进入'));
    return;
  }
  let vx = target.vx,
    vy = target.vy,
    method = '末帧实录速度外推';
  if (target.speed === undefined) {
    const before = run[i - 2],
      earlier = before?.byId.get(id);
    if (
      before &&
      earlier &&
      finite(earlier.x) &&
      finite(earlier.y) &&
      finite(target.x) &&
      finite(target.y)
    ) {
      const dt = prev.frame.t! - before.frame.t!;
      vx = (target.x - earlier.x) / dt;
      vy = (target.y - earlier.y) / dt;
      method = '相邻位置差估算速度';
    } else {
      vx = 0;
      vy = 0;
      method = '末帧轮廓与缺失帧自车位置';
    }
  }
  for (let j = i; j < i + s.missingFrames; j++) {
    const next = run[j]!,
      dt = next.frame.t! - prev.frame.t!,
      ego = next.ego!;
    const predicted = shape(target.shape!.poly.map(([x, y]) => [x + vx! * dt, y + vy! * dt]));
    if (!intersects(predicted, ego.roi)) {
      ctx.notes.push(message('目标预计离开检测范围'));
      return;
    }
    if (
      predicted.poly.some((p) => {
        const [x, y] = egoPoint(p, ego);
        return Math.abs(x) >= s.roiLength / 2 - 1e-9 || Math.abs(y) >= s.roiWidth / 2 - 1e-9;
      })
    ) {
      ctx.notes.push(message('预计轮廓触及边界'));
      return;
    }
  }
  const evidence: Anchor[] = [];
  if (short && prior) evidence.push([prior, '出现前缺失帧']);
  evidence.push([run[start]!, '本段首次观测帧']);
  if (prev !== run[start]) evidence.push([prev, '消失前最后一帧']);
  evidence.push([ctx, '首次消失帧']);
  if (last !== ctx) evidence.push([last, '连续消失确认帧']);
  events.push(
    event(
      ctx,
      'disappearance',
      short ? '短暂出现后消失' : '已跟踪目标突然消失',
      [id],
      {
        消失前连续观测帧数: count,
        连续缺失帧数: s.missingFrames,
        范围复核方式: method,
      },
      evidence,
    ),
  );
}

/** The look-ahead rules can see only frames within one proven continuous run. */
export async function inspectFrames(
  frames: FrameContext[],
  s: InspectionSettings,
  events: InspectionEvent[],
  firstRun: number,
  checkpoint: () => Promise<void>,
): Promise<number> {
  let segment = firstRun,
    start = 0;
  while (start < frames.length) {
    let end = start + 1;
    while (end < frames.length && adjacent(frames[end - 1]!, frames[end]!, s)) end++;
    const run = frames.slice(start, end),
      history = new Map<number, FrameContext>();
    if (start && frames[start - 1]!.valid && run[0]!.valid)
      run[0]!.notes.push(message('时间、数据块或有效序号不连续'));
    for (const [i, ctx] of run.entries()) {
      if (i % 32 === 0) await checkpoint();
      if (!ctx.valid) continue;
      const before = events.length;
      inFrame(ctx, s, events);
      const prev = run[i - 1];
      if (prev) {
        for (const [id, target] of ctx.byId) {
          if (!target?.inside) continue;
          const earlier = prev.byId.get(id);
          if (earlier?.inside) jumps(prev, ctx, earlier, target, s, events);
          else if (s.enabled.late) late(run, i, target, history.get(id), s, events);
        }
        if (s.enabled.disappearance)
          for (const [id, target] of prev.byId) {
            if (!target?.inside) continue;
            const current = ctx.byId.get(id);
            if (current?.shape && !current.inside)
              ctx.notes.push(message('连续观测的目标已移出检测范围'));
            disappearance(run, i, target, s, events);
          }
      }
      for (const [id, target] of ctx.byId) if (target) history.set(id, ctx);
      for (let k = before; k < events.length; k++) events[k]!.continuity = segment;
    }
    start = end;
    segment++;
  }
  return segment;
}
