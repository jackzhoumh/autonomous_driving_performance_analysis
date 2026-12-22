import assert from 'node:assert/strict';
import test from 'node:test';
import {AnalysisEngine} from './engine';
import {DEFAULT_PROFILE, validateProfile} from '../common/profile';
import {upgradeFixture} from '../../testing/fixtures/upgrade-fixture';
import {fixture, headingStreamFile, matrices, snapshot, table} from '../../testing/fixtures/travel-fixture';
import {comparePositions} from '../../components/analysis/trajectory/consistency';
import {spectral} from '../../components/analysis/statistics/metrics';
import {controlErrorReading} from '../../components/analysis/statistics/control-errors';
import {recordedCosts} from '../../components/analysis/cilqr/cost';

const quiet = () => {};
const running = () => false;

test('time series and distributions agree on unknown speed mode, labels do not identify a metric', async t => {
  const profile = structuredClone(DEFAULT_PROFILE);
  profile.bindings.lateralError.label = profile.bindings.stationError.label;
  const engine = new AnalysisEngine(validateProfile(profile));
  t.after(() => engine.close());
  await engine.open([new File([await upgradeFixture()], 'control.mcap')], quiet);
  const stats = await engine.statistics(0, 1, quiet);
  const errors = await engine.controlErrors(0, 1, undefined, undefined, quiet, running);
  assert.equal(stats.count, 4);
  for (const [index, row] of stats.samples.entries()) {
    assert.equal(row.id, errors.samples[index].id);
    assert.equal(row.frontSpeedError, null);
    assert.equal(row.rearSpeedError, null);
    for (const [key, value] of Object.entries(errors.samples[index].values)) {
      if (key in row) assert.equal(row[key], value, key);
    }
  }
  assert.equal(Object.keys(stats.stats).length, 16);
  assert.equal(stats.statsByKey.lateralError.mean, 0);
  assert.equal(stats.statsByKey.stationError.mean, 1);
  assert.equal(await engine.statistics(0, 1, quiet), stats);
  const changed = structuredClone(profile);
  changed.defaults.cacheMiB = 16;
  const {next} = await engine.prepareConfiguration(changed, quiet, running);
  assert.equal(engine.files[0].cacheBudget, 192 * 1024 ** 2);
  next.commitCacheBudget();
  assert.equal(next.files[0].cacheBudget, 16 * 1024 ** 2);
});

test('two interleaved 5 Hz streams require an explicit spectrum source and retain the combined summary', async t => {
  const engine = new AnalysisEngine(DEFAULT_PROFILE);
  t.after(() => engine.close());
  const files = await Promise.all([1,2].map(i => {
    const seq = Array.from({length:20}, (_, k) => i + 2*k);
    return headingStreamFile(i + '.mcap', seq, seq);
  }));
  await engine.open(files, quiet);
  const all = await engine.statistics(0, 5, quiet);
  assert.equal(all.count, 40);
  assert.equal(all.spectra.length, 0);
  assert.equal(all.spectrumStreams.length, 2);
  const chosen = await engine.statistics(0, 5, quiet, undefined, running, all.spectrumStreams[1].id);
  assert.equal(chosen.count, 40);
  assert.equal(chosen.spectrumStream, all.spectrumStreams[1].id);
  assert.ok(Math.abs(chosen.spectra[0].samplingHz - 5) < 1e-8);
  assert.equal(chosen.spectra[0].time.length,20);
  assert.equal((await engine.statistics(0, 5, quiet, 0)).spectra[0].time.length, 20);
});

test('failed, idle and conflicting solves retain evidence but cannot be compared', () => {
  for (const kind of ['failed', 'idle', 'conflict']) {
    const f = fixture(1, false, kind);
    if (kind === 'conflict') f.control.debug.simple_mpc_debug.raw_input_debug.solver_status.feedback_status = 2;
    const cycle = snapshot(f);
    assert.equal(cycle.target.length, 31);
    assert.equal(cycle.prediction.length, 0);
    assert.equal(cycle.speed.target.length, 0);
    assert.equal(cycle.solveValidity, kind);
    assert.equal(comparePositions(cycle, cycle, 'target', false).count, 0);
  }
});

test('planning breaks preserve both runs but never synthesize a missing knot', () => {
  const f = fixture(12, false, 'empty');
  delete f.plan.trajectory_point[10].relative_time;
  const s = snapshot(f);
  assert.equal(s.reference[10].x, undefined);
  assert.equal(s.prediction[10].reference.position, undefined);
  assert.equal(s.speed.reference[10].v, undefined);
  assert.equal(s.speed.reference[11].v, 2);
  assert.equal(s.reference[11].breakBefore, true);
  assert.equal(comparePositions(s, s, 'reference', false).duration, 2.8);
});

test('bad individual solver cells allow independent speed fallback', () => {
  const f = fixture(9), m = matrices(false);
  m.y[2][4] = NaN;
  m.dy[1][4] = NaN;
  const d = f.control.debug.simple_mpc_debug;
  delete d.optimized_trajectory[1].v;
  d.raw_input_debug.acado_information = [table('acadoVariables.y',m.y),
    table('acadoWorkspace.Dy',m.dy), table('acadoVariables.x',m.x)];
  const s = snapshot(f);
  assert.equal(s.speed.target[1].v, 2);
  assert.equal(s.speed.reference[2].v, 2);
});

test('clock resolution does not change valid durations or split equivalent knots', () => {
  for (const epoch of [0, 1000, 1800000000]) {
    const control = (t:number, angle:number) => ({debug:{simple_mpc_debug:{
      body_heading_error_rad:angle, raw_input_debug:{initial_state:{control_timestamp_sec:t}}}}});
    const rate = (dt:number) => controlErrorReading(control(epoch+dt,.1),undefined,DEFAULT_PROFILE,
      {previousControl:control(epoch,0)}).values.bodyRateError;
    assert.ok(rate(.2)! > 28);
    assert.equal(rate(.20001),null);
    const left = snapshot(fixture(1)), right = snapshot(fixture(2));
    left.trajectorySources.target.timeBase = epoch;
    right.trajectorySources.target.timeBase = epoch + .1;
    assert.equal(comparePositions(left,right,'target',false).count,30);
  }
});

test('median resampling, inclusive support, peak detection and ambiguous cost rows', () => {
  const times = [0];
  for (let i=0; i<40; i++) times.push(times.at(-1)! + (i<20 ? .01 : .03));
  assert.ok(Math.abs(spectral(times,times)!.samplingHz - 50) < 1e-8);
  const grid = Array.from({length:101}, (_,i) => i*.02);
  const signal = spectral(grid,grid.map(t => Math.sin(20*Math.PI*t)))!;
  assert.equal(signal.time.length,101);
  assert.ok(Math.abs(signal.peaksHz[0]-10)<.25);
  assert.ok(signal.peaksHz.every((x,i,peaks) => !i || Math.abs(x-peaks[0]) > signal.frequencyResolutionHz*1.1));
  const costs = recordedCosts({match:'按时间关联',rows:{}},{iterations:[{index:1,cost:1},{index:1,cost:3}]});
  assert.equal(costs.rows[1].total,undefined);
  assert.ok(costs.rows[1].conflict);
});

test('reject incompatible units, frames and conflicting timing rules before applying a profile', () => {
  const p = structuredClone(DEFAULT_PROFILE);
  p.bindings.bodyError.unit='m';
  assert.throws(()=>validateProfile(p), /bodyError/);
  p.bindings.bodyError.unit='deg';
  p.bindings.targetY.frame='ego';
  assert.throws(()=>validateProfile(p), /target/);
  p.bindings.targetY.frame='map';
  p.timingSignals=[{label:'组件总耗时',component:'控制',group:'component',unit:'s',
    path:'latency_stats.total_time_ms',topic:'/century/control'}];
  assert.throws(()=>validateProfile(p), /total_time_ms/);
});
