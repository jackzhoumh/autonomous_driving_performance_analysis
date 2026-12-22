import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { faultHistoryFixture } from '../../../testing/fixtures/fault-history.ts';
import { chooseLanguage, chooseOption } from './choose-option.mjs';
import { useReleaseSelectors } from './direct-entry.mjs';
import { unlock } from './login.mjs';

async function upload(control = true, name = 'history.mcap') {
  return { name, mimeType: 'application/octet-stream',
    buffer: Buffer.from(await (await faultHistoryFixture({ control })).arrayBuffer()) };
}

export async function checkFaultHistory(browser, url, { width, language, realCapture }) {
  const context = await browser.newContext({ offline: true, viewport: { width, height: width < 500 ? 844 : 950 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', reason => errors.push(reason.message));
  const en = language === 'en';
  try {
    // Delay just the terminal reply; progress and real Worker cancellation remain enabled.
    await page.addInitScript(() => {
      window.holdFaultReply = true;
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function(request, ...rest) {
        if (request.kind === 'faultHistorySummary' && window.holdFaultReply) {
          window.holdFaultReply = false;
          const handler = this.onmessage;
          this.onmessage = reply => {
            if (reply.data.id === request.id && reply.data.kind !== 'progress') {
              this.onmessage = handler;
              window.deliverFaultReply = () => handler.call(this, reply);
            } else handler.call(this, reply);
          };
        }
        return post.call(this, request, ...rest);
      };
    });
    await page.goto(url);
    await unlock(page, 'page');
    if (en) {
      await chooseLanguage(page, 'en');
      await page.locator('#theme').click();
    }
    await page.locator('[data-tab="faults"]').click();
    await page.locator('#files').setInputFiles(await upload());
    await page.locator('#cycleMeta').getByText(en ? 'Data loaded' : '数据加载完成', { exact: true }).waitFor();
    const history = page.locator('#faultHistoryPanel');
    await history.locator('summary').press('Enter');
    await history.getByRole('button', { name: en ? 'Cancel analysis' : '取消统计' }).click();
    await history.getByText(en ? 'Recording statistics cancelled' : '全包统计已取消', { exact: true }).waitFor();
    await page.evaluate(() => window.deliverFaultReply?.());
    await history.getByRole('button', { name: en ? 'Retry' : '重试' }).click();
    const type = history.getByRole('combobox', { name: en ? 'Statistic' : '统计类型', exact: true });
    const file = history.getByRole('combobox', { name: en ? 'Recording file' : '统计文件', exact: true });
    async function mode(id, zh, english) {
      await chooseOption(page, type, id, en ? english : zh);
    }
    async function search(query, log = false) {
      const picker = history.getByRole('combobox', { name: en ? log ? 'Select log message' : 'Select fault' : log ? '选择日志' : '选择故障', exact: true });
      await picker.fill(query);
      await picker.press('Enter');
    }
    async function metric(zh, english, expected) {
      const term = history.getByText(en ? english : zh, { exact: true });
      await term.waitFor();
      assert.equal(await term.locator('xpath=following-sibling::dd').innerText(), String(expected));
    }
    async function jump(label, sequence, role, endpoint = 'press') {
      const button = history.getByRole('button', { name: label, exact: true });
      if (endpoint === 'press') await button.press('Enter');
      else await button.click();
      await button.and(history.locator('[aria-current="true"]')).waitFor();
      const seq = await page.locator('#seqInput').inputValue();
      assert.equal(seq, String(sequence));
      assert.equal(await page.locator('#timelineSignalSource').inputValue(), role);
    }
    await mode('control-blocking', '控制整周期阻断', 'Control-cycle blocking');
    await metric('阻断段数', 'Blocking periods', 3);
    await metric('阻断帧数', 'Blocking frames', 7);
    await metric('非阻断帧数', 'Non-blocking frames', 4);
    await metric('未知帧数', 'Unknown frames', 3);
    await metric('累计可确认阻断时长', 'Confirmed blocking time', '0.080000000 s');
    await jump(en ? 'Start blocking at 0.040000000 s' : '进入阻断 0.040000000 s', 3, 'control');
    await jump(en ? 'Release blocking at 0.180000000 s' : '解除阻断 0.180000000 s', 10, 'control');
    await mode('fault', '故障触发', 'Fault occurrences');
    await search('CHASSIS_INPUT_GEAR');
    await metric('触发次数', 'Occurrences', 3);
    await metric('异常帧数', 'Abnormal frames', 7);
    await mode('fault-blocking', '所选故障阻断', 'Selected fault blocking');
    await metric('阻断段数', 'Blocking periods', 4);
    await jump(en ? 'Release blocking at 0.120000000 s' : '解除阻断 0.120000000 s', 7, 'control', 'click');
    const evidence = history.getByRole('region', { name: en ? 'Recording evidence for the selected event' : '所选时刻的录包证据' });
    assert.match(await evidence.innerText(), /warning_flags_low.*bit 18.*262144/s);
    await mode('fault', '故障触发', 'Fault occurrences');
    await search('M42');
    await metric('触发次数', 'Occurrences', 2);
    await jump(en ? 'Occurrence at 0.005000000 s' : '触发 0.005000000 s', 1, 'monitor');
    assert.match(await evidence.innerText(), /monitor_data_x86.*M42/s);
    assert.match(await page.locator('#timelineControlContext').innerText(), /1.*0\.005000/);
    await history.getByRole('button', { name: en ? 'Next occurrence' : '下一次', exact: true }).press('Enter');
    await history.getByRole('button', { name: en ? 'Occurrence at 0.085000000 s' : '触发 0.085000000 s' }).and(history.locator('[aria-current="true"]')).waitFor();
    assert.equal(await page.locator('#seqInput').inputValue(), '7');

    await mode('log', '监控日志上报', 'Monitor log reports');
    await search('watchdog reset', true);
    await history.getByText(en ? '3 log reports' : '日志上报 3 次', { exact: true }).waitFor();
    const logs = history.getByRole('button', { name: en ? 'Report at 0.075000000 s' : '上报 0.075000000 s', exact: true });
    await logs.first().waitFor();
    assert.equal(await logs.count(), 3);
    await logs.nth(1).click();
    await evidence.getByText('item.1.msg', { exact: true }).waitFor();
    await logs.nth(2).click();
    await evidence.getByText('item.0.msg', { exact: true }).waitFor();
    assert.equal(await page.locator('#timelineSignalSource').inputValue(), 'monitorLog');
    assert.match(await page.locator('#cycleCount').innerText(), /2\s*\/\s*2/);

    // Relevant help is bundled and searchable in the current language.
    await page.locator('[data-guide-open="workspace"]').click();
    await page.getByLabel(en ? 'Search help' : '搜索帮助', { exact: true }).fill(en ? 'Jump to recorded events' : '定位触发与解除帧');
    await page.getByRole('button', { name: new RegExp(en ? 'Jump to recorded events' : '定位触发与解除帧') }).first().waitFor();
    await page.keyboard.press('Escape');
    await page.locator('[data-guide-reading]').waitFor({ state: 'hidden' });
    const scroll = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    assert(scroll[0] <= scroll[1], String(scroll));

    async function pick(payload, replace = false) {
      const add = page.locator('header').getByRole('button', { name: en ? 'Add recordings' : '添加录包', exact: true });
      await add.press('Enter');
      const picker = page.getByRole('dialog', { name: en ? 'Add recordings' : '添加录包', exact: true });
      if (replace) await picker.getByRole('button', { name: en ? 'Replace dataset' : '更换数据集', exact: true }).click();
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'),
        picker.getByRole('button', { name: /可多选|multiple selection/ }).press('Enter')]);
      await chooser.setFiles(payload);
    }
    await pick(await upload(true, 'second.mcap'));
    await page.locator('#fileSummary').getByText(/F2.*second\.mcap/).waitFor();
    await file.waitFor();
    await mode('control-blocking', '控制整周期阻断', 'Control-cycle blocking');
    await metric('阻断段数', 'Blocking periods', 6);
    await chooseOption(page, file, '1', 'F2 · second.mcap');
    await metric('阻断段数', 'Blocking periods', 3);

    // Keep a summary pending while replacing the dataset, then verify the new scope and its source jump.
    await page.evaluate(() => { window.holdFaultReply = true; window.deliverFaultReply = undefined; });
    await pick(await upload(true, 'third.mcap'));
    await history.getByRole('button', { name: en ? 'Cancel analysis' : '取消统计' }).waitFor();
    await pick(await upload(false, 'only-sources.mcap'), true);
    await metric('阻断段数', 'Blocking periods', en ? 'Indeterminate' : '无法判定');
    await page.evaluate(() => window.deliverFaultReply?.());
    await mode('fault', '故障触发', 'Fault occurrences');
    await search('M42');
    await jump(en ? 'Occurrence at 0.004000000 s' : '触发 0.004000000 s', 1, 'monitor');
    assert.match(await page.locator('#timelineControlContext').innerText(), /无有效控制周期|No valid control cycle/);
    if (realCapture) {
      await pick(realCapture, true);
      await page.locator('#fileSummary').getByText(new RegExp(path.basename(realCapture).replace('.', '\\.'))).waitFor();
      await mode('control-blocking', '控制整周期阻断', 'Control-cycle blocking');
      await metric('阻断段数', 'Blocking periods', 1);
      await metric('阻断帧数', 'Blocking frames', 63);
      await metric('累计可确认阻断时长', 'Confirmed blocking time', '1.259069440 s');
      await jump(en ? 'Start blocking at 3.582505472 s' : '进入阻断 3.582505472 s', 158, 'control');
      await jump(en ? 'Release blocking at 4.841574912 s' : '解除阻断 4.841574912 s', 221, 'control');
    }
    assert.deepEqual(errors, []);
    return { width, language, realCapture: Boolean(realCapture) };
  } finally {
    await context.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  useReleaseSelectors(import.meta.url);
  const html = pathToFileURL(path.resolve(process.argv[2] ?? 'index.html')).href;
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fault-history-browser-'));
  const browser = await chromium.launch({ channel: 'msedge', headless: true,
    env: { ...process.env, XDG_CONFIG_HOME: tmp, XDG_CACHE_HOME: tmp } });
  try {
    console.log(await checkFaultHistory(browser, html, { width: 1440, language: 'zh-CN', realCapture: process.argv[3] }));
    console.log(await checkFaultHistory(browser, html, { width: 390, language: 'en' }));
  } finally {
    await browser.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
