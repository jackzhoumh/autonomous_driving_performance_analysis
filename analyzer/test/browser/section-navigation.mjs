import {chooseLanguage} from './choose-option.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { convertRecordings } from '../../../components/conversion/convert.ts';
import { upgradeFixture } from '../../../testing/fixtures/upgrade-fixture.ts';
import { headingStreamFile } from '../../../testing/fixtures/travel-fixture.ts';
import { comparisonCases } from '../../../testing/fixtures/trajectory-consistency.ts';
import { mapDom } from '../../../build/dom-names.mjs';
import { unlock } from './login.mjs';

const desktop = { width: 1440, height: 1000 }, mobile = { width: 390, height: 844 };
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

export async function measureWorkspaceEdges(page) {
  await settle(page);
  return page.evaluate(() => {
    const root = document.documentElement;
    const bounds = selector => document.querySelector(selector).getBoundingClientRect();
    const gaps = box => [box.left, root.clientWidth - box.right];
    const input = document.querySelector('#dropzone').hidden ? '#timelinePanel' : '#dropzone';
    const rightRail = bounds('#analysisSectionNav');
    const right = rightRail.width ? rightRail.right : bounds('#analysisSections .page:not([hidden])').right;
    return {
      width: root.clientWidth, horizontalOverflow: root.scrollWidth - root.clientWidth,
      edges: {
        page: gaps(bounds('#businessHost > main')), header: gaps(bounds('#workspaceHeader')),
        input: gaps(bounds(input)), workspace: gaps(bounds('#analysisWorkspace')),
        columns: [bounds('#tabs').left, root.clientWidth - right],
      },
    };
  });
}

async function checkFullWidth(page) {
  const original = page.viewportSize();
  const measurements = [];
  for (const width of [390, 768, 991, 992, 1000, 1001, 1440, 2560]) {
    await page.setViewportSize({width, height:original.height});
    const sample = await measureWorkspaceEdges(page);
    for (const [surface, gaps] of Object.entries(sample.edges)) {
      assert.deepEqual(gaps, [0, 0], surface + ' at ' + width + ' CSS px');
    }
    assert.equal(sample.horizontalOverflow, 0, 'Page overflow at ' + width + ' CSS px');
    measurements.push(sample);
  }
  await page.setViewportSize(original);
  await settle(page);
  return measurements;
}

async function verifyDirectory(page, navId, panelId, topId) {
  const directory = page.locator('#' + navId);
  await directory.waitFor();
  await settle(page);
  const entries = await directory.locator('a').evaluateAll(buttons => buttons.map(button => {
    const id = button.getAttribute('aria-controls'), target = document.getElementById(id);
    if (!target || !target.getClientRects().length) throw Error('Unavailable destination ' + id);
    return { id, panel: target.closest('.page, [role="tabpanel"]')?.id, label: button.textContent };
  }));
  assert.equal(entries[0].id, mapDom(topId));
  assert(entries.length > 1 && entries.slice(1).every(entry => entry.panel === mapDom(panelId) && entry.label.trim()));
  assert.equal(new Set(entries.map(entry => entry.id)).size, entries.length);
  for (const entry of entries.slice(1)) {
    const button = directory.locator('[aria-controls="' + entry.id + '"]');
    await button.press('Enter');
    const result = await button.evaluate(node => {
      const bounds = document.getElementById(node.getAttribute('aria-controls')).getBoundingClientRect();
      const settings = node.closest('#settingsBody')?.getBoundingClientRect();
      const top = settings?.top ?? document.getElementById('analysisNavigation').getBoundingClientRect().bottom;
      return { visible: bounds.bottom > top && bounds.top < (settings?.bottom ?? innerHeight), active: node.getAttribute('aria-current') };
    });
    assert(result.visible && result.active === 'location', panelId + ' / ' + entry.label + ' ' + JSON.stringify(result));
  }
  return entries.length;
}
async function checkNavigationTop(page) {
  await settle(page);
  const bounds = await page.evaluate(() => {
    const rect = id => document.getElementById(id).getBoundingClientRect();
    const button = document.getElementById('dropzoneImport'), box = button.getBoundingClientRect();
    return {strip:rect('dropzone').bottom, description:rect('dropzoneContent').bottom,
      navigation:rect('analysisNavigation').top, header:rect('workspaceHeader').bottom,
      top:box.top, bottom:box.bottom, height:box.height,
      clickable:button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))};
  });
  assert(bounds.clickable && bounds.header <= 0 && bounds.description <= 1 && bounds.top >= 0 &&
    bounds.bottom <= bounds.strip && bounds.strip <= bounds.height + 32 &&
    Math.abs(bounds.navigation - bounds.strip) <= 1, JSON.stringify(bounds));
  return bounds.strip;
}

async function checkPickerScroll(page, location, screenshot) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await settle(page);
  const zone = page.locator('#dropzone'), expanded = await zone.boundingBox();
  for (const fraction of [.25, .5, .75]) {
    await page.evaluate(y => window.scrollTo(0, y), expanded.y + expanded.height * fraction);
    await settle(page);
    const middle = await zone.boundingBox();
    assert(middle.y < 0 && Math.abs(middle.y + middle.height - expanded.height * (1 - fraction)) < 2);
    assert(await pickerButton(page, 'dropzone').evaluate(button => {
      const box = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    }));
  }
  if (location === 'dropzone') {
    await page.locator('#analysisWorkspace').evaluate(el => el.scrollIntoView({block:'start'}));
    await checkNavigationTop(page);
  } else await page.evaluate(() => window.scrollTo(0, 0));
  const beforeMenu = await page.evaluate(() => scrollY);
  const trigger = pickerButton(page, location);
  await trigger.press('Enter');
  const popup = page.getByRole('dialog', {name:/^(添加录包|Add recordings)$/});
  const files = popup.getByRole('button', {name:/^(添加文件（可多选）|Add files \(multiple selection\))$/});
  await files.waitFor();
  await page.waitForFunction(() => document.activeElement?.matches('[data-help="intake-files"]'));
  assert(Math.abs(await page.evaluate(() => scrollY) - beforeMenu) <= 1);
  if (await page.locator('[data-hint-content]:visible').count()) {
    await page.waitForFunction(() => {
      const hint = document.querySelector('[data-hint-content]').getBoundingClientRect();
      const menu = document.querySelector('[data-hint-anchor]').getBoundingClientRect();
      const linked = document.activeElement.getAttribute('aria-describedby')?.split(' ').includes(document.getElementById('curveSourceDetail')?.id);
      return linked && (hint.top >= menu.bottom || hint.bottom <= menu.top);
    });
    if (screenshot) await page.screenshot({path:screenshot, animations:'disabled'});
    await files.press('Escape');
    assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
  }
  await files.press('Escape');
  assert(await trigger.evaluate(el => el === document.activeElement));
  await settle(page);
  assert(Math.abs(await page.evaluate(() => scrollY) - beforeMenu) <= 1);
  await page.locator('#analysisWorkspace').evaluate(el => el.scrollIntoView({block:'start'}));
  const strip = await checkNavigationTop(page);
  if (page.viewportSize().width <= 500) {
    const button = pickerButton(page, 'dropzone');
    await button.evaluate(el => { el.style.fontSize = '28px'; });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    assert(await checkNavigationTop(page) > strip);
    await button.evaluate(el => el.style.removeProperty('font-size'));
    assert.equal(await checkNavigationTop(page), strip);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await settle(page);
  const restored = await zone.boundingBox();
  assert.equal(restored.y, expanded.y);
  assert.equal(restored.height, expanded.height);
  return {width:page.viewportSize().width, location, strip};
}

const pickerName = /^(添加录包|Add recordings)$/;
function pickerButton(page, location) {
  return page.locator(location === 'dropzone' ? '#dropzone' : '#workspaceHeader').getByRole('button', {name:pickerName});
}

async function checkPickerLocations(page) {
  const header = pickerButton(page, 'header'), box = pickerButton(page, 'dropzone');
  const menu = page.getByRole('dialog', {name:pickerName});
  assert.equal(await page.getByRole('button', {name:pickerName}).count(), 2);
  assert(await box.isEnabled() && await header.isEnabled());
  await box.press('ArrowDown');
  const checkbox = menu.getByRole('checkbox');
  const previous = await checkbox.isChecked();
  await checkbox.setChecked(!previous);
  await header.press('Enter');
  assert.equal(await box.getAttribute('aria-expanded'), 'false');
  assert.equal(await header.getAttribute('aria-expanded'), 'true');
  assert.equal(await menu.count(), 1);
  assert.equal(await checkbox.isChecked(), !previous);
  await checkbox.setChecked(previous);
  await box.press('Enter');
  assert.equal(await header.getAttribute('aria-expanded'), 'false');
  assert.equal(await checkbox.isChecked(), previous);
  await page.waitForFunction(() => document.activeElement?.matches('[data-help="intake-files"]'));
  await page.keyboard.press('Escape');
  if (await box.getAttribute('aria-expanded') === 'true') await page.keyboard.press('Escape');
  assert(await box.evaluate(button => button === document.activeElement));
}

async function recordingPicker(page, kind, {replace = false, recursive, location = 'header'} = {}) {
  await pickerButton(page, location).press('Enter');
  const popup = page.getByRole('dialog', {name:pickerName});
  if (replace) await popup.getByRole('button', {name:/^(更换数据集|Replace dataset)$/}).click();
  if (recursive !== undefined) await popup.getByRole('checkbox').setChecked(recursive);
  const buttons = popup.getByRole('button');
  const option = kind === 'file'
    ? buttons.filter({hasText:/可多选|multiple selection/})
    : buttons.filter({hasText:/文件夹|folder/});
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), option.press('Enter')]);
  assert.equal(await chooser.element().evaluate(input => input.webkitdirectory), kind === 'directory');
  if (kind === 'file') assert(chooser.isMultiple());
  return chooser;
}

async function checkLoaded(page, files) {
  await page.waitForFunction(count => document.querySelectorAll('#fileSummary .file-badge').length === count &&
    document.getElementById('cycleCount').textContent.endsWith(' / ' + 4 * count) &&
    document.getElementById('cycleLoadStatus').dataset.state === 'ready', files);
  assert(await page.locator('#dropzone').isHidden());
  assert.equal(await page.getByRole('button', {name:pickerName}).count(), 1);
  assert.equal(await page.locator('#analysisNavigation').evaluate(el => getComputedStyle(el).top), '0px');
  assert.equal(await page.locator('#analysisWorkspace').evaluate(el => getComputedStyle(el).scrollMarginTop), '0px');
}
async function checkDirectoryImports(page, mcap) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'analysis-dropzone-'));
  try {
    const file = new File([mcap], 'sample.mcap'), chunks = [];
    let size = 0n;
    await convertRecordings([{file, path:file.name, kind:'file', format:'MCAP'}],
      {mode:'record', topics:[], start:'', end:'', timeUnit:'ns', requireIndex:false, strictSchema:false, deduplicate:false},
      () => ({position:() => size, async write(bytes) { chunks.push(Buffer.from(bytes)); size += BigInt(bytes.length); },
        async replaceHeader(bytes) { chunks[0] = Buffer.from(bytes); }}), () => {}, () => false);
    const bytes = Buffer.concat(chunks);
    await fs.mkdir(path.join(folder, 'nested'));
    await fs.writeFile(path.join(folder, 'first.record'), bytes);
    await fs.writeFile(path.join(folder, 'nested', 'second.record.00001'), bytes);
    // Headless Edge cancels its folder confirmation at 390px, even for a plain directory input.
    for (const viewport of [desktop, {width:500, height:mobile.height}]) {
      await page.setViewportSize(viewport);
      for (const recursive of [false, true]) {
        if (recursive) {
          await page.locator('#analysisWorkspace').evaluate(el => el.scrollIntoView({block:'start'}));
          await checkNavigationTop(page);
        }
        const chooser = await recordingPicker(page, 'directory', {recursive, location:recursive ? 'dropzone' : 'header'});
        await chooser.setFiles(folder);
        await checkLoaded(page, recursive ? 2 : 1);
        assert.equal((await page.locator('#fileSummary').textContent()).includes('second.record.00001'), recursive);
        await page.locator('#close').click();
      }
    }
    await page.locator('[data-tab="trajectory"]').click();
    await checkNavigationTop(page);
    await page.locator('#dropzonePicker').drop({files:[
      {name:'first.record', mimeType:'application/octet-stream', buffer:bytes},
      {name:'second.mcap', mimeType:'application/octet-stream', buffer:mcap},
    ]});
    await checkLoaded(page, 2);
    await page.locator('#close').click();
  } finally { await fs.rm(folder, {recursive:true, force:true}); }
}
async function goToCycle(page, seq) {
  await page.locator('#seqInput').fill(String(seq));
  await page.locator('#jumpSeq').click();
  await page.waitForFunction(seq => document.querySelector('#trajectoryLegend > span')?.textContent.includes(' · ' + seq + ' @'), seq);
}
async function holdNextRecordingRead(page) {
  await page.evaluate(() => {
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(request, ...args) {
      if (request?.kind !== 'open') return send.call(this, request, ...args);
      Worker.prototype.postMessage = send;
      window.releaseRecordingRead = () => send.call(this, request, ...args);
    };
  });
}
const resumeRecordingRead = page => page.evaluate(() => { window.releaseRecordingRead(); delete window.releaseRecordingRead; });
export async function checkRecordingAppend(page) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'analysis-append-'));
  async function payload(name, firstSeq) {
    const seqs = [firstSeq, firstSeq + 1, firstSeq + 2, firstSeq + 3];
    const file = await headingStreamFile(name, seqs, seqs);
    return {name, mimeType:'application/octet-stream', buffer:Buffer.from(await file.arrayBuffer())};
  }
  const a = await payload('A.mcap', 51), b = await payload('B.mcap', 21);
  const c = {...b, name:'C.mcap'}, bad = {...b, name:'broken.record', buffer:Buffer.from('broken')};
  const initialViewport = page.viewportSize();
  try {
    await checkPickerLocations(page);
    await holdNextRecordingRead(page);
    await (await recordingPicker(page, 'file', {location:'dropzone'})).setFiles(a);
    await page.waitForFunction(() => typeof window.releaseRecordingRead === 'function');
    assert(await pickerButton(page, 'header').isDisabled() && await pickerButton(page, 'dropzone').isDisabled());
    await resumeRecordingRead(page);
    await checkLoaded(page, 1);
    await page.waitForFunction(() => document.activeElement === document.getElementById('import'));
    await goToCycle(page, 51); await page.locator('#pin').click(); await goToCycle(page, 52);
    const oldTime = Number(await page.locator('#timeInput').inputValue());
    await page.locator('[data-tab="heading"]').click();
    await page.locator('#openConversion').click();
    await page.locator('#conversionInputs label').filter({hasText:a.name}).getByRole('checkbox').uncheck();
    await page.locator('#conversionFiles').setInputFiles({...a, name:'manual.mcap'});
    await page.locator('#conversionInputs label').filter({hasText:'manual.mcap'}).waitFor();
    await page.locator('#conversionClose').click();
    await (await recordingPicker(page, 'file')).setFiles([b, a, bad, c]);
    await checkLoaded(page, 3);
    assert.equal(await page.locator('#seqInput').inputValue(), '52');
    assert(Number(await page.locator('#timeInput').inputValue()) > oldTime);
    assert(await page.locator('#headingPage').isVisible());
    assert((await page.locator('#cycleSource').innerText()).includes(a.name));
    assert.match(await page.locator('#fileSummary .file-badge').first().innerText(), /F1.*A\.mcap/);
    const notices = await page.locator('#recordingReport').innerText();
    assert(notices.includes(a.name) && notices.includes(bad.name), notices);
    await page.locator('[data-tab="trajectory"]').click();
    assert.match(await page.locator('#pinList').innerText(), /51/);
    await fs.writeFile(path.join(folder, 'D.mcap'), b.buffer);
    if (initialViewport.width < 500) await page.setViewportSize({...initialViewport, width:500});
    await (await recordingPicker(page, 'directory', {recursive:false})).setFiles(folder);
    await checkLoaded(page, 4);
    await page.locator('#openConversion').click();
    const rows = page.locator('#conversionInputs label');
    assert.equal(await rows.count(), 5);
    assert.equal(await rows.filter({hasText:a.name}).getByRole('checkbox').isChecked(), false);
    assert.equal(await rows.filter({hasText:'manual.mcap'}).getByRole('checkbox').isChecked(), true);
    assert((await rows.filter({hasText:'D.mcap'}).innerText()).includes(path.basename(folder) + '/D.mcap'));
    await page.locator('#conversionClose').click();

    await (await recordingPicker(page, 'file', {replace:true})).setFiles([]);
    await checkLoaded(page, 4);
    await (await recordingPicker(page, 'file')).setFiles(a);
    await page.locator('#recordingReport').filter({hasText:a.name}).waitFor();
    await checkLoaded(page, 4);
    await (await recordingPicker(page, 'file', {replace:true})).setFiles(bad);
    await page.locator('#error').filter({hasText:bad.name}).waitFor();
    await checkLoaded(page, 4);
    assert.equal(await page.locator('#seqInput').inputValue(), '52');

    for (const button of ['#cancel', '#close']) {
      await holdNextRecordingRead(page);
      await (await recordingPicker(page, 'file')).setFiles({...a, name:'pending.mcap'});
      await page.waitForFunction(() => typeof window.releaseRecordingRead === 'function');
      assert(await page.locator('#workspaceHeader #import').isDisabled());
      await page.locator(button).click();
      await resumeRecordingRead(page);
      await page.locator('#importStatus').waitFor({state:'hidden'});
      if (button === '#cancel') { await checkLoaded(page, 4); await goToCycle(page, 53); }
    }
    await page.locator('#dropzone').waitFor();
    assert.equal(await page.locator('#fileSummary .file-badge').count(), 0);
    await (await recordingPicker(page, 'file', {location:'dropzone'})).setFiles([a,b]);
    await checkLoaded(page, 2);
    await (await recordingPicker(page, 'directory', {replace:true})).setFiles(folder);
    await checkLoaded(page, 1);
    assert.match(await page.locator('#fileSummary').innerText(), /F1.*D\.mcap/);
    await (await recordingPicker(page, 'file', {replace:true})).setFiles({...a, name:'E.mcap'});
    await checkLoaded(page, 1);
    await page.locator('#fileSummary').filter({hasText:'E.mcap'}).waitFor();
    await (await recordingPicker(page, 'file')).setFiles({...b, name:'E.mcap'});
    await checkLoaded(page, 2);
    assert.equal(await page.locator('#fileSummary .file-badge').filter({hasText:'E.mcap'}).count(), 2);
    await page.locator('#close').click();
    assert(await pickerButton(page, 'header').isEnabled() && await pickerButton(page, 'dropzone').isEnabled());
  } finally {
    await page.setViewportSize(initialViewport);
    await fs.rm(folder, {recursive:true, force:true});
  }
}
async function checkComparisons(page, recording, screenshot) {
  await page.locator('#files').setInputFiles(recording);
  await page.locator('#trajectoryLegend > span').first().waitFor({timeout: 60000});
  for (const seq of [22664, 22667]) { await goToCycle(page, seq); await page.locator('#pin').click(); }
  await goToCycle(page, 22665);
  const table = page.locator('#trajectoryComparison'), rows = table.locator('tbody tr');
  await table.waitFor();
  const read = () => rows.allTextContents();
  for (const full of [false, true]) {
    await page.locator('#fullPlanning').setChecked(full);
    assert.equal(await rows.count(), 6);
    for (const [seq, kind, complete, duration, count, rms, maximum, distinct] of comparisonCases) {
      if (kind === 'planning' && complete !== full) continue;
      const row = table.locator('tr[data-source="' + kind + '"]').filter({hasText: ' · ' + seq + ' @'});
      assert.deepEqual((await row.locator('td').allTextContents()).slice(3),
        [duration.toFixed(6), String(distinct ?? count), rms.toFixed(6), maximum.toFixed(6)]);
      if (distinct) assert.equal(await row.locator('[data-raw-knots]').getAttribute('data-raw-knots'),String(count));
    }
  }
  const before = await read();
  const headerStyle = cell => cell.evaluate(node => {
    const style = getComputedStyle(node);
    return [style.fontFamily, style.fontSize, style.color, style.backgroundColor, style.padding, style.borderBottomWidth];
  });
  const style = await headerStyle(table.locator('thead th').first());
  await page.locator('[data-tab="statistics"]').click();
  assert.deepEqual(await headerStyle(page.locator('#horizonStats th').first()), style);
  await page.locator('[data-tab="trajectory"]').click();
  assert.deepEqual(await read(), before);
  await page.locator('#coordinate').selectOption('map');
  assert.deepEqual(await read(), before);
  await page.locator('#coordinate').selectOption('ego');
  assert.deepEqual(await read(), before);
  await page.locator('#trajReference').uncheck(); assert.equal(await rows.count(), 4);
  await page.locator('#trajPlanning').uncheck(); await page.locator('#trajTarget').uncheck();
  assert.equal(await rows.locator('[colspan="7"]').count(), 1);
  for (const id of ['trajPlanning','trajReference','trajTarget']) await page.locator('#' + id).check();
  await page.locator('#fullPlanning').uncheck();
  const chip = page.locator('#pinList label').filter({hasText:'22664'});
  await chip.locator('input').uncheck(); assert.equal(await rows.count(), 3);
  await chip.locator('input').check(); assert.equal(await rows.count(), 6);
  const nav = page.locator('#analysisSectionNav');
  if (await nav.isVisible()) {
    const jump = nav.locator('a[aria-controls="trajectoryComparisonTitle"]');
    await jump.click(); assert.equal(await jump.getAttribute('aria-current'), 'location');
  } else {
    await table.evaluate(node => {
      const navigation = document.getElementById('analysisNavigation');
      window.scrollBy(0, node.getBoundingClientRect().top - navigation.getBoundingClientRect().height - 14);
      const scroll = node.querySelector('.table-scroll');
      scroll.scrollLeft = scroll.scrollWidth;
    });
    assert(await table.locator('.table-scroll').evaluate(node => {
      const viewport = node.getBoundingClientRect();
      return node.scrollLeft > 0 && [...node.querySelectorAll('th')].slice(-2).every(cell => {
        const box = cell.getBoundingClientRect();
        return box.left >= viewport.left - 1 && box.right <= viewport.right + 1;
      });
    }));
  }
  if (screenshot) await page.screenshot({path:screenshot});
  await chip.locator('button').click(); assert.equal(await rows.count(), 3);
  await goToCycle(page, 22667); assert(await table.isHidden());
  await goToCycle(page, 22665); assert.equal(await rows.count(), 3);
  await page.locator('#clearPins').click(); assert(await table.isHidden());
  await settle(page); assert.equal(await nav.locator('[aria-controls="trajectoryComparisonTitle"]').count(), 0);
}
export async function checkSectionNavigation(browser, url, {language, recording, screenshot, dropzoneScreenshot}) {
  const english = language === 'en', page = await browser.newPage({viewport:desktop, offline:true});
  const analysis = {}, settings = {}, errors = [];
  page.on('pageerror', err => errors.push(err.stack ?? err.message));
  page.on('request', req => { if (/^https?:/.test(req.url())) errors.push(req.url()); });
  try {
    await page.goto(url); await unlock(page, 'page');
    if (english) { await chooseLanguage(page,'en'); await page.locator('#theme').click(); }
    assert.equal(await pickerButton(page, 'header').count(), 1);
    assert.equal(await pickerButton(page, 'dropzone').count(), 1);
    const emptyWidths = await checkFullWidth(page);
    const desktopScroll = await checkPickerScroll(page, english ? 'header' : 'dropzone', english ? undefined : dropzoneScreenshot);
    const rail = page.locator('#analysisSectionNav'), tabs = page.locator('#tabs [data-tab]');
    for (const tab of await tabs.all()) {
      const id = await tab.getAttribute('data-tab'); await tab.click();
      await checkNavigationTop(page);
      analysis[id] = await verifyDirectory(page, 'analysisSectionNav', id + 'Page', 'workspaceHeader');
    }
    assert.equal(Object.keys(analysis).length, 13);
    await page.locator('#mpcParameterFields > summary').click(); await settle(page);
    assert(await rail.getByRole('link',{name:'Q/R',exact:false}).isVisible());
    await page.locator('#mpcParameterFields > summary').click(); await settle(page);
    assert.equal(await rail.getByRole('link',{name:'Q/R',exact:false}).count(), 0);
    await page.locator('[data-tab="trajectorySequence"]').click();
    const y = rail.getByRole('link',{name: english ? 'Y coordinates over time' : 'Y 坐标序列', exact:true});
    await y.press('Enter');
    assert.equal(await y.getAttribute('aria-current'), 'location');
    const bounds = await y.evaluate(button => ({
      top:document.getElementById(button.getAttribute('aria-controls')).getBoundingClientRect().top,
      nav:document.getElementById('analysisNavigation').getBoundingClientRect().bottom, h:innerHeight,
    }));
    assert(bounds.top >= bounds.nav - 2 && bounds.top < bounds.h, JSON.stringify(bounds));
    await rail.locator('a').first().click(); assert.equal(await page.evaluate(() => scrollY), 0);
    await page.locator('[data-tab="statistics"]').click();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await checkNavigationTop(page);
    await page.mouse.wheel(0, 1500);
    await checkNavigationTop(page);
    const bodySection = await page.locator('#bodyTimeChart').evaluate(svg => {
      const target = svg.parentElement.querySelector('h3');
      window.scrollBy(0, target.getBoundingClientRect().top - document.getElementById('analysisNavigation').getBoundingClientRect().bottom - 13);
      return target.id;
    });
    await settle(page);
    assert.equal(await rail.locator('[aria-current="location"]').getAttribute('aria-controls'), bodySection);
    await page.locator('[data-tab="runtimeState"]').click();
    await page.locator('#stateMachineComponent > summary').click();
    const planning = page.locator('#stateComponentOptions input[value="planning"]');
    await planning.check(); await settle(page);
    const graphId = await page.locator('.runtime-state-card[data-component="planning"] [data-part="stateMachineFigure"]').getAttribute('id');
    assert(await rail.locator('[aria-controls="'+graphId+'"]').isVisible());
    await planning.uncheck(); await settle(page);
    assert.equal(await rail.locator('[aria-controls="'+graphId+'"]').count(),0);
    await page.locator('#stateMachineComponent > summary').press('Escape');
    const scrollbarWidth = await page.evaluate(() => innerWidth - document.documentElement.clientWidth);
    for (const width of [1299,1300]) {
      await page.setViewportSize({width:width + scrollbarWidth, height:800}); await settle(page);
      const usable = await page.locator('#analysisSections').evaluate(node => node.clientWidth);
      assert.equal(usable, width - 184 - 16);
      assert.equal(await rail.isVisible(), usable >= 1100);
    }
    await page.setViewportSize(desktop);
    await page.locator('#settings').click(); await unlock(page,'settings');
    const settingsRail = page.locator('#settingsSectionNav');
    const hasMascot = (await page.locator('#settings-tab-mascot').count()) > 0;
    for (const tab of await page.locator('#settingsTabs [role="tab"]').all()) {
      await tab.click();
      const panel = await tab.getAttribute('aria-controls');
      if (panel === mapDom('settings-mascot')) await page.locator('#mascotImportZipBtn').waitFor({ state: 'visible' });
      settings[panel] = await verifyDirectory(page, 'settingsSectionNav', panel, panel);
    }
    assert.equal(Object.keys(settings).length, hasMascot ? 8 : 7);
    for (const name of ['protobufjs 8.8.1', '@foxglove/crc 1.0.1'])
      assert.equal(await settingsRail.getByRole('link', { name, exact:true }).count(), 1);
    const docY = await page.evaluate(() => scrollY);
    await settingsRail.getByRole('link',{name:'ACADO',exact:true}).press('Enter');
    assert(await page.locator('#settingsBody').evaluate(n => n.scrollTop > 1000));
    assert.equal(await page.evaluate(() => scrollY),docY);
    await settingsRail.locator('a').first().click();
    assert.equal(await page.locator('#settingsBody').evaluate(n => n.scrollTop),0);
    await page.locator('#settings-tab-advanced').click();
    const editor = page.locator('#tooltipDelaySec');
    const old = await editor.inputValue(); await editor.fill('2.4');
    await settingsRail.locator('a').last().click();
    assert.equal(await editor.inputValue(),'2.4'); assert(!(await page.locator('#settingsLeaveDialog').isVisible()));
    await editor.fill(old);
    for (const width of [930,1230]) {
      await page.setViewportSize({width,height:800}); await settle(page);
      const usable = await page.locator('#settingsSections').evaluate(node => node.clientWidth);
      assert.equal(usable >= 900, width === 1230);
      assert.equal(await settingsRail.isVisible(), usable >= 900);
    }
    await page.setViewportSize(mobile); await settle(page);
    assert(await settingsRail.isHidden()); await page.keyboard.press('Escape');
    await page.locator('[data-tab="trajectory"]').click();
    const mobileScroll = await checkPickerScroll(page, english ? 'dropzone' : 'header', english ? dropzoneScreenshot : undefined);
    for (const tab of await tabs.all()) {
      await tab.click(); await settle(page); assert(await rail.isHidden());
      await checkNavigationTop(page);
    }
    await page.locator('[data-tab="trajectory"]').click();
    await page.evaluate(() => window.scrollTo(0,document.documentElement.scrollHeight));
    await page.locator('[data-tab="trajectory"]').click();
    await checkNavigationTop(page);
    await recordingPicker(page, 'directory', {location:'dropzone'});
    const sample = Buffer.from(await (await upgradeFixture()).arrayBuffer());
    const payload = ['a','b'].map(id => ({name:id+'.mcap',mimeType:'application/octet-stream',buffer:sample}));
    await page.locator('#dropzonePicker').drop({files:payload});
    await checkLoaded(page, 2);
    const loadedWidths = await checkFullWidth(page);
    await page.locator('#timeInput').fill('0'); await page.locator('#jumpTime').click();
    await page.locator('#frameChoices').waitFor();
    assert.equal(await page.locator('#frameOptions option').count(),2);
    assert.match(await page.locator('#frameOptions option:checked').textContent(),/^F1/);
    await page.locator('#confirmFrame').click();
    await page.waitForFunction(() => document.querySelector('#trajectoryLegend > span')?.textContent.startsWith('F1'));
    const duplicateSeq = await page.locator('#seqInput').inputValue();
    await page.locator('#pin').click(); await page.locator('#next').click();
    await page.waitForFunction(() => document.querySelector('#trajectoryComparisonScope').textContent.includes('F2'));
    assert.equal(await page.locator('#seqInput').inputValue(), duplicateSeq);
    assert((await page.locator('#trajectoryComparisonRows tr').first().textContent()).includes('F1'));
    assert.equal(await page.locator('#trajectoryComparisonRows tr').first().locator('td').last().innerText(), '—');
    await page.locator('#close').click(); assert(await page.locator('#dropzone').isVisible());
    await checkDirectoryImports(page, sample);
    await page.setViewportSize(mobile);
    await checkRecordingAppend(page);
    const again = await recordingPicker(page, 'file');
    await again.setFiles(payload);
    await checkLoaded(page, 2);
    assert.equal(await page.locator('#files').inputValue(), '');
    await page.locator('#close').click();
    await page.setViewportSize({width:1440,height:599}); await settle(page); assert(await rail.isHidden());
    await page.setViewportSize(english ? mobile : desktop);
    if (recording) await checkComparisons(page, recording, screenshot);
    assert.deepEqual(errors, []);
    return {analysis, settings, emptyWidths, loadedWidths, desktopScroll, mobileScroll,
      realRows:recording ? 6 : 0, viewport:await page.viewportSize()};
  } finally { await page.close(); }
}
