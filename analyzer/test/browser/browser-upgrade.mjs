import {csvParse} from 'd3-dsv';
import {samples} from '../../../build/recording-samples.ts';
import {chooseLanguage,chooseOption} from './choose-option.mjs';
import { useReleaseSelectors } from './direct-entry.mjs';
useReleaseSelectors(import.meta.url);
// Run with: npm run test:browser
import assert from 'node:assert/strict';
import { mapDom } from '../../../build/dom-names.mjs';
import { chromium } from 'playwright-core';
import zstd from '@foxglove/wasm-zstd';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectDir as root, releaseFilename } from '../../../build/paths.ts';
import { upgradeFixture } from '../../../testing/fixtures/upgrade-fixture.ts';
import { unlock } from './login.mjs';
import { checkMpcCostTable, checkRecordedMpcCosts, checkSnapshotMpcCosts } from './mpc-cost.mjs';
import { checkCilqrCost } from './cilqr-cost.mjs';
import { checkTabLayout } from './tab-layout.mjs';
import { checkRuntimeLogs } from './runtime-logs.mjs';
import { checkSettingsLeave } from './settings-leave.mjs';
import { checkTimingNavigation, checkRecordedTimingScroll } from './timing-navigation.mjs';
import { checkSectionNavigation } from './section-navigation.mjs';
import { checkMpcDiagnostics } from './mpc-diagnostics.mjs';
import { checkFaultHistory } from './fault-history.mjs';
import { checkStateNavigation } from './state-navigation.mjs';
import {checkStateBounds, checkStateDiagramLayout} from './state-diagram.mjs';
import { checkReplanTimeline } from './replan-timeline.mjs';
import { checkSpeedSeries } from './speed-series.mjs';
import { checkChartSizes, checkFloatingControls } from './chart-viewport.mjs';

const evidence = path.join(root, 'output/playwright');
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'century-analysis-ui-'));
let browser;
const observations = {};
try {
  await fs.mkdir(evidence, { recursive: true });
  const html = path.join(root, releaseFilename);
  browser = await chromium.launch({ channel: 'msedge', headless: true, env: { ...process.env, XDG_CONFIG_HOME: temp, XDG_CACHE_HOME: temp } });
  await checkSettingsLeave(browser, pathToFileURL(html).href, { width: 1440, height: 1000 }, 'zh-CN');
  await checkSettingsLeave(browser, pathToFileURL(path.join(root, 'dist', releaseFilename)).href, { width: 390, height: 844 }, 'en');
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, offline: true });
  const page = await context.newPage();
  const errors = [], network = [];
  page.on('pageerror', err => {
    errors.push(err.message);
    console.error(err.stack);
    void page.evaluate(()=>({
      page:document.querySelector('[role="tab"][aria-selected=true]')?.getAttribute('aria-label'),
      sequence:document.querySelector('#seqInput')?.value,
      focus:document.activeElement?.getAttribute('aria-label'),
      dialogs:[...document.querySelectorAll('dialog[open]')].map(d=>d.id),
    })).then(info=>console.error('Page state',info),()=>{});
  });
  page.on('request', request => { if (/^https?:/.test(request.url())) network.push(request.url()); });
  // Exercise the portable download route without a native file picker in headless mode.
  await page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }));
  await page.addInitScript(() => {
    window.cycleRequests = [];
    window.configureRequests = 0;
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(request, ...rest) {
      if (request.kind === 'cycle' || request.kind === 'cycleRaw') window.cycleRequests.push(request.kind);
      if (request.kind === 'configure') window.configureRequests++;
      return send.call(this, request, ...rest);
    };
  });
  await page.goto(pathToFileURL(html).href);
  await unlock(page, 'page');
  const speedCapture = ext => {
    const file = samples.resolve('sample-b.' + ext);
    return file && existsSync(file) ? file : undefined;
  };
  observations.sectionNavigation = [];
  observations.stateDiagrams = [];
  for (const [dir, language] of [['', 'zh-CN'], ['dist', 'en']]) {
    observations.stateDiagrams.push(await checkStateDiagramLayout(browser, pathToFileURL(path.join(root, dir, releaseFilename)).href,
      {language, screenshot: path.join(evidence, 'state-diagram-' + language + '.png')}));
  }
  for (const [dir, language, width, ext] of [['', 'zh-CN', 1440, 'mcap'], ['dist', 'en', 390, 'record']]) {
    await checkRuntimeLogs(browser, pathToFileURL(path.join(root,dir,releaseFilename)).href, { language, width, file: speedCapture(ext) });
  }
  for (const [dir, language, ext] of [['', 'zh-CN', 'mcap'], ['dist', 'en', 'record']]) {
    observations.sectionNavigation.push(await checkSectionNavigation(browser, pathToFileURL(path.join(root, dir, releaseFilename)).href, {
      language, recording: speedCapture(ext), screenshot: path.join(evidence, 'trajectory-consistency-' + language + '.png'),
      dropzoneScreenshot: path.join(evidence, 'unloaded-recording-strip-' + language + '.png'),
    }));
  }
  observations.cilqrCost = [];
  for (const [width, language, dir, ext] of [[1440, 'zh-CN', '', 'mcap'], [390, 'en', 'dist', 'record']]) {
    const recording = samples.resolve('sample-c.' + ext);
    observations.cilqrCost.push(await checkCilqrCost(browser, pathToFileURL(path.join(root, dir, releaseFilename)).href,
      { width, language, recording: recording && existsSync(recording) ? recording : undefined, producer: process.env.CILQR_COST_PROTO }));
  }
  observations.replanTimeline = [];
  for (const [width, dir, ext] of [[1440, '', 'mcap'], [390, 'dist', 'record']]) {
    const continuous = samples.resolve('sample-d.' + ext);
    const aebCapture = samples.resolve('sample-e.mcap');
    const switchCapture = samples.resolve(width === 390 ? 'sample-f.mcap' : 'sample-g.mcap');
    observations.replanTimeline.push(await checkReplanTimeline(browser, pathToFileURL(path.join(root, dir, releaseFilename)).href,
      { width, single: speedCapture(ext), continuous: continuous && existsSync(continuous) ? continuous : undefined,
        aebCapture: aebCapture && existsSync(aebCapture) ? aebCapture : undefined,
        switchCapture: switchCapture && existsSync(switchCapture) ? switchCapture : undefined,
        screenshot: path.join(evidence, 'replan-control-state-' + width + '.png') }));
  }
  observations.stateNavigation = [
    await checkStateNavigation(browser, pathToFileURL(html).href, {width:1440, language:'zh-CN',recording:speedCapture('mcap'),
      screenshot:path.join(evidence,'state-navigation.png')}),
    await checkStateNavigation(browser,pathToFileURL(path.join(root,'dist',releaseFilename)).href,{width:390,language:'en',recording:speedCapture('record'),
      screenshot:path.join(evidence,'state-navigation-mobile.png')}),
  ];
  observations.speed = [
    await checkSpeedSeries(browser, pathToFileURL(html).href, { width: 1440, language: 'zh-CN', recording: speedCapture('mcap'),
      screenshot: path.join(evidence, 'speed-integration-1248.png') }),
    await checkSpeedSeries(browser, pathToFileURL(path.join(root, 'dist', releaseFilename)).href,
      { width: 390, language: 'en', recording: speedCapture('record') }),
  ];
  const capture = samples.resolve('sample-m.mcap');
  observations.mpcDiagnostics = [
    await checkMpcDiagnostics(browser, pathToFileURL(html).href, { width: 1440, height: 1000 }, capture && existsSync(capture) ? capture : undefined,
      path.join(evidence, 'faults-toolbar-control-158.png')),
    await checkMpcDiagnostics(browser, pathToFileURL(path.join(root, 'dist', releaseFilename)).href, { width: 390, height: 844 }),
  ];
  observations.faultHistory = [
    await checkFaultHistory(browser, pathToFileURL(html).href, {
      width: 1440, language: 'zh-CN', realCapture: capture && existsSync(capture) ? capture : undefined,
    }),
    await checkFaultHistory(browser, pathToFileURL(path.join(root, 'dist', releaseFilename)).href, { width: 390, language: 'en' }),
  ];
  observations.timingNavigation = [
    await checkTimingNavigation(browser, pathToFileURL(html).href, { width: 1200, height: 760 }),
    await checkTimingNavigation(browser, pathToFileURL(path.join(root, 'dist', releaseFilename)).href, { width: 390, height: 640 }),
  ];
  assert.equal(await page.title(), '自动驾驶性能分析');
  assert.equal(await page.locator('#businessHost header h1').innerText(), '自动驾驶性能分析');
  assert.equal(await page.locator('#businessHost header h1').evaluate(el => getComputedStyle(el).fontSize), '24px');
  assert.equal(await page.locator('#businessHost header p').count(), 0);
  for (const [width, height, dropHeight] of [[844, 390, 200], [1920, 1440, 480], [1440, 1000, 400]]) {
    await page.setViewportSize({ width, height });
    assert.equal((await page.locator('#dropzone').boundingBox())?.height, dropHeight, `Drop area in ${width} × ${height}`);
  }
  const statsStart = page.locator('#statsStart'), statsEnd = page.locator('#statsEnd');
  const checkDefaultInterval = async () => {
    assert.equal(await statsStart.inputValue(), '0');
    assert.equal(await statsEnd.inputValue(), '10');
  };
  await checkDefaultInterval();
  const language = page.locator('#language'), theme = page.locator('#theme');
  assert.equal(await page.locator('html').getAttribute('lang'), 'zh-CN');
  assert.equal(await theme.getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('[data-tab="faults"]').innerText(), '故障列表');
  assert.equal(await page.locator('[data-tab="solver"]').innerText(), 'MPC分析');
  assert.equal(await page.locator('#tabs .active').innerText(), '轨迹预览');
  assert.deepEqual((await page.locator('#tabs [data-tab]').allTextContents()).slice(0, 4), ['轨迹预览', '定位位姿', '轨迹序列', '航向序列']);
  assert(await page.locator('#trajectoryPage').isVisible());
  assert(await page.locator('#headingPage').isHidden());
  const trajectoryChoices = page.locator('#trajectoryPage .series-switches .series-item');
  assert.deepEqual(await trajectoryChoices.locator('input').evaluateAll(inputs => inputs.map(input => [input.id, input.checked])), [
    ['fullPlanning', false], ['trajPlanning', true], ['trajReference', true], ['trajTarget', true],
  ].map(([id, checked]) => [mapDom(id), checked]));
  const trajectoryRowTops = await trajectoryChoices.evaluateAll(cards => cards.map(card => card.offsetTop));
  assert(trajectoryRowTops.every(top => top === trajectoryRowTops[0]));
  const trajectorySources = trajectoryChoices.locator('.quality');
  assert.deepEqual(await trajectorySources.allTextContents(), ['不可用', '不可用', '不可用', '不可用']);
  const coordinates = page.locator('#coordinate');
  assert.deepEqual(await coordinates.locator('option').evaluateAll(all => all.map(option => option.value)), ['ego', 'map']);
  assert.equal(await coordinates.inputValue(), 'ego');
  await page.locator('#settings').click();
  await unlock(page, 'settings');
  const settings = page.locator('#settingsDialog');
  const settingTabs = settings.getByRole('tab');
  const hasMascot = (await settings.locator('#settings-tab-mascot').count()) > 0;
  assert.deepEqual(await settingTabs.locator('[data-settings-key]').allTextContents(),
    hasMascot
      ? ['配置管理', '消息源与时间关联', '信号映射', '标签页显示', '看板娘', '高级配置', '日志', '第三方组件与许可']
      : ['配置管理', '消息源与时间关联', '信号映射', '标签页显示', '高级配置', '日志', '第三方组件与许可']);
  const settingPanel = () => settings.getByRole('tabpanel');
  assert.equal(await settingPanel().getAttribute('id'), mapDom('settings-profile'));
  await settingPanel().locator('#profileName').fill('离线标签验证');
  await settings.getByRole('tab', { name: '消息源与时间关联' }).click();
  await page.locator('#settingsLeaveSave').click();
  await settingPanel().locator('#sourceSettings input').first().waitFor({state: 'visible'});
  await settings.getByRole('tab', { name: '信号映射' }).click();
  await settingPanel().locator('#bindingKey').selectOption('planningDiagonal');
  await settingPanel().locator('#bindingPath').fill('diagonal_test_field');
  await settings.getByRole('tab', { name: '信号映射' }).press('ArrowDown');
  await page.locator('#settingsLeaveSave').click();
  await settings.locator('#settings-display').waitFor({state: 'visible'});
  assert.equal(await settingPanel().getAttribute('id'), mapDom('settings-display'));
  const advanced = settings.getByRole('tab', { name: '高级配置' });
  await advanced.click();
  await settingPanel().locator('#refreshJson').click();
  const settingsDraft = JSON.parse(await settingPanel().locator('#profileJson').inputValue());
  assert(!Object.hasOwn(settingsDraft, 'labels'));
  assert.equal(settingsDraft.name, '离线标签验证');
  assert.equal(settingsDraft.bindings.planningDiagonal.path, 'diagonal_test_field');
  await advanced.press('End');
  const license = settingPanel();
  assert.equal(await license.getAttribute('id'), mapDom('thirdPartyLicenses'));
  assert.equal(await settingTabs.last().getAttribute('aria-selected'), 'true');
  assert(await settings.locator('#settingsFooter').isHidden());
  assert((await license.locator('h3[data-jump="ACADO"]').innerText()).includes('ACADO'));
  assert(await settings.locator('#settingsBody').evaluate(body => body.scrollHeight > body.clientHeight));
  await settingTabs.last().press('Home');
  assert.equal(await settingPanel().locator('#profileName').inputValue(), '离线标签验证');
  await settings.getByRole('tab', { name: '信号映射' }).click();
  assert.equal(await settingPanel().locator('#bindingPath').inputValue(), 'diagonal_test_field');
  await page.locator('#settings-tab-profile').click();
  await page.locator('#profileReset').click();
  await page.locator('#profileApply').click();
  await settings.waitFor({ state: 'hidden' });
  const selectTab = key => page.locator('[data-tab="' + key + '"]').click();
  const card = (browserPage, role) => browserPage.locator('.runtime-state-card[data-component="' + role + '"]');
  const part = (browserPage, role, key) => card(browserPage, role).locator('[data-part="' + key + '"]');
  const diagramsReady=browserPage=>browserPage.waitForFunction(()=>!document.querySelector('#stateMachineCards [aria-busy="true"]'));
  const setComponents = async (browserPage, roles) => {
    const menu = browserPage.locator('#stateMachineComponent'), summary = menu.locator('summary');
    if (!await menu.evaluate(el => el.open)) await summary.click();
    for (const checkbox of await menu.locator('input[type="checkbox"]').all()) {
      await checkbox.setChecked(roles.includes(await checkbox.inputValue()));
    }
    await summary.press('Escape');
    assert(!await menu.evaluate(el => el.open));
    await diagramsReady(browserPage);
  };
  const assertCardStack = async (browserPage, expectedRoles) => {
    const layout = await browserPage.locator('#stateMachineCards').evaluate(container => {
      const { left, width } = container.getBoundingClientRect();
      const cards = [...container.children].map(card => {
        const box = card.getBoundingClientRect();
        return { role: card.dataset.component, left: box.left, width: box.width, top: box.top, bottom: box.bottom };
      });
      return { left, width, cards };
    });
    assert.deepEqual(layout.cards.map(card => card.role), expectedRoles);
    for (const [i, card] of layout.cards.entries()) {
      assert(Math.abs(card.left - layout.left) < 1 && Math.abs(card.width - layout.width) < 1, card.role + ' fills its row');
      if (i > 0) assert(card.top > layout.cards[i - 1].bottom, card.role + ' follows the preceding card');
    }
  };
  const uploadFor = (browserPage, role, name, source) => part(browserPage, role, 'stateMachineFile')
    .setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(source) });
  const waitSource = (browserPage, role, source) => browserPage.waitForFunction(([role, name]) => {
    const card=document.querySelector('.runtime-state-card[data-component="'+role+'"]');
    return card?.querySelector('[data-part="stateMachinePath"]')?.value===name &&
      card?.querySelector('[data-part="runtimeStateDiagram"]')?.getAttribute('aria-busy')!=='true';
  },[role,source]);
  const statePath = page.locator('#stateMachinePath'), stateDiagram = page.locator('#runtimeStateDiagram');
  const restoreMachine = page.locator('#clearStateMachine');
  const loadStateMachine = (name, source) => page.locator('#stateMachineFile')
    .setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(source) });
  const checkBuiltInMachine = async () => {
    assert.equal(await statePath.inputValue(), '默认控制组件状态机');
    assert(await restoreMachine.isDisabled());
    await stateDiagram.locator('svg [data-state]').first().waitFor();
    assert(await stateDiagram.isVisible());
    assert.equal(await stateDiagram.locator('[data-state]').count(), 7);
    assert.equal(await stateDiagram.locator('.state-edge').count(), 18);
    assert.equal(await page.locator('#stateMachineTransitions tr').count(), 18);
  };
  await selectTab('runtimeState');
  await checkBuiltInMachine();
  assert.deepEqual(await page.locator('#stateComponentOptions input:checked').evaluateAll(items => items.map(item => item.value)), ['control']);
  assert.equal(await page.locator('#stateMachineFigure .state-frame-kind').textContent(), 'stm');
  assert.match(await stateDiagram.locator('[data-state-activity]').first().textContent(), /^entry\s*\//);
  assert.equal(await stateDiagram.locator('.state-arrow path').evaluate(node => getComputedStyle(node).fill), 'none');
  assert.equal(await stateDiagram.locator('.is-current, .is-transition').count(), 0);
  assert.equal(await page.locator('#runtimeStateValue').innerText(), '未记录');
  await loadStateMachine('invalid.json', '{');
  await page.waitForFunction(() => document.querySelector('#stateMachineStatus').textContent.includes('JSON 语法无效'));
  await checkBuiltInMachine();
  await loadStateMachine('session.mmd', 'stateDiagram-v2\nA --> B');
  await waitSource(page, 'control', 'session.mmd');
  await setComponents(page, ['control', 'chassis']);
  await setComponents(page, ['control', 'chassis', 'planning']);
  await assertCardStack(page, ['control', 'chassis', 'planning']);
  await setComponents(page, ['chassis', 'planning']);
  await assertCardStack(page, ['chassis', 'planning']);
  await setComponents(page, ['chassis', 'planning', 'control']);
  await assertCardStack(page, ['chassis', 'planning', 'control']);
  await setComponents(page, ['planning', 'control']);
  await assertCardStack(page, ['planning', 'control']);
  assert.equal(await statePath.inputValue(), 'session.mmd');
  assert.equal(await part(page, 'planning', 'stateMachinePath').inputValue(), '默认规划组件状态机');
  assert.equal(await part(page, 'planning', 'runtimeStateSignal').innerText(), 'overtake_state');
  const planDiagram = part(page, 'planning', 'runtimeStateDiagram');
  await page.waitForFunction(()=>document.querySelector('.runtime-state-card[data-component="planning"] [data-part="runtimeStateDiagram"]')?.getAttribute('aria-busy')==='false');
  assert.equal(await planDiagram.locator('[data-state]').count(), 9);
  assert.equal(await planDiagram.locator('.state-edge').count(), 15);
  assert.equal(await planDiagram.locator('.disabled-guard').count(), 4);
  assert.equal(await planDiagram.getAttribute('data-orientation'), 'vertical');
  assert(await page.locator('#stateMachineCards marker').evaluateAll(markers => markers.length === new Set(markers.map(m => m.id)).size));
  await uploadFor(page, 'planning', 'plan.json', JSON.stringify({ title: '泊车规划', states: [{id:'P',actions:['entry / prepare']},{id:'Q'}],
    transitions: [{from:'[*]',to:'P'},{from:'P',to:'P',label:'tick'},{from:'P',to:'Q',label:'go [ready]'},{from:'Q',to:'[*]'}] }));
  await waitSource(page, 'planning', 'plan.json');
  assert.equal(await planDiagram.locator('.state-final').count(), 1);
  assert.equal(await planDiagram.locator('[data-from="P"][data-to="P"]').count(), 1);
  assert.match(await planDiagram.locator('[data-state-activity]').textContent(), /prepare/);
  await restoreMachine.click();
  await checkBuiltInMachine();
  assert.equal(await part(page, 'planning', 'stateMachinePath').inputValue(), 'plan.json');
  await page.evaluate(() => {
    const read = File.prototype.text;
    File.prototype.text = function() {
      if (this.name !== 'delayed.mmd') return read.call(this);
      return new Promise(resolve => { window.finishStateFile = () => resolve('stateDiagram-v2\nX --> Y'); });
    };
  });
  await uploadFor(page, 'planning', 'delayed.mmd', '');
  await page.waitForFunction(() => typeof window.finishStateFile === 'function');
  await setComponents(page, ['chassis']);
  assert(await part(page, 'chassis', 'runtimeStateDiagram').isHidden());
  await page.evaluate(async () => { window.finishStateFile(); await new Promise(requestAnimationFrame); });
  assert(await part(page, 'chassis', 'runtimeStateDiagram').isHidden());
  await setComponents(page, ['planning']);
  assert.equal(await part(page, 'planning', 'stateMachinePath').inputValue(), 'delayed.mmd');
  await part(page, 'planning', 'clearStateMachine').click();
  assert.equal(await planDiagram.locator('[data-state]').count(), 9);
  await setComponents(page, []);
  assert(await page.locator('#stateNoComponents').isVisible());
  assert.equal(await page.locator('.runtime-state-card').count(), 0);
  await page.reload();
  await unlock(page, 'page');
  await selectTab('runtimeState');
  await checkBuiltInMachine();
  await selectTab('trajectory');
  const analysisTabs = page.locator('#tabs [data-tab]');
  const tabOptions = page.locator('#tabVisibility input[type="checkbox"]');
  const tabOption = key => tabOptions.and(page.locator(`input[value="${key}"]`));
  const showTabOptions = async () => {
    await page.locator('#settings').click();
    await page.locator('#settings-tab-display').click();
  };
  const saveTabOptions = async () => {
    await page.locator('#profileApply').click();
    await settings.waitFor({ state: 'hidden' });
  };
  await showTabOptions();
  assert.deepEqual(await tabOptions.evaluateAll(inputs => inputs.map(input => input.value)),
    await analysisTabs.evaluateAll(tabs => tabs.map(tab => tab.dataset.tab)));
  assert.equal(await tabOptions.count(), 13);
  assert.equal(await tabOptions.and(page.locator(':checked')).count(), 13);
  await tabOption('trajectory').uncheck();
  await tabOption('faults').uncheck();
  assert.equal(await analysisTabs.filter({ hasText: '轨迹预览' }).isVisible(), true);
  await saveTabOptions();
  assert.equal(await page.locator('#tabs .active').innerText(), '定位位姿');
  assert(await page.locator('#faultsPage').isHidden());
  assert(await analysisTabs.filter({ hasText: '故障列表' }).isHidden());
  await page.reload();
  await unlock(page, 'page');
  assert.equal(await page.locator('#tabs .active').innerText(), '定位位姿');
  await showTabOptions();
  assert.equal(await tabOption('trajectory').isChecked(), false);
  assert.equal(await tabOption('faults').isChecked(), false);
  for (const input of await tabOptions.all()) await input.uncheck();
  await saveTabOptions();
  assert(await page.locator('#tabs').isHidden());
  assert(await page.locator('#noAnalysisTabs').isVisible());
  await showTabOptions();
  await tabOption('heading').check();
  await page.locator('#profileCancel').click();
  await page.locator('#settingsLeaveDiscard').click();
  assert(await page.locator('#tabs').isHidden());
  await showTabOptions();
  for (const input of await tabOptions.all()) await input.check();
  await saveTabOptions();
  assert.equal(await page.locator('#tabs .active').innerText(), '轨迹预览');
  assert(await page.locator('#noAnalysisTabs').isHidden());
  observations.tabLayout = await checkTabLayout(browser, pathToFileURL(html).href, path.join(evidence, 'upgrade-tab-layout.png'));
  const integralHelp = page.locator('#planningHeadingHelp');
  const coordinateIntegral = page.locator('#trajectorySequenceSwitches .series-item:has(#sequenceIntegratedPlanning)');
  const bodyChoice = page.locator('#seriesSwitches .series-item:has(#series-planning_integrated_body)');
  const travelChoice = page.locator('#seriesSwitches .series-item:has(#series-planning_integrated_travel)');
  await page.clock.install({ time: new Date() });
  const checkIntegrationDelay = async milliseconds => {
    for (const [tab, card, copy, formula] of [
      ['trajectorySequence', coordinateIntegral, /debug\.cilqr_data\.x0.*辛普森公式/s, /Δr = h/],
      ['heading', bodyChoice, /所选起点的车身航向/, /Δθ\(τ\) = ∫/],
      ['heading', travelChoice, /所选起点的轨迹航向/, /Δθ\(τ\) = ∫/],
      ['speed', page.locator('#speedSwitches .series-item:has(#speed-integrated)'), /按实际节点间隔递推/, /½ jᵢ Δt²/],
    ]) {
      await selectTab(tab);
      await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 500);
      await card.dispatchEvent('pointerover', { pointerType: 'mouse' });
      if (milliseconds) {
        await page.clock.runFor(milliseconds);
        assert(await integralHelp.isHidden());
        await page.clock.runFor(1);
      }
      assert(await integralHelp.isVisible());
      assert.match(await integralHelp.innerText(), copy);
      assert.match(await integralHelp.locator('pre').textContent(), formula);
      await page.keyboard.press('Escape');
      assert(await integralHelp.isHidden());
      await page.clock.resume();
    }
  };
  await checkIntegrationDelay(1000);
  const applyTooltipDelay = async (previous, value) => {
    await page.locator('#settings').click();
    await advanced.click();
    const delay = page.getByRole('spinbutton',{name:'悬停与长按提示阈值'});
    assert.equal(Number(await delay.inputValue()), Number(previous));
    await delay.fill(value);
    await page.locator('#profileApply').click();
    await settings.waitFor({state: 'hidden'});
  };
  await applyTooltipDelay('1', '0');
  await checkIntegrationDelay(0);
  await applyTooltipDelay('0', '0.8');
  await checkIntegrationDelay(800);
  await selectTab('trajectory');
  const chart = id => page.locator('#' + id);
  const axes = async id => {
    const [x, y] = await Promise.all(['x', 'y'].map(axis => chart(id).locator('text[data-zoom-axis="' + axis + '"]').allTextContents()));
    return { x, y };
  };
  const wheelAt = (id, x, y, part) => chart(id).evaluate((svg, { x, y, part }) => {
    const cursor = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM());
    const target = part ? svg.querySelector(part) : svg;
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -240, clientX: cursor.x, clientY: cursor.y });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }, { x, y, part });
  const chartButtons = id => page.locator(`button[aria-controls="${id}"].chart-fit-button`);
  const zoomToggle = id => page.locator(`button[aria-controls="${id}"][data-chart-action="zoom"]`);
  const fullscreenToggle = id => page.locator(`button[aria-controls="${id}"][data-chart-action="fullscreen"]`);
  const setZoom = async (id, enabled) => {
    const button = zoomToggle(id);
    if ((await button.getAttribute('aria-pressed')) !== String(enabled)) await button.click();
  };
  const fitButtons = id => page.locator(`button[aria-controls="${id}"][data-fit-axis]`);
  const fitButton = (id, axis) => page.locator(`button[aria-controls="${id}"][data-fit-axis="${axis}"]`);
  const checkEmptyChart = async id => {
    const svg = chart(id);
    assert(await svg.isVisible(), id + ': empty chart is on the active page');
    assert.equal(await svg.locator('g[data-series][data-mark-kind="nodes"]').count(), 0);
    assert.equal(await chartButtons(id).filter({ visible: true }).count(), 0, id + ': empty chart hides its chart buttons');
    const header = await svg.evaluate(el => {
      const row = el.parentElement.querySelector('.chart-heading');
      return { inLayout: row.getClientRects().length > 0, hasTitle: !!row.querySelector('h3, h4') };
    });
    assert.equal(header.inLayout, header.hasTitle, id + ': only titled rows occupy space above an empty chart');
  };
  const pointerAt = (id, x, y) => chart(id).evaluate((svg, { x, y }) => {
    const screen = () => new DOMPoint(x, y).matrixTransform(svg.getScreenCTM());
    const stickyBottom = document.querySelector('#analysisNavigation').getBoundingClientRect().bottom;
    window.scrollBy(0, screen().y - (Math.max(0, stickyBottom) + innerHeight) / 2);
    const p = screen();
    return { x: p.x, y: p.y };
  }, { x, y });
  const clickAt = async (id, x, y, count = 1) => {
    const point = await pointerAt(id, x, y);
    await page.mouse.click(point.x, point.y, { clickCount: count });
  };
  const reset = id => clickAt(id, 630, 200, 2);
  const checkTip = async (button,label) => {
    assert.equal(await button.getAttribute('aria-label'),label);
    const tip=page.getByRole('tooltip').filter({hasText:label});
    await tip.waitFor();
    assert((await tip.innerText()).length>label.length, 'Chart action includes an explanation');
  };
  const initialButtons = chartButtons('trajectoryChart');
  assert.deepEqual(await initialButtons.evaluateAll(items => items.map(b => [b.ariaLabel, b.disabled])),
    [['开启缩放', true], ['还原横轴', true], ['还原纵轴', true], ['还原图表', true], ['全屏显示', true]]);
  await checkEmptyChart('trajectoryChart');
  assert(await page.locator('#fitTrajectorySequence').isDisabled());
  const checkedCharts = new Set();
  observations.chartSizes = {};
  const checkZoom = async id => {
    const before = await axes(id);
    assert.equal(before.x.length, 8, id + ': x ticks and name');
    assert.equal(before.y.length, 8, id + ': y ticks and name');
    const height = Number((await chart(id).getAttribute('viewBox')).split(' ')[3]);
    await setZoom(id, false);
    assert.equal(await wheelAt(id, 630, 250), false, id + ': wheel ignored while zoom is disabled');
    assert.deepEqual(await axes(id), before, id + ': axes unchanged while zoom is disabled');
    await setZoom(id, true);
    assert.equal(await zoomToggle(id).getAttribute('aria-pressed'), 'true');
    assert(await wheelAt(id, 670, height - 70), id + ': wheel on x axis');
    const afterX = await axes(id);
    assert.notDeepEqual(afterX.x, before.x, id + ': x changed');
    assert.deepEqual(afterX.y, before.y, id + ': y stayed fixed');
    assert(await wheelAt(id, 100, 245), id + ': wheel on y axis');
    const afterY = await axes(id);
    assert.deepEqual(afterY.x, afterX.x, id + ': x stayed fixed');
    assert.notDeepEqual(afterY.y, afterX.y, id + ': y changed');
    assert(await wheelAt(id, 630, 250), id + ': wheel in plot');
    const afterBoth = await axes(id);
    assert.notDeepEqual(afterBoth.x, afterY.x, id + ': plot x changed');
    assert.notDeepEqual(afterBoth.y, afterY.y, id + ': plot y changed');
    assert.equal(await wheelAt(id, 600, 15), false, id + ': page scroll over top whitespace');
    assert.deepEqual(await axes(id), afterBoth);
    assert.deepEqual(await chartButtons(id).filter({ visible: true }).evaluateAll(items =>
      items.map(b => [b.dataset.chartAction ?? b.dataset.fitAxis, b.disabled])),
      [['zoom', false], ['x', false], ['y', false], ['both', false], ['fullscreen', false]], id + ': five visible, enabled controls');
    const start = await pointerAt(id, 100, 120);
    const scale = (await chart(id).boundingBox()).width / 1200;
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x - 88 * scale, start.y + (height - 100) * .22 * scale, { steps: 3 });
    await page.mouse.up();
    const panned = await axes(id);
    for (const axis of ['x', 'y']) {
      assert.notDeepEqual(panned[axis], afterBoth[axis], id + ': axis drag pans ' + axis);
      assert.notDeepEqual(panned[axis], before[axis], id + ': releasing drag does not reset ' + axis);
      assert(panned[axis].slice(0, -1).every(value => Number.isFinite(Number(value))), id + ': panned ticks are finite');
    }
    await fitButton(id, 'x').click();
    assert.deepEqual(await axes(id), { x: before.x, y: panned.y }, id + ': horizontal button');
    await wheelAt(id, 670, height - 70);
    const xZoom = (await axes(id)).x;
    await fitButton(id, 'y').click();
    assert.deepEqual(await axes(id), { x: xZoom, y: before.y }, id + ': vertical button');
    await wheelAt(id, 100, 245);
    const yZoom = (await axes(id)).y;
    await clickAt(id, 670, height - 70);
    assert.deepEqual(await axes(id), { x: before.x, y: yZoom }, id + ': horizontal axis click');
    await wheelAt(id, 670, height - 70);
    await clickAt(id, 100, 245);
    assert.deepEqual(await axes(id), { x: xZoom, y: before.y }, id + ': vertical axis click');
    await wheelAt(id, 630, 250);
    await setZoom(id, false);
    const locked = await axes(id);
    assert.equal(await wheelAt(id, 630, 250), false, id + ': wheel ignored after locking zoom');
    assert.deepEqual(await axes(id), locked, id + ': view stays locked after disabling zoom');
    await setZoom(id, true);
    await fitButton(id, 'both').click();
    assert.deepEqual(await axes(id), before, id + ': whole-chart button');
    await wheelAt(id, 630, 250);
    await clickAt(id, 630, 200);
    assert.notDeepEqual((await axes(id)).x, before.x, id + ': single plot click keeps zoom');
    await reset(id);
    assert.deepEqual(await axes(id), before, id + ': double-click in plot restores bounds');
    await setZoom(id, false);
    await checkFloatingControls(page, id);
    if (!checkedCharts.has(id)) observations.chartSizes[id] = await checkChartSizes(page, id);
    checkedCharts.add(id);
  };
  const ready = () => page.waitForFunction(() => document.getElementById('cycleLoadStatus').dataset.state === 'ready');
  const checkCycleFit = async (ids, followsCycle = true) => {
    await ready();
    const zoomed = [];
    for (const id of ids) {
      await setZoom(id, true);
      assert(await wheelAt(id, 630, 180), id);
      const start = await pointerAt(id, 540, 170);
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(start.x + 18, start.y + 12, { steps: 2 });
      await page.mouse.up();
      await setZoom(id, false);
      zoomed.push(await axes(id));
    }
    await page.locator('#jumpSeq').click();
    assert.deepEqual(await Promise.all(ids.map(axes)), zoomed, 'selecting the same physical cycle keeps the viewport');
    await page.locator('#next').click();
    await ready();
    const automatic = await Promise.all(ids.map(axes));
    for (const [i, id] of ids.entries()) {
      if (followsCycle) {
        assert.notDeepEqual(automatic[i].x, zoomed[i].x, id + ': new horizontal range');
        assert.notDeepEqual(automatic[i].y, zoomed[i].y, id + ': new vertical range');
      } else assert.deepEqual(automatic[i], zoomed[i], id + ': fixed window');
      await fitButton(id, 'both').click();
      if (followsCycle) assert.deepEqual(await axes(id), automatic[i], id + ': automatically fitted both axes');
    }
    await page.locator('#prev').click();
    await ready();
  };
  const wheelWithPointer = async (id, x, y, axis) => {
    await setZoom(id, true);
    const before = await axes(id);
    const point = await pointerAt(id, x, y);
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, -240);
    await page.waitForFunction(({ id, axis, expected }) =>
      [...document.querySelectorAll('#' + id + ' text[data-zoom-axis="' + axis + '"]')].map(el => el.textContent).join('|') !== expected,
    { id, axis, expected: before[axis].join('|') });
    const after = await axes(id);
    const unchanged = axis === 'x' ? 'y' : 'x';
    assert.deepEqual(after[unchanged], before[unchanged], id + ': pointer left other axis fixed');
    await reset(id);
    await setZoom(id, false);
  };
  const exported = async id => {
    const wait = page.waitForEvent('download');
    await page.locator('#' + id).click();
    const download = await wait, input = await download.createReadStream();
    const bytes = [];
    for await (const part of input) bytes.push(part);
    return Buffer.concat(bytes).toString('utf8');
  };
  const recordings = {
    'sample-a.mcap': { cycles: 29551, seq: 23278, time: '432.668490', enteredNormal: 2066, stationRms: '0.002496', controlMs: '3.662', cilqrMs: '17.794' },
    'sample-b.mcap': { cycles: 23405, seq: 22652, time: '432.606984', enteredNormal: 1248, stationRms: '0.001389', controlMs: '3.556', cilqrMs: '13.655' },
  };
  const knownFiles = Object.keys(recordings);
  const recording = process.argv[2] ? samples.input(process.argv[2]).file : knownFiles.map(samples.resolve).find(existsSync);
  assert(recording, 'Browser regression needs one of: ' + knownFiles.join(', '));
  const sampleId = samples.input(recording).name;
  const sample = recordings[sampleId];
  assert(sample, 'Expected a recording with verified regression values: ' + knownFiles.join(', '));
  const enterNormal = (sample.enteredNormal - 1) + ' → ' + sample.enteredNormal;
  observations.recording = sampleId;
  await page.locator('#files').setInputFiles(recording);
  await page.waitForFunction(count => document.querySelector('#cycleMeta').textContent.includes('/ ' + count), sample.cycles, { timeout: 60000 });
  await page.locator('#seqInput').fill(String(sample.seq));
  await page.locator('#jumpSeq').click();
  await page.waitForFunction(time => document.querySelector('#timeInput').value === time && document.querySelector('#trajectoryMode').textContent.includes('斜行'), sample.time);
  assert.equal(await coordinates.inputValue(), 'ego');
  await page.evaluate(selected => {
    window.cycleRequests.length = 0;
    window.hiddenWrites = 0;
    window.hiddenObserver = new MutationObserver(records => { window.hiddenWrites += records.length; });
    for (const panel of document.querySelectorAll('.page[hidden]')) window.hiddenObserver.observe(panel, { childList: true, subtree: true });
    for (let seq = selected + 30; seq < selected + 42; seq++) {
      document.querySelector('#seqInput').value = String(seq);
      document.querySelector('#jumpSeq').click();
    }
  }, sample.seq);
  await page.waitForFunction(seq => document.querySelector('#seqInput').value === String(seq) &&
    !document.querySelector('#trajectoryMode').textContent.includes('读取中'), sample.seq + 41);
  const burst = await page.evaluate(() => {
    window.hiddenObserver.disconnect();
    return { requests: [...window.cycleRequests], hiddenWrites: window.hiddenWrites };
  });
  assert.deepEqual(burst, { requests: ['cycle', 'cycle'], hiddenWrites: 0 });
  await page.locator('#seqInput').fill(String(sample.seq)); await page.locator('#jumpSeq').click();
  await selectTab('faults');
  assert.equal(await page.locator('#rawTree *').count(), 0);
  const rawDetails = page.locator('#faultsPage details:has(#rawTree)');
  await rawDetails.locator('summary').first().click();
  await page.locator('#rawTree').getByRole('tree').waitFor();
  assert(await page.evaluate(() => window.cycleRequests.includes('cycleRaw')));
  await rawDetails.locator('summary').first().click();
  await selectTab('trajectory');
  if (await page.locator('#trajectoryModeSettings').isHidden()) await page.locator('#trajectoryMode').hover();
  await page.locator('#trajectoryModeSettings').click();
  await page.waitForFunction(() => document.querySelector('#bindingPreview').textContent.includes('true'));
  observations.cycleBurst = burst;
  assert.equal(await settings.getByRole('tab', { name: '信号映射' }).getAttribute('aria-selected'), 'true');
  assert.equal(await settingPanel().locator('#bindingKey').inputValue(), 'planningDiagonal');
  await page.keyboard.press('Escape');
  await selectTab('heading');
  assert.match(await page.locator('#seriesSwitches label:has(#series-planning_travel)').innerText(), /规划输出轨迹航向角/);
  const sourceOrder = [
    'planning_body', 'planning_integrated_body', 'reference_body', 'target_body',
    'planning_travel', 'planning_integrated_travel', 'reference_travel', 'target_travel',
    'localization_body','lane_line_heading','planning_reference_line_heading',
  ];
  assert.deepEqual(await page.locator('#seriesSwitches input[type=checkbox]').evaluateAll(inputs => inputs.map(input => input.id)),
    sourceOrder.map(id => mapDom('series-' + id)));
  const rowTops = await page.locator('#seriesSwitches .series-item').evaluateAll(cards => cards.map(card => card.offsetTop));
  assert(rowTops.slice(0, 4).every(top => top === rowTops[0]));
  assert(rowTops.slice(4,8).every(top => top === rowTops[4]) && rowTops[4] > rowTops[0]);
  assert(rowTops.slice(8).every(top => top === rowTops[8]) && rowTops[8] > rowTops[4]);

  await bodyChoice.hover();
  assert(await integralHelp.isHidden());
  await integralHelp.waitFor({ state: 'visible' });
  assert.match(await integralHelp.innerText(), /所选起点的车身航向/);
  assert.match(await integralHelp.innerText(), /path_point\.kappa/);
  assert.match(await integralHelp.locator('pre').innerText(), /Δθ\(τ\) = ∫/);
  assert.match(await integralHelp.locator('pre').innerText(), /θ̂ᵢ₊₁ = θ̂ᵢ \+ Δθ\(h\)/);
  await integralHelp.hover();
  assert(await integralHelp.isVisible());
  await page.keyboard.press('Escape');
  assert(await integralHelp.isHidden());
  await travelChoice.hover();
  await integralHelp.waitFor({ state: 'visible' });
  assert.match(await integralHelp.innerText(), /所选起点的轨迹航向/);
  await selectTab('trajectory');
  assert(await integralHelp.isHidden());
  await selectTab('heading');
  await page.locator('#series-planning_body').focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.locator(':focus').getAttribute('id'), mapDom('series-planning_integrated_body'));
  assert.equal(await page.locator('#series-planning_integrated_body').getAttribute('aria-describedby'), mapDom('planningIntegrationDescription'));
  assert(await integralHelp.isVisible());
  await page.keyboard.press('Escape');
  assert(await integralHelp.isHidden());
  const headingViewport = page.viewportSize();
  await chooseLanguage(page,'en');
  await page.setViewportSize({ width: 420, height: 720 });
  await travelChoice.hover();
  await integralHelp.waitFor({ state: 'visible' });
  assert.match(await integralHelp.innerText(), /travel heading at the selected start/);
  await page.waitForFunction(()=>{
    const bounds=document.getElementById('planningHeadingHelp').getBoundingClientRect(), view=document.documentElement;
    return bounds.width>0 && bounds.height>0 && bounds.left>=0 && bounds.top>=0 &&
      bounds.right<=view.clientWidth && bounds.bottom<=view.clientHeight;
  },undefined,{timeout:5000});
  await page.keyboard.press('Escape');
  await page.setViewportSize(headingViewport);
  await chooseLanguage(page,'zh-CN');
  const integratedBody = chart('headingChart').locator('g[data-mark-kind="line"][data-series="planning_integrated_body"]');
  const integratedTravel = chart('headingChart').locator('g[data-mark-kind="line"][data-series="planning_integrated_travel"]');
  assert((await integratedBody.locator('path').first().getAttribute('d')).length > 0);
  assert((await integratedTravel.locator('path').first().getAttribute('d')).length > 0);
  assert.deepEqual(await chart('headingChart').locator('g[data-series][data-mark-kind="nodes"]').evaluateAll(groups => groups.map(g => g.dataset.series)), sourceOrder);
  const checkHeadingPalette = async () => {
    await page.waitForFunction(()=>document.querySelector('#headingChart')?.dataset.plotState==='ready');
    const pairs = await page.evaluate(keys => keys.map(key => {
      const selector='#headingChart g[data-series="'+key+'"]';
      const curve=document.querySelector(selector+'[data-mark-kind="line"] path') ??
          document.querySelector(selector+'[data-mark-kind="nodes"] :is(circle,path)');
      const card=document.getElementById('series-'+key).closest('label');
      const swatch=card.querySelector('svg.swatch line');
      return [curve ? getComputedStyle(curve).stroke : null,getComputedStyle(swatch).stroke,card.innerText];
    }), sourceOrder);
    assert(pairs.every(([curve,swatch,card])=>curve===swatch || curve===null && /不可用|无数据|unavailable|no data/i.test(card)),JSON.stringify(pairs));
    assert.equal(new Set(pairs.map(([,swatch])=>swatch)).size,11);
    const rgb = pairs.map(([,swatch])=>swatch.match(/\d+/g).map(Number));
    const luminance = rgb.map(channels => channels.map(channel => {
      const level = channel / 255;
      return level <= .04045 ? level / 12.92 : ((level + .055) / 1.055) ** 2.4;
    }).reduce((value, channel, i) => value + channel * [.2126, .7152, .0722][i], 0));
    const body = luminance.slice(0, 4), travel = luminance.slice(4,8);
    assert(Math.min(...body) > Math.max(...travel));
    for (const row of [body, travel]) assert(Math.max(...row) - Math.min(...row) < .07);
    return rgb.map(channels => '#' + channels.map(channel => channel.toString(16).padStart(2, '0')).join(''));
  };
  await checkHeadingPalette();
  await theme.click();
  const nightHeadingColors = await checkHeadingPalette();
  const headingSvg = await exported('headingSvg');
  assert(headingSvg.includes('自动驾驶性能分析 · '));
  for (const color of nightHeadingColors) assert(headingSvg.includes('stroke="' + color + '"'));
  for (const name of await page.locator('#seriesSwitches .series-name').allTextContents()) assert(headingSvg.includes(name));
  await theme.click();
  await page.locator('#bodyOnly').click();
  await page.waitForFunction(()=>document.querySelector('#headingChart')?.dataset.plotState==='ready');
  assert.equal(await integratedBody.count(), 1);
  assert.equal(await integratedTravel.count(), 0);
  await page.locator('#travelOnly').click();
  await page.waitForFunction(()=>document.querySelector('#headingChart')?.dataset.plotState==='ready');
  assert.equal(await integratedBody.count(), 0);
  assert.equal(await integratedTravel.count(), 1);
  const headingExport = await exported('headingCsv');
  assert.match(headingExport, /,规划输出轨迹航向角,/);
  assert.match(headingExport, /,planning_integrated_body,/);
  assert.match(headingExport, /,planning_integrated_travel/);
  const [headingHeader, ...headingRows] = headingExport.trimEnd().split('\n');
  const keyColumn = headingHeader.split(',').indexOf('series_key');
  const exportedHeadingOrder = new Set(headingRows.map(row => row.split(',')[keyColumn]));
  assert.deepEqual([...exportedHeadingOrder], sourceOrder);
  await page.locator('#showAll').click();
  await checkZoom('headingChart');
  await checkCycleFit(['headingChart']);
  await wheelWithPointer('headingChart', 635, 506, 'x');
  await setZoom('headingChart', true);
  const headingTicks = await axes('headingChart');
  assert(await wheelAt('headingChart', 106, 478));
  assert.notDeepEqual((await axes('headingChart')).x, headingTicks.x);
  assert.deepEqual((await axes('headingChart')).y, headingTicks.y);
  await reset('headingChart');
  assert(await wheelAt('headingChart', 102, 474));
  assert.notDeepEqual((await axes('headingChart')).y, headingTicks.y);
  assert.deepEqual((await axes('headingChart')).x, headingTicks.x);
  await reset('headingChart');
  const endTick = 'text[data-zoom-axis="x"][x="1160"]';
  assert(await wheelAt('headingChart', 1175, 506, endTick));
  assert.notDeepEqual((await axes('headingChart')).x, headingTicks.x);
  assert.deepEqual((await axes('headingChart')).y, headingTicks.y);
  await reset('headingChart');
  await wheelAt('headingChart', 630, 250);
  const headingY = (await axes('headingChart')).y;
  await chart('headingChart').locator(endTick).dblclick();
  assert.deepEqual(await axes('headingChart'), { x: headingTicks.x, y: headingY }, 'double-click on a tick resets only its axis');
  await wheelAt('headingChart', 670, 480);
  const headingX = (await axes('headingChart')).x;
  await chart('headingChart').locator('text[data-zoom-axis="y"]').last().click();
  assert.deepEqual(await axes('headingChart'), { x: headingX, y: headingTicks.y }, 'vertical axis name');
  await wheelAt('headingChart', 100, 245);
  const horizontalFit = fitButton('headingChart', 'x'), verticalFit = fitButton('headingChart', 'y');
  await horizontalFit.hover();
  await checkTip(horizontalFit,'还原横轴');
  await horizontalFit.focus();
  await page.keyboard.press('Tab');
  assert(await verticalFit.evaluate(el => el === document.activeElement));
  await checkTip(verticalFit,'还原纵轴');
  await page.keyboard.press('Space');
  assert.deepEqual(await axes('headingChart'), { x: headingX, y: headingTicks.y }, 'keyboard resets only vertical axis');
  await horizontalFit.press('Enter');
  assert.deepEqual(await axes('headingChart'), headingTicks);
  await wheelAt('headingChart', 630, 250);
  const corner = await axes('headingChart');
  const axisPoint = await pointerAt('headingChart', 670, 480);
  await page.mouse.move(axisPoint.x, axisPoint.y);
  await page.mouse.down();
  await page.mouse.move(axisPoint.x + 28, axisPoint.y - 18);
  await page.mouse.move(axisPoint.x, axisPoint.y);
  await page.mouse.up();
  assert.deepEqual(await axes('headingChart'), corner, 'drag returning to its starting axis does not trigger a click');
  await clickAt('headingChart', 106, 478);
  assert.deepEqual(await axes('headingChart'), { x: headingTicks.x, y: corner.y });
  await clickAt('headingChart', 102, 474);
  assert.deepEqual(await axes('headingChart'), headingTicks);
  await setZoom('headingChart', false);
  await page.locator('#hideAll').click();
  await checkEmptyChart('headingChart');
  await page.locator('#showAll').click();
  assert.equal(await fitButtons('headingChart').filter({ visible: true }).count(), 3);
  await selectTab('speed');
  await checkZoom('speedChart');
  await checkCycleFit(['speedChart']);
  const speedChoices = page.locator('#speedSwitches input');
  for (const input of await speedChoices.all()) await input.uncheck();
  await checkEmptyChart('speedChart');
  for (const input of await speedChoices.all()) await input.check();
  await selectTab('trajectory');
  assert.equal(await page.locator('[data-tab="trajectory"]').innerText(), '轨迹预览');
  assert.deepEqual(await trajectorySources.allTextContents(), ['录包', '录包', '重建', '录包']);
  const fullPlanningCard = trajectoryChoices.filter({ has: page.locator('#fullPlanning') });
  const planningCard = trajectoryChoices.filter({ has: page.locator('#trajPlanning') });
  assert.equal(await fullPlanningCard.getAttribute('data-curve-source'), await planningCard.getAttribute('data-curve-source'));
  const referenceCard = trajectoryChoices.filter({ has: page.locator('#trajReference') });
  assert.match(await referenceCard.getAttribute('data-curve-source'), /按参考匹配起点重建[\s\S]*trajectory_point/);
  for (const [id, source] of [['trajPlanning', 'planning'], ['trajReference', 'reference'], ['trajTarget', 'target']]) {
    const swatch = trajectoryChoices.filter({ has: page.locator('#' + id) }).locator('svg.swatch line');
    const curve = chart('trajectoryChart').locator('g[data-mark-kind="line"][data-series$=":' + source + '"] path').first();
    for (const attr of ['stroke','stroke-dasharray']) {
      const paint=(locator)=>locator.evaluate((el,key)=>{
        const value=getComputedStyle(el).getPropertyValue(key);
        if (key==='stroke-dasharray' && value.split(/[ ,]+/).every(part=>parseFloat(part)===0)) return 'none';
        return value;
      },attr);
      assert.equal(await paint(swatch),await paint(curve));
    }
  }
  const plannedPath = chart('trajectoryChart').locator('g[data-mark-kind="line"][data-series$=":planning"] path').first();
  const clippedPlanning = await plannedPath.getAttribute('d');
  await page.locator('#fullPlanning').check();
  await page.waitForFunction(()=>document.querySelector('#trajectoryChart')?.dataset.plotState==='ready');
  assert.notEqual(await plannedPath.getAttribute('d'), clippedPlanning);
  assert.equal(await fullPlanningCard.locator('.quality').innerText(), '录包');
  await page.locator('#fullPlanning').uncheck();
  await page.waitForFunction(()=>document.querySelector('#trajectoryChart')?.dataset.plotState==='ready');
  assert.equal(await plannedPath.getAttribute('d'), clippedPlanning);
  await selectTab('trajectorySequence');
  const sequenceCards = page.locator('#trajectorySequenceSwitches label');
  assert.deepEqual(await sequenceCards.locator('.series-name').allTextContents(), [
    '规划输出轨迹坐标', '规划积分轨迹坐标', '控制参考轨迹坐标', '控制目标轨迹坐标',
  ]);
  assert.deepEqual(await sequenceCards.locator('.quality').allTextContents(), ['录包', '重建', '重建', '录包']);
  assert.match(await sequenceCards.nth(1).getAttribute('data-curve-source'), /debug\.cilqr_data\.x0/);
  await coordinateIntegral.hover();
  await integralHelp.waitFor({ state: 'visible' });
  assert.match(await integralHelp.innerText(), /曲率变化率/);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#timeInput').inputValue(), sample.time);
  const sequenceCharts = ['trajectorySequenceChart', 'trajectoryXChart', 'trajectoryYChart'];
  const sequenceInputs = await sequenceCards.getByRole('checkbox').all();
  for (const input of sequenceInputs) await input.uncheck();
  for (const id of sequenceCharts) await checkEmptyChart(id);
  const fitSequence = page.locator('#fitTrajectorySequence');
  assert(await fitSequence.isVisible());
  assert.equal(await chart('trajectoryHeadingChart').locator('[data-series="localization_body"][data-mark-kind="line"]').count(), 1);
  await sequenceInputs[0].check();
  assert(await fitSequence.isVisible());
  for (const id of sequenceCharts) assert.equal(await fitButtons(id).filter({ visible: true }).count(), 3);
  for (const input of sequenceInputs.slice(1)) await input.check();
  await checkCycleFit(sequenceCharts);
  for (const id of sequenceCharts) {
    assert.deepEqual(await chart(id).locator('g[data-series][data-mark-kind="nodes"]').evaluateAll(groups => groups.map(g => g.dataset.series)),
      ['planning', 'integratedPlanning', 'reference', 'target']);
    await checkZoom(id);
  }
  const xAxis = await axes('trajectoryXChart'), yAxis = await axes('trajectoryYChart');
  assert.deepEqual(xAxis.x, yAxis.x);
  assert.equal(Number(xAxis.x[0]), 0);
  assert.equal(Number(xAxis.x[6]), 3);
  assert.match(xAxis.y.at(-1), /向前为正/);
  assert.match(yAxis.y.at(-1), /向左为正/);
  const integratedToggle = page.locator('#sequenceIntegratedPlanning');
  await integratedToggle.uncheck();
  for (const id of sequenceCharts) {
    await page.waitForFunction(id=>document.getElementById(id).dataset.plotState==='ready',id);
    assert.equal(await chart(id).locator('[data-series="integratedPlanning"]').count(),0);
  }
  await chooseLanguage(page,'en');
  assert.equal(await page.locator('#tabs .active').innerText(), 'Trajectory Sequences');
  assert.equal(await sequenceCards.nth(1).locator('.quality').innerText(), 'Reconstructed');
  assert.equal(await integratedToggle.isChecked(), false);
  assert.equal(await page.locator('#fitTrajectorySequence').getAttribute('aria-label'), 'Reset all four charts');
  await chooseLanguage(page,'zh-CN');
  await integratedToggle.check();
  await coordinates.selectOption('map');
  assert.equal((await axes('trajectoryXChart')).y.at(-1), '地图 X（m）');
  assert.equal((await axes('trajectoryYChart')).y.at(-1), '地图 Y（m）');
  await coordinates.selectOption('ego');
  sequenceCharts.push('trajectoryHeadingChart');
  const sequenceBounds = await Promise.all(sequenceCharts.map(axes));
  for (const id of sequenceCharts) { await setZoom(id, true); assert(await wheelAt(id, 630, 250)); await setZoom(id, false); }
  const sequenceZoom = await Promise.all(sequenceCharts.map(axes));
  await fitButton('trajectoryXChart', 'both').click();
  assert.deepEqual(await Promise.all(sequenceCharts.map(axes)), [sequenceZoom[0], sequenceBounds[1], sequenceZoom[2], sequenceZoom[3]]);
  await page.locator('#fitTrajectorySequence').click();
  assert.deepEqual(await Promise.all(sequenceCharts.map(axes)), sequenceBounds, 'page button resets all four charts');
  await page.screenshot({ path: path.join(evidence, 'upgrade-trajectory-sequence.png') });
  await selectTab('trajectory');
  assert.equal(await page.locator('#timeInput').inputValue(), sample.time);
  await coordinates.selectOption('map');
  await checkZoom('trajectoryChart');
  await page.locator('#pin').click();
  await page.locator('#next').click();
  await page.waitForFunction(seq => document.querySelector('#trajectoryLegend').textContent.includes(String(seq)), sample.seq + 1);
  await page.locator('#coordinate').selectOption('ego');
  const graph = page.locator('#trajectoryChart');
  await checkZoom('trajectoryChart');
  const egoTicks = await axes('trajectoryChart');
  assert.equal(await graph.getAttribute('viewBox'), '0 0 1200 460');
  await setZoom('trajectoryChart', true);
  assert(await wheelAt('trajectoryChart', 630, 451, 'text[data-zoom-axis="x"][y="451"]'));
  const zoomedEgoTicks = await axes('trajectoryChart');
  assert.deepEqual(zoomedEgoTicks.y, egoTicks.y);
  assert(Number(zoomedEgoTicks.x[0]) < Number(zoomedEgoTicks.x[6]));
  await graph.locator('text[data-zoom-axis="x"]').last().click();
  assert.deepEqual(await axes('trajectoryChart'), egoTicks, 'clicking the vehicle x-axis name resets the horizontal range');
  await wheelAt('trajectoryChart', 630, 220);
  await fitButton('trajectoryChart', 'both').click();
  assert.deepEqual(await axes('trajectoryChart'), egoTicks);
  await setZoom('trajectoryChart', false);

  const labels = await graph.locator('text[y="416"]').allTextContents();
  assert(Number(labels[0]) < Number(labels.at(-1)));
  const csv = await exported('trajectoryCsv');
  const svg = await exported('trajectorySvg');
  const checkPreviewNames = async (names, csvText, svgText) => {
    const cards = await trajectoryChoices.locator('.series-name').allTextContents();
    assert.deepEqual(cards.slice(1), names);
    const legend = await page.locator('#trajectoryLegend > span').allTextContents();
    assert.deepEqual(legend.map(label => label.split(' · ').at(-1)), [...names, ...names]);
    const csvSeries = new Set(csvText.trimEnd().split(/\r?\n/).slice(1).map(row => row.split(',', 1)[0]));
    assert.deepEqual([...csvSeries], legend);
    for (const label of legend) assert(svgText.includes('>' + label + '</text>'));
  };
  await checkPreviewNames(['规划期望轨迹', '控制参考轨迹', '控制目标轨迹'], csv, svg);
  assert(svg.includes('y（m，向左为正）') && svg.includes('x（m，向前为正）'));
  const trajectoryRows = csvParse(csv.replace(/^\uFEFF/,''));
  assert.deepEqual(trajectoryRows.columns.slice(0,5),['series','frame','prediction_time_s','x_m','y_m']);
  assert(trajectoryRows.every(r=>r.control_id && r.analysis_version==='2'));
  const points = trajectoryRows.filter(r=>r.series.includes(String(sample.seq+1)) && r.series.includes('控制目标轨迹'))
    .map(r=>[Number(r.x_m),Number(r.y_m)]);
  const group = graph.locator('g[data-series$=":target"][data-mark-kind="nodes"]').first();
  const circles = await group.locator('circle').evaluateAll(elements => elements.map(c => [Number(c.getAttribute('cx')), Number(c.getAttribute('cy'))]));
  assert.equal(points.length, 31); assert.equal(circles.length, 31);
  const end = points.length - 1;
  const horizontalScale = (circles[end][0] - circles[0][0]) / (points[end][0] - points[0][0]);
  const verticalScale = -(circles[end][1] - circles[0][1]) / (points[end][1] - points[0][1]);
  const lateral = trajectoryRows.filter(r=>r.x_m && r.y_m).map(r=>[Number(r.x_m),Number(r.y_m)])
    .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y)).map(([, y]) => y);
  const lateralSpan = Math.max(0.01, 1.09 * (Math.max(...lateral) - Math.min(...lateral)));
  assert(horizontalScale > 0 && Math.abs(360 / verticalScale - lateralSpan) < 1e-7);
  points.forEach(([x, y], i) => {
    assert(Math.abs(circles[i][0] - circles[0][0] - (x - points[0][0]) * horizontalScale) < 1e-7);
    assert(Math.abs(circles[i][1] - circles[0][1] + (y - points[0][1]) * verticalScale) < 1e-7);
  });
  // Move a real pointer to an unoccluded node and verify the physical values shown.
  await group.locator('circle').nth(15).evaluate(c => {
    const rect = c.getBoundingClientRect(); window.scrollBy(0, rect.top - innerHeight * .68);
  });
  await group.locator('circle').nth(15).hover({ force: true });
  const hover = await page.locator('#trajectoryHover').innerText();
  assert(hover.includes('x=' + points[15][0].toFixed(6)) && hover.includes('y=' + points[15][1].toFixed(6)), hover);
  await page.screenshot({ path: path.join(evidence, 'upgrade-trajectory.png') });
  const stroke = async (id,series) => {
    const paint=await page.waitForFunction(([id,series])=>{
      const svg=document.getElementById(id);
      const path=svg?.querySelector('g[data-mark-kind="line"][data-series="'+series+'"] path');
      return svg?.dataset.plotState==='ready' && path && getComputedStyle(path).stroke;
    },[id,series]);
    return paint.jsonValue();
  };
  const colorToken = key=>page.evaluate(key=>{
    const probe=document.createElement('span');
    probe.style.color='var('+key+')';document.body.append(probe);
    const color=getComputedStyle(probe).color; probe.remove(); return color;
  },key);
  const trajectoryPaths = suffix => graph.locator('g[data-mark-kind="line"][data-series$=":'+suffix+'"] path');
  assert.deepEqual(await trajectoryPaths('planning').evaluateAll(paths => paths.map(p=>getComputedStyle(p).stroke)),
    Array(2).fill(await colorToken('--series-planning')));
  assert.deepEqual(await trajectoryPaths('reference').evaluateAll(paths => paths.map(p=>getComputedStyle(p).stroke)),
    Array(2).fill(await colorToken('--series-reference')));
  assert.equal(new Set(await trajectoryPaths('target').evaluateAll(paths => paths.map(p => p.getAttribute('stroke-dasharray')))).size, 2);
  assert.equal(await trajectoryPaths('target').first().evaluate(p=>getComputedStyle(p).stroke),await colorToken('--series-prediction'));
  await setZoom('trajectoryChart', true);
  assert(await wheelAt('trajectoryChart', 630, 390));
  await setZoom('trajectoryChart', false);
  const savedTicks = await axes('trajectoryChart');
  const savedTime = await page.locator('#timeInput').inputValue();
  const lightPaper = await graph.locator('rect').first().evaluate(rect => getComputedStyle(rect).fill);
  await theme.click();
  const darkPaper = await graph.locator('rect').first().evaluate(rect => getComputedStyle(rect).fill);
  assert.notEqual(lightPaper, darkPaper);
  await chooseLanguage(page,'en');
  assert.equal(await page.title(), 'Autonomous Driving Performance Analysis');
  assert.equal(await page.locator('#businessHost header h1').innerText(), 'Autonomous Driving Performance Analysis');
  const englishTrajectorySvg = await exported('trajectorySvg');
  assert(englishTrajectorySvg.includes('Autonomous Driving Performance Analysis · '));
  await checkPreviewNames(['Planned trajectory', 'Control reference trajectory', 'Control target trajectory'], await exported('trajectoryCsv'), englishTrajectorySvg);
  assert.equal(await page.locator('#tabs .active').innerText(), 'Trajectory Preview');
  assert.deepEqual(await trajectorySources.allTextContents(), ['Recorded', 'Recorded', 'Reconstructed', 'Recorded']);
  assert.equal(await page.locator('[data-tab="faults"]').innerText(), 'Fault List');
  assert.equal(await page.locator('[data-tab="solver"]').innerText(), 'MPC Analysis');
  assert.equal(await page.locator('#timeInput').inputValue(), savedTime);
  assert.equal(await coordinates.inputValue(), 'ego');
  assert.equal(await page.locator('#pinList .chip').count(), 1);
  assert.deepEqual((await axes('trajectoryChart')).x.slice(0, 7), savedTicks.x.slice(0, 7));
  assert.deepEqual((await axes('trajectoryChart')).y.slice(0, 7), savedTicks.y.slice(0, 7));
  const configureBefore = await page.evaluate(() => window.configureRequests);
  const ticksBeforeLayout = await axes('trajectoryChart');
  await showTabOptions();
  assert.equal(await settingTabs.filter({ hasText: 'Tab visibility' }).getAttribute('aria-selected'), 'true');
  await page.getByRole('button', { name: 'Move up MPC Analysis' }).press('Enter');
  const runtimeLabel=await page.locator('#tabVisibility input[value="runtimeState"]').evaluate(input=>input.closest('label').innerText.trim());
  await chooseOption(page,page.getByLabel('Startup tab',{exact:true}),'runtimeState',runtimeLabel);
  await page.locator('#settings-tab-licenses').click();
  await page.locator('#settingsLeaveSave').click();
  await page.locator('#thirdPartyLicenses').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#tabs .active').getAttribute('data-tab'), 'trajectory');
  assert.equal(await page.locator('#tabs [data-tab]').last().getAttribute('data-tab'), 'cilqrCost');
  assert.equal(await page.locator('#timeInput').inputValue(), savedTime);
  assert.equal(await coordinates.inputValue(), 'ego');
  assert.equal(await page.locator('#pinList .chip').count(), 1);
  assert.deepEqual(await axes('trajectoryChart'), ticksBeforeLayout);
  await showTabOptions();
  await saveTabOptions();
  await showTabOptions();
  await tabOption('trajectory').uncheck();
  await saveTabOptions();
  assert.equal(await page.locator('#tabs .active').innerText(), 'Localization Pose');
  assert(await page.locator('#trajectoryPage').isHidden());
  await showTabOptions();
  await tabOption('trajectory').check();
  await page.getByRole('button', { name: 'Move down MPC Analysis' }).click();
  const previewLabel=await tabOption('trajectory').evaluate(input=>input.closest('label').innerText.trim());
  await chooseOption(page,page.locator('#startupTab'),'trajectory',previewLabel);
  await saveTabOptions();
  await selectTab('trajectory');
  assert.equal(await page.locator('#timeInput').inputValue(), savedTime);
  assert.equal(await page.locator('#pinList .chip').count(), 1);
  assert.deepEqual((await axes('trajectoryChart')).x.slice(0, 7), savedTicks.x.slice(0, 7));
  assert.deepEqual((await axes('trajectoryChart')).y.slice(0, 7), savedTicks.y.slice(0, 7));
  observations.tabVisibility = { defaultCount: 13, persisted: true, allHidden: true, cancelRestores: true, preservesRecordingView: true };
  observations.tabLayout.configureRequestsOnRealRecording = await page.evaluate(() => window.configureRequests) - configureBefore;
  assert.equal(observations.tabLayout.configureRequestsOnRealRecording, 0);
  assert.match(await page.locator('#trajectoryMode').innerText(), /Crab/);
  const darkFit = fitButton('trajectoryChart', 'x');
  await darkFit.hover();
  await checkTip(darkFit,'Reset horizontal axis');
  assert(await darkFit.evaluate(b => getComputedStyle(b.querySelector('svg')).stroke === getComputedStyle(b).color));
  await setZoom('trajectoryChart', true);
  await wheelAt('trajectoryChart', 100, 245);
  await setZoom('trajectoryChart', false);
  await fitButton('trajectoryChart', 'y').click();
  const darkSvg = await exported('trajectorySvg');
  const chartPaper = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--chart-paper').trim());
  assert(darkSvg.includes('fill="' + chartPaper + '"'));
  assert.match(darkSvg, /stroke="#69d9a0"/);
  assert(darkSvg.includes('positive forward') && !darkSvg.includes('var(--'));
  const exportedTicks = await page.evaluate(xml => {
    const svg = new DOMParser().parseFromString(xml, 'image/svg+xml');
    return Object.fromEntries(['x', 'y'].map(axis => [axis,
      [...svg.querySelectorAll(`text[data-zoom-axis="${axis}"]`)].map(node => node.textContent)]));
  }, darkSvg);
  assert.deepEqual(exportedTicks, await axes('trajectoryChart'), 'SVG retains partially reset viewport');
  assert(!darkSvg.includes('chart-fit-button') && !darkSvg.includes('data-fit-axis') && !darkSvg.includes('data-chart-action'));
  if (await page.locator('#trajectoryModeSettings').isHidden()) await page.locator('#trajectoryMode').hover();
  await page.locator('#trajectoryModeSettings').click();
  assert.equal(await settingPanel().locator('#bindingPath').inputValue(), 'need_diagonal');
  assert.equal(await settingPanel().locator('#bindingLabel').inputValue(), 'Trajectory mode (normal / crab)');
  assert.equal(await settingPanel().locator('#bindingSource').inputValue(), 'planning');
  await settingTabs.filter({ hasText: 'Advanced' }).click();
  await settingPanel().locator('#refreshJson').click();
  const englishDraft = JSON.parse(await settingPanel().locator('#profileJson').inputValue());
  assert.equal(englishDraft.bindings.planningDiagonal.label, '轨迹模式（普通 / 斜行）');
  assert.equal(englishDraft.bindings.planningDiagonal.path, 'need_diagonal');
  await page.keyboard.press('Escape');
  await page.screenshot({ path: path.join(evidence, 'upgrade-trajectory-dark.png') });
  await chooseLanguage(page,'zh-CN');
  await theme.click();
  assert.deepEqual(await axes('trajectoryChart'), savedTicks);
  await fitButton('trajectoryChart', 'both').click();
  observations.ego = { physicalCsvNodes: points.length, horizontalScale, verticalScale, hover };
  await selectTab('solver');
  await page.locator('#mpcCostValues').waitFor({state:'visible'});
  assert.equal(await page.locator('#mpcCostIteration').inputValue(),'recorded');
  assert(await page.locator('#mpcCostIteration').isDisabled());
  const loggedMpc = JSON.parse(await exported('solverExport'));
  assert.equal(String(loggedMpc.recorded.cycle.seq),await page.locator('#seqInput').inputValue());
  assert.equal(loggedMpc.trace,undefined);
  assert(Number.isFinite(loggedMpc.recorded.summary.objective));
  assert((await exported('solverSvg')).includes('MPC'));
  await checkZoom('solverChart');
  await checkCycleFit(['solverChart']);
  await page.locator('#solverRun').click();
  await page.waitForFunction(() => document.querySelector('#mpcCostIteration').value !== 'recorded' && !document.querySelector('#mpcCostIteration').disabled);
  await chart('solverChart').locator('g[data-series][data-mark-kind="nodes"]').first().waitFor();
  await checkZoom('solverChart');
  assert.equal(await stroke('solverChart', '控制目标（录包）'),await colorToken('--series-prediction'));
  assert.equal(await stroke('solverChart', '复算控制目标'),await colorToken('--series-prediction'));
  observations.mpcCosts = await checkMpcCostTable(page, JSON.parse(await exported('solverExport')));
  assert.match(await page.locator('#solverLegend').innerText(), /Recomputed control target/);
  assert.match(await page.locator('#solverResult').innerText(), /Solver status/);
  assert((await exported('solverSvg')).includes('MPC Analysis · '));
  await chooseLanguage(page,'zh-CN');
  await selectTab('heading');
  await page.locator('#estimateTargetTravel').check();
  await selectTab('statistics');
  for (const name of ['纵向位置偏差', '横向位置偏差', '速度误差', '加速度误差', '前轴转角误差（°，含模型估算 30 点', '后轴转角误差（°，含模型估算 30 点']) {
    assert.equal(await page.locator('#horizonStats tr').filter({ hasText: name }).locator('td').nth(1).innerText(), '31', name);
  }
  assert.equal(await page.locator('#horizonStats tr').filter({ hasText: '前轴转角误差（°，有求解依据' }).locator('td').nth(1).innerText(), '1');
  await checkDefaultInterval();
  await page.locator('#statsRun').click();
  await page.waitForFunction(() => document.querySelector('#rangeStatus').textContent.includes('0.000000 ～ 10.000000 s'));
  await statsStart.fill('430');
  await statsEnd.fill('450');
  await page.locator('#statsRun').click();
  await page.waitForFunction(() => document.querySelector('#rangeStatus').textContent.includes('1000 个控制周期'));
  assert.equal(await stroke('wheelTimeChart', 'frontCommand'),await colorToken('--series-reference'));
  assert.equal(await stroke('wheelTimeChart', 'rearReference'),await colorToken('--series-reference'));
  assert.equal(await stroke('wheelTimeChart', 'frontFeedback'),await colorToken('--series-measured'));
  assert.equal(await stroke('bodyTimeChart', 'rawBody'),await colorToken('--series-measured'));
  await chooseLanguage(page,'en');
  assert.match(await page.locator('#rangeStatus').innerText(), /1000 control cycles/);
  assert.match(await page.locator('#rangeStats').innerText(), /Front axle speed error/);
  assert.match(await page.locator('#horizonStats').innerText(), /Longitudinal position deviation/);
  await chooseLanguage(page,'zh-CN');
  const rangeStats = await page.locator('#rangeStats tr').allTextContents();
  assert.equal(rangeStats.length, 17);
  assert((await page.locator('#rangeStats tr').filter({ hasText: '里程误差' }).locator('td').allTextContents()).includes(sample.stationRms));
  assert.equal(await page.locator('#rangeStats tr').filter({ hasText: '前轴车速误差' }).locator('td').nth(1).innerText(), '0');
  const results = JSON.parse(await exported('statsExport'));
  assert.equal(results.metrics.length, 16); assert.equal(results.samples.length, 1000);
  const statsCsv = await exported('statsCsv');
  assert(statsCsv.includes('frontCommandRateError') && statsCsv.includes('rearSpeedError'));
  const combined = await exported('statsSvg');
  assert(combined.includes('里程与横向误差') && combined.includes('前后轴转角变化率误差'));
  const updateRows = page.locator('#referenceUpdates tr'), updateDetails = page.locator('details:has(#referenceUpdates)');
  assert.equal(await updateRows.count(), 0);
  await updateDetails.locator('summary').click();
  await page.waitForFunction(n => document.querySelectorAll('#referenceUpdates tr').length === n, results.referenceUpdates.length + 1);
  await updateDetails.locator('summary').click();
  await page.waitForFunction(() => !document.querySelector('#referenceUpdates tr'));

  const fullPlot = await page.evaluate(xml => {
    const line = new DOMParser().parseFromString(xml,'image/svg+xml')
      .querySelector('[clip-path="url(#errorTimeChart-clip)"] [data-mark-kind="line"][data-series="bodyError"] path');
    const svg = line.closest('svg');
    return {path:line.getAttribute('d'),width:Number(svg.getAttribute('width')),height:Number(svg.getAttribute('height'))};
  },combined);
  const fullPath = fullPlot.path;
  const nodes = [...fullPath.matchAll(/[ML]\s*([-\d.e+]+,[-\d.e+]+)/gi)].map(match => match[1]);
  assert.equal(nodes.length, results.samples.length);
  await page.setViewportSize({ width: 400, height: 800 });
  await page.waitForFunction(n => document.querySelector('#errorTimeChart [data-series="bodyError"] path')
    .getAttribute('d').match(/[ML]/g).length < n, nodes.length);
  const exactHover = await page.locator('#errorTimeChart').evaluate((svg, { nodes, times, fullPlot }) => {
    const line=svg.querySelector('[data-mark-kind="line"][data-series="bodyError"] path'), chart=line.closest('svg');
    const sx=Number(chart.getAttribute('width'))/fullPlot.width, sy=Number(chart.getAttribute('height'))/fullPlot.height;
    const visibleX=new Set([...line.getAttribute('d').matchAll(/[ML]\s*([-\d.e+]+),/gi)].map(m=>Number(m[1]).toFixed(3)));
    for (let i = 1; i < nodes.length - 1; i++) {
      const [x,y]=nodes[i].split(',').map(Number);
      if (visibleX.has((x*sx).toFixed(3))) continue;
      const cursor=new DOMPoint(x*sx,y*sy).matrixTransform(line.getScreenCTM());
      svg.dispatchEvent(new PointerEvent('pointermove', { clientX:cursor.x, clientY:cursor.y }));
      if (document.querySelector('#errorTimeHover').textContent.includes('x=' + times[i].toFixed(6))) return true;
    }
    return false;
  }, { nodes, times: results.samples.map(row => row.time), fullPlot });
  assert(exactHover, 'hover resolves a recorded sample omitted from the narrow screen path');
  const narrowSvg = await exported('statsSvg');
  const narrowPath = await page.evaluate(xml => new DOMParser().parseFromString(xml, 'image/svg+xml')
    .querySelector('[clip-path="url(#errorTimeChart-clip)"] [data-mark-kind="line"][data-series="bodyError"] path').getAttribute('d'), narrowSvg);
  assert.equal(narrowPath, fullPath);
  observations.denseChart = { fullNodes: nodes.length, exactHover, deferredRows: results.referenceUpdates.length };
  await page.setViewportSize({ width: 1440, height: 1000 });

  const buttons = page.locator('#statisticsPage button[data-fit-axis="both"]');
  assert.equal(await buttons.count(), 9);
  const statisticCharts = await buttons.evaluateAll(list => list.map(button => button.getAttribute('aria-controls')));
  for (const id of statisticCharts) await checkZoom(id);
  await checkCycleFit(statisticCharts, false);
  assert.equal(checkedCharts.size, 16);
  const ticks = async id => (await axes(id)).x;
  const zoom = async id => { await setZoom(id, true); assert(await wheelAt(id, 630, 510)); await setZoom(id, false); };
  const baseDistance = await ticks('distanceErrorChart'), baseSpeed = await ticks('speedErrorChart');
  await zoom('distanceErrorChart'); await zoom('speedErrorChart');
  assert.notDeepEqual(await ticks('distanceErrorChart'), baseDistance);
  const zoomSpeed = await ticks('speedErrorChart');
  assert.notDeepEqual(zoomSpeed, baseSpeed);
  await fitButton('distanceErrorChart', 'both').click();
  assert.deepEqual(await ticks('distanceErrorChart'), baseDistance);
  assert.deepEqual(await ticks('speedErrorChart'), zoomSpeed);
  const sticky = async () => page.evaluate(() => {
    window.scrollTo(0, 3000);
    const a = document.querySelector('#timelinePanel').getBoundingClientRect(), b = document.querySelector('#tabs').getBoundingClientRect();
    return { timelineTop: a.top, timelineBottom: a.bottom, tabsTop: b.top, tabsBottom: b.bottom, height: innerHeight };
  });
  const desktop = await sticky();
  await page.setViewportSize({ width: 540, height: 720 });
  // ResizeObserver switches the workspace before React has reflowed the tab
  // strip. Wait for an actual horizontal row before measuring the sticky area.
  await page.waitForFunction(() => {
    const workspace = document.querySelector('#analysisWorkspace');
    const [first, second] = document.querySelectorAll('#tabs [role="tab"]');
    if (workspace?.dataset.tabPlacement !== 'top' || !first || !second) return false;
    const a = first.getBoundingClientRect(), b = second.getBoundingClientRect();
    return a.width > 0 && b.width > 0 && Math.abs(a.top - b.top) < 1 && b.left > a.left;
  }, undefined, {timeout: 5000});
  const narrow = await sticky();
  await wheelWithPointer('errorTimeChart', 73, 250, 'y');
  await checkZoom('errorTimeChart');
  observations.axisZoom = { charts: [...checkedCharts], trajectoryMapAndEgo: true, pointerOnNarrowYAxis: true };
  for (const r of [desktop, narrow]) assert(r.timelineTop >= 0 && r.timelineBottom <= r.tabsTop + 1 && r.tabsBottom < r.height, JSON.stringify(r));
  await page.screenshot({ path: path.join(evidence, 'upgrade-sticky-narrow.png') });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.locator('#statsWindow').selectOption('10');
  await checkCycleFit(statisticCharts);
  await page.locator('#statsWindow').selectOption('1');
  await page.locator('#seqInput').fill(String(sample.seq)); await page.locator('#jumpSeq').click();
  const centered = (Number(sample.time) - 0.5).toFixed(6) + ' ～ ' + (Number(sample.time) + 0.5).toFixed(6);
  await page.waitForFunction(range => document.querySelector('#rangeStatus').textContent.includes(range), centered);
  assert.deepEqual(await page.locator('#statsWindow option').evaluateAll(a => a.map(o => o.value)), ['custom', '0.1', '0.3', '1', '3', '10']);
  await page.locator('#statsWindow').selectOption('0.1');
  for (const offset of [9, 11, 12]) { await page.locator('#seqInput').fill(String(sample.seq + offset)); await page.locator('#jumpSeq').click(); }
  await page.waitForFunction(seq => {
    const center = Number(document.querySelector('#timeInput').value), status = document.querySelector('#rangeStatus').textContent;
    return document.querySelector('#seqInput').value === String(seq) && status.includes('个控制周期') &&
      Math.abs(Number(document.querySelector('#statsStart').value) - (center - .05)) < 1e-6 &&
      status.includes(Number(document.querySelector('#statsEnd').value).toFixed(6));
  }, sample.seq + 12);
  const quick = JSON.parse(await exported('statsExport'));
  assert(Math.abs(quick.end - quick.start - .1) < 1e-8); assert(quick.count > 2 && !quick.spectra.length);
  await checkEmptyChart('spectrumChart');
  assert.equal(await fitButtons('errorTimeChart').filter({ visible: true }).count(), 3);
  observations.statistics = { metrics: results.metrics.length, charts: await buttons.count(), desktop, narrow, quickCount: quick.count };
  assert.deepEqual(await page.locator('#tabs [data-tab]').evaluateAll(tabs=>{
    const index=tabs.findIndex(tab=>tab.dataset.tab==='statistics');
    return tabs.slice(index+1,index+3).map(tab=>tab.textContent);
  }),
    ['运行状态', '运行耗时']);
  await selectTab('runtimeState');
  const transition = page.locator('#runtimeStateTransition');
  await checkBuiltInMachine();
  assert.equal(await page.locator('#runtimeStateValue').innerText(), '正常');
  await page.locator('#seqInput').fill(String(sample.enteredNormal));
  await page.locator('#jumpSeq').click();
  assert.match(await transition.innerText(), /启动中 → 正常/);
  assert((await transition.innerText()).includes(enterNormal));
  assert.equal(await page.locator('#runtimeStateRaw').innerText(), 'MPC_CONTROLLER_STATE_NORMAL');
  const activeState = stateDiagram.locator('[aria-current="true"]'), activeEdge = stateDiagram.locator('.state-edge.is-transition');
  assert.equal(await activeState.getAttribute('data-state'), 'NORMAL');
  assert.equal(await activeEdge.getAttribute('data-from'), 'STARTING');
  assert.equal(await activeEdge.getAttribute('data-to'), 'NORMAL');
  assert.match(await page.locator('#stateMachineTransitions tr.is-transition').innerText(), /最长驻留时间/);
  await page.locator('#stateMachineFigure').screenshot({ path: path.join(evidence, 'upgrade-builtin-mpc-state.png') });
  await setComponents(page, ['control', 'planning', 'chassis']);
  assert.equal(await part(page, 'chassis', 'stateMachinePath').inputValue(), '录包观测的状态与跳转');
  assert.equal(await part(page, 'chassis', 'runtimeStateSignal').innerText(), 'driving_mode');
  assert.equal(await part(page, 'chassis', 'runtimeStateDiagram').locator('.is-current').getAttribute('data-state'), 'COMPLETE_AUTO_DRIVE');
  assert.equal(await part(page, 'planning', 'runtimeStateRaw').innerText(), '—');
  assert.equal(await planDiagram.locator('.is-current, .is-transition').count(), 0);
  assert.equal(await page.locator('#runtimeStateValue').innerText(), '正常');
  assert.equal(await page.locator('#seqInput').inputValue(), String(sample.enteredNormal));
  assert.equal(await activeEdge.getAttribute('data-from'), 'STARTING');
  await setComponents(page, ['control', 'planning']);
  await chooseLanguage(page,'en');
  assert.equal(await statePath.inputValue(), 'Default control component state machine');
  await page.waitForFunction(()=>!document.querySelector('#stateMachineCards [aria-busy="true"]'));
  assert.equal(await part(page, 'planning', 'stateMachinePath').inputValue(), 'Default planning component state machine');
  assert.doesNotMatch(await planDiagram.textContent(), /\p{Script=Han}/u);
  assert.doesNotMatch(await part(page,'planning','stateMachineTransitions').textContent(), /\p{Script=Han}/u);
  assert.match(await activeEdge.textContent(), /maximum dwell time/);
  assert.doesNotMatch(await page.locator('#stateMachineTransitions').innerText(), /\p{Script=Han}/u);
  assert.doesNotMatch(await stateDiagram.textContent(), /\p{Script=Han}/u);
  await theme.click();
  await page.setViewportSize({ width: 1440, height: 2200 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await assertCardStack(page, ['control', 'planning']);
  await page.locator('#runtimeStatePage').screenshot({ path: path.join(evidence, 'upgrade-component-uml-stacked-dark.png') });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await theme.click();
  await chooseLanguage(page,'zh-CN');
  await setComponents(page, ['control']);
  await loadStateMachine('state.json', JSON.stringify({ states: [{id:'STARTING'}, {id:'NORMAL'}], transitions: [{from:'NORMAL',to:'STARTING'}] }));
  await waitSource(page, 'control', 'state.json');
  assert.equal(await stateDiagram.locator('[data-state]').count(), 2);
  assert.match(await page.locator('#stateMachineMatch').innerText(), /未定义此录包跳转/);
  const diagrams = [
    'stateDiagram-v2\naccTitle: 控制生命周期\nstate "启动中" as STARTING\nstate "跟踪" as NORMAL\nOFF\n[*] --> OFF\nSTARTING --> NORMAL : 误差收敛',
    'stateDiagram-v2\nOFF --> STARTING\nNORMAL --> OFF : 退出',
    'stateDiagram-v2\nB --> H : 精确停车',
  ].map(diagram => '```mermaid\n' + diagram + '\n```').join('\n\n');
  await loadStateMachine('state.md', diagrams);
  await waitSource(page, 'control', 'state.md');
  assert.equal(await stateDiagram.locator('[data-state]').count(), 4);
  assert.equal(await stateDiagram.locator('.state-edge').count(), 4);
  assert.equal(await stateDiagram.locator('[aria-current="true"]').getAttribute('data-state'), 'NORMAL');
  assert.equal(await stateDiagram.locator('.state-edge.is-transition').getAttribute('data-from'), 'STARTING');
  assert.equal(await stateDiagram.locator('.state-edge.is-transition').getAttribute('data-to'), 'NORMAL');
  assert.match(await page.locator('#stateMachineTransitions tr.is-transition').innerText(), /误差收敛/);
  await page.screenshot({ path: path.join(evidence, 'upgrade-runtime-state.png') });
  const statePicker = page.locator('#stateMachineDefinition');
  assert.equal(await statePicker.locator('option').count(), 2);
  await statePicker.selectOption('1');
  assert.match(await page.locator('#stateMachineMatch').innerText(), /未定义此录包状态/);
  await statePicker.selectOption('0');
  await loadStateMachine('invalid.json', '{');
  await page.waitForFunction(() => document.querySelector('#stateMachineStatus').textContent.includes('JSON 语法无效'));
  assert.equal(await statePath.inputValue(), 'state.md');
  assert.equal(await stateDiagram.locator('.state-edge.is-transition').count(), 1);
  await chooseLanguage(page,'en');
  assert.match(await transition.innerText(), /State transition Starting → Normal/);
  assert.match(await page.locator('#stateMachineTransitions tr.is-transition').innerText(), /误差收敛/);
  await chooseLanguage(page,'zh-CN');
  await restoreMachine.click();
  await checkBuiltInMachine();
  assert.equal(await activeEdge.getAttribute('data-from'), 'STARTING');
  assert.equal(await activeEdge.getAttribute('data-to'), 'NORMAL');
  assert((await transition.innerText()).includes(enterNormal));
  assert(await page.locator('#stateMachinePicker').isHidden());
  await page.locator('#next').click();
  assert.match(await transition.innerText(), /与上一周期状态相同/);
  assert.equal(await stateDiagram.locator('.state-edge.is-transition').count(), 0);
  assert.equal(await page.locator('#runtimeStateValue').innerText(), '正常');
  observations.runtimeState = { transition: enterNormal, builtInDirections: 18, jsonAndMermaid: true, restored: true };
  observations.integrationHelp = { tooltips: 4, defaultMs: 1000, configuredMs: 800, zeroDelay: true };
  await page.locator('#seqInput').fill(String(sample.seq + 12));
  await page.locator('#jumpSeq').click();
  await selectTab('timing');
  await page.waitForFunction(() => document.querySelector('#timingStatus').textContent.includes('项耗时'));
  observations.recordedTimingScroll = await checkRecordedTimingScroll(page);
  const timingMode = page.locator('#timingChartMode'), timingFigures = page.locator('#timingFigures');
  const firstTiming = await timingFigures.locator('.timing-figure svg[aria-label]').first().getAttribute('id');
  await checkCycleFit([firstTiming]);
  await timingMode.selectOption('compare');
  await checkCycleFit(['timingChart']);
  await timingMode.selectOption('components');
  await page.locator('#timingStart').fill('430');
  await page.locator('#timingEnd').fill('450');
  await page.locator('#timingRun').click();
  await page.waitForFunction(() => document.querySelector('#timingStatus').textContent.includes('430.000000 ～ 450.000000 s · 28 项耗时'));
  const controlTiming = page.locator('#timingComponents tr').filter({ hasText: 'latency_stats.total_time_ms' });
  assert.equal(await controlTiming.locator('td').nth(4).innerText(), '1000');
  assert.equal(await controlTiming.locator('td').nth(5).innerText(), sample.controlMs);
  const planningRow = page.locator('#timingComponents tr').filter({ hasText: '规划' });
  assert((await planningRow.innerText()).includes('本时窗未记录耗时'));
  const cilqrTiming = page.locator('#timingPlanning tr').filter({ hasText: 'CILQR 执行总耗时' });
  assert.equal(await cilqrTiming.locator('td').nth(4).innerText(), '200');
  assert.equal(await cilqrTiming.locator('td').nth(5).innerText(), sample.cilqrMs);
  const mpcTiming = page.locator('#timingControl tr').filter({ hasText: 'MPC 优化累计（含重试）' });
  assert.equal(await mpcTiming.locator('td').nth(4).innerText(), '1000');
  await cilqrTiming.getByRole('checkbox').check();
  assert.equal(await timingMode.inputValue(), 'components');
  const componentChart = component => timingFigures.locator(`[data-component="${component}"] svg[aria-label]`);
  assert.equal(await timingFigures.locator('.timing-figure').count(), 2);
  assert.equal(await componentChart('控制').locator('g[data-series][data-mark-kind="nodes"]').count(), 1);
  assert.equal(await componentChart('规划').locator('g[data-series][data-mark-kind="nodes"]').count(), 1);
  await checkZoom(await componentChart('控制').getAttribute('id'));
  await checkZoom(await componentChart('规划').getAttribute('id'));
  await checkCycleFit(await timingFigures.locator('.timing-figure svg[aria-label]').evaluateAll(items => items.map(svg => svg.id)), false);
  assert(await timingFigures.evaluate(el => !!(document.querySelector('#timingControl').compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)));
  await timingMode.selectOption('compare');
  assert.equal(await chart('timingChart').locator('g[data-series][data-mark-kind="nodes"]').count(), 2);
  await checkZoom('timingChart');
  await chooseLanguage(page,'en');
  assert.equal(await timingMode.inputValue(), 'compare');
  assert.match(await page.locator('#timingStatus').innerText(), /28 timing metrics/);
  await fitButton('timingChart', 'both').hover();
  await checkTip(fitButton('timingChart', 'both'),'Reset chart');
  assert.match(await timingFigures.innerText(), /Total CILQR execution time/);
  await chooseLanguage(page,'zh-CN');
  await timingMode.selectOption('components');
  assert.equal(await timingFigures.locator('.timing-figure').count(), 2);
  observations.timing = { controlSamples: 1000, cilqrSamples: 200, comparedSeries: 2 };
  observations.axisZoom.charts = [...checkedCharts];
  await selectTab('faults');
  const checkSourceLayout = async () => {
    const box = await page.locator('.fault-source-row').evaluate(row => {
      const bounds = selector => row.querySelector(selector).getBoundingClientRect();
      return {
        rowRight: row.getBoundingClientRect().right,
        sourceTop: bounds('#faultSources .chip').top,
        allTop: bounds('#faultSourcesAll').top,
        clearTop: bounds('#faultSourcesNone').top,
        clearRight: bounds('#faultSourcesNone').right,
      };
    });
    assert(Math.abs(box.sourceTop - box.allTop) < 1, JSON.stringify(box));
    assert(Math.abs(box.allTop - box.clearTop) < 1, JSON.stringify(box));
    assert(Math.abs(box.rowRight - box.clearRight) < 1, JSON.stringify(box));
  };
  await checkSourceLayout();
  await chooseLanguage(page,'en');
  const faultViewport = page.viewportSize();
  await page.setViewportSize({ width: 420, height: faultViewport.height });
  await checkSourceLayout();
  await page.setViewportSize(faultViewport);
  assert.match(await page.locator('#faultSummary').innerText(), /entries match/);
  assert.match(await page.locator('#faultBody').innerText(), sampleId === 'sample-b.mcap' ? /Fault slot 36 · aeb.input.ready/ : /Control fault status/);
  await chooseLanguage(page,'zh-CN');
  const current = JSON.parse(await exported('faultJson'));
  assert(current.faults.length > 100 && current.rowCount === current.faults.length);
  assert(current.faults.some(r => r.source === 'system' && r.component === 'Localization'));
  const sources = page.locator('#faultSources input');
  const checked = page.locator('#faultSources input:checked');
  await page.locator('#faultSourcesNone').click();
  assert.equal(await checked.count(), 0);
  await page.locator('#faultSourcesAll').click();
  assert.equal(await checked.count(), await sources.count());
  await page.locator('#faultSourcesNone').click();
  await page.locator('#faultSources input[value="control"]').check();
  await page.locator('#faultSources input[value="planning"]').check();
  const filtered = JSON.parse(await exported('faultJson'));
  assert.deepEqual(new Set(filtered.faults.map(r => r.source)), new Set(['control','planning']));
  await page.screenshot({ path: path.join(evidence, 'upgrade-diagnostics.png') });
  await page.locator('#faultScope').selectOption('dataset');
  assert.equal(await page.locator('#faultApplyFilter').isChecked(), false);
  await page.locator('#faultCsv').click();
  await page.locator('#next').click();
  await page.waitForFunction(seq => document.querySelector('#seqInput').value === String(seq) &&
    document.querySelector('#trajectoryMode').textContent.includes('斜行') && !document.querySelector('#faultCancel').hidden, sample.seq + 13);
  assert(await page.locator('#faultCancel').evaluate(button =>
    Math.abs(button.getBoundingClientRect().right - button.closest('.fault-toolbar').getBoundingClientRect().right) < 1));
  await page.locator('#faultCancel').click();
  await page.waitForFunction(() => document.querySelector('#faultExportStatus').textContent.includes('已取消'));
  const fixture = Buffer.from(await (await upgradeFixture()).arrayBuffer());
  await page.locator('#files').setInputFiles([{name:'fixture.mcap',mimeType:'application/octet-stream',buffer:fixture}]);
  await page.waitForFunction(() => document.querySelector('#cycleMeta').textContent.includes('/ 4') && document.querySelector('#trajectoryMode').textContent.includes('未知'));
  assert.equal(await coordinates.inputValue(), 'map');
  assert(await coordinates.locator('option[value="ego"]').isDisabled());
  assert(await coordinates.locator('option[value="map"]').isEnabled());
  await selectTab('runtimeState');
  await checkBuiltInMachine();
  assert.match(await transition.innerText(), /当前周期未记录控制状态/);
  assert.equal(await stateDiagram.locator('.is-current, .is-transition').count(), 0);
  await selectTab('trajectorySequence');
  assert.deepEqual(await sequenceCards.locator('.quality').allTextContents(), ['不可用', '不可用', '不可用', '不可用']);
  assert.match(await sequenceCards.nth(1).getAttribute('data-curve-source'), /规划消息缺少积分初始状态/);
  for (const id of sequenceCharts) await checkEmptyChart(id);
  assert(await fitSequence.isHidden());
  await selectTab('faults');
  await page.locator('#faultScope').selectOption('dataset');
  const full = JSON.parse(await exported('faultJson'));
  const fullCsv = await exported('faultCsv');
  assert.equal(full.messageCount, 10);
  assert.deepEqual(full.faults.filter(row => row.path === 'fault_data.0').map(row => row.value), ['BETWEEN','LATEST']);
  await fs.writeFile(path.join(evidence, 'upgrade-complete.json'), JSON.stringify(full));
  await fs.writeFile(path.join(evidence, 'upgrade-complete.csv'), fullCsv);
  await page.locator('#faultSourcesNone').click();
  await page.locator('#faultSources input[value="monitor"]').check();
  await page.locator('#faultApplyFilter').check();
  const justMonitor = JSON.parse(await exported('faultJson'));
  assert(justMonitor.faults.length && justMonitor.faults.every(row => row.source === 'monitor'));
  // Supply a real browser file handle in place of the OS chooser to verify streamed writes and commit.
  const canUseFileHandle = await page.evaluate(async () => {
    try {
      const directory = await navigator.storage.getDirectory();
      Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: () => directory.getFileHandle('diagnostics-test.json', { create: true }) });
      return true;
    } catch { return false; }
  });
  if (canUseFileHandle) {
    await page.locator('#faultJson').click();
    await page.waitForFunction(() => document.querySelector('#faultExportStatus').textContent.includes('已导出'));
    const saved = await page.evaluate(async () => {
      const directory = await navigator.storage.getDirectory(), handle = await directory.getFileHandle('diagnostics-test.json');
      const data = JSON.parse(await (await handle.getFile()).text());
      await directory.removeEntry('diagnostics-test.json');
      return data;
    });
    assert.deepEqual(saved.faults, justMonitor.faults);
  }
  await selectTab('statistics');
  await checkDefaultInterval();
  await page.locator('#statsRun').click();
  await page.waitForFunction(() => document.querySelector('#rangeStatus').textContent.includes('0.000000 ～ 10.000000 s · 4 个控制周期'));
  await page.locator('#statsWindow').selectOption('1');
  await page.waitForFunction(() => document.querySelector('#rangeStatus').textContent.includes('0.002000 ～ 0.502000'));
  observations.diagnostics = { currentRows:current.rowCount, filteredRows: filtered.rowCount, fullFixtureRows:full.rowCount, fullFixtureMessages:full.messageCount, cancelled:true, nativeFileHandle:canUseFileHandle };

  const timingFixture = Buffer.from(await (await upgradeFixture(true)).arrayBuffer());
  await page.locator('#files').setInputFiles([{ name: 'timing.mcap', mimeType: 'application/octet-stream', buffer: timingFixture }]);
  await page.waitForFunction(() => document.querySelector('#trajectoryMode').textContent === '轨迹模式：普通');
  await selectTab('timing');
  await page.locator('#timingWindow').selectOption('all');
  await page.waitForFunction(() => document.querySelector('#timingStatus').textContent.includes('4 项耗时'));
  for (const check of await page.locator('#timingComponents input, #timingControl input').all()) await check.check();
  assert.equal(await timingFigures.locator('.timing-figure').count(), 3);
  assert.equal(await componentChart('控制').locator('g[data-series][data-mark-kind="nodes"]').count(), 2);
  assert.equal(await componentChart('底盘').locator('g[data-series][data-mark-kind="nodes"]').count(), 1);
  assert.equal(await componentChart('规划').locator('g[data-series][data-mark-kind="nodes"]').count(), 1);
  await checkZoom(await componentChart('底盘').getAttribute('id'));
  observations.axisZoom.charts = [...checkedCharts];
  await theme.click();
  await chooseLanguage(page,'en');
  assert.match(await timingFigures.innerText(), /Chassis timing/);
  assert.match(await timingFigures.innerText(), /Controller call 1/);
  assert.match(await page.locator('#trajectoryMode').innerText(), /Trajectory mode: Normal/);
  await timingFigures.locator('.timing-figure').first().locator('h4').evaluate(node => {
    node.scrollIntoView({ block: 'center' });
  });
  await page.screenshot({ path: path.join(evidence, 'upgrade-timing-dark.png') });
  await timingMode.selectOption('compare');
  assert.equal(await chart('timingChart').locator('g[data-series][data-mark-kind="nodes"]').count(), 4);
  await page.locator('#timingStart').fill('10');
  await page.locator('#timingEnd').fill('11');
  await page.locator('#timingRun').click();
  await page.waitForFunction(() => document.querySelector('#timingStatus').textContent.includes('No recognized runtime timing'));
  assert.match(await timingFigures.innerText(), /No timing samples to plot/);
  assert.equal(await timingFigures.locator('.timing-figure').count(), 0);
  await page.reload();
  await unlock(page, 'page');
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  assert.equal(await theme.getAttribute('aria-pressed'), 'true');
  await page.locator('#files').setInputFiles([{ name: 'invalid.mcap', mimeType: 'application/octet-stream', buffer: Buffer.from('bad') }]);
  await page.waitForFunction(() => document.querySelector('#error').textContent.includes('not a recognized record'));
  await chooseLanguage(page,'zh-CN');
  assert.match(await page.locator('#error').innerText(), /不是可识别的 record\/MCAP 文件/);
  observations.appearance = { languagePersists: true, themePersists: true, darkSvg: true, allTimingComponents: 3 };
  assert.deepEqual(errors, []); assert.deepEqual(network, []);
  const fallback = await browser.newContext({ offline: true });
  try {
    const fallbackPage = await fallback.newPage(), failures = [];
    fallbackPage.on('pageerror', err => failures.push(err.message));
    fallbackPage.on('request', request => { if (/^https?:/.test(request.url())) failures.push(request.url()); });
    // Hold the first file request until the feature failure is installed in its dedicated Worker.
    await fallbackPage.addInitScript(() => {
      const send = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function(request, ...rest) {
        if (request.kind !== 'open') return send.call(this, request, ...rest);
        window.resumeFileOpen = () => send.call(this, request, ...rest);
      };
    });
    await fallbackPage.goto(pathToFileURL(html).href);
    await unlock(fallbackPage, 'page');
    const newWorker = fallbackPage.waitForEvent('worker');
    await zstd.isLoaded;
    const packed = await upgradeFixture(true, data => ({ compression: 'zstd', compressedData: zstd.compress(data, 3) }));
    await fallbackPage.locator('#files').setInputFiles({ name: 'fallback.mcap', mimeType: 'application/octet-stream',
      buffer: Buffer.from(await packed.arrayBuffer()) });
    const worker = await newWorker;
    await worker.evaluate(() => {
      self.wasmAttempts = 0;
      self.WebAssembly.instantiate = async () => { self.wasmAttempts++; throw TypeError('Zstd WASM unavailable'); };
    });
    await fallbackPage.waitForFunction(() => typeof window.resumeFileOpen === 'function');
    await fallbackPage.evaluate(() => window.resumeFileOpen());
    await fallbackPage.waitForFunction(() => document.querySelector('#cycleMeta').textContent.includes('/ 4') &&
      document.querySelector('#trajectoryMode').textContent === '轨迹模式：普通');
    assert.deepEqual(failures, []);
    assert.equal(await worker.evaluate(() => self.wasmAttempts), 1);
    observations.jsZstdFallback = true;
  } finally { await fallback.close(); }
  const distPage = await browser.newPage({ offline: true, viewport: { width: 390, height: 844 } });
  try {
    await distPage.goto(pathToFileURL(path.join(root, 'dist', releaseFilename)).href);
    await unlock(distPage, 'page');
    assert.equal(await distPage.locator('#businessHost header h1').evaluate(el => getComputedStyle(el).fontSize), '18px');
    const dropzone = distPage.locator('#dropzone');
    const dropBox = await dropzone.boundingBox();
    assert(dropBox && Math.abs(dropBox.height - 337.6) < 1, 'Drop area in 390 × 844');
    await distPage.locator('[data-tab="runtimeState"]').click();
    const diagram = distPage.locator('#runtimeStateDiagram');
    const active = diagram.locator('.is-current'), edge = diagram.locator('.state-edge.is-transition');
    const raw = distPage.locator('#runtimeStateRaw'), stateValue = distPage.locator('#runtimeStateValue');
    const timelineState = distPage.locator('#cycleControlState');
    await diagramsReady(distPage);
    assert.equal(await diagram.locator('.state-edge').count(), 18);
    assert.equal(await active.count(), 0);
    const numeric = await upgradeFixture(false, undefined, [0, 1, undefined, 99], { chassis: [1, 0, 2, undefined], planning: [0, 1, 3, 7] });
    await dropzone.drop({
      files: { name: 'numeric-states.mcap', mimeType: 'application/octet-stream', buffer: Buffer.from(await numeric.arrayBuffer()) },
    }, { position: { x: 8, y: Math.floor(dropBox.height) - 8 } });
    await active.waitFor();
    assert(await dropzone.isHidden());
    assert.equal(await raw.innerText(), '0');
    assert.equal(await active.getAttribute('data-state'), 'OFF');
    assert.equal(await stateValue.innerText(), '关闭');
    assert.equal(await timelineState.innerText(), '控制状态：关闭');
    assert.equal(await timelineState.getAttribute('data-raw-state'), '0');
    await distPage.locator('#stateMachineFile').setInputFiles({ name: 'numeric.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ states: [{ id: 'WAIT', label: '等待输入', values: [0] }], transitions: [] })) });
    await waitSource(distPage, 'control', 'numeric.json');
    assert.equal(await active.getAttribute('data-state'), 'WAIT');
    assert.equal(await stateValue.innerText(), '等待输入');
    assert.equal(await timelineState.innerText(), '控制状态：等待输入');
    await setComponents(distPage, []);
    assert.equal(await timelineState.innerText(), '控制状态：等待输入');
    await setComponents(distPage, ['control','planning','chassis']);
    await assertCardStack(distPage, ['control','planning','chassis']);
    const distChassis = part(distPage,'chassis','runtimeStateDiagram'), distPlan = part(distPage,'planning','runtimeStateDiagram');
    assert.equal(await distChassis.locator('.is-current').getAttribute('data-state'), '1');
    assert.equal(await distPlan.locator('.is-current').getAttribute('data-state'), 'DEFAULT');
    await uploadFor(distPage,'chassis','chassis.json',JSON.stringify({ states: [{id:'S',label:'底盘就绪',values:[1]}], transitions:[] }));
    await waitSource(distPage,'chassis','chassis.json');
    assert.equal(await part(distPage,'chassis','runtimeStateValue').innerText(), '底盘就绪');
    assert.equal(await part(distPage,'control','stateMachinePath').inputValue(), 'numeric.json');
    assert.equal(await stateValue.innerText(), '等待输入');
    await part(distPage,'chassis','clearStateMachine').click();
    assert.equal(await distChassis.locator('.is-current').getAttribute('data-state'), '1');
    await distPage.locator('#clearStateMachine').click();
    assert.equal(await active.getAttribute('data-state'), 'OFF');
    assert.equal(await stateValue.innerText(), '关闭');
    assert.equal(await timelineState.innerText(), '控制状态：关闭');
    await distPage.locator('#next').click();
    assert.equal(await edge.getAttribute('data-from'), 'OFF');
    assert.equal(await edge.getAttribute('data-to'), 'STATIONARY');
    await distPage.waitForFunction(() => document.querySelector('[data-component="chassis"] [data-part="runtimeStateRaw"]').textContent === '2');
    assert.match(await part(distPage,'chassis','runtimeStateTransition').innerText(), /底盘序号 12 → 13/);
    assert.equal(await distChassis.locator('.state-edge.is-transition').getAttribute('data-from'), '0');
    assert.equal(await distChassis.locator('.state-edge.is-transition').getAttribute('data-to'), '2');
    assert.equal(await distPlan.locator('.state-edge.is-transition').getAttribute('data-from'), 'DEFAULT');
    assert.equal(await distPlan.locator('.state-edge.is-transition').getAttribute('data-to'), 'PREPARE');
    assert.match(await part(distPage,'planning','runtimeStateTransition').innerText(), /规划序号 100 → 101/);
    assert(await distPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await setComponents(distPage, ['control','planning']);
    await distPage.setViewportSize({width:1440,height:2200});
    await distPage.evaluate(() => window.scrollTo(0, 0));
    await assertCardStack(distPage, ['control','planning']);
    await distPage.locator('#runtimeStatePage').screenshot({path:path.join(evidence,'upgrade-component-uml-stacked.png')});
    const textSizes = await distPage.locator('#stateMachineCards [data-state] text > tspan:first-child').evaluateAll(nodes =>
      nodes.map(n => parseFloat(getComputedStyle(n).fontSize) * n.getScreenCTM().a));
    // The browser quantizes SVG layout to fractional CSS pixels at the minimum scale.
    assert(textSizes.length && textSizes.every(size => Number(size.toFixed(2)) >= 12), 'State titles stay readable in both stacked cards: '+textSizes);
    await distPage.setViewportSize({width:390,height:844});
    await assertCardStack(distPage, ['control','planning']);
    await distPage.locator('#next').click();
    assert.equal(await raw.innerText(), '—');
    assert.equal(await timelineState.innerText(), '控制状态：未记录');
    assert.equal(await active.count(), 0);
    await distPage.locator('#next').click();
    assert.equal(await raw.innerText(), '99');
    assert.equal(await timelineState.innerText(), '控制状态：99');
    assert.equal(await active.count(), 0);
    assert.equal(await edge.count(), 0);
    assert.match(await distPage.locator('#stateMachineMatch').innerText(), /未定义此录包状态/);
    await distPage.waitForFunction(() => document.querySelector('[data-component="planning"] [data-part="runtimeStateRaw"]').textContent === 'FAIL');
    assert.match(await part(distPage,'planning','stateMachineMatch').innerText(), /守卫禁用/);
    assert.equal(await distPlan.locator('.state-edge.is-transition').count(), 0);
    observations.runtimeState.numericValues = ['OFF', 'STATIONARY', 'missing', '99'];
    await distPage.locator('#close').click();
    assert.equal((await dropzone.boundingBox())?.height, dropBox.height);
    const many = await upgradeFixture(false, undefined, [], { chassis: Array.from({ length: 65 }, (_, i) => i) });
    await setComponents(distPage, ['chassis']);
    await distPage.locator('#files').setInputFiles({ name: 'many-states.mcap', mimeType: 'application/octet-stream', buffer: Buffer.from(await many.arrayBuffer()) });
    const expand = distPage.getByRole('button', { name: '展开完整状态图' });
    await expand.waitFor();
    assert.match(await part(distPage,'chassis','stateMachineEmpty').innerText(), /65 个状态和 64 个跳转方向/);
    await expand.click();
    await diagramsReady(distPage);
    assert.equal(await distChassis.locator('[data-state]').count(), 65);
    assert.equal(await distChassis.locator('.state-edge').count(), 64);
    await checkStateBounds(distChassis);
    await distPage.getByRole('button', { name: '收起完整状态图' }).click();
    assert(await distChassis.isHidden());
    observations.runtimeState.componentIsolation = true;
    observations.runtimeState.expandedStates = 65;
    const mpcRecord = samples.resolve('sample-c.record');
    if (mpcRecord && existsSync(mpcRecord)) observations.mpcCostsNarrow = await checkRecordedMpcCosts(distPage, mpcRecord);
    observations.mpcSnapshot = await checkSnapshotMpcCosts(distPage,temp);
  } finally { await distPage.close(); }
  observations.offline = true;
  console.log(JSON.stringify(observations, null, 2));
} finally {
  await browser?.close();
  await fs.rm(temp, { recursive: true, force: true });
}
