import {samples} from '../../../build/recording-samples.ts';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {csvParse} from 'd3-dsv';
import {chromium} from 'playwright-core';
import {projectDir, releaseFilename} from '../../../build/paths.ts';
import {DEFAULT_PROFILE} from '../../common/profile.ts';
import {fixture, writeHeadingMcap} from '../../../testing/fixtures/travel-fixture.ts';
import {chooseLanguage} from './choose-option.mjs';
import {useReleaseSelectors} from './direct-entry.mjs';
import {unlock} from './login.mjs';

useReleaseSelectors(import.meta.url);
const capture = samples.input(process.argv[2] ?? 'sample-h.mcap').file;
const captureDigests = new Set([
  '88d1af2379e8a6f09c26ba82cdf144e46c669dc51969d922662af8fa68138f27',
  '7ab9abe367359e75dcf2653385ca8d9f347fe8ea888ac58046cfee04534c1ee6',
]);
// Independently decoded planning 68160. Each row hashes time, both recorded angles
// and both expected displayed angles rounded to microseconds or microdegrees.
const golden = {
  map: 'f7c38b5ce4444151c85681b7e1edb446c1a01066ef744b54a7075ea408ce4008',
  ego: '0abbd0e492bdf5663be794b9b1208d7dd3098808f337627537c55b0a1d3ab060',
};
const near = (v, expected, tol = .000001) => assert(Number.isFinite(v) && Math.abs(v - expected) <= tol, v + ' vs ' + expected);
const sha = data => createHash('sha256').update(data).digest('hex');
const work = await mkdtemp(path.join(os.tmpdir(), 'heading-release-'));

async function exported(page, id) {
  const pending = page.waitForEvent('download');
  await page.locator('#' + id).click();
  return readFile(await (await pending).path(), 'utf8');
}

async function jump(page, seq) {
  await page.locator('#seqInput').fill(String(seq));
  await page.locator('#seqInput').press('Enter');
  await page.waitForFunction(seq => document.querySelector('#cycleSequence')?.textContent.trim().endsWith(' ' + seq) &&
    document.querySelector('#cycleLoadStatus')?.dataset.state === 'ready', String(seq));
}

async function checkHeading(page, frame, en) {
  await page.locator('#coordinate').selectOption(frame);
  await page.waitForFunction(() => document.querySelector('#headingChart')?.dataset.plotState === 'ready');
  const data = csvParse((await exported(page, 'headingCsv')).replace(/^\uFEFF/, ''));
  const body = data.filter(r => r.series_key === 'planning_body');
  const travel = data.filter(r => r.series_key === 'planning_travel');
  assert.equal(body.length, 75);
  assert.equal(travel.length, 75);
  const rows = body.map((r, i) => {
    const q = travel[i];
    assert.equal(r.control_seq,'340794');
    assert.equal(r.frame, frame);
    assert.equal(r.prediction_time_s, q.prediction_time_s);
    assert.equal(r.raw_field, 'trajectory_point[].diagonal_heading');
    assert.equal(q.raw_field, 'trajectory_point[].path_point.theta');
    assert.equal(r.raw_frame, 'map');
    near(+r.heading_deg - +q.heading_deg, +r.raw_heading_deg - +q.raw_heading_deg);
    return [r.prediction_time_s, r.raw_heading_deg, q.raw_heading_deg, r.heading_deg, q.heading_deg].map(x => Math.round(Number(x) * 1e6));
  });
  assert.equal(sha(JSON.stringify(rows)), golden[frame]);
  assert.equal(new Set(data.map(r => r.series_key)).size, 11);
  const localization = data.filter(r => r.series_key === 'localization_body');
  assert.equal(localization.length, 375);
  for (const r of localization) {
    assert.equal(r.sample_clock, 'measurement_time');
    assert.equal(r.raw_field, 'pose.heading');
    near(+r.sample_time_s - +r.solve_time_s, +r.prediction_time_s);
    near(+r.heading_deg, +r.raw_heading_deg + (frame === 'ego' ? 48.5548290423104 : 180));
  }
  assert(data.filter(r => r.series_key.startsWith('planning_integrated_')).every(r => r.raw_heading_deg === ''));
  const label = frame === 'ego' ? en ? 'forward-facing axis' : '车头为正' : en ? 'published planning direction' : '规划发布方向';
  const chart = page.locator('#headingChart');
  assert((await chart.textContent()).includes(label));
  const node = chart.locator('g[data-series="planning_body"][data-mark-kind="nodes"] circle').first();
  await node.scrollIntoViewIfNeeded();
  // With only the body curve visible the chart's nearest sample is unambiguous.
  await page.locator('#hideAll').click();
  await page.locator('#series-planning_body').check();
  await node.hover({force:true});
  await page.waitForFunction(value => document.querySelector('#headingHover')?.textContent.includes(value), Number(body[0].heading_deg).toFixed(6));
  const tooltip = await page.locator('#headingHover').textContent();
  assert(tooltip.includes('trajectory_point[].diagonal_heading') && tooltip.includes(label));
  await page.locator('#showAll').click();
  const svg = await exported(page, 'headingSvg');
  assert(svg.includes(label) && svg.includes('trajectory_point[].diagonal_heading'));
}

async function checkStatistics(page, en) {
  await page.locator('[data-tab="statistics"]').click();
  await page.locator('#statsStart').fill('2.1');
  await page.locator('#statsEnd').fill('2.3');
  await page.locator('#statsRun').click();
  await page.waitForFunction(() => document.querySelector('#rangeStatus')?.textContent.includes('2.100000'));
  const queries = await page.evaluate(() => window.headingRequests.statistics);
  let published, physicalSpectra;
  for (const frame of ['map','ego']) {
    await page.locator('#coordinate').selectOption(frame);
    const result = JSON.parse(await exported(page,'statsExport'));
    const raw = result.samples.find(r => Number(r.seq) === 340794);
    assert(raw);
    const v = result.headingDisplay.samples.find(r => r.id === raw.id);
    assert.equal(frame, result.headingDisplay.frame);
    near(v.bodyStateDeg, frame === 'ego' ? 0 : 131.445170958);
    near(v.bodyReferenceDeg, frame === 'ego' ? 10.121785664 : 141.566956621);
    near(v.rawBodyDeg, frame === 'ego' ? -.001004429 : 131.444166529);
    near(raw.bodyError, 10.121785664);
    near(raw.travelError, 8.014920998);
    if (published) { assert.deepEqual(raw, published); assert.deepEqual(result.spectra,physicalSpectra); }
    published = raw; physicalSpectra = result.spectra;
    const rows = csvParse((await exported(page,'statsCsv')).replace(/^\uFEFF/, ''));
    const row = rows.find(r => r.id === raw.id);
    assert.equal(row.heading_frame, frame);
    near(+row.display_bodyState_deg,v.bodyStateDeg);
    const report = await exported(page,'statsSvg');
    assert(report.includes(en ? 'Body heading' : '车身航向'));
    assert.equal((report.match(/data-pose-detail=/g) ?? []).length,7);
    assert.equal(await page.locator('#statisticsPage [data-pose-detail]').count(),7);
  }
  await jump(page,340795);
  const next = JSON.parse(await exported(page,'statsExport'));
  const same = next.headingDisplay.samples.find(r => r.id === published.id);
  near(same.bodyStateDeg, published.bodyState - next.headingDisplay.originHeadingDeg);
  assert.notEqual(next.headingDisplay.originControlId, published.id);
  assert.equal(next.start,2.1);
  assert.equal(await page.evaluate(() => window.headingRequests.statistics), queries);
  await jump(page,340794);
}

async function checkMpc(page) {
  await page.locator('[data-tab="solver"]').click();
  await page.waitForFunction(() => !document.querySelector('#solverExport')?.disabled);
  const read = async () => JSON.parse(await exported(page,'solverExport'));
  await page.locator('#coordinate').selectOption('ego');
  const before = await read();
  assert.equal(await page.locator('#solverPage [data-pose-detail]').count(),1);
  const first = report => report.headingDisplay.curves.find(c => c.id === '控制参考').points[0].headingDeg;
  near(first(before),10.121785664);
  await page.locator('#solverVariant').selectOption('smooth');
  const calls = await page.evaluate(() => window.headingRequests.solve);
  await page.locator('#solverRun').click();
  await page.waitForFunction(() => !document.querySelector('#solverRun')?.disabled && document.querySelector('#solverChart')?.dataset.plotState === 'ready');
  const ego = await read();
  assert(ego.trace?.length && ego.headingDisplay.curves.some(c => c.id === '空间插值参考'));
  await page.locator('#coordinate').selectOption('map');
  const map = await read();
  near(first(map),141.566956621);
  assert.deepEqual(map.recorded,ego.recorded);
  assert.deepEqual(map.states,ego.states);
  assert.deepEqual(map.trace,ego.trace);
  assert.deepEqual(map.effectiveInputs,ego.effectiveInputs);
  assert.equal(map.headingDisplay.frame,'map');
  assert((await exported(page,'solverSvg')).includes('data-series'));
  assert.equal(await page.evaluate(() => window.headingRequests.solve), calls + 1);
  return {iterations: ego.trace.length, curves: map.headingDisplay.curves.length, nativeDigest: nativeSolverDigest(ego)};
}

async function checkBoundaryRecording(browser, schema) {
  const frames = [101,102,103,104,105].map(seq => {
    const f = fixture(seq,seq >= 103,'empty');
    f.control.debug.simple_mpc_debug.raw_input_debug.initial_state.body_heading_rad = 0;
    f.plan.need_diagonal = seq !== 104;
    f.plan.diagonal_heading = .25;
    f.plan.trajectory_point.forEach((q, i) => {
      q.v = 2;
      q.path_point.theta = (i ? -179 : 179) * Math.PI / 180;
      if (i !== 2) q.diagonal_heading = i === 1 ? 0 : 10 * Math.PI / 180;
    });
    if (seq === 105) {
      delete f.plan.gear;
      delete f.plan.diagonal_heading;
      delete f.control.debug.simple_mpc_debug.raw_input_debug.initial_state.x_m;
    }
    return f;
  });
  const file = path.join(work,schema + '-headings.mcap');
  await writeHeadingMcap(file,frames,schema);
  const context = await browser.newContext({offline:true,viewport:{width:1440,height:900}});
  try {
    const page = await context.newPage();
    const profile = structuredClone(DEFAULT_PROFILE);
    profile.bindings.planBody.reverseOffset = Math.PI/2;
    profile.bindings.planTravel.reverseOffset = 0;
    await page.addInitScript(value => localStorage.setItem('century-control-analysis-profile-v1',value), JSON.stringify(profile));
    await page.goto(pathToFileURL(path.join(projectDir,releaseFilename)).href);
    await unlock(page,'page');
    await page.locator('#files').setInputFiles(file);
    await page.waitForFunction(() => document.querySelector('#cycleSource')?.textContent.includes('headings.mcap'));
    await page.locator('[data-tab="heading"]').click();
    await jump(page,103);
    const read = async () => csvParse((await exported(page,'headingCsv')).replace(/^\uFEFF/, ''));
    const of = (data,key) => data.filter(r => r.series_key === key);
    await page.locator('#coordinate').selectOption('map');
    const map = await read(), travel = of(map,'planning_travel'), body = of(map,'planning_body');
    assert.deepEqual(travel.slice(0,2).map(r=>Math.round(r.heading_deg)),[179,181]);
    assert.deepEqual(travel.slice(0,2).map(r=>Math.round(r.raw_heading_deg)),[179,-179]);
    near(+body[0].heading_deg,schema === 'point' ? 10 : .25*180/Math.PI);
    near(+body[1].heading_deg,schema === 'point' ? 0 : .25*180/Math.PI);
    assert.equal(body[2].raw_field,'diagonal_heading');
    await page.locator('#coordinate').selectOption('ego');
    const converted = await read();
    near(+of(converted,'planning_travel')[0].heading_deg,-1);
    near(+of(converted,'planning_body')[0].heading_deg,(schema === 'point' ? 10 : .25*180/Math.PI)-180);
    await jump(page,104);
    assert.equal(of(await read(),'planning_body')[0].raw_field,'trajectory_point[].path_point.theta');
    await jump(page,105);
    assert.equal(await page.locator('#coordinate').inputValue(),'map');
    assert.equal(of(await read(),'planning_body')[2].heading_deg,'');
    await jump(page,103);
    await page.locator('[data-tab="statistics"]').click();
    await page.locator('#coordinate').selectOption('map');
    await page.locator('#statsRun').click();
    await page.waitForFunction(() => document.querySelector('#rangeStatus')?.textContent.includes('0.000000'));
    const result = JSON.parse(await exported(page,'statsExport'));
    assert.deepEqual(result.samples.slice(0,4).map(r=>r.stateDirection),['forward','forward','reverse','reverse']);
    const split = await page.locator('#bodyTimeChart').evaluate(svg => {
      const group = svg.querySelector('g[data-series="bodyState"][data-mark-kind="line"]');
      return group ? [...group.querySelectorAll('path')].reduce((n,p)=>n+(p.getAttribute('d')?.match(/M/gi)?.length ?? 0),0) : 0;
    });
    assert(split >= 2,'gear change must split the plotted body headings; found ' + split);
  } finally { await context.close(); }
}

function nativeSolverDigest(report) {
  return sha(JSON.stringify([report.recorded, report.effectiveInputs, report.states, report.controls,
    report.references, report.summary, report.trace]));
}

async function baselineDigest(browser, html) {
  const context = await browser.newContext({offline:true,viewport:{width:1440,height:1000}});
  try {
    const page = await context.newPage();
    await page.goto(pathToFileURL(path.resolve(html)).href);
    await unlock(page,'page');
    await page.locator('#files').setInputFiles(capture);
    await page.waitForFunction(name => document.querySelector('#cycleSource')?.textContent.includes(name),path.basename(capture),{timeout:150000});
    await jump(page,340794);
    await page.locator('[data-tab="solver"]').click();
    await page.waitForFunction(() => !document.querySelector('#solverExport')?.disabled);
    await page.locator('#solverVariant').selectOption('smooth');
    await page.locator('#solverRun').click();
    await page.waitForFunction(() => !document.querySelector('#solverRun')?.disabled && document.querySelector('#solverChart')?.dataset.plotState === 'ready');
    return nativeSolverDigest(JSON.parse(await exported(page,'solverExport')));
  } finally { await context.close(); }
}

let browser;
try {
  assert(captureDigests.has(sha(await readFile(capture))), "Unexpected source recording.");
  browser = await chromium.launch({channel:'msedge',env:{...process.env,XDG_CONFIG_HOME:work,XDG_CACHE_HOME:work}});
  for (const schema of ['point','legacy']) await checkBoundaryRecording(browser,schema);
  console.log('Point and legacy recording schemas passed the release boundary checks.');
  const baseline = process.argv[3] && await baselineDigest(browser, process.argv[3]);
  for (const [dir,width,en] of [['',1440,false],['dist',390,true]]) {
    const context = await browser.newContext({offline:true,viewport:{width,height:width === 390 ? 844 : 1000}});
    try {
      const page = await context.newPage();
      await page.addInitScript(() => {
        window.headingRequests = {statistics:0, solve:0};
        const post = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function(request, ...rest) {
          if (request?.kind === 'solve' || request?.kind === 'statistics') window.headingRequests[request.kind]++;
          return post.call(this,request,...rest);
        };
      });
      await page.goto(pathToFileURL(path.join(projectDir,dir,releaseFilename)).href);
      await unlock(page,'page');
      if (en) { await chooseLanguage(page,'en'); await page.locator('#theme').click(); }
      await page.locator('#files').setInputFiles(capture);
      await page.waitForFunction(name => document.querySelector('#cycleSource')?.textContent.includes(name),path.basename(capture),{timeout:150000});
      await page.locator('[data-tab="heading"]').click();
      await jump(page,340794);
      await checkHeading(page,'map',en);
      await checkHeading(page,'ego',en);
      await checkStatistics(page,en);
      const mpc = await checkMpc(page);
      if (baseline) assert.equal(mpc.nativeDigest, baseline);
      console.log(JSON.stringify({file:samples.input(capture).name,entry:dir || 'root',width,language:en?'en':'zh-CN',theme:en?'dark':'light',planningNodes:75,...mpc}));
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  await rm(work,{recursive:true,force:true});
}
