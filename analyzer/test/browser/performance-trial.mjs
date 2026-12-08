import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {rendererMemory} from './renderer-memory.mjs';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function observeWorker() {
  window.bench = { active: {}, progress: {}, elapsed: {} };
  const mounted = new MutationObserver(() => {
    if (document.querySelector('#businessHost:not([hidden]) main #files')) {
      window.bench.startupMs = performance.now(); mounted.disconnect();
    }
  });
  mounted.observe(document, { attributes: true, childList: true, subtree: true, attributeFilter: ['hidden'] });
  const Original = window.Worker;
  window.Worker = class extends Original {
    constructor(...args) {
      super(...args);
      this.requests = new Map();
      this.addEventListener('message', ({ data }) => {
        const m = this.requests.get(data.id);
        if (!m) return;
        if (data.kind === 'progress') { window.bench.progress[m.kind]++; return; }
        if (window.bench.workflow && m.kind === 'open' && data.kind === 'result') window.bench.dataset = data.data;
        if (window.bench.capture === m.kind && data.kind === 'result') window.bench.result = data.data;
        window.bench.active[m.kind]--;
        window.bench.elapsed[m.kind] = performance.now() - m.start;
        this.requests.delete(data.id);
      });
    }
    postMessage(m, ...transfer) {
      if (m.id) {
        this.requests.set(m.id, { kind: m.kind, start: performance.now() });
        window.bench.progress[m.kind] = 0;
        window.bench.active[m.kind] = (window.bench.active[m.kind] ?? 0) + 1;
      }
      return super.postMessage(m, ...transfer);
    }
  };
}
async function openInput(page, files, session, cycleCount) {
  await page.evaluate(() => document.querySelector('#files').addEventListener('change', () => {
    window.openStart = performance.now();
  }, { once: true, capture: true }));
  let sampling = true, peak = null;
  const monitor = (async () => {
    while (sampling) {
      const mem = await rendererMemory(session);
      if (mem !== null) peak = Math.max(peak ?? 0, mem);
      await pause(250);
    }
  })();
  try {
    await page.locator('#files').setInputFiles(files);
    const count = files.length * cycleCount;
    await page.waitForFunction(n => document.querySelector('#importStatus').hidden &&
      document.querySelector('#cycleMeta').textContent.includes('/ ' + n) && document.querySelector('#trajectoryChart [data-series]'), count);
    await page.waitForFunction(() => !window.bench.workflow ||
      (document.querySelector('#cycleLoadStatus').dataset.state==='ready' && document.querySelector('#trajectoryChart').dataset.plotState==='ready'));
    const values = await page.evaluate(async () => {
      const end=performance.now(), result={ms:end-window.openStart,navigationToFirstCycle:end,progress:window.bench.progress.open};
      if (window.bench.workflow) {
        const data=window.bench.dataset;
        const shape=JSON.stringify([data.cycles,data.timelineEvents,data.channels]);
        const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(shape));
        result.indexDigest=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
        delete window.bench.dataset;
      }
      return result;
    });
    return { ...values, peakRendererPssMiB: peak };
  } finally { sampling = false; await monitor; }
}
async function query(page, type, start = 0, end = 10000) {
  const prefix = type === 'statistics' ? 'stats' : 'timing';
  const status = type === 'statistics' ? 'rangeStatus' : 'timingStatus';
  await page.locator('#' + prefix + 'Start').fill(String(start));
  await page.locator('#' + prefix + 'End').fill(String(end));
  await page.evaluate(id => { window.queryStart = performance.now(); document.getElementById(id).click(); }, prefix + 'Run');
  await page.waitForFunction(([id, text]) => document.getElementById(id).textContent.includes(text),
    [status, start.toFixed(6) + ' ～ ' + end.toFixed(6) + ' s']);
  await page.waitForFunction(kind => !window.bench.workflow || (!window.bench.active[kind] &&
    ![...document.querySelectorAll('svg[data-plot-state="loading"]')].some(svg=>svg.getClientRects().length)),type);
  return page.evaluate(() => performance.now() - window.queryStart);
}
async function timedQuery(page, result, key, type, capture, start = 0, end = 10000, samples) {
  if (capture) await page.evaluate(kind => { window.bench.capture = kind; }, type);
  result[key] = await query(page, type, start, end);
  if (capture && samples) samples[key] = await page.evaluate(() => JSON.stringify(window.bench.result, (_key,v) =>
    typeof v === 'bigint' || (typeof v === 'number' && !Number.isFinite(v)) ? String(v) : v));
  if (capture) result.digests[key] = await page.evaluate(async () => {
    const value = window.bench.result;
    delete window.bench.result; delete window.bench.capture;
    const json = JSON.stringify(value, (_key, v) =>
      typeof v === 'bigint' || (typeof v === 'number' && !Number.isFinite(v)) ? String(v) : v);
    if (!json) throw Error('Missing query result');
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json));
    return [...new Uint8Array(hash)].map(n => n.toString(16).padStart(2, '0')).join('');
  });
}
async function zoomFrames(page) {
  const chart = page.locator('#errorTimeChart');
  await chart.scrollIntoViewIfNeeded();
  const zoomButton = page.locator('button[aria-controls="errorTimeChart"][data-chart-action="zoom"]');
  // Frozen releases before the per-chart switch already accept wheel input.
  if (await zoomButton.count() && await zoomButton.getAttribute('aria-pressed') !== 'true') await zoomButton.click();
  return chart.evaluate(async svg => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const center = new DOMPoint(625, 245).matrixTransform(svg.getScreenCTM());
    const samples = [];
    for (let i = 0; i < 16; i++) {
      await frame();
      const before = svg.querySelector('[data-zoom-axis=x]').textContent, start = performance.now();
      svg.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: center.x, clientY: center.y, deltaY: i % 2 ? 120 : -120 }));
      if (before === svg.querySelector('[data-zoom-axis=x]').textContent) throw Error('Zoom did not update bounds');
      if (window.bench.workflow && svg.dataset.plotState !== 'ready') {
        await new Promise((resolve,reject) => {
          const observer=new MutationObserver(()=>{
            if (svg.dataset.plotState==='loading') return;
            observer.disconnect(); clearTimeout(timeout);
            if (svg.dataset.plotState==='ready') resolve(); else reject(Error('Chart rendering failed'));
          });
          const timeout=setTimeout(()=>{observer.disconnect();reject(Error('Chart did not finish'));},30000);
          observer.observe(svg,{attributes:true,attributeFilter:['data-plot-state']});
        });
      }
      // The next rAF follows the frame in which the updated SVG was submitted for paint.
      await frame();
      samples.push(performance.now() - start);
    }
    return samples;
  });
}
async function selections(page, trial, cycleCount) {
  const times = [];
  for (const seq of [5900, 22000, 9200, 21000, 12600, cycleCount === 29551 ? 26000 : 19600]) {
    if (!await page.evaluate(() => window.bench.active.statistics)) {
      await page.evaluate(() => document.getElementById('statsRun').click());
      await page.waitForFunction(() => window.bench.active.statistics && window.bench.progress.statistics);
    }
    times.push(await page.evaluate(seq => new Promise((resolve, reject) => {
      if (!window.bench.active.statistics) { reject(Error('Range job already ended')); return; }
      const start = performance.now();
      const observer = new MutationObserver(() => {
        if (window.bench.workflow && (document.querySelector('#cycleLoadStatus').dataset.state!=='ready' ||
            document.querySelector('#trajectoryChart').dataset.plotState!=='ready')) return;
        if (document.querySelector('#trajectoryMode').textContent.includes('读取中') ||
            window.bench.active.cycle || document.querySelector('#seqInput').value !== String(seq)) return;
        observer.disconnect(); clearTimeout(timeout);
        if (window.bench.workflow) requestAnimationFrame(() => resolve(performance.now() - start));
        else requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - start)));
      });
      const timeout = setTimeout(() => { observer.disconnect(); reject(Error('Cycle selection did not finish')); }, 60000);
      observer.observe(window.bench.workflow ? document.querySelector('#businessHost') : document.querySelector('#trajectoryMode'), {
        childList:true,subtree:true,attributes:!!window.bench.workflow,...(window.bench.workflow && {attributeFilter:['data-state','data-plot-state']})
      });
      document.querySelector('#seqInput').value = String(seq);
      document.querySelector('#jumpSeq').click();
    }), seq + trial));
  }
  await page.evaluate(() => document.getElementById('statsCancel').click());
  await page.waitForFunction(() => !window.bench.active.statistics);
  return times;
}
export async function trial(url, number, sample, cycleCount, samples, workflow = false) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'control-benchmark-'));
  const browser = await chromium.launch({ channel: 'msedge', headless: true,
    env: { ...process.env, XDG_CACHE_HOME: temp, XDG_CONFIG_HOME: temp } });
  try {
    const session = await browser.newBrowserCDPSession();
    const result = { browser: browser.version() };
    for (const format of ['record', 'both', 'mcap']) {
      const context = await browser.newContext({ offline: true, viewport: { width: 1440, height: 1000 } });
      const page = await context.newPage();
      page.setDefaultTimeout(120000);
      const errors = [];
      page.on('pageerror', err => errors.push(err.message));
      page.on('request', req => { if (/^https?:/.test(req.url())) errors.push(req.url()); });
      await page.addInitScript(observeWorker);
      await page.goto(pathToFileURL(url).href);
      await page.locator('#businessHost:not([hidden]) main').waitFor();
      if (workflow) {
        await page.locator('#businessHost:not([hidden]):not([inert]) #import').waitFor();
        await page.evaluate(()=>{window.bench.workflow=true;});
      }
      if (format === 'record') result.startupMs = await page.evaluate(() => window.bench.startupMs);
      result[format] = await openInput(page, (format === 'both' ? ['mcap','record'] : [format]).map(k => sample + k), session, cycleCount);
      if (format === 'mcap') {
        await page.locator('[data-tab=statistics]').click();
        result.digests = {};
        await timedQuery(page, result, 'statsMs', 'statistics', number === 0,0,10000,samples);
        result.collapsedRows = await page.locator('#referenceUpdates tr').count();
        result.zoomMs = await zoomFrames(page);
        await page.locator('[data-tab=timing]').click();
        await page.waitForFunction(() => document.querySelector('#timingStatus').textContent.includes('项耗时'));
        await timedQuery(page, result, 'timingMs', 'timing', number === 0,0,10000,samples);
        await page.locator('[data-tab=statistics]').click();
        if (workflow) await page.locator('[data-tab=trajectory]').click();
        result.jumpMs = await selections(page, number, cycleCount);
        if (number === 0) {
          if (workflow) await page.locator('[data-tab=statistics]').click();
          await timedQuery(page, result, 'windowStatsMs', 'statistics', true, 430, 450,samples);
          await page.locator('[data-tab=timing]').click();
          await timedQuery(page, result, 'windowTimingMs', 'timing', true, 430, 450,samples);
        }
      }
      assert.deepEqual(errors, []);
      await context.close();
    }
    return result;
  } finally { await browser.close(); await fs.rm(temp, { recursive: true, force: true }); }
}
