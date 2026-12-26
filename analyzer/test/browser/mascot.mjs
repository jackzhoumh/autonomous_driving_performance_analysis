import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { chromium } from 'playwright-core';
import {projectDir, releaseFilename} from '../../../build/paths.ts';
import {readBuiltRelease} from '../../../build/release-files.ts';
import { sealProfileFile } from '../../common/profile-file.ts';
import { DEFAULT_PROFILE } from '../../common/profile.ts';
import {MAX_AGE} from '../../../components/security/format.ts';
import { chooseLanguage } from './choose-option.mjs';
import { unlock } from './login.mjs';
import {settingsRecord} from './settings-record.mjs';
import {verifyMascotDirectory} from './mascot-directory.mjs';
import {verifyMascotDrop} from './mascot-drop.mjs';
import {verifyCanvasControls} from './mascot-canvas.mjs';
import {verifyMascotRotation} from './mascot-rotation.mjs';

const {primary: localHTML, alternate: namedHTML, release} = await readBuiltRelease();
assert(release.mascot?.importOnly, 'Run npm run build:local-mascot before testing the dist files');
const SAMPLES_ROOT = process.env.MASCOT_TEST_RESOURCES || path.join(projectDir, 'third_party/live2d-cubism-web-samples/src/Samples/Resources');
const SHOTS = path.join(projectDir, 'output/playwright');
const EVIDENCE = path.join(projectDir, 'artifacts/mascot-validation');

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8');
    const payload = entry.compress ? deflateRawSync(entry.data) : entry.data;
    const method = entry.compress ? 8 : 0;

    const lfh = Buffer.alloc(30 + nameBytes.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(entry.data.length, 22);
    lfh.writeUInt16LE(nameBytes.length, 26);
    nameBytes.copy(lfh, 30);

    const cdh = Buffer.alloc(46 + nameBytes.length);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(entry.declaredSize ?? entry.data.length, 24);
    cdh.writeUInt16LE(nameBytes.length, 28);
    cdh.writeUInt32LE(offset, 42);
    nameBytes.copy(cdh, 46);

    localParts.push(lfh, payload);
    centralParts.push(cdh);
    offset += lfh.length + payload.length;
  }
  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

async function readDirEntries(dir, prefix = '') {
  const out = [];
  for (const item of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    const rel = prefix ? `${prefix}/${item.name}` : item.name;
    if (item.isDirectory()) out.push(...(await readDirEntries(full, rel)));
    else if (item.isFile()) out.push({ name: rel, data: await fs.readFile(full), compress: true });
  }
  return out;
}

const markEntries = await readDirEntries(path.join(SAMPLES_ROOT, 'Mark'), 'Mark');
const markIdleZip = buildZip(markEntries);
const markNoIdleZip = buildZip(
  markEntries.map(entry => {
    if (!entry.name.endsWith('.model3.json')) return entry;
    const doc = JSON.parse(entry.data.toString('utf8'));
    delete doc.FileReferences.Motions.Idle;
    return { ...entry, data: Buffer.from(JSON.stringify(doc), 'utf8') };
  }),
);
const cubism2Zip = buildZip([
  { name: 'pio/index.json', data: Buffer.from(JSON.stringify({ model: 'pio.moc', textures: ['t.png'] })) },
  { name: 'pio/pio.moc', data: Buffer.from('moc\x02legacy') },
]);

const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'adpa-mascot-browser-'));
const browser = await chromium.launch({
  ...(process.env.MASCOT_TEST_BROWSER ? {executablePath: process.env.MASCOT_TEST_BROWSER} : {channel: 'msedge'}),
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  env: { ...process.env, XDG_CONFIG_HOME: temp, XDG_CACHE_HOME: temp },
});

const summary = [];

async function verifyImportLimits(page, locale) {
  const panel = page.locator('#settings-mascot');
  const input = page.locator('#mascotImportZipInput');
  const cards = panel.locator('[data-model-origin="imported"]');
  const existing = await cards.count();
  const limit = 128 * 1024 * 1024;
  const zh = locale === 'zh-CN';
  for (const [sizes, title, amount, cap] of [
    [[limit + 1], zh ? 'ZIP 条目超过单项解压上限' : 'ZIP entry exceeds the per-file extraction limit', 134217729, 128],
    [[limit, limit, limit, limit, 1], zh ? 'ZIP 条目累计超过总解压上限' : 'ZIP entries exceed the total extraction limit', 536870913, 512],
  ]) {
    const entries = sizes.map((declaredSize, i) => ({
      name: `model/${'texture'.repeat(12)}_${i}.png`, data: Buffer.alloc(0), compress: true, declaredSize,
    }));
    await input.setInputFiles({name: 'limits.zip', mimeType: 'application/zip', buffer: buildZip(entries)});
    const alert = panel.getByRole('alert').filter({hasText: entries.at(-1).name});
    const text = await alert.innerText();
    assert(text.startsWith(title), text);
    assert(text.includes(`${amount} B`) && text.includes(`${cap} MiB`), text);
    assert(await alert.evaluate(node => node.scrollWidth <= node.clientWidth));
    assert.equal(await cards.count(), existing);
    assert(await page.locator('#mascotImportZipBtn').isEnabled());
  }
}

async function verifySessionModel() {
  const context = await browser.newContext({offline: true, viewport: {width: 1440, height: 960}});
  try {
    await context.addInitScript(() => Object.defineProperty(window, 'indexedDB', {
      get() { throw new DOMException('Storage restricted', 'SecurityError'); },
    }));
    const page = await context.newPage();
    await page.goto(pathToFileURL(localHTML).href);
    await unlock(page, 'page');
    await page.locator('#settings').click();
    await unlock(page, 'settings');
    await page.locator('#settings-tab-mascot').click();
    const zipInput = page.locator('#mascotImportZipInput');
    // Send two drops and the normal change event in the same turn.
    await zipInput.evaluate(input => input.addEventListener('change', () => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(input.files[0]);
      for (let i = 0; i < 2; i++) {
        input.dispatchEvent(new DragEvent('drop', {bubbles: true, cancelable: true, dataTransfer}));
      }
    }, {once: true}));
    await zipInput.setInputFiles({name: 'Mark.zip', mimeType: 'application/zip', buffer: markIdleZip});
    const card = page.locator('#mascotImportedGrid [data-model-origin="imported"]').first();
    await card.waitFor();
    const id = await card.getAttribute('data-model-id');
    await card.getByRole('button', {name: '已选用'}).waitFor();
    assert.equal(await page.locator('#mascotImportedGrid [data-model-origin="imported"]').count(), 1);
    await page.locator('#mascotEnabledSwitch').click();
    await page.locator('#profileApply').click();
    await page.waitForFunction(model => {
      const stage = document.querySelector('#mascotStage');
      return stage?.dataset.mascotModel === model && stage.dataset.mascotState === 'running';
    }, id);
    summary.push({mode: 'session-memory', imported: 'Mark', selectedIdMatchesStage: true});
  } finally { await context.close(); }
}

async function verifyLibraryExpiry(html, password) {
  const context = await browser.newContext({offline: true, viewport: {width: 1440, height: 960}});
  try {
    const page = await context.newPage();
    await page.addInitScript(epoch => { window.libraryClock = epoch; Date.now = () => window.libraryClock; }, Date.now());
    await page.goto(pathToFileURL(html).href);
    await unlock(page, 'page');
    await page.locator('#settings').click();
    await unlock(page, 'settings', password);
    await page.locator('#settings-tab-mascot').click();
    await page.locator('#mascotImportZipBtn').waitFor();
    const input = page.locator('#mascotImportZipInput');
    const zip = {name: 'library-check.zip', mimeType: 'application/zip', buffer: markIdleZip};
    const counts = () => page.evaluate(async () => {
      const db = await new Promise((ok, fail) => {
        const open = indexedDB.open('adpa-mascot-models-v1');
        open.onsuccess = () => ok(open.result); open.onerror = () => fail(open.error);
      });
      try {
        const tx = db.transaction(['models', 'blobs']);
        return await Promise.all(['models', 'blobs'].map(table => new Promise((ok, fail) => {
          const r = tx.objectStore(table).count();
          r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error);
        })));
      } finally { db.close(); }
    });
    // Pause a normal file read at the boundary where a grant can expire.
    await page.evaluate(() => {
      const slice = File.prototype.slice;
      File.prototype.slice = function(...args) {
        const part = slice.apply(this, args);
        if (this.name === 'library-check.zip') {
          File.prototype.slice = slice;
          const read = part.arrayBuffer.bind(part);
          part.arrayBuffer = async () => {
            await new Promise(done => { window.finishModelRead = done; });
            return read();
          };
        }
        return part;
      };
    });
    await page.locator('#settingsTitle').drop({files: [zip]});
    await page.waitForFunction(() => typeof window.finishModelRead === 'function');
    await page.evaluate(age => {
      window.libraryClock += age; window.dispatchEvent(new Event('pageshow')); window.finishModelRead();
    }, MAX_AGE);
    await page.locator('#accessDialog[open][data-scope="settings"]').waitFor();
    await unlock(page, 'settings', password);
    assert.deepEqual(await counts(), [0, 0]);

    // Expire the grant after a real IndexedDB write, before its transaction commits.
    await page.evaluate(age => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(...args) {
        const r = put.apply(this, args);
        if (this.name === 'models' && this.transaction.db.name === 'adpa-mascot-models-v1') {
          IDBObjectStore.prototype.put = put;
          this.transaction.addEventListener('abort', () => { window.modelWriteAborted = true; });
          r.addEventListener('success', () => {
            window.libraryClock += age; window.dispatchEvent(new Event('pageshow'));
          });
        }
        return r;
      };
    }, MAX_AGE);
    await input.setInputFiles(zip);
    await page.waitForFunction(() => window.modelWriteAborted);
    await page.locator('#accessDialog[open][data-scope="settings"]').waitFor();
    assert.deepEqual(await counts(), [0, 0]);
    await unlock(page, 'settings', password);
    await input.setInputFiles(zip);
    await page.locator('#mascotImportedGrid [data-model-origin="imported"]').waitFor();
    const [models, blobs] = await counts();
    assert.equal(models, 1);
    assert(blobs > 0);
    await page.locator('#mascotImportedGrid').getByRole('button', {name: '详情'}).click();
    await page.locator('[data-preview-state="idle"] img').waitFor();
    await page.getByRole('button', {name: '开始预览'}).click();
    await page.locator('[data-preview-state="playing"] canvas').waitFor();
    await page.evaluate(age => {
      window.libraryClock += age;
      window.dispatchEvent(new Event('pageshow'));
    }, MAX_AGE);
    await page.locator('#accessDialog[open][data-scope="settings"]').waitFor();
    await page.locator('[data-preview-state] canvas').waitFor({state: 'detached'});
    await page.locator('[data-preview-state] img').waitFor({state: 'detached'});
    await unlock(page, 'settings', password);
    await page.locator('[data-preview-state="idle"] img').waitFor();
    // Expiry must also revoke the static image when no animation is running.
    await page.evaluate(age => {
      window.libraryClock += age;
      window.dispatchEvent(new Event('pageshow'));
    }, MAX_AGE);
    await page.locator('#accessDialog[open][data-scope="settings"]').waitFor();
    await page.locator('[data-preview-state] img').waitFor({state: 'detached'});
    summary.push({mode: 'protected-library', parseCancelled: true, transactionAborted: true,
      retryModels: models, retryBlobs: blobs, previewReleased: true, stillReleased: true});
  } finally { await context.close(); }
}
try {
  await Promise.all([fs.mkdir(SHOTS, { recursive: true }), fs.mkdir(EVIDENCE, { recursive: true })]);
  summary.push(await verifyMascotRotation(browser, localHTML, SHOTS, markIdleZip, markNoIdleZip));
  summary.push(await verifyCanvasControls(browser, localHTML, SAMPLES_ROOT, SHOTS, false, markIdleZip));
  summary.push(await verifyCanvasControls(browser, namedHTML, SAMPLES_ROOT, SHOTS, true, markIdleZip));
  for (const narrow of [false, true]) {
    summary.push(await verifyMascotDrop(browser, narrow ? namedHTML : localHTML, markIdleZip, markNoIdleZip, SHOTS, narrow));
  }
  summary.push(await verifyMascotDirectory(browser, localHTML, markIdleZip, markNoIdleZip));

  // Exercise both layouts on the isolated, user-provided SDK build.
  for (const [entry, locale, width, height, fullMatrix] of [
    [localHTML, 'zh-CN', 1440, 1000, true],
    [namedHTML, 'en', 390, 844, false],
  ]) {
    const context = await browser.newContext({ viewport: { width, height }, offline: true, hasTouch: width < 600 });
    try {
      const page = await context.newPage();
      const errors = [];
      const network = [];
      page.on('pageerror', err => errors.push(err.message));
      context.on('request', req => {
        if (/^https?:/.test(req.url())) network.push(req.url());
      });

      const targetUrl = pathToFileURL(entry).href;
      await page.goto(targetUrl);
      await unlock(page, 'page');
      if (locale === 'en') {
        await chooseLanguage(page, 'en');
        await page.locator('#theme').click();
      }

      // A. Cold start: disabled by default, zero panel/runtime loaded, zero WebGL canvas
      const stage = page.locator('#mascotStage');
      assert.equal(await stage.isHidden(), true);
      assert.equal(await stage.getAttribute('data-mascot-panel-loaded'), 'false');
      assert.equal(await stage.getAttribute('data-mascot-runtime-loaded'), 'false');
      assert.equal(await stage.getAttribute('data-mascot-enabled'), 'false');
      assert.equal(await stage.locator('canvas').count(), 0);

      // B. Stage 1 lazy load: open Settings -> Mascot while OFF
      await page.locator('#settings').click();
      await unlock(page, 'settings');
      await page.locator('#settings-tab-mascot').click();
      await page.locator('#mascotEnabledSwitch').waitFor();
      assert(await page.locator('#mascotEnabledSwitch').isDisabled());

      assert.equal(await stage.getAttribute('data-mascot-panel-loaded'), 'true');
      assert.equal(await stage.getAttribute('data-mascot-runtime-loaded'), 'false');
      assert.equal(await stage.locator('canvas').count(), 0);
      assert.equal(await page.locator('#mascotBuiltinGrid [data-model-origin="builtin"]').count(), 0);

      // Check zero horizontal overflow on narrow mobile viewport inside Mascot settings
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const zone = page.locator('.mascot-import-zone');
      assert.match(await zone.innerText(), /2048.*128 MiB.*512 MiB.*512 MiB/s);
      await page.locator('#mascotImportFolderBtn').focus();
      await page.keyboard.press('Tab');
      const tip = page.getByRole('tooltip');
      await tip.filter({hasText: '128 MiB'}).waitFor();
      assert.match(await tip.innerText(), /2048.*128 MiB.*512 MiB/s);
      await page.keyboard.press('Shift+Tab');
      await tip.filter({hasText: fullMatrix ? '每批合计' : 'Each batch'}).waitFor();
      assert.match(await tip.innerText(), /512 MiB/);
      await page.keyboard.press('Escape');
      await verifyImportLimits(page, locale);
      await page.locator('[data-guide-open="settings"]').click();
      const manual = page.locator('[data-guide-reading]');
      await manual.waitFor();
      assert.match(await manual.innerText(), /2048.*128 MiB.*512 MiB.*512 MiB/s);
      await page.keyboard.press('Escape');
      await manual.waitFor({state:'hidden'});

      if (fullMatrix) {
        // Screenshot mascot settings panel in OFF state
        await page.screenshot({ path: path.join(SHOTS, 'mascot-settings-1440.png') });

        // Reject Cubism 2 cleanly
        await page.locator('#mascotImportZipInput').setInputFiles({
          name: 'pio-cubism2.zip',
          mimeType: 'application/zip',
          buffer: cubism2Zip,
        });
        await page.locator('#settings-mascot [role="alert"]').filter({ hasText: /Cubism 2/ }).waitFor({ state: 'visible' });
        assert.equal(await page.locator('#mascotImportedGrid [data-model-origin="imported"]').count(), 0);

        // Import Mark with Idle motion & Mark without Idle motion while mascot is OFF
        const collection = path.join(temp, 'models');
        await fs.cp(path.join(SAMPLES_ROOT, 'Mark'), path.join(collection, 'Mark'), {recursive: true});
        await fs.writeFile(path.join(collection, 'copy.ZIP'), markIdleZip);
        await fs.writeFile(path.join(collection, 'Mark', 'skip.zip'), markNoIdleZip);
        await fs.writeFile(path.join(collection, 'broken.zip'), 'invalid');
        await page.evaluate(() => Object.defineProperty(window, 'showDirectoryPicker', {value: undefined}));
        const [picker] = await Promise.all([
          page.waitForEvent('filechooser'), page.locator('#mascotImportFolderBtn').click(),
        ]);
        await picker.setFiles(collection);
        await page.locator('#mascotImportedGrid [data-model-origin="imported"]').first().waitFor({ state: 'visible' });
        const report = page.locator('[data-mascot-directory]');
        assert.match(await report.textContent(), /新增 1.*重复 1.*跳过 1.*失败 1/s);
        assert.match(await report.textContent(), /无法自动读取/);
        await page.locator('#mascotImportZipInput').setInputFiles({
          name: 'mark-no-idle.zip',
          mimeType: 'application/zip',
          buffer: markNoIdleZip,
        });
        await page.waitForFunction(
          () => document.querySelectorAll('#mascotImportedGrid [data-model-origin="imported"]').length === 2,
        );
        // Selection measures the native canvas using Cubism without starting WebGL.
        await page.locator('.mascot-size-controls[aria-busy="false"]').waitFor();
        assert.equal(await stage.getAttribute('data-mascot-runtime-loaded'), 'true');
        assert.equal(await stage.locator('canvas').count(), 0);

        // Rename the second imported model ("Mark-NoIdle" -> "Mark Fallback")
        const noIdleCard = page
          .locator('#mascotImportedGrid [data-model-origin="imported"]')
          .filter({ hasText: /无（自动回退呼吸与眨眼）/ });
        await noIdleCard.getByRole('button', { name: '重命名' }).click();
        await noIdleCard.getByRole('textbox').fill('Mark Fallback');
        await noIdleCard.getByRole('button', { name: '保存' }).click();
        await page.locator('#mascotImportedGrid').getByText('Mark Fallback', { exact: true }).waitFor();

        await noIdleCard.getByRole('button', {name: '详情'}).click();
      } else {
        // The mobile browser may cancel webkitdirectory. Exercise its ZIP entry.
        await page.locator('#mascotImportZipInput').setInputFiles({
          name: 'mark-idle.zip', mimeType: 'application/zip', buffer: markIdleZip,
        });
        await page.locator('#mascotImportedGrid [data-model-origin="imported"]').first().waitFor();
      }

      // Closing settings without enabling must leave the stage empty.
      await page.locator('.mascot-size-controls[aria-busy="false"]').waitFor();
      await page.locator('#profileCancel').click();
      await page.locator('#settingsLeaveDiscard').click();
      await page.locator('#settingsDialog').waitFor({ state: 'hidden' });
      assert.equal(await stage.getAttribute('data-mascot-runtime-loaded'), 'true');
      assert.equal(await stage.locator('canvas').count(), 0);

      // C. Stage 2 lazy load: enable mascot ON & verify WebGL rendering
      await page.locator('#settings').click();
      await unlock(page, 'settings');
      await page.locator('#settings-tab-mascot').click();
      const selected = fullMatrix ? page.locator('#mascotImportedGrid [data-model-origin="imported"]').filter({hasText: 'Mark Fallback'}) :
        page.locator('#mascotImportedGrid [data-model-origin="imported"]').first();
      await selected.waitFor();
      const selectedId = await selected.getAttribute('data-model-id');
      await selected.getByRole('button', {name: /设为当前角色|Set as current|Use this|Select/i}).click();
      await page.locator('#mascotEnabledSwitch').click();
      await page.locator('#profileApply').click();
      await page.locator('#settingsDialog').waitFor({ state: 'hidden' });

      await page.waitForFunction(
        () => {
          const el = document.getElementById('mascotStage');
          return el && !el.hidden && el.dataset.mascotState === 'running' && Number(el.dataset.mascotFrames) >= 2;
        },
        undefined,
        { timeout: 30000 },
      );
      assert.equal(await stage.getAttribute('data-mascot-runtime-loaded'), 'true');
      assert.equal(await stage.getAttribute('data-mascot-webgl'), 'true');
      assert.equal(await stage.getAttribute('data-mascot-model'), selectedId);
      assert.equal(await stage.getAttribute('data-mascot-strategy'), fullMatrix ? 'motion-fallback' : 'motion-first');
      assert.equal(await stage.locator('canvas').count(), 1);
      assert.equal(await stage.getAttribute('data-mascot-right'), '16');
      assert.equal(await stage.getAttribute('data-mascot-bottom'), '16');

      if (fullMatrix) {
        await page.screenshot({ path: path.join(SHOTS, 'mascot-imported-1440.png') });
        const stageShot = await stage.screenshot();
        assert(stageShot.byteLength > 2000, 'Rendered Live2D WebGL canvas screenshot must be non-trivial');
      } else {
        await page.screenshot({ path: path.join(SHOTS, 'mascot-mobile-dark-390.png') });
      }

      // D. Single shared canvas instance across ALL analysis tabs
      await page.evaluate(() => {
        window.__adpaMascotCanvas = document.querySelector('#mascotStage canvas');
      });
      for (const tab of await page.locator('#tabs [data-tab]').all()) {
        await tab.click();
        const sameCanvas = await page.evaluate(
          () => document.querySelector('#mascotStage canvas') === window.__adpaMascotCanvas,
        );
        assert.equal(sameCanvas, true, 'All analysis tabs must share the exact same mascot canvas');
      }
      await page.locator('#tabs [data-tab="trajectory"]').click();

      // E. Drag mascot & verify persisted position across reload
      const boxBefore = await stage.boundingBox();
      assert(boxBefore);
      const startX = boxBefore.x + boxBefore.width / 2;
      const startY = boxBefore.y + boxBefore.height / 2;
      const moveX = width < 600 ? -40 : -140;
      const moveY = width < 600 ? -60 : -90;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(startX + moveX, startY + moveY, { steps: 8 });
      await page.mouse.up();

      const draggedRight = Number(await stage.getAttribute('data-mascot-right'));
      const draggedBottom = Number(await stage.getAttribute('data-mascot-bottom'));
      assert(draggedRight > 16, `Expected dragged right > 16, got ${draggedRight}`);
      assert(draggedBottom > 16, `Expected dragged bottom > 16, got ${draggedBottom}`);

      // Reload & verify persisted position
      await page.reload();
      await unlock(page, 'page');
      await page.waitForFunction(
        () => {
          const el = document.getElementById('mascotStage');
          return el && !el.hidden && el.dataset.mascotState === 'running' && Number(el.dataset.mascotFrames) >= 2;
        },
        undefined,
        { timeout: 30000 },
      );
      assert.equal(Number(await stage.getAttribute('data-mascot-right')), draggedRight);
      assert.equal(Number(await stage.getAttribute('data-mascot-bottom')), draggedBottom);

      // After reload the renderer creates the shared store before the settings panel.
      await page.locator('#settings').click();
      await unlock(page, 'settings');
      await page.locator('#settings-tab-mascot').click();
      await page.locator('#mascotImportedGrid [data-model-origin="imported"]').first().waitFor();
      await verifyImportLimits(page, locale);
      await page.locator('#profileCancel').click();
      await page.locator('#settingsDialog').waitFor({state: 'hidden'});

      const testedBuiltins = [];
      let importedMotionStrategy = null;
      let importedFallbackStrategy = null;

      if (fullMatrix) {
        // G. Imported model with native Idle motion -> strategy = motion-first & activeMotions >= 1
        await page.locator('#settings').click();
        await unlock(page, 'settings');
        await page.locator('#settings-tab-mascot').click();
        const idleCard = page
          .locator('#mascotImportedGrid [data-model-origin="imported"]')
          .filter({ hasText: /待机动作：Idle/ });
        await idleCard.getByRole('button', { name: '设为当前角色' }).click();
        await page.locator('#profileApply').click();
        await page.locator('#settingsDialog').waitFor({ state: 'hidden' });
        await page.waitForFunction(
          () => {
            const el = document.getElementById('mascotStage');
            return (
              el &&
              el.dataset.mascotState === 'running' &&
              el.dataset.mascotStrategy === 'motion-first' &&
              el.dataset.mascotIdleGroup === 'Idle' &&
              Number(el.dataset.mascotActiveMotions) >= 1
            );
          },
          undefined,
          { timeout: 30000 },
        );
        importedMotionStrategy = await stage.getAttribute('data-mascot-strategy');

        // H. Imported model without Idle motion -> strategy = motion-fallback
        await page.locator('#settings').click();
        await unlock(page, 'settings');
        await page.locator('#settings-tab-mascot').click();
        const fallbackCard = page
          .locator('#mascotImportedGrid [data-model-origin="imported"]')
          .filter({ hasText: 'Mark Fallback' });
        await fallbackCard.getByRole('button', { name: '设为当前角色' }).click();
        await page.locator('#profileApply').click();
        await page.locator('#settingsDialog').waitFor({ state: 'hidden' });
        await page.waitForFunction(
          () => {
            const el = document.getElementById('mascotStage');
            return el && el.dataset.mascotState === 'running' && el.dataset.mascotStrategy === 'motion-fallback';
          },
          undefined,
          { timeout: 30000 },
        );
        importedFallbackStrategy = await stage.getAttribute('data-mascot-strategy');
      }

      // I. Background visibility pause & resume
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForFunction(() => document.getElementById('mascotStage')?.dataset.mascotState === 'paused');
      const framesWhenPaused = Number(await stage.getAttribute('data-mascot-frames'));
      await page.waitForTimeout(300);
      assert.equal(Number(await stage.getAttribute('data-mascot-frames')), framesWhenPaused);

      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForFunction(
        prev => {
          const el = document.getElementById('mascotStage');
          return el && el.dataset.mascotState === 'running' && Number(el.dataset.mascotFrames) > prev;
        },
        framesWhenPaused,
        { timeout: 10000 },
      );

      // J. Disable toggle -> full WebGL disposal & canvas removal
      await page.locator('#settings').click();
      await unlock(page, 'settings');
      await page.locator('#settings-tab-mascot').click();
      await page.locator('#mascotEnabledSwitch').click();
      await page.locator('#profileApply').click();
      await page.locator('#settingsDialog').waitFor({ state: 'hidden' });

      assert.equal(await stage.isHidden(), true);
      assert.equal(await stage.locator('canvas').count(), 0);
      assert.equal(await stage.getAttribute('data-mascot-webgl'), 'false');
      assert.equal(await stage.getAttribute('data-mascot-enabled'), 'false');

      // Clean up imported test models when present
      if (fullMatrix) {
        await page.locator('#settings').click();
        await unlock(page, 'settings');
        await page.locator('#settings-tab-mascot').click();
        await page.locator('#mascotClearImportedBtn').click();
        await page.getByRole('button', { name: '清空', exact: true }).click();
        await page.waitForFunction(
          () => document.querySelectorAll('#mascotImportedGrid [data-model-origin="imported"]').length === 0,
        );
        assert(await page.locator('#mascotEnabledSwitch').isDisabled());
        await page.locator('#profileCancel').click();
      }

      assert.deepEqual(errors, []);
      assert.deepEqual(network, []);
      summary.push({
        mode: 'with-mascot',
        file: path.relative(projectDir, entry),
        locale,
        viewport: `${width}x${height}`,
        testedBuiltins,
        importedMotionStrategy,
        importedFallbackStrategy,
        draggedPosition: { right: draggedRight, bottom: draggedBottom },
        pageErrors: errors.length,
        externalRequests: network.length,
      });
      console.log(`PASS mascot [with-mascot] ${locale} ${width}x${height} (${testedBuiltins.length} built-ins checked)`);
    } finally {
      await context.close();
    }
  }

  await verifySessionModel();
  if (process.env.MASCOT_LOCKED_HTML) {
    assert(process.env.MASCOT_TEST_SETTINGS_PASSWORD, 'A password is required for the protected test build');
    await verifyLibraryExpiry(process.env.MASCOT_LOCKED_HTML, process.env.MASCOT_TEST_SETTINGS_PASSWORD);
  }

  // Optional --no-mascot build verification when MASCOT_EXCLUDED_HTML is provided.
  const excludedPath = process.env.MASCOT_EXCLUDED_HTML || path.join(projectDir, releaseFilename);
  if (excludedPath) {
    const htmlText = await fs.readFile(excludedPath, 'utf8');
    const packetMatch = /<script id="[^"]+" type="application\/json">([^<]+)<\/script>/.exec(htmlText);
    assert(packetMatch, 'Missing sealedRelease packet in --no-mascot HTML');
    const packet = JSON.parse(packetMatch[1]);
    assert.equal(packet.release.mascot, undefined, '--no-mascot HTML must not embed release.mascot');

    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, offline: true });
    try {
      const page = await context.newPage();
      const errors = [];
      const network = [];
      page.on('pageerror', err => errors.push(err.message));
      context.on('request', req => {
        if (/^https?:/.test(req.url())) network.push(req.url());
      });

      await page.goto(pathToFileURL(excludedPath).href);
      await unlock(page, 'page');
      assert.equal(await page.locator('#mascotStage').count(), 0);

      await page.locator('#settings').click();
      await unlock(page, 'settings');
      assert.equal(await page.locator('#settings-tab-mascot').count(), 0);
      assert.equal(await page.locator('#settingsTabs [role="tab"]').count(), 7);
      await page.locator('#settingsCacheStatus[data-location="indexedDB"]').waitFor();

      // Verify Licenses tab has no Live2D notice
      await page.locator('#settings-tab-licenses').click();
      const licenseText = await page.locator('#thirdPartyLicenses').innerText();
      assert.equal(licenseText.includes('Live2D Cubism SDK for Web'), false);
      for (const notice of ['Apache-2.0', 'GNU GENERAL PUBLIC LICENSE', 'GNU LESSER GENERAL PUBLIC LICENSE', 'qpOASES'])
        assert(licenseText.includes(notice), notice);

      // Verify importing a v1 profile JSON containing a mascot field succeeds cleanly
      await page.locator('#settings-tab-profile').click();
      const sealedProfile = await sealProfileFile({
        ...DEFAULT_PROFILE,
        mascot: { enabled: true, activeModelId: 'builtin:hiyori', width: 240, height: 300 },
      });
      await page.locator('#profileFile').setInputFiles({
        name: 'profile-with-mascot.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(sealedProfile), 'utf8'),
      });
      await page.locator('#profileImportStatus').filter({ hasText: /校验通过/ }).waitFor({ state: 'visible' });
      await page.locator('#profileApply').click();
      await page.locator('#settingsDialog').waitFor({state: 'hidden'});
      assert.equal(await settingsRecord(page, 'mascot'), undefined);
      assert.deepEqual(errors, []);
      assert.deepEqual(network, []);
      summary.push({
        mode: 'no-mascot',
        file: excludedPath,
        bytes: Buffer.byteLength(htmlText, 'utf8'),
        settingsTabs: 7,
        mascotSectionPresent: false,
        profileWithMascotImportOk: true,
        pageErrors: errors.length,
        externalRequests: network.length,
      });
      console.log(`PASS mascot [--no-mascot] (${Buffer.byteLength(htmlText, 'utf8')} bytes, 7 settings tabs)`);
    } finally {
      await context.close();
    }
  }

  await fs.writeFile(path.join(EVIDENCE, 'browser.json'), JSON.stringify(summary, null, 2) + '\n');
} finally {
  await browser.close();
  await fs.rm(temp, { recursive: true, force: true });
}
