import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {root} from '../../buildtools/host.mjs';

function syntheticCycle() {
  const reference = Array.from({length: 31}, (_, index) => {
    const t = index / 10;
    const station = 2 * t;
    const slope = .012 * station;
    const travel = Math.atan(slope);
    return {t, station, x: station, y: .006 * station * station, speed: 2,
      acceleration: 0, jerk: 0, travel, body: .8 * travel, bodyKappa: .0096 / (1 + slope * slope)};
  });
  const initial_state = {
    velocity_mps: 1.9, acceleration_mps2: 0, front_wheel_angle_rad: .04, rear_wheel_angle_rad: -.04,
  };
  const path_point = reference.map(({x, y, body}) => ({x, y, theta: .9 * body}));
  return {
    meta: {id: 'platform-validation:1', seq: 1},
    anchor: {x: 0, y: 0, heading: 0},
    raw: {debug: {simple_mpc_debug: {raw_input_debug: {initial_state}}}},
    reference,
    planning: reference,
    target: reference,
    associations: [{role: 'planning', data: {need_diagonal: true, debug: {planning_data: {
      path: [{name: 'planning_reference_line', path_point}],
    }}}}],
  };
}

const destination = process.argv[2];
if (!destination) throw Error('Supply the output path for the WASM solver reference');
const work = await fs.mkdtemp(path.join(path.dirname(path.resolve(destination)), 'solver-reference-'));
try {
  const bundle = path.join(work, 'solver.mjs');
  await build({
    absWorkingDir: root,
    stdin: {
      contents: "export {solveSnapshot} from './components/analysis/mpc/solver.ts';\n" +
          "export {DEFAULT_PROFILE} from './analyzer/common/profile.ts';",
      resolveDir: root,
    },
    bundle: true, platform: 'node', format: 'esm', target: 'node22',
    loader: {'.wasm': 'binary'}, outfile: bundle,
  });
  const {solveSnapshot, DEFAULT_PROFILE} = await import(pathToFileURL(bundle).href);
  const cycle = syntheticCycle();
  const reports = [];
  for (const variant of ['baseline', 'zero_rate', 'body_weight', 'smooth']) {
    const options = {
      variant, multiplier: 10, iterations: 8, backend: 'acado',
      bounds: {q: [1, 2, 10, 1, 3, 1, 2, 2, 1, 1], r: [1, 2, 2]},
    };
    const result = await solveSnapshot(cycle, DEFAULT_PROFILE, options);
    assert.ok(result.summary.success && result.summary.converged, `WASM reference did not converge: ${variant}`);
    const {effectiveInputs, states, controls, trace, initialCost} = result;
    reports.push({options: {variant}, effectiveInputs, states, controls, trace, initialCost});
  }
  await fs.writeFile(destination, JSON.stringify(reports, null, 2) + '\n');
} finally {
  await fs.rm(work, {recursive: true, force: true});
}
