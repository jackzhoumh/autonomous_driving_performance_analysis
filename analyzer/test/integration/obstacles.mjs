import assert from 'node:assert/strict';
import {openAsBlob} from 'node:fs';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import {centuryRoot} from '../../../build/paths.ts';
import {AnalysisEngine} from '../../session/engine.ts';
import {DEFAULT_PROFILE} from '../../common/profile.ts';
import {alignedFrame, defaultInspection} from '../../../components/analysis/obstacles/model.ts';

const root = path.join(centuryRoot(true), 'data');
const args = process.argv.slice(2),
  reference = args[0];
let independent;
if (reference) {
  const html = await readFile(reference, 'utf8'),
    marker = 'const INSPECTOR_WORKER_SOURCE=';
  const line = html.split('\n').find((row) => row.startsWith(marker));
  assert(line, 'Expected the v1.0.0 reference checker embedded worker');
  independent = vm.createContext({TextEncoder, TextDecoder, performance, atob, btoa});
  independent.self = independent;
  vm.runInContext(JSON.parse(line.slice(marker.length, -1)), independent);
}
for (const [relative, frames, paired, eligible, total] of [
  ['backup/20261130_error/20261130132341.record', 601, 601, 598, 106],
  ['20261202_control_error.mcap', 1200, 1200, 1198, 60],
  ['20261123174725.record', 4676, 0, 4676, 0],
  ['20261123174725.mcap', 4676, 0, 4676, 0],
]) {
  const filePath = path.join(root, relative),
    name = path.basename(filePath),
    blob = await openAsBlob(filePath);
  const file = {name, size: blob.size, slice: blob.slice.bind(blob)};
  const engine = new AnalysisEngine(DEFAULT_PROFILE);
  try {
    const info = await engine.open([file], () => {}),
      session = engine.obstacles();
    const result = await session.check(
      defaultInspection,
      () => {},
      () => false,
    );
    assert.deepEqual(
      [result.stats.frames, result.stats.paired, result.stats.checked, result.events.length],
      [frames, paired, eligible, total],
    );
    if (independent && relative.endsWith('.record')) {
      const raw = await independent.InspectorReader.read(file, () => {});
      Object.assign(raw, {name, group: 'single', key: 'file'});
      const baseline = independent.InspectorRules.analyze([raw], independent.InspectorRules.defaults);
      assert.deepEqual(
        result.events.map((e) => [
          e.rule,
          e.frame.index,
          e.frame.ns,
          e.ids,
          e.evidence.map((x) => [x.frame.index, x.frame.ns]),
        ]),
        JSON.parse(
          JSON.stringify(
            baseline.events.map((e) => [
              e.rule,
              e.frame,
              e.ns,
              e.ids,
              e.evidence.map((x) => [x.frame, x.ns]),
            ]),
          ),
        ),
      );
    }
    if (total === 106) {
      const hit = result.events.find(
        (e) => e.rule === 'position' && e.ids[0] === 24176 && e.frame.index === 123,
      );
      assert.equal(hit.frame.ns, '1796016233349483565');
      assert(Math.abs(hit.details['原始位移 (m)'] - 0.240599797) < 1e-9);
      const second = await session.check(
        {...defaultInspection, staticJump: 0.25},
        () => {},
        () => false,
      );
      assert.equal(second.events.length, 93);
      assert(
        !second.events.some(
          (e) => e.rule === 'position' && e.ids[0] === 24176 && e.frame.index === 123,
        ),
      );
    }
    if (total === 60) {
      const cycle = info.cycles.find((c) => c.seq === 342934);
      assert.deepEqual(
        ['record', 'sample'].map(
          (clock) => alignedFrame(session.catalog, defaultInspection, cycle, clock).frame?.index,
        ),
        [744, 747],
      );
      assert(session.catalog.frames.every((f) => f.seq === 0));
    }
    console.log(name, JSON.stringify(result.stats), 'events', total);
  } finally {
    engine.close();
  }
}
