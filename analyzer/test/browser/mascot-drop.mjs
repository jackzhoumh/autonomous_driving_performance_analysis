import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
import {headingMcap} from '../../../testing/fixtures/travel-fixture.ts';
import {unlock} from './login.mjs';
import {chooseLanguage} from './choose-option.mjs';

const archive = (name, buffer) => ({name, mimeType: 'application/zip', buffer});

async function preview(target, type = 'dragenter') {
  return target.evaluate((node, kind) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['preview'], 'preview.zip'));
    const event = new DragEvent(kind, {bubbles: true, cancelable: true, dataTransfer});
    node.dispatchEvent(event);
    return event.defaultPrevented;
  }, type);
}

/** Exercise visible targets instead of dispatching drops on the hidden input. */
export async function verifyMascotDrop(browser, html, idle, noIdle, shots, narrow = false) {
  const context = await browser.newContext({offline: true,
    viewport: narrow ? {width: 390, height: 844} : {width: 1440, height: 1000}});
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', req => { if (/^https?:/.test(req.url())) errors.push(req.url()); });
  const title = page.locator('#settingsTitle');
  const overlay = page.locator('[data-mascot-drop]');
  const notice = page.locator('[data-mascot-import-notice]');
  const cards = page.locator('#mascotImportedGrid [data-model-origin="imported"]');
  const files = [archive('A.ZIP', idle), archive('B.zip', noIdle)];
  let writes = 0;
  const verifyWrite = async (pattern) => {
    await page.waitForFunction(n => window.mascotWrites >= n &&
      document.querySelector('.mascot-import-zone')?.getAttribute('aria-busy') === 'false', ++writes);
    assert.equal(await page.evaluate(() => window.mascotWrites), writes);
    await notice.filter({hasText: pattern}).waitFor();
    assert(await notice.evaluate(el => {
      const rect = el.getBoundingClientRect(), panel = document.getElementById('settingsBody').getBoundingClientRect();
      return rect.top >= panel.top - 1 && rect.bottom <= panel.bottom + 1 && el.scrollWidth <= el.clientWidth + 1;
    }), 'Import feedback must remain visible at the current scroll position');
    assert.equal(await overlay.count(), 0);
  };

  try {
    await page.goto(pathToFileURL(html).href);
    await unlock(page, 'page');
    if (narrow) {
      await chooseLanguage(page, 'en');
      await page.locator('#theme').click();
    }
    await page.locator('#settings').click();
    await unlock(page, 'settings');
    await page.locator('#settings-tab-mascot').click();
    await page.locator('#mascotImportZipBtn').waitFor();
    await page.evaluate(() => {
      window.mascotWrites = 0;
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(...args) {
        if (this.name === 'state' && this.transaction.db.name === 'adpa-mascot-models-v1') window.mascotWrites++;
        return put.call(this, ...args);
      };
    });
    assert(await preview(title));
    await overlay.waitFor();
    assert.match(await overlay.innerText(), narrow ? /Drop to import/ : /松开即可导入/);
    assert.equal(await overlay.evaluate(el => getComputedStyle(el).pointerEvents), 'none');
    await page.screenshot({path: path.join(shots, narrow ? 'mascot-drop-en.png' : 'mascot-drop-zh.png')});
    await preview(title, 'dragleave');
    await overlay.waitFor({state: 'hidden'});
    await preview(title);
    await page.locator('#settings-tab-profile').click();
    await overlay.waitFor({state: 'hidden'});
    await title.drop({files});
    assert.equal(await page.evaluate(() => window.mascotWrites), 0);
    await page.locator('#settings-tab-mascot').click();
    await page.locator('[data-guide-open="settings"]').click();
    await page.locator('[data-guide-reading]').waitFor();
    assert.equal(await preview(title), false);
    await page.keyboard.press('Escape');
    await page.locator('[data-guide-reading]').waitFor({state: 'hidden'});

    await title.drop({files: [...files, archive('bad.zip', Buffer.from('bad')), archive('other.7z', idle)]});
    await verifyWrite(narrow ? /2 added.*2 failed/ : /新增 2.*失败 2/);
    assert.equal(await cards.count(), 2);
    await notice.locator('summary').click();
    assert.match(await notice.innerText(), /bad.zip/);
    assert.match(await notice.innerText(), narrow ? /other.7z.*Use a ZIP/s : /other.7z.*请使用 ZIP/s);
    await notice.locator('summary').click();
    const duplicate = narrow ? /1 duplicates?/ : /重复 1/;
    for (const target of [page.locator('#settings-tab-mascot'), page.locator('#mascotEnabledSwitch'),
      cards.first(), page.locator('.mascot-import-zone'), page.locator('#settingsFooter')]) {
      await target.drop({files: [files[0]]});
      await verifyWrite(duplicate);
      assert.equal(await cards.count(), 2);
    }
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#mascotImportZipBtn').press('Enter')]);
    assert(picker.isMultiple());
    await picker.setFiles(files);
    await verifyWrite(narrow ? /2 duplicates/ : /重复 2/);

    // A drop received after the loading state renders must not enqueue a second import.
    await page.evaluate(() => {
      const slice = File.prototype.slice;
      File.prototype.slice = function(...args) {
        const part = slice.apply(this, args);
        if (this.name === 'paused.zip') {
          File.prototype.slice = slice;
          const read = part.arrayBuffer.bind(part);
          part.arrayBuffer = async () => {
            await new Promise(resolve => { window.finishDrop = resolve; });
            return read();
          };
        }
        return part;
      };
    });
    await title.drop({files: [archive('paused.zip', idle)]});
    await page.waitForFunction(() => typeof window.finishDrop === 'function');
    assert(await page.locator('#mascotImportZipBtn').isDisabled());
    await page.locator('#settingsFooter').drop({files});
    assert.equal(await overlay.count(), 0);
    await page.evaluate(() => window.finishDrop());
    await verifyWrite(duplicate);
    await preview(title);
    await overlay.waitFor();
    await page.locator('#profileCancel').click();
    await page.locator('#settingsLeaveDialog[open]').waitFor();
    await overlay.waitFor({state: 'hidden'});
    assert.equal(await preview(title), false);
    await page.locator('#settingsLeaveDiscard').click();
    await page.locator('#settingsDialog').waitFor({state: 'hidden'});
    assert.equal(await overlay.count(), 0);
    assert.equal(await page.evaluate(() => window.mascotWrites), writes);

    if (!narrow) {
      const mcap = {name: 'outside.mcap', mimeType: 'application/octet-stream', buffer: await headingMcap()};
      await page.locator('#dropzonePicker').drop({files: [mcap]});
      await page.locator('#fileSummary').filter({hasText: 'outside.mcap'}).waitFor();
      await page.locator('#openConversion').click();
      await page.locator('#conversionInputs').drop({files: [{...mcap, name: 'conversion.mcap'}]});
      const inputs = page.locator('#conversionInputs label');
      await inputs.filter({hasText: 'conversion.mcap'}).waitFor();
      assert.equal(await inputs.filter({hasText: 'outside.mcap'}).count(), 1);
      assert.equal(await page.evaluate(() => window.mascotWrites), writes);
    }
    assert.deepEqual(errors, []);
    console.log('PASS full mascot dialog ZIP drops and multi-select', narrow ? 'en narrow' : 'zh-CN desktop');
    return {mode: 'drop', narrow, writes, models: 2, errors};
  } catch (error) {
    console.error('Drop diagnostics', errors, await notice.allInnerTexts(), await page.evaluate(() => window.mascotWrites));
    throw error;
  } finally { await context.close(); }
}
