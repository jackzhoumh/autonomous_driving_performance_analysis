import {csvParse, csvParseRows} from 'd3-dsv';
import {samples} from '../../../build/recording-samples.ts';
import {chooseLanguage} from './choose-option.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {projectDir, releaseFilename} from '../../../build/paths.ts';
import {fixture, writeHeadingMcap} from '../../../testing/fixtures/travel-fixture.ts';
import {useReleaseSelectors} from './direct-entry.mjs';
import {unlock} from './login.mjs';

useReleaseSelectors(import.meta.url);

const tabs = {
  trajectory: ['trajectoryChart'],
  trajectorySequence: ['trajectorySequenceChart', 'trajectoryXChart', 'trajectoryYChart'],
  heading: ['headingChart'],
  speed: ['speedChart'],
  solver: ['solverChart'],
};
const svgButtons = {trajectoryChart: 'trajectorySvg', headingChart: 'headingSvg', speedChart: 'speedSvg', solverChart: 'solverSvg'};
const csvButtons = {trajectory: 'trajectoryCsv', heading: 'headingCsv', speed: 'speedCsv'};
const trajectoryStarts = ['planning', 'reference', 'target'];
const expectedFirsts = {
  trajectoryChart: trajectoryStarts,
  trajectorySequenceChart: ['planning', 'integratedPlanning', 'reference', 'target'],
  trajectoryXChart: ['planning', 'integratedPlanning', 'reference', 'target'],
  trajectoryYChart: ['planning', 'integratedPlanning', 'reference', 'target'],
  headingChart: [
    'planning_body', 'planning_integrated_body', 'reference_body', 'target_body',
    'planning_travel', 'planning_integrated_travel', 'reference_travel', 'target_travel',
    'localization_body','lane_line_heading','planning_reference_line_heading',
  ],
  speedChart: ['planning', 'integrated', 'reference', 'target'],
  solverChart: ['控制参考', '控制目标（录包）', '空间插值参考', '复算控制目标'],
};
const expectedZeros = {
  trajectoryChart: trajectoryStarts,
  trajectorySequenceChart: trajectoryStarts,
  trajectoryXChart: trajectoryStarts,
  trajectoryYChart: trajectoryStarts,
  headingChart: ['planning_body', 'reference_body', 'target_body', 'planning_travel', 'reference_travel', 'target_travel', 'localization_body', 'lane_line_heading','planning_reference_line_heading'],
  speedChart: ['planning', 'reference', 'target'],
  solverChart: ['控制参考', '控制目标（录包）', '空间插值参考', '复算控制目标'],
};

async function downloadText(page, button) {
  const ready = page.waitForEvent('download');
  await page.locator('#' + button).click();
  const stream = await (await ready).createReadStream(), chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function readFigure(svg, exported) {
  const screen=svg;
  if (exported) svg = new DOMParser().parseFromString(exported, 'image/svg+xml').documentElement;
  // Wide reports redraw the same data viewport on a 1296-pixel tile.
  // Express each exported marker in screen plot coordinates before comparison.
  const convert=axis=>{
    const limits=root=>{
      const ticks=root.querySelectorAll('text[data-zoom-axis="'+axis+'"]');
      const offset=axis==='y'?4:0;
      return [Number(ticks[0].getAttribute(axis))-offset,Number(ticks[6].getAttribute(axis))-offset];
    };
    const [a,b]=limits(screen),[c,d]=limits(svg);
    return value=>exported ? a+(value-c)*(b-a)/(d-c) : value;
  };
  const cx=convert('x'),cy=convert('y');
  const axis = key => [...svg.querySelectorAll('text[data-zoom-axis="' + key + '"]')].slice(0, 7).map(n => Number(n.textContent));
  const groups = Object.fromEntries([...svg.querySelectorAll('g[data-series][data-mark-kind="nodes"]')].map(group => {
    const nodes = [...group.querySelectorAll('circle, path[data-node]')].map(node => {
      const circle = node.localName === 'circle';
      return {kind: node.localName, size: circle ? Number(node.getAttribute('r')) : Number(node.getAttribute('d').split('l')[1].split(',')[0]),
        start: node.hasAttribute('data-prediction-start'), first: node.hasAttribute('data-first-point'),
        zero: node.hasAttribute('data-zero-time'), title: node.querySelector('title')?.textContent ?? '',
        cx: circle ? cx(Number(node.getAttribute('cx'))) : null,
        cy: circle ? cy(Number(node.getAttribute('cy'))) : null};
    });
    return [group.getAttribute('data-series').split(':').at(-1), nodes];
  }));
  return {x: axis('x'), y: axis('y'), groups};
}

function samePlot(exported,screen) {
  assert.deepEqual(exported.x,screen.x);
  assert.deepEqual(exported.y,screen.y);
  assert.deepEqual(Object.keys(exported.groups),Object.keys(screen.groups));
  for (const [key,nodes] of Object.entries(screen.groups)) {
    const other=exported.groups[key];
    assert.equal(other.length,nodes.length);
    nodes.forEach(({title,cx,cy,...attrs},i)=>{
      const {title:caption,cx:x,cy:y,...exportAttrs}=other[i];
      assert.deepEqual(exportAttrs,attrs);
      assert(caption===title || !title || caption.startsWith(title+' · '));
      if (cx!=null) {near(x,cx,2e-7);near(y,cy,2e-7);}
    });
  }
}

function near(actual, expected, tolerance = 1e-7) {
  assert(Math.abs(actual - expected) <= tolerance, actual + ' differs from ' + expected);
}

function planarAxes(svg) {
  const measure = axis => {
    const labels = [...svg.querySelectorAll('text[data-zoom-axis="' + axis + '"]')];
    const length = Math.abs(Number(labels[6].getAttribute(axis)) - Number(labels[0].getAttribute(axis)));
    return {length, label: labels.at(-1).textContent.trim()};
  };
  return {x: measure('x'), y: measure('y')};
}

// Derive each scale from the same two recorded endpoints, then verify every
// intermediate target node. Historical ego views draw the forward axis vertically.
function checkPhysicalTargets(nodes, rows, swapped = false) {
  assert.equal(nodes.length, rows.length);
  const [screenX, screenY] = swapped ? ['cy', 'cx'] : ['cx', 'cy'];
  const scaleX = (nodes.at(-1)[screenX] - nodes[0][screenX]) / (rows.at(-1)[0] - rows[0][0]);
  const scaleY = (nodes.at(-1)[screenY] - nodes[0][screenY]) / (rows.at(-1)[1] - rows[0][1]);
  assert(swapped ? scaleX < 0 : scaleX > 0);
  assert(scaleY < 0);
  rows.forEach(([x, y], i) => {
    near((nodes[i][screenX] - nodes[0][screenX]) / scaleX, x - rows[0][0]);
    near((nodes[i][screenY] - nodes[0][screenY]) / scaleY, y - rows[0][1]);
  });
  return {x: Math.abs(scaleX), y: Math.abs(scaleY)};
}

async function selectTab(page, tab) {
  await page.locator('#tabs [data-tab="' + tab + '"]').click();
  await page.waitForFunction(() => document.querySelector('#cycleLoadStatus').dataset.state === 'ready');
}

async function checkRecording(browser, html, recording, width, baseline) {
  const context = await browser.newContext({viewport: {width, height: width === 390 ? 844 : 1000}, offline: true});
  try {
    const page = await context.newPage();
    await page.goto(pathToFileURL(path.resolve(html)).href);
    await unlock(page, 'page');
    if (width === 390) {
      await chooseLanguage(page,'en');
      await page.locator('#theme').click();
    }
    await page.locator('#files').setInputFiles(recording);
    await page.waitForFunction(() => document.querySelector('#cycleMeta').textContent.includes('/ 23405'), null, {timeout: 90000});
    await page.locator('#seqInput').fill('22652');
    await page.locator('#jumpSeq').click();
    await page.waitForFunction(() => document.querySelector('#trajectoryLegend').textContent.includes('22652'));
    const figures = {}, csv = {}, legacy = {}, map = {}, spans = {}, geometry = {};
    let egoTargets, mapTargets, recordedSpan;
    const targetRows = text => csvParse(text.replace(/^\uFEFF/,'')).filter(row =>
      row.series.includes(width === 390 ? 'Control target trajectory' : '控制目标轨迹')).map(row=>[Number(row.x_m),Number(row.y_m)]);
    for (const [tab, ids] of Object.entries(tabs)) {
      await selectTab(page, tab);
      if (tab === 'solver') {
        await page.locator('#solverVariant').selectOption('smooth');
        await page.locator('#solverRun').click();
        await page.locator('#solverChart g[data-series="复算控制目标"][data-mark-kind="nodes"]').waitFor();
        await page.waitForFunction(() => document.querySelector('#solverChart')?.dataset.plotState === 'ready');
      }
      if (csvButtons[tab]) {
        const text = await downloadText(page, csvButtons[tab]);
        csv[tab] = createHash('sha256').update(text).digest('hex');
        const parsed=csvParseRows(text.replace(/^\uFEFF/,''));
        const boundary=parsed[0].indexOf('control_id');
        if (!baseline) assert(boundary>0 && parsed[0].includes('analysis_version'));
        legacy[tab]=parsed.map(row=>boundary===-1 ? row : row.slice(0,boundary));
        if (tab === 'trajectory') {
          egoTargets = targetRows(text);
          const ys = parsed.slice(1).map(row => Number(row[4]));
          recordedSpan = Math.max(...ys) - Math.min(...ys);
        }
      }
      for (const id of ids) {
        const chart = page.locator('#' + id), figure = await chart.evaluate(readFigure);
        figures[id] = figure;
        const firsts = expectedFirsts[id], zeros = expectedZeros[id];
        for (const key of firsts) assert(figure.groups[key]?.length, id + ' ' + key);
        const roleCopy = (first, zero) => {
          const en = width === 390;
          if (first && zero) return en ? 'First point · Zero-time point' : '首点 · 0时刻点';
          if (first) return en ? 'First point' : '首点';
          if (zero) return en ? 'Zero-time point' : '0时刻点';
          return '';
        };
        for (const [key, nodes] of Object.entries(figure.groups)) {
          nodes.forEach((node, i) => {
            const first = !baseline && firsts.includes(key) && i === 0;
            const zero = !baseline && zeros.includes(key) && i === 0;
            const start = first || zero;
            if (!baseline) {
              assert.equal(node.start, start, id + ' / ' + key + ' / ' + i);
              assert.equal(node.first, first, id + ' first / ' + key + ' / ' + i);
              assert.equal(node.zero, zero, id + ' zero / ' + key + ' / ' + i);
              const expectedRole = roleCopy(first, zero);
              if (expectedRole) assert(node.title.startsWith(expectedRole), id + ' title / ' + key + ': ' + node.title);
            }
            near(node.size, (node.kind === 'path' ? 4 : nodes.length > 40 ? 2 : 3.2) * (node.start ? 1.75 : 1));
          });
        }
        if (svgButtons[id]) samePlot(await chart.evaluate(readFigure, await downloadText(page, svgButtons[id])), figure);
        if (id === 'trajectoryChart' || id === 'trajectorySequenceChart') {
          const axes = await chart.evaluate(planarAxes);
          geometry[id] = axes;
          const swapped = /^y\b/i.test(axes.x.label);
          assert(/^x\b/i.test(swapped ? axes.y.label : axes.x.label));
          assert(/^y\b/i.test(swapped ? axes.x.label : axes.y.label));
          const scale = checkPhysicalTargets(figure.groups.target, egoTargets, swapped);
          const span = (swapped ? axes.x.length : axes.y.length) / scale.y;
          spans[id] = span;
          if (!baseline) {
            // In this cycle the integrated trace stays within the three source curves.
            near(recordedSpan, 0.011056755755);
            near(span, 1.09 * recordedSpan);
            if (id === 'trajectorySequenceChart') {
              const ys = ['planning','reference','target'].flatMap(k => figure.groups[k].map(n => n.cy));
              for (const node of figure.groups.integratedPlanning) {
                assert(node.cy >= Math.min(...ys) - 1e-6 && node.cy <= Math.max(...ys) + 1e-6);
              }
            }
            assert.equal(await chart.getAttribute('aria-label'), width === 390 ? 'Planar trajectory chart' : '平面轨迹图');
            if (id === 'trajectoryChart') {
              await chart.evaluate(async svg => {
                const nav = document.getElementById('analysisNavigation');
                window.scrollBy(0, svg.getBoundingClientRect().top - nav.getBoundingClientRect().height - 4);
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
              });
              await page.screenshot({path: path.join(projectDir, 'output/playwright/trajectory-lateral-' + width + '.png')});
            }
          }
          await page.locator('#coordinate').selectOption('map');
          map[id] = await chart.evaluate(readFigure);
          if (id === 'trajectoryChart') mapTargets = targetRows(await downloadText(page, 'trajectoryCsv'));
          const mapScale = checkPhysicalTargets(map[id].groups.target, mapTargets);
          near(mapScale.x, mapScale.y);
          await page.locator('#coordinate').selectOption('ego');
          if (!baseline) {
            const hint = page.locator(id === 'trajectoryChart' ? '#trajectoryHover' : '#trajectorySequenceHover');
            assert.match(await hint.innerText(), /0\.01 m/);
          }
        }
      }
    }
    if (!baseline) {
      await selectTab(page, 'trajectory');
      const chart = page.locator('#trajectoryChart');
      const en = width === 390;
      const zeroBefore = figures.trajectoryChart.groups.planning[0];
      await page.locator('#fullPlanning').check();
      await page.waitForFunction(() => document.querySelector('#trajectoryChart g[data-series$=":planning"] [data-first-point]') &&
        document.querySelector('#trajectoryChart g[data-series$=":planning"] [data-zero-time]') &&
        document.querySelector('#trajectoryChart g[data-series$=":planning"] [data-first-point]') !==
        document.querySelector('#trajectoryChart g[data-series$=":planning"] [data-zero-time]'));
      const fullFigure = await chart.evaluate(readFigure);
      const fullPlan = fullFigure.groups.planning;
      const fullFirsts = fullPlan.filter(n => n.first), fullZeros = fullPlan.filter(n => n.zero);
      assert.equal(fullFirsts.length, 1);
      assert.equal(fullZeros.length, 1);
      assert.equal(fullPlan[0], fullFirsts[0]);
      assert.notEqual(fullFirsts[0], fullZeros[0]);
      assert.equal(fullFirsts[0].title, en ? 'First point' : '首点');
      assert.equal(fullZeros[0].title, en ? 'Zero-time point' : '0时刻点');
      assert(fullPlan.length > figures.trajectoryChart.groups.planning.length);
      const firstCircle = chart.locator('g[data-series$=":planning"] [data-first-point]');
      await firstCircle.evaluate(node => {
        const rect = node.getBoundingClientRect();
        window.scrollBy(0, rect.top - innerHeight * 0.5);
      });
      await firstCircle.hover({force: true});
      const firstHover = await page.locator('#trajectoryHover').innerText();
      assert(firstHover.includes(en ? 'First point' : '首点') && !firstHover.includes(en ? 'Zero-time point' : '0时刻点'), firstHover);
      await page.locator('#fullPlanning').uncheck();
      await page.waitForFunction(() => document.querySelector('#trajectoryChart g[data-series$=":planning"] [data-first-point]') ===
        document.querySelector('#trajectoryChart g[data-series$=":planning"] [data-zero-time]'));
      assert.equal((await chart.evaluate(readFigure)).groups.planning[0].cx, zeroBefore.cx);

      await selectTab(page, 'trajectorySequence');
      await page.locator('#sequencePlanning').uncheck();
      await page.waitForFunction(() => document.querySelector('#trajectorySequenceChart')?.dataset.plotState === 'ready');
      const integralFirst = page.locator('#trajectorySequenceChart g[data-series="integratedPlanning"][data-mark-kind="nodes"] [data-first-point]');
      await integralFirst.evaluate(node => {
        const rect = node.getBoundingClientRect();
        window.scrollBy(0, rect.top - innerHeight * 0.5);
      });
      await integralFirst.hover({force: true});
      const integralHover = await page.locator('#trajectorySequenceHover').innerText();
      assert(integralHover.includes(en ? 'First point' : '首点') && !integralHover.includes(en ? 'Zero-time point' : '0时刻点'), integralHover);
      const targetStart = page.locator('#trajectorySequenceChart g[data-series="target"][data-mark-kind="nodes"] [data-prediction-start]');
      await targetStart.hover({force: true});
      const targetHover = await page.locator('#trajectorySequenceHover').innerText();
      assert(targetHover.includes(en ? 'First point · Zero-time point' : '首点 · 0时刻点'), targetHover);
      await page.locator('#sequencePlanning').check();
      await selectTab(page, 'trajectory');

      await page.locator('button[aria-controls="trajectoryChart"][data-chart-action="zoom"]').click();
      await chart.evaluate(svg => {
        const p = new DOMPoint(630, 210).matrixTransform(svg.getScreenCTM());
        svg.dispatchEvent(new WheelEvent('wheel', {bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, deltaY: -500}));
      });
      const zoom = await chart.evaluate(readFigure);
      assert(zoom.y[6] - zoom.y[0] < 0.01);
      await page.locator('button[aria-controls="trajectoryChart"][data-chart-action="zoom"]').click();
      await page.locator('button[aria-controls="trajectoryChart"][data-fit-axis="both"]').click();
      assert.deepEqual((await chart.evaluate(readFigure)).y, figures.trajectoryChart.y);
      await page.locator('#pin').click();
      await page.locator('#next').click();
      await page.waitForFunction(() => document.querySelector('#trajectoryLegend').textContent.includes('22653'));
      for (const source of trajectoryStarts) {
        assert.equal(await chart.locator('g[data-series$=":' + source + '"] [data-prediction-start]').count(), 2);
        assert.equal(await chart.locator('g[data-series$=":' + source + '"] [data-first-point]').count(), 2);
        assert.equal(await chart.locator('g[data-series$=":' + source + '"] [data-zero-time]').count(), 2);
      }
    }
    return {figures, csv, legacy, map, spans, geometry};
  } finally {
    await context.close();
  }
}

async function checkEdges(browser, work) {
  const file = path.join(work, 'curve.mcap'), frame = fixture(1, false, 'empty');
  const initial = frame.control.debug.simple_mpc_debug.raw_input_debug.initial_state;
  Object.assign(initial, {x_m: 0, y_m: 0, body_heading_rad: 0});
  delete initial.front_wheel_angle_rad;
  delete initial.rear_wheel_angle_rad;
  const times = [-0.01, -1e-6, 0, 1e-6, 1.1e-6, ...Array.from({length: 3000}, (_, i) => (i + 1) / 1000)];
  frame.plan.trajectory_point = times.map(t => ({relative_time: t, v: 2, path_point: {
    x: t * 2, y: t === 0 ? undefined : 2 + 0.6 * (t / 3) ** 2, theta: 0, kappa: 0,
  }}));
  const straight = fixture(2, false, 'empty');
  Object.assign(straight.control.debug.simple_mpc_debug.raw_input_debug.initial_state, {x_m: 0, y_m: 0, body_heading_rad: 0});
  straight.plan.trajectory_point = Array.from({length: 31}, (_, i) => ({relative_time: i / 10, v: 2,
    path_point: {x: i / 10, y: 0.002 * i / 30, theta: 0, kappa: 0}}));
  const negativeZero = fixture(3, false, 'empty');
  Object.assign(negativeZero.control.debug.simple_mpc_debug.raw_input_debug.initial_state, {x_m: 0, y_m: 0, body_heading_rad: 0});
  negativeZero.plan.trajectory_point = [-0.52, -0.04, -0.02, 0.08, 0.5, 1.5, 3.0].map(t => ({
    relative_time: t, v: 2, path_point: {x: t * 2, y: 0.2 + 0.05 * t, theta: 0.05, kappa: 0},
  }));
  const exactBoundary = fixture(4, false, 'empty');
  Object.assign(exactBoundary.control.debug.simple_mpc_debug.raw_input_debug.initial_state, {x_m: 0, y_m: 0, body_heading_rad: 0});
  exactBoundary.plan.trajectory_point = [-0.55, -0.05, 0.05, 0.15, 1.0, 3.0].map(t => ({
    relative_time: t, v: 2, path_point: {x: t * 2, y: 0.3, theta: 0.05, kappa: 0},
  }));
  await writeHeadingMcap(file, [frame, straight, negativeZero, exactBoundary]);
  const context = await browser.newContext({offline: true});
  try {
    const page = await context.newPage();
    await page.goto(pathToFileURL(path.join(projectDir, releaseFilename)).href);
    await unlock(page, 'page');
    await page.locator('#files').setInputFiles(file);
    const preview = page.locator('#trajectoryChart');
    await preview.locator('g[data-series]').first().waitFor();
    await page.locator('#seqInput').fill('1');
    await page.locator('#jumpSeq').click();
    await page.waitForFunction(() => document.querySelector('#trajectoryLegend').textContent.includes('· 1 @'));
    await page.locator('#trajReference').uncheck();
    await page.locator('#trajTarget').uncheck();
    const visible = await preview.evaluate(readFigure);
    // The solver center at y = 0 and farthest planning node at 2.6 m both participate in fit.
    near(visible.y[0], -0.117, 0.005);
    near(visible.y[6], 2.717, 0.005);
    assert.equal(await preview.locator('[data-vehicle="initial"]').count(), 1);
    assert.equal(await preview.locator('[data-arrow="travel"]').count(), 0);
    const checkDense = figure => {
      const nodes = figure.groups.planning;
      assert.equal(nodes.length, 1);
      assert(nodes[0].start && nodes[0].first && nodes[0].zero && nodes[0].size === 3.5);
    };
    checkDense(visible);
    checkDense(await preview.evaluate(readFigure, await downloadText(page, 'trajectorySvg')));
    await selectTab(page, 'trajectorySequence');
    for (const id of tabs.trajectorySequence) checkDense(await page.locator('#' + id).evaluate(readFigure));
    await selectTab(page, 'heading');
    await page.locator('#estimateTargetTravel').check();
    const chart = page.locator('#headingChart');
    const estimate = (await chart.evaluate(readFigure)).groups.target_travel;
    assert.deepEqual(estimate.map(n => [n.start, n.first, n.zero, n.size]),
      estimate.map((_, i) => [i === 0, i === 0, i === 0, i === 0 ? 7 : 4]));
    assert(estimate.length > 1 && estimate.every(n => n.kind === 'path'));
    const start = chart.locator('g[data-series="target_travel"] [data-prediction-start]');
    assert(await start.evaluate(node => {
      const clip = node.closest('svg').querySelector('clipPath rect').getBBox(), box = node.getBBox();
      return box.x - 0.99 >= clip.x && box.x + box.width + 0.99 <= clip.x + clip.width;
    }));
    samePlot(await chart.evaluate(readFigure, await downloadText(page, 'headingSvg')),await chart.evaluate(readFigure));
    await selectTab(page, 'trajectory');
    await page.locator('#next').click();
    await page.waitForFunction(() => document.querySelector('#trajectoryLegend').textContent.includes('· 2 @'));
    const checkFloor = async plane => {
      const {y} = await plane.evaluate(readFigure);
      near(y[0], -0.004);
      near(y[6], 0.006);
      near(y[6] - y[0], 0.01);
    };
    await checkFloor(preview);
    await selectTab(page, 'trajectorySequence');
    for (const id of ['sequenceReference', 'sequenceTarget', 'sequenceIntegratedPlanning']) await page.locator('#' + id).uncheck();
    await checkFloor(page.locator('#trajectorySequenceChart'));

    await selectTab(page, 'trajectory');
    await page.locator('#seqInput').fill('3');
    await page.locator('#jumpSeq').click();
    await page.waitForFunction(() => document.querySelector('#trajectoryLegend').textContent.includes('· 3 @'));
    const clippedNeg = (await preview.evaluate(readFigure)).groups.planning;
    assert.equal(clippedNeg.length, 5);
    assert(clippedNeg[0].first && clippedNeg[0].zero && clippedNeg[0].start);
    assert(clippedNeg.slice(1).every(n => !n.start));
    await page.locator('#fullPlanning').check();
    const fullNeg = (await preview.evaluate(readFigure)).groups.planning;
    assert.equal(fullNeg.length, 7);
    assert(fullNeg[0].first && !fullNeg[0].zero);
    assert(!fullNeg[2].first && fullNeg[2].zero);
    assert(fullNeg.filter(n => n.start).length === 2);
    await page.locator('#fullPlanning').uncheck();
    await selectTab(page, 'trajectorySequence');
    for (const id of ['trajectoryXChart', 'trajectoryYChart']) {
      const fig = await page.locator('#' + id).evaluate(readFigure);
      assert(fig.x[0] <= -0.02, id + ' x[0]=' + fig.x[0]);
      assert.equal(fig.groups.planning.length, 5);
      assert(fig.groups.planning[0].first && fig.groups.planning[0].zero);
      assert(await page.locator('#' + id + ' g[data-series="planning"] [data-zero-time]').evaluate(node => {
        const clip = node.closest('svg').querySelector('clipPath rect').getBBox(), box = node.getBBox();
        return box.x - 0.99 >= clip.x && box.x + box.width + 0.99 <= clip.x + clip.width;
      }));
    }
    await selectTab(page, 'heading');
    const negHeading = await chart.evaluate(readFigure);
    assert(negHeading.x[0] <= -0.02, 'heading x[0]=' + negHeading.x[0]);
    assert(negHeading.groups.planning_body[0].first && negHeading.groups.planning_body[0].zero);
    assert(await chart.locator('g[data-series="planning_body"] [data-zero-time]').evaluate(node => {
      const clip = node.closest('svg').querySelector('clipPath rect').getBBox(), box = node.getBBox();
      return box.x - 0.99 >= clip.x && box.x + box.width + 0.99 <= clip.x + clip.width;
    }));

    await selectTab(page, 'trajectory');
    await page.locator('#seqInput').fill('4');
    await page.locator('#jumpSeq').click();
    await page.waitForFunction(() => document.querySelector('#trajectoryLegend').textContent.includes('· 4 @'));
    const clippedBoundary = (await preview.evaluate(readFigure)).groups.planning;
    assert.equal(clippedBoundary.length, 4);
    assert(clippedBoundary[0].first && !clippedBoundary[0].zero && clippedBoundary[0].start);
    assert(clippedBoundary.every(n => !n.zero));
    await page.locator('#fullPlanning').check();
    const fullBoundary = (await preview.evaluate(readFigure)).groups.planning;
    assert.equal(fullBoundary.length, 6);
    assert(fullBoundary[0].first && !fullBoundary[0].zero && fullBoundary[0].start);
    assert(fullBoundary.every(n => !n.zero));
  } finally {
    await context.close();
  }
}

const work = await fs.mkdtemp(path.join(os.tmpdir(), 'trajectory-view-'));
let browser;
try {
  browser = await chromium.launch({channel: 'msedge', env: {...process.env, XDG_CONFIG_HOME: work, XDG_CACHE_HOME: work}});
  await fs.mkdir(path.join(projectDir, 'output/playwright'), {recursive: true});
  const summary = [];
  for (const [width, dir, ext] of [[1440, '', 'mcap'], [390, 'dist', 'record']]) {
    const file = samples.resolve('sample-b.' + ext);
    const current = await checkRecording(browser, path.join(projectDir, dir, releaseFilename), file, width, false);
    const prior = process.argv[2] && await checkRecording(browser, process.argv[2], file, width, true);
    if (prior) {
      for (const tab of ['trajectory','speed','heading']) assert.deepEqual(current.legacy[tab],prior.legacy[tab],tab+' legacy CSV columns');
      for (const id of Object.keys(current.figures)) {
        if (!current.map[id]) {
          if (id !== 'headingChart') assert.deepEqual(current.figures[id].y, prior.figures[id].y);
          assert.deepEqual(current.figures[id].x, prior.figures[id].x);
          continue;
        }
        near(current.spans[id], prior.spans[id]);
        const now = current.geometry[id], previous = prior.geometry[id];
        if (now.x.length === previous.x.length && now.y.length === previous.y.length) {
          assert.deepEqual(current.map[id].x, prior.map[id].x);
          assert.deepEqual(current.map[id].y, prior.map[id].y);
          if (now.x.label === previous.x.label) {
            assert.deepEqual(current.figures[id].x, prior.figures[id].x);
            assert.deepEqual(current.figures[id].y, prior.figures[id].y);
          }
        }
      }
    }
    summary.push({width, ext, oldSpans: prior?.spans, newSpans: current.spans,
      csvSha256: current.csv, baselineCsvSha256: prior?.csv,
      firstNodes: Object.fromEntries(Object.entries(current.figures).map(([id, f]) =>
        [id, Object.values(f.groups).flat().filter(n => n.first).length])),
      zeroNodes: Object.fromEntries(Object.entries(current.figures).map(([id, f]) =>
        [id, Object.values(f.groups).flat().filter(n => n.zero).length]))});
  }
  await checkEdges(browser, work);
  console.log(JSON.stringify({browser: browser.version(), cases: summary, minimumSpanM: 0.01, denseAndEstimated: true}, null, 2));
} finally {
  await browser?.close();
  await fs.rm(work, {recursive: true, force: true});
}
