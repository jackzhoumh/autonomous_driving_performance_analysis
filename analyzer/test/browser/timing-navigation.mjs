import {chooseLanguage} from './choose-option.mjs';
import assert from 'node:assert/strict';
import { DEFAULT_PROFILE } from '../../common/profile.ts';
import { upgradeFixture } from '../../../testing/fixtures/upgrade-fixture.ts';
import { unlock } from './login.mjs';

// Hold completed Worker replies so the test can navigate while real timing data is in flight.
function preparePage(profile) {
  localStorage.setItem('century-control-analysis-profile-v1', JSON.stringify(profile));
  window.timingReplies = [];
  window.cycleReplies = [];
  window.viewReplies = [];
  window.Worker = class extends Worker {
    kinds = new Map();
    postMessage(request, ...transfer) {
      this.kinds.set(request.id, request.kind);
      super.postMessage(request, ...transfer);
    }
    constructor(...args) {
      super(...args);
      this.addEventListener('message', event => {
        const { id, kind } = event.data;
        if (kind === 'progress') return;
        const request = this.kinds.get(id);
        this.kinds.delete(id);
        const replies = request === 'timing' && window.holdTiming ? window.timingReplies :
          request === 'cycle' && window.holdCycle ? window.cycleReplies :
          request && request === window.holdView ? window.viewReplies : undefined;
        if (replies) {
          event.stopImmediatePropagation();
          replies.push((fail = false) => this.onmessage(fail
            ? { data: { id, kind: 'error', message: { key: '操作失败。原始错误见提示。' } } } : event));
        }
      });
    }
  };
}

export async function checkRecordedTimingScroll(page) {
  const originalStatus = await page.locator('#timingStatus').innerText();
  const observation = await page.locator('#timingFigures .timing-figure').first().evaluate(async chart => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const nav = document.getElementById('analysisNavigation'), status = document.getElementById('timingStatus');
    window.scrollBy(0, chart.getBoundingClientRect().top - nav.getBoundingClientRect().height + 12);
    await frame();
    const top = chart.getBoundingClientRect().top, y = scrollY, seq = document.getElementById('seqInput');
    const previous = seq.value;
    document.getElementById('next').click();
    const time = Number(document.getElementById('timeInput').value);
    const wanted = (time - .5).toFixed(6) + ' ～ ' + (time + .5).toFixed(6);
    let maxDriftPx = 0, samples = 0;
    const deadline = performance.now() + 10000;
    do {
      if (!chart.isConnected || performance.now() >= deadline) throw Error('Timing figure or query lost on cycle change');
      maxDriftPx = Math.max(maxDriftPx, Math.abs(chart.getBoundingClientRect().top - top));
      samples++;
      await frame();
    } while (!status.textContent.startsWith(wanted));
    maxDriftPx = Math.max(maxDriftPx, Math.abs(chart.getBoundingClientRect().top - top));
    return { previous, next: seq.value, y, samples, maxDriftPx, interval: status.textContent };
  });
  assert.notEqual(observation.previous, observation.next);
  assert(observation.y > 0 && observation.maxDriftPx <= 2, JSON.stringify(observation));
  await page.locator('#prev').click();
  await page.waitForFunction(previous => document.getElementById('timingStatus').textContent === previous, originalStatus);
  return observation;
}

export async function checkTimingNavigation(browser, url, viewport) {
  const page = await browser.newPage({ offline: true, viewport });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const profile = structuredClone(DEFAULT_PROFILE);
  for (const [topic, group, component] of [['/century/planning', 'planning', '规划'], ['/century/control', 'control', '控制']]) {
    for (let i = 1; i <= 24; i++) profile.timingSignals.push({
      topic, group, component, label: '阶段 ' + i, path: 'latency_stats.total_time_ms', unit: 'ms',
    });
  }
  const figure = name => '#timingFigures [data-component="' + name + '"]';
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const metrics = selector => page.locator(selector).evaluate(node => {
    const viewport=node.querySelector('[data-table-viewport]') ?? node;
    return {top:node.getBoundingClientRect().top,y:scrollY,innerY:viewport.scrollTop,innerX:viewport.scrollLeft};
  });
  const readAt = async selector => {
    await page.locator(selector).evaluate(node => {
      const nav = document.getElementById('analysisNavigation');
      window.scrollBy(0, node.getBoundingClientRect().top - nav.getBoundingClientRect().height + 12);
    });
    await frames();
    return metrics(selector);
  };
  const deviations = [];
  const samePosition = (before, after, label) => {
    const delta = Math.abs(after.top - before.top);
    assert(delta <= 2, label + ' moved by ' + delta + ' px');
    assert.deepEqual([after.innerX, after.innerY], [before.innerX, before.innerY], label);
    deviations.push(delta);
  };
  const held = count => page.waitForFunction(n => window.timingReplies.length === n, count);
  const release = (fail = false) => page.evaluate(fail => window.timingReplies.pop()(fail), fail);
  const badge = page.locator('#cycleLoadStatus');
  const done = interval => page.waitForFunction(prefix =>
    document.getElementById('timingStatus').textContent.startsWith(prefix), interval);
  const tab = id => page.locator('#tabs [data-tab="' + id + '"]').click();
  const atTabTop = async id => {
    await frames();
    const { gap, margin, scroll } = await page.locator('#' + id + 'Page').evaluate(panel => {
      const nav = document.getElementById('analysisNavigation');
      return { gap: panel.getBoundingClientRect().top - nav.getBoundingClientRect().bottom,
        margin: parseFloat(getComputedStyle(nav).marginBottom), scroll: scrollY };
    });
    assert(scroll > 0 && Math.abs(gap - margin) <= 2, id + ' landing gap ' + gap + ', scroll ' + scroll);
  };
  try {
    await page.addInitScript(preparePage, profile);
    await page.goto(url);
    await unlock(page, 'page');
    assert.equal(await page.evaluate(() => scrollY), 0);
    await tab('timing');
    await atTabTop('timing'); // Collapsed timeline, short panel.
    const buffer = Buffer.from(await (await upgradeFixture(true)).arrayBuffer());
    await page.evaluate(() => { window.holdCycle = true; });
    await page.locator('#files').setInputFiles({ name: 'timing-navigation.mcap', mimeType: 'application/octet-stream', buffer });
    await done('0.000000 ～ 0.502000 s');
    await page.waitForFunction(() => window.cycleReplies.length === 1);
    assert.equal(await badge.innerText(), '数据加载中', 'the visible time window arrived before its cycle');
    await page.evaluate(() => { window.holdCycle = false; window.cycleReplies.pop()(); });
    await page.waitForFunction(() => document.getElementById('cycleLoadStatus').dataset.state === 'ready');
    for (const box of await page.locator('#timingComponents tbody input').all()) await box.check();
    assert.equal(await page.locator('#timingFigures .timing-figure').count(), 3);
    const directory = page.locator('#analysisSectionNav');
    if (await directory.isVisible()) {
      await frames();
      for (const title of await page.locator('#timingFigures h4').all()) {
        assert(await directory.getByRole('link', { name: await title.innerText(), exact: true }).isVisible());
      }
    }
    const mode = page.locator('#timingChartMode');
    const compareTicks = () => page.locator('#timingChart [data-zoom-axis="x"]').allTextContents();
    await mode.selectOption('compare');
    if (await directory.isVisible()) {
      await directory.getByRole('link', { name: '组件耗时对比', exact: true }).waitFor();
      assert.equal(await directory.getByRole('link', { name: '底盘耗时', exact: true }).count(), 0);
    }
    const initialTicks = await compareTicks();
    await page.locator('button[aria-controls="timingChart"][data-chart-action="zoom"]').click();
    await page.locator('#timingChart').evaluate(svg => {
      const point = new DOMPoint(620, 260).matrixTransform(svg.getScreenCTM());
      svg.dispatchEvent(new WheelEvent('wheel', { clientX: point.x, clientY: point.y, deltaY: -450, cancelable: true }));
    });
    assert.notDeepEqual(await compareTicks(), initialTicks);
    await page.locator('button[aria-controls="timingChart"][data-chart-action="zoom"]').click();
    await mode.selectOption('components');

    const chart = figure('底盘'), table = '#timingControl';
    const before = await readAt(chart);
    await page.evaluate(() => { window.holdTiming = true; });
    await page.locator('#next').click();
    await held(1);
    assert.equal(await badge.innerText(), '数据加载中');
    assert.equal(await badge.evaluate(el => getComputedStyle(el).color), 'rgb(128, 81, 10)');
    assert.match(await page.locator('#timingStatus').innerText(), /当前显示 0\.000000 ～ 0\.502000 s/);
    samePosition(before, await metrics(chart), 'Pending chart');
    await readAt(table);
    await page.locator(table).evaluate(node => (node.querySelector('[data-table-viewport]') ?? node).scrollTo(100,170));
    const tablePosition = await metrics(table);
    assert.equal(tablePosition.innerY, 170);
    if (viewport.width < 500) assert(tablePosition.innerX > 0);
    await release();
    await done('0.000000 ～ 0.602000 s');
    await page.waitForFunction(()=>document.querySelector('#cycleLoadStatus').dataset.state==='ready');
    assert.equal(await badge.innerText(), '数据加载完成');
    samePosition(tablePosition, await metrics(table), 'Table after manual scroll');

    const beforeBurst = await readAt(chart);
    await page.locator('#next').press('ArrowRight');
    await held(1);
    await page.locator('#seqInput').fill('4');
    await page.locator('#jumpSeq').click();
    await held(2);
    assert.equal(await badge.getAttribute('data-state'), 'loading');
    samePosition(beforeBurst, await metrics(chart), 'Overlapping queries');
    await release(); // Deliver the latest result first, then the obsolete result.
    await done('0.002000 ～ 1.002000 s');
    const afterBurst = await metrics(chart);
    samePosition(beforeBurst, afterBurst, 'Chart after planning rows disappeared');
    assert(beforeBurst.y - afterBurst.y > 100, 'The shorter planning table must change the document scroll offset');
    await release(true);
    await frames();
    assert.equal(await badge.getAttribute('data-state'), 'ready', 'obsolete error cannot fail the latest cycle');
    samePosition(afterBurst, await metrics(chart), 'Obsolete reply');
    assert.match(await page.locator('#timingStatus').innerText(), /^0\.002000 ～ 1\.002000 s/);
    await mode.selectOption('compare');
    const currentTicks = await compareTicks();
    await page.locator('button[aria-controls="timingChart"][data-fit-axis="both"]').click();
    assert.deepEqual(await compareTicks(), currentTicks, 'Comparison opens at the new window after a cycle change');
    await mode.selectOption('components');

    await page.locator('#events').evaluate(track => {
      const slider=document.querySelector('#timeline [role="slider"]'), box=track.getBoundingClientRect();
      const min=Number(slider.getAttribute('aria-valuemin')), max=Number(slider.getAttribute('aria-valuemax'));
      for (const time of [.102,.122]) {
        const x=box.left+(time-min)/(max-min)*box.width;
        track.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:x,clientY:box.top+box.height/2}));
      }
    });
    await held(1); await release();
    await done('0.000000 ～ 0.622000 s');
    const missing = await readAt(figure('规划'));
    await page.locator('#timeInput').fill('0.502');
    await page.locator('#jumpTime').click();
    await held(1); await release();
    await done('0.002000 ～ 1.002000 s');
    assert.equal(await page.locator(figure('规划')).count(), 0);
    const nearest = await metrics(figure('控制'));
    const maxScroll = await page.evaluate(() => document.scrollingElement.scrollHeight - innerHeight);
    assert(Math.abs(nearest.top - missing.top) <= 2 || Math.abs(nearest.y - maxScroll) <= 2, 'Adjacent chart fallback');

    // Follow a full-screen component across a change of window that removes it.
    await page.locator('#timeInput').fill('0.122');
    await page.locator('#timeInput').press('Enter');
    await held(1); await release();
    await done('0.000000 ～ 0.622000 s');
    const planningFullscreen = page.locator(figure('规划')).locator('button[data-chart-action="fullscreen"]');
    await planningFullscreen.click();
    assert.equal(await planningFullscreen.getAttribute('aria-pressed'), 'true');
    await page.locator('#timeInput').fill('0.502');
    await page.locator('#timeInput').press('Enter');
    await held(1); await release();
    await done('0.002000 ～ 1.002000 s');
    assert.equal(await page.locator(figure('规划')).count(), 0);
    assert.equal(await page.locator('html.chart-fullscreen').count(), 0, 'removing the active chart restores the workspace');

    await page.locator('#timingStart').fill('10');
    await page.locator('#timingEnd').fill('11');
    await page.locator('#timingRun').click();
    await held(1);
    await readAt(chart);
    await release();
    await done('10.000000 ～ 11.000000 s');
    assert.equal(await badge.getAttribute('data-state'), 'ready', 'a valid empty window finished loading');
    const empty = page.locator('#timingFigures > p');
    assert.match(await empty.innerText(), /没有可绘制/);
    assert(await empty.evaluate(node => node.getBoundingClientRect().bottom > document.getElementById('analysisNavigation').getBoundingClientRect().bottom &&
      node.getBoundingClientRect().top < innerHeight), 'Empty chart message in view');

    await page.locator('#timingWindow').selectOption('current');
    await held(1);
    await chooseLanguage(page,'en');
    assert.match(await page.locator('#timingStatus').innerText(), /Showing 10\.000000 to 11\.000000 s/);
    await page.locator('#timingCancel').click();
    await release();
    assert.equal(await badge.innerText(), 'Data loading cancelled');
    assert.match(await page.locator('#timingStatus').innerText(), /Timing query canceled.*Showing 10\.000000 to 11\.000000 s/);
    await chooseLanguage(page,'zh-CN');
    await page.locator('#timingRun').click();
    await held(1); await release(true);
    await page.waitForFunction(() => document.getElementById('cycleLoadStatus').dataset.state === 'failed');
    assert.equal(await badge.innerText(), '数据加载失败');
    assert.equal(await badge.evaluate(el => getComputedStyle(el).color), 'rgb(146, 44, 32)');
    await page.locator('#theme').click();
    await chooseLanguage(page,'en');
    assert.equal(await badge.innerText(), 'Data loading failed');
    assert.equal(await badge.evaluate(el => getComputedStyle(el).color), 'rgb(255, 173, 159)');
    await chooseLanguage(page,'zh-CN');
    await page.locator('#theme').click();
    await page.locator('#timingRun').click();
    await held(1);
    await tab('statistics');
    await atTabTop('statistics');
    const deep = await readAt('#wheelTimeChart');
    await tab('statistics');
    await release();
    await frames();
    assert.equal(await badge.getAttribute('data-state'), 'ready', 'leaving a pending timing page');
    samePosition(deep, await metrics('#wheelTimeChart'), 'Current tab click and late timing reply');
    await tab('timing');
    await atTabTop('timing');
    await held(1); await release();
    await done('0.002000 ～ 1.002000 s');
    await atTabTop('timing');
    const others = await page.locator('#tabs [data-tab]:not(.active)').evaluateAll(buttons => buttons.map(button => button.dataset.tab));
    for (const id of others) {
      await page.evaluate(() => window.scrollBy(0, 450));
      await tab(id);
      await atTabTop(id);
    }
    await page.locator('#close').click();
    assert(await badge.isHidden());
    assert.equal(await badge.textContent(), '');
    await tab('trajectory');
    await page.evaluate(() => { window.holdTiming = false; });
    await page.locator('#files').setInputFiles({ name: 'reopened.mcap', mimeType: 'application/octet-stream', buffer });
    await page.waitForFunction(() => document.getElementById('cycleLoadStatus').dataset.state === 'ready');
    for (const [activeTab, request] of [['solver', 'mpcRecorded'], ['cilqrCost', 'cilqrCost'], ['runtimeState', 'stateEvents'],
      ['faults', 'cycleRaw'], ['statistics', 'statistics']]) {
      await page.evaluate(kind => { window.holdView = kind; }, request);
      await tab(activeTab);
      if (activeTab === 'faults') await page.locator('#faultsPage details:has(#rawTree) > summary').click();
      if (activeTab === 'statistics') await page.locator('#statsWindow').selectOption('1');
      await page.waitForFunction(() => window.viewReplies.length > 0);
      assert.equal(await badge.getAttribute('data-state'), 'loading', activeTab + ': wait for visible data');
      await page.evaluate(() => { window.holdView = undefined; window.viewReplies.splice(0).forEach(reply => reply()); });
      await page.waitForFunction(() => document.getElementById('cycleLoadStatus').dataset.state === 'ready');
    }
    assert.deepEqual(errors, []);
    return { viewport, maxDriftPx: Math.max(...deviations), tableScroll: [tablePosition.innerX, tablePosition.innerY],
      scrollChangeAfterRowsRemovedPx: beforeBurst.y - afterBurst.y };
  } finally { await page.close(); }
}
