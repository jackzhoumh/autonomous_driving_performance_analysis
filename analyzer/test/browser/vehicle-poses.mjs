import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {csvParse} from 'd3-dsv';
import {projectDir} from '../../../build/paths.ts';
import {samples} from '../../../build/recording-samples.ts';
import {checkChartSizes} from './chart-viewport.mjs';
import {chooseLanguage} from './choose-option.mjs';
import {useReleaseSelectors} from './direct-entry.mjs';
import {unlock} from './login.mjs';

useReleaseSelectors(import.meta.url);
const dir = await mkdtemp(path.join(tmpdir(), 'vehicle-poses-'));
const shots = path.join(projectDir,'output/playwright');
await mkdir(shots,{recursive:true});
const browser = await chromium.launch({channel:'msedge',headless:true,
  env:{...process.env,XDG_CONFIG_HOME:dir,XDG_CACHE_HOME:dir}});
const near = (a,b) => assert(Math.abs(a-b)<1e-6, a+' vs '+b);

function readPoses(svg) {
  const panel = svg.parentElement.nextElementSibling;
  const values = root => [...root.querySelectorAll('[data-vehicle]')].map(g => {
    const box = g.querySelector('rect');
    const point = g.transform.baseVal.consolidate().matrix;
    return {type:g.dataset.vehicle, x:Number(g.dataset.x), y:Number(g.dataset.y),
      cx:point.e, cy:point.f, width:box.width.baseVal.value, height:box.height.baseVal.value,
      body:Number(g.querySelector('[data-arrow="body"]').dataset.radians)*180/Math.PI,
      travel:Number(g.querySelector('[data-arrow="travel"]').dataset.radians)*180/Math.PI};
  });
  return {main:values(svg), inset:values(panel), copy:panel.innerText};
}
async function captureFigure(page, chart, filename) {
  const clip = await chart.evaluate(async node => {
    const frame = node.parentElement, detail = frame.nextElementSibling;
    const nav = document.getElementById('analysisNavigation');
    window.scrollBy(0, frame.getBoundingClientRect().top - nav.getBoundingClientRect().bottom - 12);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rect = frame.getBoundingClientRect();
    return {x:rect.left, y:rect.top, width:rect.width, height:detail.getBoundingClientRect().bottom-rect.top};
  });
  await page.screenshot({path:path.join(shots,filename+'.png'),clip});
}

async function run(width, file, seq, count) {
  const context=await browser.newContext({offline:true, hasTouch:true,viewport:{width,height:width===390?844:1000}});
  const page=await context.newPage(), errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if (/^https?:/.test(r.url())) errors.push(r.url());});
  await page.addInitScript(()=>{
    window.poseHeadingQueries=[];
    const post=Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(request,...args){
      if(request?.kind==='localizationHeadings') {
        window.poseHeadingQueries.push(request.cycleId);
        if (window.heldHeadings) {
          // Hold three reads so a superseded result can arrive after a return to the same cycle.
          window.heldHeadings.push(resume => {
            if (resume) post.call(this,request,...args);
            else this.dispatchEvent(new MessageEvent('message',{data:{id:request.id,kind:'result'}}));
          });
          return;
        }
      }
      return post.call(this,request,...args);
    };
  });
  const ready=()=>page.locator('#cycleLoadStatus[data-state="ready"]').waitFor({timeout:100000});
  const tab=async id=>{await page.locator('[data-tab="'+id+'"]').click();await ready();};
  const download=async id=>{
    const saved=page.waitForEvent('download');
    await page.locator('#'+id).click();
    return readFile(await (await saved).path(),'utf8');
  };
  const reverse = seq===340794;
  try {
    await page.goto(pathToFileURL(path.join(projectDir, width===390?'dist':'', 'index.html')).href);
    await unlock(page,'page');
    if(width===390) {await chooseLanguage(page,'en');await page.locator('#theme').click();}
    await page.locator('#files').setInputFiles(samples.resolve(file));
    await ready();
    await page.locator('#pin').click();
    await page.locator('#seqInput').fill(String(seq));
    await page.locator('#seqInput').press('Enter');
    await page.locator('#cycleSequence').filter({hasText:String(seq)}).waitFor();
    await ready();
    await page.locator('#coordinate').selectOption('map');
    const preview=page.locator('#trajectoryChart');
    const data=await preview.evaluate(readPoses);
    const [loc,init]=data.main;
    assert.equal(data.main.length,2);
    assert.deepEqual(data.main.map(p=>p.type),['localization','initial']);
    assert.equal(loc.width,init.width);
    assert.equal(loc.height,init.height);
    assert.equal(data.inset.length,2);
    assert(Math.hypot(data.inset[0].cx-data.inset[1].cx,data.inset[0].cy-data.inset[1].cy)>=47);
    near(Math.hypot(loc.x-init.x,loc.y-init.y),reverse?.0038817227:.0474809676);
    near(loc.body,reverse?-48.55583347:-136.85229151);
    near(loc.travel,reverse?131.45884301:-136.88108573);
    near(init.travel,reverse?126.55493475:-136.88351679);
    await preview.press('Home');
    assert.deepEqual((await preview.evaluate(readPoses)).main,data.main);
    const svg=await download('trajectorySvg');
    assert.equal((svg.match(/data-vehicle="/g)??[]).length,4);
    assert(!svg.includes('var(--'));
    assert(svg.includes('ΔX') && svg.includes('Δt'));
    await page.locator('#clearPins').click();
    await page.locator('#coordinate').selectOption('ego');
    const ego=await preview.evaluate(readPoses);
    near(ego.main[1].x,0); near(ego.main[1].y,0); near(ego.main[1].body,0);
    assert.equal(await page.evaluate(()=>window.poseHeadingQueries.length),0);
    await tab('trajectorySequence');
    const xy=page.locator('#trajectorySequenceChart'), body=page.locator('#trajectoryHeadingChart');
    assert.deepEqual((await xy.evaluate(readPoses)).inset,ego.inset);
    assert.equal(await page.locator('#trajectorySequencePage [data-pose-detail]').count(),4);
    if (width === 1440) await captureFigure(page, xy, 'poses-trajectory-ego');
    await page.locator('#coordinate').selectOption('map');
    await ready();
    assert.equal(await body.locator('[data-series="localization_body"][data-mark-kind="nodes"] circle').count(),count);
    if (width === 1440) await captureFigure(page, body, 'poses-heading-map');
    await body.press('Home');
    assert((await page.locator('#trajectoryHeadingHover').innerText()).includes('pose.heading'));
    const queryTime=await page.locator('#trajectoryHeadingHover').getAttribute('data-reading-time');
    assert(Number(queryTime)>0);
    const firstReading=await page.locator('#trajectoryHeadingHover .reading-caption strong').innerText();
    assert.equal(await page.locator('#trajectoryXHover').getAttribute('data-reading-time'),queryTime);
    await body.locator('..').screenshot({path:path.join(shots,'recorded-heading-'+width+'.png')});
    if (width === 1440) await checkChartSizes(page, 'trajectoryHeadingChart');
    await tab('heading');
    assert.equal(await page.evaluate(()=>window.poseHeadingQueries.length),1);
    await page.locator('#bodyOnly').click();
    assert(await page.locator('#series-localization_body').isChecked());
    await page.locator('#travelOnly').click();
    assert(!await page.locator('#series-localization_body').isChecked());
    const csv=csvParse((await download('headingCsv')).replace(/^\uFEFF/,''));
    const raw=csv.filter(row=>row.series_key==='localization_body');
    assert.equal(raw.length,count);
    assert(raw.every(r=>r.raw_field==='pose.heading' && Number(r.prediction_time_s)>=0 && Number(r.prediction_time_s)<=3));
    near(+raw[0].prediction_time_s,Number(queryTime));
    assert(firstReading.includes(Number(raw[0].raw_heading_deg).toFixed(6)));
    await page.locator('#showAll').click();
    await ready();
    const heading=page.locator('#headingChart');
    await heading.press('Home');
    const fullscreen=heading.locator('..').locator('[data-chart-action="fullscreen"]');
    await fullscreen.click();
    if(width===390) await page.setViewportSize({width:844,height:390});
    await page.waitForFunction(()=>document.getElementById('headingChart').dataset.plotState==='ready');
    await page.screenshot({path:path.join(shots,'pose-fullscreen-'+width+'.png')});
    const layout=await page.evaluate(()=>[...document.getElementById('headingChart').parentElement.children].map(n=>[n.tagName,n.offsetWidth,n.getBoundingClientRect().height]));
    console.log({file,seq,count,layout});
    if(width===390) assert(layout[2][2]>120 && layout[4][2]>170);
    assert.equal(await heading.locator('..').locator('[data-pose-detail]').count(),1);
    await page.keyboard.press('Escape');
    await tab('trajectorySequence');
    await page.locator('#next').click();
    await page.locator('#cycleSequence').filter({hasText:String(seq+1)}).waitFor();
    await page.locator('#seqInput').fill(String(seq));
    await page.locator('#seqInput').press('Enter');
    await page.locator('#cycleSequence').filter({hasText:String(seq)}).waitFor();
    await ready();
    await body.press('Home');
    assert.equal(await page.locator('#trajectoryHeadingHover').getAttribute('data-reading-time'),queryTime);
    // Pinned preview and sequence plots have different viewports, even for the same cycle.
    const physical = ({cx, cy, ...pose}) => pose;
    const restored = await xy.evaluate(readPoses);
    assert.deepEqual(restored.main.map(physical), data.main.map(physical));
    assert.deepEqual(restored.inset, data.inset);
    if (reverse) {
      await page.evaluate(() => {window.heldHeadings=[];});
      for (const [i, target] of [seq+2, seq+3, seq+2].entries()) {
        await page.locator('#seqInput').fill(String(target));
        await page.locator('#seqInput').press('Enter');
        await page.waitForFunction(n => window.heldHeadings.length===n, i+1);
      }
      const requests=await page.evaluate(async () => {
        window.heldHeadings[0](false);
        window.heldHeadings[1](false);
        await new Promise(resolve => setTimeout(resolve, 0));
        const calls = window.heldHeadings;
        window.heldHeadings=undefined;
        calls[2](true);
        return calls.length;
      });
      assert.equal(requests,3,'a cancelled first read must not replace or restart the third read');
      await ready();
      await body.press('Home');
      assert((await body.locator('..').locator('[data-chart-readout]').innerText()).includes('pose.heading'));
    }
    await tab('speed');
    assert.equal(await page.locator('#speedPage [data-pose-detail]').count(),1);
    await tab('localizationPose');
    assert.equal(await page.locator('#localizationPosePage [data-pose-detail]').count(),6);
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
}
try {
  await run(1440,'sample-h.mcap',340794,375);
  await run(390,'sample-b.record',22652,300);
} finally {
  await browser.close();
  await rm(dir,{recursive:true,force:true});
}
