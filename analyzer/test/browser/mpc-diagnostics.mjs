import {chooseLanguage} from './choose-option.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { diagnosticFixture } from '../../../testing/fixtures/mpc-diagnostics.ts';
import { unlock } from './login.mjs';

async function checkToolbar(page, narrow) {
  const geometry = await page.locator('.fault-toolbar').evaluate(toolbar => {
    const box = selector => toolbar.querySelector(selector).getBoundingClientRect();
    const row = toolbar.getBoundingClientRect(), filters = box('.fault-filter-controls');
    const status = box('#faultFilter'), scope = box('#faultScope'), json = box('#faultJson');
    return { rightGap: row.right - json.right, leftGap: filters.left - row.left,
      centerDifference: (status.top + status.bottom - scope.top - scope.bottom) / 2,
      wrapGap: box('.fault-export').top - filters.bottom,
      contained: [...toolbar.querySelectorAll('select,input,button:not([hidden])')].every(el => {
        const rect = el.getBoundingClientRect();
        return rect.left >= row.left - 1 && rect.right <= row.right + 1;
      }) };
  });
  assert(geometry.contained && Math.abs(geometry.rightGap) < 1 && Math.abs(geometry.leftGap) < 1, JSON.stringify(geometry));
  assert(narrow ? geometry.wrapGap >= 0 : Math.abs(geometry.centerDifference) <= 2, JSON.stringify(geometry));
  return geometry;
}

export async function checkMpcDiagnostics(browser, url, viewport, realCapture, screenshotPath) {
  const context = await browser.newContext({ viewport, offline: true });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined }));
    await page.goto(url);
    await unlock(page, 'page');
    await page.locator('[data-tab="faults"]').click();
    await page.locator('#files').setInputFiles({ name: 'current.mcap', mimeType: 'application/octet-stream',
      buffer: Buffer.from(await (await diagnosticFixture()).arrayBuffer()) });
    const body = page.locator('#faultBody tbody'), filter = page.locator('#faultBlocking');
    const summary = body.locator('tr[data-row-key]').filter({ hasText: /汇总阻断状态|Blocking summary/ });
    await body.getByText(/out of range, "left"/).waitFor();
    assert.equal(await page.locator('#mpcBlockingSummary').count(), 0);
    const chineseLayout = await checkToolbar(page, viewport.width < 500);
    assert.equal(await body.locator('tr[data-row-key]').count(), 100);
    assert.match(await body.innerText(), /故障位 36 · enhancer.status.cycle/);
    assert.equal(await body.locator('tr[data-row-key]').first().locator('td').first().innerText(), '汇总阻断状态');
    assert.equal(await summary.locator('td').nth(2).innerText(), '是');
    await page.locator('#faultNext').click();
    assert.equal(await summary.count(), 0);
    await page.locator('#faultPrev').click();
    await filter.selectOption('yes');
    assert.equal(await body.locator('tr[data-row-key]').count(), 2);
    assert.match(await body.innerText(), /故障位 64/);
    assert.match(await body.innerText(), /开始 1.000000 s · 持续 0.000000 s · 第 1 次/);
    await page.locator('#faultSourcesNone').click();
    assert.equal(await body.locator('tr[data-row-key]').count(), 0);
    await page.locator('#faultSources input[value="planning"]').check();
    assert.equal(await summary.count(), 0);
    await page.locator('#faultSourcesAll').click();
    await chooseLanguage(page,'en');
    await page.locator('#theme').click();
    assert.equal(await summary.locator('td').nth(2).innerText(), 'Yes');
    const englishLayout = await checkToolbar(page, viewport.width < 500);
    if (viewport.width >= 1280) {
      await page.setViewportSize({ ...viewport, width: 1280 });
      await checkToolbar(page, false);
      await page.setViewportSize(viewport);
    }
    assert.match(await body.innerText(), /Fault slot 64/);
    assert.equal(await body.locator('tr[data-row-key]').nth(1).locator('td').nth(2).innerText(), 'Yes');
    const overflow=await page.evaluate(()=>({
      width:innerWidth, document:document.documentElement.scrollWidth,
      elements:[...document.body.querySelectorAll('*')].filter(el=>{
        if (el.getBoundingClientRect().right<=innerWidth+1) return false;
        for (let parent=el.parentElement;parent && parent!==document.body;parent=parent.parentElement) {
          if (parent.getBoundingClientRect().right<=innerWidth && getComputedStyle(parent).overflowX!=='visible') return false;
        }
        return true;
      }).sort((a,b)=>b.getBoundingClientRect().right-a.getBoundingClientRect().right).slice(0,8)
        .map(el=>[el.tagName,el.id,el.getAttribute('class'),el.parentElement?.id,el.getBoundingClientRect().right]),
    }));
    assert(overflow.document<=overflow.width,JSON.stringify(overflow));

    async function download(id) {
      const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#' + id).click()]);
      return fs.readFile(await file.path(), 'utf8');
    }
    const one = JSON.parse(await download('faultJson')).faults;
    assert.deepEqual(one.map(row => [row.bit, row.blocking]), [[64, true]]);
    await page.locator('#faultScope').selectOption('dataset');
    const all = JSON.parse(await download('faultJson')).faults.filter(row => row.slotGroup);
    assert.equal(all.length, 601);
    assert.equal(all.find(row => row.sourceSeq === 4).blocking, null);
    await page.locator('#faultApplyFilter').check();
    assert.match(await download('faultCsv'), /"out of range, ""left"""/);

    async function jump(seq) {
      await page.locator('#seqInput').fill(String(seq));
      await page.locator('#jumpSeq').click();
      await page.waitForFunction(seq => document.querySelector('#seqInput').value === String(seq) &&
        document.querySelector('#trajectoryModeSource').textContent.length > 0, seq);
    }
    await filter.selectOption('all');
    await jump(2);
    assert.equal(await summary.count(), 0);
    await jump(3);
    assert.equal(await summary.count(), 0);
    await jump(4);
    assert.equal(await summary.count(), 0);
    await filter.selectOption('unknown');
    assert.equal(await body.locator('tr[data-row-key]').first().locator('td').nth(2).innerText(), 'Unknown');
    await jump(5);
    await filter.selectOption('all');
    assert.equal(await summary.count(), 0);
    await filter.selectOption('yes');
    assert.equal(await body.locator('tr[data-row-key]').count(), 0);

    if (realCapture) {
      await page.locator('#files').setInputFiles(realCapture);
      await page.waitForFunction(() => document.querySelector('#cycleMeta').textContent.includes('/ 290'));
      await jump(158);
      await body.getByText(/Lifecycle requires a valid raw chassis gear/).waitFor();
      assert.equal(await summary.count(), 1);
      assert.equal(await body.locator('tr[data-row-key]').count(), 2);
      assert.match(await body.innerText(), /chassis.input.gear/);
      if (screenshotPath) {
        await chooseLanguage(page,'zh-CN');
        await page.locator('#theme').click();
        await page.locator('#faultSourcesNone').click();
        await page.locator('#faultSources input[value="control"]').check();
        await page.locator('#faultScope').selectOption('cycle');
        await page.locator('[data-tab="faults"]').click();
        await page.waitForFunction(() => document.querySelector('.fault-toolbar').getBoundingClientRect().top
          >= document.querySelector('#analysisNavigation').getBoundingClientRect().bottom - 2);
        await page.screenshot({ path: screenshotPath, fullPage: true });
        await chooseLanguage(page,'en');
      }
      await jump(206);
      assert.equal(await body.locator('tr[data-row-key]').count(), 13);
      assert.match(await summary.innerText(), /Matching MPC blocking faults \(12\)/);
      await page.locator('#faultSearch').fill('chassis.input.gear');
      assert.equal(await body.locator('tr[data-row-key]').count(), 2);
      assert.match(await summary.innerText(), /Matching MPC blocking faults \(1\)/);
      await page.locator('#faultSearch').fill('no-such-signal');
      assert.equal(await summary.count(), 0);
      await page.locator('#faultSearch').fill('');
      await jump(0);
      assert.equal(await summary.count(), 0);
      await filter.selectOption('no');
      await page.locator('#faultSearch').fill('imu.input.source_missing');
      assert.equal(await body.locator('tr td').nth(2).innerText(), 'No');
    }
    return { viewport, chineseLayout, englishLayout, currentSlots: 100, datasetSlots: all.length, verifiedHistoricalCapture: Boolean(realCapture) };
  } finally {
    await context.close();
  }
}
