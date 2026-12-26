import {chooseLanguage} from './choose-option.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import playwrightUtils from 'playwright-core/lib/utilsBundle';
import { replanFixture } from '../../../testing/fixtures/replans.ts';
import { upgradeFixture } from '../../../testing/fixtures/upgrade-fixture.ts';
import { unlock } from './login.mjs';
import { checkChartExit, checkFloatingControls } from './chart-viewport.mjs';

async function checkMarkerSpacing(page, rowCount) {
  const range = page.locator('#timeline');
  await range.scrollIntoViewIfNeeded();
  const geometry = await page.evaluate(() => {
    const input = document.querySelector('#timeline'), box = input.getBoundingClientRect();
    const rails = [document.querySelector('#aebRail'), document.querySelector('#replanRail')].filter(r => !r.hidden);
    const rows = rails.map(rail => {
      const glyph = rail.querySelector('path').getBoundingClientRect(), hit = rail.querySelector('button').getBoundingClientRect();
      const x = hit.left + hit.width / 2;
      const samples=[hit.top+1,hit.bottom-1].map(y=>document.elementFromPoint(x,y));
      const sameTarget=node=>{
        if (rail.querySelector('button').contains(node)) return true;
        if (!node?.closest('[data-event-graphic]') || node.getAttribute('fill-opacity')!=='0') return false;
        const region=node.getBoundingClientRect();
        return Math.abs(region.top-hit.top)<1 && Math.abs(region.bottom-hit.bottom)<1 &&
          Math.abs(region.left-hit.left)<1 && Math.abs(region.right-hit.right)<1;
      };
      return {top:glyph.top,bottom:glyph.bottom,height:glyph.height,hit:hit.height,
        independent:samples.every(sameTarget),
        hitSamples:samples.map(node=>node?.outerHTML.slice(0,160)),x,hitTop:hit.top};
    });
    const thumb = input.querySelector('[role="slider"]'), handle = thumb.getBoundingClientRect();
    const painted = getComputedStyle(thumb,'::after');
    const ring = Number(/ (\d+(?:\.\d+)?)px$/.exec(painted.boxShadow)?.[1] ?? 0);
    const diameter = parseFloat(painted.height)+2*ring;
    return {rows,diameter,x:Math.floor(handle.left + handle.width/2 - box.left),
      y:box.top,thumbTop:handle.top+handle.height/2-diameter/2};
  });
  const { rows, diameter } = geometry, last = rows.at(-1);
  assert.equal(rows.length, rowCount);
  assert.equal(diameter, 16);
  for (const row of rows) assert.deepEqual([row.height,row.hit,row.independent],[8,16,true],JSON.stringify(row));
  const rowGap = rows.length === 2 ? rows[1].top - rows[0].bottom : undefined;
  if (rowCount === 2) assert.equal(rowGap, 4);
  assert.equal(geometry.thumbTop - last.bottom, 4);
  // Measure the painted slider handle against the same scanline outside the handle.
  const png = playwrightUtils.PNG.sync.read(await range.screenshot({scale:'css'}));
  const backgroundX = geometry.x < png.width / 2 ? png.width - 12 : 12;
  const ink = [];
  for (let y = 0; y < png.height; y++) {
    const center = 4 * (y * png.width + geometry.x), back = 4 * (y * png.width + backgroundX);
    if ([0,1,2].some(c => Math.abs(png.data[center+c] - png.data[back+c]) > 20)) ink.push(y);
  }
  assert(ink.length >= 2);
  assert.equal(ink.at(-1)-ink[0]+1,diameter,JSON.stringify({ink,diameter,trackTop:geometry.y}));
  const paintedGap = Math.floor(geometry.y) + ink[0] - Math.round(last.bottom);
  assert.equal(paintedGap, 4);
  return { rowCount, rowGap, paintedGap, diameter, hit: rows[0].hit };
}

async function checkRepeatedChanges(page, mobile, upload, bySeq, screenshot) {
  const levels = [1,3,3,1,2,1,3,3,1];
  await upload({ extraAebFrames: levels.map((level, i) => ({level, seq:8000+i, ms:30000+20000*i})) });
  const rail = page.locator('#aebHits'), list = page.locator('#listAeb'), current = page.locator('#replanRows tr[aria-current="true"]');
  await bySeq(1001, 2);
  const up = rail.getByRole('button', {name:/1006/}), end = rail.getByRole('button', {name:/1008/});
  const glyph = (button, atEnd) => button.evaluate((b, atEnd) => {
    const svg = b.closest('.event-rail').querySelector('svg');
    const paths = [...svg.querySelectorAll('path')].filter(path=>path.getAttribute('fill-opacity')!=='0' && path.getAttribute('fill')!=='none');
    const x = parseFloat(b.style.left) + 10, y = paths[0].getBBox().y;
    const center = x + (atEnd ? 4 : 0);
    const inside = (dx, dy) => paths.some(path=>path.isPointInFill(new DOMPoint(center + dx,y + dy)));
    const screen = point => new DOMPoint(point, y + 4).matrixTransform(svg.getScreenCTM());
    const points = (atEnd ? [x-2,center] : [center]).map(point => {
      const p = screen(point);
      const node=document.elementFromPoint(p.x,p.y);
      return {x:p.x,y:p.y,filled:inside(point-center,4),hit:b.contains(node) ||
        Boolean(node?.closest('[data-event-graphic]') && node.getAttribute('fill-opacity')==='0')};
    });
    return { wideAtTop:inside(2,1), wideAtBottom:inside(2,7), points };
  }, atEnd);
  const rising = await glyph(up, false);
  assert.deepEqual([rising.wideAtTop,rising.wideAtBottom], [false,true]);
  assert(rising.points.every(p => p.filled && p.hit));
  await up.press('Enter');
  assert.equal(await page.locator('#seqInput').inputValue(), '1006');
  await list.click();
  assert.equal(await current.count(), 1);
  assert.equal(await current.locator('td').nth(2).innerText(), '8006');
  await page.locator('#closeReplans').click();
  await bySeq(1007, 2);
  await list.click();
  assert.deepEqual(await page.locator('#replanRows tr[data-current-segment] td:nth-child(3)').allTextContents(), ['8000','8008']);
  await page.locator('#closeReplans').click();
  for (const side of [0,1]) {
    await bySeq(1007, 2);
    const falling = await glyph(end, true);
    assert.deepEqual([falling.wideAtTop,falling.wideAtBottom], [true,false]);
    const p = falling.points[side];
    assert(p.filled && p.hit,JSON.stringify({side,falling}));
    if (mobile) await page.touchscreen.tap(p.x,p.y); else await page.mouse.click(p.x,p.y);
    assert.equal(await page.locator('#seqInput').inputValue(), '1008');
  }
  assert.match(await list.innerText(), /(?:段尾 · 降级|End · De-escalation) HIGH → LOW/);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (screenshot) await page.locator('#timelinePanel').screenshot({path:screenshot.replace('replan-control-state','timeline-level-changes')});
}

async function checkRecordedChanges(page, capture, mobile) {
  const name = path.basename(capture);
  const cases = mobile ? [[32940,164447,164443,'MEDIUM → LOW'],[39686,198182,198178,'MEDIUM → HIGH']]
    : [[151724,758887,758884,'LOW → MEDIUM'],[161724,808897,808893,'LOW → MEDIUM']];
  await page.locator('#files').setInputFiles(capture);
  await page.waitForFunction(name => document.querySelector('#cycleSource').textContent.includes(name), name, {timeout:180000});
  for (const [source, selected, target, change] of cases) {
    await page.locator('#seqInput').fill(String(selected)); await page.locator('#jumpSeq').click();
    const button = page.locator('#listAeb');
    assert((await button.innerText()).endsWith(change));
    await button.click();
    const row = page.locator('#replanRows tr[aria-current="true"]');
    assert.equal(await row.count(), 1);
    assert.equal(await row.locator('td').nth(2).innerText(), String(source));
    assert((await row.locator('.moment-change').innerText()).endsWith(change));
    assert.match(await row.locator('td').nth(5).innerText(), /实际消费的 AEB|AEB consumed by control/);
    await row.locator('button').click();
    assert.equal(await page.locator('#seqInput').inputValue(), String(target));
  }
}

export async function checkReplanTimeline(browser, url, { width, single, continuous, aebCapture, switchCapture, screenshot }) {
  const mobile = width < 600;
  const page = await browser.newPage({ viewport: { width, height: mobile ? 844 : 1000 }, offline: true, hasTouch: mobile });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const waitCycle = async (seq, flag) => {
    const value = (mobile ? 'Replanning: ' : '重规划：') + (mobile ? ['No', 'Yes', 'Unknown'] : ['否', '是', '未知'])[flag];
    const badgeClass = ['normal', 'abnormal', 'unknown'][flag];
    await page.waitForFunction(([seq, value, badgeClass]) => {
      const replan = document.querySelector('#cycleReplan');
      return document.querySelector('#seqInput').value === String(seq)
        && replan.textContent === value && replan.classList.contains(badgeClass);
    }, [seq, value, badgeClass]);
  };
  const bySeq = async (seq, flag) => {
    await page.locator('#seqInput').fill(String(seq));
    await page.locator('#jumpSeq').click();
    await waitCycle(seq, flag);
  };
  const upload = async options => {
    const file = replanFixture(options);
    const name = 'very-long-source-'.repeat(8) + (options?.only ?? (options?.extraAebFrames?.length ?? 'both'))
      + (options?.withControl ? '-control' : '') + '.record';
    await page.locator('#files').setInputFiles({name, mimeType:'application/octet-stream', buffer:Buffer.from(await file.arrayBuffer())});
    await page.waitForFunction(name => document.querySelector('#fileSummary').textContent.includes(name), name);
  };
  const replanButton = page.locator('#listReplans'), aebButton = page.locator('#listAeb');
  const rows = page.locator('#replanRows tr'), currentRows = page.locator('#replanRows tr[data-current-segment]');
  const jumpReplan = async (index, seq) => {
    await replanButton.click();
    await rows.nth(index).locator('button').click();
    await waitCycle(seq, 1);
  };
  try {
    await page.goto(url);
    await unlock(page, 'page');
    if (mobile) { await chooseLanguage(page,'en'); await page.locator('#theme').click(); }
    await upload();
    await waitCycle(1, 1);
    const geometry = await page.locator('#cycleMeta').evaluate(row => {
      const visible = [...row.children].filter(node => !node.hidden);
      const next = selector => visible[visible.indexOf(document.querySelector(selector)) + 1];
      return {
        centers: visible.map(n => { const r = n.getBoundingClientRect(); return (r.top + r.bottom) / 2; }),
        sourceLast: visible.at(-1) === document.querySelector('#cycleSource'),
        sequenceAfterTime: next('#cycleTime') === document.querySelector('#cycleSequence'),
        stateAfterSequence: next('#cycleSequence') === document.querySelector('#cycleControlState'),
        solveAfterState: next('#cycleControlState') === document.querySelector('#cycleSolve'),
        width: row.clientWidth, content: row.scrollWidth, pageWidth: document.documentElement.scrollWidth, viewport: innerWidth,
      };
    });
    assert.equal(geometry.centers.length, 9);
    assert(await page.locator('#cycleLoadStatus').evaluate(el => el.previousElementSibling === null &&
      el.nextElementSibling === document.getElementById('cycleCount')));
    assert.equal(await page.locator('#cycleLoadStatus').innerText(), mobile ? 'Data loaded' : '数据加载完成');
    assert.equal(await page.locator('#cycleLoadStatus').evaluate(el => getComputedStyle(el).color),
      mobile ? 'rgb(145, 223, 181)' : 'rgb(36, 100, 67)');
    assert(geometry.sourceLast && geometry.sequenceAfterTime && geometry.stateAfterSequence && geometry.solveAfterState);
    const state = page.locator('#cycleControlState');
    assert.equal(await state.innerText(), mobile ? 'Control state: Unrecorded' : '控制状态：未记录');
    const markBox = await page.locator('#replanRail svg path').first().evaluate(path => {
      const box = path.getBBox();
      return [box.y, box.height, document.querySelector('#replanHits button').getBoundingClientRect().height];
    });
    assert.deepEqual(markBox, [4, 8, 16]);
    assert(Math.max(...geometry.centers) - Math.min(...geometry.centers) <= 1);
    assert(geometry.pageWidth <= geometry.viewport);
    assert(mobile ? geometry.content > geometry.width : geometry.content <= geometry.width);
    assert((await page.locator('#cycleSource').getAttribute('title')).includes('very-long-source-'.repeat(8)));
    if (mobile) {
      await page.locator('#cycleMeta').press('ArrowRight');
      await page.waitForFunction(() => document.querySelector('#cycleMeta').scrollLeft > 0);
      await page.locator('#cycleSource').scrollIntoViewIfNeeded();
      assert(await page.locator('#cycleSource').evaluate(n => n.getBoundingClientRect().right <= innerWidth));
      await waitCycle(1, 1);
    }
    assert.equal(await page.locator('#prevReplan,#nextReplan').count(), 0);
    assert(await aebButton.evaluate(el => el.nextElementSibling === document.querySelector('#listReplans')));
    const markerStyles = await page.evaluate(() => [document.querySelector('#aebRail'),document.querySelector('#replanRail')].map(rail => ({
      color: getComputedStyle(rail).color, top: rail.getBoundingClientRect().top, width: rail.getBoundingClientRect().width,
      height: rail.querySelector('svg path').getBBox().height, hit: rail.querySelector('button').getBoundingClientRect().height,
    })));
    assert(markerStyles[0].top < markerStyles[1].top && markerStyles[0].color !== markerStyles[1].color);
    assert.equal(markerStyles[0].width, markerStyles[1].width);
    assert.deepEqual(markerStyles.map(m => [m.height,m.hit]), [[8,16],[8,16]]);
    const spacing = [await checkMarkerSpacing(page, 2)];
    await jumpReplan(0, 2);
    await bySeq(3, 1);
    assert.equal(await replanButton.innerText(), mobile ? 'Replanning times · Event 1 · In progress' : '重规划时刻 · 第 1 段 · 段中');
    assert.equal(await aebButton.innerText(), mobile ? 'AEB times · Event 1 · In progress · Escalation LOW → HIGH' : 'AEB 时刻 · 第 1 段 · 段中 · 升级 LOW → HIGH');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    for (const button of [replanButton, aebButton]) {
      await button.press('Enter');
      const exact = button === aebButton;
      assert.equal(await currentRows.count(), exact ? 1 : 2);
      const badge = currentRows.locator('.moment-badge').first();
      assert.equal(await badge.innerText(), exact ? (mobile ? 'Current' : '当前') : (mobile ? 'Current event' : '当前段'));
      assert(await badge.evaluate(el => {
        const b = el.getBoundingClientRect(), box = document.querySelector('#replanTable').getBoundingClientRect();
        return b.left >= box.left - 1 && b.right <= box.right + 1 && b.top >= box.top && b.bottom <= box.bottom;
      }));
      if (button === aebButton) {
        assert.equal(await rows.count(), 5);
        assert.equal(await currentRows.locator('td').nth(2).innerText(), '101');
        assert.equal(await currentRows.locator('td').nth(6).innerText(), 'HIGH');
        assert.deepEqual(await rows.locator('.moment-change').allTextContents(), mobile
          ? ['Escalation LOW → HIGH','De-escalation HIGH → LOW'] : ['升级 LOW → HIGH','降级 HIGH → LOW']);
        if (screenshot) await page.locator('#replanDialog').screenshot({path:screenshot.replace('replan-control-state','aeb-level-change-list')});
        const name = rows.first().locator('.moment-file');
        assert(await name.evaluate(el => el.scrollWidth > el.clientWidth));
        if (mobile) await name.tap(); else await name.focus();
        const expanded=await name.evaluate(el=>({focused:el===document.activeElement,scroll:el.scrollWidth,width:el.clientWidth,
          text:el.innerText, title:el.title, hint:el.dataset.hintTitle}));
        assert(expanded.focused && expanded.scroll<=expanded.width && expanded.text===(expanded.title||expanded.hint),JSON.stringify(expanded));
      }
      await page.locator('#closeReplans').press('Enter');
    }
    await jumpReplan(1, 4); await jumpReplan(3, 8); await jumpReplan(1, 4);
    await bySeq(5, 1);
    assert.match(await aebButton.innerText(), /(?:段尾 · 降级|End · De-escalation) HIGH → LOW/);
    await aebButton.click();
    assert.equal(await currentRows.count(), 1);
    assert.equal(await currentRows.locator('td').nth(2).innerText(), '102');
    await currentRows.locator('button').click(); await waitCycle(4, 1);
    await bySeq(6, 0); await bySeq(7, 2);
    await page.locator('#timeInput').fill('0.066');
    await page.locator('#timeInput').press('Enter'); await waitCycle(6, 0);
    await page.locator('#seqInput').fill('7');
    await page.locator('#seqInput').press('Enter'); await waitCycle(7, 2);
    await page.evaluate(() => document.querySelector('#cycleReplan').click());
    assert(await page.locator('#replanDetails').isHidden());
    await page.locator('#cycleReplan').hover();
    await page.locator('#replanDetails').waitFor({ state: 'visible' });
    assert(await page.locator('#modeDetails').isHidden());
    await page.locator('#replanSettings').click();
    await unlock(page, 'settings');
    assert.equal(await page.locator('#bindingKey').inputValue(), 'planningReplan');
    await page.keyboard.press('Escape');
    await page.locator('#settingsDialog').waitFor({ state: 'hidden' });
    assert(await page.locator('#replanDetails').isHidden());
    await page.locator('#timeInput').fill('0.066');
    await page.locator('#jumpTime').click(); await waitCycle(6, 0);
    await page.locator('#listReplans').press('Enter');
    assert.equal(await rows.count(), 4);
    assert.equal(await rows.nth(2).locator('button').count(), 0);
    assert.equal(await rows.nth(2).locator('td').nth(3).innerText(), '0.080000000');
    assert.match(await rows.last().innerText(), /仅时间关联|matched by time only/i);
    await page.locator('#closeReplans').click();
    const hit = page.locator('#replanHits button').first();
    if (mobile) await hit.tap(); else await hit.press('Enter');
    await page.locator('#replanDialog[open]').waitFor();
    assert((await rows.count()) >= 2);
    await rows.nth(1).locator('button').click(); await waitCycle(4, 1);
    const range = page.locator('#timeline');
    await range.getByRole('slider').press('Home'); await waitCycle(1, 1);
    await range.getByRole('slider').press('ArrowRight'); await waitCycle(2, 1);
    await range.getByRole('slider').press('End'); await waitCycle(9, 2);
    const track = await page.locator('#events').boundingBox();
    let thumb = await range.boundingBox();
    const at = async (x, y) => mobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
    await at(thumb.x + 1, thumb.y + thumb.height / 2); await waitCycle(1, 1);
    thumb = await range.boundingBox();
    await at(track.x + track.width * .5, thumb.y + thumb.height / 2); await waitCycle(8, 1);
    const clicked = await page.locator('#cycleMeta').innerText();
    await page.locator('#timeInput').fill('10.0005'); await page.locator('#jumpTime').click(); await waitCycle(8, 1);
    assert.equal(await page.locator('#cycleMeta').innerText(), clicked);
    const lastTrack = await page.locator('#events').boundingBox();
    await at(lastTrack.x + lastTrack.width - 1, lastTrack.y + lastTrack.height / 2); await waitCycle(9, 2);
    if (!mobile) {
      thumb = await range.boundingBox();
      await page.mouse.move(thumb.x + thumb.width - 8, thumb.y + thumb.height / 2);
      await page.mouse.down();
      await page.mouse.move(thumb.x + 8, thumb.y + thumb.height / 2, {steps:12});
      await page.mouse.up();
      await waitCycle(1, 1);
      await range.getByRole('slider').press('End'); await waitCycle(9, 2);
    }
    await page.evaluate(() => {
      const slider = document.querySelector('#timeline');
      slider.value = slider.min; slider.dispatchEvent(new Event('input'));
      for (const index of [3,1]) {
        document.querySelector('#listReplans').click();
        document.querySelectorAll('#replanRows tr')[index].querySelector('button').click();
      }
    });
    await waitCycle(4, 1);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator('#seqInput').inputValue(), '4');
    const aebHit = page.locator('#aebHits button').first();
    if (mobile) await aebHit.tap(); else await aebHit.press('Enter');
    assert.equal(await page.locator('#replanTitle').innerText(), mobile ? 'AEB times' : 'AEB 时刻');
    await rows.first().locator('button').click(); await waitCycle(2, 1);
    await upload({ only: 'planning' });
    await page.waitForFunction(() => document.querySelector('#timelineSignalSource').value === 'planning' &&
      document.querySelector('#cycleLoadStatus').dataset.state === 'ready');
    assert(await page.locator('#cycleMeta').isVisible());
    assert(await page.locator('#cycleControlState').isHidden());
    await page.locator('#listReplans').click();
    assert.equal(await rows.count(), 4);
    assert.equal(await rows.locator('button').count(), 0);
    await page.locator('#closeReplans').press('Enter');
    await upload({ only: 'aeb' });
    await page.waitForFunction(() => document.querySelector('#timelineSignalSource').value === 'aeb' &&
      document.querySelector('#cycleLoadStatus').dataset.state === 'ready');
    await aebButton.click();
    await page.waitForFunction(() => !document.querySelector('#replanTable').hidden && document.querySelector('#eventLevelHeading').hidden === false);
    assert.equal(await rows.count(), 5);
    assert.equal(await rows.locator('button').count(), 0);
    assert.equal(await currentRows.count(), 0);
    await page.locator('#closeReplans').press('Enter');
    for (const only of ['aeb','planning']) {
      await upload({ only, withControl:true });
      await waitCycle(1, only === 'aeb' ? 2 : 1);
      assert.equal(await page.locator('#aebRail').isVisible(), only === 'aeb');
      spacing.push(await checkMarkerSpacing(page, 1));
    }
    await checkRepeatedChanges(page, mobile, upload, bySeq, screenshot);
    const longList = Array.from({ length:300 }, (_, i) => ({
      seq: i < 70 ? 1000 + 2 * i : 1200 + i,
      ms: 21000 + 100 * i,
      level: i < 70 ? 2 : i % 2 ? 1 : 3,
    }));
    await upload({ extraAebFrames: longList });
    await bySeq(1200, 2);
    await aebButton.click();
    assert.equal(await rows.count(), 128);
    assert.equal(await currentRows.locator('td').nth(2).innerText(), '1400');
    assert.equal(await currentRows.locator('.moment-change').innerText(), mobile ? 'Escalation LOW → HIGH' : '升级 LOW → HIGH');
    assert(await currentRows.evaluate(row => {
      const box = row.getBoundingClientRect(), table = document.querySelector('#replanTable').getBoundingClientRect();
      return box.top >= table.top && box.bottom <= table.bottom;
    }));
    await page.locator('#earlierMoments').click();
    await page.locator('#moreReplans').click();
    assert.equal(await currentRows.count(), 1);
    assert.equal(await rows.count(), 292);
    await page.locator('#closeReplans').press('Enter');
    for (const path of ['alternate_level', 'warning_level']) {
      await page.locator('#settings').click(); await unlock(page, 'settings');
      await page.locator('#settings-tab-signals').click();
      await page.locator('#bindingKey').selectOption('aebWarningLevel');
      await page.locator('#bindingPath').fill(path);
      await page.locator('#profileApply').click();
      await page.locator('#settingsDialog').waitFor({ state: 'hidden' });
      await waitCycle(1200, 2);
      await aebButton.click();
      if (path === 'alternate_level') {
        assert.equal(await rows.count(), 1);
        assert.equal(await rows.locator('td').nth(2).innerText(), '103');
        assert.equal(await currentRows.count(), 0);
      } else {
        assert.equal(await rows.count(), 128);
        assert.equal(await currentRows.locator('td').nth(2).innerText(), '1400');
      }
      await page.locator('#closeReplans').press('Enter');
    }
    await page.locator('#files').setInputFiles({ name:'no-replans.mcap', mimeType:'application/octet-stream',
      buffer:Buffer.from(await (await upgradeFixture()).arrayBuffer()) });
    await waitCycle(1, 2);
    assert.equal(await aebButton.innerText(), mobile ? 'AEB times' : 'AEB 时刻');
    await aebButton.click();
    assert.match(await page.locator('#replanSummary').innerText(), /没有可确认的 AEB|No confirmed AEB/);
    await page.locator('#closeReplans').click();
    await page.locator('#listReplans').click();
    assert.equal(await rows.count(), 0);
    assert.match(await page.locator('#replanSummary').innerText(), /没有可确认的重规划|No confirmed replanning/);
    await page.locator('#closeReplans').click();
    if (aebCapture) {
      await page.locator('#files').setInputFiles(aebCapture);
      await page.waitForFunction(name => document.querySelector('#cycleSource').textContent.includes(name), path.basename(aebCapture), {timeout:90000});
      for (const seq of [273757,273758,273759,273760]) {
        await page.locator('#seqInput').fill(String(seq)); await page.locator('#jumpSeq').click();
        assert.equal(await aebButton.innerText(), mobile ? 'AEB times · Event 1 · Single · MEDIUM' : 'AEB 时刻 · 第 1 段 · 单次 · MEDIUM');
      }
      await aebButton.click();
      assert.equal(await rows.count(), 4);
      assert.equal(await currentRows.locator('td').nth(2).innerText(), '54287');
      await currentRows.locator('button').click();
      assert.equal(await page.locator('#seqInput').inputValue(), '273757');
    }
    if (switchCapture) await checkRecordedChanges(page, switchCapture, mobile);
    if (single) {
      await page.locator('#files').setInputFiles(single);
      await page.waitForFunction(name=>document.querySelector('#importStatus').hidden &&
        document.querySelector('#cycleSource').textContent.includes(name),path.basename(single),{timeout:90000});
      await bySeq(1123, 1);
      const immediate = await page.evaluate(() => {
        document.querySelector('#seqInput').value = '1119';
        document.querySelector('#jumpSeq').click();
        const badge = document.getElementById('cycleLoadStatus');
        return [document.querySelector('#cycleControlState').textContent, badge.textContent, getComputedStyle(badge).color];
      });
      assert.deepEqual(immediate, mobile ? ['Control state: Stationary', 'Loading data', 'rgb(239, 197, 128)']
        : ['控制状态：静止', '数据加载中', 'rgb(128, 81, 10)']);
      await page.locator('#replanHits button').click(); await waitCycle(1122, 1);
      assert.equal(await state.innerText(), mobile ? 'Control state: Starting' : '控制状态：启动中');
      assert.equal(await state.getAttribute('data-raw-state'), 'MPC_CONTROLLER_STATE_STARTING');
      assert.equal(await page.locator('#replanRail svg path').first().evaluate(p => p.getBBox().width), 6);
      assert.equal(await replanButton.innerText(), mobile ? 'Replanning times · Event 1 · Single' : '重规划时刻 · 第 1 段 · 单次');
    }
    if (continuous) {
      await page.locator('#files').setInputFiles(continuous);
      await page.waitForFunction(name => document.querySelector('#cycleSource').textContent.includes(name), path.basename(continuous), {timeout:90000});
      await page.locator('#listReplans').click();
      assert.equal(await rows.count(), 28);
      assert.equal(await rows.first().locator('td').nth(4).innerText(), '13.283284260');
      assert.equal(await rows.nth(1).locator('td').nth(4).innerText(), '13.547123922');
      await rows.first().locator('button').click(); await waitCycle(1336, 1);
      await page.locator('#pin').click(); await page.locator('#trajReference').uncheck();
      const chart = page.locator('#trajectoryChart'), axes = () => chart.locator('text[data-zoom-axis]').allTextContents();
      await chart.locator('g[data-series] path').first().waitFor();
      const initial = await axes();
      await page.locator('button[aria-controls="trajectoryChart"][data-chart-action="zoom"]').click();
      await chart.evaluate(svg => {
        const p = new DOMPoint(500,220).matrixTransform(svg.getScreenCTM());
        svg.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:-320,clientX:p.x,clientY:p.y}));
      });
      const zoomed = await axes();
      assert.notDeepEqual(zoomed, initial);
      await page.locator('button[aria-controls="trajectoryChart"][data-chart-action="zoom"]').click();
      const scroll = await page.evaluate(() => scrollY);
      await jumpReplan(1, 1349);
      assert.equal(await state.innerText(), mobile ? 'Control state: Normal' : '控制状态：正常');
      const fitted = await axes();
      assert.notDeepEqual(fitted, zoomed);
      assert(!(await page.locator('#trajReference').isChecked()));
      assert((await page.locator('#pinList').innerText()).includes('1336'));
      assert(Math.abs((await page.evaluate(() => scrollY)) - scroll) <= 2);
      await page.locator('button[aria-controls="trajectoryChart"][data-fit-axis="both"]').click();
      assert.deepEqual(await axes(), fitted);
      await checkFloatingControls(page, 'trajectoryChart');
      if (screenshot) {
        if (mobile) await page.locator('#cycleSource').scrollIntoViewIfNeeded();
        await page.locator('#timelinePanel').screenshot({path:screenshot});
      }
      await page.locator('[data-tab="trajectorySequence"]').click();
      await page.locator('#cycleMeta').evaluate(row => { row.scrollLeft = 0; });
      assert(await checkFloatingControls(page, 'trajectorySequenceChart', screenshot?.replace('replan-control-state', 'chart-reset-sticky')));
      await checkChartExit(page, 'trajectorySequenceChart', 'trajectoryXChart');
    }
    assert.deepEqual(errors, []);
    return { width, geometry, markBox, markerStyles, spacing, single:!!single, continuous:!!continuous, aebCapture:!!aebCapture, switchCapture:!!switchCapture };
  } finally { await page.close(); }
}
