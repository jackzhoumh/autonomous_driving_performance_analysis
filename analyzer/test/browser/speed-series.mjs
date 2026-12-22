import {chooseLanguage} from './choose-option.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { unlock } from './login.mjs';
import {settingsRecord, waitForSettingsRecord} from './settings-record.mjs';

export async function checkSpeedSeries(browser, url, { recording, width, language, screenshot }) {
  const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 1000 }, hasTouch: width < 600, offline: true });
  try {
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (/^https?:/.test(request.url())) errors.push(request.url()); });
    await page.addInitScript(() => {
      window.speedConfigures = 0;
      const send = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function(request, ...args) {
        if (request.kind === 'configure') window.speedConfigures++;
        return send.call(this, request, ...args);
      };
    });
    const mode = async () => (await settingsRecord(page, 'profile'))?.defaults.speedIntegrationAnchor;
    const readExport = async id => {
      const pending = page.waitForEvent('download');
      await page.locator('#' + id).click();
      return readFile(await (await pending).path(), 'utf8');
    };
    await page.goto(url); await unlock(page, 'page');
    await chooseLanguage(page,language);
    if (language === 'en') await page.locator('#theme').click();
    const tab = page.locator('[data-tab="speed"]');
    await tab.click();
    assert.equal(await page.locator('#speedSwitches input:checked').count(), 4);
    const opener = page.locator('.speed-help-button'), help = page.locator('#planningHeadingHelp'), select = page.locator('#speedHelpAnchor');
    await page.locator('#speed-integrated').hover();
    await help.waitFor({ state: 'visible' });
    await select.hover();
    const originSelectSizes = {};
    const optionOrder = async field => {
      assert.deepEqual(await field.locator('option').evaluateAll(ops => ops.map(o => o.value)), ['planning', 'time', 'position']);
      assert.deepEqual(await field.locator('option').allTextContents(), language === 'en'
        ? ['Planning start', 'Time match', 'Position match'] : ['规划起始点', '时间匹配点', '位置匹配点']);
      const box = await field.boundingBox();
      assert(box.height <= 29 && box.width <= 125, 'Compact origin selector');
      const placement = await field.evaluate(select => {
        const label = select.closest('label'), text = document.createRange();
        text.selectNodeContents(label.firstChild);
        const gap = select.getBoundingClientRect().left - text.getBoundingClientRect().right;
        const prior = label.style.columnGap;
        label.style.columnGap = '6px';
        const leftBefore = select.getBoundingClientRect().left;
        label.style.columnGap = prior;
        return { gap, moved: select.getBoundingClientRect().left - leftBefore, right: select.getBoundingClientRect().right,
          limit: select.closest('[role="dialog"], [role="tabpanel"]').getBoundingClientRect().right };
      });
      assert(Math.abs(placement.moved - 6) < .1 && placement.gap >= 11 && placement.right <= placement.limit, JSON.stringify(placement));
      originSelectSizes[await field.getAttribute('id')] = { width: box.width, height: box.height, shift: placement.moved };
    };
    assert.equal(await select.inputValue(), 'planning');
    await optionOrder(select);
    assert.match(await help.innerText(), /Δa\/Δt/);
    await page.keyboard.press('Escape');
    if (recording) {
      await page.locator('#files').setInputFiles(recording);
      await page.waitForFunction(() => document.querySelector('#cycleMeta').textContent.includes('/ 23405'), null, { timeout: 90000 });
      await page.locator('#seqInput').fill('1248'); await page.locator('#jumpSeq').click();
      await page.waitForFunction(() => document.querySelector('#speedNote').textContent.includes('0.330264'));
      if (width < 600) await opener.tap(); else await opener.click();
      if (screenshot) await page.screenshot({ path: screenshot });
      assert.match(await help.innerText(), /debug\.cilqr_data\.x0/);
      assert.match(await help.innerText(), /1\.258193/);
      await select.selectOption('position');
      const detail = help.locator('details').last();
      await detail.locator('summary').click();
      assert.match(await detail.innerText(), /\[0\.130264, 0\.170264\]/);
      await page.keyboard.press('Escape');
      await page.locator('#speed-target').uncheck();
      await page.locator('[data-tab="trajectorySequence"]').click();
      const coordinateCard = page.locator('#trajectorySequenceSwitches .series-item:has(#sequenceIntegratedPlanning)');
      await coordinateCard.getByRole('button').click();
      const coordinate = page.locator('#trajectoryHelpAnchor');
      await optionOrder(coordinate); assert.equal(await coordinate.inputValue(), 'planning');
      assert.match(await help.innerText(), /Δκ\/Δt/);
      assert.match(await help.innerText(), /½ jᵢ τ²/);
      const bounds = await help.boundingBox();
      assert(bounds.width <= 420 && bounds.height <= Math.min(480, page.viewportSize().height * .65) + 1);
      const xy = page.locator('#trajectoryXChart g[data-series="integratedPlanning"] path').first();
      const originalPath = await xy.getAttribute('d');
      await coordinate.selectOption('position');
      assert.match(await help.innerText(), /0\.018815/);
      await page.waitForFunction(old=>document.querySelector('#trajectoryXChart[data-plot-state="ready"] [data-series="integratedPlanning"] path')?.getAttribute('d')!==old &&
        document.querySelector('#trajectoryXChart')?.dataset.plotState==='ready',originalPath);
      assert.notEqual(await xy.getAttribute('d'), originalPath);
      await coordinate.selectOption('time');
      assert.match(await help.innerText(), /0\.000000/);
      await page.keyboard.press('Escape');
      await page.locator('[data-tab="heading"]').click();
      const headingCard = field => page.locator('#seriesSwitches .series-item:has(#series-planning_integrated_' + field + ')');
      await headingCard('body').getByRole('button').click();
      const heading = page.locator('#headingHelpAnchor');
      await optionOrder(heading); assert.equal(await heading.inputValue(), 'planning');
      assert.match(await help.innerText(), /0\.330264/);
      await heading.selectOption('position'); await page.keyboard.press('Escape');
      await headingCard('travel').getByRole('button').click();
      assert.equal(await heading.inputValue(), 'position');
      assert.match(await help.innerText(), /0\.018815/);
      await page.keyboard.press('Escape');
      const headings = (await readExport('headingCsv')).split('\n').map(s => s.split(','));
      for (const field of ['body', 'travel']) {
        const row = headings.find(r => r[headings[0].indexOf('series_key')] === 'planning_integrated_' + field);
        assert.equal(Number(row[4]), .018814563751220703);
        const step = headings[headings.indexOf(row) + 1], value = key => Number(step[headings[0].indexOf(key)]);
        assert.equal(step[headings[0].indexOf('jerk_method')], 'match');
        assert.equal(value('segment_start_s'), Number(row[4]));
        assert(Math.abs(value('dkappa_per_m_s') - (value('right_kappa_per_m') - value('left_kappa_per_m')) /
          (value('right_time_s') - value('left_time_s'))) < 1e-9);
      }
      await tab.click();
    } else {
      await opener.click(); await select.selectOption('position'); await page.keyboard.press('Escape');
    }
    const ticks = () => page.locator('#speedChart text[data-zoom-axis]').allTextContents();
    if (recording) {
      const initial = await ticks();
      await page.locator('button[aria-controls="speedChart"][data-chart-action="zoom"]').click();
      await page.locator('#speedChart').evaluate(svg => {
        const p = new DOMPoint(620, 250).matrixTransform(svg.getScreenCTM());
        svg.dispatchEvent(new WheelEvent('wheel', { clientX: p.x, clientY: p.y, deltaY: -190, cancelable: true, bubbles: true }));
      });
      assert.notDeepEqual(await ticks(), initial);
      await page.locator('button[aria-controls="speedChart"][data-chart-action="zoom"]').click();
    }
    const zoomed = await ticks();
    await opener.focus(); await opener.press('Enter');
    assert(await select.evaluate(node => node === document.activeElement));
    if (recording) assert.match(await help.innerText(), /1\.104283/);
    await select.selectOption('time');
    await waitForSettingsRecord(page,'profile',record=>record?.defaults.speedIntegrationAnchor==='time');
    assert(await help.isVisible());
    if (recording) {
      assert.match(await help.innerText(), /1\.095034/);
      assert.equal(await page.locator('#seqInput').inputValue(), '1248');
      assert.deepEqual(await ticks(), zoomed);
    }
    await page.keyboard.press('Escape'); await help.waitFor({ state: 'hidden' });
    assert(await opener.evaluate(node => node === document.activeElement));
    if (recording) {
      const csv = await readExport('speedCsv');
      const [header, ...rows] = csv.trim().replace(/^\uFEFF/, '').split('\n').map(line => line.split(','));
      const column = key => header.indexOf(key);
      assert.deepEqual([...new Set(rows.map(row => row[column('series_key')]))], ['planning', 'integrated', 'reference', 'target']);
      const integrated = rows.filter(row => row[column('series_key')] === 'integrated');
      assert.equal(Number(integrated[0][column('speed_mps')]), 1.0950338831173847);
      assert.equal(integrated.filter(row => row[column('jerk_method')] === 'difference').length, 17);
      for (const row of integrated.slice(1)) {
        const field = key => Number(row[column(key)]), dt = field('dt_s');
        assert(dt > 0);
        assert(Math.abs(field('speed_mps') - field('accumulated_speed_start_mps') -
          field('segment_acceleration_mps2') * dt - .5 * field('jerk_mps3') * dt * dt) < 1e-10);
      }
      const svg = await readExport('speedSvg');
      assert(svg.includes(language === 'en' ? 'Integrated planning ego speed' : '规划积分自车车速'));
      assert(!svg.includes(language === 'en' ? 'Control target ego speed' : '控制目标自车车速'));
    }
    await page.locator('#settings').click(); await unlock(page, 'settings');
    await page.locator('#settings-tab-advanced').click();
    const advanced = page.locator('#speedIntegrationAnchor');
    for (const key of ['trajectoryIntegrationAnchor', 'headingIntegrationAnchor', 'speedIntegrationAnchor']) await optionOrder(page.locator('#' + key));
    if (recording) {
      assert.equal(await page.locator('#trajectoryIntegrationAnchor').inputValue(), 'time');
      assert.equal(await page.locator('#headingIntegrationAnchor').inputValue(), 'position');
    }
    assert.equal(await advanced.inputValue(), 'time');
    await advanced.selectOption('position'); await page.locator('#profileCancel').click();
    await page.locator('#settingsLeaveDiscard').click();
    assert.equal(await mode(), 'time');
    await page.locator('#settings').click();
    const exported = JSON.parse(await readExport('profileExport'));
    assert.equal(exported.defaults.speedIntegrationAnchor, 'time');
    await page.locator('#settings-tab-advanced').click();
    await advanced.selectOption('position'); await page.locator('#profileApply').click();
    await page.locator('#settingsDialog').waitFor({ state: 'hidden' });
    assert.equal(await mode(), 'position');
    if (recording) {
      assert.equal(await page.locator('#speed-target').isChecked(), false);
      assert.deepEqual(await ticks(), zoomed);
      assert.match(await page.locator('#speedNote').innerText(), /0\.018815/);
    }
    assert.equal(await page.evaluate(() => window.speedConfigures), 0);
    await opener.click(); await select.selectOption('time');
    await page.reload(); await unlock(page, 'page'); await tab.click(); await opener.click();
    assert.equal(await select.inputValue(), 'time');
    await page.keyboard.press('Escape');
    await page.locator('#settings').click(); await page.locator('#settings-tab-advanced').click();
    await page.locator('#trajectoryIntegrationAnchor').selectOption('position');
    await page.locator('#headingIntegrationAnchor').selectOption('time');
    await page.locator('#speedIntegrationAnchor').selectOption('planning');
    await page.locator('#profileApply').click(); await page.locator('#settingsDialog').waitFor({ state: 'hidden' });
    for (const [tabId, container, field, value] of [
      ['trajectorySequence', '#trajectorySequenceSwitches', '#trajectoryHelpAnchor', 'position'],
      ['heading', '#seriesSwitches', '#headingHelpAnchor', 'time'],
      ['speed', '#speedSwitches', '#speedHelpAnchor', 'planning'],
    ]) {
      await page.locator('[data-tab="' + tabId + '"]').click();
      await page.locator(container + ' .integration-help-button').first().click();
      assert.equal(await page.locator(field).inputValue(), value);
      await page.keyboard.press('Escape');
    }
    const legacy = structuredClone(exported);
    delete legacy.defaults.speedIntegrationAnchor;
    delete legacy.defaults.trajectoryIntegrationAnchor; delete legacy.defaults.headingIntegrationAnchor;
    delete legacy.bindings.timeMatchPoint;
    delete legacy.bindings.positionMatchPoint;
    for (const [document, expected] of [[legacy, 'planning'], [exported, 'time']]) {
      await page.keyboard.press('Escape');
      await page.locator('#settings').click();
      await page.locator('#profileFile').setInputFiles({ name: 'speed-profile.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(document)) });
      await page.waitForFunction(() => !document.querySelector('#profileFile').value);
      await page.locator('#profileApply').click(); await page.locator('#settingsDialog').waitFor({ state: 'hidden' });
      await opener.click(); assert.equal(await select.inputValue(), expected);
      const saved = (await settingsRecord(page, 'profile')).defaults;
      assert.equal(saved.trajectoryIntegrationAnchor, document.defaults.trajectoryIntegrationAnchor ?? 'planning');
      assert.equal(saved.headingIntegrationAnchor, document.defaults.headingIntegrationAnchor ?? 'planning');
    }
    assert.deepEqual(errors, []);
    return { width, language, recording: !!recording, savedMode: await mode(), configureRequests: 0, originSelectSizes };
  } finally { await context.close(); }
}
