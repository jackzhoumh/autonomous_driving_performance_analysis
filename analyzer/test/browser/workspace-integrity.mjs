import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {csvParse} from 'd3-dsv';
import {useReleaseSelectors} from './direct-entry.mjs';
import {headingMcap} from '../../../testing/fixtures/travel-fixture.ts';
import {settingsDatabase,settingsObjectStore} from '../../common/settings-cache.ts';
import {settingsRecord} from './settings-record.mjs';

useReleaseSelectors(import.meta.url);
async function pCheckSearch(page) {
  await page.setViewportSize({width:1440,height:950});
  await page.locator('[data-guide-open="workspace"]').click();
  const search=page.getByLabel('搜索帮助',{exact:true});
  await search.fill('plan');
  const pane=page.locator('[data-guide-reading]');
  await pane.evaluate(el=>el.scrollTop=el.scrollHeight);
  assert(await pane.evaluate(el=>el.scrollTop>0));
  await search.fill('control');
  await page.waitForFunction(()=>!document.querySelector('[data-guide-reading]').scrollTop);
  assert(await search.evaluate(el=>el===document.activeElement));
  await page.keyboard.press('Escape');
}
const browser=await chromium.launch({channel:'msedge',headless:true});
const source=await headingMcap();
const file=name=>({name,mimeType:'application/octet-stream',buffer:Buffer.from(source)});
const errors=[];
const targets=process.argv.slice(2);
try {
  for (const html of targets.length?targets:['index.html','dist/index.html']) {
    const page=await browser.newPage({offline:true, viewport:{width:1440,height:950}});
    page.setDefaultTimeout(8000);
    page.on('pageerror',err=>errors.push(err.message));
    page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push(r.url());});
    await page.addInitScript(()=>{
      Object.defineProperty(window,'showSaveFilePicker',{value:undefined});
      const send=Worker.prototype.postMessage;
      window.configures=0;
      Worker.prototype.postMessage=function(msg,...args) {
        if (msg.kind==='configure') {
          ++window.configures;
          if (window.holdConfig) {
            window.held=msg.id;
            return;
          }
        }
        const fail=id=>this.dispatchEvent(new MessageEvent('message',{data:{id,kind:'error',message:{key:'操作已取消',args:[]}}}));
        if(msg.kind==='cancelConfiguration' && window.holdConfig && window.held) {
          window.holdConfig=false;
          fail(window.held);
        }
        if(msg.kind==='commitConfiguration' && window.rejectOnce) {
          window.rejectOnce=false;
          fail(msg.id);
          return;
        }
        if(msg.kind==='cycle' && window.failCycle) {
          window.failCycle=false;
          fail(msg.id);
          return;
        }
        if (msg.kind==='cycle' && window.blockNext) {
          window.blockNext=false;
          window.resumeRead=()=>send.call(this,msg,...args);
          return;
        }
        return send.call(this,msg,...args);
      };
    });
    const open=()=>page.goto(pathToFileURL(resolve(html)).href);
    const $=s=>page.locator(s);
    const ready=()=>page.waitForFunction(()=>document.querySelector('#cycleLoadStatus')?.dataset.state==='ready');
    const tab=async id=>{await $('[data-tab="'+id+'"]').click();await ready();};
    const get=async id=>{
      const task=page.waitForEvent('download');
      await $(id).click();
      return readFile(await (await task).path(),'utf8');
    };
    await open();
    await $('#files').setInputFiles(file('first.mcap'));
    await ready();
    await $('#pin').click();
    await page.evaluate(()=>window.blockNext=true);
    await $('#next').click();
    await page.waitForFunction(()=>!!window.resumeRead);
    assert.equal(await $('#seqInput').inputValue(),'42');
    for (const id of ['#trajectoryCsv','#trajectorySvg','#pin']) assert(await $(id).isDisabled(), 'Stale cycle action '+id);
    await $('#next').click();
    await page.evaluate(()=>window.resumeRead());
    await ready();
    assert.equal(await $('#seqInput').inputValue(),'43');
    const rows=csvParse((await get('#trajectoryCsv')).replace(/^\uFEFF/,''));
    assert.deepEqual([...new Set(rows.map(row=>row.series.split(' · ')[1].split(' ')[0]))],['43','41']);
    for(const name of ['', 'Compare 41 and 43']) {
      await $('#settings').click();
      if(name)await $('#profileName').fill(name);
      await $('#profileApply').click();
      await $('#settingsDialog').waitFor({state:'hidden'});
      assert.equal(await $('#pinList input').count(),1);
      assert.equal(await page.evaluate(()=>window.configures),0);
    }
    await page.evaluate(()=>window.failCycle=true);
    await $('#next').click();
    await $('#retryCycle').waitFor();
    assert(await $('#trajectoryCsv').isDisabled());
    await $('#retryCycle').click();
    await ready();
    assert.equal(await $('#seqInput').inputValue(),'44');
    await $('#prev').click(); await ready();
    await $('#settings').click();
    await $('#profileName').fill('slow save');
    // Hold the real store while the application queues its write transaction.
    await page.evaluate(async ([name,store])=>{
      const db=await new Promise(resolve=>{const r=indexedDB.open(name);r.onsuccess=()=>resolve(r.result);});
      const tx=db.transaction(store,'readwrite');
      const until=performance.now()+1500;
      function hold(){if(!window.releaseStore && performance.now()<until)tx.objectStore(store).get('profile').onsuccess=hold;}
      hold();tx.oncomplete=()=>db.close();
    },[settingsDatabase,settingsObjectStore]);
    await $('#profileApply').click();
    await page.waitForFunction(()=>document.querySelector('#profileCancel').disabled);
    await page.keyboard.press('Escape');
    await page.evaluate(()=>window.releaseStore=true);
    await $('#settingsDialog').waitFor({state:'hidden'});
    assert.equal((await settingsRecord(page,'profile')).name,'slow save');
    await $('#settings').click();
    await $('#settings-tab-signals').click();
    await $('#bindingKey').selectOption('planSpeed');
    await $('#bindingPath').fill('another_speed');
    await $('#profileApply').click();
    await $('#settingsDialog').waitFor({state:'hidden'});
    await ready();
    assert.equal(await $('#pinList input').count(),1);
    assert.equal(await $('#seqInput').inputValue(),'43');
    assert.equal(await page.evaluate(()=>window.configures),1);
    await $('#settings').click();
    await $('#settings-tab-signals').click();
    await $('#bindingKey').selectOption('planSpeed');
    await $('#bindingPath').fill('pending_speed');
    await page.evaluate(()=>window.holdConfig=true);
    await $('#profileApply').click();
    await page.waitForFunction(()=>!!window.held);
    await $('#profileCancel').click();
    await page.waitForFunction(()=>!document.querySelector('#profileApply').disabled);
    assert.equal((await settingsRecord(page,'profile')).bindings.planSpeed.path,'another_speed');
    await $('#bindingPath').fill('recovered_speed');
    await page.evaluate(()=>window.rejectOnce=true);
    await $('#profileApply').click();
    await $('#settingsDialog').waitFor({state:'hidden'});
    await ready();
    assert.equal((await settingsRecord(page,'profile')).bindings.planSpeed.path,'recovered_speed');
    assert.equal(await $('#pinList input').count(),1);
    assert.equal(await $('#seqInput').inputValue(),'43');
    const svgDownload=page.waitForEvent('download');
    await page.evaluate(()=>{
      document.getElementById('trajectorySvg').click();
      document.getElementById('next').click();
    });
    const svg=await readFile(await (await svgDownload).path(),'utf8');
    assert(svg.includes('F1 · 43 @') && !svg.includes('F1 · 44 @'));
    await ready();
    await $('#prev').click();await ready();
    for(const id of ['#trajReference','#trajTarget','#trajPlanning'])await $(id).uncheck();
    assert(await $('#trajectoryCsv').isDisabled());
    await $('#import').click();
    const picker=page.waitForEvent('filechooser');
    await page.getByText('添加文件（可多选）',{exact:true}).click();
    await (await picker).setFiles(file('second.mcap'));
    await page.waitForFunction(()=>document.querySelector('#fileSummary').innerText.includes('second.mcap'));
    await ready();
    await $('#next').click();await ready();
    assert.match(await $('#cycleSource').innerText(),/second.mcap/);
    for (const field of ['#seqInput','#timeInput']){
      console.log('Locating',field,await $(field).inputValue(),await $('#cycleCount').innerText());
      await $(field).press('Enter');
      if (!await $('#frameChoices').isVisible()) console.log(errors, await $('#cycleMeta').innerText());
      await $('#frameChoices').waitFor();
      assert.equal(await $('#frameOptions option').count(),2);
      await $('#confirmFrame').click();await ready();
      assert.match(await $('#cycleSource').innerText(),/second.mcap/);
    }
    await tab('statistics');
    await $('#statsRun').click();
    await $('#rangeStatus').filter({hasText:'个控制周期'}).waitFor();
    await $('#referenceUpdates').locator('..').locator('summary').click();
    const result=JSON.parse(await get('#statsExport'));
    assert(result.referenceUpdates.length);
    assert.deepEqual(await $('#referenceUpdates tr[data-control-id]').evaluateAll(rows=>rows.map(r=>r.dataset.controlId)),
      result.referenceUpdates.map(r=>r.controlId));
    for(const key of ['statistics','controlErrors']) {
      if(key!=='statistics')await tab(key);
      const bar=$('#'+key+'Page [data-compare-toolbar]');
      const mode=bar.locator('select').first();
      await mode.selectOption('2');
      assert.equal(await $('#'+key+'Page [data-compare-tile]').count(),2);
      await mode.selectOption('0');
    }
    await tab('statistics');
    await page.setViewportSize({width:390,height:844});
    await $('#horizonStats').focus();
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(()=>document.querySelector('#horizonStats').scrollLeft>0);
    assert.equal(await $('#seqInput').inputValue(),'43');
    assert(await $('#horizonStats td:not(:first-child)').evaluateAll(nodes=>nodes.every(el=>{
      const r=document.createRange();r.selectNodeContents(el);return r.getClientRects().length<=1;
    })));
    await $('#close').click();
    assert.equal(await $('#statsSource option').count(),1);
    assert(await $('#statsRun').isDisabled());
    assert(await $('#close').isDisabled());
    await pCheckSearch(page);
    assert.deepEqual(errors,[]);
    await page.close();
    console.log(html,'cycle/transaction/navigation/export regression passed');
  }
} finally {await browser.close();}
