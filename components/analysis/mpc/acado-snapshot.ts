import type { AnalysisProfile, Message, Point, SolveValidity } from '../../contracts/types';
import { get } from '../../../base/util';

// Layout of the Century four-wheel steering ACADO export. Each row stays within its own Control message.
export const solverTimes = Array.from({ length: 31 }, (_, i) => i * .1);
const matrices = {
  'acadoVariables.y': [30, 13], 'acadoVariables.yN': [1, 10],
  'acadoWorkspace.Dy': [30, 13], 'acadoWorkspace.DyN': [1, 10],
  'acadoVariables.x': [31, 7], 'acadoVariables.x0': [1, 7], 'acadoVariables.od': [31, 2],
} as const;
const solverMatrices = { ...matrices,
  'acadoVariables.u': [30, 3], 'acadoVariables.W': [30, 13], 'acadoVariables.WN': [10, 10],
  'acadoVariables.lbValues': [30, 3], 'acadoVariables.ubValues': [30, 3],
  'acadoVariables.lbAValues': [30, 10], 'acadoVariables.ubAValues': [30, 10],
} as const;
export type Matrix = keyof typeof solverMatrices;
const layout: Record<string, number> = { ACADO_N: 30, ACADO_NX: 7, ACADO_NY: 13, ACADO_NYN: 10, ACADO_NOD: 2, ACADO_NU: 3 };
const title = /^(acado(?:Variables|Workspace)\.\w+):\s*\(Size\s+(\d+)(?:,\s*Rows\s+(\d+)-(\d+)\s+of\s+(\d+))?\)\s*$/;
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
type Row = number[] | null;
type Block = { matrix: Matrix; start: number; count: number; width: number; open: boolean; values: Row[] };
export interface SolverDump {
  tables: Map<Matrix, Map<number, Row>>;
  fixedInitial: boolean;
  precision?: number;
  warning?: string;
}

/** Parse complete full-table or row-range blocks produced by acado_sprintInformation2. */
export function readSolverDump(raw: unknown, optimization = false): SolverDump {
  const selected = optimization ? solverMatrices : matrices;
  const result: SolverDump = { tables: new Map(), fixedInitial: true };
  if (raw == null) return result;
  const parts = typeof raw === 'string' ? [raw] : raw;
  if (!Array.isArray(parts) || !parts.every(s => typeof s === 'string')) {
    return { ...result, warning: 'ACADO 快照字段应为文本或文本序列' };
  }
  const input = parts.join('\n');
  if (!input.trim()) return result;
  const reject = (why: string): SolverDump => ({ tables: new Map(), fixedInitial: false, warning: why });
  if ((input.match(/Print MPC Internal Information\./g) ?? []).length > 1) return reject('同一消息包含多个 ACADO 快照，无法确定求解批次');
  let pending: Block | undefined;
  let incomplete = false;
  for (const line of input.split('\n')) {
    const content = line.trim();
    if (!content) continue;
    const dimension = /^(ACADO_\w+):\s*(\d+)$/.exec(content);
    if (dimension) {
      const key = dimension[1], n = Number(dimension[2]);
      if (Object.hasOwn(layout, key) && layout[key] !== n) return reject('ACADO 快照的模型维度与当前适配器不匹配');
      if (optimization && ((key === 'ACADO_WEIGHTING_MATRICES_TYPE' && n !== 2) || (key === 'ACADO_NPAC' && n !== 6))) return reject('ACADO 快照的模型维度与当前适配器不匹配');
      if (key === 'ACADO_PRINT_PRECISION' && n <= 17) result.precision = n;
      if (key === 'ACADO_INITIAL_STATE_FIXED') result.fixedInitial = n === 1;
    }
    if (/^acado(?:Variables|Workspace)\./.test(content)) {
      if (pending) incomplete = true;
      pending = undefined;
      const h = title.exec(content);
      if (!h || !Object.hasOwn(selected, h[1])) continue;
      const matrix = h[1] as Matrix, [height, width] = solverMatrices[matrix];
      const start = h[3] ? Number(h[3]) - 1 : 0;
      const end = h[4] ? Number(h[4]) : height;
      if (Number(h[2]) !== height * width || (h[5] && Number(h[5]) !== height) || start < 0 || end > height || start >= end) {
        incomplete = true;
        continue;
      }
      pending = { matrix, start, count: end - start, width, open: false, values: [] };
      continue;
    }
    if (!pending) continue;
    if (content === '[' && !pending.open) { pending.open = true; continue; }
    if (!pending.open) { incomplete = true; pending = undefined; continue; }
    if (content === ']') {
      if (pending.values.length === pending.count) {
        const table = result.tables.get(pending.matrix) ?? new Map<number, Row>();
        pending.values.forEach((row, offset) => {
          const index = pending!.start + offset;
          if (table.has(index)) {
            const previous = table.get(index);
            if (!previous || !row || !row.every((value, i) => Object.is(value, previous[i]))) {
              table.set(index, null);
              incomplete = true;
            }
          } else table.set(index, row);
        });
        result.tables.set(pending.matrix, table);
      } else incomplete = true;
      pending = undefined;
      continue;
    }
    if (pending.values.length >= pending.count) { incomplete = true; pending = undefined; continue; }
    const tokens = content.split(/\s+/);
    if (optimization) for (const token of tokens) {
      const digits = /^[+-]?\d\.(\d*)e[+-]?\d+$/i.exec(token)?.[1].length;
      if (digits !== undefined) result.precision = Math.min(result.precision ?? digits, digits);
    }
    const row = tokens.length === pending.width ? tokens.map(t => decimal.test(t) ? Number(t) : NaN) : null;
    if (!row || row.some(v => !Number.isFinite(v))) incomplete = true;
    pending.values.push(row);
  }
  if (pending || incomplete) result.warning = 'ACADO 快照含残缺、冲突或无效数据，对应值已跳过';
  return result;
}

export function solverIndex(time: number): number | undefined {
  const i = Math.round(time * 10);
  if (i >= 0 && i <= 30 && Math.abs(time - solverTimes[i]) <= 1e-6) return i;
}
export function dumpRow(dump: SolverDump, key: Matrix, index: number): number[] | undefined {
  return dump.tables.get(key)?.get(index) ?? undefined;
}
/** Stage 30 is the terminal output with its own stride and residual. */
export function stageRows(dump: SolverDump, index: number) {
  const terminal = index === 30;
  return {
    ref: dumpRow(dump, terminal ? 'acadoVariables.yN' : 'acadoVariables.y', terminal ? 0 : index),
    residual: dumpRow(dump, terminal ? 'acadoWorkspace.DyN' : 'acadoWorkspace.Dy', terminal ? 0 : index),
    state: dumpRow(dump, 'acadoVariables.x', index),
    od: dumpRow(dump, 'acadoVariables.od', index),
  };
}

export function solveValidity(status: Message | undefined, targets: number): SolveValidity {
  if (status?.attempted === false) return status.succeeded === true ? 'conflict' : 'idle';
  const error = [status?.preparation_status, status?.feedback_status].some(code => code != null && code !== 0);
  if (error && status?.succeeded === true) return 'conflict';
  if (error || status?.succeeded === false) return 'failed';
  if (status?.succeeded === true) return 'success';
  return targets ? 'legacy' : 'unknown';
}

/** Use the same success and time-grid checks for all views of one solver snapshot. */
export function readCurrentSolve(raw: Message, bindings: AnalysisProfile['bindings'], target: Point[], recordedCount: number) {
  const dump = readSolverDump(get(raw, bindings.acadoInformation.path));
  const status = get(raw, bindings.solverStatus.path);
  const attempted = status?.attempted !== false;
  const validity = solveValidity(status, target.length);
  const accepted = validity === 'success' || validity === 'legacy';
  const targetAligned = !recordedCount || (target.length === recordedCount && target.every((point, i) => solverIndex(point.t) === i));
  const useDump = !!dump.tables.size && targetAligned && attempted;
  const hasOutput = useDump && accepted && (dump.tables.has('acadoVariables.x') ||
    (dump.tables.has('acadoVariables.y') && dump.tables.has('acadoWorkspace.Dy')) ||
    (dump.tables.has('acadoVariables.yN') && dump.tables.has('acadoWorkspace.DyN')));
  return { dump, attempted, accepted, validity, targetAligned, useDump, hasOutput };
}
