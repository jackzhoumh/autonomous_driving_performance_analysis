import {chooseLanguage} from './choose-option.mjs';
import assert from 'node:assert/strict';
import { unlock } from './login.mjs';

export async function checkSettingsLeave(browser, url, viewport, locale) {
  const touch = viewport.width < 600;
  const context = await browser.newContext({ offline: true, viewport, hasTouch: touch });
  try {
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (/^https?:/.test(request.url())) errors.push(request.url()); });
    await page.goto(url);
    await unlock(page, 'page');
    const en = locale === 'en';
    if (en) { await chooseLanguage(page,locale); await page.locator('#theme').click(); }

    const settings = page.locator('#settingsDialog'), prompt = page.locator('#settingsLeaveDialog');
    const tab = id => page.locator('#settings-tab-' + id);
    const name = page.locator('#profileName'), json = page.locator('#profileJson');
    const save = page.locator('#settingsLeaveSave'), cancel = page.locator('#settingsLeaveCancel');
    const discard = page.locator('#settingsLeaveDiscard'), message = page.locator('#settingsLeaveMessage');
    const outside = () => touch ? page.touchscreen.tap(1, 1) : page.mouse.click(1, 1);
    const escape = () => page.keyboard.press('Escape');
    const open = async () => { await page.locator('#settings').click(); await unlock(page, 'settings'); };
    const closed = () => settings.waitFor({ state: 'hidden' });
    const closeMessage = en ? 'Save your changes before closing settings?' : '退出设置前，是否保存修改？';

    for (const close of [outside, () => settings.locator('form button[type="submit"]').click(), escape, () => page.locator('#profileCancel').click()]) {
      await open();
      const original = await name.inputValue();
      await name.fill('draft');
      await close();
      assert.deepEqual(await prompt.getByRole('button').allTextContents(), en ? ['Save', 'Cancel', 'Discard'] : ['保存', '取消', '放弃']);
      assert.equal(await message.innerText(), closeMessage);
      assert(await cancel.evaluate(button => button === document.activeElement));
      await outside();
      assert(await prompt.isVisible());
      await cancel.click();
      assert.equal(await name.inputValue(), 'draft');
      await name.fill(original);
      await close();
      await closed();
    }

    await open();
    const initialName = await name.inputValue();
    await name.fill('discard this name');
    await tab('profile').click();
    const box = await settings.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + 5);
    const input = await name.boundingBox();
    await page.mouse.move(input.x + 5, input.y + 5);
    await page.mouse.down();
    await page.mouse.move(1, 1, { steps: 8 });
    await page.mouse.up();
    assert(await settings.isVisible());
    assert(await prompt.isHidden());
    await outside();
    await discard.click();
    await closed();
    await open();
    assert.equal(await name.inputValue(), initialName);
    await name.fill('saved on exit');
    await outside();
    await save.click();
    await closed();
    await page.reload();
    await unlock(page, 'page');
    await open();
    assert.equal(await name.inputValue(), 'saved on exit');

    await name.fill('discard on switch');
    await tab('profile').press(touch ? 'ArrowRight' : 'ArrowDown');
    assert((await message.innerText()).includes(await tab('sources').textContent()));
    await escape();
    assert(await prompt.isHidden());
    assert.equal(await tab('profile').getAttribute('aria-selected'), 'true');
    assert(await tab('profile').evaluate(button => button === document.activeElement));
    assert.equal(await name.inputValue(), 'discard on switch');
    await tab('sources').click();
    await discard.click();
    assert.equal(await tab('sources').getAttribute('aria-selected'), 'true');
    await tab('profile').click();
    assert.equal(await name.inputValue(), 'saved on exit');

    await tab('signals').click();
    const key = page.locator('#bindingKey'), label = page.locator('#bindingLabel');
    const originalKey = await key.inputValue(), originalLabel = await label.inputValue();
    await label.fill('temporary label');
    await page.locator('#bindingReverse').fill('12');
    await key.selectOption('planningDiagonal');
    await key.selectOption(originalKey);
    await label.fill(originalLabel);
    await page.locator('#bindingReverse').fill('0');
    await page.locator('#fieldSearch').fill('trajectory');
    await tab('advanced').click();
    assert(await json.isVisible());

    const useJson = page.locator('#useJson'), body = page.locator('#settingsBody');
    const edited = JSON.parse(await json.inputValue());
    edited.name = 'saved from JSON';
    const contents = JSON.stringify(edited, null, 2);
    await json.fill(contents);
    const scroll = await json.evaluate(field => field.scrollTop = 140);
    const bodyScroll = await body.evaluate(pane => pane.scrollTop = Math.min(30, pane.scrollHeight - pane.clientHeight));
    await tab('profile').click();
    await cancel.click();
    assert.equal(await json.inputValue(), contents);
    assert.equal(await json.evaluate(field => field.scrollTop), scroll);
    assert.equal(await body.evaluate(pane => pane.scrollTop), bodyScroll);
    await tab('profile').click();
    await save.click();
    assert.match(await page.locator('#settingsError').innerText(), en ? /Use this JSON when applying/ : /请勾选/);
    assert.equal(await json.inputValue(), contents);
    await useJson.check();
    await json.fill('{');
    await tab('profile').click();
    await save.click();
    assert(await json.isVisible());
    assert.equal(await json.inputValue(), '{');
    assert.match(await page.locator('#settingsError').innerText(), en ? /Invalid JSON/ : /JSON 格式无效/);
    await json.fill(contents);
    await tab('profile').click();
    await save.click();
    await name.waitFor();
    assert.equal(await name.inputValue(), edited.name);
    // A slow file read must finish before the latest requested switch checks the draft.
    await page.evaluate(() => {
      const read = File.prototype.text;
      File.prototype.text = function () {
        if (this.name !== 'slow-profile.json') return read.call(this);
        return new Promise(resolve => { window.finishProfileRead = () => resolve(read.call(this)); });
      };
    });
    const imported = { ...edited, name: 'imported before switching' };
    await page.locator('#profileFile').setInputFiles({
      name: 'slow-profile.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(imported)),
    });
    await tab('sources').click();
    await tab('licenses').click();
    assert(await name.isVisible());
    assert(await prompt.isHidden());
    await page.evaluate(() => window.finishProfileRead());
    await prompt.waitFor();
    assert((await message.innerText()).includes(await tab('licenses').textContent()));
    await save.click();
    await page.locator('#thirdPartyLicenses').waitFor();
    await tab('profile').click();
    assert.equal(await name.inputValue(), imported.name);
    await escape();
    await closed();
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}
