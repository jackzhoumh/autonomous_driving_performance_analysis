import assert from 'node:assert/strict';
import { openAsBlob } from 'node:fs';
import path from 'node:path';
import { AnalysisEngine } from '../../session/engine';
import { DEFAULT_PROFILE } from '../../common/profile';
import { centuryRoot } from '../../../build/paths';

const captures = process.argv.slice(2);
if (!captures.length) for (const ext of ['mcap', 'record']) captures.push(path.join(centuryRoot(true)!, 'data', '20261124151605.' + ext));
for (const capture of captures) {
  const engine = new AnalysisEngine(DEFAULT_PROFILE);
  const file = Object.assign(await openAsBlob(capture), { name: path.basename(capture) });
  const info = await engine.open([file], () => {});
  for (const [control, planning, debug, attempts] of [[727,150,67,6],[998,204,121,10],[1510,305,222,28]]) {
    const data = await engine.cilqrCost(info.cycles.find(c => Number(c.seq) === control)!.id);
    assert.equal(data.match, '规划起点核对通过');
    assert.equal(Number(data.planningSeq), planning);
    assert.equal(Number(data.optimizerSeq), debug);
    assert.equal(data.attempts, attempts);
    assert.equal(Object.keys(data.rows).length, attempts + 1);
    assert.deepEqual(data.rows[attempts]!.parts, {});
    if (debug === 67) {
      assert(Math.abs(data.rows[0]!.total! - 1.53515567) < 1e-8);
      assert(Math.abs(data.rows[6]!.total! - .30854885) < 1e-8);
    } else if (debug === 121) {
      assert.equal(data.rows[4]!.status, '线搜索未接受候选');
      assert.equal(data.rows[4]!.total, data.rows[3]!.total);
    }
    console.log(file.name, control, planning, debug, attempts, data.rows[attempts]!.total);
  }
  engine.close();
}
