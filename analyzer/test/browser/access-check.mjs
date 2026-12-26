import {samples} from '../../../build/recording-samples.ts';
import {chooseLanguage} from './choose-option.mjs';
import { useReleaseSelectors } from './direct-entry.mjs';
useReleaseSelectors(import.meta.url);
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { projectDir, releaseFilename } from '../../../build/paths.ts';
import { decode91 } from '../../../components/security/release-payload.ts';
import { expand } from '../../../components/security/xz.ts';
import { compressSections, protectBusiness } from '../../../build/protect-build.mjs';
import { MAX_AGE, decryptPayload, matchesCredential, passwordMaterial, unwrapContentKey } from '../../../components/security/format.ts';
import {DEFAULT_PROFILE} from '../../common/profile.ts';
import { upgradeFixture } from '../../../testing/fixtures/upgrade-fixture.ts';
import { testPassword, unlock } from './login.mjs';
import {settingsRecord, waitForSettingsRecord} from './settings-record.mjs';
import {settingsDatabase, tabCacheKey} from '../../common/settings-cache.ts';
import { pauseDirectoryDrop } from './conversion-drop.mjs';

const source = await fs.readFile(path.join(projectDir, releaseFilename), 'utf8');
const [, packetText, loader] = /<script id="[^"]+" type="application\/json">([^<]+)<\/script><script>([\s\S]+?)<\/script><\/body>/.exec(source);
const { gate, gateBytes, gatePackedBytes, release } = JSON.parse(packetText);
const gateSource = new TextDecoder().decode(await expand(decode91(gate, gatePackedBytes), gateBytes));
const material = await passwordMaterial(release.credentials.page.passwordless ? '' : await testPassword('page'), release.credentials.page.salt);
assert(await matchesCredential('page', release.credentials.page, material));
const payload = await decryptPayload(release, await unwrapContentKey(release, material), expand);
material.fill(0);
for (const [key, file] of [['recordWasm','node_modules/@foxglove/wasm-zstd/dist/wasm-zstd.wasm'], ['solverWasm','components/analysis/mpc/prebuilt/acado.wasm'], ['glogWasm','components/logging/prebuilt/glog.wasm']]) {
  const bytes = await fs.readFile(path.join(projectDir, file));
  assert(bytes.equals(payload[key]), key + ' differs from the locked binary');
  const prefix = bytes.toString('base64', 0, 384);
  for (const script of [loader, gateSource, payload.js, payload.analysis, payload.conversion, payload.logging])
    assert(!script.includes(prefix), key + ' embedded twice');
}
const sections = await compressSections(payload,gateSource);
for (const {id,tools,bytes} of payload.binaries ?? []) {
  assert.equal(createHash('sha256').update(bytes).digest('hex'),id);
  for (const tool of tools) assert(!payload[tool].includes(Buffer.from(bytes).toString('base64',0,384)),
      'Native executable embedded in both script and binary section: '+id);
}
const packageFor = (passwords, previous) => protectBusiness({passwords,previous,payload,loader,gate:gateSource,sections});
const passwords = { page: randomUUID(), settings: randomUUID() };
const first = await packageFor(passwords);
const second = await packageFor(passwords, first.credentials);
assert.deepEqual(first.credentials, second.credentials);
assert.notEqual(first.html, second.html);
assert.notEqual(first.credentials.page.salt, first.credentials.settings.salt);
for (const value of [passwords.page, passwords.settings, 'id="settingsDialog"', 'debug.simple_mpc_debug']) assert(!first.html.includes(value));

const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'century-access-'));
const file = path.join(temp, releaseFilename), url = pathToFileURL(file).href;
const start = Date.now(), day = 86_400_000;

async function checkFloatingLogExpiry(browser, url, password) {
  const context = await browser.newContext({ offline: true });
  const page = await context.newPage();
  let downloads = 0;
  page.on('download', () => downloads++);
  try {
    await page.addInitScript(epoch => { window.wallTime = epoch; Date.now = () => window.wallTime; }, start);
    await page.goto(url); await unlock(page, 'page');
    await page.locator('#settings').click(); await unlock(page, 'settings', password);
    await page.locator('#settings-tab-logs').click(); await page.locator('#logFloatButton').click();
    await page.waitForFunction(() => document.querySelector('#logRows').innerText.includes('工作区已就绪'));
    await page.evaluate(() => {
      let release;
      const hold = new Promise(resolve => { release = resolve; });
      window.releaseLogRead = release;
      const original = Blob.prototype.stream;
      Blob.prototype.stream = function() {
        Blob.prototype.stream = original;
        return original.call(this).pipeThrough(new TransformStream({ async transform(chunk, controller) {
          window.logReadStarted = true; await hold; controller.enqueue(chunk);
        } }));
      };
    });
    await page.locator('#logJsonExport').click(); await page.waitForFunction(() => window.logReadStarted);
    await page.evaluate(time => { window.wallTime = time; window.dispatchEvent(new Event('pageshow')); }, start + MAX_AGE);
    assert(await page.locator('#logFloat').isHidden());
    await page.evaluate(() => window.releaseLogRead());
    await page.locator('#settings').click(); await unlock(page, 'settings', password);
    await page.locator('#settings-tab-logs').click();
    const completed = page.waitForEvent('download'); await page.locator('#logJsonExport').click(); await completed;
    assert.equal(downloads, 1);
  } finally { await context.close(); }
}

async function checkQueuedWorkerTasks(page) {
  const sample = Buffer.from(await (await upgradeFixture()).arrayBuffer()).toString('base64');
  for (const kind of ['analysis','conversion']) {
    const result = await page.evaluate(async ({ kind, source, binaries, sample }) => {
      const bytes = encoded => Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([source], {type:'text/javascript'}));
      const worker = new Worker(url);
      let timeout;
      try {
        return await new Promise((resolve, reject) => {
          timeout = setTimeout(() => reject(Error('No reply to first queued task')), 15000);
          worker.onerror = e => reject(Error(e.message));
          worker.onmessage = ({data}) => { if (data.id === 17) resolve(data); };
          worker.postMessage(binaries.map(bytes));
          const input = {file:new File([bytes(sample)], 'queue.mcap'), path:'queue.mcap', kind:'file', format:'MCAP'};
          worker.postMessage(kind === 'analysis' ? {kind:'cancel',id:17} : {kind:'inspect',id:17,input});
        });
      } finally { clearTimeout(timeout); worker.terminate(); URL.revokeObjectURL(url); }
    }, { kind, source:payload[kind], sample, binaries:(kind === 'analysis' ? [payload.recordWasm, payload.solverWasm] : [payload.recordWasm]).map(b => Buffer.from(b).toString('base64')) });
    if (kind === 'analysis') assert.deepEqual(result, {id:17,kind:'result',data:null});
    else assert(result.metadata?.topics.length > 0, JSON.stringify(result));
  }
}

async function checkCacheExpiry(browser, password) {
  const page = await browser.newPage({offline: true});
  try {
    await page.addInitScript(now => { window.testSettingsTime = now; Date.now = () => window.testSettingsTime; }, start);
    await page.goto(url);
    await unlock(page, 'page');
    await page.locator('#settings').click();
    await unlock(page, 'settings', password);
    await page.locator('#profileName').fill('storage expiry');
    await page.evaluate(({name, until}) => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(value, key) {
        const result = put.apply(this, arguments);
        if (this.transaction.db.name === name && key === 'profile' && value.name === 'storage expiry') {
          IDBObjectStore.prototype.put = put;
          this.transaction.addEventListener('abort', () => { window.settingsWriteAborted = true; });
          window.testSettingsTime = until;
          window.dispatchEvent(new Event('pageshow'));
        }
        return result;
      };
    }, {name: settingsDatabase, until: start + MAX_AGE});
    await page.locator('#profileApply').click();
    await page.waitForFunction(() => window.settingsWriteAborted);
    assert.equal(await settingsRecord(page, 'profile'), undefined);
    assert.equal(await page.evaluate(key => sessionStorage.getItem(key), tabCacheKey), null);
    await unlock(page, 'settings', password);
    assert.equal(await page.locator('#profileName').inputValue(), 'storage expiry');
    await page.locator('#profileApply').click();
    await waitForSettingsRecord(page, 'profile', record => record?.name === 'storage expiry');
  } finally { await page.close(); }
}

async function checkPasswordlessEntries(browser) {
  let previous = first.credentials;
  for (const [pagePassword, settingsPassword] of [['', ''], ['', passwords.settings], [passwords.page, '']]) {
    const version = await packageFor({ page: pagePassword, settings: settingsPassword }, previous);
    previous = version.credentials;
    assert.equal(version.credentials.page.passwordless === true, pagePassword === '');
    assert.equal(version.credentials.settings.passwordless === true, settingsPassword === '');
    await fs.writeFile(file, version.html);
    const context = await browser.newContext({ offline: true });
    const page = await context.newPage(), prompts = [];
    // Observe every password dialog opening, including a dialog that only flashes briefly.
    await page.addInitScript(epoch => {
      window.wallTime = epoch;
      Date.now = () => window.wallTime;
      window.passwordDialogs = [];
      const show = HTMLDialogElement.prototype.showModal;
      HTMLDialogElement.prototype.showModal = function() {
        if (this.matches('#accessDialog')) window.passwordDialogs.push(this.dataset.scope);
        return show.call(this);
      };
    }, start);
    await page.goto(url);
    if (pagePassword) {
      prompts.push('page');
      await page.locator('#accessDialog[open][data-scope="page"]').waitFor();
      assert.equal(await page.locator('#files').count(), 0);
      assert.equal(await page.title(), '自动驾驶性能分析');
      assert.equal(await page.locator('#accessProduct').innerText(), '自动驾驶性能分析');
      await chooseLanguage(page,'en',true);
      assert.equal(await page.title(), 'Autonomous Driving Performance Analysis');
      assert.equal(await page.locator('#accessProduct').innerText(), 'Autonomous Driving Performance Analysis');
      await unlock(page, 'page', pagePassword);
    }
    await page.locator('#businessHost:not([hidden]) main').waitFor();
    if (pagePassword) {
      assert.equal(await page.locator('#businessHost header h1').innerText(), 'Autonomous Driving Performance Analysis');
      await chooseLanguage(page,'zh-CN');
      assert.equal(await page.title(), '自动驾驶性能分析');
      assert.equal(await page.locator('#businessHost header h1').innerText(), '自动驾驶性能分析');
    }
    await page.locator('#settings').click();
    if (settingsPassword) {
      prompts.push('settings');
      await page.locator('#accessDialog[open][data-scope="settings"]').waitFor();
      await page.locator('#accessSubmit').click();
      assert.match(await page.locator('#accessError').innerText(), /请输入密码/);
      await unlock(page, 'settings', settingsPassword);
    }
    await page.locator('#settingsDialog[open]').waitFor(); await page.keyboard.press('Escape');
    const bytes = Buffer.from(await (await upgradeFixture(true)).arrayBuffer());
    await page.locator('#files').setInputFiles({ name: 'sample.mcap', mimeType: 'application/octet-stream', buffer: bytes });
    await page.waitForFunction(() => document.querySelector('#trajectoryMode').textContent === '轨迹模式：普通');
    if (await page.locator('#trajectoryModeSettings').isHidden()) await page.locator('#trajectoryMode').hover();
    await page.locator('#trajectoryModeSettings').click(); await page.locator('#settingsDialog[open]').waitFor();
    assert.equal(await page.locator('#bindingKey').inputValue(), 'planningDiagonal');
    assert.deepEqual(await page.evaluate(() => window.passwordDialogs), prompts);
    await page.evaluate(time => { window.wallTime = time; window.dispatchEvent(new Event('pageshow')); }, start + MAX_AGE);
    if (pagePassword || settingsPassword) {
      const scope = pagePassword ? 'page' : 'settings';
      await page.locator(`#accessDialog[open][data-scope="${scope}"]`).waitFor();
      prompts.push(scope);
      await unlock(page, scope, pagePassword || settingsPassword);
    }
    await page.locator('#settingsDialog[open]').waitFor();
    assert.deepEqual(await page.evaluate(() => window.passwordDialogs), prompts);
    if (!pagePassword && !settingsPassword) {
      await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', { get() { throw new DOMException('Unavailable', 'SecurityError'); } }));
      await page.reload(); await page.locator('#businessHost:not([hidden]) main').waitFor();
      await page.locator('#settings').click(); await page.locator('#settingsDialog[open]').waitFor();
      assert.deepEqual(await page.evaluate(() => window.passwordDialogs), []);
    }
    await context.close();
    if (!pagePassword && settingsPassword) {
      await checkFloatingLogExpiry(browser, url, settingsPassword);
      await checkCacheExpiry(browser, settingsPassword);
    }
    if (pagePassword && !settingsPassword) {
      const memory = await browser.newPage({offline: true});
      try {
        await memory.addInitScript(() => {
          for (const key of ['indexedDB', 'sessionStorage']) Object.defineProperty(window, key, {
            get() { throw new DOMException('Restricted', 'SecurityError'); },
          });
        });
        await memory.goto(url);
        await memory.locator('#accessDialog[open]').waitFor();
        await chooseLanguage(memory, 'en', true);
        await unlock(memory, 'page', pagePassword);
        assert.equal(await memory.locator('html').getAttribute('lang'), 'en');
        await memory.locator('#settings').click();
        await memory.locator('#settingsCacheStatus[data-location="memory"]').waitFor();
        assert.match(await memory.locator('#settingsCacheStatus').innerText(), /Page memory/);
      } finally { await memory.close(); }
    }
    if (settingsPassword) {
      const shortcut = await browser.newPage({ offline: true });
      await shortcut.goto(url); await unlock(shortcut, 'page', pagePassword);
      await shortcut.locator('[data-tab="speed"]').click();
      const chooseTime = async () => {
        await shortcut.locator('.speed-help-button').click();
        await shortcut.locator('#speedHelpAnchor').selectOption('time');
        await shortcut.locator('#accessDialog[open][data-scope="settings"]').waitFor();
      };
      await chooseTime(); await shortcut.locator('#accessCancel').click();
      assert.equal(await settingsRecord(shortcut, 'profile'), undefined);
      await chooseTime(); await shortcut.locator('#accessPassword').fill(settingsPassword);
      await shortcut.locator('#accessSubmit').click();
      await waitForSettingsRecord(shortcut, 'profile', record => record?.defaults.speedIntegrationAnchor === 'time');
      await shortcut.close();
    }
  }
}

let browser;
try {
  await fs.writeFile(file, first.html);
  browser = await chromium.launch({ channel: 'msedge', headless: true, env: { ...process.env, XDG_CONFIG_HOME: temp, XDG_CACHE_HOME: temp } });
  const context = await browser.newContext({ offline: true });
  const page = await context.newPage(), errors = [], network = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => { if (/^https?:/.test(r.url())) network.push(r.url()); });
  await page.addInitScript(epoch => {
    Date.now = () => Number(sessionStorage.getItem('test-wall') ?? epoch);
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', event => {
          if (event.data?.data?.configurationId && window.expireOnPrepared) {
            sessionStorage.setItem('test-wall', String(window.expireOnPrepared));
            window.expireOnPrepared = undefined;
            window.dispatchEvent(new Event('pageshow'));
          }
        });
      }
    };
  }, start);
  const advance = async time => page.evaluate(value => { sessionStorage.setItem('test-wall', String(value)); window.dispatchEvent(new Event('pageshow')); }, time);
  const prompt = scope => page.locator(`#accessDialog[open][data-scope="${scope}"]`);
  const wrong = async password => {
    await page.locator('#accessPassword').fill(password); await page.locator('#accessSubmit').click();
    await page.waitForFunction(() => document.querySelector('#accessError')?.textContent.includes('密码不正确'));
    assert.equal(await page.locator('#accessPassword').inputValue(), '');
  };
  await page.goto(url); await prompt('page').waitFor();
  assert.equal(await page.locator('#files').count(), 0);
  assert.equal(page.workers().length, 0);
  await wrong(passwords.settings);
  await unlock(page, 'page', passwords.page);
  await checkQueuedWorkerTasks(page);
  const capture = [['sample-a',29551,'23278'],['sample-b',23405,'22652']].find(([name]) => existsSync(samples.resolve(name+'.mcap')));
  if (capture) {
    const [name,count,seq] = capture;
    await page.locator('#files').setInputFiles(samples.resolve(name+'.mcap'));
    await page.waitForFunction(n => document.querySelector('#cycleMeta').textContent.includes('/ '+n), count, { timeout: 60_000 });
    await page.locator('#seqInput').fill(seq); await page.locator('#jumpSeq').click();
    await page.waitForFunction(s => document.querySelector('#trajectoryLegend').textContent.includes(s),seq);
  } else {
    const bytes = Buffer.from(await (await upgradeFixture(true)).arrayBuffer());
    await page.locator('#files').setInputFiles({ name: 'sample.mcap', mimeType: 'application/octet-stream', buffer: bytes });
    await page.waitForFunction(() => document.querySelector('#cycleMeta').textContent.includes('/ 4') && document.querySelector('#trajectoryMode').textContent === '轨迹模式：普通');
  }
  await page.locator('#pin').click();
  const time = await page.locator('#timeInput').inputValue();
  await advance(start + day);
  const opened = page.waitForEvent('worker');
  await page.locator('#openConversion').click();
  const converting = await opened;
  await converting.evaluate(() => {
    let entered;
    self.readStarted = new Promise(resolve => { entered = resolve; });
    Blob.prototype.arrayBuffer = function () { entered(); return new Promise(() => {}); };
  });
  await page.locator('#conversionRun').click();
  await converting.evaluate(() => self.readStarted);
  await pauseDirectoryDrop(page);
  await page.locator('#conversionClose').click();
  // Hold a native-style export open across expiry and check its actual finalization.
  await page.locator('[data-tab="faults"]').click();
  await page.locator('#faultScope').selectOption('dataset');
  await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: async () => ({
    createWritable: async () => ({
      write: () => new Promise(resolve => { window.finishTestWrite = resolve; }),
      close: async () => { window.testExportClosed = true; },
      abort: async () => { window.testExportAborted = true; },
    }),
  }) }));
  await page.locator('#faultJson').click();
  await page.waitForFunction(() => !!window.finishTestWrite);
  await page.locator('[data-tab="trajectory"]').click();
  if (await page.locator('#trajectoryModeSettings').isHidden()) await page.locator('#trajectoryMode').hover();
  await page.locator('#trajectoryModeSettings').click(); await prompt('settings').waitFor();
  await wrong(passwords.page);
  await unlock(page, 'settings', passwords.settings);
  assert.equal(await page.locator('#bindingKey').inputValue(), 'planningDiagonal');
  await page.locator('#settings-tab-profile').click();
  // Renames no longer prepare a worker. Use a real analysis change for the expiry boundary.
  const proposal=structuredClone(DEFAULT_PROFILE);
  proposal.name='expiry draft';
  proposal.defaults.cacheMiB+=1;
  await page.locator('#profileFile').setInputFiles({name:'pending.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(proposal))});
  await page.waitForFunction(()=>document.querySelector('#profileName').value==='expiry draft');
  await page.locator('#settings-tab-sources').click();
  await page.locator('#settingsLeaveDialog[open]').waitFor();
  await advance(start + MAX_AGE - 1);
  assert(await page.locator('#settingsDialog').isVisible());
  const converterClosed = converting.waitForEvent('close');
  await advance(start + MAX_AGE); await prompt('page').waitFor();
  await converterClosed;
  await page.evaluate(() => window.resumeDirectoryDrop());
  assert(await page.locator('#conversionZip').isHidden());
  assert.match(await page.locator('#conversionStatus').textContent(), /取消/);
  assert(await page.locator('#businessHost').isHidden()); assert(!(await page.locator('#settingsDialog').isVisible()));
  assert.equal(await page.locator('#settingsLeaveDialog[open]').count(), 0);
  await page.evaluate(() => window.finishTestWrite());
  await page.waitForFunction(() => window.testExportAborted === true);
  assert.equal(await page.evaluate(() => !!window.testExportClosed), false);
  await unlock(page, 'page', passwords.page);
  await page.locator('#settingsDialog[open]').waitFor();
  assert(!(await page.locator('#conversionInputs').textContent()).includes('delayed-folder'));
  assert.equal(await page.locator('#settings-tab-profile').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('#profileName').inputValue(), 'expiry draft');
  assert.equal(await page.locator('#timeInput').inputValue(), time);
  assert.equal(await page.locator('#pinList .chip').count(), 1);
  await page.evaluate(expiry => { window.expireOnPrepared = expiry; }, start + day + MAX_AGE);
  await page.locator('#settings-tab-sources').click();
  await page.locator('#settingsLeaveSave').click(); await prompt('settings').waitFor();
  assert(await page.locator('#businessHost').isVisible());
  assert.notEqual((await settingsRecord(page, 'profile'))?.name, 'expiry draft');
  await unlock(page, 'settings', passwords.settings);
  assert.equal(await page.locator('#profileName').inputValue(), 'expiry draft');
  assert.equal(await page.locator('#pinList .chip').count(), 1);
  await page.keyboard.press('Escape');
  await page.locator('#settingsLeaveDiscard').click();

  const replace = async html => { await fs.writeFile(file, html); await page.reload(); };
  await replace(second.html); await page.locator('#businessHost:not([hidden]) main').waitFor();
  await page.locator('#settings').click(); await page.locator('#settingsDialog[open]').waitFor(); await page.keyboard.press('Escape');
  const rotated = { ...passwords, settings: randomUUID() }, settingsVersion = await packageFor(rotated, second.credentials);
  assert.deepEqual(settingsVersion.credentials.page, second.credentials.page);
  assert.notDeepEqual(settingsVersion.credentials.settings, second.credentials.settings);
  await replace(settingsVersion.html); await page.locator('#businessHost:not([hidden]) main').waitFor();
  await page.locator('#settings').click(); await prompt('settings').waitFor(); await wrong(passwords.settings);
  await unlock(page, 'settings', rotated.settings); await page.keyboard.press('Escape');
  const newest = { ...rotated, page: randomUUID() }, pageVersion = await packageFor(newest, settingsVersion.credentials);
  assert.deepEqual(pageVersion.credentials.settings, settingsVersion.credentials.settings);
  await replace(pageVersion.html); await prompt('page').waitFor(); await wrong(passwords.page);
  await unlock(page, 'page', newest.page);
  await page.locator('#settings').click(); await page.locator('#settingsDialog[open]').waitFor(); await page.keyboard.press('Escape');

  await advance(start + day + MAX_AGE + 3000);
  await advance(start + day + MAX_AGE + 1000); await prompt('page').waitFor();
  await unlock(page, 'page', newest.page);
  await page.locator('#settings').click(); await prompt('settings').waitFor(); await page.locator('#accessCancel').click();
  await page.evaluate(async verifier => {
    const db = await new Promise((resolve, reject) => { const r=indexedDB.open('century-control-access-v1'); r.onsuccess=()=>resolve(r.result); r.onerror=()=>reject(r.error); });
    const tx = db.transaction('access','readwrite'), store = tx.objectStore('access'), key = 'grant/page/' + verifier;
    const request = store.get(key);
    request.onsuccess = () => { const sealed = request.result; new Uint8Array(sealed.ciphertext)[0] ^= 1; store.put(sealed, key); };
    await new Promise((resolve,reject) => { tx.oncomplete=resolve; tx.onabort=()=>reject(tx.error); }); db.close();
  }, pageVersion.credentials.page.verifier);
  await page.reload(); await prompt('page').waitFor();
  const badSalt = first.credentials.page.salt.replace(/^./, value => value === '0' ? '1' : '0');
  await replace(first.html.replace(first.credentials.page.salt, badSalt));
  await page.getByRole('alert').filter({hasText:'文件校验失败'}).waitFor();
  assert.equal(await page.locator('#accessPassword, #files').count(), 0); assert.equal(page.workers().length, 0);
  await replace(first.html.replace(/("ciphertext":")([^"])/, (_, head, v) => head + (v === 'A' ? 'B' : 'A')));
  await page.getByRole('alert').filter({hasText:'文件校验失败'}).waitFor();
  assert.equal(await page.locator('#accessPassword').count(), 0);
  assert.deepEqual(errors, []); assert.deepEqual(network, []);
  await context.close();

  await fs.writeFile(file, first.html);
  const privateContext = await browser.newContext({ offline: true });
  const session = await privateContext.newPage();
  await session.addInitScript(() => Object.defineProperty(window, 'indexedDB', {get() { throw new DOMException('Unavailable','SecurityError'); }}));
  await session.goto(url); await unlock(session, 'page', passwords.page);
  await session.reload(); await session.locator('#accessDialog[open][data-scope="page"]').waitFor();
  await privateContext.close();
  await checkPasswordlessEntries(browser);
  console.log('Offline access checks passed: separate credentials, fixed expiry, workspace and settings draft restore, independent rotation, rollback, modified records and files, memory-only fallback.');
  console.log('All four page/settings password combinations passed, including direct entry, shortcuts, reload and expiry.');
} finally { await browser?.close(); await fs.rm(temp, { recursive: true, force: true }); }
