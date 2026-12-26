import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {projectDir, releaseFilename} from '../../../build/paths.ts';
import {DEFAULT_PROFILE} from '../../common/profile.ts';
import {settingsDatabase, tabCacheKey} from '../../common/settings-cache.ts';
import {chooseLanguage} from './choose-option.mjs';
import {unlock} from './login.mjs';
import {settingsRecord} from './settings-record.mjs';
import {headingMcap} from '../../../testing/fixtures/travel-fixture.ts';

const outputs = path.join(projectDir, 'output/playwright');
const testUrl = process.env.SETTINGS_CACHE_HTML && pathToFileURL(path.resolve(process.env.SETTINGS_CACHE_HTML)).href;
const rootUrl = testUrl || pathToFileURL(path.join(projectDir, releaseFilename)).href;
const distUrl = testUrl || pathToFileURL(path.join(projectDir, 'dist', releaseFilename)).href;
const problems = [];

async function openPage(context, url) {
  const page = await context.newPage();
  page.on('pageerror', e => problems.push(e.message));
  page.on('request', request => { if (/^https?:/.test(request.url())) problems.push(request.url()); });
  await page.goto(url);
  await unlock(page, 'page');
  return page;
}

async function profile(page) {
  await page.locator('#settings').click();
  await unlock(page, 'settings');
  return page.locator('#profileName');
}

async function save(page) {
  await page.locator('#profileApply').click();
  await page.locator('#settingsDialog').waitFor({state: 'hidden'});
}

async function nameProfile(page, name) {
  await (await profile(page)).fill(name);
  await save(page);
}

async function location(page, tier, wording) {
  const line = page.locator('#settingsCacheStatus[data-location="' + tier + '"]');
  await line.waitFor();
  assert.match(await line.innerText(), wording);
  assert.equal(await line.getAttribute('role'), 'status');
  const fits = await line.evaluate(el => {
    const rect = el.getBoundingClientRect(), dialog = el.closest('dialog').getBoundingClientRect();
    return rect.left >= dialog.left && rect.right <= dialog.right + 1;
  });
  assert(fits, 'Storage status must fit within the settings dialog');
}

async function startupDiagnostics(page, tier) {
  const [useDefault, show, hide] = tier === 'indexedDB'
    ? ['使用构建默认值', '显示', '隐藏'] : ['Use build default', 'Show', 'Hide'];
  const advanced = page.locator('#settings-tab-advanced');
  const option = name => page.locator('#startupDiagnostics').getByRole('radio', {name, exact: true});
  const open = async () => {
    if (await page.locator('#settingsDialog').isHidden()) await profile(page);
    await advanced.click();
  };
  const axes = page.locator('#trajectoryChart text[data-zoom-axis]');
  let recordingView;
  if (tier === 'indexedDB') {
    await page.evaluate(() => {
      let configurationRequests = 0;
      window.startupConfigurationRequests = () => configurationRequests;
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function(request, ...args) {
        if (request?.kind === 'configure') configurationRequests++;
        return post.call(this, request, ...args);
      };
    });
    await page.locator('#files').setInputFiles({name: 'startup-preference.mcap', mimeType: 'application/octet-stream', buffer: await headingMcap()});
    await page.locator('#cycleLoadStatus[data-state="ready"]').waitFor();
    await page.locator('[data-tab="trajectory"]').click();
    await page.locator('#trajectoryChart[data-plot-state="ready"] [data-mark-kind="line"] path').first().waitFor();
    await page.locator('#pin').click();
    await page.locator('#trajectoryChart[data-plot-state="ready"]').waitFor();
    recordingView = {sequence: await page.locator('#seqInput').inputValue(), axes: await axes.allTextContents()};
  }
  await open();
  assert(await option(useDefault).isChecked());
  await option(useDefault).press('ArrowRight');
  assert(await option(show).isChecked());
  await page.locator('#settings-tab-profile').click();
  await page.locator('#settingsLeaveDiscard').click();
  await open();
  assert(await option(useDefault).isChecked());
  await option(show).check();
  await save(page);
  if (recordingView) {
    assert.equal(await page.evaluate(() => window.startupConfigurationRequests()), 0);
    assert.equal(await page.locator('#seqInput').inputValue(), recordingView.sequence);
    assert.equal(await page.locator('#pinList .chip').count(), 1);
    assert.deepEqual(await axes.allTextContents(), recordingView.axes);
  }
  await open();
  assert(await option(show).isChecked());
  await page.locator('#profileCancel').click();
  await page.reload();
  await unlock(page, 'page');
  await open();
  assert(await option(tier === 'memory' ? useDefault : show).isChecked());
  if (tier === 'indexedDB') {
    await option(hide).check();
    await save(page);
    const appearance = await settingsRecord(page, 'appearance');
    assert.equal(appearance.startupDiagnostics, false);
    assert.equal(appearance.startupTab, 'speed');
    assert.equal(appearance.theme, 'dark');
    await open();
    await option(useDefault).check();
    await save(page);
    assert(!Object.hasOwn(await settingsRecord(page, 'appearance'), 'startupDiagnostics'));
  } else await page.locator('#profileCancel').click();
}

async function lifecycle(browser, tier) {
  const narrow = tier !== 'indexedDB';
  const url = narrow ? distUrl : rootUrl;
  const context = await browser.newContext({offline: true,
    viewport: narrow ? {width: 390, height: 844} : {width: 1440, height: 1000}});
  try {
    await context.addInitScript(({tier, database, legacy}) => {
      if (tier !== 'indexedDB') {
        const open = IDBFactory.prototype.open;
        IDBFactory.prototype.open = function(name, ...args) {
          if (name === database) throw new DOMException('Restricted', 'SecurityError');
          return open.call(this, name, ...args);
        };
      }
      if (tier === 'memory') Object.defineProperty(window, 'sessionStorage', {
        get() { throw new DOMException('Restricted', 'SecurityError'); },
      });
      localStorage.setItem('century-control-analysis-profile-v1', JSON.stringify(legacy));
      localStorage.setItem('century-control-analysis-ui-v1', JSON.stringify({
        theme: tier === 'indexedDB' ? 'light' : 'dark', locale: tier === 'indexedDB' ? 'zh-CN' : 'en',
        startupTab: 'speed',
      }));
      localStorage.setItem('century-control-analysis-mascot-v1', JSON.stringify({enabled: false, offsetX: 0, width: 312}));
    }, {tier, database: settingsDatabase, legacy: {...DEFAULT_PROFILE, name: 'legacy profile',
      defaults: {...DEFAULT_PROFILE.defaults, tooltipDelaySec: 0}}});
    let page = await openPage(context, url);
    assert.equal(await page.locator('#tabs .active').getAttribute('data-tab'), 'speed');
    assert.equal(await (await profile(page)).inputValue(), 'legacy profile');
    const wording = {indexedDB: /IndexedDB.*刷新/, sessionStorage: /Tab storage.*reloads/, memory: /Page memory.*reloaded/}[tier];
    await location(page, tier, wording);
    await page.screenshot({path: path.join(outputs, 'settings-cache-' + tier + '.png')});
    await page.locator('#settings-tab-profile').press(narrow ? 'ArrowRight' : 'ArrowDown');
    await page.locator('#protoDirectoryName').waitFor();
    await page.locator('#protoDirectoryFiles').evaluate(input => {
      const files = new DataTransfer();
      const file = new File(['syntax = "proto3"; message Settings {}'], 'settings.proto');
      Object.defineProperty(file, 'webkitRelativePath', {value: 'project/settings.proto'});
      files.items.add(file);
      input.files = files.files;
      input.dispatchEvent(new Event('change', {bubbles: true}));
    });
    await page.locator('#protoDirectoryStatus').waitFor();
    await page.locator('#settings-tab-sources').press(narrow ? 'ArrowLeft' : 'ArrowUp');
    await page.locator('#settingsLeaveDiscard').click();
    if (tier === 'indexedDB') {
      assert.equal((await settingsRecord(page, 'profile')).defaults.tooltipDelaySec, 0);
      const mascot = await settingsRecord(page, 'mascot');
      if (await page.locator('#settings-tab-mascot').count()) {
        assert.equal(mascot.width, 312);
        assert.equal(mascot.enabled, false);
        assert.equal(mascot.offsetX, 0);
      } else {
        assert.equal(mascot, undefined, 'Public builds must ignore legacy mascot preferences');
      }
    }
    await page.locator('#profileName').fill('discard me');
    await page.keyboard.press('Escape');
    await page.locator('#settingsLeaveDiscard').click();
    assert.equal(await (await profile(page)).inputValue(), 'legacy profile');
    await page.locator('#profileName').fill('saved ' + tier);
    await save(page);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('century-control-analysis-profile-v1')).name),
        'legacy profile');
    await page.reload();
    await unlock(page, 'page');
    assert.equal(await (await profile(page)).inputValue(), tier === 'memory' ? 'legacy profile' : 'saved ' + tier);
    await page.close();
    page = await openPage(context, url);
    assert.equal(await (await profile(page)).inputValue(), tier === 'indexedDB' ? 'saved ' + tier : 'legacy profile');
    if (tier === 'indexedDB') {
      await page.keyboard.press('Escape');
      await Promise.all([page.waitForEvent('load'), page.locator('#theme').evaluate(button => {
        button.click();
        window.location.reload();
      })]);
      await unlock(page, 'page');
      assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
      assert.equal((await settingsRecord(page, 'appearance')).theme, 'dark');
    }
    await startupDiagnostics(page, tier);
    console.log('PASS', tier, 'migration, discard, reload, close and reopen, startup diagnostics');
  } finally { await context.close(); }
}

async function recovery(browser) {
  const context = await browser.newContext({offline: true});
  try {
    const first = await openPage(context, rootUrl);
    await nameProfile(first, 'initial');
    const second = await openPage(context, rootUrl);
    await first.evaluate(({database, tabKey}) => {
      const put = IDBObjectStore.prototype.put, set = Storage.prototype.setItem;
      IDBObjectStore.prototype.put = function(...args) {
        if (this.transaction.db.name === database && window.denySettingsWrite) {
          throw new DOMException('Full', 'QuotaExceededError');
        }
        return put.apply(this, args);
      };
      Storage.prototype.setItem = function(key, value) {
        if (key === tabKey && window.denyTabWrite) throw new DOMException('Full', 'QuotaExceededError');
        return set.call(this, key, value);
      };
      window.denySettingsWrite = true;
    }, {database: settingsDatabase, tabKey: tabCacheKey});
    await nameProfile(first, 'tab edit');
    assert.equal((await settingsRecord(first, 'profile')).name, 'initial');
    assert.equal(await first.evaluate(key => JSON.parse(sessionStorage.getItem(key)).profile.value.name, tabCacheKey), 'tab edit');
    await profile(first);
    await location(first, 'sessionStorage', /标签页缓存/);
    await first.keyboard.press('Escape');
    await first.evaluate(() => { window.denyTabWrite = true; });
    await nameProfile(first, 'page-only edit');
    await profile(first);
    await location(first, 'memory', /页面内存/);
    assert.equal(await first.evaluate(key => JSON.parse(sessionStorage.getItem(key)).profile.value.name, tabCacheKey), 'tab edit');
    await first.keyboard.press('Escape');

    await profile(second);
    await second.locator('#settings-tab-advanced').click();
    await second.locator('#tooltipDelaySec').fill('0.3');
    await save(second);
    await nameProfile(second, 'other tab');
    await first.reload();
    await unlock(first, 'page');
    let stored = await settingsRecord(first, 'profile');
    assert.equal(stored.name, 'tab edit');
    assert.equal(stored.defaults.tooltipDelaySec, 0.3);
    assert.equal(await first.evaluate(key => sessionStorage.getItem(key), tabCacheKey), null);
    await profile(first);
    await location(first, 'indexedDB', /IndexedDB/);
    await first.keyboard.press('Escape');

    await first.evaluate(database => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(...args) {
        if (this.transaction.db.name === database && window.abortCacheTransaction) this.transaction.abort();
        return put.apply(this, args);
      };
      window.abortCacheTransaction = true;
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function(...args) {
        if (this === sessionStorage) throw new DOMException('Full', 'QuotaExceededError');
        return set.apply(this, args);
      };
    }, settingsDatabase);
    await nameProfile(first, 'memory edit');
    await profile(first);
    await location(first, 'memory', /页面内存/);
    await first.keyboard.press('Escape');
    await first.evaluate(() => { window.abortCacheTransaction = false; });
    await first.evaluate(() => { for (let i = 0; i < 3; ++i) document.querySelector('#theme').click(); });
    await chooseLanguage(first, 'en');
    await profile(first);
    await location(first, 'indexedDB', /IndexedDB.*reloads/);
    stored = await settingsRecord(first, 'profile');
    assert.equal(stored.name, 'memory edit');
    const appearance = await settingsRecord(first, 'appearance');
    assert.equal(appearance.theme, 'dark');
    assert.equal(appearance.locale, 'en');
    console.log('PASS write quota, abort, recovery on reload and save, two-tab merge, ordered appearance changes');
  } finally { await context.close(); }
}

async function interruptedCleanup(browser) {
  const context = await browser.newContext({offline: true});
  try {
    const first = await openPage(context, rootUrl);
    const second = await openPage(context, rootUrl);
    await first.evaluate(database => {
      const open = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function(name, ...args) {
        if (name === database && window.denyPrimary) throw new DOMException('Restricted', 'SecurityError');
        return open.call(this, name, ...args);
      };
      window.denyPrimary = true;
    }, settingsDatabase);
    await nameProfile(first, 'pending once');
    await first.evaluate(() => {
      window.denyPrimary = false;
      Object.defineProperty(window, 'sessionStorage', {get() { throw new DOMException('Restricted', 'SecurityError'); }});
    });
    await nameProfile(first, 'promoted');
    await nameProfile(second, 'newer primary');
    await first.reload();
    await unlock(first, 'page');
    assert.equal(await (await profile(first)).inputValue(), 'newer primary');
    console.log('PASS consumed tab edits are skipped after an interrupted tab-cache cleanup');
  } finally { await context.close(); }
}

const temp = await mkdtemp(path.join(tmpdir(), 'adpa-settings-cache-'));
const browser = await chromium.launch({channel: 'msedge', headless: true,
  env: {...process.env, XDG_CONFIG_HOME: temp, XDG_CACHE_HOME: temp}});
try {
  await mkdir(outputs, {recursive: true});
  for (const tier of ['indexedDB', 'sessionStorage', 'memory']) await lifecycle(browser, tier);
  await recovery(browser);
  await interruptedCleanup(browser);
  assert.deepEqual(problems, []);
  console.log('PASS offline Edge', browser.version());
} finally {
  await browser.close();
  await rm(temp, {recursive: true, force: true});
}
