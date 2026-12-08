import type {Point} from '../../components/contracts/types';
import {finite, interpolate, lowerBound, sample, wrap} from '../../base/util';

/** Matches the production station-based crab body reference in either angular convention. */
export function reconstructReference(planning: Point[], times: number[], diagonal: boolean, reverse: boolean, notes?: string[]) {
  const reference = times.map(t => sample(planning, t) ?? { t });
  if (diagonal) {
    const groups: Point[] = [];
    let invalid = false;
    for (const q of planning) {
      if (!finite(q.station) || !finite(q.body)) { invalid = true; break; }
      const prev = groups.at(-1);
      if (prev && q.station < prev.station! - 1e-6) { invalid = true; break; }
      if (prev && q.station - prev.station! <= 1e-6) { if (Math.abs(wrap(q.body - prev.body!)) > 1e-6) invalid = true; continue; }
      groups.push(q);
    }
    for (const q of reference) {
      if (invalid || !finite(q.station) || !groups.length) { q.body = undefined; continue; }
      if (groups.length === 1) { q.body = groups[0]!.body; q.bodyKappa = 0; continue; }
      let index = lowerBound(groups, q.station + 1e-12, a => a.station!) - 1;
      index = Math.max(0, Math.min(index, groups.length - 2));
      const a = groups[index]!, z = groups[index + 1]!, ds = z.station! - a.station!;
      q.body = interpolate(a.body, z.body, Math.max(0, Math.min(1, (q.station - a.station!) / ds)), true);
      q.bodyKappa = (reverse ? -1 : 1) * wrap(z.body! - a.body!) / ds;
    }
    if (invalid) notes?.push('逐点斜行参考缺失或里程与车身航向不一致，无法重建车身参考。');
  } else for (const q of reference) q.bodyKappa = finite(q.kappa) ? (reverse ? -q.kappa : q.kappa) : undefined;
  return reference;
}
