// Stage outputs in ACADO's LSQ order. The terminal node uses the first ten.
export const mpcCostTerms = {
  x: '纵向位置', y: '横向位置', body: '车身航向', slip: '侧偏角',
  speed: '速度', acceleration: '加速度', frontAngle: '前轮转角', rearAngle: '后轮转角',
  common: '共同转角', differential: '差动转角', jerk: '加加速度',
  frontRate: '前轮转角变化率', rearRate: '后轮转角变化率',
} as const;
export type MpcCostKey = keyof typeof mpcCostTerms;
export const mpcCostKeys = Object.keys(mpcCostTerms) as MpcCostKey[];

export function mpcOutputs(x: ArrayLike<number> | undefined, u: ArrayLike<number> | undefined, lf?: number, lr?: number) {
  const front = x?.[5], rear = x?.[6];
  const steer = front !== undefined && rear !== undefined;
  const slip = steer && lf !== undefined && lr !== undefined && lf > 0 && lr > 0
    ? Math.atan((lr * Math.tan(front) + lf * Math.tan(rear)) / (lf + lr)) : undefined;
  return [x?.[0], x?.[1], x?.[2], slip, x?.[3], x?.[4], front, rear,
    steer ? (front + rear) / 2 : undefined, steer ? (front - rear) / 2 : undefined, u?.[0], u?.[1], u?.[2]];
}

export function mpcCostComponents(states: Float64Array, controls: Float64Array,
  reference: readonly (readonly number[])[], weights: readonly number[] | readonly number[][],
  frontLength: number | readonly number[][], rearLength?: number) {
  const totals = Array<number>(mpcCostKeys.length).fill(0);
  for (const [node, target] of reference.entries()) {
    const offset = node * 7;
    const [lf, lr] = typeof frontLength === 'number' ? [frontLength, rearLength!] : frontLength[node]!;
    const outputs = mpcOutputs(states.subarray(offset, offset + 7), controls.subarray(node * 3, node * 3 + 3), lf, lr);
    const stageWeights = Array.isArray(weights[node]) ? weights[node] as readonly number[] : weights as readonly number[];
    for (let k = 0; k < (node + 1 === reference.length ? 10 : 13); k++) {
      totals[k] += .5 * (outputs[k]! - target[k]!) ** 2 * stageWeights[k]!;
    }
  }
  return Object.fromEntries(mpcCostKeys.map((key, k) => [key, totals[k]!])) as Record<MpcCostKey, number>;
}
