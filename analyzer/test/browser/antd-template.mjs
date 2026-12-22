import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';

const entry = new URL('../../../docs/examples/antd/index.html', import.meta.url);
const temp = await mkdtemp(path.join(os.tmpdir(), 'antd-template-test-'));
const browser = await chromium.launch({channel: 'msedge', headless: true,
  env: {...process.env, XDG_CONFIG_HOME: temp, XDG_CACHE_HOME: temp}});
const errors = [];
const requests = [];

try {
  for (const [width, height] of [[1440, 1000], [390, 844]]) {
    const context = await browser.newContext({viewport: {width, height}, offline: true});
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (/^https?:/.test(request.url())) requests.push(request.url());
    });
    await page.goto(entry.href);
    await page.getByText('显示 6 / 6 个录包', {exact: true}).waitFor();
    assert.equal(await page.getByRole('columnheader').count(), width < 576 ? 2 : 4);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    const data = JSON.parse(await page.locator('#recordings').textContent());
    await page.getByRole('radio', {name: '全部格式'}).press('ArrowRight');
    await page.getByText('显示 4 / 6 个录包', {exact: true}).waitFor();
    await page.getByRole('textbox').fill('  SNAPSHOT  ');
    await page.getByRole('button', {name: 'English', exact: true}).click();
    await page.getByRole('button', {name: 'Switch to dark mode'}).press('Space');
    await page.getByText('Showing 1 of 6 recordings', {exact: true}).waitFor();
    const rowButton = page.getByRole('button', {name: 'Stationary snapshot'});
    await rowButton.press('Enter');
    const detail = page.getByRole('dialog', {name: 'Recording details'});
    await detail.getByText('/chassis', {exact: true}).waitFor();
    await page.waitForFunction(() => {
      const bounds = document.querySelector('[role="dialog"]')?.getBoundingClientRect();
      return bounds && bounds.width > 0 && bounds.left >= -1 && bounds.right <= innerWidth + 1;
    });
    assert(await detail.getByText('0', {exact: true}).isVisible());
    await page.keyboard.press('Escape');
    await detail.waitFor({state: 'hidden'});
    assert(await rowButton.evaluate(button => button === document.activeElement));

    const downloadButton = page.getByRole('button', {name: 'Export JSON'});
    const pending = page.waitForEvent('download');
    await downloadButton.click();
    const download = await pending;
    assert.equal(download.suggestedFilename(), 'recordings.json');
    assert.deepEqual(JSON.parse(await readFile(await download.path(), 'utf8')),
        data.filter(row => row.file === 'simulation/snapshot_06.mcap'));
    await page.getByRole('textbox').fill('parking');
    await page.getByText('No matching recordings').waitFor();
    assert(await downloadButton.isDisabled());
    await page.getByRole('button', {name: 'Clear filters'}).click();
    await page.getByRole('button', {name: 'Reverse parking'}).click();
    await detail.getByText('Not recorded', {exact: true}).waitFor();
    await detail.getByRole('button', {name: 'Close details'}).click();
    await page.reload();
    await page.getByRole('heading', {name: 'Recording catalog'}).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.style.colorScheme), 'dark');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await context.close();
  }

  // A copied HTML file can be customized without a new build.
  const html = await readFile(entry, 'utf8');
  const page = await browser.newPage({offline: true});
  const custom = {file: 'my-run.mcap', scene: {zh: '自定义工况', en: 'Custom scenario'},
    format: 'MCAP', source: 'vehicle', duration_s: 0, topics: []};
  for (const [file, json, message] of [
    ['custom', JSON.stringify([custom]), custom.scene.zh],
    ['duplicate', JSON.stringify([custom, custom]), '请检查 recordings'],
    ['empty', '[]', '清单中还没有录包'], ['invalid', '[', '请检查 recordings'],
  ]) {
    const output = path.join(temp, file + '.html');
    const edited = html.replace(/(id="recordings">)[\s\S]*?(<\/script>)/,
        (_, start, end) => start + json + end);
    await writeFile(output, edited);
    await page.goto(pathToFileURL(output).href);
    await page.getByText(message).waitFor();
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(requests, []);
  console.log('Ant Design template passed at 1440×1000 and 390×844 in offline Edge.');
} finally {
  await browser.close();
  await rm(temp, {recursive: true, force: true});
}
