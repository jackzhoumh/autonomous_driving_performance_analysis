import {chooseLanguage} from './choose-option.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectDir, releaseFilename } from '../../../build/paths.ts';
import { sampleRecord } from '../../../testing/fixtures/conversion.ts';
import { downloadConversionZip } from './conversion-zip.mjs';
import { unlock } from './login.mjs';

async function dropPaths(page, files) {
  const target = page.locator('#conversionInputs');
  await target.scrollIntoViewIfNeeded();
  const rect = await target.boundingBox();
  const session = await page.context().newCDPSession(page);
  try {
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await session.send('Input.dispatchDragEvent', { type, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2,
        data: { files, items: [], dragOperationsMask: 1 } });
    }
  } finally { await session.detach(); }
}

// Pause inside directory enumeration. Tests release it after a clear, a lock or a second drop.
export async function pauseDirectoryDrop(page) {
  await page.evaluate(() => {
    const directory = { name: 'delayed-folder', kind: 'directory', async *values() {
      await new Promise(resolve => { window.resumeDirectoryDrop = resolve; });
      yield { name: 'late.record', kind: 'file', getFile: async () => new File([new Uint8Array(16)], 'late.record') };
    } };
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { files: [], items: [{
      kind: 'file', getAsFile: () => null, getAsFileSystemHandle: () => Promise.resolve(directory),
    }] } });
    window.resumeDirectoryDrop = undefined;
    document.querySelector('#conversionInputs').dispatchEvent(event);
  });
  await page.waitForFunction(() => typeof window.resumeDirectoryDrop === 'function');
}

async function waitForNames(page, expected) {
  await page.waitForFunction(names => {
    const actual = [...document.querySelectorAll('#conversionInputs label span')].map(el => el.textContent);
    return actual.length === names.length && actual.every((name, i) => name === names[i]);
  }, expected);
}

async function chooseFolder(page, folder) {
  const selected = page.waitForEvent('filechooser');
  await page.locator('#conversionAddDirectory').press('Enter');
  await (await selected).setFiles(folder);
}

async function readArchive(page, paths, count, mode = 'separate', extractTo) {
  await page.locator('#conversionMode').selectOption(mode);
  await page.locator('#conversionRun').click();
  await page.waitForFunction(n => {
    const status = document.querySelector('#conversionStatus').textContent;
    return status.includes('写出 ' + n + ' 条消息') || status.includes('wrote ' + n + ' messages');
  }, count);
  const zip = await downloadConversionZip(page, paths, {extractTo});
  return zip.entries.map(({ path, size, crc32, sha256 }) => ({ path, size, crc32, sha256 }));
}

export async function checkFolderDrops(browser) {
  // Chromium can ask for extra consent in OS temporary folders. Use a regular user directory.
  const work = await fs.mkdtemp(path.join(projectDir, 'output', 'drop-test-'));
  const folder = path.join(work, '录包 B'), sub = '子目录 #1', direct = 'C.record';
  const broken = path.join(work, '目录 A'), top = '弯道 A.record.00001', inner = 'run.record.00002';
  const converted = path.join(work, 'single.mcap'), empty = path.join(work, 'empty');
  const topOutput = '弯道 A.00001.mcap', innerOutput = sub + '/run.00002.mcap';
  const record = async (name, count) => Buffer.from(await sampleRecord(name,
    Array.from({length: count}, (_, i) => ({t: 100n + BigInt(i), data: [8, i]}))).arrayBuffer());
  const reference = [], reports = [];
  try {
    await fs.mkdir(path.join(folder, sub), { recursive: true });
    await fs.mkdir(broken);
    await fs.mkdir(empty);
    const one = await record(top, 1);
    await fs.writeFile(path.join(folder, top), await record(top, 2));
    await fs.writeFile(path.join(folder, sub, inner), one);
    await fs.writeFile(path.join(folder, 'ignored.RECORD'), one);
    await fs.writeFile(path.join(work, direct), one);
    const segmentNames = Array.from({length: 10}, (_, i) => String(i).padStart(2, '0') + '.record');
    for (const name of segmentNames) await fs.writeFile(path.join(broken, name), one);
    for (const mobile of [false, true]) {
      const context = await browser.newContext({offline: true, viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 }});
      try {
        const page = await context.newPage(), errors = [];
        page.on('pageerror', e => errors.push(e.message));
        page.on('request', r => { if (/^https?:/.test(r.url())) errors.push(r.url()); });
        await page.goto(pathToFileURL(path.join(projectDir, mobile ? 'dist' : '', releaseFilename)).href);
        await unlock(page, 'page');
        if (mobile) { await chooseLanguage(page,'en'); await page.locator('#theme').click(); }
        await page.locator('#openConversion').click();
        const report = page.locator('#conversionInputReport');
        for (const recursive of [false, true]) {
          const names = recursive ? [sub + '/' + inner, top] : [top];
          const displayNames = names.map(name => '录包 B/' + name);
          const paths = recursive ? [innerOutput, topOutput] : [topOutput];
          const count = recursive ? 3 : 2;
          await page.locator('#conversionRecursive').setChecked(recursive);
          if (!mobile) {
            await chooseFolder(page, folder);
            await waitForNames(page, displayNames);
            reference.push(await readArchive(page, paths, count, 'separate', recursive ? undefined : converted));
            await page.locator('#conversionClear').click();
            await page.locator('#conversionRecursive').setChecked(recursive);
          }
          await dropPaths(page, [folder]);
          await waitForNames(page, displayNames);
          assert.deepEqual(await readArchive(page, paths, count), reference[Number(recursive)]);
          await page.locator('#conversionClear').click();
        }
        await dropPaths(page, [empty, converted]);
        await waitForNames(page, ['single.mcap']);
        assert.match(await report.innerText(), /未找到匹配|No matching/);
        assert.equal(await page.locator('#conversionMode').inputValue(), 'record');
        await readArchive(page, ['single.record'], 2, 'record');
        await page.locator('#conversionClear').click();

        const bad = segmentNames.at(-1);
        await fs.writeFile(path.join(broken, bad), 'not a record');
        await page.locator('#conversionRecursive').uncheck();
        await dropPaths(page, [broken, folder, path.join(work, direct)]);
        const accepted = ['录包 B/' + top, direct];
        await waitForNames(page, accepted);
        assert((await report.innerText()).includes('目录 A/' + bad));
        assert((await report.innerText()).includes(mobile ? 'Add folder' : '添加文件夹'));
        assert.equal(await report.locator('li').count(), 1);
        assert(await page.locator('#conversionMode option[value=merge]').isDisabled());
        const typography = await page.evaluate(() => ['#conversionInputReport', '#conversionHint'].map(selector => {
          const style = getComputedStyle(document.querySelector(selector));
          return [style.fontFamily, style.fontSize, style.color];
        }));
        assert.deepEqual(typography[0], typography[1]);
        assert(await report.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        await page.screenshot({path: path.join(projectDir, 'output/playwright', 'conversion-drop-' + (mobile ? 'en' : 'zh-CN') + '.png')});
        const checked = page.locator('#conversionInputs input');
        await checked.nth(1).uncheck();
        await fs.writeFile(path.join(broken, bad), one);
        if (mobile) await dropPaths(page, [broken]); else await chooseFolder(page, broken);
        await waitForNames(page, accepted.concat(segmentNames.map(name => '目录 A/' + name)));
        assert.equal(await checked.nth(1).isChecked(), false);
        assert(await page.locator('#conversionMode option[value=merge]').isEnabled());
        assert.equal(await report.locator('li').count(), 0);
        await page.locator('#conversionClear').click();

        await pauseDirectoryDrop(page);
        await dropPaths(page, [path.join(work, direct)]);
        await page.evaluate(() => window.resumeDirectoryDrop());
        await waitForNames(page, ['delayed-folder/late.record', direct]);
        await page.locator('#conversionClear').click();
        await pauseDirectoryDrop(page);
        await page.locator('#conversionClear').click();
        await page.evaluate(() => window.resumeDirectoryDrop());
        await dropPaths(page, [path.join(work, direct)]);
        await waitForNames(page, [direct]);
        assert.deepEqual(errors, []);
        reports.push({viewport: mobile ? 390 : 1440, retained: accepted, retriedSegments: 10, networkRequests: 0});
      } finally { await context.close(); }
    }
    return { runs: reports, pickerAndDropArchives: reference };
  } finally { await fs.rm(work, {recursive: true, force: true}); }
}
