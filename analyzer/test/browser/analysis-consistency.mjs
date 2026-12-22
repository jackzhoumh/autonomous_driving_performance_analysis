import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {csvParse} from 'd3-dsv';
import {projectDir} from '../../../build/paths.ts';
import {headingMcap, headingStreamFile, fixture} from '../../../testing/fixtures/travel-fixture.ts';
import {upgradeFixture} from '../../../testing/fixtures/upgrade-fixture.ts';
import {localizationPoseFixture} from '../../../testing/fixtures/localization-pose.ts';
import {chooseLanguage} from './choose-option.mjs';
import {useReleaseSelectors} from './direct-entry.mjs';

useReleaseSelectors(import.meta.url);
const dir=await mkdtemp(path.join(os.tmpdir(),'analysis-consistency-'));
const browser=await chromium.launch({channel:'msedge',headless:true,env:{...process.env,XDG_CONFIG_HOME:dir,XDG_CACHE_HOME:dir}});
const file=async (name,bytes)=>({name,mimeType:'application/octet-stream',
  buffer:Buffer.from(bytes instanceof Blob ? await bytes.arrayBuffer() : bytes)});
const times=async (name,start)=>{
  const seq=Array.from({length:20},(_,i)=>start+2*i);
  return file(name,await headingStreamFile(name,seq,seq));
};
const failed=await headingMcap([fixture(41),fixture(42,false,'failed'),fixture(43,false,'idle')]);
const inputs={
  controls:[await file('upgrade.mcap',await upgradeFixture())],
  mixed:[await times('first.mcap',1),await times('second.mcap',2)],
  validity:[await file('solves.mcap',failed),await file('pose.mcap',(await localizationPoseFixture({onlyLocalization:true})).slice())],
};
try {
  for (const en of [false,true]) for (const scenario of Object.keys(inputs)) {
    const page=await browser.newPage({offline:true,viewport:en?{width:390,height:844}:{width:1440,height:960},hasTouch:en});
    await page.addInitScript(()=>Object.defineProperty(window,'showSaveFilePicker',{value:undefined,configurable:true}));
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if (/^https?:/.test(r.url())) errors.push(r.url());});
    await page.goto(pathToFileURL(path.join(projectDir,en?'dist':'','index.html')).href);
    const ready=()=>page.waitForFunction(()=>document.querySelector('#cycleLoadStatus')?.dataset.state==='ready');
    const tab=async name=>{await page.locator('[data-tab="'+name+'"]').click();await ready();};
    const download=async id=>{
      const pending=page.waitForEvent('download');
      await page.locator('#'+id).click();
      return readFile(await (await pending).path(),'utf8');
    };
    const stats=async()=>{
      await page.locator('#statsRun').click();
      await page.locator('#rangeStatus').filter({hasText:/个控制周期|control cycles/i}).waitFor();
      await ready();
      return JSON.parse(await download('statsExport'));
    };
    if (en) {await chooseLanguage(page,'en');await page.locator('#theme').click();}
    await page.locator('#files').setInputFiles(inputs[scenario]);
    await page.locator('#cycleMeta').filter({hasText:'/ '}).waitFor();
    await ready();
    await tab('statistics');
    if (scenario==='controls') {
      const result=await stats();
      assert.equal(result.statsByKey.frontSpeedError.count,0);
      assert.equal(result.statsByKey.lateralError.count,4);
      await tab('controlErrors');
      await page.locator('[data-row-key="frontSpeedError"]').getByText('0 / 4',{exact:true}).first().waitFor();
      const records=csvParse(await download('controlErrorsCsv'));
      assert.equal(records.length,4);
      assert(records.every(r=>r.front_speed_basis==='unknown' && r['frontSpeedError [m/s]']===''));
      await tab('faults');
      await page.locator('#seqInput').fill('2');
      await page.locator('#jumpSeq').click();
      await page.locator('#faultSearch').fill('LATEST');
      await page.locator('#faultBody details summary').first().click();
      assert.match(await page.locator('#faultBody').innerText(),/fault_data\.0\.code/);
      const filtered=JSON.parse(await download('faultJson'));
      assert(!filtered.faults.some(r=>r.recordKind==='summary'));
      assert.equal(new Set(filtered.faults.filter(r=>r.source==='monitor').map(r=>r.groupId)).size,1);
    } else if (scenario==='mixed') {
      const result=await stats();
      assert.equal(result.count,40);
      assert.equal(result.spectra.length,0);
      const select=page.locator('#spectrumSource');
      assert.equal(await select.locator('option').count(),3);
      await select.selectOption(result.spectrumStreams[1].id);
      await page.locator('#spectrumStatus').filter({hasText:'second.mcap'}).waitFor();
      await ready();
      const selected=JSON.parse(await download('statsExport'));
      assert.equal(selected.count,40);
      assert.equal(selected.spectrumStream,result.spectrumStreams[1].id);
      assert(Math.abs(selected.spectra[0].samplingHz-5)<1e-7);
      assert.equal(selected.spectra[0].time.length,20);
      await select.selectOption('');
      await page.locator('#spectrumStatus').filter({hasText:/多来源|combined summary/}).waitFor();
      assert.equal(JSON.parse(await download('statsExport')).spectra.length,0);
    } else {
      assert.equal(await page.locator('#horizonStats tr').first().isVisible(),true);
      for(const seq of [42,43,41]){
        await page.locator('#seqInput').fill(String(seq));await page.locator('#jumpSeq').click();
        await ready();
        assert.equal(await page.locator('#horizonStats tr').count()>0,seq===41);
        if(seq!==41)assert.match(await page.locator('#horizonStats').innerText(),/仅保留|diagnosis only/);
      }
      await tab('controlErrors');
      await page.locator('#controlErrorsStatus').filter({hasText:/3 个控制周期|3 control cycles/}).waitFor();
      await page.locator('#timelineSignalSource').selectOption('localization');
      await page.locator('#timelineControlContext').waitFor();
      await ready();
      assert(await page.locator('#controlErrorsCsv').isDisabled());
      await tab('statistics');
      assert.equal(await page.locator('#horizonStats tr').count(),0);
    }
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    assert.deepEqual(errors,[]);
    console.log(en?'narrow':'desktop',scenario,'passed');
    await page.close();
  }
} finally {await browser.close();await rm(dir,{recursive:true,force:true});}
