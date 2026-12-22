import {samples} from '../../../build/recording-samples.ts';
import {chooseLanguage} from '../browser/choose-option.mjs';
import { useReleaseSelectors } from '../browser/direct-entry.mjs';
useReleaseSelectors(import.meta.url);
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { analysisPython, projectDir, releaseFilename } from '../../../build/paths.ts';
import { unlock } from '../browser/login.mjs';
import { downloadConversionZip } from '../browser/conversion-zip.mjs';
import {compareResolutionReport, readResolutionReport} from '../browser/descriptor-recovery.mjs';
import {openLogs, readLogs} from '../browser/runtime-logs.mjs';

const mergeOnly = process.argv[2] === '--merge-only';
const base = mergeOnly ? undefined : process.argv[2] || samples.resolve('sample-b');
const reference = process.env.CYBER_RECORD_ROOT || path.join(projectDir, 'third_party/cyber-record/src');
const executable = process.env.CYBER_RECORD_ROOT ? path.join(reference,'dist/cyber_record') : path.join(projectDir, process.platform === 'win32' ? '.venv/Scripts/cyber_record.exe' : '.venv/bin/cyber_record');
const temp = await fs.mkdtemp(path.join(os.tmpdir(),'adpa-record-cross-read-'));
let browser;

async function checkSelectedRecovery(mode, shards, choice, resolutions) {
  const paths = mode === 'separate' ? shards : [shards[choice.inputIndex]];
  const expected = path.join(temp, 'selected-' + mode + (mode === 'separate' ? '' : '.' + (mode === 'record' ? 'record' : 'mcap')));
  const cli = spawnSync(executable, ['convert', '-f', ...paths, '-o', expected, '-t', choice.topic,
    ...(mode === 'record' ? ['--start-time', '0', '--end-time', '0'] : [])], {encoding:'utf8'});
  assert.equal(cli.status, 0, cli.stderr);
  const page = await browser.newPage({offline:true, viewport:{width:390,height:844}});
  try {
    await page.goto(pathToFileURL(path.join(projectDir, 'dist', releaseFilename)).href); await unlock(page,'page');
    await chooseLanguage(page,'en'); await page.locator('#theme').click();
    await page.locator('#openConversion').click(); await page.locator('#conversionFiles').setInputFiles(paths);
    await page.locator('#conversionMode').selectOption(mode);
    await page.locator('#conversionAdvanced > summary').press('Enter');
    await page.locator('#conversionTopicsNone').click();
    await page.getByRole('checkbox', {name:choice.topic,exact:true}).check();
    if (mode === 'record') {
      await page.locator('#conversionTimeUnit').selectOption('ns');
      await page.locator('#conversionStart').fill('0'); await page.locator('#conversionEnd').fill('0');
    }
    await page.locator('#conversionRun').click();
    await page.waitForFunction(() => document.querySelector('#conversionCancel').hidden, null, {timeout:600000});
    const status = await page.locator('#conversionStatus').innerText();
    assert(await page.locator('#conversionZip').isVisible(),status);
    const outputName = name => mode === 'record' ? name + '.filtered.record' : name.replace(/\.record(\.\d+)?$/i, '$1') + '.mcap';
    const wanted = resolutions.filter(e => e.topic === choice.topic && (mode === 'separate' || e.inputIndex === choice.inputIndex))
      .map(e => ({...e, output:outputName(e.source), inputIndex:mode === 'separate' ? e.inputIndex : 0}));
    compareResolutionReport(await readResolutionReport(page,true),wanted);
    const pending = page.waitForEvent('download',{timeout:600000}); await page.locator('#conversionZip').click();
    const download = await pending;
    const check = spawnSync(analysisPython, ['-B',path.join(projectDir,'analyzer/test/integration/verify-conversion.py'), reference,
      '--compare-selected', await download.path(), expected, mode], {encoding:'utf8'});
    assert.equal(check.status,0,check.stderr);
    const files = JSON.parse(check.stdout);
    assert.deepEqual(Object.keys(files),paths.map(p => outputName(path.basename(p))));
    return {mode, topic:choice.topic, status, files, resolutions:wanted.length};
  } finally { await page.close(); }
}
try {
  browser = await chromium.launch({channel:'msedge', headless:true, env:{...process.env,XDG_CONFIG_HOME:temp,XDG_CACHE_HOME:temp}});
  const observations = [];
  let report = [], logged = [];
  for (const [source, target, dir] of base ? [['record','mcap',''],['mcap','record','dist']] : []) {
    const page = await browser.newPage({ offline:true, viewport:{width:1440,height:1000} });
    const network = [];
    page.on('request', request => { if (/^https?:/.test(request.url())) network.push(request.url()); });
    await page.goto(pathToFileURL(path.join(projectDir,dir,releaseFilename)).href);
    await unlock(page,'page');
    await page.locator('#openConversion').click();
    await page.locator('#conversionFiles').setInputFiles(base + '.' + source);
    const started = performance.now();
    await page.locator('#conversionRun').click();
    await page.waitForFunction(() => document.querySelector('#conversionCancel').hidden, null, {timeout:600000});
    const status = await page.locator('#conversionStatus').innerText();
    assert(await page.locator('#conversionZip').isVisible(),status);
    const archive = await downloadConversionZip(page,[path.basename(base)+'.'+target],{extractTo:path.join(temp,'output.'+target)});
    observations.push({source,status,ms:Math.round(performance.now()-started),archive});
    assert.deepEqual(network,[]);
    await page.close();
  }
  const shards = process.argv.slice(3), compareMerge = [];
  if (mergeOnly || shards.length) {
    assert(shards.length >= 2, 'Supply two or more real record segments for the merge comparison');
    const cli = path.join(temp,'reference.mcap'), web = path.join(temp,'merged.mcap');
    const referenceRun = spawnSync(executable,['convert','-f',...shards,'-o',cli,...(mergeOnly ? [] : ['--deduplicate'])],{encoding:'utf8'});
    if (referenceRun.error) throw referenceRun.error;
    assert.equal(referenceRun.status,0,referenceRun.stderr);
    const page = await browser.newPage({offline:true,viewport:{width:1440,height:1000}});
    await page.goto(pathToFileURL(path.join(projectDir,releaseFilename)).href); await unlock(page,'page');
    await page.locator('#openConversion').click(); await page.locator('#conversionFiles').setInputFiles(shards);
    await page.locator('#conversionMode').selectOption('merge');
    if (!mergeOnly) { await page.locator('#conversionAdvanced > summary').click(); await page.locator('#conversionDedup').check(); }
    await page.locator('#conversionRun').click();
    await page.waitForFunction(()=>document.querySelector('#conversionCancel').hidden,null,{timeout:600000});
    const status = await page.locator('#conversionStatus').innerText();
    assert(await page.locator('#conversionZip').isVisible(),status);
    const archive=await downloadConversionZip(page,['merged.mcap'],{extractTo:web});
    const warnings = await page.locator('#conversionWarnings li').allTextContents();
    report = await readResolutionReport(page);
    await page.locator('#conversionClose').click(); await openLogs(page);
    logged = (await readLogs(page)).filter(e => e.source === 'conversion' && e.level === 'INFO' && e.details?.evidence).map(e => e.details);
    observations.push({shards,status,warnings,archive});compareMerge.push(cli,web);await page.close();
  }
  const check = spawnSync(analysisPython,['-B',path.join(projectDir,'analyzer/test/integration/verify-conversion.py'),reference,
    ...(base ? [base+'.record',path.join(temp,'output.mcap'),base+'.mcap',path.join(temp,'output.record')] : ['--merge-only']),
    ...compareMerge],{encoding:'utf8'});
  assert.equal(check.status,0,check.stderr);
  const comparison = JSON.parse(check.stdout);
  if (comparison.merged) {
    const { warnings, status } = observations.at(-1);
    assert.equal(warnings.length, comparison.merged.skipped_topics.length);
    for (const topic of comparison.merged.skipped_topics) assert(warnings.some(w => w.includes(topic)));
    assert(status.includes('跳过 ' + comparison.merged.skipped_messages + ' ·'),status);
    compareResolutionReport(report, comparison.merged.resolutions);
    logged.sort((a, b) => a.inputIndex - b.inputIndex || (a.topic < b.topic ? -1 : a.topic > b.topic ? 1 : 0));
    assert.deepEqual(logged, comparison.merged.resolutions);
    const choices = comparison.merged.resolutions;
    for (const mode of ['mcap','separate','record']) {
      const choice = choices.find(e => e.evidence.method === (mode === 'record' ? 'same_type' : 'payload'));
      if (choice) observations.push(await checkSelectedRecovery(mode,shards,choice,choices));
    }
  }
  // Do not echo local input paths in reports shared with regression results.
  const inputLabels = [base, ...shards].filter(Boolean).map((file, index) => {
    const id = samples.input(file).name;
    return [file, id.startsWith('external') ? 'input-' + (index + 1) : id];
  });
  const summary = JSON.stringify({base, observations, comparison}, (_, value) => {
    if (typeof value !== 'string') return value;
    for (const [file, label] of inputLabels) {
      if (value === file) return label;
      const stem = path.basename(file, path.extname(file));
      if (stem) value = value.replaceAll(stem + '.', path.basename(label, path.extname(label)) + '.');
    }
    return value;
  }, 2);
  console.log(summary);
} finally { await browser?.close(); await fs.rm(temp,{recursive:true,force:true}); }
