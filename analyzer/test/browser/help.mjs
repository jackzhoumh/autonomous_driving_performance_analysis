import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {projectDir, releaseFilename} from '../../../build/paths.ts';
import {sampleRecord} from '../../../testing/fixtures/conversion.ts';
import {fixture, headingMcap} from '../../../testing/fixtures/travel-fixture.ts';
import {useReleaseSelectors} from './direct-entry.mjs';
import {chooseLanguage} from './choose-option.mjs';
import {unlock} from './login.mjs';

useReleaseSelectors(import.meta.url);
const scratch=await mkdtemp(path.join(tmpdir(),'analysis-help-'));
const browser=await chromium.launch({channel:'msedge',headless:true,env:{...process.env,XDG_CONFIG_HOME:scratch,XDG_CACHE_HOME:scratch}});
const issues=[];
async function pageAt(mobile=false) {
  const context=await browser.newContext({offline:true,hasTouch:mobile,viewport:mobile?{width:390,height:844}:{width:1440,height:960}});
  const page=await context.newPage();
  page.on('pageerror',e=>issues.push(e.message));
  page.on('request',r=>{if (/^https?:/.test(r.url())) issues.push(r.url());});
  await page.goto(pathToFileURL(path.join(projectDir,mobile?'dist':'',releaseFilename)).href);
  await unlock(page,'page');
  return page;
}
async function openSettings(page) {
  await page.locator('#settings').click(); await unlock(page,'settings');
}
async function advanced(page) { await openSettings(page); await page.locator('#settings-tab-advanced').click(); }
const article=page=>page.locator('[data-guide-reading]');
async function help(page,from) {
  await page.locator('[data-guide-open="'+from+'"]:visible').click();
  await article(page).waitFor();
}
async function closeHelp(page) {
  await page.keyboard.press('Escape');
  await article(page).waitFor({state:'hidden'});
}
async function pause(page) {
  await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+600);
}
try {
  const page=await pageAt();
  await help(page,'workspace');
  assert.match(await article(page).innerText(),/快速入门/);
  assert.match(await article(page).innerText(),/空载时的录包拖放框/);
  assert.match(await article(page).innerText(),/加载框底部和按钮固定在分析标签栏上方/);
  const search=page.getByLabel('搜索帮助',{exact:true});
  await search.fill('更换数据集');
  await article(page).getByRole('button', {name:'更换数据集', exact:true}).click();
  assert.match(await article(page).innerText(), /新数据载入成功后整批替换/);
  await search.fill('Tencent Docs');
  await article(page).getByRole('button', {name: '打开 HTML 附件', exact: true}).click();
  assert.match(await article(page).innerText(), /若一直停在这里，请下载后用系统浏览器打开。/);
  await search.fill('5/5');
  await article(page).getByRole('button', {name: '启动阶段与故障', exact: true}).click();
  assert.match(await article(page).innerText(), /4\/5 解密并解压资源/);
  await search.fill('station_error');
  const hits=article(page).getByRole('button',{name:'里程误差',exact:true});
  await hits.first().click();
  assert.match(await article(page).innerText(),/debug.simple_mpc_debug.station_error/);
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.guideArticle),'binding.stationError');
  await search.fill('no-such-signal-4711');
  await article(page).getByText('未找到匹配项，可改用曲线名、逻辑键或字段路径。').waitFor();
  await closeHelp(page);
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.guideOpen),'workspace');
  await openSettings(page);
  await page.locator('#profileName').fill('help draft');
  await help(page,'settings');
  assert.match(await article(page).innerText(),/配置管理/);
  await closeHelp(page);
  assert.equal(await page.locator('#profileName').inputValue(),'help draft');
  await page.locator('#profileCancel').click(); await page.locator('#settingsLeaveDiscard').click();
  await openSettings(page);
  await page.locator('#settings-tab-profile').hover();
  await page.getByRole('tooltip').waitFor();
  await page.locator('#settings-tab-signals').click();
  await page.locator('#bindingKey').selectOption('planSpeed');
  const originalPath=await page.locator('#bindingPath').inputValue();
  await page.locator('#bindingPath').fill('custom_speed_field');
  await page.locator('#profileApply').click(); await page.locator('#settingsDialog').waitFor({state:'hidden'});
  await help(page,'workspace'); await search.fill('custom_speed_field');
  await article(page).getByRole('button',{name:'规划速度',exact:true}).click();
  assert.match(await article(page).innerText(),/trajectory_point\[\]\.custom_speed_field/);
  await closeHelp(page); await openSettings(page); await page.locator('#settings-tab-signals').click();
  await page.locator('#bindingKey').selectOption('planSpeed'); await page.locator('#bindingPath').fill(originalPath);
  await page.locator('#profileApply').click(); await page.locator('#settingsDialog').waitFor({state:'hidden'});
  await page.locator('#openConversion').click();
  const input=sampleRecord('help-conversion.record',[{t:1000n,data:[8,7]}]);
  await page.locator('#conversionFiles').setInputFiles({name:input.name,mimeType:'application/octet-stream',buffer:Buffer.from(await input.arrayBuffer())});
  await page.evaluate(()=>{
    const post=Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(request,...rest) {
      if (request.kind!=='convert') return post.call(this,request,...rest);
      window.startHelpConversion=()=>{Worker.prototype.postMessage=post;post.call(this,request,...rest);};
    };
  });
  await page.locator('#conversionRun').click();
  await page.waitForFunction(()=>typeof window.startHelpConversion==='function');
  await help(page,'conversion'); assert.match(await article(page).innerText(),/本地数据转换/);
  await page.evaluate(()=>window.startHelpConversion());
  await page.waitForFunction(()=>!document.querySelector('#conversionResults').hidden);
  await closeHelp(page); assert(await page.locator('#conversionDialog').isVisible());
  assert.match(await page.locator('#conversionPaths').innerText(),/help-conversion/);
  await page.locator('#conversionClose').click();
  await page.locator('[data-tab="speed"]').click();
  const target=page.locator('[data-signal="speed.planning"]').first(), tip=page.getByRole('tooltip');
  await target.scrollIntoViewIfNeeded();
  await page.clock.install(); await pause(page);
  await target.dispatchEvent('pointerover',{pointerType:'mouse'});
  await page.clock.runFor(999); assert.equal(await tip.count(),0);
  await page.clock.runFor(1); assert.equal(await tip.count(),0);
  await page.clock.runFor(1); await page.clock.runFor(50);
  assert.match(await tip.innerText(),/trajectory_point\[\]\.v/);
  await page.keyboard.press('Escape'); await page.clock.resume();
  await advanced(page);
  const field=page.locator('#tooltipDelaySec'),slider=page.getByRole('slider',{name:'悬停与长按提示阈值'});
  assert.equal(Number(await field.inputValue()),1);
  await slider.focus(); await slider.press('ArrowUp'); assert.equal(Number(await field.inputValue()),1.1);
  await field.fill('12.3'); await page.locator('#profileApply').click();
  await page.locator('#settingsDialog').waitFor({state:'hidden'});
  await page.reload(); await unlock(page,'page'); await advanced(page);
  assert.equal(Number(await field.inputValue()),12.3);
  await field.fill('1'); await page.locator('#profileApply').click();
  await page.locator('#settingsDialog').waitFor({state:'hidden'});
  const record=await headingMcap();
  await page.locator('#files').setInputFiles({name:'help-source.mcap',mimeType:'application/octet-stream',buffer:record});
  await page.locator('[data-tab="speed"]').click();
  await page.waitForFunction(()=>document.querySelector('[data-signal="speed.planning"]')?.dataset.curveSource?.includes('help-source.mcap'));
  await target.hover(); await tip.filter({hasText:'help-source.mcap'}).waitFor();
  await page.keyboard.press('Escape');
  const chart=page.locator('#speedChart').locator('..');
  await chart.locator('[data-chart-action="fullscreen"]').click();
  await help(page,'chart'); assert.match(await article(page).innerText(),/速度序列/);
  await closeHelp(page); assert(await chart.locator('[data-guide-open="chart"]').isVisible());
  await page.keyboard.press('Escape');
  const overlayFile=await headingMcap([fixture(301,false,'full')]);
  await page.locator('#files').setInputFiles([
    {name:'first.mcap',mimeType:'application/octet-stream',buffer:record},
    {name:'second.mcap',mimeType:'application/octet-stream',buffer:overlayFile},
  ]);
  await page.locator('[data-tab="trajectory"]').click();
  async function selectCycle(seq) {
    await page.locator('#seqInput').fill(String(seq)); await page.locator('#seqInput').press('Enter');
    await page.waitForFunction(n=>document.querySelector('#cycleSequence')?.textContent.includes(String(n)) &&
      document.querySelector('#cycleLoadStatus')?.dataset.state==='ready',seq);
  }
  await page.waitForFunction(()=>document.querySelector('#fileSummary')?.textContent.includes('second.mcap'));
  await selectCycle(41); await page.locator('#pin').click(); await selectCycle(301);
  await page.locator('#coordinate').selectOption('map');
  const overlay=page.locator('#trajectoryLegend [data-signal="trajectory.planning"]');
  await page.waitForFunction(()=>document.querySelectorAll('#trajectoryLegend [data-signal="trajectory.planning"]').length===2);
  const sources=await overlay.evaluateAll(items=>items.map(item=>item.dataset.curveSource));
  assert(sources.some(s=>s.includes('first.mcap') && !s.includes('second.mcap')));
  assert(sources.some(s=>s.includes('second.mcap') && !s.includes('first.mcap')));
  await page.context().close();

  const mobile=await pageAt(true), touch=await mobile.context().newCDPSession(mobile);
  await chooseLanguage(mobile,'en'); await mobile.locator('#theme').click();
  await help(mobile,'workspace');
  await mobile.getByRole('combobox',{name:'Help contents'}).waitFor();
  await mobile.getByLabel('Search help',{exact:true}).fill('speed.integrated');
  await article(mobile).getByRole('button',{name:/speed/i}).first().click();
  assert.match(await article(mobile).innerText(),/½jᵢΔt²/);
  assert(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await closeHelp(mobile);
  await mobile.locator('[data-tab="speed"]').click();
  const choice=mobile.locator('[data-signal="speed.planning"]').first(), box=choice.getByRole('checkbox');
  const initial=await box.isChecked();
  await choice.tap(); assert.notEqual(await box.isChecked(),initial);
  assert.equal(await mobile.getByRole('tooltip').count(),0);
  await choice.scrollIntoViewIfNeeded(); await mobile.clock.install(); await pause(mobile);
  async function start(locator) {
    const r=await locator.boundingBox();
    const points=[{x:r.x+r.width/2,y:r.y+r.height/2,id:1}];
    await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points});
    return points;
  }
  const end=()=>touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await start(choice);
  await mobile.clock.runFor(1000); assert.equal(await mobile.getByRole('tooltip').count(),0);
  await mobile.clock.runFor(100); await mobile.getByRole('tooltip').filter({hasText:'trajectory_point[].v'}).waitFor();
  await end(); await mobile.clock.runFor(100); assert.notEqual(await box.isChecked(),initial);
  assert(await mobile.getByRole('tooltip').isVisible());
  await choice.tap(); assert.equal(await box.isChecked(),initial);
  const points=await start(choice);
  await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{...points[0],y:points[0].y+21}]});
  await mobile.clock.runFor(1200); assert.equal(await mobile.getByRole('tooltip').count(),0); await end();
  await start(choice);
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[...points,{...points[0],x:points[0].x+22,id:2}]});
  await mobile.clock.runFor(1200); assert.equal(await mobile.getByRole('tooltip').count(),0); await end();
  await mobile.clock.resume();
  await advanced(mobile);
  const number=mobile.locator('#tooltipDelaySec'), handle=mobile.getByRole('slider',{name:'Hover and long-press delay'});
  await number.fill('1.0'); await handle.scrollIntoViewIfNeeded();
  const step=await handle.evaluate(el=>el.closest('[data-delay-editor]').children[1].getBoundingClientRect().height/99);
  const [finger]=await start(handle);
  // Begin a real drag past the browser's touch slop, then move a single notch in each direction.
  for (const [steps,expected] of [[20,3.0],[21,3.1],[20,3.0]]) {
    await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{...finger,y:finger.y-Math.round(steps*step)}]});
    await mobile.waitForFunction(v=>Number(document.getElementById('tooltipDelaySec').value)===v,expected,{timeout:3000});
  }
  await end();
  await number.fill('0'); await mobile.locator('#profileApply').click();
  await mobile.locator('#settingsDialog').waitFor({state:'hidden'});
  const button=mobile.locator('#openConversion'); await button.scrollIntoViewIfNeeded(); await pause(mobile);
  await start(button); await mobile.clock.runFor(100);
  assert(await mobile.getByRole('tooltip').isVisible(),JSON.stringify(await button.evaluate(el=>{const r=el.getBoundingClientRect();return {target:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.outerHTML.slice(0,250),tips:[...document.querySelectorAll('[role=tooltip]')].map(e=>e.textContent),scale:visualViewport.scale,top:r.top};}))); await end();
  assert(await mobile.locator('#conversionDialog').isVisible());
  await mobile.locator('#conversionClose').click(); await start(button); await mobile.clock.runFor(1200); await end();
  assert(await mobile.locator('#conversionDialog').isHidden());
  await mobile.clock.resume();
  await mobile.locator('#files').setInputFiles({name:'touch-export.mcap',mimeType:'application/octet-stream',buffer:record});
  await mobile.locator('[data-tab="speed"]').click();
  await mobile.waitForFunction(()=>document.querySelector('[data-signal="speed.planning"]')?.dataset.curveSource?.includes('touch-export.mcap'));
  let downloads=0; mobile.on('download',()=>downloads++);
  const csv=mobile.locator('#speedCsv'); await csv.scrollIntoViewIfNeeded();
  await pause(mobile); await start(csv); await mobile.clock.runFor(1100); await end(); await mobile.clock.runFor(120);
  assert.equal(downloads,0); await mobile.clock.resume();
  const downloaded=mobile.waitForEvent('download'); await csv.tap(); assert.match((await downloaded).suggestedFilename(),/speeds\.csv/);
  assert.equal(downloads,1); await touch.detach(); await mobile.context().close();
  assert.deepEqual(issues,[]);
  console.log('Offline help, bilingual signal search, focus, context, delay settings, recorded provenance and touch gestures passed.');
} finally { await browser.close(); await rm(scratch,{recursive:true,force:true}); }
