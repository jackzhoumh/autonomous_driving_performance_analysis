import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {openProfileFile} from '../../common/profile-file.ts';
import {unlock} from './login.mjs';
import {chooseLanguage} from './choose-option.mjs';
import {settingsRecord, waitForSettingsRecord} from './settings-record.mjs';

async function checkFirstFrame(page, shots, wide) {
  const preview = page.locator('[data-preview-state="idle"]');
  const image = preview.getByRole('img', {name: wide ? /模型首帧/ : /First frame of/});
  await image.waitFor();
  const still = await image.evaluate(async (el, wide) => {
    await el.decode();
    const layout = el.closest('[data-model-details]');
    const box = el.getBoundingClientRect();
    const sample = document.createElement('canvas');
    sample.width = el.naturalWidth;
    sample.height = el.naturalHeight;
    const ctx = sample.getContext('2d');
    ctx.drawImage(el, 0, 0);
    const pixels = ctx.getImageData(0, 0, sample.width, sample.height).data;
    let painted = 0;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) painted++;
    return {src: el.src, fraction: painted / (sample.width * sample.height),
      aspect: sample.width / sample.height, fits: box.width <= layout.clientWidth * (wide ? 0.4 : 1) + 1 &&
        box.height <= document.getElementById('settingsBody').clientHeight * (wide ? 0.6 : 0.5) + 1};
  }, wide);
  assert(still.fraction > 0.01 && still.fraction < 1, 'expected both opaque model pixels and transparency');
  assert(Math.abs(still.aspect - 0.8) < 0.01 && still.fits);
  assert.equal(await preview.locator('canvas').count(), 0);
  await image.evaluate(el => el.scrollIntoView({block: 'center'}));
  await page.screenshot({path: path.join(shots, wide ? 'mascot-first-frame-zh.png' : 'mascot-first-frame-en.png')});
  return still.src;
}

async function checkFrameLifecycle(page, shots, main, other) {
  const details = card => card.getByRole('button', {name: '详情'}).click();
  const preview = page.locator('[data-preview-state]');
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    window.captureCount = 0;
    HTMLCanvasElement.prototype.toBlob = function(done, ...args) {
      window.captureCount++;
      window.captureContext = this.getContext('webgl2') ?? this.getContext('webgl');
      if (window.captureCount === 2) {
        return encode.call(this, png => { window.finishOldFrame = () => done(png); }, ...args);
      }
      if (window.captureCount === 3) return done(null);
      if (window.captureCount === 4) HTMLCanvasElement.prototype.toBlob = encode;
      return encode.call(this, done, ...args);
    };
  });
  await details(other);
  const original = await checkFirstFrame(page, shots, true);
  assert(await page.evaluate(() => window.captureContext.isContextLost()));
  await details(main);
  await page.waitForFunction(() => window.finishOldFrame);
  await details(other);
  const restored = preview.locator('img');
  await restored.waitFor();
  const active = await restored.getAttribute('src');
  assert.notEqual(active, original);
  await page.evaluate(() => window.finishOldFrame());
  assert.equal(await restored.getAttribute('src'), active);
  assert.equal(await page.evaluate(() => window.captureCount), 2, 'reopen must use the cached first frame');

  await details(main);
  await preview.getByRole('button', {name: '重试首帧'}).waitFor();
  assert(await preview.getByRole('button', {name: '开始预览'}).isEnabled());
  // Hold a real texture read and request animation during the retry.
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    window.previewReads = 0;
    Blob.prototype.arrayBuffer = async function() {
      if (this.type.startsWith('image/') && ++window.previewReads === 1) {
        await new Promise(resolve => { window.finishPreviewRead = resolve; });
      }
      return read.call(this);
    };
    window.restorePreviewRead = () => { Blob.prototype.arrayBuffer = read; };
  });
  await preview.getByRole('button', {name: '重试首帧'}).click();
  await page.waitForFunction(() => window.finishPreviewRead);
  await preview.getByRole('button', {name: '开始预览'}).click();
  await preview.getByRole('button', {name: '停止预览'}).click();
  await page.locator('[data-preview-state="capturing"]').waitFor();
  await preview.getByRole('button', {name: '开始预览'}).click();
  await page.evaluate(() => window.finishPreviewRead());
  await page.locator('[data-preview-state="playing"] canvas').waitFor();
  assert.equal(await page.evaluate(() => { window.restorePreviewRead(); return window.previewReads; }), 1);
  await preview.getByRole('button', {name: '停止预览'}).click();
  await preview.locator('img').waitFor();
  await details(other);
  await preview.locator('img').waitFor();
  return preview.locator('img').getAttribute('src');
}

/** Exercise both renderers and the real storage boundary. Only the wall clock is controlled. */
export async function verifyMascotRotation(browser, html, shots, markZip, fallbackZip) {
  const viewport = {width: 1440, height: 1000};
  const context = await browser.newContext({offline: true, viewport});
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (/^https?:/.test(request.url())) errors.push(request.url()); });
  const stage = page.locator('#mascotStage');
  const controls = page.locator('#mascotRotationEnabled');
  const cards = page.locator('#mascotImportedGrid [data-model-origin="imported"]');
  const preview = page.locator('[data-preview-state]');
  const canvas = preview.locator('canvas');
  const rows = page.locator('[data-rotation-row]');
  const open = async () => {
    await page.locator('#settings').click();
    await unlock(page, 'settings');
    await page.locator('#settings-tab-mascot').click();
    await controls.waitFor();
  };
  const apply = async () => {
    await page.locator('#profileApply').click();
    await page.locator('#settingsDialog').waitFor({state: 'hidden'});
  };
  const advance = ms => page.evaluate(ms => {
    sessionStorage.rotationClock = String(Date.now() + ms);
    window.dispatchEvent(new Event('pageshow'));
  }, ms);
  const playing = async id => {
    await page.waitForFunction(id => {
      const stage = document.getElementById('mascotStage');
      return stage.dataset.mascotModel === id && stage.dataset.mascotState === 'running' &&
        Number(stage.dataset.mascotFrames) > 1;
    }, id);
    assert.equal(await stage.locator('canvas').count(), 1);
    return waitForSettingsRecord(page, 'mascotPlayback', value => value?.id === id);
  };
  const checkPreview = async wide => {
    await page.waitForFunction(wide => {
      const layout = document.querySelector('[data-model-details]');
      const canvas = layout.querySelector('canvas');
      return layout.hasAttribute('data-preview-wide') === wide && Number(canvas?.dataset.frames) > 2 &&
        canvas.clientWidth <= layout.clientWidth * (wide ? 0.4 : 1) + 1 &&
        canvas.clientHeight <= document.getElementById('settingsBody').clientHeight * (wide ? 0.6 : 0.5) + 1;
    }, wide);
    assert(await canvas.evaluate(node => node.clientWidth > 60 &&
      Math.abs(node.clientWidth - node.clientHeight * 0.8) < 1.5));
    assert(await page.locator('[data-model-details]').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await canvas.evaluate(node => node.scrollIntoView({block: 'center'}));
    await page.screenshot({path: path.join(shots, wide ? 'mascot-preview-zh.png' : 'mascot-preview-en.png')});
  };
  try {
    await page.addInitScript(() => {
      sessionStorage.rotationClock ||= String(Date.now());
      Date.now = () => Number(sessionStorage.rotationClock);
    });
    await page.goto(pathToFileURL(html).href);
    await unlock(page, 'page');
    await open();
    assert.equal(await controls.getAttribute('aria-checked'), 'false');
    const input = page.locator('#mascotImportZipInput');
    await input.setInputFiles({name: 'mark.zip', mimeType: 'application/zip', buffer: markZip});
    const main = cards.filter({hasText: '已选用'});
    await main.waitFor();
    const first = await main.getAttribute('data-model-id');
    await input.setInputFiles({name: 'fallback.zip', mimeType: 'application/zip', buffer: fallbackZip});
    const other = cards.filter({hasText: '自动回退呼吸与眨眼'});
    await other.waitFor();
    const second = await other.getAttribute('data-model-id');
    assert.notEqual(first, second);
    const still = await checkFrameLifecycle(page, shots, main, other);
    assert.equal(await canvas.count(), 0);
    await preview.getByRole('button', {name: '开始预览'}).press('Enter');
    await checkPreview(true);
    assert.equal(await stage.locator('canvas').count(), 0);
    await preview.getByRole('button', {name: '暂停预览'}).click();
    const paused = await canvas.getAttribute('data-frames');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await canvas.getAttribute('data-frames'), paused);
    await preview.getByRole('button', {name: '继续预览'}).click();
    await page.waitForFunction(frame => document.querySelector('[data-preview-state] canvas').dataset.frames !== frame, paused);
    await preview.getByRole('button', {name: '停止预览'}).click();
    assert.equal(await canvas.count(), 0);
    assert.equal(await preview.locator('img').getAttribute('src'), still);
    await preview.getByRole('button', {name: '开始预览'}).click();
    await page.locator('#settings-tab-profile').click();
    await page.locator('#settingsLeaveSave').click();
    await canvas.waitFor({state: 'detached'});
    await preview.locator('img').waitFor({state: 'detached'});
    assert.equal((await settingsRecord(page, 'mascot')).activeModelId, first);
    await page.locator('#settings-tab-mascot').click();

    await controls.click();
    const row = id => rows.and(page.locator('[data-rotation-row="' + id + '"]'));
    const hours = id => row(id).getByRole('spinbutton').first();
    const minutes = id => row(id).getByRole('spinbutton').last();
    assert.equal(await hours(first).inputValue(), '1');
    assert.equal(await minutes(second).inputValue(), '0');
    await rows.last().getByRole('button', {name: /^上移/}).press('Enter');
    await hours(first).fill('0');
    await row(first).getByRole('alert').waitFor();
    await page.locator('#profileApply').click();
    await page.locator('#settingsError').filter({hasText: '48 小时'}).waitFor();
    assert(await page.locator('#settingsDialog').isVisible());
    assert.equal(await stage.locator('canvas').count(), 0);
    await minutes(first).fill('1');
    await minutes(second).fill('1');
    await hours(second).fill('48');
    await row(second).getByRole('alert').waitFor();
    await minutes(second).fill('0');
    await rows.getByRole('alert').waitFor({state: 'detached'});
    assert.equal(await page.locator('#settingsError').textContent(), '');
    await minutes(second).press('Tab');
    await rows.first().evaluate(el => el.scrollIntoView({block: 'center'}));
    await page.screenshot({path: path.join(shots, 'mascot-rotation-zh.png')});
    const order = await rows.evaluateAll(list => list.map(node => node.dataset.rotationRow));
    await page.locator('#mascotEnabledSwitch').click();
    await apply();
    const start = await playing(first);
    assert.equal(start.deadline - start.startedAt, 60000);
    assert.deepEqual(start.members, order);
    const saved = await settingsRecord(page, 'mascot');
    assert.equal(saved.rotation.scope, 'custom');
    assert.equal(saved.modelOverrides[second].durationMinutes, 2880);
    await open();
    await page.locator('#settings-tab-profile').click();
    const download = page.waitForEvent('download');
    await page.locator('#profileExport').click();
    const {document: profile} = await openProfileFile(await readFile(await (await download).path(), 'utf8'));
    assert.deepEqual(profile.mascot.rotation, saved.rotation);
    assert.equal(profile.mascot.modelOverrides[first].durationMinutes, 1);
    assert(!Object.hasOwn(profile, 'mascotPlayback') && !Object.hasOwn(profile.mascot, 'deadline'));
    await page.locator('#profileCancel').click();
    await advance(59000);
    await page.reload();
    await unlock(page, 'page');
    assert.deepEqual(await playing(first), start);
    await advance(1000);
    const next = await playing(second);
    assert.equal(next.deadline - next.startedAt, 48 * 3600000);
    assert.equal((await settingsRecord(page, 'mascot')).activeModelId, first);

    await chooseLanguage(page, 'en');
    await page.locator('#theme').click();
    await page.setViewportSize({width: 390, height: 844});
    await open();
    await page.locator('[data-rotation-countdown]').waitFor();
    assert.match(await page.locator('[data-rotation-countdown]').innerText(), /48:00:00/);
    await page.locator('[data-guide-open="settings"]').click();
    const help = page.locator('[data-guide-reading]');
    await help.waitFor();
    assert.match(await help.innerText(), /Model details and preview size/);
    assert.match(await help.innerText(), /first frame/i);
    assert.match(await help.innerText(), /Time per character/);
    await page.keyboard.press('Escape');
    await help.waitFor({state: 'hidden'});
    assert(await rows.evaluateAll(items => items.every(el => el.scrollWidth <= el.clientWidth + 1)));
    await rows.first().evaluate(el => el.scrollIntoView({block: 'center'}));
    await page.screenshot({path: path.join(shots, 'mascot-rotation-en.png')});
    await cards.and(page.locator('[data-model-id="' + first + '"]')).getByRole('button', {name: /Details/i}).click();
    await checkFirstFrame(page, shots, false);
    assert.equal(await stage.getAttribute('data-mascot-model'), second);
    await preview.getByRole('button', {name: /Start preview/i}).click();
    await checkPreview(false);
    const before = Number(await stage.getAttribute('data-mascot-frames'));
    await advance(120 * 3600000);
    await page.waitForFunction(n => Number(document.getElementById('mascotStage').dataset.mascotFrames) > n, before);
    assert.equal(await stage.getAttribute('data-mascot-model'), second);
    await page.locator('#profileCancel').click();
    await canvas.waitFor({state: 'detached'});
    const resumed = await playing(first);
    assert.equal(resumed.deadline - resumed.startedAt, 60000);
    await page.setViewportSize(viewport);
    await open();
    await page.getByText('Shuffle', {exact: true}).click();
    await apply();
    await waitForSettingsRecord(page, 'mascotPlayback', record => record.mode === 'random');
    await advance(60000);
    assert.equal((await playing(second)).mode, 'random');
    await open();
    await cards.getByRole('button', {name: 'Start with this character'}).click();
    await apply();
    assert.equal((await playing(first)).startedAt, await page.evaluate(() => Date.now()));

    // Simulate one failed texture read. The stage must retain its last
    // working model and wait for an explicit retry without a timer loop.
    await page.evaluate(() => {
      const read = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = function() {
        if (this.type.startsWith('image/')) {
          Blob.prototype.arrayBuffer = read;
          window.rotationReadFailed = true;
          return Promise.reject(new Error('Simulated texture read failure'));
        }
        return read.call(this);
      };
    });
    await advance(60000);
    await page.waitForFunction(() => window.rotationReadFailed &&
      document.getElementById('mascotStage').dataset.mascotState === 'running');
    await open();
    await page.getByRole('button', {name: 'Retry rotation'}).click();
    await page.locator('#profileCancel').click();
    await playing(second);
    await open();
    await row(first).getByRole('checkbox').uncheck();
    await apply();
    await waitForSettingsRecord(page, 'mascotPlayback', value => value.id === second && !value.deadline);
    await advance(100 * 3600000);
    assert.equal(await stage.getAttribute('data-mascot-model'), second);
    await open();
    await row(second).getByRole('checkbox').uncheck();
    await apply();
    await stage.locator('canvas').waitFor({state: 'detached'});
    await waitForSettingsRecord(page, 'mascotPlayback', record => !record.id);
    await open();
    await controls.click();
    await apply();
    await waitForSettingsRecord(page, 'mascotPlayback', record => !record.id);
    assert.equal(await stage.getAttribute('data-mascot-model'), first);
    assert.deepEqual(errors, []);
    return {mode: 'preview-rotation', sizes: ['1440x1000', '390x844'], timeMinutes: [1, 2880],
      stillFrame: true, cachedFrame: true, sharedTextureRead: true, retryCapture: true,
      independentPreview: true, restoredDeadline: true, deferredSwitch: true, shuffle: true,
      portableSettings: true, failureRecovery: true, emptyAndSingle: true};
  } catch (error) {
    await page.screenshot({path: path.join(shots, 'mascot-rotation-failure.png')});
    throw new Error(String(error) + '\n' + errors.slice(0, 3).join('\n'), {cause: error});
  } finally {
    await context.close();
  }
}
