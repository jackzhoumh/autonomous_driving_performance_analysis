import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {openProfileFile, sealProfileFile} from '../../common/profile-file.ts';
import {chooseLanguage} from './choose-option.mjs';
import {unlock} from './login.mjs';
import {settingsRecord} from './settings-record.mjs';

/** Check real model dimensions, independent of the size of the texture atlas. */
export async function verifyCanvasControls(browser, html, resources, shots, narrow, markZip) {
  const context = await browser.newContext({offline: true,
    viewport: narrow ? {width: 390, height: 844} : {width: 1440, height: 1000}});
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (/^https?:/.test(request.url())) errors.push(request.url()); });
  const controls = page.locator('.mascot-size-controls');
  const width = page.locator('#mascotWidth');
  const height = page.locator('#mascotHeight');
  const zoom = page.locator('#mascotCanvasScale');
  const lock = page.locator('#mascotAspectLock');
  const stage = page.locator('#mascotStage');
  const card = name => page.locator('#mascotImportedGrid [data-model-origin="imported"]').filter({hasText: name});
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
  const fill = async (input, value) => {
    await input.fill(String(value));
    await input.press('Tab');
  };
  const ready = async () => {
    await page.locator('.mascot-size-controls[aria-busy="false"]').waitFor();
  };
  const check = async (w, h, k, locked = true) => {
    await ready();
    assert.deepEqual([Number(await width.inputValue()), Number(await height.inputValue()),
      Number(await zoom.inputValue()), await lock.getAttribute('aria-checked')], [w, h, k, String(locked)]);
  };
  const select = async name => {
    await card(name).getByRole('button', {name: /设为当前角色|Select character/}).click();
    await ready();
  };
  const verifyStage = async (w, h) => {
    await page.waitForFunction(([w,h]) => {
      const stage = document.getElementById('mascotStage');
      const canvas = stage.querySelector('canvas');
      return stage.dataset.mascotState === 'running' && Number(stage.dataset.mascotFrames) > 1 &&
        stage.offsetWidth === w && stage.offsetHeight === h && canvas?.clientWidth === w && canvas.clientHeight === h;
    }, [w, h]);
    assert.equal(await stage.locator('canvas').count(), 1);
  };
  const measured = [];
  try {
    await page.goto(pathToFileURL(html).href);
    await unlock(page, 'page');
    if (narrow) {
      await chooseLanguage(page, 'en');
      await page.locator('#theme').click();
    }
    await open();
    await check(240, 300, 1);
    assert.equal(await stage.getAttribute('data-mascot-runtime-loaded'), 'false');
    await page.evaluate(() => {
      window.modelImageReads = 0;
      const read = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = function() {
        if (!(this instanceof File) && this.type.startsWith('image/')) window.modelImageReads++;
        return read.call(this);
      };
    });
    const input = page.locator('#mascotImportFolderInput');
    if (narrow) {
      await page.locator('#mascotImportZipInput').setInputFiles({
        name: 'Mark.zip', mimeType: 'application/zip', buffer: markZip,
      });
    } else {
      await input.setInputFiles(path.join(resources, 'Mark'));
    }
    await card('Mark').getByRole('button', {name: /已选用|Selected|In use|Current/i}).waitFor();
    await check(240, 300, 1);
    assert.equal(await stage.getAttribute('data-mascot-runtime-loaded'), 'true');
    assert.match(await controls.innerText(), /4∶5/);
    await zoom.press('ArrowUp');
    await check(264, 330, 1.1);
    await zoom.press('ArrowDown');
    await check(240, 300, 1);
    await fill(zoom, 8);
    await check(624, 780, 2.6);
    await fill(zoom, 0.1);
    await check(120, 150, 0.5);
    await controls.getByText(narrow ? 'Large' : '大', {exact: true}).click();
    await check(320, 400, 1);
    await fill(zoom, 1.1);
    await check(352, 440, 1.1);
    await controls.getByText(narrow ? 'Custom' : '自定义', {exact: true}).click();
    await check(352, 440, 1);
    await fill(width, 280);
    await check(280, 350, 1);
    await fill(height, 375);
    await check(300, 375, 1);
    await lock.click();
    await fill(height, 225);
    await check(300, 225, 1, false);
    await fill(zoom, 1.2);
    await check(360, 270, 1.2, false);
    await lock.click();
    await fill(width, 320);
    await check(320, 240, 1);
    await lock.click();
    await fill(zoom, 1.1);
    await check(352, 264, 1.1, false);
    await page.keyboard.press('Escape');
    if (narrow) await page.locator('[data-mascot-import-notice]').getByRole('button').click();
    await controls.evaluate(el => el.scrollIntoView({block: 'center'}));
    assert(await controls.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await page.screenshot({path: path.join(shots, narrow ? 'mascot-size-en.png' : 'mascot-size-zh.png')});
    measured.push('Mark');
    if (!narrow) {
      for (const [name, w, h] of [['Haru', 160, 300], ['Rice', 240, 160], ['Wanko', 240, 240]]) {
        if (!existsSync(path.join(resources, name))) continue;
        await input.setInputFiles(path.join(resources, name));
        await card(name).waitFor();
        if (name === 'Haru') {
          // Hold the real IDB blob until the user has switched back to Mark.
          await page.evaluate(() => {
            const read = Blob.prototype.arrayBuffer;
            Blob.prototype.arrayBuffer = async function() {
              if (!(this instanceof File) && this.type === 'application/octet-stream') {
                Blob.prototype.arrayBuffer = read;
                await new Promise(resolve => { window.finishSizeRead = resolve; });
              }
              return read.call(this);
            };
            const moc = window.Live2DCubismCore.Moc.prototype;
            const release = moc._release;
            moc._release = function() {
              moc._release = release;
              window.sizeReleased = true;
              return release.call(this);
            };
          });
          await card(name).getByRole('button', {name: '设为当前角色'}).click();
          await page.waitForFunction(() => typeof window.finishSizeRead === 'function');
          await select('Mark');
          await page.evaluate(() => window.finishSizeRead());
          await page.waitForFunction(() => window.sizeReleased);
          await check(352, 264, 1.1, false);
        }
        if (name === 'Wanko') {
          await page.evaluate(() => {
            const read = Blob.prototype.arrayBuffer;
            Blob.prototype.arrayBuffer = async function() {
              if (!(this instanceof File) && this.type === 'application/octet-stream') {
                Blob.prototype.arrayBuffer = read;
                throw new DOMException('Size read interrupted', 'NotReadableError');
              }
              return read.call(this);
            };
          });
          await select(name);
          await controls.getByText(/无法读取模型原始比例/).waitFor();
          await check(240, 300, 1);
          await select('Mark');
        }
        await select(name);
        await check(w, h, 1);
        if (name === 'Rice') {
          await controls.getByText('小', {exact: true}).click();
          await check(210, 140, 1);
        }
        await select('Mark');
        await check(352, 264, 1.1, false);
        measured.push(name);
      }
    }
    assert.equal(await stage.locator('canvas').count(), 0);
    assert.equal(await page.evaluate(() => window.modelImageReads), 0);
    await page.locator('#mascotEnabledSwitch').click();
    await apply();
    await verifyStage(352, 264);
    const config = await settingsRecord(page, 'mascot');
    assert.equal(config.scale, 1);
    const saved = config.modelOverrides[config.activeModelId].canvas;
    assert.equal(saved.tenths, 11);
    assert.equal(saved.locked, false);
    assert.deepEqual([saved.native.width, saved.native.height], [2400, 3000]);
    await stage.evaluate(el => { window.firstCanvas = el.querySelector('canvas'); });
    await open();
    await check(352, 264, 1.1, false);
    await fill(zoom, 1.2);
    await apply();
    await verifyStage(384, 288);
    assert(await stage.evaluate(el => window.firstCanvas === el.querySelector('canvas')));
    if (narrow) {
      await page.setViewportSize({width: 320, height: 640});
      await verifyStage(320, 240);
      await page.setViewportSize({width: 390, height: 844});
      await verifyStage(384, 288);
    }
    await page.reload();
    await unlock(page, 'page');
    await verifyStage(384, 288);
    await open();
    await check(384, 288, 1.2, false);
    if (measured.length > 1) {
      for (const [name, w, h] of [['Rice', 210, 140], ['Haru', 160, 300], ['Wanko', 240, 240], ['Mark', 384, 288]]) {
        if (!measured.includes(name)) continue;
        await select(name);
        await check(w, h, name === 'Mark' ? 1.2 : 1, name !== 'Mark');
        const id = await card(name).getAttribute('data-model-id');
        await apply();
        await verifyStage(w, h);
        assert.equal(await stage.getAttribute('data-mascot-model'), id);
        await open();
      }
    }
    await fill(zoom, 1.0);
    await page.locator('#profileCancel').click();
    await page.locator('#settingsLeaveDiscard').click();
    await open();
    await check(384, 288, 1.2, false);
    if (!narrow) {
      await page.locator('#settings-tab-profile').click();
      const download = page.waitForEvent('download');
      await page.locator('#profileExport').click();
      const {document} = await openProfileFile(await readFile(await (await download).path(), 'utf8'));
      const selected = document.mascot.modelOverrides[config.activeModelId];
      assert.equal(selected.canvas.tenths, 12);
      assert.equal(selected.canvas.locked, false);
      delete selected.canvas;
      document.mascot.width = 317;
      document.mascot.height = 280;
      const legacy = await sealProfileFile(document);
      await page.locator('#profileFile').setInputFiles({
        name: 'previous-settings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(legacy)),
      });
      await page.locator('#profileImportStatus').filter({hasText: '校验通过'}).waitFor();
      await apply();
      await verifyStage(317, 280);
      await open();
      await check(317, 280, 1);
      await fill(zoom, 1.1);
      await apply();
      await page.reload();
      await unlock(page, 'page');
      await verifyStage(349, 308);
    }
    assert.deepEqual(errors, []);
    console.log('PASS canvas', narrow ? 'en narrow' : 'zh desktop', measured, 'independent zoom, linked inputs, apply/reload/discard');
    return {mode: 'canvas', narrow, measured, savedSize: [384, 288], singleCanvas: true};
  } catch (error) {
    console.error('Canvas diagnostics', errors, await controls.allInnerTexts(), await page.getByRole('alert').allInnerTexts());
    throw error;
  } finally { await context.close(); }
}
