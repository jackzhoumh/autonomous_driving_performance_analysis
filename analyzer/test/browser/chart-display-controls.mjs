import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { McapWriter } from '@mcap/core';
import { protobufToDescriptor } from '@mcap/support';
import { chromium } from 'playwright-core';
import protobuf from 'protobufjs';
import descriptor from 'protobufjs/ext/descriptor/index.js';
import { projectDir, releaseFilename } from '../../../build/paths.ts';
import { replanFixture } from '../../../testing/fixtures/replans.ts';
import { fixture } from '../../../testing/fixtures/travel-fixture.ts';
import { checkChartSizes, checkFloatingControls } from './chart-viewport.mjs';
import { chooseLanguage } from './choose-option.mjs';
import { useReleaseSelectors } from './direct-entry.mjs';
import { unlock } from './login.mjs';

useReleaseSelectors(import.meta.url);

async function writeCombinedMcap(filePath) {
  const root = protobuf.parse(`syntax="proto2"; package century.planning;
    message Header { optional uint32 sequence_num=1; optional double timestamp_sec=2; optional string module_name=3; }
    message PathPoint { optional double x=1; optional double y=2; optional double theta=3; optional double s=4; optional double kappa=5; }
    message Point { optional double relative_time=1; optional PathPoint path_point=2; optional double v=3; optional double a=4; }
    message Initial { optional double x_m=1; optional double y_m=2; optional double body_heading_rad=3; optional double control_timestamp_sec=4; optional double velocity_mps=5; optional double front_wheel_angle_rad=6; optional double rear_wheel_angle_rad=7; }
    message Status { optional bool attempted=1; optional bool succeeded=2; optional uint32 attempt_count=3; optional int32 preparation_status=4; optional int32 feedback_status=5; optional int32 iterations=6; optional double kkt=7; optional double objective=8; }
    message Raw { optional Initial initial_state=1; optional Status solver_status=2; repeated string acado_information=3; }
    message MPC { repeated Point optimized_trajectory=1; optional Raw raw_input_debug=2; optional string controller_state=3; }
    message Input { optional Header trajectory_header=1; optional Header aeb_header=5; }
    message Debug { optional MPC simple_mpc_debug=1; optional Input input_debug=2; }
    message Control { optional Header header=1; optional Debug debug=2; }
    message Plan { optional Header header=1; optional string gear=2; optional bool need_diagonal=3; optional bool is_replan=4; repeated Point trajectory_point=5; }
    enum AebWarningLevel { WARNING_LEVEL_NONE=0; WARNING_LEVEL_LOW=1; WARNING_LEVEL_MEDIUM=2; WARNING_LEVEL_HIGH=3; }
    message AebResult { optional Header header=1; optional AebWarningLevel warning_level=2; }`,
    new protobuf.Root(), { keepCase: true }).root;
  const schemaData = descriptor.FileDescriptorSet.encode(protobufToDescriptor(root)).finish();
  const chunks = [];
  let pos = 0n;
  const writer = new McapWriter({
    writable: {
      position: () => pos,
      write: async data => { chunks.push(data.slice()); pos += BigInt(data.length); },
    },
  });
  await writer.start({ profile: 'cyber', library: 'chart-display-controls' });
  const planSchema = await writer.registerSchema({ name: 'century.planning.Plan', encoding: 'protobuf', data: schemaData });
  const ctrlSchema = await writer.registerSchema({ name: 'century.planning.Control', encoding: 'protobuf', data: schemaData });
  const aebSchema = await writer.registerSchema({ name: 'century.planning.AebResult', encoding: 'protobuf', data: schemaData });
  const planCh = await writer.registerChannel({ schemaId: planSchema, topic: '/century/planning', messageEncoding: 'protobuf', metadata: new Map() });
  const ctrlCh = await writer.registerChannel({ schemaId: ctrlSchema, topic: '/century/control', messageEncoding: 'protobuf', metadata: new Map() });
  const aebCh = await writer.registerChannel({ schemaId: aebSchema, topic: '/century/planning/planning_aeb', messageEncoding: 'protobuf', metadata: new Map() });
  const Plan = root.lookupType('century.planning.Plan');
  const Control = root.lookupType('century.planning.Control');
  const Aeb = root.lookupType('century.planning.AebResult');

  const specs = [
    { seq: 1, replan: true, diagonal: false, aebLevel: 1, state: 'MPC_CONTROLLER_STATE_NORMAL' },
    { seq: 2, replan: false, diagonal: true, aebLevel: 3, state: 'MPC_CONTROLLER_STATE_STARTING' },
    { seq: 3, replan: undefined, diagonal: false, aebLevel: 0, state: 'MPC_CONTROLLER_STATE_ERROR' },
    { seq: 4, replan: true, diagonal: true, aebLevel: 2, state: 'MPC_CONTROLLER_STATE_STATIONARY' },
    { seq: 5, aebLevel: 0, state: 'MPC_CONTROLLER_STATE_STATIONARY', empty: true },
  ];
  for (const [i, spec] of specs.entries()) {
    const f = fixture(spec.seq, false, spec.empty ? 'empty' : 'full');
    const tNs = BigInt(1000000000000) + BigInt(i) * 100000000n;
    const planPayload = { ...f.plan, need_diagonal: spec.diagonal, is_replan: spec.replan };
    const aebHeader = { sequence_num: 100 + spec.seq, timestamp_sec: f.plan.header.timestamp_sec };
    const ctrlPayload = structuredClone(f.control);
    if (spec.empty) {
      planPayload.trajectory_point = [];
      ctrlPayload.debug.simple_mpc_debug.optimized_trajectory = [];
    }
    ctrlPayload.debug.simple_mpc_debug.controller_state = spec.state;
    ctrlPayload.debug.input_debug.aeb_header = aebHeader;
    // Slight trajectory curve offset per cycle so switching cycles produces distinct bounds.
    for (const p of planPayload.trajectory_point) {
      p.path_point.y += i * 0.4;
      p.path_point.x += i * 1.2;
    }
    for (const p of ctrlPayload.debug.simple_mpc_debug.optimized_trajectory) {
      p.path_point.y += i * 0.4;
      p.path_point.x += i * 1.2;
    }
    ctrlPayload.debug.simple_mpc_debug.raw_input_debug.initial_state.x_m += i * 1.2;
    ctrlPayload.debug.simple_mpc_debug.raw_input_debug.initial_state.y_m += i * 0.4;
    await writer.addMessage({ channelId: planCh, sequence: spec.seq, logTime: tNs, publishTime: tNs, data: Plan.encode(planPayload).finish() });
    await writer.addMessage({ channelId: aebCh, sequence: 100 + spec.seq, logTime: tNs + 1000000n, publishTime: tNs + 1000000n,
      data: Aeb.encode({ header: aebHeader, warning_level: spec.aebLevel }).finish() });
    await writer.addMessage({ channelId: ctrlCh, sequence: spec.seq, logTime: tNs + 2000000n, publishTime: tNs + 2000000n,
      data: Control.encode(ctrlPayload).finish() });
  }
  await writer.end();
  await fs.writeFile(filePath, Buffer.concat(chunks));
}

async function runCase(browser, htmlPath, combinedFile, { width, height, locale, dark, shots }) {
  const mobile = width < 600;
  const context = await browser.newContext({ viewport: { width, height }, offline: true, hasTouch: mobile });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('request', req => { if (/^https?:/.test(req.url())) errors.push(req.url()); });

  const chart = id => page.locator('#' + id);
  const axes = async id => {
    const [x, y] = await Promise.all(['x', 'y'].map(axis => chart(id).locator('text[data-zoom-axis="' + axis + '"]').allTextContents()));
    return { x, y };
  };
  const wheelAt = (id, x, y) => chart(id).evaluate((svg, { x, y }) => {
    const cursor = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM());
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -240, clientX: cursor.x, clientY: cursor.y });
    svg.dispatchEvent(event);
    return event.defaultPrevented;
  }, { x, y });
  const zoomBtn = id => page.locator(`button[aria-controls="${id}"][data-chart-action="zoom"]`);
  const fitBtn = (id, axis) => page.locator(`button[aria-controls="${id}"][data-fit-axis="${axis}"]`);
  const fsBtn = id => page.locator(`button[aria-controls="${id}"][data-chart-action="fullscreen"]`);
  const allBtns = id => page.locator(`button[aria-controls="${id}"].chart-fit-button`);
  const waitReady = () => page.waitForFunction(() => document.getElementById('cycleLoadStatus')?.dataset.state === 'ready');
  const waitForSequence = seq => page.waitForFunction(expected =>
    document.getElementById('cycleSequence').textContent.endsWith(' ' + expected) &&
    document.getElementById('cycleLoadStatus').dataset.state === 'ready', seq);

  try {
    await page.goto(pathToFileURL(path.resolve(htmlPath)).href);
    await unlock(page, 'page');
    if (locale === 'en') await chooseLanguage(page, 'en');
    if (dark) await page.locator('#theme').click();

    await page.locator('#files').setInputFiles(combinedFile);
    await page.waitForFunction(() => document.querySelector('#cycleMeta').textContent.includes('/ 5'));
    await waitReady();
    await page.waitForFunction(() => document.querySelector('#trajectoryChart')?.dataset.plotState === 'ready');

    // 1. Verify timeline meta order, control-state & replanning badges matching trajectoryMode, and hover-only details.
    const metaOrder = await page.evaluate(() => {
      const row = document.getElementById('cycleMeta');
      const ids = ['cycleLoadStatus', 'cycleCount', 'cycleTime', 'cycleSequence', 'cycleControlState',
        'cycleSolve', 'trajectoryMode', 'cycleReplan', 'cycleSource'];
      const visible = [...row.children].filter(child => !child.hidden);
      return visible.length === ids.length && ids.every((id, index) => visible[index] === document.getElementById(id));
    });
    assert(metaOrder, 'cycleSequence and cycleControlState follow cycleTime in cycleMeta');

    const checkMetaBadges = async (expectedState, expectedStateClass, expectedReplan, expectedReplanClass) => {
      const state = await page.evaluate(() => {
        const mode = document.getElementById('trajectoryMode');
        const replan = document.getElementById('cycleReplan');
        const ctrl = document.getElementById('cycleControlState');
        const m = mode.getBoundingClientRect(), r = replan.getBoundingClientRect(), c = ctrl.getBoundingClientRect();
        return {
          tags: [ctrl.tagName, mode.tagName, replan.tagName],
          ctrlText: ctrl.textContent,
          replanText: replan.textContent,
          modeHeight: m.height,
          replanHeight: r.height,
          ctrlHeight: c.height,
          replanCenterDiff: Math.abs((m.top + m.bottom) / 2 - (r.top + r.bottom) / 2),
          ctrlCenterDiff: Math.abs((m.top + m.bottom) / 2 - (c.top + c.bottom) / 2),
          ctrlBadge: ctrl.classList.contains('badge'),
          replanBadge: replan.classList.contains('badge'),
          ctrlTone: ['normal', 'abnormal', 'error', 'info', 'unknown'].find(k => ctrl.classList.contains(k)),
          replanTone: ['normal', 'abnormal', 'unknown'].find(k => replan.classList.contains(k)),
        };
      });
      assert.deepEqual(state.tags, ['SPAN', 'SPAN', 'SPAN']);
      assert.equal(state.ctrlText, expectedState);
      assert.equal(state.replanText, expectedReplan);
      assert(state.ctrlBadge && state.replanBadge, 'control state and replan use badge class');
      assert.equal(state.ctrlTone, expectedStateClass, JSON.stringify({ expectedStateClass, state }));
      assert.equal(state.replanTone, expectedReplanClass, JSON.stringify({ expectedReplanClass, state }));
      assert(Math.abs(state.modeHeight - state.replanHeight) <= 1.5, JSON.stringify(state));
      assert(Math.abs(state.modeHeight - state.ctrlHeight) <= 1.5, JSON.stringify(state));
      assert(state.replanCenterDiff <= 1.5 && state.ctrlCenterDiff <= 1.5, JSON.stringify(state));
    };

    const zh = locale === 'zh-CN';
    await checkMetaBadges(zh ? '控制状态：正常' : 'Control state: Normal', 'normal',
      zh ? '重规划：是' : 'Replanning: Yes', 'abnormal');

    // Programmatic click does NOT open details (click-to-show removed).
    await page.evaluate(() => {
      document.getElementById('cycleControlState').click();
      document.getElementById('trajectoryMode').click();
      document.getElementById('cycleReplan').click();
    });
    assert(await page.locator('#controlStateDetails').isHidden());
    assert(await page.locator('#modeDetails').isHidden());
    assert(await page.locator('#replanDetails').isHidden());
    if (mobile) {
      await page.locator('#cycleReplan').tap();
      assert(await page.locator('#replanDetails').isHidden(), 'touch tap keeps the replanning popover closed');
    }

    // Hover opens floating details without shifting timeline layout height.
    const timelineHeightBeforeHover = await page.locator('#timelinePanel').evaluate(el => el.getBoundingClientRect().height);
    await page.locator('#cycleReplan').hover();
    await page.locator('#replanDetails').waitFor({ state: 'visible' });
    await page.locator('#cycleReplan').click();
    assert(await page.locator('#replanDetails').isVisible(), 'clicking a hovered badge does not toggle it');
    assert(await page.locator('#modeDetails').isHidden());
    assert(await page.locator('#controlStateDetails').isHidden());
    assert.match(await page.locator('#replanSource').innerText(), /is_replan.*true/);
    const timelineHeightOnHover = await page.locator('#timelinePanel').evaluate(el => el.getBoundingClientRect().height);
    assert(Math.abs(timelineHeightOnHover - timelineHeightBeforeHover) <= 1, 'floating hover popover causes no layout shift');
    if (shots && !mobile) {
      await page.screenshot({ path: path.join(shots, 'meta-hover-popover-' + width + '.png') });
    }

    await page.locator('#trajectoryMode').hover();
    await page.locator('#modeDetails').waitFor({ state: 'visible' });
    assert(await page.locator('#replanDetails').isHidden());
    assert(await page.locator('#controlStateDetails').isHidden());

    await page.locator('#cycleControlState').hover();
    await page.locator('#controlStateDetails').waitFor({ state: 'visible' });
    assert(await page.locator('#modeDetails').isHidden());
    assert(await page.locator('#replanDetails').isHidden());
    assert.match(await page.locator('#controlStateSource').innerText(), /controller_state.*MPC_CONTROLLER_STATE_NORMAL/);
    await page.locator('#controlStateSettings').click();
    await unlock(page, 'settings');
    assert.equal(await page.locator('#bindingKey').inputValue(), 'state');
    await page.keyboard.press('Escape');
    await page.locator('#settingsDialog').waitFor({ state: 'hidden' });
    assert(await page.locator('#controlStateDetails').isHidden());

    await page.locator('#cycleReplan').hover();
    await page.locator('#replanDetails').waitFor({ state: 'visible' });
    await page.locator('#replanSettings').click();
    assert.equal(await page.locator('#bindingKey').inputValue(), 'planningReplan');
    await page.keyboard.press('Escape');
    await page.locator('#settingsDialog').waitFor({ state: 'hidden' });
    assert(await page.locator('#replanDetails').isHidden());

    // Leaving the hovered pill closes the popover automatically.
    await page.locator('#trajectoryMode').hover();
    await page.locator('#modeDetails').waitFor({ state: 'visible' });
    await page.mouse.move(4, 4);
    await page.locator('#modeDetails').waitFor({ state: 'hidden' });

    await page.locator('#cycleMeta').focus();
    for (const [trigger, details] of [
      ['cycleControlState', 'controlStateDetails'],
      ['trajectoryMode', 'modeDetails'],
      ['cycleReplan', 'replanDetails'],
    ]) {
      await page.keyboard.press('Tab');
      assert(await page.locator('#' + trigger).evaluate(el => el === document.activeElement));
      await page.locator('#' + details).waitFor({state: 'visible'});
      assert.equal(await page.locator('.meta-popover:visible').count(), 1);
    }
    await page.keyboard.press('Escape');
    await page.locator('#replanDetails').waitFor({state: 'hidden'});

    // 2. Verify Enter-to-jump on #seqInput and #timeInput + control state badge tones.
    await page.locator('#seqInput').fill('2');
    await page.locator('#seqInput').press('Enter');
    await waitForSequence(2);
    await checkMetaBadges(zh ? '控制状态：启动中' : 'Control state: Starting', 'abnormal',
      zh ? '重规划：否' : 'Replanning: No', 'normal');

    await page.locator('#seqInput').fill('3');
    await page.locator('#seqInput').press('Enter');
    await waitForSequence(3);
    await checkMetaBadges(zh ? '控制状态：错误' : 'Control state: Error', 'error',
      zh ? '重规划：未知' : 'Replanning: Unknown', 'unknown');

    await page.locator('#seqInput').fill('4');
    await page.locator('#seqInput').press('Enter');
    await waitForSequence(4);
    await checkMetaBadges(zh ? '控制状态：静止' : 'Control state: Stationary', 'info',
      zh ? '重规划：是' : 'Replanning: Yes', 'abnormal');

    await page.locator('#timeInput').fill('0.002');
    await page.locator('#timeInput').press('Enter');
    await waitForSequence(1);
    await checkMetaBadges(zh ? '控制状态：正常' : 'Control state: Normal', 'normal',
      zh ? '重规划：是' : 'Replanning: Yes', 'abnormal');

    // Verify swapped ego x/y axes and horizontally widened trajectory preview (1200x460).
    assert.equal(await chart('trajectoryChart').getAttribute('viewBox'), '0 0 1200 460');
    const previewAxes = await axes('trajectoryChart');
    assert.equal(previewAxes.x.at(-1), zh ? 'x（m，向前为正）' : 'x (m, positive forward)');
    assert.equal(previewAxes.y.at(-1), zh ? 'y（m，向左为正）' : 'y (m, positive to the left)');
    assert(Number(previewAxes.x[0]) < Number(previewAxes.x[6]), 'ego x increases left-to-right: ' + JSON.stringify(previewAxes.x));
    assert(Number(previewAxes.y[0]) < Number(previewAxes.y[6]), 'ego y increases bottom-to-top: ' + JSON.stringify(previewAxes.y));

    // 3. Verify 5-button order and default zoom-disabled behavior on trajectoryChart.
    const buttonOrder = await allBtns('trajectoryChart').evaluateAll(list =>
      list.map(b => [b.dataset.chartAction ?? b.dataset.fitAxis, b.getAttribute('aria-label'), b.getAttribute('aria-pressed'), b.disabled]));
    assert.deepEqual(buttonOrder, [
      ['zoom', zh ? '开启缩放' : 'Enable zoom', 'false', false],
      ['x', zh ? '还原横轴' : 'Reset horizontal axis', null, false],
      ['y', zh ? '还原纵轴' : 'Reset vertical axis', null, false],
      ['both', zh ? '还原图表' : 'Reset chart', null, false],
      ['fullscreen', zh ? '全屏显示' : 'Fullscreen', 'false', false],
    ]);
    const initialAxes = await axes('trajectoryChart');
    assert.equal(await wheelAt('trajectoryChart', 600, 210), false, 'default wheel does not intercept scroll');
    assert.deepEqual(await axes('trajectoryChart'), initialAxes, 'default wheel does not zoom');
    // Hover still works when zoom is disabled.
    const targetNode = chart('trajectoryChart').locator('g[data-series$=":target"][data-mark-kind="nodes"] circle').nth(5);
    const hoverPoint = await targetNode.evaluate(node => {
      const center = () => new DOMPoint(node.cx.baseVal.value, node.cy.baseVal.value).matrixTransform(node.getScreenCTM());
      const nav = document.getElementById('analysisNavigation').getBoundingClientRect();
      window.scrollBy(0, center().y - (nav.height + innerHeight) / 2);
      const {x, y} = center();
      return {x, y, hitsPlot: node.ownerSVGElement.contains(document.elementFromPoint(x, y))};
    });
    assert(hoverPoint.hitsPlot, 'hovered node is clear of the sticky timeline');
    await page.mouse.move(hoverPoint.x, hoverPoint.y);
    await page.locator('#trajectoryHover').filter({hasText: /x=.*y=/}).waitFor();

    // Enable zoom -> wheel zooms -> disable zoom -> view stays locked until cycle switch.
    await zoomBtn('trajectoryChart').click();
    assert.equal(await zoomBtn('trajectoryChart').getAttribute('aria-pressed'), 'true');
    assert.equal(await zoomBtn('trajectoryChart').getAttribute('aria-label'), zh ? '关闭缩放' : 'Disable zoom');
    assert.equal(await wheelAt('trajectoryChart', 600, 210), true, 'wheel zooms when enabled');
    const zoomedAxes = await axes('trajectoryChart');
    assert.notDeepEqual(zoomedAxes, initialAxes);

    // Disable zoom -> lock current zoomed view.
    await zoomBtn('trajectoryChart').click();
    assert.equal(await zoomBtn('trajectoryChart').getAttribute('aria-pressed'), 'false');
    assert.equal(await zoomBtn('trajectoryChart').getAttribute('aria-label'), zh ? '开启缩放' : 'Enable zoom');
    assert.equal(await wheelAt('trajectoryChart', 600, 210), false, 'wheel ignored once locked');
    assert.deepEqual(await axes('trajectoryChart'), zoomedAxes, 'view stays locked after turning zoom off');

    // Use a visible plot point, so locked pointer tests actually hit the chart.
    const point = await chart('trajectoryChart').evaluate(svg => {
      const center = () => new DOMPoint(600, 210).matrixTransform(svg.getScreenCTM());
      const nav = document.getElementById('analysisNavigation').getBoundingClientRect();
      window.scrollBy(0, center().y - (nav.height + innerHeight) / 2);
      const {x, y} = center();
      return {x, y, hitsPlot: svg.contains(document.elementFromPoint(x, y))};
    });
    assert(point.hitsPlot, 'locked drag and double click start inside the chart');
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.move(point.x - 25, point.y + 12, { steps: 3 });
    await page.mouse.up();
    await page.mouse.dblclick(point.x, point.y);
    const previousScroll = await page.evaluate(() => scrollY);
    await page.mouse.wheel(0, -120);
    await page.waitForFunction(y => scrollY < y, previousScroll);
    for (const axis of ['x', 'y']) {
      const tick = chart('trajectoryChart').locator('text[data-zoom-axis="' + axis + '"]').nth(3);
      await tick.evaluate(el => el.scrollIntoView({block: 'center'}));
      await tick.click();
    }
    assert.deepEqual(await axes('trajectoryChart'), zoomedAxes, 'locked gestures preserve both axes');

    // Appearance changes preserve the locked bounds.
    await page.locator('#theme').click();
    await page.locator('#theme').click();
    await chooseLanguage(page, zh ? 'en' : 'zh-CN');
    const translatedAxes = await axes('trajectoryChart');
    for (const axis of ['x', 'y']) assert.deepEqual(translatedAxes[axis].slice(0, -1), zoomedAxes[axis].slice(0, -1));
    await chooseLanguage(page, locale);
    assert.deepEqual(await axes('trajectoryChart'), zoomedAxes, 'same-cycle theme toggle keeps locked view');

    // Switching cycle unlocks and fits new cycle data.
    await page.locator('#next').click();
    await waitReady();
    await page.waitForFunction(() => document.querySelector('#trajectoryChart')?.dataset.plotState === 'ready');
    const nextCycleAxes = await axes('trajectoryChart');
    assert.notDeepEqual(nextCycleAxes, zoomedAxes, 'switching cycle resets locked view to new data');
    await fitBtn('trajectoryChart', 'both').click();
    assert.deepEqual(await axes('trajectoryChart'), nextCycleAxes, 'new cycle auto-fitted cleanly');

    await checkFloatingControls(page, 'trajectoryChart');
    if (shots && !mobile) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: path.join(shots, 'chart-controls-normal-' + width + '.png') });
    }

    // 4. Verify single-chart zoom isolation & swapped ego planar axes on trajectorySequence (3 charts on one page).
    await page.locator('#tabs [data-tab="trajectorySequence"]').click();
    await waitReady();
    await page.waitForFunction(() => document.querySelector('#trajectorySequenceChart')?.dataset.plotState === 'ready' &&
      document.querySelector('#trajectoryXChart')?.dataset.plotState === 'ready' &&
      document.querySelector('#trajectoryYChart')?.dataset.plotState === 'ready');
    const seqPlanarAxes = await axes('trajectorySequenceChart');
    assert.equal(seqPlanarAxes.x.at(-1), zh ? 'x（m，向前为正）' : 'x (m, positive forward)');
    assert.equal(seqPlanarAxes.y.at(-1), zh ? 'y（m，向左为正）' : 'y (m, positive to the left)');
    assert(Number(seqPlanarAxes.x[0]) < Number(seqPlanarAxes.x[6]));
    assert(Number(seqPlanarAxes.y[0]) < Number(seqPlanarAxes.y[6]));
    const xBefore = await axes('trajectoryXChart'), yBefore = await axes('trajectoryYChart');
    await zoomBtn('trajectoryXChart').click();
    assert.equal(await zoomBtn('trajectoryXChart').getAttribute('aria-pressed'), 'true');
    assert.equal(await zoomBtn('trajectoryYChart').getAttribute('aria-pressed'), 'false');
    assert.equal(await wheelAt('trajectoryXChart', 600, 180), true);
    assert.equal(await wheelAt('trajectoryYChart', 600, 180), false);
    assert.notDeepEqual(await axes('trajectoryXChart'), xBefore);
    assert.deepEqual(await axes('trajectoryYChart'), yBefore);
    const zoomedX = await axes('trajectoryXChart');
    await page.locator('#next').click();
    await waitReady();
    const fittedX = await axes('trajectoryXChart');
    assert.equal(await zoomBtn('trajectoryXChart').getAttribute('aria-pressed'), 'true');
    assert.notDeepEqual(fittedX, zoomedX);
    await zoomBtn('trajectoryXChart').click();
    await fitBtn('trajectoryXChart', 'both').click();
    assert.deepEqual(await axes('trajectoryXChart'), fittedX);

    // 5. Verify max chart size constraint across viewports (normal mode).
    await page.locator('#tabs [data-tab="trajectory"]').click();
    await waitReady();
    const viewportsToCheck = mobile ? [[390, 844]] : [[1280, 720], [1440, 1000], [1920, 1080], [2560, 1080]];
    const sizeMeasurements = [];
    for (const [vw, vh] of viewportsToCheck) {
      await page.setViewportSize({ width: vw, height: vh });
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      const m = await page.evaluate(() => {
        const nav = document.getElementById('analysisNavigation').getBoundingClientRect();
        const svg = document.getElementById('trajectoryChart').getBoundingClientRect();
        const frame = document.getElementById('trajectoryChart').parentElement.getBoundingClientRect();
        return {
          vw: innerWidth, vh: innerHeight,
          navHeight: nav.height,
          maxAllowedHeight: innerHeight - nav.height,
          svgWidth: svg.width, svgHeight: svg.height,
          frameHeight: frame.height,
          overflowX: document.documentElement.scrollWidth - innerWidth,
        };
      });
      assert(m.overflowX <= 0, 'no horizontal overflow at ' + vw + 'x' + vh + ': ' + JSON.stringify(m));
      assert(m.svgWidth <= m.vw + 1, 'svg width <= viewport: ' + JSON.stringify(m));
      assert(m.svgHeight <= m.maxAllowedHeight + 1, 'svg height <= fullscreen minus timeline: ' + JSON.stringify(m));
      assert(m.frameHeight <= m.maxAllowedHeight + 1, 'chart frame height <= fullscreen minus timeline: ' + JSON.stringify(m));
      sizeMeasurements.push(m);
      if (shots && vw === 1920) {
        await page.locator('#trajectoryChart').scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(shots, 'chart-controls-normal-1920.png') });
      }
    }
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

    // 6. Verify fullscreen display + simplified timeline (no AEB/replan icon rails) + Enter jump in fullscreen + Exit.
    await page.evaluate(() => window.scrollTo(0, 120));
    await fsBtn('trajectoryChart').scrollIntoViewIfNeeded();
    const scrollBeforeFs = await page.evaluate(() => window.scrollY);
    assert(await page.locator('#aebRail').isVisible(), 'AEB rail visible before fullscreen');
    assert(await page.locator('#replanRail').isVisible(), 'replan rail visible before fullscreen');

    await fsBtn('trajectoryChart').click();
    await page.waitForFunction(() => document.documentElement.classList.contains('chart-fullscreen'));
    await page.waitForFunction(() => document.querySelector('#trajectoryChart')?.dataset.plotState === 'ready');
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

    const fsState = await page.evaluate(() => {
      const hiddenIds = ['workspaceHeader', 'tabs', 'analysisSectionNav', 'events', 'aebRail', 'replanRail',
        'cycleSequence', 'cycleTime', 'cycleSolve', 'cycleSource', 'controlStateDetails', 'modeDetails', 'replanDetails'];
      const hiddenOk = Object.fromEntries(hiddenIds.map(id => {
        const el = document.getElementById(id);
        return [id, !el || el.getClientRects().length === 0];
      }));
      const eventsBtnHidden = document.querySelector('.timeline-events').getClientRects().length === 0;
      const nav = document.getElementById('analysisNavigation').getBoundingClientRect();
      const svgEl = document.getElementById('trajectoryChart'), frameEl = svgEl.parentElement;
      const svg = svgEl.getBoundingClientRect();
      const frame = frameEl.getBoundingClientRect();
      const hover = document.getElementById('trajectoryHover').getBoundingClientRect();
      const legend = frameEl.querySelector('.chart-fullscreen-legend').getBoundingClientRect();
      return {
        vw: innerWidth, vh: innerHeight,
        hiddenOk, eventsBtnHidden,
        navTop: nav.top, navBottom: nav.bottom, navHeight: nav.height,
        frameTop: frame.top, frameBottom: frame.bottom, frameWidth: frame.width, frameHeight: frame.height,
        svgWidth: svg.width, svgHeight: svg.height,
        hoverHeight: hover.height, legendHeight: legend.height,
        overflowX: document.documentElement.scrollWidth - innerWidth,
        viewBox: document.getElementById('trajectoryChart').getAttribute('viewBox'),
      };
    });
    for (const [id, isHidden] of Object.entries(fsState.hiddenOk)) {
      assert(isHidden, id + ' must be hidden in fullscreen: ' + JSON.stringify(fsState));
    }
    assert(fsState.eventsBtnHidden, 'timeline event buttons hidden in fullscreen');
    assert(fsState.navHeight > 40 && fsState.navTop === 0, 'simplified timeline pinned at top: ' + JSON.stringify(fsState));
    assert(Math.abs(fsState.frameTop - fsState.navBottom) <= 1.5, 'fullscreen frame starts right below timeline: ' + JSON.stringify(fsState));
    assert(Math.abs(fsState.frameBottom - fsState.vh) <= 1.5, 'fullscreen frame reaches viewport bottom: ' + JSON.stringify(fsState));
    assert(Math.abs(fsState.frameWidth - fsState.vw) <= 1.5, 'fullscreen frame spans viewport width: ' + JSON.stringify(fsState));
    assert(fsState.svgHeight <= fsState.vh - fsState.navHeight + 1, 'fullscreen svg within available height');
    assert(fsState.svgHeight > 200, 'fullscreen svg expanded cleanly: ' + JSON.stringify(fsState));
    assert(fsState.hoverHeight > 0 && fsState.legendHeight > 0, 'fullscreen shows hover readout and compact legend');
    assert(fsState.overflowX <= 0, 'zero horizontal overflow in fullscreen');
    assert.equal(await fsBtn('trajectoryChart').getAttribute('aria-pressed'), 'true');
    assert.equal(await fsBtn('trajectoryChart').getAttribute('aria-label'), zh ? '退出全屏' : 'Exit fullscreen');

    if (shots) {
      await page.screenshot({ path: path.join(shots, 'chart-controls-fullscreen-' + width + '.png') });
    }

    // Enter-to-jump and timeline track click work inside fullscreen.
    await page.locator('#seqInput').fill('4');
    await page.locator('#seqInput').press('Enter');
    await waitForSequence(4);
    await checkMetaBadges(zh ? '控制状态：静止' : 'Control state: Stationary', 'info',
      zh ? '重规划：是' : 'Replanning: Yes', 'abnormal');

    // Click simplified timeline track (with #events hidden) jumps to earliest cycle.
    const trackBox = await page.locator('#timeline').boundingBox();
    await page.mouse.click(trackBox.x + 10, trackBox.y + trackBox.height / 2);
    await waitForSequence(1);

    const slider = page.locator('#timeline [role="slider"]');
    await slider.press('ArrowRight');
    await waitForSequence(2);
    const thumb = await slider.boundingBox();
    await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
    await page.mouse.down();
    await page.mouse.move(trackBox.x + trackBox.width - 2, thumb.y + thumb.height / 2, {steps: 6});
    await page.mouse.up();
    await waitForSequence(5);
    assert(await fsBtn('trajectoryChart').isVisible());
    assert.equal(await allBtns('trajectoryChart').filter({visible: true}).count(), 1, 'empty fullscreen keeps only its exit');
    await page.locator('#timeInput').fill('0.002');
    await page.locator('#timeInput').press('Enter');
    await waitForSequence(1);
    assert.equal(await allBtns('trajectoryChart').filter({visible: true}).count(), 5);

    // Exit via Escape key restores normal layout, viewBox, scrollY, and event rails.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.documentElement.classList.contains('chart-fullscreen'));
    await page.waitForFunction(() => document.querySelector('#trajectoryChart')?.dataset.plotState === 'ready');
    assert.equal(await chart('trajectoryChart').getAttribute('viewBox'), '0 0 1200 460');
    assert(await page.locator('#aebRail').isVisible(), 'AEB rail restored after exiting fullscreen');
    assert(await page.locator('#replanRail').isVisible(), 'replan rail restored after exiting fullscreen');
    assert(await page.locator('#workspaceHeader').isVisible(), 'header restored after exiting fullscreen');
    const scrollAfterFs = await page.evaluate(() => window.scrollY);
    assert(Math.abs(scrollAfterFs - scrollBeforeFs) <= 2, JSON.stringify({ scrollBeforeFs, scrollAfterFs }));
    assert(await fsBtn('trajectoryChart').evaluate(el => el === document.activeElement));

    // Re-enter fullscreen and exit via button click.
    await fsBtn('trajectoryChart').click();
    await page.waitForFunction(() => document.documentElement.classList.contains('chart-fullscreen'));
    await slider.press('End');
    await waitForSequence(5);
    await fsBtn('trajectoryChart').click();
    await page.waitForFunction(() => !document.documentElement.classList.contains('chart-fullscreen'));
    assert.equal(await allBtns('trajectoryChart').filter({visible: true}).count(), 0, 'empty chart hides its normal toolbar');

    // Also verify replanFixture record with full AEB/replan rails and Enter-to-jump.
    const rec = replanFixture();
    await page.locator('#files').setInputFiles({ name: 'replan-check.record', mimeType: 'application/octet-stream', buffer: Buffer.from(await rec.arrayBuffer()) });
    await page.waitForFunction(() => document.querySelector('#fileSummary').textContent.includes('replan-check.record'));
    await page.locator('#seqInput').fill('6');
    await page.locator('#seqInput').press('Enter');
    await page.waitForFunction(() => document.getElementById('seqInput').value === '6' &&
      document.getElementById('cycleReplan').textContent === (document.documentElement.lang === 'en' ? 'Replanning: No' : '重规划：否'));

    assert.deepEqual(errors, []);
    return { width, height, locale, dark, sizeMeasurements, fsState };
  } finally {
    await context.close();
  }
}

/** Exercise each populated figure on the English, narrow dist entry with the paired capture. */
async function checkNarrowRecording(browser, recording) {
  const viewport = {width: 390, height: 844};
  const page = await browser.newPage({viewport, offline: true, hasTouch: true});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (/^https?:/.test(request.url())) errors.push(request.url()); });
  const ready = () => page.waitForFunction(() => document.getElementById('cycleLoadStatus').dataset.state === 'ready');
  const measurements = [];
  const measure = async (tab, count) => {
    const charts = page.locator('#' + tab + 'Page .chart-frame > svg');
    assert.equal(await charts.count(), count, tab + ' figure count');
    for (const chart of await charts.all()) {
      const id = await chart.getAttribute('id');
      const label = await chart.getAttribute('aria-label');
      const sizes = await checkChartSizes(page, id, [[viewport.width, viewport.height]]);
      measurements.push({tab, label, sizes});
    }
  };
  try {
    await page.goto(pathToFileURL(path.join(projectDir, 'dist', releaseFilename)).href);
    await unlock(page, 'page');
    await chooseLanguage(page, 'en');
    await page.locator('#theme').click();
    await page.locator('#files').setInputFiles(recording);
    await page.waitForFunction(() => document.getElementById('cycleCount').textContent.includes('23405'), null, {timeout: 90000});
    await page.locator('#seqInput').fill('22652');
    await page.locator('#seqInput').press('Enter');
    await page.waitForFunction(() => document.getElementById('trajectoryLegend').textContent.includes('22652'));
    for (const [tab, count] of [['trajectory', 1], ['trajectorySequence', 4], ['heading', 1], ['speed', 1],
      ['solver', 1], ['statistics', 9], ['timing', 2]]) {
      await page.locator('#tabs [data-tab="' + tab + '"]').click();
      await ready();
      if (tab === 'statistics' || tab === 'timing') {
        const prefix = tab === 'statistics' ? 'stats' : 'timing';
        await page.locator('#' + prefix + 'Start').fill('430');
        await page.locator('#' + prefix + 'End').fill('450');
        await page.locator('#' + prefix + 'Run').click();
        await page.waitForFunction(statusId => {
          const status = document.getElementById(statusId).textContent;
          return status.includes('430.000000') && status.includes('450.000000') &&
            document.getElementById('cycleLoadStatus').dataset.state === 'ready';
        }, tab === 'statistics' ? 'rangeStatus' : 'timingStatus');
      }
      if (tab === 'timing') await page.locator('#timingPlanning tbody input[type="checkbox"]').first().check();
      await measure(tab, count);
    }
    await page.locator('#timingChartMode').selectOption('compare');
    await measure('timing', 1);
    assert.deepEqual(errors, []);
    return measurements;
  } finally {
    await page.close();
  }
}

const work = await fs.mkdtemp(path.join(os.tmpdir(), 'chart-display-controls-'));
let browser;
try {
  const combinedFile = path.join(work, 'combined.mcap');
  await writeCombinedMcap(combinedFile);
  const shots = path.join(projectDir, 'output/playwright');
  await fs.mkdir(shots, { recursive: true });
  browser = await chromium.launch({ channel: 'msedge', env: { ...process.env, XDG_CONFIG_HOME: work, XDG_CACHE_HOME: work } });
  const desktop = await runCase(browser, path.join(projectDir, releaseFilename), combinedFile,
    { width: 1440, height: 1000, locale: 'zh-CN', dark: false, shots });
  const mobile = await runCase(browser, path.join(projectDir, 'dist', releaseFilename), combinedFile,
    { width: 390, height: 844, locale: 'en', dark: true, shots });
  const narrowRecording = process.argv[2] && await checkNarrowRecording(browser, process.argv[2]);
  console.log(JSON.stringify({ browser: browser.version(), desktop, mobile, narrowRecording }, null, 2));
} finally {
  await browser?.close();
  await fs.rm(work, { recursive: true, force: true });
}
