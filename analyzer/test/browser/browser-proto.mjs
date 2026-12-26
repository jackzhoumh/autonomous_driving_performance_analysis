import { useReleaseSelectors } from './direct-entry.mjs';
useReleaseSelectors(import.meta.url);
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectDir as tool, releaseFilename } from '../../../build/paths.ts';
import { chromium } from 'playwright-core';
import { projectProtos, protoRecording } from '../../../testing/fixtures/proto-fixture.ts';
import { unlock } from './login.mjs';

const output = await fs.mkdtemp(path.join(os.tmpdir(), 'century-proto-browser-'));
let browser;

async function loadRecording(page, file) {
  await page.locator('#files').setInputFiles({
    name: file.name, mimeType: 'application/octet-stream', buffer: Buffer.from(await file.arrayBuffer()),
  });
  await page.waitForFunction(name => document.querySelector('#importStatus').hidden &&
    document.querySelector('#fileSummary').textContent.includes(name) &&
    !document.querySelector('#timelinePanel').hidden && document.querySelector('#cycleLoadStatus').dataset.state==='ready' &&
    document.querySelector('#trajectoryMode').textContent.includes('未知'), file.name);
}

async function openSettings(page, tab = 'sources') {
  await page.locator('#settings').click();
  await unlock(page, 'settings');
  await page.locator('#settings-tab-' + tab).click();
}

async function expectSchema(page, source, added) {
  await page.locator('#settings-tab-signals').click();
  await page.locator('#loadFields').click();
  await page.waitForFunction(expected => document.querySelector('#schemaOrigin').textContent.endsWith(expected), source);
  await page.waitForFunction(() => [...document.querySelector('#fieldTree').options].some(o => o.value === 'legacy_rate'));
  assert.equal(await page.locator('#fieldTree option[value="experimental.signal"]').count(), added ? 1 : 0);
}

async function apply(page) {
  await page.locator('#profileApply').click();
  await page.waitForFunction(() => !document.querySelector('#settingsDialog').open);
}

async function writeProject(directory, sources) {
  for (const [relative, content] of Object.entries(sources)) {
    const destination = path.join(directory, relative);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, content);
  }
}

try {
  const html = path.join(tool, releaseFilename);
  browser = await chromium.launch({ channel: 'msedge', headless: true,
    env: { ...process.env, XDG_CONFIG_HOME: output, XDG_CACHE_HOME: output } });
  const context = await browser.newContext({ offline: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: undefined }));
  await page.goto(pathToFileURL(html).href);
  await unlock(page, 'page');
  await loadRecording(page, await protoRecording('mcap'));
  await page.locator('#seqInput').fill('2');
  await page.locator('#jumpSeq').click();
  await page.waitForFunction(() => document.querySelector('#cycleMeta').textContent.includes('控制序号 2'));

  const project = path.join(output, 'selected-project');
  await writeProject(project, projectProtos);
  await fs.writeFile(path.join(project, 'ignore.txt'), 'not a protocol file');
  await openSettings(page);
  assert.match(await page.locator('#protoDirectoryName').innerText(), /未选择项目目录/);
  await expectSchema(page, '录包', false);
  await page.locator('#settings-tab-sources').click();
  await page.locator('#protoDirectoryFiles').setInputFiles(project);
  assert.equal(await page.locator('#protoDirectoryName').innerText(), 'selected-project');
  assert.match(await page.locator('#protoDirectoryStatus').innerText(), /当前页面有效/);
  await page.locator('#settings-tab-signals').click();
  await page.locator('#settingsLeaveSave').click();
  await page.locator('#settings-signals').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#seqInput').inputValue(), '2');
  assert.match(await page.locator('#fileSummary').innerText(), /5 个协议文件 · 1 个通道采用项目字段/);
  await openSettings(page);
  await expectSchema(page, '录包＋项目', true);
  await page.waitForFunction(() => document.querySelector('#schemaNotes').textContent.includes('renamed_rate #2'));
  const replacement = path.join(output, 'replacement-project');
  await writeProject(replacement, Object.fromEntries(Object.entries(projectProtos).map(([file, content]) =>
    [file, content.replace('optional double default_only', 'optional double replacement_default')])));
  await page.locator('#settings-tab-sources').click();
  await page.locator('#protoDirectoryFiles').setInputFiles(replacement);
  await page.locator('#settings-tab-signals').click();
  await page.locator('#settingsLeaveDiscard').click();
  await page.locator('#settings-tab-sources').click();
  assert.equal(await page.locator('#protoDirectoryName').innerText(), 'selected-project');
  await page.locator('#protoDirectoryFiles').setInputFiles(replacement);
  await apply(page);
  assert.equal(await page.locator('#seqInput').inputValue(), '2');
  await openSettings(page);
  await expectSchema(page, '录包＋项目', true);
  assert.equal(await page.locator('#fieldTree option[value="experimental.default_only"]').count(), 0);
  assert.equal(await page.locator('#fieldTree option[value="experimental.replacement_default"]').count(), 1);
  await page.locator('#settings-tab-sources').click();
  await page.locator('#clearProtoDirectory').click();
  await apply(page);
  assert.equal(await page.locator('#seqInput').inputValue(), '2');
  assert.doesNotMatch(await page.locator('#fileSummary').innerText(), /项目 Proto/);
  await openSettings(page);
  await expectSchema(page, '录包', false);
  await page.keyboard.press('Escape');
  // A fallback picker selection remains available for new recordings in the same page.
  await openSettings(page);
  await page.locator('#protoDirectoryFiles').setInputFiles(project);
  await apply(page);
  await loadRecording(page, await protoRecording('record'));
  await openSettings(page);
  await expectSchema(page, '录包＋项目', true);
  await page.keyboard.press('Escape');
  await page.reload();
  await unlock(page, 'page');
  await openSettings(page);
  assert.match(await page.locator('#protoDirectoryName').innerText(), /未选择项目目录/);
  assert.deepEqual(errors, []);
  await context.close();

  // Use the Chromium-managed filesystem for a real serializable handle and IndexedDB.
  // The picker and permission decisions are supplied by the test to avoid native dialogs.
  const persisted = await browser.newContext();
  const native = await persisted.newPage();
  const appUrl = new URL(releaseFilename, 'http://127.0.0.1:39211/').href;
  await native.route(appUrl, route => route.fulfill({ path: html, contentType: 'text/html' }));
  native.on('pageerror', error => errors.push(error.message));
  await native.addInitScript(() => {
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('remembered-project');
    FileSystemHandle.prototype.queryPermission = async () => sessionStorage.getItem('test-folder-grant') ?? 'granted';
    FileSystemHandle.prototype.requestPermission = async () => {
      sessionStorage.setItem('test-folder-grant', 'granted');
      return 'granted';
    };
    const RealWorker = Worker;
    window.profileCommits = 0;
    window.Worker = class extends RealWorker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', event => {
          if (window.cancelProtoRefresh && event.data.message?.key === '正在扫描项目 Proto 目录…') {
            window.cancelProtoRefresh = false;
            document.querySelector('#profileCancel').click();
          }
        });
      }
      postMessage(request, ...rest) {
        if (request.kind === 'commitConfiguration') window.profileCommits++;
        if (request.kind === 'configure' && window.failNextProfile) {
          window.failNextProfile = false;
          queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', {
            data: { id: request.id, kind: 'error', message: { key: 'test read error', args: [] } },
          })));
          return;
        }
        return super.postMessage(request, ...rest);
      }
    };
  });
  await native.goto(appUrl);
  await unlock(native, 'page');
  await native.evaluate(async sources => {
    const root = await navigator.storage.getDirectory();
    const project = await root.getDirectoryHandle('remembered-project', { create: true });
    for (const [relative, content] of Object.entries(sources)) {
      const parts = relative.split('/'), name = parts.pop();
      let directory = project;
      for (const part of parts) directory = await directory.getDirectoryHandle(part, { create: true });
      const file = await directory.getFileHandle(name, { create: true });
      const writer = await file.createWritable();
      await writer.write(content);
      await writer.close();
    }
  }, projectProtos);
  await openSettings(native);
  await native.locator('#chooseProtoDirectory').click();
  await native.waitForFunction(() => document.querySelector('#protoDirectoryName').textContent === 'remembered-project');
  await apply(native);
  await native.reload();
  await unlock(native, 'page');
  await openSettings(native);
  await native.waitForFunction(() => document.querySelector('#protoDirectoryName').textContent === 'remembered-project');
  await native.locator('#clearProtoDirectory').click();
  await native.locator('#chooseProtoDirectory').click();
  await native.waitForFunction(() => document.querySelector('#protoDirectoryName').textContent === 'remembered-project');
  await native.keyboard.press('Escape');
  await native.locator('#settingsDialog').waitFor({ state: 'hidden' });
  await loadRecording(native, await protoRecording('mcap'));
  await openSettings(native);
  await expectSchema(native, '录包＋项目', true);

  // Cancellation leaves the previous selection and decoded data in place.
  await native.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const project = await root.getDirectoryHandle('remembered-project');
    const more = await project.getDirectoryHandle('slow-scan', { create: true });
    for (let i = 0; i < 192; i++) await more.getFileHandle('unused-' + i + '.proto', { create: true });
  });
  const commits = await native.evaluate(() => { window.cancelProtoRefresh = true; return window.profileCommits; });
  await native.locator('#bindingMeaning').fill('pending scan');
  await native.locator('#settings-tab-sources').click();
  await native.locator('#settingsLeaveSave').click();
  await native.waitForFunction(() => !document.querySelector('#settingsDialog').open || document.querySelector('#settingsError').textContent);
  assert.match(await native.locator('#settingsError').textContent(), /已取消/,
    JSON.stringify(await native.evaluate(() => ({
      stillWaiting: window.cancelProtoRefresh, dialogOpen: document.querySelector('#settingsDialog').open,
      error: document.querySelector('#settingsError').textContent, pageError: document.querySelector('#error').textContent,
    }))));
  assert(await native.locator('#settingsDialog').isVisible());
  assert(await native.locator('#settings-signals').isVisible());
  assert.equal(await native.locator('#bindingMeaning').inputValue(), 'pending scan');
  await native.evaluate(() => { window.failNextProfile = true; });
  await native.locator('#settings-tab-sources').click();
  await native.locator('#settingsLeaveSave').click();
  await native.waitForFunction(() => document.querySelector('#settingsError').textContent === 'test read error');
  assert(await native.locator('#settings-signals').isVisible());
  assert.equal(await native.locator('#bindingMeaning').inputValue(), 'pending scan');
  assert.equal(await native.evaluate(() => window.profileCommits), commits);
  await native.locator('#settings-tab-sources').click();
  await native.locator('#settingsLeaveSave').click();
  await native.locator('#settings-sources').waitFor();
  assert.equal(await native.evaluate(() => window.profileCommits), commits + 1);
  await expectSchema(native, '录包＋项目', true);
  await native.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const project = await root.getDirectoryHandle('remembered-project');
    await project.removeEntry('slow-scan', { recursive: true });
  });
  await native.keyboard.press('Escape');

  // Reload after a browser permission change, use embedded schemas, then reauthorize.
  await native.evaluate(() => sessionStorage.setItem('test-folder-grant', 'prompt'));
  await native.reload();
  await loadRecording(native, await protoRecording('mcap'));
  assert.match(await native.locator('#fileSummary').innerText(), /0 个通道采用项目字段/);
  await openSettings(native);
  await native.locator('#authorizeProtoDirectory').click();
  await apply(native);
  await openSettings(native);
  await expectSchema(native, '录包＋项目', true);

  // A fresh scan sees files changed on disk under the same granted directory.
  await native.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const project = await root.getDirectoryHandle('remembered-project');
    const modules = await project.getDirectoryHandle('modules');
    const common = await (await modules.getDirectoryHandle('common')).getDirectoryHandle('proto');
    const file = await common.getFileHandle('common.proto');
    const original = await (await file.getFile()).text();
    const writer = await file.createWritable();
    await writer.write(original.replace('optional double default_only', 'optional double renamed_default'));
    await writer.close();
  });
  await apply(native);
  await openSettings(native);
  await expectSchema(native, '录包＋项目', true);
  assert.equal(await native.locator('#fieldTree option[value="experimental.renamed_default"]').count(), 1);
  assert.equal(await native.locator('#fieldTree option[value="experimental.default_only"]').count(), 0);

  await native.locator('#settings-tab-sources').click();
  await native.locator('#clearProtoDirectory').click();
  await apply(native);
  await native.reload();
  await openSettings(native);
  assert.match(await native.locator('#protoDirectoryName').innerText(), /未选择项目目录/);
  assert.deepEqual(errors, []);
  console.log('Project Proto: offline directory selection, source disclosure, refresh, cancel, remember, reauthorize, re-read and clear passed.');
} finally {
  await browser?.close();
  await fs.rm(output, { recursive: true, force: true });
}
