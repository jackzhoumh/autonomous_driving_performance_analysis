import type { Point, TrajectorySource } from '../../contracts/types';
import { finite, lowerBound } from '../../../base/util';
import type { IntegrationStart } from './integration-start';

/** Constant initial acceleration and curvature rate on the recorded planning time grid. */
export function integratePlanningCoordinates(origin: IntegrationStart, planning: Point[], horizon: number): { points: Point[]; source: TrajectorySource } {
  const { path, binding, point, motion } = origin;
  const unavailable = (note: string) => ({ points: [], source: { quality: 'unavailable' as const, note, binding, path } });
  if (!point || !motion) return unavailable(origin.issue!);
  const { x: x0, y: y0, t: start } = point, { v, a, kappa, dkappa, direction } = motion;
  if (!finite(x0) || !finite(y0) || !finite(direction) || (binding === 'cilqrInitialState' && !finite(point.body))) {
    return unavailable('积分起点缺少有效的平面位置或航向。');
  }
  const end = Math.min(horizon, planning.at(-1)!.t);
  if (end < Math.max(0, start)) return unavailable('所选预测域内没有可绘制的规划积分节点。');
  const source: TrajectorySource = { quality: 'reconstructed', binding, path, note: '从所选起点按初始加速度和曲率变化率积分平面坐标。' };
  if (end === start) return { points: [{ t: start, x: x0, y: y0 }], source };
  if (!finite(v) || !finite(a) || !finite(kappa) || !finite(dkappa)) return unavailable('积分起点缺少有效的车速、加速度、曲率或时间曲率变化率。');
  const times = planning.filter(p => p.t > start && p.t < end).map(p => p.t);
  if (start < 0 && end > 0) {
    const i = lowerBound(times, 0, t => t);
    if (times[i] !== 0) times.splice(i, 0, 0);
  }
  if (end > start) times.push(end);

  // Constant acceleration and curvature rate give the exact heading polynomial.
  // Integrate the two map velocity components with Simpson's rule on each interval.
  const linear = v * kappa;
  const quadratic = (v * dkappa + a * kappa) / 2;
  const cubic = a * dkappa / 3;
  const velocity = (time: number): [number, number] => {
    const elapsed = time - start;
    const speed = v + a * elapsed;
    const heading = direction + elapsed * (linear + elapsed * (quadratic + elapsed * cubic));
    return [speed * Math.cos(heading), speed * Math.sin(heading)];
  };
  const points: Point[] = start >= 0 ? [{ t: start, x: x0, y: y0 }] : [];
  let x = x0, y = y0, previous = start, [vx, vy] = velocity(previous);
  for (const time of times) {
    const dt = time - previous;
    const [mx, my] = velocity(previous + dt / 2);
    const [ex, ey] = velocity(time);
    x += (dt / 6) * (vx + 4 * mx + ex);
    y += (dt / 6) * (vy + 4 * my + ey);
    if (!finite(x) || !finite(y)) return unavailable('规划积分结果超出有效数值范围。');
    if (time >= 0) points.push({ t: time, x, y });
    previous = time;
    vx = ex;
    vy = ey;
  }
  return { points, source };
}
