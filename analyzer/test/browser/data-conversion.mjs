import {chooseLanguage} from './choose-option.mjs';
import { useReleaseSelectors } from './direct-entry.mjs';
useReleaseSelectors(import.meta.url);
import {measureStartup} from '../integration/release-startup.mjs';
import assert from 'node:assert/strict';
import { openLogs, readLogs } from './runtime-logs.mjs';
import {spawnSync} from 'node:child_process';
import {compareResolutionReport, readResolutionReport} from './descriptor-recovery.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import {analysisPython, projectDir, releaseFilename} from '../../../build/paths.ts';
import {sampleRecord, evidenceRecording} from '../../../testing/fixtures/conversion.ts';
import { writeHeadingMcap } from '../../../testing/fixtures/travel-fixture.ts';
import { unlock } from './login.mjs';
import {settingsRecord} from './settings-record.mjs';
import { downloadConversionZip } from './conversion-zip.mjs';
import { checkFolderDrops } from './conversion-drop.mjs';

const work = await fs.mkdtemp(path.join(os.tmpdir(),'adpa-conversion-ui-'));
const shots = path.join(projectDir,'output/playwright');
let browser;
const observations = [];
const row = {t:9007199254740995n,data:[8,1]};
const first = sampleRecord('one.record',[row,row]), second = sampleRecord('two.record.00001',[row]);
const local = async file => ({name:file.name, mimeType:'application/octet-stream', buffer:Buffer.from(await file.arrayBuffer())});
const btn = (page,id) => page.locator('#'+id);
const rows = page => btn(page,'conversionInputs').locator('label');
const count = (page,n) => page.waitForFunction(n => document.querySelectorAll('#conversionInputs label').length === n,n);
async function finish(page) {
  await btn(page,'conversionRun').click();
  await page.waitForFunction(()=>document.querySelector('#conversionCancel').hidden);
  return btn(page,'conversionStatus').innerText();
}
async function settings(page) { await btn(page,'settings').click(); await unlock(page,'settings'); }
async function getFile(page) {
  const pending = page.waitForEvent('download'); await btn(page,'profileExport').click();
  return JSON.parse(await fs.readFile(await (await pending).path(),'utf8'));
}
async function importConfig(page, value) {
  await btn(page,'profileFile').setInputFiles({name:'sample.json',mimeType:'application/json',
    buffer:Buffer.from(typeof value === 'string' ? value : JSON.stringify(value))});
  await page.waitForFunction(()=>!document.querySelector('#profileFile').value);
}
async function profileChecks(page, incoming) {
  await settings(page);
  const original = await btn(page,'profileName').inputValue();
  const saved = incoming || await getFile(page); assert.match(saved.integrity.digest,/^[0-9a-f]{128}$/);
  await importConfig(page,saved); assert.equal(await btn(page,'settingsError').innerText(),'');
  assert.match(await btn(page,'profileImportStatus').innerText(),/通过|verified/);
  const {profileFileVersion,integrity,...legacy} = saved;
  await importConfig(page,{...legacy,name:'Custom profile'}); assert.match(await btn(page,'profileImportStatus').innerText(),/旧版|Legacy/);
  await btn(page,'profileApply').click(); await btn(page,'settingsDialog').waitFor({state:'hidden'});
  await settings(page);
  await page.evaluate(()=>{const original=File.prototype.text;File.prototype.text=function(){
    if(this.name==='delayed-bad.json')return new Promise(resolve=>{window.finishBadImport=()=>resolve('{');});
    return original.call(this);
  };});
  await btn(page,'profileFile').setInputFiles({name:'delayed-bad.json',mimeType:'application/json',buffer:Buffer.from('{')});
  await btn(page,'profileApply').click();await page.evaluate(()=>window.finishBadImport());
  await page.waitForFunction(()=>document.querySelector('#settingsError').textContent.length>0);
  assert(await btn(page,'settingsDialog').isVisible());
  assert.equal((await settingsRecord(page, 'profile')).name, 'Custom profile');
  for (const bad of [{...saved,name:'modified'}, {...saved,integrity:undefined}, '{', {version:8}]) {
    await importConfig(page,bad);
    assert.match(await btn(page,'settingsError').innerText(),/默认配置草稿|Default settings/);
    assert.equal(await btn(page,'profileName').inputValue(),original);
    assert.equal((await settingsRecord(page, 'profile')).name, 'Custom profile');
  }
  await btn(page,'profileCancel').click(); await btn(page,'settingsLeaveDiscard').click(); await settings(page);
  assert.equal(await btn(page,'profileName').inputValue(),'Custom profile');
  await importConfig(page,'{'); await btn(page,'profileApply').click(); await btn(page,'settingsDialog').waitFor({state:'hidden'});
  assert.notEqual((await settingsRecord(page, 'profile')).name, 'Custom profile');
  return saved;
}
async function state(page) {
  return page.evaluate(()=>({file:document.querySelector('#fileSummary').textContent,cycle:document.querySelector('#seqInput').value,
    pin:document.querySelector('#pinList').textContent, coordinate:document.querySelector('#coordinate').value,
    checked:document.querySelector('#trajReference').checked,axes:[...document.querySelectorAll('#trajectoryChart text[data-zoom-axis]')].map(e=>e.textContent)}));
}
async function dropFolder(page, bytes) {
  await page.evaluate(bytes=>{
    const file = name => ({ name,isFile:true,file:done=>done(new File([Uint8Array.from(bytes)],name)) });
    const folder = (name,entries) => ({ name,isDirectory:true,createReader() {
      let next=entries; return {readEntries(done){const batch=next;next=[];done(batch);}};
    }});
    const root=folder('segments',[folder('run',[file('弯道 A.record')]),file('two.record.00001')]);
    const event=new Event('drop',{bubbles:true,cancelable:true});
    Object.defineProperty(event,'dataTransfer',{value:{items:[{kind:'file',webkitGetAsEntry:()=>root,getAsFile:()=>null}],files:[]}});
    document.querySelector('#conversionInputs').dispatchEvent(event);
  },[...bytes]);
}
async function flow(width, release, carry) {
  const context = await browser.newContext({offline:true,viewport:{width,height:width<600?844:1000}});
  const page=await context.newPage(), errors=[];
  try {
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push(r.url());});
    await page.addInitScript(()=>{window.workers=[];const Original=window.Worker;
      window.Worker=class extends Original {constructor(url,options){super(url,options); window.workers.push(options?.name||'analysis');
        if(options?.name==='recording-conversion') this.addEventListener('message',e=>{if(e.data.ready)window.conversionReady=performance.now();});}};});
    await page.goto(pathToFileURL(release).href); await unlock(page,'page');
    if(width<600){await chooseLanguage(page,'en');await btn(page,'theme').click();}
    const workspaceWidth = await page.evaluate(()=>document.documentElement.scrollWidth);
    assert.deepEqual(await page.evaluate(()=>window.workers),['analysis-glog']);
    await page.evaluate(()=>document.querySelector('#openConversion').addEventListener('click',()=>window.started=performance.now(),{once:true}));
    await btn(page,'openConversion').focus();await btn(page,'openConversion').press('Enter');
    await page.waitForFunction(()=>window.conversionReady);const firstActivation=await page.evaluate(()=>window.conversionReady-window.started);
    await count(page,0); assert(await btn(page,'conversionRun').isDisabled());
    await btn(page,'conversionFiles').setInputFiles([await local(first)]); await count(page,1);
    await btn(page,'conversionRecursive').check();
    if (width < 600) await dropFolder(page,(await local(second)).buffer);
    else await btn(page,'conversionDirectory').setInputFiles(path.join(work,'segments'));
    await count(page,3);
    assert.equal(await btn(page,'conversionMode').inputValue(),'separate');
    assert(await page.locator('#conversionMode option[value=merge]').isDisabled());
    const mixed=await finish(page);
    assert.match(mixed,/写出 4 条消息|wrote 4 messages/);
    const expectedPaths = ['one.mcap', 'run/弯道 A.mcap', 'two.00001.mcap'];
    assert.deepEqual(await btn(page,'conversionPaths').locator('li').allTextContents(),expectedPaths);
    assert.match(await btn(page,'conversionZip').innerText(),/下载 ZIP 压缩包|Download ZIP archive/);
    const batchArchive = await downloadConversionZip(page,expectedPaths);
    await rows(page).nth(0).locator('input').uncheck();
    assert(await page.locator('#conversionMode option[value=merge]').isEnabled());
    await btn(page,'conversionMode').selectOption('merge');
    await page.locator('#conversionAdvanced > summary').click();await btn(page,'conversionDedup').check();
    const stats=await finish(page); assert.match(stats,/读取 2 · 筛除 0 · 跳过 0 · 去重 1 · 写出 1|Read 2 · filtered 0 · skipped 0 · deduplicated 1 · wrote 1/);
    assert(await btn(page,'conversionZip').isVisible());
    const mergedArchive = await downloadConversionZip(page,['merged.mcap'],{keyboard:width<600});
    await page.screenshot({path:path.join(shots,width<600?'conversion-mobile.png':'conversion-desktop.png')});
    assert(await page.evaluate(initial=>document.documentElement.scrollWidth<=initial && document.querySelector('#conversionDialog').scrollWidth<=document.querySelector('#conversionDialog').clientWidth+1,workspaceWidth));
    await page.mouse.move(0,0); await page.evaluate(()=>new Promise(requestAnimationFrame));
    await page.evaluate(async () => {
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      await Promise.allSettled(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished));
    });
    const style=await page.evaluate(()=>['#conversionAddFiles','#settings', '#conversionRun','#import','#conversionZip'].map(s=>{
      const st=getComputedStyle(document.querySelector(s)); return [st.fontFamily,st.fontSize,st.borderRadius,st.backgroundColor,st.color];}));
    assert.deepEqual(style[0],style[1]);assert.deepEqual(style[2],style[3]);assert.deepEqual(style[4],style[0]);
    assert((await btn(page,'thirdPartyLicenses').textContent()).includes('libzip 1.12.1'));
    await btn(page,'conversionClear').click(); await count(page,0);
    const broken = sampleRecord('late-error.record',[row,{...row,data:[8,128]}]);
    await btn(page,'conversionFiles').setInputFiles([await local(first),await local(broken)]);
    await count(page,2);
    for (const [mode, omitted, written, output] of [['merge',4,0,'merged.mcap'], ['separate',2,2,'late-error.mcap']]) {
      await btn(page,'conversionMode').selectOption(mode);
      const status = await finish(page);
      assert(status.includes(width<600 ? 'skipped '+omitted : '跳过 '+omitted),status);
      assert(status.includes(width<600 ? 'wrote '+written : '写出 '+written),status);
      const warnings = await btn(page,'conversionWarnings').locator('li').allTextContents();
      assert.equal(warnings.length,1);
      for (const part of [width<600?'Warning':'警告',output,'/packet','late-error.record',String(row.t)]) assert(warnings[0].includes(part));
      await downloadConversionZip(page,mode==='merge'?['merged.mcap']:['one.mcap','late-error.mcap']);
    }
    await btn(page,'conversionClear').click(); await count(page,0);
    assert(await btn(page,'conversionWarnings').isHidden());
    await btn(page,'conversionFiles').setInputFiles(await local(evidenceRecording())); await count(page,1);
    const expectedEvidence = [];
    for (const mode of ['mcap', 'record']) {
      await btn(page,'conversionMode').selectOption(mode); await finish(page);
      assert.equal(await btn(page,'conversionWarnings').locator('li').count(),1);
      const report = await readResolutionReport(page, width < 600);
      const output = mode === 'mcap' ? 'evidence.mcap' : 'evidence.record.filtered.record';
      if (mode === 'mcap') {
        const dest = path.join(work, width + '.mcap');
        await downloadConversionZip(page,[output],{extractTo:dest});
        const check = spawnSync(analysisPython,['-B',path.join(projectDir,'analyzer/test/integration/verify-conversion.py'),'.','--channel-evidence',dest],{encoding:'utf8'});
        assert.equal(check.status,0,check.stderr);
        const entries = JSON.parse(check.stdout).map(e => ({...e, output, inputIndex:0, source:'evidence.record'}));
        assert.equal(entries.length,2);
        expectedEvidence.push(...entries);
        compareResolutionReport(report,entries);
        await page.screenshot({path:path.join(shots,'descriptor-recovery-' + width + '.png')});
        assert(await page.locator('#conversionDialog').evaluate(d => d.scrollWidth <= d.clientWidth + 1));
      } else {
        const entries = expectedEvidence.map(e => ({...e, output}));
        compareResolutionReport(report,entries); expectedEvidence.push(...entries);
      }
    }
    await btn(page,'conversionClear').click(); await count(page,0);
    assert(await btn(page,'conversionResolutions').isHidden());
    await btn(page,'conversionClose').click();
    const analysis={name:'analysis.mcap',mimeType:'application/octet-stream',buffer:await fs.readFile(path.join(work,'analysis.mcap'))};
    await btn(page,'files').setInputFiles(analysis);
    await page.waitForFunction(()=>document.querySelector('#seqInput').value && document.querySelector('#importStatus').hidden);
    await btn(page,'pin').click();await btn(page,'trajReference').uncheck();
    const chart=btn(page,'trajectoryChart');await chart.scrollIntoViewIfNeeded();
    await chart.locator('svg path[stroke]').first().waitFor();const startState=await state(page);
    await page.locator('button[aria-controls="trajectoryChart"][data-chart-action="zoom"]').click();
    await chart.evaluate(svg=>{const p=new DOMPoint(500,360).matrixTransform(svg.getScreenCTM());
      svg.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:-320,clientX:p.x,clientY:p.y}));});
    await page.locator('button[aria-controls="trajectoryChart"][data-chart-action="zoom"]').click();
    await page.evaluate(()=>new Promise(requestAnimationFrame));const before=await state(page);
    assert.notDeepEqual(before.axes,startState.axes);assert(before.pin.length);
    await btn(page,'openConversion').click();await count(page,1);assert(await rows(page).locator('input').isChecked());
    await btn(page,'conversionClear').click();await btn(page,'conversionClose').click();
    assert.deepEqual(await state(page),before);
    await btn(page,'openConversion').click();await count(page,0);
    await btn(page,'conversionFiles').setInputFiles(await local(first));await count(page,1);
    await btn(page,'conversionClose').click();await btn(page,'files').setInputFiles({...analysis,name:'replacement.mcap'});
    await page.waitForFunction(()=>document.querySelector('#fileSummary').textContent.includes('replacement.mcap')&&document.querySelector('#importStatus').hidden);
    await btn(page,'openConversion').click();await count(page,2);
    assert.match(await rows(page).first().innerText(),/replacement.mcap/);assert.match(await rows(page).last().innerText(),/one.record/);
    await btn(page,'conversionClear').click();await btn(page,'conversionFiles').setInputFiles(await local(first));await count(page,1);
    await page.evaluate(()=>{document.querySelector('#conversionRun').click();document.querySelector('#conversionClear').click();});
    await count(page,0);assert(await btn(page,'conversionResults').isHidden());
    await btn(page,'conversionClose').click();
    await openLogs(page);
    const log = await readLogs(page);
    const buttons = new Map(log.filter(e => e.context?.operation === 'button').map(e => [e.context.actionId, e.context]));
    const completed = log.filter(e => e.source === 'conversion' && e.notice.key === '转换任务完成。');
    assert(completed.some(e => e.context.operation === 'convert') && completed.some(e => e.context.operation === 'zip'));
    for (const e of completed) {
      const action = buttons.get(e.context.actionId);
      assert(action?.durationMs >= e.context.durationMs && action.outcome === 'finished', JSON.stringify({action,worker:e.context}));
    }
    const skipped = log.filter(e => e.source === 'conversion' && e.level === 'WARNING' && e.context?.topic === '/packet');
    assert.deepEqual(skipped.map(e => e.context.output), ['merged.mcap','late-error.mcap']);
    assert(skipped.every(e => e.context.source === 'late-error.record' && e.message.includes(String(row.t))));
    const recovered = log.filter(e => e.source === 'conversion' && e.level === 'INFO' && e.details?.evidence).map(e => e.details);
    const byTopic = (a,b) => a.output.localeCompare(b.output) || a.topic.localeCompare(b.topic);
    assert.deepEqual(recovered.sort(byTopic), expectedEvidence.sort(byTopic));
    const longCarrier = '/long/' + 'same-file-'.repeat(55);
    assert((await btn(page,'logRows').innerText()).includes(longCarrier));
    const pendingText = page.waitForEvent('download'); await btn(page,'logTextExport').click();
    assert((await fs.readFile(await (await pendingText).path(),'utf8')).includes(longCarrier));
    await btn(page,'logFloatButton').click(); await btn(page,'logFloat').waitFor();
    assert((await btn(page,'logRows').innerText()).includes(longCarrier));
    await btn(page,'logDockButton').click(); await openLogs(page);
    await btn(page,'profileCancel').click();
    const portable=await profileChecks(page,carry);
    assert.deepEqual(errors,[]); observations.push({width,workspaceWidth,firstActivationMs:Math.round(firstActivation),stats,batchArchive,mergedArchive,networkRequests:0});
    return portable;
  } finally {await context.close();}
}

async function nativeDirectory() {
  // A test origin gives Chromium a real temporary directory handle via OPFS.
  // The picker is substituted; all writes, reads, conflict checks and removals are native.
  const context=await browser.newContext(),page=await context.newPage();
  try {
    const url='https://conversion.test/app.html';
    await page.route(url,r=>r.fulfill({contentType:'text/html',path:path.join(projectDir,releaseFilename)}));
    await page.goto(url);await unlock(page,'page');
    await page.evaluate(()=>{window.showDirectoryPicker=()=>navigator.storage.getDirectory();});
    await btn(page,'openConversion').click();await btn(page,'conversionRecursive').check();
    await btn(page,'conversionDirectory').setInputFiles(path.join(work,'segments'));await count(page,2);
    await btn(page,'conversionMode').selectOption('separate');await finish(page);
    await btn(page,'conversionSaveDirectory').click();await page.waitForFunction(()=>document.querySelector('#conversionStatus').textContent.includes('已保存'));
    const paths = ['run/弯道 A.mcap','two.00001.mcap'];
    const packingWorker = await conversionWorker(page);
    await packingWorker.evaluate(()=>{
      let started;
      self.zipReadStarted = new Promise(resolve => { started = resolve; });
      Blob.prototype.stream = function () { started(); return new ReadableStream(); };
    });
    let downloads = 0;
    page.on('download', () => downloads++);
    const stopped = packingWorker.waitForEvent('close');
    await btn(page,'conversionZip').click();
    await packingWorker.evaluate(()=>self.zipReadStarted);
    assert(await btn(page,'conversionZip').isDisabled());
    await btn(page,'conversionCancel').click();
    await stopped;
    assert.equal(downloads,0);
    const archive = await downloadConversionZip(page,paths);
    assert.equal(downloads,1);
    const saved=await page.evaluate(async()=>{const root=await navigator.storage.getDirectory();const sub=await root.getDirectoryHandle('run');
      return Promise.all([[sub,'弯道 A.mcap'],[root,'two.00001.mcap']].map(async([d,n])=>{
        const f=await(await d.getFileHandle(n)).getFile();
        const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',await f.arrayBuffer()));
        return {size:f.size,sha256:Array.from(hash,v=>v.toString(16).padStart(2,'0')).join('')};
      }));});
    assert.deepEqual(archive.entries.map(({size,sha256})=>({size,sha256})),saved);
    const sizes=saved.map(entry=>entry.size);
    assert(sizes.every(n=>n>0));
    await btn(page,'conversionSaveDirectory').click();await page.waitForFunction(()=>document.querySelector('#conversionStatus').textContent.includes('已存在'));
    await page.evaluate(async()=>{const root=await navigator.storage.getDirectory();const sub=await root.getDirectoryHandle('run');
      await sub.removeEntry('弯道 A.mcap');await root.removeEntry('two.00001.mcap');
      const create=FileSystemFileHandle.prototype.createWritable;
      FileSystemFileHandle.prototype.createWritable=function(...args){if(this.name==='two.00001.mcap') throw Error('write interrupted');return create.apply(this,args);};});
    await btn(page,'conversionSaveDirectory').click();await page.waitForFunction(()=>document.querySelector('#conversionStatus').textContent.includes('write interrupted'));
    assert.deepEqual(await page.evaluate(async()=>{const root=await navigator.storage.getDirectory(),sub=await root.getDirectoryHandle('run');
      const outputs=[];for await(const name of root.keys())if(name!=='run')outputs.push(name);for await(const name of sub.keys())outputs.push(name);return outputs;}),[]);
    const worker=await conversionWorker(page);
    await worker.evaluate(()=>{
      // Force the documented Dexie fallback to exercise transactional quota recovery.
      Object.defineProperty(navigator.storage,'getDirectory',{value:async()=>{throw new DOMException('Unavailable','NotSupportedError');}});
      const put=IDBObjectStore.prototype.put;let writes=0;
      IDBObjectStore.prototype.put=function(...args){
        if(this.name==='parts' && ++writes===2) throw new DOMException('Temporary storage quota exceeded','QuotaExceededError');
        return put.apply(this,args);
      };
    });
    const failed=await finish(page);
    assert.match(failed,/quota|storage|空间/i);
    assert(await btn(page,'conversionZip').isHidden());
    assert.deepEqual(await worker.evaluate(async()=>(await indexedDB.databases()).filter(db=>db.name?.startsWith('adpa-conversion-'))),[]);
    observations.push({directoryOutputBytes:sizes,archiveMatchesSavedFiles:true,cancelledArchiveRetried:true,collisionAndRollback:true,quotaFailureCleaned:true});
  } finally {await context.close();}
}
try {
  await fs.mkdir(path.join(work,'segments/run'),{recursive:true});await fs.mkdir(shots,{recursive:true});
  await writeHeadingMcap(path.join(work,'analysis.mcap'));
  await fs.writeFile(path.join(work,'segments/two.record.00001'),(await local(second)).buffer);
  await fs.writeFile(path.join(work,'segments/run/弯道 A.record'),(await local(second)).buffer);
  browser=await chromium.launch({channel:'msedge',headless:true,env:{...process.env,XDG_CONFIG_HOME:work,XDG_CACHE_HOME:work}});
  observations.push({folderDrops: await checkFolderDrops(browser)});
  const portable=await flow(1440,path.join(projectDir,releaseFilename));
  await flow(390,path.join(projectDir,'dist',releaseFilename),portable);await nativeDirectory();
  observations.push({startup:await measureStartup(browser,process.argv[2],path.join(projectDir,releaseFilename),process.argv[3])});
  console.log(JSON.stringify({browser:browser.version(),observations},null,2));
} finally {await browser?.close();await fs.rm(work,{recursive:true,force:true});}

async function conversionWorker(page) {
  for (const worker of page.workers()) if (await worker.evaluate(() => self.name) === 'recording-conversion') return worker;
  throw Error('Conversion worker is not running');
}
