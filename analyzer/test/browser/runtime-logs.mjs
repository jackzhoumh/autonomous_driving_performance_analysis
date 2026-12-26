import {samples} from '../../../build/recording-samples.ts';
import {chooseLanguage} from './choose-option.mjs';
import { checkActionPerformance } from './action-performance.mjs';
import { useReleaseSelectors } from './direct-entry.mjs';
useReleaseSelectors(import.meta.url);
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { projectDir, releaseFilename } from '../../../build/paths.ts';
import { DEFAULT_PROFILE } from '../../common/profile.ts';
import { upgradeFixture } from '../../../testing/fixtures/upgrade-fixture.ts';
import { unlock } from './login.mjs';

async function downloadText(page, button) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator(button).click()]);
  return fs.readFile(await file.path(), 'utf8');
}
export async function readLogs(page) {
  const encoded = await downloadText(page, '#logJsonExport');
  return encoded.trimEnd().split('\n').filter(Boolean).map(line => JSON.parse(line));
}
export async function openLogs(page) {
  await page.locator('#settings').click();
  await unlock(page, 'settings');
  await page.locator('#settings-tab-logs').click();
}
const levelInput = (page, level) => page.locator('#logDisplayLevels input[value="' + level + '"]');
async function expectLevels(page, expected) {
  await page.waitForFunction(levels => {
    const rows = [...document.querySelectorAll('#logRows tr[data-level]')];
    return rows.length === levels.length && rows.every((row, i) => row.dataset.level === levels[i]);
  }, expected);
}

async function checkHistoricalLevelFilter(page, language) {
  // Write the original gzip + index format, which predates the per-level counts.
  await page.evaluate(async () => {
    const name = (await indexedDB.databases()).find(db => db.name.startsWith('adpa-runtime-logs-v2-')).name;
    const db = await new Promise(resolve => { const req = indexedDB.open(name); req.onsuccess = () => resolve(req.result); });
    const session = 'legacy-levels', started = Date.now() - 86400000;
    const groups = [['FATAL','WARNING','ERROR'], Array(65).fill('ERROR'), Array(65).fill('ERROR'), Array(80).fill('INFO'), Array(80).fill('INFO')];
    let seq = 0;
    const blocks = [];
    for (const levels of groups) {
      const rows = levels.map(level => {
        seq++;
        return {session,started,seq,time:started+seq,level,source:'page',message:'historical-'+seq,notice:{key:'historical-'+seq,args:[]}};
      });
      const blob = await new Response(new Blob(rows.map(r => JSON.stringify(r)+'\n')).stream().pipeThrough(new CompressionStream('gzip'))).blob();
      const first = rows[0].seq;
      blocks.push({ meta:{id:session+'/'+first,session,first,started,endTime:started+seq,count:rows.length,size:blob.size}, blob });
    }
    const tx = db.transaction(['index','blocks'], 'readwrite');
    for (const {meta,blob} of blocks) { tx.objectStore('index').put(meta); tx.objectStore('blocks').put(blob,meta.id); }
    await new Promise((resolve,reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
    db.close();
  });
  await page.locator('#profileCancel').click(); await openLogs(page);
  await page.locator('#logScope').selectOption('legacy-levels');
  const all = page.locator('#logAllLevels');
  await all.focus(); await all.press('Space');
  const empty = language === 'en' ? 'Select a severity level to display.' : '请选择要显示的日志等级。';
  await page.getByText(empty,{exact:true}).waitFor();
  assert(await page.locator('#logOlder').isDisabled());
  await levelInput(page, 'FATAL').check(); await expectLevels(page, ['FATAL']);
  assert(await all.evaluate(box => box.indeterminate));
  assert((await page.locator('#logRows').innerText()).includes('historical-1'));
  await levelInput(page, 'WARNING').check(); await expectLevels(page, ['FATAL','WARNING']);
  assert(await page.locator('#logOlder').isDisabled());
  await page.locator('#logFloatButton').click();
  assert(await page.locator('#settingsDialog').isHidden());
  assert(await levelInput(page, 'WARNING').isChecked());
  await page.locator('#logScope').selectOption('all'); await expectLevels(page,['FATAL','WARNING']);
  const exported = await readLogs(page);
  assert.equal(exported.length,293);
  assert.equal((await downloadText(page,'#logTextExport')).trimEnd().split('\n').length,exported.length);
  await levelInput(page, 'WARNING').uncheck(); await levelInput(page, 'FATAL').uncheck(); await levelInput(page,'ERROR').check();
  await expectLevels(page,Array(130).fill('ERROR'));
  await page.locator('#logOlder').click(); await expectLevels(page,['ERROR']);
  assert((await page.locator('#logRows').innerText()).includes('historical-3'));
  assert(await page.locator('#logOlder').isDisabled());
  await page.locator('#logLatest').click(); await expectLevels(page,Array(130).fill('ERROR'));
  await page.locator('#logDockButton').click(); await openLogs(page);
  assert(await levelInput(page,'ERROR').isChecked()); assert(!(await levelInput(page,'INFO').isChecked()));
  assert.equal(await page.locator('#logLevel').inputValue(),'WARNING');
  await page.locator('#logScope').selectOption('legacy-levels');
  await page.locator('#logClear').click();
  assert.match(await page.locator('#logConfirm').innerText(),/全部等级|all severity levels/);
  await page.locator('#logClearYes').click(); await page.locator('#logScope').selectOption('all');
  assert.deepEqual(await readLogs(page),[]);
}
async function checkHistoryFailure(browser, url, failure) {
  const context = await browser.newContext({ offline: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  try {
    await page.addInitScript(({ profile, failure }) => {
      profile.defaults.logging.persist = true;
      profile.sources['customExtremelyLongSourceRoleForLayout'] = { ...profile.sources.control, topics:['/test/custom-source'] };
      localStorage.setItem('century-control-analysis-profile-v1', JSON.stringify(profile));
      if (failure === 'unavailable') {
        const open = IDBFactory.prototype.open;
        IDBFactory.prototype.open = function(name, ...args) {
          if (name.startsWith('adpa-runtime-logs-')) throw new DOMException('Unavailable', 'SecurityError');
          return open.call(this, name, ...args);
        };
      } else {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function(...args) {
          if (this.name === 'blocks') throw new DOMException('Full', 'QuotaExceededError');
          return put.apply(this, args);
        };
      }
    }, { profile: DEFAULT_PROFILE, failure });
    await page.goto(url); await unlock(page, 'page'); await openLogs(page);
    await page.waitForFunction(() => document.querySelector('#logRows').textContent.includes('本机日志存储不可用'));
    const logs = await readLogs(page);
    assert.equal(logs.filter(r => r.source === 'storage' && r.level === 'WARNING').length, 1);
    assert(logs.some(r => r.notice.key === '工作区已就绪。'));
    if (failure === 'quota') {
      await page.locator('#logAllLevels').uncheck();
      await levelInput(page,'ERROR').check();
      await page.locator('#logFloatButton').click();
      await page.evaluate(() => {
        for (let i = 0; i < 48; i++) window.dispatchEvent(new ErrorEvent('error',{error:new Error('scroll-row-' + i)}));
      });
      await page.waitForFunction(() => document.querySelector('#logRows').innerText.includes('scroll-row-47'));
      await page.locator('#logScroll').evaluate(e => { e.scrollTop = 0; e.dispatchEvent(new Event('scroll')); });
      const previous = await page.locator('#logRows').innerText();
      const usage = await page.locator('#logUsage').innerText();
      await page.evaluate(() => window.dispatchEvent(new ErrorEvent('error',{error:new Error('scroll-new-tail')})));
      await page.waitForFunction(text => document.querySelector('#logUsage').innerText !== text, usage);
      assert.equal(await page.locator('#logRows').innerText(), previous);
      assert.equal(await page.locator('#logScroll').evaluate(e => e.scrollTop), 0);
      await page.locator('#logScroll').evaluate(e => { e.scrollTop = e.scrollHeight; e.dispatchEvent(new Event('scroll')); });
      await page.waitForFunction(() => document.querySelector('#logRows').innerText.includes('scroll-new-tail'));
    }
    if (failure === 'unavailable') {
      await page.setViewportSize({width:390,height:844});
      await page.locator('#settings-tab-sources').click();
      const role = page.locator('#sourceSettings .source-role').filter({hasText:'customExtremelyLongSourceRoleForLayout'});
      const layout = await role.evaluate(node=>{
        const bounds=node.getBoundingClientRect(), pieces=[...node.querySelectorAll('span')].map(span=>span.getBoundingClientRect());
        return {name:node.textContent,original:node.title,lines:new Set(pieces.map(r=>r.top)).size,fit:pieces.every(p=>p.right<=bounds.right+1)};
      });
      assert.equal(layout.name,'customExtremelyLongSourceRoleForLayout');
      assert.equal(layout.original,layout.name); assert(layout.lines<=2 && layout.fit);
    }
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}
async function checkHistoryLimits(browser, url) {
  const context = await browser.newContext({ offline: true });
  try {
    const page = await context.newPage();
    await page.goto(url); await unlock(page, 'page'); await openLogs(page);
    await page.locator('#logRetention').selectOption('local');
    await page.locator('#logLevel').selectOption('FATAL');
    await page.locator('#logCapacity').fill('1'); await page.locator('#logDays').fill('7'); await page.locator('#logSessions').fill('3');
    await page.locator('#profileApply').click(); await page.locator('#settingsDialog').waitFor({state:'hidden'});
    await page.evaluate(async () => {
      const name = (await indexedDB.databases()).find(d => d.name.startsWith('adpa-runtime-logs-')).name;
      const db = await new Promise(resolve => {const r = indexedDB.open(name); r.onsuccess = () => resolve(r.result);});
      const day = 86400000, now = Date.now(), sample = [];
      for (let i = 0; i < 10; i++) {
        const bytes = crypto.getRandomValues(new Uint8Array(60000));
        sample.push(btoa(String.fromCharCode(...bytes)));
      }
      const blocks = [];
      for (const [session, days, large] of [['expired',9,false],['excess',3,false],['capacity',2,true],['kept',1,true]]) {
        const started = now - days * day, notice = { key:'fixture', args:[] };
        const entry = {session,seq:1,source:'page',time:started,started,notice,level:'INFO',message:'fixture',
          context:{ payload:large ? sample.join('') : '' }};
        const blob = await new Response(new Blob([JSON.stringify(entry)+'\n']).stream().pipeThrough(new CompressionStream('gzip'))).blob();
        blocks.push({id:session+'/1',session,first:1,started,endTime:started,count:1,size:blob.size,blob});
      }
      await new Promise((resolve,reject) => {
        const tx = db.transaction(['index','blocks'],'readwrite');
        for (const {blob,...metadata} of blocks) {
          tx.objectStore('index').put(metadata); tx.objectStore('blocks').put(blob,metadata.id);
        }
        tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
      });
      db.close();
    });
    await openLogs(page);
    await page.waitForFunction(() => [...document.querySelector('#logScope').options].some(o => o.value === 'kept'));
    const sessions = await page.locator('#logScope option').evaluateAll(options => options.map(o=>o.value));
    for (const expired of ['expired','excess','capacity']) assert(!sessions.includes(expired));
    await page.locator('#logScope').selectOption('kept');
    assert.deepEqual((await readLogs(page)).map(e=>e.session), ['kept']);
    await page.locator('#logClear').click(); await page.locator('#logClearYes').click();
    await page.locator('#logScope').selectOption('all');
    const present = await readLogs(page);
    assert(present.length && present.every(row => row.session !== 'kept'));
  } finally { await context.close(); }
}
export async function checkRuntimeLogs(browser, url, { language, width, file }) {
  const context = await browser.newContext({ offline: true, viewport: { width, height: width > 400 ? 1000 : 844 } });
  const page = await context.newPage();
  const external = [];
  page.on('request', r => { if (/^https?:/.test(r.url())) external.push(r.url()); });
  await page.addInitScript(() => {
    const Native = window.Worker;
    window.analysisConfigures = 0;
    window.Worker = class extends Native {
      constructor(url, options) {
        super(url,options);
        if (options?.name !== 'recording-analysis') return;
        window.analysisWorker = this;
        this.addEventListener('message',event=>{
          if (event.data.kind !== 'result' || event.data.id !== this.heldRequest) return;
          event.stopImmediatePropagation(); this.heldRequest=undefined;
          const start=performance.now();
          window.releaseActionStats=()=>{ const wait=performance.now()-start; this.onmessage(event); delete window.releaseActionStats; return wait; };
        });
      }
      postMessage(data,...args) {
        if (data.kind==='configure') window.analysisConfigures++;
        if (window.holdActionStats && data.kind==='statistics') {
          this.heldRequest=data.id; window.heldActionId=data.actionId; window.holdActionStats=false;
        }
        super.postMessage(data,...args);
      }
    };
  });
  try {
    await page.goto(url); await unlock(page, 'page');
    await chooseLanguage(page,language);
    if (language === 'en') await page.locator('#theme').click();
    const checkboxStyle = box => {
      const style = getComputedStyle(box);
      return [style.width, style.height, style.accentColor];
    };
    await page.locator('[data-tab="faults"]').click();
    const reference = page.locator('#faultSources input[value="control"]');
    await reference.press('Space'); assert(!(await reference.isChecked()));
    await reference.click(); assert(await reference.isChecked());
    const referenceStyle = await reference.evaluate(checkboxStyle);
    await page.locator('[data-tab="trajectory"]').click();
    await openLogs(page);
    assert.equal(await page.locator('#logLevel').inputValue(), 'INFO');
    assert(await page.locator('#logAllLevels').isChecked());
    assert.equal(await page.locator('#logDisplayLevels input[value]:checked').count(), 4);
    assert.deepEqual(await levelInput(page,'ERROR').evaluate(checkboxStyle), referenceStyle);
    assert.equal(await page.locator('#logCapacity').inputValue(), '100');
    assert.equal(await page.locator('#logRetention').inputValue(), 'session');
    const initial = await readLogs(page);
    if (width > 400) {
      const nav = page.locator('#settingsSectionNav');
      await nav.getByRole('link', {name:'日志设置',exact:true}).waitFor();
      assert.deepEqual(await nav.locator('a').allTextContents(), ['返回顶部','日志设置','运行日志']);
    }
    const evidence = path.join(projectDir, 'output/playwright');
    await fs.mkdir(evidence, { recursive: true });
    await page.locator('#settingsDialog').screenshot({ path: path.join(evidence, 'runtime-log-settings-' + language + '.png') });
    const controls = await page.evaluate(() => ['#logLevel','#trajectoryIntegrationAnchor'].map(selector => {
      const style = getComputedStyle(document.querySelector(selector));
      return [style.fontFamily,style.fontSize,style.borderRadius];
    }));
    assert.deepEqual(controls[0],controls[1]);
    assert(initial.some(r => r.level === 'INFO' && r.notice.key === '工作区已就绪。'), JSON.stringify(initial));
    await page.locator('#logAllLevels').uncheck();
    await levelInput(page,'ERROR').check();
    await page.getByText(language === 'en' ? 'No entries match the selected levels in these sessions.' : '所选范围内没有匹配等级的日志。', {exact:true}).waitFor();
    await levelInput(page,'INFO').check();
    await page.waitForFunction(() => {
      const rows = [...document.querySelectorAll('#logRows tr[data-level]')];
      return rows.length > 0 && rows.every(row => row.dataset.level === 'INFO');
    });
    await page.locator('#logLevel').selectOption('ERROR');
    await page.locator('#logFloatButton').click(); await page.locator('#settingsLeaveCancel').click();
    assert.equal(await page.locator('#logLevel').inputValue(), 'ERROR');
    await page.locator('#logFloatButton').click(); await page.locator('#settingsLeaveDiscard').click();
    assert(await page.locator('#logFloat').isVisible()); assert(await page.locator('#settingsDialog').isHidden());
    assert(!(await levelInput(page,'WARNING').isChecked()));
    const sample = file ?? { name: 'runtime.mcap', mimeType: 'application/octet-stream', buffer: Buffer.from(await (await upgradeFixture()).arrayBuffer()) };
    const choosing = page.waitForEvent('filechooser');
    await page.locator('#import').click();
    await page.getByRole('button', {name:language === 'en' ? 'Add files (multiple selection)' : '添加文件（可多选）', exact:true}).click();
    await (await choosing).setFiles(sample);
    await page.locator('#cycleLoadStatus[data-state="ready"]').waitFor({ timeout: 120000 });
    await page.waitForFunction(() => document.querySelector('#logRows').innerText.match(/控制周期加载完成|Control cycle loaded/)).catch(async error=>{
      const detail=await page.evaluate(()=>{
        const viewport=document.querySelector('#logScroll');
        return {rows:document.querySelectorAll('#logRows tr[data-level]').length, top:viewport.scrollTop,
          height:viewport.clientHeight,content:viewport.scrollHeight,scope:document.querySelector('#logScope').selectedIndex,
          floating:!document.querySelector('#logFloat').hidden,
          levels:[...document.querySelectorAll('#logDisplayLevels input:checked')].map(e=>e.value)};
      });
      console.error('Visible log state',detail);
      throw error;
    });
    if (width > 400 && file) {
      const before = await readLogs(page);
      const range = await page.locator('#timeline').boundingBox();
      const y = range.y + range.height / 2;
      await page.mouse.move(range.x + range.width * .24, y);
      await page.mouse.down();
      for (const fraction of [.4, .60, .80]) {
        const prior = await page.locator('#seqInput').inputValue();
        await page.mouse.move(range.x + range.width * fraction, y);
        await page.waitForFunction(n => document.querySelector('#seqInput').value !== n &&
          document.querySelector('#cycleLoadStatus').dataset.state === 'ready', prior);
      }
      await page.mouse.up();
      await page.waitForFunction(seq => document.querySelector('#logRows').textContent.includes('sequence=' + seq), await page.locator('#seqInput').inputValue());
      const after = await readLogs(page);
      assert.equal(after.filter(r => r.notice.key === '控制周期加载完成。').length - before.filter(r => r.notice.key === '控制周期加载完成。').length, 1);
    }
    const performance = await checkActionPerformance(page, language, evidence, openLogs, readLogs);
    const rows = await readLogs(page);
    const indexed = rows.find(r => r.source === 'analysis' && r.notice.key === '录包索引完成。');
    assert(indexed?.context?.cycles > 0);
    const open = rows.find(r => r.context?.operation === 'button' && r.context.button === (language === 'en' ? 'Add files (multiple selection)' : '添加文件（可多选）'));
    const openTask = rows.find(r => r.notice.key === '分析任务完成。' && r.context.operation === 'open');
    assert(open && openTask && open.context.actionId === openTask.context.actionId, JSON.stringify(rows.map(r=>r.context)));
    assert(open.context.durationMs >= openTask.context.durationMs && open.context.pickerWaitMs >= 0 && open.context.outcome === 'finished');
    assert(open.message.includes('ms') && open.message.includes(open.context.button));
    assert.equal(String(rows.findLast(r => r.notice.key === '控制周期加载完成。').context.sequence), await page.locator('#seqInput').inputValue());
    const snapshot = await downloadText(page, '#logTextExport');
    const lines = snapshot.trimEnd().split('\n');
    // The first export's own completion belongs to the following snapshot.
    assert.equal(lines.length, rows.length + 1);
    assert(lines.at(-1).includes('operation=button') && lines.at(-1).includes('.jsonl'));
    rows.forEach((r,i) => assert(lines[i].includes(r.session + '#' + r.seq) && lines[i].includes(r.level) && lines[i].includes(r.message)));
    const screenshot = path.join(projectDir, 'output/playwright', 'runtime-logs-' + language + '.png');
    await fs.mkdir(path.dirname(screenshot), { recursive: true }); await page.screenshot({ path: screenshot });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator('#logDockButton').click(); await openLogs(page);
    const selected = await page.locator('#seqInput').inputValue();
    await page.locator('#logRetention').selectOption('local');
    await page.locator('#logDays').fill('7'); await page.locator('#logSessions').fill('2');
    await page.locator('#logCapacity').fill('3'); await page.locator('#logLevel').selectOption('WARNING');
    await page.locator('#profileApply').click(); await page.locator('#settingsDialog').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#seqInput').inputValue(), selected);
    assert.equal(await page.evaluate(() => window.analysisConfigures), 0);
    const badSequence = async () => { await page.locator('#seqInput').fill('99999999'); await page.locator('#jumpSeq').click(); };
    await page.locator('#next').click(); await page.locator('#cycleLoadStatus[data-state="ready"]').waitFor();
    await badSequence();
    await page.evaluate(() => window.analysisWorker.dispatchEvent(new ErrorEvent('error', {message:'log-test-worker-stop'})));
    await badSequence(); await openLogs(page);
    const both = await readLogs(page), later = both.slice(rows.length).filter(row => row.context?.operation !== 'button');
    assert.deepEqual(later.map(r => r.level), ['ERROR','FATAL','ERROR']);
    assert.equal(later[1].source, 'analysis');
    await levelInput(page,'INFO').uncheck(); await expectLevels(page,['ERROR','ERROR']);
    await levelInput(page,'FATAL').check(); await expectLevels(page,['ERROR','FATAL','ERROR']);
    assert.deepEqual(await readLogs(page), both);
    await page.locator('#logFloatButton').click();
    await expectLevels(page,['ERROR','FATAL','ERROR']);
    await page.locator('#logFloat').screenshot({path:path.join(evidence,'runtime-log-levels-' + language + '.png')});
    await page.locator('#logDockButton').click(); await openLogs(page);
    const compressed = await page.evaluate(async () => {
      const name = (await indexedDB.databases()).find(db => db.name.startsWith('adpa-runtime-logs-v2-')).name;
      const db = await new Promise(resolve => { const r = indexedDB.open(name); r.onsuccess = () => resolve(r.result); });
      const get = key => new Promise(resolve => { const r = db.transaction(key).objectStore(key).getAll(); r.onsuccess = () => resolve(r.result); });
      const [index, chunks] = await Promise.all([get('index'), get('blocks')]); db.close();
      return { count:index.reduce((n,b)=>n+b.count,0), size:index.reduce((n,b)=>n+b.size,0),
        sizes:chunks.map(b=>b.size), magic:await Promise.all(chunks.map(async b=>[...new Uint8Array(await b.slice(0,2).arrayBuffer())])) };
    });
    assert.equal(compressed.count, 3);
    assert(compressed.magic.every(m => m[0] === 31 && m[1] === 139));
    assert.equal(compressed.size, compressed.sizes.reduce((n,s)=>n+s,0));
    await page.locator('#logRetention').selectOption('session'); await page.locator('#profileApply').click();
    await page.locator('#settingsDialog').waitFor({state:'hidden'}); await badSequence();
    await page.reload(); await unlock(page, 'page'); await openLogs(page);
    assert(await page.locator('#logAllLevels').isChecked());
    await page.locator('#logScope').selectOption('all');
    const history = await readLogs(page); assert.deepEqual(history.map(r => [r.session,r.seq]), later.map(r => [r.session,r.seq]));
    await page.locator('#logClear').click(); await page.locator('#logClearNo').click();
    assert.equal((await readLogs(page)).length, 3);
    await page.locator('#logClear').click(); await page.locator('#logClearYes').click();
    assert.deepEqual(await readLogs(page), []);
    await checkHistoricalLevelFilter(page, language);
    assert.deepEqual(external, []);
    if (language === 'zh-CN') {
      await checkHistoryFailure(browser, url, 'unavailable');
      await checkHistoryFailure(browser, url, 'quota');
      await checkHistoryLimits(browser, url);
    }
    return { language, width, performance, openMs: open.context.durationMs, pickerWaitMs: open.context.pickerWaitMs, indexTaskMs: openTask.context.durationMs, cycles: indexed.context.cycles, exportedRows: rows.length, historyEntries: compressed.count, compressedBytes: compressed.size };
  } finally { await context.close(); }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'analysis-logs-browser-'));
  const browser = await chromium.launch({channel:'msedge',headless:true,env:{...process.env,XDG_CONFIG_HOME:temp,XDG_CACHE_HOME:temp}});
  try {
    for (const [dir,language,width,ext] of [['','zh-CN',1440,'mcap'],['dist','en',390,'record']]) {
      const file = samples.resolve('sample-b.' + ext);
      console.log(await checkRuntimeLogs(browser, pathToFileURL(path.join(projectDir,dir,releaseFilename)).href, {language,width,file}));
    }
  } finally { await browser.close(); await fs.rm(temp,{recursive:true,force:true}); }
}
