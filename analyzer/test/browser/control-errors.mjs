import {samples} from '../../../build/recording-samples.ts';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {upgradeFixture} from '../../../testing/fixtures/upgrade-fixture.ts';
import {csvParse} from 'd3-dsv';
import {projectDir,releaseFilename} from '../../../build/paths.ts';
import {useReleaseSelectors} from './direct-entry.mjs';
import {unlock} from './login.mjs';
import {chooseLanguage} from './choose-option.mjs';

useReleaseSelectors(import.meta.url);
const args = process.argv.slice(2);
const entry = path.resolve(args.find(arg => !arg.startsWith('--')) ?? path.join(projectDir,releaseFilename));
const baseline = args.includes('--baseline');
const en = args.includes('--english');
const temp = await mkdtemp(path.join(tmpdir(),'adpa-errors-browser-'));
const browser = await chromium.launch({channel:'msedge',headless:true,env:{...process.env,XDG_CONFIG_HOME:temp,XDG_CACHE_HOME:temp}});
const context = await browser.newContext({viewport:en ? {width:390,height:844} : {width:1440,height:960},offline:true,hasTouch:en});
const page = await context.newPage();
const failures = [];
page.on('pageerror', err => {failures.push(err.message);console.error(err.message);});
page.on('request',req=>{if (/^https?:/.test(req.url())) failures.push(req.url());});
const active = () => page.waitForFunction(() => document.querySelector('#cycleLoadStatus')?.dataset.state === 'ready',undefined,{timeout:120000});
async function download(id) {
  const wait = page.waitForEvent('download');
  await page.locator('#'+id).click();
  return readFile(await (await wait).path(),'utf8');
}
async function inspectReport(xml,name,count) {
  const file=path.join(temp,name+'.svg');
  await writeFile(file,xml);
  const preview=await page.context().newPage();
  try {
    await preview.goto(pathToFileURL(file).href);
    const result=await preview.evaluate(()=>{
      const root=document.documentElement, v=root.viewBox.baseVal;
      const figures=[...root.querySelectorAll('[data-report-figure]')];
      const outside=[...root.querySelectorAll('text')].filter(label=>{
        const b=label.getBoundingClientRect(), frame=root.getBoundingClientRect();
        const plot=label.closest('svg[aria-label]')?.getBoundingClientRect() ?? frame;
        return b.left<plot.left-1 || b.right>plot.right+1 || b.top<plot.top-1 || b.bottom>plot.bottom+1;
      }).map(el=>el.textContent);
      return {width:v.width,height:v.height,physical:[root.getAttribute('width'),root.getAttribute('height')],
        tableRows:root.querySelectorAll('[data-report-table] [role="row"]').length,
        locations:figures.map(f=>{const m=f.transform.baseVal.getItem(0).matrix; return [m.e,m.f];}),
        missing:root.querySelectorAll('[data-report-missing]').length,
        trace:root.querySelector('[data-report-figure] [data-mark-kind="line"] path')?.getAttribute('d'),
        outside,text:root.textContent, rendered:root.getBoundingClientRect().height};
    });
    assert.equal(result.width,1360,name);
    assert.deepEqual(result.physical,['1360',String(result.height)],name);
    assert.equal(result.locations.length,count,name);
    assert.deepEqual(result.outside,[],name);
    if (count>1) assert(result.rendered>844,name+' standalone scrolling');
    return result;
  } finally {await preview.close();}
}
async function verifyOtherDownloads() {
  for (const [tab,id,count] of [['trajectory','trajectorySvg',1],['heading','headingSvg',1],['speed','speedSvg',1],
      ['solver','solverSvg',1],['statistics','statsSvg',9]]) {
    await page.locator('[data-tab="'+tab+'"]').click(); await active();
    if (tab==='statistics') {
      await page.locator('#statsStart').fill('69.441961730'); await page.locator('#statsEnd').fill('79.441961730');
      await page.locator('#statsRun').click(); await page.locator('#rangeStatus').filter({hasText:'501'}).waitFor();
    }
    const normal=await inspectReport(await download(id),tab,count);
    const original=page.viewportSize();
    await page.setViewportSize(en?{width:1440,height:960}:{width:390,height:844});
    const resized=await inspectReport(await download(id),tab+'-resized',count);
    assert.equal(resized.height,normal.height,tab);
    assert.deepEqual(resized.locations,normal.locations,tab);
    assert.equal(resized.trace,normal.trace,tab);
    await page.setViewportSize(original);
  }
}
async function verifyMultipleFiles() {
  const buffer=Buffer.from(await (await upgradeFixture()).arrayBuffer());
  const names=['A-'+ 'long-recording-name-'.repeat(8)+'.mcap','B-'+ 'second-control-stream-'.repeat(7)+'.mcap'];
  await page.locator('[data-tab="controlErrors"]').click();
  const mode=page.getByRole('combobox',{name:en?'Time window':'时窗'});
  await mode.click();
  await page.locator('#controlErrorsControls').getByText(en?'Full recording':'全包',{exact:true}).filter({visible:true}).last().click();
  await page.locator('#files').setInputFiles(names.map(name=>({name,mimeType:'application/octet-stream',buffer})));
  await page.locator('tr[data-row-key="stationError"]').getByText('8 / 8',{exact:true}).first().waitFor();
  const result=await inspectReport(await download('controlErrorsSvg'),'multiple-files',43);
  for (const name of names) assert(result.text.includes(name),name);
  assert(result.text.includes('F1 · /century/control') && result.text.includes('F2 · /century/control'));
}
async function sourceChecks() {
  await page.locator('#seqInput').fill('341239'); await page.locator('#seqInput').press('Enter');
  await page.waitForFunction(()=>document.querySelector('#cycleSequence').textContent.includes('341239'));
  await active();
  const cases = [
    ['trajectory','#trajectoryLegend [data-curve-source]'],
    ['trajectorySequence','#trajectorySequenceSwitches label[data-curve-source]'],
    ['heading','#seriesSwitches label[data-curve-source]'],
    ['speed','#speedSwitches label[data-curve-source]'],
    ['statistics','#errorTimeLegend [data-curve-source]'],
    ['timing','#timingFigures .legend:not(.chart-fullscreen-legend) [data-curve-source]'],
    ['solver','#solverLegend [data-curve-source]'],
  ];
  for (const [tab,selector] of cases) {
    await page.locator('[data-tab="' + tab + '"]').click(); await active();
    if (tab === 'statistics') {
      await page.locator('#statsStart').fill('41'); await page.locator('#statsEnd').fill('43');
      await page.locator('#statsRun').click(); await page.locator('#rangeStatus').filter({hasText:/个控制周期|control cycles/i}).waitFor();
    }
    const controls = page.locator(selector);
    await controls.first().waitFor();
    const details = await controls.evaluateAll(nodes => nodes.map(e => e.dataset.curveSource));
    assert(details.every(Boolean), tab);
    assert(details.some(s => s.includes(path.basename(samples.resolve('sample-j.mcap'))) && s.includes('/century/')),tab+' '+details);
    const first=controls.first(); await first.scrollIntoViewIfNeeded(); await first.hover();
    await page.getByRole('tooltip').filter({hasText:'/century/'}).waitFor();
    if (tab === 'trajectory') {
      await page.locator('#trajectoryChart').locator('..').locator('[data-chart-action="fullscreen"]').click();
      const full=page.locator('.is-fullscreen .chart-fullscreen-legend [data-curve-source]').first();
      await full.focus(); await page.getByRole('tooltip').filter({hasText:'trajectory_point'}).waitFor();
      await page.keyboard.press('Escape');
    }
    if (tab === 'solver') {
      await page.locator('#solverVariant').selectOption('smooth');
      await page.locator('#solverRun').click();
      await page.locator('#solverLegend [data-curve-source*="references[][2]"]').first().waitFor();
      await page.locator('#solverLegend [data-curve-source*="states[][2]"]').first().waitFor();
    }
    if (tab === 'heading') {
      await page.locator('#series-planning_integrated_body').hover();
      await page.locator('#planningHeadingHelp').filter({hasText:'trajectory_point'}).waitFor();
      await page.keyboard.press('Escape');
    }
  }
}
try {
  await page.goto(pathToFileURL(entry).href); await unlock(page,'page');
  if (en) {await chooseLanguage(page,'en');await page.locator('#theme').click();}
  await page.locator('#files').setInputFiles(samples.resolve('sample-j.mcap'));
  await active();
  await page.locator('#seqInput').fill('342934'); await page.locator('#seqInput').press('Enter');
  await page.waitForFunction(()=>document.querySelector('#cycleSequence').textContent.includes('342934')); await active();
  if (baseline) {
    await page.locator('[data-tab="statistics"]').click();
    await page.locator('#statsStart').fill('69.441961730'); await page.locator('#statsEnd').fill('79.441961730');
    await page.locator('#statsRun').click(); await page.locator('#rangeStatus').filter({hasText:'501'}).waitFor();
    const rows=csvParse(await download('statsCsv')), current=rows.find(r=>r.seq==='342934');
    assert.equal(rows.length,501);
    assert(Math.abs(Number(current.frontCommandAngleError)-.188078019)<1e-8);
    assert.equal(rows.filter(r=>r.stationError!=='').length,409);
  } else {
    await page.locator('[data-tab="controlErrors"]').click();
    await page.locator('#controlErrorsStatus').filter({hasText:'501'}).waitFor();
    const table=page.locator('#controlErrorsTable');
    const row=table.locator('tr[data-row-key="stationError"]');
    await row.getByText('409 / 501',{exact:true}).waitFor();
    assert.equal(await page.locator('#controlErrorsDetails [data-error-metric]:visible').count(),13);
    assert.equal(await page.locator('#controlErrorsTrends .chart-frame').count(),4);
    assert(Math.abs(Number(await row.locator('td').nth(7).locator('span').last().innerText())-.027723794)<1e-6);
    const steering=table.locator('tr[data-row-key="frontCommandAngleError"] td').nth(2).locator('span').last();
    assert.equal(await steering.innerText(),'0.188078');
    const select = page.getByRole('combobox',{name:en?'Command error basis':'指令误差口径'});
    await select.click(); await page.locator('#controlErrorsControls').getByText(en?'MPC command':'MPC 指令',{exact:true}).filter({visible:true}).last().click();
    await steering.filter({hasText:'—'}).waitFor();
    const rawCsv = await download('controlErrorsCsv');
    if (process.env.ADPA_ERRORS_CSV) await writeFile(process.env.ADPA_ERRORS_CSV,rawCsv);
    const samples=csvParse(rawCsv);
    assert.equal(samples.length,501);
    assert.equal(samples.filter(r=>r['stationError [m]']!=='' && Math.abs(Number(r['stationError [m]']))<=.01).length,323);
    const c=samples.find(r=>r.control_seq==='342934');
    const recorded = {'stationError [m]':.006467751, 'longitudinalError [m]':.000000220, 'lateralError [m]':-.001726109,
      'bodyError [°]':-.349642666, 'travelError [°]':-.109889931, 'frontSpeedError [m/s]':-.072999628,
      'rearSpeedError [m/s]':-.069999636, 'frontCommandAngleError [°]':.188078019, 'rearCommandAngleError [°]':.153446556,
      'frontTrackingError [°]':.308047869, 'rearTrackingError [°]':.171457883,
      'bodyRateError [°/s]':-.016886332252,'travelRateError [°/s]':-.060414719020,
      'frontCommandRateError [°/s]':2.189785729942,'rearCommandRateError [°/s]':.048147413505,
      'frontMpcSpeedError [m/s]':-.072999628,'rearMpcSpeedError [m/s]':-.069999636};
    for (const [column, expected] of Object.entries(recorded)) {
      assert(c[column] !== '' && Math.abs(Number(c[column])-expected)<1e-8,column);
    }
    assert.equal(c.front_mpc_angle_basis,'missing'); assert.equal(c.display_command_basis,'mpc');
    assert.equal(c.body_rate_basis,'solve'); assert.equal(c['frontMpcRateError [°/s]'],'');
    assert.equal(c['frontMpcAngleError [°]'],'');
    if (process.env.ADPA_ERRORS_SCREENSHOT) {
      await page.locator('#controlErrorsPage h2').scrollIntoViewIfNeeded();
      await page.screenshot({path:process.env.ADPA_ERRORS_SCREENSHOT,animations:'disabled'});
      const section=page.locator('[data-error-metric="stationError"]');
      await section.locator('h3').evaluate(el => window.scrollBy({behavior:'instant',
        top:el.getBoundingClientRect().top - document.getElementById('analysisNavigation').getBoundingClientRect().bottom - 8}));
      await page.screenshot({path:process.env.ADPA_ERRORS_SCREENSHOT.replace('.png','-detail.png'),animations:'disabled'});
    }
    const box=row.locator('[data-curve-source]');
    await box.scrollIntoViewIfNeeded(); await box.hover(); await page.getByRole('tooltip').filter({hasText:'debug.simple_mpc_debug.station_error'}).waitFor();
    await box.locator('input').uncheck(); assert(await page.locator('[data-error-metric="stationError"]').isHidden());
    await box.locator('input').check();
    const chart=page.locator('#errorsTimestationErrorChart');
    const hist=page.locator('#errorsDensitystationErrorChart'), cdf=page.locator('#errorsCdfstationErrorChart');
    await page.waitForFunction(()=>document.querySelector('#errorsDensitystationErrorChart')?.dataset.plotState==='ready');
    assert(await hist.locator('[data-mark-kind="bins"] path').count()>0);
    assert(await cdf.locator('[data-mark-kind="cdf"] path').count()>0);
    const a=await chart.boundingBox(), b=await hist.boundingBox();
    const e=await cdf.boundingBox(), full=await table.boundingBox();
    assert(Math.abs(a.width-full.width)<3 && b.y>a.y+a.height-2);
    assert(en ? e.y>b.y+b.height-2 : e.x>b.x+b.width-2 && Math.abs(e.y-b.y)<3);
    const summary=await page.locator('#controlErrorsTrends .chart-frame > svg[aria-label]').evaluateAll(graphs=>graphs.map(g=>{
      const r=g.getBoundingClientRect();return [r.x,r.y,r.width];
    }));
    assert.equal(summary.length,4);
    assert.equal(await page.locator('#controlErrorsTrends [data-pose-detail]').count(), 4);
    assert.equal(await page.locator('[data-error-metric="stationError"] [data-pose-detail]').count(), 1);
    assert(en ? summary[1][1]>summary[0][1] : summary[1][0]>summary[0][0] && Math.abs(summary[1][1]-summary[0][1])<3);
    assert(await table.evaluate(el=>el.scrollWidth<=el.clientWidth+2 && el.scrollHeight<=el.clientHeight+2));
    await chart.locator('..').locator('[data-chart-action="zoom"]').click();
    await chart.hover(); await page.mouse.wheel(0,-300);
    assert.equal(await row.locator('td').nth(3).locator('span').last().innerText(),'409 / 501');
    const legend=hist.locator('..').locator('..').locator('.legend:not(.chart-fullscreen-legend) [data-curve-source]').first();
    if (en) {
      await legend.scrollIntoViewIfNeeded();
      const point=await legend.boundingBox(), touch=await page.context().newCDPSession(page);
      await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:point.x+point.width/2,y:point.y+point.height/2}]});
      await page.getByRole('tooltip').filter({hasText:'station_error'}).waitFor();
      await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]}); await touch.detach();
    } else await legend.focus();
    await page.getByRole('tooltip').filter({hasText:'station_error'}).waitFor();
    const xml=await download('controlErrorsSvg');
    assert(xml.includes('data-mark-kind="bins"'));
    const layout=await inspectReport(xml,'control-errors',43);
    assert.equal(layout.tableRows,14);
    assert.deepEqual(layout.locations.slice(0,4).map(p=>p[0]),[32,692,32,692]);
    assert.equal(layout.locations[4][0],32);
    assert(layout.locations[5][1]>layout.locations[4][1]);
    assert.deepEqual(layout.locations.slice(5,7).map(p=>p[0]),[32,692]);
    assert(layout.text.includes('342934') && layout.text.includes(en?'MPC command':'MPC 指令'));
    assert(layout.text.includes(en?'No verified MPC candidate steering angle recorded':'未记录可核实的 MPC 候选转角'));
    assert(layout.missing>=12,'four candidate angle and rate metrics retain three empty slots each');
    const originalSize=page.viewportSize();
    await page.setViewportSize(en?{width:1440,height:960}:{width:390,height:844});
    const otherSize=await inspectReport(await download('controlErrorsSvg'),'same-language-other-width',43);
    assert.deepEqual(otherSize.locations,layout.locations);
    assert.equal(otherSize.height,layout.height); assert.equal(otherSize.trace,layout.trace);
    await page.setViewportSize(originalSize);
    const started=page.waitForEvent('download');
    await page.evaluate(()=>{
      document.getElementById('controlErrorsSvg').click();
      document.getElementById('seqInput').value='342933'; document.getElementById('jumpSeq').click();
    });
    const frozen=await inspectReport(await readFile(await (await started).path(),'utf8'),'cycle-snapshot',43);
    assert.equal(frozen.text,layout.text);
    await page.locator('#cycleSequence').filter({hasText:'342933'}).waitFor(); await active();
    await page.locator('#seqInput').fill('342934'); await page.locator('#seqInput').press('Enter');
    await row.getByText('409 / 501',{exact:true}).waitFor();
    await box.locator('input').uncheck();
    assert.equal((await inspectReport(await download('controlErrorsSvg'),'partial',40)).tableRows,13);
    await box.locator('input').check();
    const window=page.getByRole('combobox',{name:en?'Time window':'时窗'});
    await window.click(); await page.locator('#controlErrorsControls').getByText(en?'Current cycle only':'仅当前周期',{exact:true}).filter({visible:true}).last().click();
    await row.getByText('1 / 1',{exact:true}).waitFor();
    await window.click(); await page.locator('#controlErrorsControls').getByText(en?'Full recording':'全包',{exact:true}).filter({visible:true}).last().click();
    await row.getByText('4760 / 6000',{exact:true}).waitFor();
    await window.click(); await page.locator('#controlErrorsControls').getByText(en?'Custom interval':'自定义起止',{exact:true}).filter({visible:true}).last().click();
    await page.getByRole('spinbutton',{name:en?'Start':'开始',exact:true}).fill('200');
    await page.getByRole('spinbutton',{name:en?'End':'结束',exact:true}).fill('210');
    await page.getByRole('button',{name:en?'Apply window':'应用时窗',exact:true}).click();
    await row.getByText('0 / 0',{exact:true}).waitFor();
    await verifyOtherDownloads();
    if (args.includes('--sources')) await sourceChecks();
    await verifyMultipleFiles();
  }
  assert.deepEqual(failures,[]);
  console.log('Verified',path.basename(entry),baseline?'frozen statistics':'control errors',en?'390px English/dark':'1440px Chinese/light');
} finally {await browser.close(); await rm(temp,{recursive:true,force:true});}
