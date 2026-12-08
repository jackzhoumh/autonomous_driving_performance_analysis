import assert from 'node:assert/strict';
import test from 'node:test';
import { setLanguage, t } from '../base/i18n/i18n';
import { finite, predictionHorizonScope, predictionTimeRange, predictionZeroLimitSec, zeroTimeNode } from '../base/util';
import { fixture, snapshot } from '../testing/fixtures/travel-fixture';
import { keyNodeRole, planarPlotPoint, selectCurveKeyNodes } from './chart';

test('zeroTimeNode selects the unique valid point with |t| < 0.05 s and minimum |t|', () => {
  assert.equal(predictionZeroLimitSec, 0.05);
  const points = [
    { t: -0.05, x: 0, y: 0 },
    { t: -0.048, x: 1, y: 1 },
    { t: -0.008, x: 2, y: 2 },
    { t: 0, x: 3, y: NaN },
    { t: 0.032, x: 4, y: 4 },
    { t: 0.05, x: 5, y: 5 },
  ];
  const valid = (p: { x: number; y: number }) => finite(p.x) && finite(p.y);
  assert.equal(zeroTimeNode(points, valid)?.t, -0.008);

  // Strict |t| < 0.05 s excludes exact +/-0.05 s boundaries.
  assert.equal(zeroTimeNode([{ t: -0.05, x: 0, y: 0 }, { t: 0.05, x: 1, y: 1 }], valid), undefined);
  assert.equal(zeroTimeNode([{ t: -0.049999, x: 0, y: 0 }, { t: 0.05, x: 1, y: 1 }], valid)?.t, -0.049999);

  // Exact ties pick the earlier node.
  assert.equal(zeroTimeNode([{ t: -0.01, x: 0, y: 0 }, { t: 0.01, x: 1, y: 1 }], valid)?.t, -0.01);
  assert.equal(zeroTimeNode<{ x: number; y: number; t?: number }>([{ x: 0, y: 0 }], valid), undefined);
});

test('predictionHorizonScope keeps negative near-zero winners without dragging earlier history', () => {
  const valid = (p: { x: number; y: number }) => finite(p.x) && finite(p.y);
  const negativeWinner = [
    { t: -0.5, x: 0, y: 0 },
    { t: -0.048, x: 1, y: 1 },
    { t: -0.008, x: 2, y: 2 },
    { t: 0.032, x: 3, y: 3 },
    { t: 3.0, x: 4, y: 4 },
    { t: 3.04, x: 5, y: 5 },
  ];
  assert.deepEqual(predictionHorizonScope(negativeWinner, 3, valid).map(p => p.t), [-0.008, 0.032, 3.0]);

  const positiveWinner = [
    { t: -0.0304, x: 0, y: 0 },
    { t: 0.0096, x: 1, y: 1 },
    { t: 0.0496, x: 2, y: 2 },
    { t: 3.0096, x: 3, y: 3 },
  ];
  assert.deepEqual(predictionHorizonScope(positiveWinner, 3, valid).map(p => p.t), [0.0096, 0.0496]);

  const farStart = [{ t: -0.2, x: 0, y: 0 }, { t: 0.25, x: 1, y: 1 }, { t: 1.0, x: 2, y: 2 }];
  assert.deepEqual(predictionHorizonScope(farStart, 3, valid).map(p => p.t), [0.25, 1.0]);
  assert.deepEqual(predictionTimeRange([{ points: [{ x: 0.01, y: 1 }] }], 3), [0, 3]);
  assert.deepEqual(predictionTimeRange([{ points: [{ x: -0.02, y: 1 }, { x: 0.08, y: 2 }] }], 3), [-0.02, 3]);
});

test('selectCurveKeyNodes marks first and zero-time nodes across prediction curves only', () => {
  // Non-prediction curves without t have no key nodes.
  const timing = selectCurveKeyNodes([{ x: 0, y: 1 }, { x: 0.1, y: 2 }]);
  assert.deepEqual(timing, { first: undefined, zero: undefined, nodes: [] });

  // Coincident first and zero-time node (e.g. reference/target or clipped planning starting near 0).
  const ref = [{ x: 0, y: 1, t: 0 }, { x: 0.1, y: 2, t: 0.1 }];
  const refKey = selectCurveKeyNodes(ref);
  assert.equal(refKey.first, ref[0]);
  assert.equal(refKey.zero, ref[0]);
  assert.deepEqual(refKey.nodes, [ref[0]]);

  // Separate first and zero-time node (e.g. full planning including stitched history).
  const full = [
    { x: -1.2, y: 0, t: -1.2 },
    { x: -0.03, y: 1, t: -0.03 },
    { x: 0.01, y: 2, t: 0.01 },
    { x: 0.049, y: 3, t: 0.049 },
  ];
  const fullKey = selectCurveKeyNodes(full);
  assert.equal(fullKey.first, full[0]);
  assert.equal(fullKey.zero, full[2]);
  assert.deepEqual(fullKey.nodes, [full[0], full[2]]);

  // First point only when start >= 0.05 s (e.g. planning integration starting at x0 s = 0).
  const integral = [{ x: 0.33, y: 1, t: 0.33 }, { x: 0.43, y: 2, t: 0.43 }];
  const integralKey = selectCurveKeyNodes(integral);
  assert.equal(integralKey.first, integral[0]);
  assert.equal(integralKey.zero, undefined);
  assert.deepEqual(integralKey.nodes, [integral[0]]);

  // Invalid leading point is skipped when choosing the first valid node.
  const leadingGap = [{ x: 0, y: NaN, t: 0 }, { x: 0.02, y: 1, t: 0.02 }, { x: 0.1, y: 2, t: 0.1 }];
  const gapKey = selectCurveKeyNodes(leadingGap);
  assert.equal(gapKey.first, leadingGap[1]);
  assert.equal(gapKey.zero, leadingGap[1]);
  assert.deepEqual(gapKey.nodes, [leadingGap[1]]);
});

test('keyNodeRole localizes first and zero-time identities in Chinese and English', () => {
  try {
    setLanguage('zh-CN');
    assert.equal(keyNodeRole(true, true), '首点 · 0时刻点');
    assert.equal(keyNodeRole(true, false), '首点');
    assert.equal(keyNodeRole(false, true), '0时刻点');
    assert.equal(keyNodeRole(false, false), '');
    setLanguage('en');
    assert.equal(keyNodeRole(true, true), 'First point · Zero-time point');
    assert.equal(keyNodeRole(true, false), 'First point');
    assert.equal(keyNodeRole(false, true), 'Zero-time point');
    assert.equal(keyNodeRole(false, false), '');
    assert.equal(t('开启缩放'), 'Enable zoom');
    assert.equal(t('关闭缩放'), 'Disable zoom');
    assert.equal(t('全屏显示'), 'Fullscreen');
    assert.equal(t('退出全屏'), 'Exit fullscreen');
    assert.equal(t('重规划：{0}', 'Yes'), 'Replanning: Yes');
    assert.equal(t('重规划：未知'), 'Replanning: Unknown');
    assert.equal(t('重规划：读取中…'), 'Replanning: Loading…');
    assert.equal(t('配置重规划信号'), 'Configure replanning signal');
    assert.equal(t('控制状态：{0}', 'Normal'), 'Control state: Normal');
    assert.equal(t('控制状态：未记录'), 'Control state: Unrecorded');
    assert.equal(t('配置状态信号'), 'Configure state signal');
    assert.equal(t('控制消息'), 'Control message');
    assert.equal(
      t('车头向右，车左在上。横向（纵轴）独立适配，默认总跨度至少 {0} m。悬停查看自车 x、y 坐标。', 0.01),
      'Forward is to the right and vehicle left is up. The lateral (vertical) axis fits independently, with a minimum default span of 0.01 m. Hover to inspect vehicle-frame x and y.',
    );
  } finally {
    setLanguage('zh-CN');
  }
});

test('adaptCycle scopes planning heading series consistently with trajectory prediction horizon', () => {
  const f = fixture(10, false, 'empty');
  f.plan.trajectory_point = [-0.52, -0.048, -0.008, 0.032, 1.0, 3.0, 3.04].map(t => ({
    relative_time: t, v: 2, a: 0, path_point: { x: t * 2, y: 0, theta: 0.1, s: t * 2, kappa: 0 },
  }));
  const neg = snapshot(f);
  assert.deepEqual(neg.series.find(s => s.key === 'planning_body')!.t, [-0.008, 0.032, 1.0, 3.0]);
  assert.deepEqual(neg.series.find(s => s.key === 'planning_travel')!.t, [-0.008, 0.032, 1.0, 3.0]);

  f.plan.trajectory_point = [-0.52, -0.03, 0.01, 0.049, 2.97, 3.01].map(t => ({
    relative_time: t, v: 2, a: 0, path_point: { x: t * 2, y: 0, theta: 0.1, s: t * 2, kappa: 0 },
  }));
  const pos = snapshot(f);
  assert.deepEqual(pos.series.find(s => s.key === 'planning_body')!.t, [0.01, 0.049, 2.97]);
});

test('obstacle bird’s-eye axes put forward X up and positive Y to the left',()=>{
  const points=[{x:4,y:0},{x:0,y:3},{x:-2,y:-5}];
  assert.deepEqual(points.map(p=>planarPlotPoint(p,'x-up-y-left')),[{x:0,y:4},{x:-3,y:0},{x:5,y:-2}]);
  assert.deepEqual(points.map(p=>planarPlotPoint(p,'standard')),points);
});
