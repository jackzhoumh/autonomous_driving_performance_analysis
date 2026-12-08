import { useReleaseSelectors } from './direct-entry.mjs';
useReleaseSelectors(import.meta.url);
// Compare two standalone releases using the same file:// entry, inputs and workload.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {existsSync} from 'node:fs';
import { projectDir, centuryRoot, releaseFilename } from '../../../build/paths.ts';

const [baseline, runsText = '5', mode] = process.argv.slice(2);
const runs = Number(runsText);
if (!baseline || !Number.isInteger(runs) || runs < 1 || (mode && !['--measure','--migration'].includes(mode)))
  throw Error('Usage: npm run test:performance -- baseline.html [runs] [--measure|--migration]');
const releases = { baseline: path.resolve(baseline), candidate: path.join(projectDir, releaseFilename) };
const data = path.join(centuryRoot(true), 'data');
const capture = ['20261116153634','20261123174725'].find(n => ['record','mcap'].every(ext => existsSync(path.join(data,n+'.'+ext))));
if (!capture) throw Error('Missing paired performance capture');
const sample = path.join(data,capture+'.'), cycleCount = capture === '20261116153634' ? 29551 : 23405;
const percentile = (values, q) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(q * sorted.length) - 1];
};
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
};


const artifacts = path.join(projectDir, 'artifacts');
const migration = mode === '--migration';
const reportPath = path.join(artifacts, migration ? 'ant-design-validation/performance.json' :
    mode === '--measure' ? 'release-comparison.json' : 'performance-validation.json');
await fs.mkdir(path.dirname(reportPath), { recursive: true });
const hashes = {};
for (const [name, file] of Object.entries(releases)) hashes[name] = createHash('sha512').update(await fs.readFile(file)).digest('hex');
const trials = {};
const samples = {baseline:{},candidate:{}};
for (const [name,file] of Object.entries(releases)) {
  const source = await fs.readFile(file,'utf8');
  const legacy = source.includes('id="sealedRelease"');
  trials[name] = await import('./performance-trial.mjs'+(legacy?'?legacy':''));
}
const report = { capture, hashes, trials: { baseline: [], candidate: [] }, summary: {} };
for (let i = 0; i < runs; i++) {
  for (const name of i % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']) {
    const {trial} = trials[name];
    const result = await trial(releases[name], i, sample, cycleCount, migration && i===0 ? samples[name] : undefined);
    report.trials[name].push(result);
    console.log(name, i + 1, JSON.stringify(result));
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2));
  }
}
for (const [name, values] of Object.entries(report.trials)) {
  const summary = report.summary[name] = {};
  for (const key of ['startupMs','statsMs','timingMs']) summary[key] = median(values.map(v => v[key]));
  for (const key of ['mcap','record','both']) {
    summary[key + 'Ms'] = median(values.map(v => v[key].ms));
    const memory = values.map(v => v[key].peakRendererPssMiB).filter(x => x !== null);
    summary[key + 'PssMiB'] = memory.length ? median(memory) : null;
  }
  for (const key of ['jumpMs','zoomMs']) summary[key + 'P95'] = percentile(values.flatMap(v => v[key]), .95);
}
const old = report.summary.baseline, next = report.summary.candidate;
report.targets = {
  mcap: next.mcapMs <= .65 * old.mcapMs, statistics: next.statsMs <= .75 * old.statsMs,
  timing: next.timingMs <= .75 * old.timingMs, jump: next.jumpMsP95 <= 250, zoom: next.zoomMsP95 <= 50,
  startup: next.startupMs <= 1.1 * old.startupMs, record: next.recordMs <= 1.1 * old.recordMs,
};
for (const key of ['mcapPssMiB', 'recordPssMiB', 'bothPssMiB']) {
  if (next[key] !== null && old[key] !== null) report.targets[key] = next[key] <= 1.1 * old[key];
}
await fs.writeFile(reportPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.summary, null, 2));

if (migration) {
  // The FFT and SQL implementations evaluate the same operations in a different
  // order. Preserve the original digest check and report every changed numeric
  // field, including its largest measured difference. No acceptance limit is inferred.
  const differences = {};
  function compare(a,b,where,rows) {
    if (a===b) return;
    if (typeof a==='number' && typeof b==='number') {
      assert(Number.isFinite(a) && Number.isFinite(b),where);
      const row = rows[where] ??= {count:0,maxAbsolute:0};
      row.count++;
      row.maxAbsolute=Math.max(row.maxAbsolute,Math.abs(a-b));
      return;
    }
    assert(a && b && typeof a==='object' && typeof b==='object',where);
    assert.equal(Array.isArray(a),Array.isArray(b),where);
    if (Array.isArray(a)) {
      assert.equal(a.length,b.length,where);
      for (let i=0;i<a.length;i++) compare(a[i],b[i],where+'[]',rows);
    } else {
      assert.deepEqual(Object.keys(a).sort(),Object.keys(b).sort(),where);
      for (const key of Object.keys(a)) compare(a[key],b[key],where+'.'+key,rows);
    }
  }
  for (const key of ['statsMs','timingMs','windowStatsMs','windowTimingMs']) {
    const rows={};
    compare(JSON.parse(samples.baseline[key]),JSON.parse(samples.candidate[key]),key,rows);
    differences[key]=rows;
  }
  report.numericDifferences=differences;
  await fs.writeFile(reportPath,JSON.stringify(report,null,2)+'\n');
} else {
  assert.deepEqual(report.trials.candidate[0].digests, report.trials.baseline[0].digests, 'full and window query outputs');
}
for (const [name, file] of Object.entries(releases)) {
  assert.equal(createHash('sha512').update(await fs.readFile(file)).digest('hex'), hashes[name], name + ' release changed during benchmarking');
}
console.log('Original optimization targets', report.targets);
if (!mode && Object.values(report.targets).includes(false)) process.exitCode = 1;
