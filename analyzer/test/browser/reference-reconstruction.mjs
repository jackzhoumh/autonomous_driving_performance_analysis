import {samples} from '../../../build/recording-samples.ts';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {csvParse} from 'd3-dsv';
import {chromium} from 'playwright-core';
import {projectDir, releaseFilename} from '../../../build/paths.ts';
import {fixture, headingMcap, headingStreamFile} from '../../../testing/fixtures/travel-fixture.ts';
import {tiedControlFile} from '../../../testing/fixtures/conversion.ts';
import {chooseLanguage} from './choose-option.mjs';
import {useReleaseSelectors} from './direct-entry.mjs';
import {unlock} from './login.mjs';

useReleaseSelectors(import.meta.url);
const capture = samples.resolve('sample-k.mcap');
const temp = await mkdtemp(path.join(tmpdir(), 'adpa-reference-'));
const browser = await chromium.launch({channel: 'msedge', headless: true, env: {...process.env, XDG_CONFIG_HOME: temp, XDG_CACHE_HOME: temp}});
let frozenReference;

async function exported(page, selector) {
  const pending = page.waitForEvent('download');
  await page.locator(selector).click();
  return readFile(await (await pending).path(), 'utf8');
}

async function openFiles(page, files, fileName) {
  await page.locator('#files').setInputFiles(files);
  await page.locator('#cycleSource').filter({hasText: fileName}).waitFor();
  await page.waitForFunction(() => document.querySelector('#cycleLoadStatus')?.dataset.state === 'ready');
}

async function referenceCoordinates(page) {
  const rows = csvParse((await exported(page, '#trajectoryCsv')).replace(/^\uFEFF/, ''));
  return rows.filter(r => /控制参考轨迹|Control reference trajectory/i.test(r.series) &&
    [r.x_m, r.y_m].every(v => v !== '' && Number.isFinite(Number(v))))
    .map(r => [Number(r.prediction_time_s), Number(r.x_m), Number(r.y_m)]);
}

async function statistics(page) {
  await page.locator('#statsRun').click();
  await page.locator('#rangeStatus').filter({hasText: /个控制周期|control cycles/i}).waitFor();
  return JSON.parse(await exported(page, '#statsExport'));
}

async function checkAnalysis(page) {
  const f = fixture(1, false, 'empty');
  const initial = f.control.debug.simple_mpc_debug.raw_input_debug.initial_state;
  Object.assign(initial, {x_m: 0, y_m: 0, body_heading_rad: Math.PI / 2});
  f.plan.trajectory_point = [0, 1, 2].map(i => ({
    relative_time: i / 10, path_point: {...(i === 1 ? {} : {x: i}), y: i},
  }));
  await openFiles(page, {name: 'sparse.mcap', mimeType: 'application/octet-stream', buffer: await headingMcap([f])}, 'sparse.mcap');
  for (const frame of ['map', 'ego']) {
    await page.locator('#coordinate').selectOption(frame);
    const points = await referenceCoordinates(page);
    assert.deepEqual(points.map(p => p[0]), [0, 0.2]);
    assert.deepEqual(points[0].slice(1), [0, 0]);
    assert(Math.abs(points[1][1] - 2) < 1e-8 && Math.abs(points[1][2] - (frame === 'map' ? 2 : -2)) < 1e-8);
  }
  const streams = [await headingStreamFile('A.mcap', [1, 3], [100, 100]), await headingStreamFile('B.mcap', [2, 4], [200, 200])];
  const inputs = await Promise.all(streams.map(async f => ({name: f.name, mimeType: 'application/octet-stream', buffer: Buffer.from(await f.arrayBuffer())})));
  await openFiles(page, inputs, 'A.mcap');
  await page.locator('[data-tab="statistics"]').click();
  await page.locator('#coordinate').selectOption('map');
  for (const source of ['', '0', '1']) {
    await page.locator('#statsSource').selectOption(source);
    const report = await statistics(page);
    assert.equal(report.samples.length, source ? 2 : 4);
    assert.equal(report.referenceUpdates.length, 0);
  }
  await page.locator('#settings').click();
  await unlock(page, 'settings');
  await page.locator('#settings-tab-signals').click();
  await page.locator('#bindingKey').selectOption('planningGear');
  await page.locator('#bindingPath').fill('alternate_gear');
  await page.locator('#bindingPath').press('Tab');
  await page.locator('#profileApply').click();
  await page.locator('#settingsDialog').waitFor({state: 'hidden'});
  const warm = await statistics(page);
  await page.locator('#close').click();
  await openFiles(page, inputs, 'A.mcap');
  const cold = await statistics(page);
  assert.deepEqual(warm.headingDisplay.samples, cold.headingDisplay.samples);
  assert(warm.samples.length === 4 && warm.samples.every(s => s.stateDirection === 'reverse'));
  const angles = warm.headingDisplay.samples.map(s => s.bodyStateDeg);
  assert(angles.every(a => Math.abs(a + 180) < 1e-7));
  const tied = tiedControlFile();
  await openFiles(page, {name: tied.name, mimeType: 'application/octet-stream', buffer: Buffer.from(await tied.arrayBuffer())}, tied.name);
  const sameTimeSequence = (await statistics(page)).samples.map(s => s.seq);
  assert.deepEqual(sameTimeSequence, Array.from({length: 12}, (_, i) => i + 1));
  return {sparseTimes: [0, 0.2], crossFileEvents: 0, warmAndColdMapHeading: angles[0], sameTimeSequence};
}

async function checkRelease(file, baseline, mobile = false) {
  const context = await browser.newContext({offline: true, viewport: mobile ? {width: 390, height: 844} : {width: 1440, height: 960}});
  try {
    const page = await context.newPage();
    await page.goto(pathToFileURL(file).href);
    await unlock(page, 'page');
    if (mobile) { await chooseLanguage(page, 'en'); await page.locator('#theme').click(); }
    await openFiles(page, capture, path.basename(capture));
    await page.locator('#coordinate').selectOption('map');
    const counts = [];
    let maxCoordinateDifferenceM;
    for (const seq of [362921, 362922, 363744]) {
      await page.locator('#seqInput').fill(String(seq));
      await page.locator('#seqInput').press('Enter');
      await page.waitForFunction(s => document.querySelector('#cycleSequence')?.textContent.trim().endsWith(' ' + s) &&
        document.querySelector('#cycleLoadStatus')?.dataset.state === 'ready', String(seq));
      const points = await referenceCoordinates(page);
      counts.push(points.length);
      if (seq === 363744) {
        if (baseline) frozenReference = points;
        else if (frozenReference) {
          assert.deepEqual(points.map(p => p[0]), frozenReference.map(p => p[0]));
          maxCoordinateDifferenceM = Math.max(...points.map((p, i) =>
            Math.hypot(p[1] - frozenReference[i][1], p[2] - frozenReference[i][2])));
          assert(maxCoordinateDifferenceM < 1e-8);
        }
      }
    }
    assert.deepEqual(counts, baseline ? [31, 31, 31] : [0, 0, 31]);
    return {releaseSha512: createHash('sha512').update(await readFile(file)).digest('hex'), counts, maxCoordinateDifferenceM,
      ...(baseline ? {} : await checkAnalysis(page))};
  } finally { await context.close(); }
}

try {
  const result = {};
  if (process.argv[2]) result.before = await checkRelease(path.resolve(process.argv[2]), true);
  result.root = await checkRelease(path.join(projectDir, releaseFilename), false);
  result.dist = await checkRelease(path.join(projectDir, 'dist', releaseFilename), false, true);
  await writeFile(path.join(projectDir, 'artifacts/reference-repair-browser.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
  await rm(temp, {recursive: true, force: true});
}
