import path from 'node:path';
import {chooseLanguage} from './choose-option.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { cilqrCostFixture } from '../../../testing/fixtures/cilqr-cost.ts';
import { unlock } from './login.mjs';

export async function checkCilqrCost(browser, url, { width, language = 'zh-CN', recording, producer } = {}) {
  const context = await browser.newContext({ offline: true, viewport: { width, height: 840 } });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(url);
    await unlock(page, 'page');
    await chooseLanguage(page,language);
    const en = language === 'en';
    if (en) await page.locator('#theme').click();
    const tab = page.locator('[data-tab="cilqrCost"]');
    const cilqrTitle = en ? 'CiLQR Analysis' : 'CiLQR分析';
    assert.equal(await tab.innerText(), cilqrTitle);
    const iteration = page.locator('#cilqrIteration');
    const total = page.locator('#cilqrTotal');
    const jump = async seq => { await page.locator('#seqInput').fill(String(seq)); await page.locator('#jumpSeq').click(); };
    const frame = async seq => {
      await page.waitForFunction(expected => document.querySelector('#cilqrCostMeta').textContent.split(' · ').includes(expected),
        (en ? 'CILQR frame ' : 'CILQR 帧 ') + seq);
    };
    const blob = await cilqrCostFixture(producer ? await readFile(producer) : undefined);
    await page.locator('#files').setInputFiles({ name: 'cost.mcap', mimeType: 'application/octet-stream', buffer: Buffer.from(await blob.arrayBuffer()) });
    await page.locator('#timelinePanel').waitFor({ state: 'visible' });
    const appearance = id => page.locator(id).evaluate(el => {
      const style = getComputedStyle(el);
      return [style.fontFamily, style.fontSize, style.borderRadius, style.padding, style.backgroundColor];
    });
    await page.locator('[data-tab="solver"]').click();
    assert.equal(await page.locator('#solverPage h2').innerText(), en ? 'MPC Analysis' : 'MPC分析');
    const panelStyle = await appearance('#solverPage'), selectStyle = await appearance('#solverVariant');
    await tab.click(); await frame(15);
    assert.equal(await page.locator('#cilqrCostPage h2').innerText(), cilqrTitle);
    assert.deepEqual(await appearance('#cilqrCostPage'), panelStyle);
    assert.deepEqual(await appearance('#cilqrIteration'), selectStyle);
    assert(await page.locator('#cilqrCostBody').evaluate(el => el.getBoundingClientRect().right <= innerWidth + 1));
    const optionValues = () => iteration.locator('option').evaluateAll(options => options.map(o => Number(o.value)));
    assert.deepEqual(await optionValues(), [0, 1, 2, 3]);
    assert.equal(await iteration.inputValue(), '3');
    assert.equal(await total.innerText(), '9');
    assert.equal(await page.locator('#cilqrIterationState').innerText(), en ? 'Backward pass failed' : '反向求解失败');
    await iteration.selectOption('2');
    assert.equal(await page.locator('#cilqrTotalDelta').innerText(), '0');
    await iteration.press('ArrowUp');
    assert.equal(await iteration.inputValue(), '1');
    await page.locator('#cilqrCostSort').selectOption('change');
    const rows = page.locator('#cilqrCostBody tr');
    assert.equal(await rows.count(), 13);
    assert.equal(await rows.nth(0).locator('code').innerText(), 'tracking');
    assert.equal(await rows.nth(0).locator('td').last().innerText(), '-5');
    assert.equal(await rows.nth(1).locator('td').last().innerText(), '+2');
    await jump(2); await frame(15);
    assert.equal(await iteration.inputValue(), '1');
    await iteration.selectOption('0');
    assert(await page.locator('#cilqrDeltaHeader').isHidden());
    await jump(3); await frame(16);
    assert.equal(await iteration.inputValue(), '6');
    assert.deepEqual(await optionValues(), [0, 1, 2, 3, 4, 5, 6]);
    await iteration.selectOption('4');
    assert.equal(await total.innerText(), '0');
    assert.equal(await rows.first().locator('td').first().innerText(), en ? 'No data' : '无数据');
    await jump(4);
    if (producer) {
      await frame(1);
      const visible = await iteration.inputValue();
      assert(Number(visible) >= 1);
      for (let i = 0; i <= Number(visible); i++) {
        await iteration.selectOption(String(i));
        const parts = await rows.locator('td:first-of-type').evaluateAll(cells => cells.map(c => c.title === '' ? NaN : Number(c.title)));
        assert.equal(parts.length, 13);
        assert(parts.every(Number.isFinite));
        assert(await rows.locator('td').evaluateAll(cells => cells.every(cell => cell.scrollWidth <= cell.clientWidth + 1)));
        const sum = parts.reduce((a, b) => a + b, 0);
        assert(Math.abs(sum - Number(await total.getAttribute('title'))) < 1e-11 * Math.max(1, sum));
        assert(await page.locator('#cilqrCostMismatch').isHidden());
      }
    } else {
      await frame(17);
      assert.equal(await iteration.inputValue(), '28');
      assert.deepEqual(await optionValues(), Array.from({ length: 28 }, (_, i) => i + 1));
    }
    if (recording) {
      await page.locator('#files').setInputFiles(recording);
      await page.waitForFunction(name => document.querySelector('#fileSummary').textContent.includes(name), path.basename(recording), { timeout: 120000 });
      await jump(998); await frame(121);
      await iteration.selectOption('4');
      assert.equal(await page.locator('#cilqrTotalDelta').innerText(), '0');
      assert.equal(await page.locator('#cilqrIterationState').innerText(), en ? 'Line search rejected all candidates' : '线搜索未接受候选');
      await jump(727); await frame(67); assert.equal(await iteration.inputValue(), '6');
      assert.deepEqual(await optionValues(), [0, 1, 2, 3, 4, 5, 6]);
      await jump(1510); await frame(222); assert.equal(await iteration.inputValue(), '28');
      assert.deepEqual(await optionValues(), Array.from({ length: 29 }, (_, i) => i));
      await jump(727); await jump(998); await frame(121);
      assert.equal(await iteration.inputValue(), '10');
    }
    assert.deepEqual(errors, []);
    return { width, language, realRecording: !!recording, producerPayload: !!producer };
  } finally { await context.close(); }
}
