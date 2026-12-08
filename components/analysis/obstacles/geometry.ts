import type {Ego, InspectionSettings, Obstacle, Pose, Shape, XY} from './model';

const epsilon = 1e-9;
export const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
export const validPoint = (p: XY) => finite(p[0]) && finite(p[1]);
export const angleDelta = (from: number, to: number) =>
  Math.atan2(Math.sin(to - from), Math.cos(to - from));
const cross = (x: number, y: number, u: number, v: number) => x * v - y * u;
const clamp = (t: number) => Math.max(0, Math.min(1, t));
const same = (a: XY, b: XY) => a[0] === b[0] && a[1] === b[1];

function orientedBox(x: number, y: number, heading: number, length: number, width: number): XY[] {
  const c = Math.cos(heading),
    s = Math.sin(heading),
    u = length / 2,
    v = width / 2;
  return [
    [u, v],
    [u, -v],
    [-u, -v],
    [-u, v],
  ].map(([a, b]) => [x + c * a - s * b, y + s * a + c * b]);
}

export function shape(poly: XY[]): Shape {
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of poly) {
    bounds[0] = Math.min(bounds[0], x);
    bounds[1] = Math.min(bounds[1], y);
    bounds[2] = Math.max(bounds[2], x);
    bounds[3] = Math.max(bounds[3], y);
  }
  return {poly, bounds};
}
export function footprint(o: Obstacle): {shape?: Shape; source?: string} {
  if (o.poly.length >= 3 && o.poly.every(validPoint)) {
    const poly = o.poly.filter((p, i) => !i || !same(p, o.poly[i - 1]!));
    if (poly.length && same(poly[0]!, poly[poly.length - 1]!)) poly.pop();
    if (poly.length >= 3) {
      const [x, y] = poly[0]!;
      let area = 0;
      for (let i = 1; i + 1 < poly.length; i++) {
        const a = poly[i]!,
          b = poly[i + 1]!;
        area += cross(a[0] - x, a[1] - y, b[0] - x, b[1] - y);
      }
      if (Math.abs(area) > 1e-12) return {shape: shape(poly), source: '原始多边形'};
    }
  }
  if (
    finite(o.x) &&
    finite(o.y) &&
    finite(o.theta) &&
    finite(o.length) &&
    o.length > 0 &&
    finite(o.width) &&
    o.width > 0
  ) {
    return {shape: shape(orientedBox(o.x, o.y, o.theta, o.length, o.width)), source: '有向矩形'};
  }
  return {};
}
export function egoAt(pose: Pose, s: InspectionSettings): Ego {
  const h = pose.heading,
    c = Math.cos(h),
    sin = Math.sin(h);
  const x = pose.x + s.egoOffsetX * c - s.egoOffsetY * sin,
    y = pose.y + s.egoOffsetX * sin + s.egoOffsetY * c;
  return {
    x,
    y,
    heading: h,
    ...shape(orientedBox(x, y, h, s.egoLength, s.egoWidth)),
    roi: shape(orientedBox(x, y, h, s.roiLength, s.roiWidth)),
  };
}
export function boundsDistance(a: number[], b: number[]) {
  return Math.hypot(
    Math.max(0, a[0]! - b[2]!, b[0]! - a[2]!),
    Math.max(0, a[1]! - b[3]!, b[1]! - a[3]!),
  );
}
function nearest(p: XY, a: XY, b: XY): XY {
  const dx = b[0] - a[0],
    dy = b[1] - a[1],
    square = dx * dx + dy * dy;
  const t = square ? clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / square) : 0;
  return [a[0] + t * dx, a[1] + t * dy];
}
const distance = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const onSegment = (p: XY, a: XY, b: XY) => distance(p, nearest(p, a, b)) <= epsilon;
function intersection(a: XY, b: XY, c: XY, d: XY): XY | undefined {
  const rx = b[0] - a[0],
    ry = b[1] - a[1],
    sx = d[0] - c[0],
    sy = d[1] - c[1];
  const dx = c[0] - a[0],
    dy = c[1] - a[1],
    denom = cross(rx, ry, sx, sy);
  if (Math.abs(denom) > epsilon) {
    const t = cross(dx, dy, sx, sy) / denom,
      u = cross(dx, dy, rx, ry) / denom;
    if (t >= -epsilon && t <= 1 + epsilon && u >= -epsilon && u <= 1 + epsilon)
      return [a[0] + clamp(t) * rx, a[1] + clamp(t) * ry];
    return;
  }
  if (onSegment(a, c, d)) return a;
  if (onSegment(b, c, d)) return b;
  if (onSegment(c, a, b)) return c;
  if (onSegment(d, a, b)) return d;
}
function contains(p: XY, poly: XY[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j]!,
      b = poly[i]!;
    if (onSegment(p, a, b)) return true;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0])
      inside = !inside;
  }
  return inside;
}
function commonPoint(a: Shape, b: Shape) {
  if (boundsDistance(a.bounds, b.bounds) > epsilon) return;
  if (contains(a.poly[0]!, b.poly)) return a.poly[0];
  if (contains(b.poly[0]!, a.poly)) return b.poly[0];
  for (let i = 0; i < a.poly.length; i++) {
    for (let j = 0; j < b.poly.length; j++) {
      const p = intersection(
        a.poly[i]!,
        a.poly[(i + 1) % a.poly.length]!,
        b.poly[j]!,
        b.poly[(j + 1) % b.poly.length]!,
      );
      if (p) return p;
    }
  }
}
export function intersects(a: Shape, b: Shape) {
  return commonPoint(a, b) !== undefined;
}
export function closest(a: Shape, b: Shape) {
  const common = commonPoint(a, b);
  if (common) return {a: common, b: common, distance: 0};
  const result = {a: a.poly[0]!, b: b.poly[0]!, distance: Infinity};
  for (const reverse of [false, true]) {
    const [points, edges] = reverse ? [b.poly, a.poly] : [a.poly, b.poly];
    for (const p of points!)
      for (let i = 0; i < edges!.length; i++) {
        const q = nearest(p, edges![i]!, edges![(i + 1) % edges!.length]!),
          gap = distance(p, q);
        if (gap < result.distance)
          Object.assign(result, {a: reverse ? q : p, b: reverse ? p : q, distance: gap});
      }
  }
  return result;
}
export function egoPoint([x, y]: XY, e: Pose): XY {
  const c = Math.cos(e.heading),
    s = Math.sin(e.heading);
  return [(x - e.x) * c + (y - e.y) * s, -(x - e.x) * s + (y - e.y) * c];
}
export function pointFromEgo([x, y]: XY, e: Pose): XY {
  const c = Math.cos(e.heading);
  const s = Math.sin(e.heading);
  return [e.x + x * c - y * s, e.y + x * s + y * c];
}
export function withinGap(a: number, b: number, limit: number) {
  const ulp = Math.max(
    Number.MIN_VALUE,
    2 ** (Math.floor(Math.log2(Math.max(Math.abs(a), Math.abs(b), limit))) - 52),
  );
  return b > a && b - a <= limit + 2 * ulp;
}
