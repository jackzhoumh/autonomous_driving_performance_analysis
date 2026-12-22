import type {Point, TrajectorySource} from '../../contracts/types';
import {finite} from '../../../base/util';
import {planarInput, segmentTimes, type PlanningInput, type PlanningWindow} from './planning-motion';

export interface CoordinateStep {
  input: PlanningInput;
  dt: number;
  fromX: number;
  fromY: number;
  vx: number;
  vy: number;
  mx: number;
  my: number;
  ex: number;
  ey: number;
}
export interface Coordinates {
  points: Point[];
  source: TrajectorySource;
  steps: (CoordinateStep | undefined)[];
}

/** Only position carries over. Each displacement starts along the recorded travel axis. */
export function integratePlanningCoordinates(window: PlanningWindow): Coordinates {
  const {path, binding, point} = window.origin;
  const points: Point[] = [], steps: Coordinates['steps'] = [];
  const finish = (issue?: string, stoppedAt?: number): Coordinates => ({
    points, steps, source: {
      quality: points.length ? 'reconstructed' : 'unavailable', binding, path, issue, stoppedAt,
      note: issue ?? '按段首运动状态和实际步长，用辛普森公式累加地图位移。',
    },
  });
  if (!point || (window.issue && window.stoppedAt === undefined)) return finish(window.issue);
  if (!finite(point.x) || !finite(point.y)) return finish('积分起点缺少有效的平面位置或航向。');
  let x = point.x, y = point.y;
  if (point.t >= 0) points.push({t: point.t, x, y});
  for (const {input, end} of window.intervals) {
    const {direction, t} = input;
    if (!finite(direction)) return finish('段首缺少有效轨迹方向。', t);
    const motion = planarInput(input);
    if (!motion.speed) return finish(motion.issue, t);
    const velocity = (dt: number): [number, number] => {
      const theta = direction + motion.deltaHeading(dt), v = motion.speed(dt);
      return [v * Math.cos(theta), v * Math.sin(theta)];
    };
    const [vx, vy] = velocity(0);
    const fromX = x, fromY = y;
    for (const time of segmentTimes(t, end)) {
      const dt = time - t;
      const [mx, my] = velocity(dt / 2), [ex, ey] = velocity(dt);
      x = fromX + dt / 6 * (vx + 4 * mx + ex);
      y = fromY + dt / 6 * (vy + 4 * my + ey);
      if (!finite(x) || !finite(y)) return finish('规划积分结果超出有效数值范围。', points.at(-1)?.t ?? t);
      if (time >= 0) {
        steps[points.length] = {input, dt, fromX, fromY, vx, vy, mx, my, ex, ey};
        points.push({t: time, x, y});
      }
    }
  }
  return finish(window.issue, window.stoppedAt);
}
