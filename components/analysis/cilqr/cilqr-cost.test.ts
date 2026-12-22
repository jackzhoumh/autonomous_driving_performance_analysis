import test from 'node:test';
import assert from 'node:assert/strict';
import { costDelta, costKeys, inconsistentCost, recordedCosts, selectableCostIterations, CilqrCostIndex } from './cost';
import { AnalysisEngine } from '../../../analyzer/session/engine';
import { DEFAULT_PROFILE } from '../../../analyzer/common/profile';
import { cilqrCostFixture } from '../../../testing/fixtures/cilqr-cost';
import type { Association, IndexedMessage, Message } from '../../contracts/types';

test('retained cost uses each recorded evaluation, preserves zero, gaps and the signed delta', async () => {
  const fixture = await cilqrCostFixture();
  const engine = new AnalysisEngine(DEFAULT_PROFILE);
  const data = await engine.open([Object.assign(fixture, { name: 'cost.mcap' })], () => {});
  const read = (i: number) => engine.cilqrCost(data.cycles[i]!.id);
  const fresh = await read(0);
  assert.equal(fresh.match, '规划帧序号匹配');
  assert.deepEqual(await read(1), fresh);
  assert.deepEqual(selectableCostIterations(fresh), [0, 1, 2, 3]);
  assert.equal(fresh.rows[0]!.total, 12);
  for (const row of Object.values(fresh.rows)) {
    assert.equal(costKeys.reduce((sum, key) => sum + row.parts[key]!, 0), row.total);
    assert.equal(row.parts.speed, 0);
    assert.equal(inconsistentCost(row), false);
  }
  assert.equal(inconsistentCost({ ...fresh.rows[1]!, total: 999 }), true);
  assert.equal(costDelta(fresh.rows[1]!.parts.jerk, fresh.rows[0]!.parts.jerk), 2);
  assert.equal(fresh.rows[2]!.status, '线搜索未接受候选');
  assert.equal(fresh.rows[3]!.status, '反向求解失败');
  const legacy = await read(2);
  assert.equal(legacy.match, '按时间关联');
  assert.equal(legacy.attempts, 6);
  assert.deepEqual(selectableCostIterations(legacy), [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(legacy.rows[4]!.total, 0);
  assert.deepEqual(legacy.rows[4]!.parts, {});
  assert.equal(costDelta(legacy.rows[4]!.total, legacy.rows[3]?.total), undefined);
  assert.equal((await read(3)).rows[28]!.total, 1);
  engine.close();
});

test('sparse and frame-only data, heartbeat, initial zero and partial breakdown', () => {
  const read = (debug: Message, metrics?: Message) => recordedCosts({ match: '按时间关联', rows: {} }, debug, metrics);
  const sparse = read({ cost: { final_cost: 0, breakdown: { control: 100 } }, iterations: [{ index: 7, cost: 2 }] }, { has_metrics: false, iteration_count: 0 });
  assert.equal(sparse.final, 0); assert.equal(sparse.attempts, undefined); assert.equal(sparse.lowerBound, 7);
  assert.deepEqual(selectableCostIterations(sparse), [7]);
  const extended = read({ optimization: { iteration_count: 32 }, iterations: [{ index: 32, cost: 2 }] });
  assert.equal(extended.rows[32]!.total, 2);
  assert.deepEqual(selectableCostIterations(extended), Array.from({ length: 32 }, (_, i) => i + 1));
  const implausible = read({ optimization: { iteration_count: 0xffffffff }, iterations: [{ index: 2, cost: 1 }] });
  assert.deepEqual(selectableCostIterations(implausible), [2, 0xffffffff]);
  assert.deepEqual(selectableCostIterations(read({ cost: { final_cost: 0 } })), []);
  assert.deepEqual(selectableCostIterations(read({}, { has_metrics: true, iteration_count: 3 })), [1, 2, 3]);
  assert.equal(sparse.rows[0], undefined); assert.deepEqual(sparse.rows[7]!.parts, {});
  const partial = read({ cost: { initial_breakdown: { total: 0, control: 0, tracking: NaN } } }, { has_metrics: true, iteration_count: 0 });
  assert.equal(partial.attempts, 0); assert.equal(partial.rows[0]!.total, 0);
  assert.deepEqual(partial.rows[0]!.parts, { jerk: 0 });
  assert.deepEqual(selectableCostIterations(partial), [0]);
});

test('legacy frame matching checks all available axes, same file and a unique publication window', async () => {
  const ref = (id: string, t: number, file = 0): IndexedMessage => ({ id, time: BigInt(t * 1e6), file, chunk: 0, entry: 0, channel: 'd', role: 'cilqr', stamp: t / 1000 });
  const x0 = { x: 0, y: 2, theta: 0, v: 4, a: 0, kappa: 0 };
  const plan: Association = { role: 'planning', mode: 'consumed', stale: false, fileIndex: 0, logNs: '200000000', headerTimeSec: .2, data: { x0 } };
  const read = (refs: IndexedMessage[], point: object, planning = plan) => new CilqrCostIndex(new Map([['cilqr', refs]]))
    .read(planning, ref('previous', 100), .5, new Map(), async () => ({ output: { optimized_trajectory: [point] } }), 'x0');
  assert.equal((await read([ref('foreign', 195, 1), ref('old', 100), ref('one', 190)], x0)).match, '规划起点核对通过');
  assert.equal((await read([ref('one', 190)], { y: 3 })).match, '规划起点不一致');
  assert.equal((await read([ref('one', 190), ref('two', 195)], x0)).match, '同帧候选不唯一');
  assert.equal((await read([ref('one', 190)], x0, { ...plan, mode: 'time' })).match, '未找到消费的规划帧');
});
