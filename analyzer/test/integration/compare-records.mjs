import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {projectDir} from '../../../build/paths.ts';

const [before,after=path.join(projectDir,'artifacts/record-validation.json')]=process.argv.slice(2);
if (!before) throw Error('Supply the result of running records.ts in the frozen baseline');
const [baseline,candidate]=await Promise.all([before,after].map(async f=>JSON.parse(await fs.readFile(f,'utf8'))));
const nondeterministic=['indexSec','cycleMs','peakHeapMiB'];
function stable(row) {
  return Object.fromEntries(Object.entries(row).filter(([name])=>!nondeterministic.includes(name)));
}
assert.equal(candidate.length,baseline.length);
const records=candidate.map((row,i)=>{
  const old=stable(baseline[i]),next=stable(row);
  assert.deepEqual(next,old,row.file);
  return {file:row.file,messages:row.messages,cycles:row.cycles,sha256:createHash('sha256').update(JSON.stringify(next)).digest('hex')};
});
const dir=path.join(projectDir,'artifacts/refactor');
await fs.mkdir(dir,{recursive:true});
await fs.writeFile(path.join(dir,'record-equivalence.json'),JSON.stringify({nondeterministic,records},null,2)+'\n');
console.log(records.length+' capture reports matched every deterministic field');
