import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {projectDir} from '../../../build/paths.ts';
import {localizationPoseFixture} from '../../../testing/fixtures/localization-pose.ts';
import {chooseLanguage} from './choose-option.mjs';
import {useReleaseSelectors} from './direct-entry.mjs';
import {unlock} from './login.mjs';
import {waitForSettingsRecord} from './settings-record.mjs';

useReleaseSelectors(import.meta.url);
const temp = await mkdtemp(path.join(tmpdir(), 'adpa-pose-browser-'));
const browser = await chromium.launch({channel: 'msedge', headless: true,
  env: {...process.env, XDG_CONFIG_HOME: temp, XDG_CACHE_HOME: temp}});
const failures = [];
const isolatedHtml = process.argv[2] && path.resolve(process.argv[2]);
const url = directory => pathToFileURL(isolatedHtml || path.join(projectDir, directory, 'index.html')).href;

async function setup(width, directory) {
  const context = await browser.newContext({viewport: {width, height: 930}, offline: true, hasTouch: width < 600});
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.poseQueries = 0;
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(request, ...args) {
      if (request?.kind === 'localizationPose') window.poseQueries++;
      return send.call(this, request, ...args);
    };
  });
  page.on('pageerror', error => failures.push(error.message));
  page.on('request', request => {if (/^https?:/.test(request.url())) failures.push(request.url());});
  await page.goto(url(directory));
  await unlock(page, 'page');
  return {page, context};
}

async function open(page, options) {
  const fixture = await localizationPoseFixture(options);
  const buffer = Buffer.from(await fixture.slice().arrayBuffer());
  await page.locator('#files').setInputFiles({name: fixture.name, mimeType: 'application/octet-stream', buffer});
  await page.locator('#cycleLoadStatus[data-state="ready"]').waitFor({timeout: 30000});
}

const tab = page => page.locator('[data-tab="localizationPose"]');
const plot = (page, axis) => page.locator(`svg[data-pose-axis="${axis}"]`);
const series = (page, axis, name) => plot(page, axis).locator(`[data-series^="${name}:"]`).first();
const markers = (page, axis, source) => plot(page, axis).locator(`g[data-mark-kind="nodes"][data-series^="${source}:"]`);
const selection = page => page.locator('#timelineSignalSource');
const summary = page => page.locator('#localizationPoseStatus');
const duration = (page, en = false) => page.getByRole('spinbutton', {name: en ? 'Forward window duration (s)' : '向后显示时长（s）'});
const readings = (page, axis) => page.locator(`[data-pose-readout="${axis}"]`);
const sourceReading = (page, axis, source) => readings(page, axis).locator(`[data-pose-reading-source="${source}"]`);
const shownValue = async reading => Number(await reading.locator('[data-pose-reading-value]').getAttribute('data-pose-reading-value'));
const openedReadings = (page, axis) => readings(page, axis).locator('details[open][data-pose-reading-source]');
const allSources = ['raw', 'chassis', 'localization'];
const openedSources = (page, axis) => openedReadings(page, axis).evaluateAll(items => items.map(item => item.dataset.poseReadingSource));
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const axes = ['x', 'y', 'z', 'yaw', 'pitch', 'roll'];
let maxLayoutShift = 0;

async function checkPoseDirectory(page) {
  const entries = page.locator('#analysisSectionNav a');
  await entries.nth(axes.length).waitFor();
  assert.equal(await entries.count(), 1 + axes.length);
  for (const keyboard of [false, true]) {
    for (const [index, axis] of axes.entries()) {
      const entry = entries.nth(index + 1);
      if (keyboard) await entry.press('Enter');
      else await entry.click();
      await settle(page);
      const landing = await entry.evaluate(link => {
        const target = document.getElementById(link.getAttribute('aria-controls'));
        const rect = target?.getBoundingClientRect();
        const nav = document.getElementById('analysisNavigation').getBoundingClientRect();
        const checks = [...(target?.querySelectorAll('label[data-signal] input[type="checkbox"]') ?? [])];
        return {signals: checks.map(check => check.closest('label').dataset.signal),
          active: link.getAttribute('aria-current'),
          inView: rect && rect.top >= nav.bottom - 1 && rect.bottom <= innerHeight + 1,
          clickable: checks.every(check => {
            const {x, y, width, height} = check.getBoundingClientRect();
            return document.elementFromPoint(x + width / 2, y + height / 2) === check;
          })};
      });
      assert(landing.signals.length >= 2 && landing.signals.every(signal => signal.startsWith(`localizationPose.${axis}.`)));
      assert(landing.inView && landing.clickable && landing.active === 'location', JSON.stringify({axis, keyboard, ...landing}));
    }
  }
}

async function alignPlot(page, axis) {
  await plot(page, axis).evaluate(svg => {
    const height = document.getElementById('analysisNavigation').getBoundingClientRect().height;
    window.scrollBy({top: svg.getBoundingClientRect().top - height - 14, behavior: 'instant'});
  });
  await settle(page);
}

async function geometry(page, axis, nextAxis) {
  await settle(page);
  return plot(page, axis).evaluate((svg, following) => {
    const box = svg.getBoundingClientRect();
    const readout = svg.parentElement.querySelector('[data-pose-readout]').getBoundingClientRect();
    const next = following && document.querySelector(`svg[data-pose-axis="${following}"]`).getBoundingClientRect();
    return {scrollY: window.scrollY, plotTop: box.top, plotHeight: box.height,
      readoutTop: readout.top, readoutHeight: readout.height, ...(next && {nextPlotTop: next.top})};
  }, nextAxis);
}

async function stableLayout(before, page, axis, nextAxis) {
  const after = await geometry(page, axis, nextAxis);
  for (const [name, initial] of Object.entries(before)) {
    const shift = Math.abs(initial - after[name]);
    assert(shift <= 1, `${axis} ${name} moved ${shift} CSS px`);
    maxLayoutShift = Math.max(maxLayoutShift, shift);
  }
}

try {
  const {page, context} = await setup(1440, '');
  try {
    assert.deepEqual((await page.locator('#tabs [data-tab]').evaluateAll(elements => elements.map(el => el.dataset.tab))).slice(0, 3),
      ['trajectory', 'localizationPose', 'trajectorySequence']);
    await open(page, {tilted: true, staggered: true});
    assert.equal(await selection(page).inputValue(), 'control');
    assert.deepEqual(await selection(page).locator('option').evaluateAll(options => options.map(option => option.value)),
      ['control', 'planning', 'chassis', 'localization']);
    await tab(page).click();
    assert.deepEqual(await page.locator('svg[data-pose-axis]').evaluateAll(plots => plots.map(plot => plot.dataset.poseAxis)),
      axes);
    await summary(page).filter({hasText: /0\.000000000 ～ 5\.000000000/}).waitFor();
    for (const [axis, expected] of [['x', ['raw', 'chassis', 'localization']], ['y', ['raw', 'chassis', 'localization']],
      ['yaw', ['raw', 'chassis', 'localization']], ['z', ['raw', 'localization']], ['pitch', ['raw', 'localization']], ['roll', ['raw', 'localization']]]) {
      for (const source of expected) await series(page, axis, source).waitFor({state: 'attached'});
    }
    await checkPoseDirectory(page);
    const steering = page.locator('label[data-signal="localizationPose.y.chassis"]');
    const provenance = await steering.getAttribute('data-curve-source');
    assert.match(provenance, /pose\.mcap[\s\S]*\/century\/canbus\/chassis[\s\S]*speed_mps/);
    assert.match(provenance, /bridge_4_right_wheel_angle/);
    assert.match(provenance, /位移投影用定位姿态[^\n]*\/century\/loc\/pose[\s\S]*pose\.euler_angles\.z \(rad\)/);
    await steering.getByRole('checkbox').uncheck();
    await series(page, 'y', 'chassis').waitFor({state: 'detached'});
    await steering.getByRole('checkbox').check();
    await series(page, 'y', 'chassis').waitFor({state: 'attached'});
    await summary(page).hover();
    await steering.hover();
    await page.locator('#curveSourceDetail').filter({hasText: /β = atan/}).waitFor();
    assert.match(await page.locator('#curveSourceDetail').innerText(), /bridge_4_right_wheel_angle[\s\S]*sinc/);
    await page.keyboard.press('Escape');

    const coordinate = page.locator('#coordinate');
    assert.equal(await coordinate.inputValue(), 'ego');
    const queryCount = await page.evaluate(() => window.poseQueries);
    await coordinate.selectOption('map');
    const rawX = sourceReading(page, 'x', 'raw');
    const chassisX = sourceReading(page, 'x', 'chassis');
    const integratedX = sourceReading(page, 'x', 'localization');
    const rawNodes = markers(page, 'x', 'raw').locator('circle');
    await alignPlot(page, 'x');
    const collapsed = await geometry(page, 'x', 'y');
    await rawNodes.nth(1).hover();
    await readings(page, 'x').filter({hasText: /0\.100000000/}).waitFor();
    const initial=await geometry(page,'x','y');
    assert(Math.abs(initial.plotTop-collapsed.plotTop)<=1);
    assert(initial.readoutHeight>collapsed.readoutHeight);
    assert(Math.abs(initial.readoutHeight - .35 * page.viewportSize().height) < 1);
    assert.equal(await readings(page,'y').getAttribute('data-expanded'),'false');
    assert.equal(await readings(page,'y').getAttribute('data-reading-time'),'0.100000000');
    assert.deepEqual(await openedSources(page, 'x'), allSources);
    assert(await chassisX.locator('dl').isVisible());
    assert.match(await chassisX.locator('summary').innerText(), /0\.120000000 s · 时差 \+0\.020000000 s · 近邻/);
    await stableLayout(initial, page, 'x', 'y');
    await rawNodes.nth(2).hover();
    assert.equal(await readings(page, 'x').getAttribute('data-pose-reading-time'), '0.200000000');
    await stableLayout(initial, page, 'x', 'y');

    await plot(page, 'y').press('Home');
    assert.deepEqual(await openedSources(page, 'x'), allSources);
    assert.deepEqual(await openedSources(page, 'y'), allSources);
    assert.equal(await readings(page, 'x').getAttribute('data-reading-time'), await readings(page, 'y').getAttribute('data-reading-time'));
    await page.mouse.move(4, 4);
    await alignPlot(page, 'x');
    await rawNodes.nth(2).hover();
    assert.deepEqual(await openedSources(page, 'x'), allSources);
    assert.deepEqual(await openedSources(page, 'y'), allSources);

    const rawHeader = rawX.locator('summary');
    const beforeToggle = await geometry(page, 'x', 'y');
    await rawHeader.press('Enter');
    assert.equal(await rawX.locator('dl').isVisible(), false);
    await stableLayout(beforeToggle, page, 'x', 'y');
    await rawNodes.nth(1).hover();
    assert.equal(await rawX.locator('dl').isVisible(), false);
    assert(await rawHeader.evaluate(node => document.activeElement === node));
    await rawHeader.press('Space');
    assert(await rawX.locator('dl').isVisible());
    await stableLayout(beforeToggle, page, 'x', 'y');
    await chassisX.locator('summary').click();
    await integratedX.locator('summary').click();
    assert.deepEqual(await openedSources(page, 'x'), ['raw']);
    await chassisX.locator('summary').click();
    await integratedX.locator('summary').click();
    assert.deepEqual(await openedSources(page, 'x'), allSources);
    await stableLayout(beforeToggle, page, 'x', 'y');
    assert.match(await readings(page, 'x').innerText(), /时间（s）[\s\S]*预测时长（s）[\s\S]*窗口总时长（s）/);
    assert.equal(await shownValue(rawX), 10.3);
    assert.equal(await chassisX.getAttribute('data-pose-sample-time'), '0.120000000');
    assert.match(await chassisX.innerText(), /\+0\.020000000[\s\S]*bridge_1_left_wheel_angle[\s\S]*侧偏角 β/);
    assert.match(await chassisX.innerText(), /段首地图X轴坐标[\s\S]*10\.000000 m/);
    assert.match(await chassisX.innerText(), /位移投影用定位帧[\s\S]*\/century\/loc\/pose · 0\.000000000 s · 来源序号 100[\s\S]*位移投影用实录航向/);
    assert.match(await integratedX.innerText(), /pose\.linear_velocity\.x[\s\S]*pose\.angular_velocity_vrf\.z[\s\S]*中点姿态四元数/);
    assert.match(await integratedX.innerText(), /位移投影用实录四元数[\s\S]*pose\.euler_angles\.y/);
    assert.equal(await rawX.locator('strong').innerText(), '定位输出X轴坐标');
    assert.equal(await chassisX.locator('strong').innerText(), '定位递推X轴坐标(车辆模型)');
    const xSteering = page.locator('label[data-signal="localizationPose.x.chassis"]').getByRole('checkbox');
    await xSteering.uncheck();
    assert.equal(await series(page, 'x', 'chassis').count(), 0);
    assert.equal(await chassisX.getAttribute('data-pose-sample-time'), '0.120000000');
    assert(await chassisX.locator('dl').isVisible());
    assert.match(await chassisX.locator('summary').innerText(), /图中未显示/);
    await chassisX.locator('summary').click();
    await xSteering.check();
    assert.deepEqual(await openedSources(page, 'x'), ['raw', 'localization']);
    await xSteering.uncheck();
    assert.equal(await chassisX.locator('dl').isVisible(), false);
    await chassisX.locator('summary').click();
    assert(await chassisX.locator('dl').isVisible());
    await coordinate.selectOption('ego');
    const expected = .3 * Math.cos(Math.PI / 6) - .1 * Math.sin(Math.PI / 6);
    assert(Math.abs(await shownValue(rawX) - expected) < 1e-12);
    assert.match(await rawX.innerText(), /地图值[\s\S]*10\.300000 m[\s\S]*pose\.position\.z/);
    assert(await xSteering.isChecked() === false);
    assert.equal(await page.evaluate(() => window.poseQueries), queryCount);
    await plot(page, 'x').press('Home');
    assert(Math.abs(await shownValue(rawX)) < 1e-12);
    assert.match(await page.locator('#cycleSequence').innerText(), /控制序号 200/);
    await xSteering.check();
    const xToggles = await page.locator('label[data-signal^="localizationPose.x."] input').all();
    for (const toggle of xToggles) await toggle.uncheck();
    await plot(page, 'x').press('Home');
    assert.equal(await readings(page, 'x').locator('[data-pose-reading-source]').count(), 3);
    assert.deepEqual(await openedSources(page, 'x'), allSources);
    assert.equal(await readings(page, 'x').locator('details[data-reading-hidden]').count(), 3);
    assert(Math.abs(await shownValue(rawX)) < 1e-12);
    await rawHeader.press('Enter');
    for (const toggle of xToggles) await toggle.check();
    assert.equal(await rawX.locator('dl').isVisible(), false);

    await selection(page).selectOption('localization');
    await page.locator('#cycleSequence').filter({hasText: '来源序号 100'}).waitFor();
    await page.locator('#next').click();
    await page.locator('#cycleSequence').filter({hasText: '来源序号 101'}).waitFor();
    await summary(page).filter({hasText: /0\.100000000 ～ 5\.100000000/}).waitFor();
    assert.equal(await readings(page, 'x').getAttribute('data-pose-reading-time'), null);
    assert.match(await page.locator('#timelineControlContext').innerText(), /200（时间差 0\.100000 s）/);
    await page.locator('#tabs [data-tab="trajectory"]').click();
    assert.match(await page.locator('#timelineControlContext').innerText(), /200（时间差 0\.100000 s）/);
    await tab(page).click();
    await selection(page).selectOption('planning');
    await page.locator('#cycleSequence').filter({hasText: '来源序号 301'}).waitFor();
    await selection(page).selectOption('localization');
    await page.locator('#cycleSequence').filter({hasText: '来源序号 101'}).waitFor();
    assert.equal(Number(await duration(page).inputValue()), 5);
    await duration(page).fill('0.35');
    await duration(page).press('Enter');
    await summary(page).filter({hasText: /0\.100000000 ～ 0\.450000000/}).waitFor();
    await page.getByRole('button', {name: '保存为默认时长'}).click();
    await page.getByText('已保存定位位姿默认时长。', {exact: true}).waitFor();
    await waitForSettingsRecord(page, 'profile', record => record?.defaults?.localizationPoseDurationSec === .35);

    await page.locator('#seqInput').fill('110');
    await page.locator('#seqInput').press('Enter');
    await summary(page).filter({hasText: /1\.000000000 ～ 1\.350000000/}).waitFor();
    await series(page, 'x', 'raw').waitFor({state: 'attached'});
    const ticks = await plot(page, 'x').locator('text[data-zoom-axis="x"]').allTextContents();
    assert.equal(Number(ticks[0]), 1);
    assert.equal(Number(ticks[6]), 1.35);
    await page.reload();
    await unlock(page, 'page');
    await tab(page).click();
    assert.equal(Number(await duration(page).inputValue()), .35);
  } finally { await context.close(); }

  const narrow = await setup(390, 'dist');
  try {
    const page = narrow.page;
    await chooseLanguage(page, 'en');
    await page.locator('#theme').click();
    await tab(page).click();
    await open(page, {onlyLocalization: true, simulated: true, name: 'only-localization.mcap'});
    assert.equal(await selection(page).inputValue(), 'localization');
    assert.match(await page.locator('#timelineControlContext').innerText(), /No valid control cycle/);
    await series(page, 'roll', 'raw').waitFor({state: 'attached'});
    const roll = page.locator('label[data-signal="localizationPose.roll.raw"]');
    assert.match(await roll.getAttribute('data-curve-source'), /pose\.orientation/);
    assert.match(await roll.innerText(), /Reconstructed/);
    assert.equal(await plot(page, 'x').locator('[data-series^="chassis:"]').count(), 0);
    const integration = page.locator('label[data-signal="localizationPose.x.localization"]');
    await integration.scrollIntoViewIfNeeded();
    const touch = await narrow.context.newCDPSession(page);
    await page.clock.install();
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 300);
    const box = await integration.boundingBox();
    assert(box);
    await touch.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [{x: box.x + box.width / 2, y: box.y + box.height / 2}]});
    await page.clock.runFor(1000);
    assert.equal(await page.locator('#curveSourceDetail').count(), 0);
    await page.clock.runFor(100);
    await page.locator('#curveSourceDetail').filter({hasText: /pose\.angular_velocity\.x[\s\S]*qΔ/}).waitFor();
    await touch.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
    assert(await integration.getByRole('checkbox').isChecked());
    await page.keyboard.press('Escape');
    await page.clock.resume();
    const figure = page.locator('.chart-frame:has(svg[data-pose-axis="x"])');
    await figure.locator('[data-chart-action="fullscreen"]').click();
    await figure.locator('.chart-fullscreen-legend [data-curve-source]').first().waitFor();
    const integrationLegend = figure.locator('.chart-fullscreen-legend [data-signal="localizationPose.x.localization"]');
    assert.match(await integrationLegend.getAttribute('data-curve-source'),
      /Recorded localization attitude used for displacement[^\n]*\/century\/loc\/pose[\s\S]*pose\.orientation\.qw/);
    assert(await selection(page).isVisible());
    const coordinate = page.locator('#coordinate');
    assert(await coordinate.isVisible());
    await coordinate.selectOption('map');
    const rawX = sourceReading(page, 'x', 'raw');
    const rawHeader = rawX.locator('summary');
    await markers(page, 'x', 'raw').locator('circle').nth(7).tap();
    const initial = await geometry(page, 'x');
    assert.deepEqual(await openedSources(page, 'x'), allSources);
    assert.match(await readings(page, 'x').innerText(), /Map frame/i);
    await stableLayout(initial, page, 'x');
    await rawHeader.tap();
    assert.deepEqual(await openedSources(page, 'x'), ['chassis', 'localization']);
    await stableLayout(initial, page, 'x');
    await rawHeader.tap();
    await coordinate.selectOption('ego');
    assert.match(await readings(page, 'x').innerText(), /Vehicle frame/i);
    assert(await rawX.locator('dl').isVisible());
    const integratedX = sourceReading(page, 'x', 'localization');
    assert(await integratedX.locator('dl').isVisible());
    await integratedX.locator('summary').tap();
    assert.equal(await integratedX.locator('dl').isVisible(), false);
    await integratedX.locator('summary').tap();
    assert(await integratedX.locator('dl').isVisible());
    assert(await readings(page, 'x').evaluate(element => {
      element.scrollTop = element.scrollHeight;
      return element.scrollTop > 0;
    }));
    await stableLayout(initial, page, 'x');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    assert(await figure.locator('.chart-fullscreen-legend').isHidden());
    assert(await rawX.locator('dl').isVisible());
    await page.locator('#localizationPosePage [data-guide-open="localizationPose"]').click();
    const guide = page.getByRole('dialog', {name: 'User guide'});
    await guide.getByText('Set the pose window', {exact: true}).waitFor();
    await guide.getByText('Jump to series selection', {exact: true}).waitFor();
    await guide.getByLabel('Search help', {exact: true}).fill('localizationPose.roll.raw');
    await guide.getByRole('button', {name: 'Published localization Roll angle', exact: true}).click();
    await guide.locator('[data-guide-article="localizationPose.roll.raw"]').getByText(/only-localization\.mcap[\s\S]*pose\.orientation/).waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  } finally { await narrow.context.close(); }

  const multi = await setup(1440, '');
  try {
    const page = multi.page;
    await tab(page).click();
    await open(page, {secondLocalizationChannel: true});
    await summary(page).filter({hasText: /0\.000000000 ～ 5\.000000000/}).waitFor();
    await page.locator('#coordinate').selectOption('map');
    const raw = markers(page, 'x', 'raw');
    assert.equal(await raw.count(), 2);
    await alignPlot(page, 'x');
    for (const marker of await raw.all()) {
      const identity = (await marker.getAttribute('data-series')).slice('raw:'.length);
      await marker.locator('circle').nth(5).hover();
      assert.deepEqual(await openedSources(page, 'x'), allSources.flatMap(source => [source, source]));
      const channels = await openedReadings(page, 'x').evaluateAll(cards => cards.map(c => c.dataset.poseReadingChannel));
      assert(channels.slice(0, 2).includes(identity));
      assert.deepEqual(channels.slice(0, 2), channels.slice(2, 4));
      assert.deepEqual(channels.slice(0, 2), channels.slice(4, 6));
      assert.equal(await sourceReading(page, 'x', 'raw').count(), 2);
    }
  } finally { await multi.context.close(); }

  const partial = await setup(1440, '');
  try {
    await tab(partial.page).click();
    await open(partial.page, {onlyLocalization: true, missingZ: true});
    await summary(partial.page).filter({hasText: '缺少完整自车原点（Z轴坐标），显示地图坐标。'}).waitFor();
    const coordinate = partial.page.locator('#coordinate');
    assert.equal(await coordinate.inputValue(), 'map');
    assert(await coordinate.locator('option[value="ego"]').isDisabled());
    await series(partial.page, 'x', 'raw').waitFor({state: 'attached'});
  } finally { await partial.context.close(); }
  assert.deepEqual(failures, []);
  console.log(`Localization Pose passed in offline desktop and narrow viewports. Maximum measured layout shift: ${maxLayoutShift} CSS px.`);
} finally {
  await browser.close();
  await rm(temp, {recursive: true, force: true});
}
