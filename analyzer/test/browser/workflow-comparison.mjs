import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const [before, after, directory, recording] = process.argv.slice(2);
if (!recording) throw Error('Usage: npm run test:workflow -- baseline.html candidate.html report-directory /path/to/sample-b');
const trials = 5, metricVersion = 1;
const workbench=process.argv.includes('--workbench');
const v2=workbench || process.argv.includes('--analysis-v2');
if (v2) process.env.ADPA_COMPARE_ANALYSIS_V2='1';
const files={baseline:path.resolve(before),candidate:path.resolve(after)};
const digest=async file=>createHash('sha512').update(await fs.readFile(file)).digest('hex');
const hashes={baseline:await digest(files.baseline),candidate:await digest(files.candidate)};
const dest=path.resolve(directory,hashes.baseline.slice(0,12)+'-'+hashes.candidate.slice(0,12)+(workbench?'-workbench':v2?'-analysis-v2':''));
await fs.mkdir(dest,{recursive:true});
const inputDigests={};
for (const extension of ['record','mcap']) {
  const hash=createHash('sha256');
  for await (const chunk of createReadStream(recording+'.'+extension)) hash.update(chunk);
  inputDigests[extension]=hash.digest('hex');
}
const inputFile=path.join(dest,'inputs.json');
try {
  assert.deepEqual(JSON.parse(await fs.readFile(inputFile,'utf8')),inputDigests,'The paired recording changed');
} catch (error) {
  if (error.code!=='ENOENT') throw error;
  await fs.writeFile(inputFile,JSON.stringify(inputDigests,null,2)+'\n',{flag:'wx'});
}
const runner=fileURLToPath(new URL('./workflow-performance.mjs',import.meta.url));
const reports={baseline:[],candidate:[]};
for (let i=0;i<trials;i++) {
  for (const key of i%2===0 ? ['baseline','candidate'] : ['candidate','baseline']) {
    const file=path.join(dest,key+'-'+(i+1)+'.json');
    let row;
    try {row=JSON.parse(await fs.readFile(file,'utf8'));}
    catch (error) {if (error.code!=='ENOENT') throw error;}
    if (!row) {
      const pending=file+'.tmp';
      const child=spawnSync(process.execPath,['--import','tsx','--import',
        './analyzer/test/browser/release-test-hook.mjs',runner,files[key],pending,'all',recording],{stdio:'inherit'});
      if (child.error) throw child.error;
      assert.equal(child.status,0,'Incomplete '+key+' trial '+(i+1));
      row=JSON.parse(await fs.readFile(pending,'utf8'));
      assert.equal(row.sha512,hashes[key]);assert.equal(row.metricVersion,metricVersion);
      await fs.rename(pending,file);
    }
    assert.equal(row.sha512,hashes[key]);assert.equal(row.metricVersion,metricVersion);
    reports[key].push(row);
    console.log('Verified',key,i+1);
  }
}
const reference=reports.baseline[0];
for (const row of [...reports.baseline,...reports.candidate]) {
  assert.equal(row.browser,reference.browser);assert.equal(row.cpu,reference.cpu);
  if (!v2 || workbench) assert.deepEqual(row.analysis.digests,reference.analysis.digests,'Full/window statistics and timing');
  else {
    const sameRelease=reports.baseline.includes(row)?reference:reports.candidate[0];
    assert.deepEqual(row.analysis.digests,sameRelease.analysis.digests,'Queries must be deterministic');
    for (const key of ['statsMs','timingMs','windowStatsMs','windowTimingMs']) {
      const target=row.analysis.compatible[key], base=reference.analysis.compatible[key];
      assert.equal(target.digest,base.digest,'Unchanged fields differ in '+key);
      if (base.changes.spectra) {
        assert.deepEqual(target.changes.spectra.map(s=>s.key),base.changes.spectra.map(s=>s.key));
        target.changes.spectra.forEach((s,i)=>{
          const b=base.changes.spectra[i];
          assert(Math.abs(s.grid-b.grid)<=1,'Resampled coverage changed');
          assert(Math.abs(s.samplingHz-b.samplingHz)<.01,'Sampling rate drift');
          assert(Math.abs(s.bandRms-b.bandRms)<.001,'Band RMS drift');
        });
      }
    }
  }
  for (const k of ['mcap','record','both']) assert.equal(row.analysis[k].indexDigest,reference.analysis[k].indexDigest,k+' index/timeline');
  for (const k of ['record','mcap']) assert.deepEqual(row.conversion[k].status,reference.conversion[k].status);
}
const median=values=>values.toSorted((a,b)=>a-b)[Math.floor(values.length/2)];
const availableMedian=values=>{const valid=values.filter(Number.isFinite);return valid.length?median(valid):null;};
const p95=values=>values.toSorted((a,b)=>a-b)[Math.ceil(values.length*.95)-1];
const metrics={};
function metric(name,required,read,aggregate=median) {
  const before=aggregate(reports.baseline.flatMap(read)),after=aggregate(reports.candidate.flatMap(read));
  const reduction=100*(1-after/before);
  metrics[name]={baselineMs:before,candidateMs:after,reductionPercent:reduction,requiredPercent:required,met:reduction>=required};
}
for (const k of ['firstOpen','normalReload','bypassReload']) metric(k,25,r=>r[k].total);
for (const k of ['record','mcap','both']) metric(k+'Import',10,r=>r.analysis[k].ms);
for (const k of ['statsMs','timingMs']) metric(k,10,r=>r.analysis[k]);
for (const k of ['jumpMs','zoomMs']) metric(k+'P95',10,r=>r.analysis[k],p95);
for (const k of ['record','mcap']) metric(k+'Conversion',10,r=>r.conversion[k].total);
if (v2) {
  for (const [name,target] of [['repeatStatsMs',500],['repeatTimingMs',300],['repeatWindowStatsMs',100]]) {
    const before=median(reports.baseline.map(r=>r.analysis[name]));
    const after=median(reports.candidate.map(r=>r.analysis[name]));
    metrics[name]={baselineMs:before,candidateMs:after,targetMs:target,met:after<=target};
  }
  for (const [name,target] of Object.entries({firstOpen:1100,recordImport:2100,mcapImport:3200,bothImport:4350,
      statsMs:2200,timingMs:1900,jumpMsP95:60,zoomMsP95:70})) {
    const row=metrics[name];
    if(workbench) row.originalGoal={requiredPercent:row.requiredPercent,met:row.met};
    row.targetMs=target;
    row.met=row.candidateMs<=target;
    delete row.requiredPercent;
  }
}
if (workbench) {
  for (const k of ['jumpMs','zoomMs']) {
    const values=key=>reports[key].flatMap(r=>r.analysis[k]);
    metrics[k+'P95'].baselineMedianMs=median(values('baseline'));
    metrics[k+'P95'].candidateMedianMs=median(values('candidate'));
    metrics[k+'P95'].baselineMaxMs=Math.max(...values('baseline'));
    metrics[k+'P95'].candidateMaxMs=Math.max(...values('candidate'));
  }
}
const details={};
for (const [key,rows] of Object.entries(reports)) {
  details[key]={
    htmlBytes:rows[0].bytes,
    navigationToFirstCycleMs:Object.fromEntries(['record','mcap','both'].map(k=>[k,median(rows.map(r=>r.analysis[k].navigationToFirstCycle))])),
    navigationToDownloadMs:Object.fromEntries(['record','mcap'].map(k=>[k,median(rows.map(r=>r.conversion[k].navigationToDownload))])),
    peakRendererPssMiB:Object.fromEntries(['record','mcap','both'].map(k=>[k,availableMedian(rows.map(r=>r.analysis[k].peakRendererPssMiB))])),
    windowQueryMs:Object.fromEntries(['windowStatsMs','windowTimingMs'].map(k=>[k,median(rows.map(r=>r.analysis[k]))])),
  };
}
assert.equal(await digest(files.baseline),hashes.baseline);assert.equal(await digest(files.candidate),hashes.candidate);
const summary={metricVersion,trials,browser:reference.browser,cpu:reference.cpu,capture:reference.capture,hashes,inputDigests,
  methodology:'Offline file, 1440x1000, five alternating trials. Median of batch durations, nearest-rank P95 over all 30 foreground selections and all 80 wheel gestures. Every gesture waits for visible data to render.',
  metrics,details,indexAndQueryDigestsMatch:!v2 || workbench,queryDigests:reference.analysis.digests};
if (v2) {
  summary.compatibleQueryDigestsMatch=true;
  if (!workbench) summary.approvedChanges={baseline:reference.analysis.compatible,candidate:reports.candidate[0].analysis.compatible};
  summary.candidateDigests=reports.candidate[0].analysis.digests;
  for (const name of ['statistics','timing']) {
    const baselineMiB=availableMedian(reports.baseline.map(r=>r.analysis.queryPeakMiB[name]));
    const candidateMiB=availableMedian(reports.candidate.map(r=>r.analysis.queryPeakMiB[name]));
    metrics[name+'Memory']={baselineMiB,candidateMiB,met:baselineMiB>0 && candidateMiB>0 && candidateMiB<=baselineMiB*1.1};
  }
  for (const name of ['record','mcap','both']) {
    const baselineMiB=details.baseline.peakRendererPssMiB[name], candidateMiB=details.candidate.peakRendererPssMiB[name];
    metrics[name+'Memory']={baselineMiB,candidateMiB,met:baselineMiB>0 && candidateMiB>0 && candidateMiB<=baselineMiB*1.1};
  }
}
await fs.writeFile(path.join(dest,'summary.json'),JSON.stringify(summary,null,2)+'\n');
console.table(metrics);
if (Object.values(metrics).some(row=>!row.met)) process.exitCode=1;
