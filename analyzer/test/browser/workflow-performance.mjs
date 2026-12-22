import {samples} from '../../../build/recording-samples.ts';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {trial} from './performance-trial.mjs';
import {useReleaseSelectors} from './direct-entry.mjs';

useReleaseSelectors(import.meta.url);
const [html, output, scope = 'all', capturePath] = process.argv.slice(2);
if (!html || !output || !['all','analysis','conversion','startup'].includes(scope))
  throw Error('Usage: workflow-performance.mjs release.html result.json [all|analysis|conversion|startup] [recording-basename]');
const file = path.resolve(html);
const capture = scope === 'startup' ? '' : (capturePath ?? samples.resolve('sample-b')) + '.';
const sum = bytes => createHash('sha512').update(bytes).digest('hex');
const bytes = await fs.readFile(file);
const result = {metricVersion:1,sha512:sum(bytes), bytes:bytes.length, cpu:os.cpus()[0].model, capture: scope === 'startup' ? null : samples.input(capture + 'mcap').name};
const profile = await fs.mkdtemp(path.join(os.tmpdir(),'adpa-workflow-browser-'));
const url = pathToFileURL(file).href;

function observeStartup() {
  const row = window.bootMeasurement = {};
  const observer = new MutationObserver(() => {
    const button = document.querySelector('#businessHost:not([hidden]):not([inert]) #import');
    if (!button || button.disabled || document.querySelector('#startupPanel') || !button.getClientRects().length) return;
    row.workspace = performance.now();
    observer.disconnect();
  });
  observer.observe(document,{childList:true,subtree:true,attributes:true,attributeFilter:['inert','hidden','disabled']});
  const original = window.Worker;
  window.Worker = class extends original {
    constructor(...args) {
      super(...args);
      if (args[1]?.name === 'analysis-glog') this.addEventListener('message', ({data}) => {
        if (data.entry) row.glog ??= performance.now();
      });
    }
  };
}
async function launch() {
  const browser = await chromium.launch({channel:'msedge',headless:true,
    env:{...process.env,XDG_CONFIG_HOME:profile,XDG_CACHE_HOME:profile}});
  result.browser = browser.version();
  return browser;
}
async function startup() {
  const browser = await launch();
  try {
    const page = await browser.newPage({offline:true,viewport:{width:1440,height:1000}});
    await page.addInitScript(observeStartup);
    const errors = [], requests = new Set(), seen = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', r => {requests.add(r);seen.push(r);if (/^https?:/.test(r.url())) errors.push(r.url());});
    page.on('requestfinished', r => requests.delete(r));
    page.on('requestfailed', r => errors.push(r.failure()?.errorText));
    for (const mode of ['firstOpen','normalReload','bypassReload']) {
      seen.length=0;
      if (mode==='bypassReload') {
        const cdp=await page.context().newCDPSession(page);
        await cdp.send('Network.enable');await cdp.send('Network.clearBrowserCache');await cdp.send('Network.setCacheDisabled',{cacheDisabled:true});
      }
      if (mode==='firstOpen') await page.goto(url); else await page.reload();
      await page.waitForFunction(()=>window.bootMeasurement?.workspace && window.bootMeasurement.glog);
      await page.waitForTimeout(1500);
      const timing=await page.evaluate(()=>{
        const nav=performance.getEntriesByType('navigation')[0];
        return {...window.bootMeasurement,type:nav.type,origin:performance.timeOrigin,load:nav.loadEventEnd,
          html:nav.responseEnd,fontState:document.fonts.status,
          subresources:performance.getEntriesByType('resource').map(r=>r.responseEnd)};
      });
      assert.equal(timing.type,mode==='firstOpen'?'navigate':'reload');
      assert.equal(timing.fontState,'loaded');
      assert.equal(requests.size,0);assert.deepEqual(errors,[]);
      const ends=seen.map(r=>r.timing()).filter(t=>t.startTime>0 && t.responseEnd>=0).map(t=>t.startTime+t.responseEnd-timing.origin);
      timing.lastResource=Math.max(timing.html,...ends,...timing.subresources);
      timing.total=Math.max(timing.load,timing.workspace,timing.glog,timing.lastResource);
      result[mode]=timing;
    }
  } finally {await browser.close();}
}
async function conversion() {
  result.conversion={};
  for (const [source,target] of [['record','mcap'],['mcap','record']]) {
    const browser=await launch();
    try {
      const page=await browser.newPage({offline:true,viewport:{width:1440,height:1000}});
      page.setDefaultTimeout(600000);
      const error=[];page.on('pageerror',e=>error.push(e.message));
      await page.goto(url);
      await page.locator('#openConversion').click();
      await page.locator('#conversionFiles').setInputFiles(capture+source);
      await page.locator('#conversionMode').selectOption(target);
      await page.locator('#conversionRun').evaluate(el=>el.addEventListener('click',()=>{window.convertStarted=performance.now();},{once:true,capture:true}));
      await page.locator('#conversionRun').click();
      await page.locator('#conversionZip').waitFor({state:'visible'});
      const ready=await page.evaluate(()=>performance.now()-window.convertStarted);
      const status=await page.locator('#conversionStatus').innerText();
      assert.match(status,/166769/);
      const pending=page.waitForEvent('download');await page.locator('#conversionZip').click();
      const download=await pending;assert.equal(await download.failure(),null);
      const times=await page.evaluate(()=>({total:performance.now()-window.convertStarted, navigationToDownload:performance.now()}));
      assert.deepEqual(error,[]);
      result.conversion[source]={...times,ready,status,name:download.suggestedFilename()};
      console.log(source,'to',target,Math.round(times.total),'ms');
    } finally {await browser.close();}
  }
}
try {
  if (scope==='all'||scope==='startup') await startup();
  if (scope==='all'||scope==='analysis') result.analysis=await trial(file,0,capture,23405,undefined,true);
  if (scope==='all'||scope==='conversion') await conversion();
  assert.equal(sum(await fs.readFile(file)),result.sha512);
  await fs.writeFile(output,JSON.stringify(result,null,2)+'\n');
  console.log(output);
} finally {await fs.rm(profile,{recursive:true,force:true});}
