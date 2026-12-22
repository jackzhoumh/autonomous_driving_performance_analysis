import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {samples} from '../../../build/recording-samples.ts';
import {projectDir} from '../../../build/paths.ts';
import {rendererMemory} from './renderer-memory.mjs';
import {useReleaseSelectors} from './direct-entry.mjs';

useReleaseSelectors(import.meta.url);
const [baseline,candidate=path.join(projectDir,'index.html')]=process.argv.slice(2);
assert(baseline,'Specify the frozen HTML as the first argument.');
const scratch=await mkdtemp(path.join(os.tmpdir(),'adpa-memory-'));
async function run(html) {
  const browser=await chromium.launch({channel:'msedge',headless:true,
    env:{...process.env,XDG_CONFIG_HOME:scratch,XDG_CACHE_HOME:scratch}});
  try {
    const session=await browser.newBrowserCDPSession();
    const page=await browser.newPage({offline:true,viewport:{width:1440,height:1000}});
    const errors=[], metrics={};
    page.setDefaultTimeout(90000);
    page.on('pageerror',e=>errors.push(e.message));
    const ready=async()=>{
      await page.waitForFunction(()=>document.querySelector('#cycleLoadStatus')?.dataset.state==='ready');
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    };
    const open=async(name,count)=>{
      await page.locator('#files').setInputFiles(samples.resolve(name));
      await page.locator('#cycleMeta').filter({hasText:'/ '+count}).waitFor();
      await ready();
    };
    async function measure(name,action) {
      let peak=await rendererMemory(session);
      const timer=setInterval(async()=>{
        const value=await rendererMemory(session).catch(()=>null);
        if (value!==null) peak=Math.max(peak??0,value);
      },200);
      const start=performance.now();
      try {
        await action();
        await ready();
        peak=Math.max(peak??0,await rendererMemory(session)??0);
        assert(peak>0,'Renderer PSS requires Linux /proc access');
        metrics[name]={peakMiB:peak,ms:performance.now()-start};
      } finally {clearInterval(timer);}
    }
    await page.goto(pathToFileURL(path.resolve(html)).href);
    await open('sample-j.mcap',6000);
    await page.locator('#seqInput').fill('342934');
    await page.locator('#seqInput').press('Enter');
    await ready();
    await page.locator('[data-tab="controlErrors"]').click();
    await page.locator('#controlErrorsStatus').filter({hasText:'501'}).waitFor();
    await ready();
    await measure('report43',async()=>{
      const pending=page.waitForEvent('download');
      await page.locator('#controlErrorsSvg').click();
      assert.equal(await (await pending).failure(),null);
    });
    await measure('allErrors',async()=>{
      await page.getByRole('combobox',{name:'时窗'}).click();
      await page.locator('#controlErrorsControls').getByText('全包',{exact:true}).filter({visible:true}).last().click();
      await page.locator('#controlErrorsStatus').filter({hasText:'6000'}).waitFor();
    });
    await page.locator('[data-tab="trajectory"]').click();
    await measure('append',async()=>{
      await page.getByRole('button',{name:'添加录包',exact:true}).first().press('Enter');
      const popup=page.getByRole('dialog',{name:'添加录包'});
      const [chooser]=await Promise.all([page.waitForEvent('filechooser'),
        popup.getByRole('button').filter({hasText:/可多选/}).press('Enter')]);
      await chooser.setFiles(samples.resolve('sample-k.mcap'));
      await page.locator('#cycleMeta').filter({hasText:'/ 9000'}).waitFor();
    });
    await page.reload();
    await open('sample-b.mcap',23405);
    await page.locator('[data-tab="faults"]').click();
    await ready();
    await measure('history',async()=>{
      const panel=page.locator('#faultHistoryPanel');
      await panel.locator('summary').press('Enter');
      await panel.getByRole('combobox',{name:'统计类型',exact:true}).waitFor();
    });
    assert.deepEqual(errors,[]);
    return metrics;
  } finally {await browser.close();}
}
try {
  const before=await run(baseline), after=await run(candidate);
  console.log(JSON.stringify({before,after},null,2));
} finally {await rm(scratch,{recursive:true,force:true});}
