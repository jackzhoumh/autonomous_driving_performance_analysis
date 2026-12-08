import assert from 'node:assert/strict';
import test from 'node:test';
import { mpcCostComponents } from './cost';
import { costSumMismatch } from '../../../base/util';

test('MPC costs use stage Q/R and terminal Q on the correct output channels', () => {
  const states = new Float64Array(14), controls = new Float64Array(3);
  const weights = Array.from({ length: 13 }, (_, i) => i + 1);
  const terms = ['x', 'y', 'body', 'slip', 'speed', 'acceleration', 'frontAngle', 'rearAngle', 'common', 'differential', 'jerk', 'frontRate', 'rearRate'] as const;
  const parts = mpcCostComponents(states, controls, [weights, weights.map(v => 2 * v)], weights, 3, 4);
  for (const [i, term] of terms.entries()) {
    assert.equal(parts[term], (i < 10 ? 2.5 : .5) * (i + 1) ** 3);
  }
});

test('MPC costs read the current states and controls including slip, common and differential steering', () => {
  const states = new Float64Array([1, -2, .3, -4, .5, .2, -.1, 0, 0, 0, 0, 0, 0, 0]);
  const controls = new Float64Array([-2, .6, -.4]);
  const weights = Array(13).fill(2);
  weights[0] = 0;
  const parts = mpcCostComponents(states, controls, [Array(13).fill(0), Array(10).fill(0)], weights, 3, 4);
  assert.equal(parts.x, 0);
  assert.equal(parts.y, 4);
  assert.equal(parts.body, .3 ** 2);
  assert.equal(parts.speed, 16);
  assert.equal(parts.acceleration, .25);
  assert.equal(parts.slip, Math.atan((4 * Math.tan(.2) + 3 * Math.tan(-.1)) / 7) ** 2);
  assert.equal(parts.frontAngle, .2 ** 2); assert.equal(parts.rearAngle, .1 ** 2);
  assert.equal(parts.common, ((.2 - .1) / 2) ** 2);
  assert.equal(parts.differential, ((.2 + .1) / 2) ** 2);
  assert.equal(parts.jerk, 4); assert.equal(parts.frontRate, .36); assert.equal(parts.rearRate, .4 ** 2);
  assert(costSumMismatch(500, Object.values(parts)));
});
