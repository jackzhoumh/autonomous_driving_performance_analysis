import {samples} from '../../../build/recording-samples.ts';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright-core';
import {projectDir, releaseFilename, analysisPython} from '../../../build/paths.ts';
import {obstacleFixture} from '../../../testing/fixtures/obstacles.ts';
import {useReleaseSelectors} from './direct-entry.mjs';
import {unlock, testPassword} from './login.mjs';
import {chooseLanguage} from './choose-option.mjs';

useReleaseSelectors(import.meta.url);
const en = process.argv.includes('--en'),
  tr = (zh, english) => (en ? english : zh);
const input = process.argv.slice(2).find((v) => !v.startsWith('--')),
  entry = input ?? path.join(projectDir, en ? 'dist' : '', releaseFilename);
const temp = await mkdtemp(path.join(tmpdir(), 'adpa-obstacle-'));
const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  env: {...process.env, XDG_CONFIG_HOME: temp, XDG_CACHE_HOME: temp},
});
const context = await browser.newContext({
  viewport: en ? {width: 390, height: 844} : {width: 1440, height: 1000},
  hasTouch: en,
  offline: true,
});
const page = await context.newPage(),
  errors = [];
page.setDefaultTimeout(40000);
page.on('pageerror', (err) => {
  errors.push(String(err));
  console.error('pageerror', String(err));
});
page.on('request', (req) => {
  if (/^https?:/.test(req.url())) errors.push(req.url());
});
const button = (zh, english) => page.getByRole('button', {name: tr(zh, english), exact: true});
const count = (n) => page.locator('[data-obstacle-count="' + n + '"]').waitFor({timeout: 120000});
const frame = (n) => page.locator('[data-obstacle-frame="' + n + '"]').waitFor();
async function download(zh, english) {
  const waiting = page.waitForEvent('download');
  await button(zh, english).click();
  return (await waiting).path();
}
async function load(file) {
  await page.locator('#files').setInputFiles(file);
}
async function openTab() {
  const tab = page.locator('[data-tab="obstacles"]');
  await tab.scrollIntoViewIfNeeded();
  await tab.click();
}
async function checkAxes(view) {
  const chart = page.locator('#obstacleChart[data-plot-state="ready"]');
  await chart.waitFor();
  await chart.locator('[data-series="ego"][data-mark-kind="polygon"] path').first().waitFor({state: 'attached'});
  const axes = await chart.evaluate((svg) => {
    function axis(key) {
      const items = [...svg.querySelectorAll('text[data-zoom-axis="' + key + '"]')];
      return {
        label: items.at(-1).textContent,
        values: items.slice(0, -1).map((e) => Number(e.textContent)),
      };
    }
    const car = svg
      .querySelector('[data-series="ego"][data-mark-kind="polygon"] path')
      ?.getBoundingClientRect();
    const arrow = svg.querySelector('[data-series="travel"][data-mark-kind="path"] path');
    const start = arrow?.getPointAtLength(0).matrixTransform(arrow.getScreenCTM());
    const end = arrow?.getPointAtLength(arrow.getTotalLength()).matrixTransform(arrow.getScreenCTM());
    return {
      across: axis('x'), up: axis('y'), ratio: car?.height / car?.width,
      height: svg.getBoundingClientRect().height,
      arrow: start && end ? {dx: end.x - start.x, dy: end.y - start.y} : undefined,
    };
  });
  const labels =
    view === 'ego'
      ? [tr('自车 Y 向左 (m)', 'Ego Y left (m)'), tr('自车 X 向前 (m)', 'Ego X forward (m)')]
      : [tr('地图 Y (m)', 'Map Y (m)'), tr('地图 X (m)', 'Map X (m)')];
  assert.deepEqual([axes.across.label, axes.up.label], labels);
  assert(
    axes.across.values.length >= 4 && axes.across.values.every((n, i, v) => !i || v[i - 1] > n),
    'physical Y ticks decrease to the right',
  );
  assert(
    axes.up.values.every((n, i, v) => !i || v[i - 1] < n),
    'physical X ticks increase upwards',
  );
  if (view === 'ego')
    assert(
      Math.abs(axes.ratio - 15 / 3.2) < 0.13,
      'Ego body points upwards at metric scale: ' + axes.ratio,
    );
  return axes;
}
const endpoints = (axis) => [axis.values[0], axis.values.at(-1)];
async function positionChart(controls) {
  await controls.evaluate((el) => {
    const tabs = document.getElementById('tabs').getBoundingClientRect();
    const sticky = Math.max(
      document.getElementById('timelinePanel').getBoundingClientRect().bottom,
      tabs.height < 90 ? tabs.bottom : 0,
    );
    window.scrollBy({
      top: el.getBoundingClientRect().top - Math.max(0, sticky) - 4,
      behavior: 'instant',
    });
  });
}
try {
  await page.goto(pathToFileURL(path.resolve(entry)).href);
  await unlock(page, 'page');
  if (en) {
    await chooseLanguage(page, 'en');
    await page.locator('#theme').click();
  }
  assert.equal(await page.locator('#tabs [data-tab]').count(), 13);
  if (process.argv.includes('--expect-no-mascot'))
    assert.equal(await page.locator('#mascotStage').count(), 0);
  await openTab();
  await load(samples.resolve('sample-i.record'));
  await count(106);
  console.log('record default', en, await page.locator('[data-obstacle-count]').textContent());
  const md = await readFile(await download('导出 Markdown', 'Export Markdown'), 'utf8');
  assert.equal((md.match(/^### E\d{6}/gm) ?? []).length, 106);
  assert(md.includes('0.2405997965217351'));
  await page.getByRole('textbox', {name: tr('目标 ID', 'Object ID'), exact: true}).fill('24176');
  const matching = md
    .split(/^### /m)
    .find((section) => section.includes('0.2405997965217351'))
    .match(/^E\d{6}/)[0];
  await page.getByRole('button', {name: matching, exact: true}).click();
  await frame(123);
  await page.locator('[data-obstacle-evidence]').waitFor();
  await page
    .locator('#obstacleChart[data-plot-state="ready"] [data-mark-kind="polygon"]')
    .first()
    .waitFor({state: 'attached'});
  const controls = page.locator('#obstacleChart').locator('..');
  const initial = await checkAxes('ego');
  assert.deepEqual(endpoints(initial.across), [20, -20]);
  assert.deepEqual(endpoints(initial.up), [-80, 20]);
  assert(initial.arrow.dy > 0, 'The recorded Reverse gear points down in the ego view');
  assert(Math.abs(initial.height - (en ? 641 : 760)) < 2, 'The regular chart uses the taller view');
  const travelLegend = page.locator('#obstacleLegend [data-signal="obstacle.travel"]');
  const provenance = await travelLegend.getAttribute('data-curve-source');
  assert(provenance.includes(path.basename(samples.resolve('sample-i.record'))));
  assert.match(provenance, /\/century\/canbus\/chassis\.gear_location = GEAR_REVERSE/);
  const fitObstacles = button('适配障碍物', 'Fit obstacles');
  const resetPlot = controls.locator('[data-fit-axis="both"]');
  await fitObstacles.press('Enter');
  const expanded = await checkAxes('ego');
  assert(expanded.across.values[0] > 400 && expanded.up.values.at(-1) > 300);
  assert.equal(expanded.up.values[0], -80);
  await resetPlot.press('Enter');
  assert.deepEqual(endpoints((await checkAxes('ego')).up), [-80, 20]);
  const shots = process.argv.includes('--evidence')
    ? path.join(projectDir, 'artifacts/obstacles')
    : undefined;
  if (shots) {
    await mkdir(shots, {recursive: true});
    await positionChart(controls);
    await controls.screenshot({
      path: path.join(shots, (en ? 'en-narrow' : 'zh-desktop') + '-frame123.png'),
    });
  }
  const automaticZip = await download('报告与配图 ZIP', 'Report and figures ZIP');
  const automatic = execFileSync(
    analysisPython,
    [
      '-B',
      '-c',
      'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);print(sum(n.startswith("figures/") and n.endswith(".png") for n in z.namelist()))',
      automaticZip,
    ],
    {encoding: 'utf8'},
  );
  assert.equal(automatic.trim(), '1');
  const zoom = controls.locator('[data-chart-action="zoom"]');
  assert.equal(await zoom.getAttribute('aria-pressed'), 'false');
  await zoom.press('Enter');
  assert.equal(await zoom.getAttribute('aria-pressed'), 'true');
  for (const axis of ['x', 'y', 'both'])
    await controls.locator('[data-fit-axis="' + axis + '"]').press('Enter');
  await zoom.press('Enter');
  const full = controls.locator('[data-chart-action="fullscreen"]');
  await full.click();
  await page
    .locator('#obstacleChart')
    .locator('..')
    .locator('[data-chart-action="fullscreen"][aria-pressed="true"]')
    .waitFor();
  const fullAxes = await checkAxes('ego');
  assert.deepEqual(endpoints(fullAxes.across), [20, -20]);
  assert.deepEqual(endpoints(fullAxes.up), [-80, 20]);
  assert(fullAxes.arrow.dy > 0);
  await fitObstacles.press('Enter');
  assert((await checkAxes('ego')).across.values[0] > 400);
  await page.keyboard.press('Escape');
  assert.equal(
    await full.getAttribute('aria-pressed'),
    'false',
    JSON.stringify(
      await page.evaluate(() => ({
        dialogs: [...document.querySelectorAll('dialog[open]')].map((x) => x.id),
        help: document.getElementById('planningHeadingHelp')?.hidden,
        active: document.activeElement?.getAttribute('aria-label'),
      })),
    ),
  );
  const focusEvent = button('放大事件目标', 'Focus event objects');
  assert((await checkAxes('ego')).across.values[0] > 400, 'Expanded range survives exiting full screen');
  await focusEvent.click();
  assert.equal(await full.getAttribute('aria-pressed'), 'false');
  await page.locator('#obstacleChart[data-plot-state="ready"]').waitFor();
  if (shots) {
    await positionChart(controls);
    await controls.screenshot({
      path: path.join(shots, (en ? 'en-narrow' : 'zh-desktop') + '-focused.png'),
    });
  }
  await page
    .locator('#obstacleReport button')
    .filter({hasText: tr('加入配图', 'Add figure')})
    .click();
  await page.locator('#obstacleReport button').filter({hasText: /\(1\)/}).waitFor();
  const zip = await download('报告与配图 ZIP', 'Report and figures ZIP');
  const evidence = JSON.parse(
    execFileSync(
      analysisPython,
      [
        '-B',
        '-c',
        [
          'import sys,zipfile,json,re,struct',
          'z=zipfile.ZipFile(sys.argv[1]); md=z.read("obstacles.md").decode()',
          'images=re.findall(r"!\\[[^\\]]*\\]\\((figures/[^)]*)\\)",md)',
          'assert images and all(z.read(i).startswith(bytes.fromhex("89504e470d0a1a0a")) for i in images)',
          'print(json.dumps([len(images),struct.unpack(">II",z.read(images[0])[16:24])]))',
        ].join('\n'),
        zip,
      ],
      {encoding: 'utf8'},
    ),
  );
  if (shots) {
    const image = execFileSync(analysisPython, [
      '-B',
      '-c',
      'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);sys.stdout.buffer.write(z.read(next(n for n in z.namelist() if n.endswith(".png"))))',
      zip,
    ]);
    await writeFile(path.join(shots, (en ? 'en-narrow' : 'zh-desktop') + '-export.png'), image);
    const colors = await page.evaluate(
      async (bytes) => {
        const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], {type: 'image/png'}));
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        image.close();
        const pixels = ctx.getImageData(0, 0, canvas.width, Math.floor(canvas.height * 0.6)).data;
        let count = 0;
        for (let i = 0; i < pixels.length; i += 4)
          if (
            pixels[i + 3] > 150 &&
            Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) -
              Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) >
              35
          )
            count++;
        return count;
      },
      [...image],
    );
    assert(colors > 35, 'Exported plot contains colored geometry: ' + colors);
  }
  assert(evidence[1][0] > 250 && evidence[1][1] > (en ? 641 : 760));
  await page.locator('#obstacleParameters summary').click();
  const threshold = page.locator('input[data-obstacle-param="staticJump"]');
  await threshold.fill('0.25');
  await threshold.press('Tab');
  await button('应用并重算', 'Apply and rerun').click();
  await count(93);
  await button('保存为默认', 'Save as default').click();
  const prompt = page.locator('#accessDialog[open][data-scope="settings"]');
  if (await prompt.isVisible()) {
    await page.locator('#accessPassword').fill(await testPassword('settings'));
    await page.locator('#accessSubmit').click();
  }
  await page
    .getByText(tr('已保存障碍物检查默认参数', 'Obstacle inspection defaults saved'), {exact: true})
    .waitFor();
  await page.locator('[data-tab="faults"]').click();
  await openTab();
  await count(93);
  await page.reload();
  await unlock(page, 'page');
  await openTab();
  await load(samples.resolve('sample-i.record'));
  await count(93);
  await load(samples.resolve('sample-j.mcap'));
  await page.locator('#fileSummary').filter({hasText: path.basename(samples.resolve('sample-j.mcap'))}).waitFor();
  await page.locator('#seqInput').fill('342934');
  await page.locator('#seqInput').press('Enter');
  await frame(744);
  const clock = page.getByRole('combobox', {name: tr('主轴对时', 'Timeline clock')});
  await clock.press('Enter');
  await clock.press('ArrowDown');
  await clock.press('Enter');
  await frame(747);
  await button('上一感知帧', 'Previous perception frame').press('Enter');
  await frame(746);
  await button('返回主轴周期', 'Return to timeline cycle').click();
  await frame(747);
  const manual = await obstacleFixture({
    format: 'mcap',
    poseHeading: Math.PI / 2,
    chassis: (i) => (i ? [{gear: 3}] : []),
    objects: (i) => (i ? [{id: 7, position: {x: 1, y: 2}, length: 2, width: 1, theta: 0}] : []),
  });
  await load({
    name: manual.name,
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await manual.arrayBuffer()),
  });
  await count(2);
  await frame(1);
  const noGear = await checkAxes('ego');
  assert.deepEqual(endpoints(noGear.across), [20, -20]);
  assert.deepEqual(endpoints(noGear.up), [-50, 50]);
  assert.equal(noGear.arrow, undefined);
  assert(await fitObstacles.isDisabled());
  const next = button('下一感知帧', 'Next perception frame');
  if (en) await next.tap();
  else await next.press('Enter');
  await frame(2);
  await travelLegend.waitFor();
  const forward = await checkAxes('ego');
  assert.deepEqual(endpoints(forward.across), [20, -20]);
  assert.deepEqual(endpoints(forward.up), [-20, 80]);
  assert(forward.arrow.dy < 0);
  await page.locator('#coordinate').selectOption('map');
  const map = await checkAxes('map');
  assert.deepEqual(endpoints(map.across), [80, -20]);
  assert.deepEqual(endpoints(map.up), [-20, 20]);
  assert(map.arrow.dx < 0, 'The arrow follows the vehicle heading in map coordinates');
  await page.getByRole('button', {name: tr('放大目标 7', 'Focus object 7'), exact: true}).click();
  await page.locator('#obstacleChart[data-plot-state="ready"]').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
  await page
    .getByRole('checkbox', {name: tr('按包合并连续命中', 'Group consecutive hits by file')})
    .check();
  assert.equal(
    await page
      .locator('#obstacleResults button')
      .filter({hasText: /^E\d{6}$/})
      .count(),
    1,
  );
  await positionChart(controls);
  const vertex = await page
    .locator('#obstacleChart [data-series="selected"][data-mark-kind="polygon"] path')
    .first()
    .evaluate((path) => {
      const start = path.getPointAtLength(0).matrixTransform(path.getScreenCTM());
      return {x: start.x, y: start.y};
    });
  await page.mouse.move(vertex.x, vertex.y);
  await page
    .locator('#obstacleHover')
    .filter({hasText: /X=(?:0|2)\.000000 m · Y=(?:1|2)\.500000 m/})
    .waitFor();
  const layers = page.locator('#obstacleHover details[data-reading-curve]');
  const layerCount = await layers.count();
  assert(layerCount > 1);
  assert.equal(await page.locator('#obstacleHover details[open]:visible').count(), layerCount);
  assert.equal(await layers.filter({hasText: tr('未选取该图层的节点', 'No node selected on this layer')}).count(), layerCount - 1);
  assert.equal(await layers.filter({hasText: /ID\s*7\b/}).count(), 1);
  const groupedMd = await readFile(await download('导出 Markdown', 'Export Markdown'), 'utf8');
  assert.equal((groupedMd.match(/^### E\d{6}/gm) ?? []).length, 2);
  await page.locator('#coordinate').selectOption('ego');
  const donor = await obstacleFixture({missingSchema: true, skipPose: true, name: 'borrow.record'});
  await load([
    {
      name: donor.name,
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(await donor.arrayBuffer()),
    },
    {name: 'broken.record', mimeType: 'application/octet-stream', buffer: Buffer.from('bad')},
  ]);
  await count(0);
  await frame(1);
  await page.locator('[data-obstacle-frame]').filter({hasText: '/near'}).waitFor();
  await page
    .getByText(
      tr(
        '当前帧缺少有效定位，图中使用地图坐标。',
        'No valid pose for this frame. The chart uses map coordinates.',
      ),
      {exact: true},
    )
    .waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS', tr('中文桌面', 'English narrow'), {
    reportEvents: 106,
    zip: evidence,
    recalculated: 93,
    clocks: [744, 747],
    standaloneFrames: 3,
    viewport: {height: initial.height, reverse: endpoints(initial.up), expanded: endpoints(expanded.across)},
  });
} finally {
  await browser.close();
  await rm(temp, {recursive: true, force: true});
}
