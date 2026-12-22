import {vec2} from 'gl-matrix';
import type { Anchor, Binding, Message, Point } from './types';
export const TAU = Math.PI * 2;
export const wrap = (x: number): number => Math.atan2(Math.sin(x), Math.cos(x));
export const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
export function costDelta(current?: number, previous?: number) {
  if (!finite(current) || !finite(previous)) return undefined;
  const delta = current - previous;
  return finite(delta) ? delta : undefined;
}
export function costSumMismatch(total: number | undefined, parts: (number | undefined)[]) {
  if (!finite(total) || !parts.every(finite)) return false;
  const sum = parts.reduce((a, b) => a + b, 0);
  const scale = parts.reduce((a, b) => a + Math.abs(b), 0);
  return !finite(sum) || Math.abs(sum - total) > 32 * Number.EPSILON * Math.max(1, scale, Math.abs(total));
}
const fieldPaths = new Map<string, string[]>();
const scales: Record<string, number> = { deg: Math.PI / 180, 'deg/s': Math.PI / 180, rad: 1, ms: 1e-3, ns: 1e-9, s: 1, cm: 1e-2, mm: 1e-3, m: 1 };
export function get(root: unknown, path: string): any {
  if (!path) return undefined;
  let parts = fieldPaths.get(path);
  if (!parts) {
    parts = path.replace(/\[(\d+)\]/g, '.$1').split('.');
    if (parts.some(key => key === '__proto__' || key === 'constructor' || key === 'prototype')) return undefined;
    if (fieldPaths.size >= 4096) fieldPaths.clear();
    fieldPaths.set(path, parts);
  }
  let value: any = root;
  for (const key of parts) {
    if (value == null || !Object.prototype.hasOwnProperty.call(value, key)) return undefined;
    value = value[key];
  }
  return value;
}
export function num(root: Message | undefined, binding?: Pick<Binding, 'path' | 'unit'>): number | undefined {
  if (!root || !binding?.path) return undefined;
  const raw = get(root, binding.path);
  if (typeof raw !== 'number' && !(typeof raw === 'string' && raw.trim())) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  return n * (scales[binding.unit] ?? 1);
}
// A subtraction of two rounded epoch clocks can lose one ulp of the larger clock.
// Never use this allowance to identify two physical messages or relax header matching.
export function clockPrecision(a: number, b: number) {
  return Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b));
}
export function validInterval(now: number, before: number, maxAge: number) {
  const dt = now - before;
  return dt > 0 && maxAge > 0 && dt <= maxAge + clockPrecision(now, before);
}
export function lowerBound<T>(items: readonly T[], value: number, key: (v: T) => number): number {
  let lo = 0, hi = items.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (key(items[mid]!) < value) lo = mid + 1; else hi = mid; }
  return lo;
}
export function interpolate(a: number | undefined, b: number | undefined, f: number, angular = false): number | undefined {
  if (!finite(a) || !finite(b)) return undefined;
  return angular ? wrap(a + f * wrap(b - a)) : a + f * (b - a);
}
const sampledFields = ['x', 'y', 'body', 'travel', 'station', 'speed', 'acceleration', 'jerk', 'kappa'] as const;
export function sample(points: Point[], time: number): Point | undefined {
  if (!finite(time) || !points.length || time < points[0]!.t - 1e-6 || time > points.at(-1)!.t + 1e-6) return undefined;
  const right = lowerBound(points, time, p => p.t);
  if (right === points.length) return {...points[right - 1]!, t: time};
  const b = points[right]!;
  if (right === 0 || b.t === time) return {...b, t: time};
  const a = points[right - 1]!, dt = b.t - a.t;
  if (b.breakBefore || dt <= 1e-9) return undefined;
  const f = Math.max(0, Math.min(1, (time - a.t) / dt));
  const result: Point = {t: time};
  for (const field of sampledFields) {
    result[field] = interpolate(a[field], b[field], f, field === 'body' || field === 'travel');
  }
  return result;
}
export function toMap(point: Point, frame: string, anchor?: Anchor): Point {
  if (frame !== 'ego') return { ...point };
  if (!anchor) return { t: point.t };
  const c = Math.cos(anchor.heading), s = Math.sin(anchor.heading);
  const xy = finite(point.x) && finite(point.y) ?
    vec2.transformMat2d([0,0],[point.x,point.y],[c,s,-s,c,anchor.x,anchor.y]) : undefined;
  return { ...point, x:xy?.[0], y:xy?.[1],
    body: finite(point.body) ? wrap(point.body + anchor.heading) : undefined,
    travel: finite(point.travel) ? wrap(point.travel + anchor.heading) : undefined };
}
export function toEgo(point: Point, anchor: Anchor): Point {
  const c = Math.cos(anchor.heading), s = Math.sin(anchor.heading);
  const dx = (point.x ?? NaN) - anchor.x, dy = (point.y ?? NaN) - anchor.y;
  // Subtract the origin in double precision before applying a local rotation.
  const xy = finite(dx) && finite(dy) ? vec2.transformMat2d([0,0],[dx,dy],[c,-s,s,c,0,0]) : undefined;
  return { ...point, x:xy?.[0], y:xy?.[1],
    body: finite(point.body) ? wrap(point.body - anchor.heading) : undefined, travel: finite(point.travel) ? wrap(point.travel - anchor.heading) : undefined };
}
export function unwrap(values: (number | null)[], origin: number): (number | null)[] {
  let previous: number | undefined;
  return values.map(v => { if (!finite(v)) { previous = undefined; return null; } const n = previous == null ? origin + wrap(v - origin) : previous + wrap(v - previous); previous = n; return n; });
}
export function tangent(points: Point[]): (number | undefined)[] {
  return points.map((p, i) => {
    if (points.length < 2) return undefined;
    let x = 0, y = 0;
    const indices = points.length === 2 ? [0, 1] : i === 0 ? [0, 1, 2] : i === points.length - 1 ? [i - 2, i - 1, i] : [i - 1, i, i + 1];
    for (const j of indices) {
      const q = points[j]!;
      if (!finite(q.x) || !finite(q.y)) return undefined;
      let weight = 0;
      for (const m of indices) if (m !== j) {
        let term = 1 / (q.t - points[m]!.t);
        for (const k of indices) if (k !== j && k !== m) term *= (p.t - points[k]!.t) / (q.t - points[k]!.t);
        weight += term;
      }
      // Subtract the current point to avoid cancellation of large map coordinates.
      x += weight * (q.x - (p.x ?? 0)); y += weight * (q.y - (p.y ?? 0));
    }
    return Number.isFinite(x + y) && Math.hypot(x, y) > 1e-6 ? Math.atan2(y, x) : undefined;
  });
}
export const predictionZeroLimitSec = 0.05;

/** Selects the valid point with |t| < 0.05 s and minimum |t|; earlier point wins ties. */
export function zeroTimeNode<T extends { t?: number }>(
    points: readonly T[],
    valid: (point: T) => boolean,
): T | undefined {
  let best: T | undefined;
  let bestError = predictionZeroLimitSec;
  for (const point of points) {
    if (!finite(point.t) || !valid(point)) continue;
    const error = Math.abs(point.t);
    if (error < bestError) {
      bestError = error;
      best = point;
    }
  }
  return best;
}

/** Retains [min(0, t_zero ?? 0), horizon + 1e-6] so negative near-zero winners stay consistent. */
export function predictionHorizonScope<T extends { t: number }>(
    points: readonly T[],
    horizon: number,
    valid: (point: T) => boolean,
): T[] {
  if (!points.length) return [];
  const zero = zeroTimeNode(points, valid);
  const start = zero ? Math.min(0, zero.t) : 0;
  return points.filter(point => point.t >= start && point.t <= horizon + 1e-6);
}

/** Extends the [0, horizon] time axis leftward only when a visible point lies in (-0.05, 0). */
export function predictionTimeRange(
    curves: readonly { points: readonly { x: number; y: number }[] }[],
    horizon: number,
): [number, number] {
  let start = 0;
  for (const curve of curves) {
    for (const point of curve.points) {
      if (finite(point.x) && finite(point.y) && point.x < start) start = point.x;
    }
  }
  return [start, horizon];
}

export function json(value: unknown, space = 2): string { return JSON.stringify(value, (_k, v) => typeof v === 'bigint' || typeof v === 'number' && !Number.isFinite(v) ? String(v) : v, space); }
export function stats(values: (number | undefined | null)[]): Record<string, number> {
  const a = values.filter(finite); if (!a.length) return { count: 0 };
  const mean = a.reduce((s, x) => s + x, 0) / a.length;
  return { count: a.length, min: a.reduce((s, x) => Math.min(s, x), Infinity), max: a.reduce((s, x) => Math.max(s, x), -Infinity), mean, rms: Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length), std: Math.sqrt(a.reduce((s, x) => s + (x - mean) ** 2, 0) / a.length) };
}
