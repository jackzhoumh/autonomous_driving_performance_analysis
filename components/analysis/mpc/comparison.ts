import type { RecordedMpc } from './recorded';
import type { MpcSolveResult } from './solver';
import { mpcCostKeys, type MpcCostKey } from './cost';
import { costDelta, finite } from '../../../base/util';

export function compareMpc(record: RecordedMpc, run: MpcSolveResult) {
  const parts: Partial<Record<MpcCostKey, number>> = {}, reasons: Partial<Record<MpcCostKey, string>> = {};
  const s = record.summary;
  const failed = !run.summary.success || s.succeeded === false || s.attempted === false ||
    [s.preparation,s.feedback].some(code => code !== undefined && code !== 0);
  const sameCycle = record.cycle.id === run.cycle.id;
  for (const key of mpcCostKeys) {
    const basis = run.comparisonBasis[key];
    if (failed) reasons[key] = '求解结果无效';
    else if (record.mismatch) reasons[key] = '快照合计与录包值不一致';
    else if (!finite(record.costComponents[key])) reasons[key] = '无数据';
    else if (!sameCycle || basis === 'unknown') reasons[key] = '口径未核实';
    else if (basis === 'different') reasons[key] = '目标口径不同';
    else parts[key] = costDelta(run.summary.costComponents[key],record.costComponents[key]);
  }
  let reason: string | undefined;
  if (failed) reason = '求解结果无效';
  else if (!finite(record.summary.objective)) reason = '无数据';
  else if (record.objectiveLimited) reason = '录包值可能已限幅';
  else if (record.mismatch) reason = '快照合计与录包值不一致';
  else if (!sameCycle || Object.values(run.comparisonBasis).includes('unknown')) reason = '口径未核实';
  else if (Object.values(run.comparisonBasis).includes('different')) reason = '目标口径不同';
  const total = reason ? undefined : costDelta(run.summary.objective,record.summary.objective);
  return { total, reason, parts, reasons };
}
