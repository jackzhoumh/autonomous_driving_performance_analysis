import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { prepareRelease } from '../../../build/release-assets.mjs';
import { protectBusiness } from '../../../build/protect-build.mjs';
import { projectDir, releaseFilename } from '../../../build/paths.ts';
import { mapDom } from '../../../build/dom-names.mjs';
import {
  emptyPasswordMaterial,
  unwrapContentKey,
  payloadCipher,
  unhex
} from '../../../components/security/format.ts';
import { decode91, packBusiness } from '../../../components/security/release-payload.ts';
import { rendererMemory } from '../browser/renderer-memory.mjs';
import { candidates, decoderModules, sha256, encoderVersions } from './compression-codecs.mjs';

const runs = Number(process.argv[2] ?? 3);
if (!Number.isInteger(runs) || runs < 1) throw Error('Usage: npm run test:compression -- [positive round count]');
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'release-codecs-'));
const encoder = fileURLToPath(new URL('./compression-codecs.mjs', import.meta.url));
const median = (values) => {
  if (!values.length || values.includes(null)) return null;
  const ordered = [...values].sort((a, b) => a - b);
  return (ordered[Math.floor((ordered.length - 1) / 2)] + ordered[Math.floor(ordered.length / 2)]) / 2;
};

async function probeFile(family) {
  const source = decoderModules[family] ?? 'import {expand} from "./components/security/xz.ts";';
  const built = await build({
    write: false,
    bundle: true,
    platform: 'browser',
    format: 'iife',
    minify: true,
    target: 'chrome110',
    inject: family === 'bzip2' ? [path.join(projectDir, 'base/shims.ts')] : [],
    stdin: { contents: source + '\nglobalThis.decodeBenchmark=expand;', resolveDir: projectDir }
  });
  const script = built.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const hash = createHash('sha512').update(script).digest('base64');
  const file = path.join(directory, family + '.probe.html');
  await fs.writeFile(
    file,
    '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\';script-src \'sha512-' +
      hash +
      "' 'unsafe-eval'\"><script>" +
      script +
      '</script>'
  );
  return pathToFileURL(file).href;
}

async function checkInBrowser(browser, session, file, probe, packed, input) {
  const context = await browser.newContext({ offline: true });
  const errors = [];
  context.on('request', (r) => {
    if (/^https?:/.test(r.url())) errors.push(r.url());
  });
  context.on('weberror', (e) => errors.push(e.error().message));
  try {
    const page = await context.newPage();
    const ready = '#' + mapDom('files');
    await page.addInitScript((selector) => {
      const observer = new MutationObserver(() => {
        if (document.querySelector(selector)) {
          window.mountTime = performance.now();
          observer.disconnect();
        }
      });
      observer.observe(document, { subtree: true, childList: true });
    }, ready);
    await page.goto(pathToFileURL(file).href);
    await page.waitForFunction(() => typeof window.mountTime === 'number');
    assert.equal(await page.title(), '自动驾驶性能分析');
    const startupMs = await page.evaluate(() => window.mountTime);
    assert.equal(await page.locator('#settings').count(), 0);
    const importButton = page.locator('.' + mapDom('workspace-actions') + ' #' + mapDom('import'));
    await importButton.waitFor({state: 'visible'});
    assert(await importButton.isEnabled());
    assert.equal(await importButton.getAttribute('data-help'), 'recording-picker');
    assert.equal(await importButton.getAttribute('aria-haspopup'), 'dialog');
    assert.equal(await page.locator('label[for="' + mapDom('language') + '"]').count(), 1);
    await page.locator('#' + mapDom('settings')).click();
    await page.locator('dialog[open]').waitFor();
    await page.goto(probe);
    await page.evaluate(
      (parts) => {
        window.packed = parts.map((p) => Uint8Array.from(atob(p), (c) => c.charCodeAt(0)));
      },
      packed.map((v) => v.toString('base64'))
    );
    const base = await rendererMemory(session);
    let peak = base,
      sampling = true;
    const sample = async () => {
      const value = await rendererMemory(session);
      if (value !== null) peak = Math.max(peak ?? 0, value);
    };
    const monitor = (async () => {
      while (sampling) {
        await sample();
        await new Promise((r) => setTimeout(r, 12));
      }
    })();
    let decodeMs;
    try {
      decodeMs = await page.evaluate(
        async (lengths) => {
          const began = performance.now();
          window.decoded = [];
          for (let i = 0; i < lengths.length; i++)
            window.decoded.push(await window.decodeBenchmark(window.packed[i], lengths[i]));
          return performance.now() - began;
        },
        input.map((b) => b.length)
      );
    } finally {
      sampling = false;
      await monitor;
    }
    await sample();
    const hashes = await page.evaluate(() =>
      Promise.all(
        window.decoded.map(async (data) =>
          Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), (v) =>
            v.toString(16).padStart(2, '0')
          ).join('')
        )
      )
    );
    assert.deepEqual(hashes, input.map(sha256));
    assert.deepEqual(errors, []);
    return {
      startupMs,
      decodeMs,
      rendererPssIncreaseMiB: peak === null || base === null ? null : Math.max(0, peak - base)
    };
  } finally {
    await context.close();
  }
}

async function storedSections(file) {
  const html = await fs.readFile(file, 'utf8');
  const packet = /<script id="[^"]+" type="application\/json">([^<]+)<\/script>/.exec(html);
  assert(packet, 'Missing candidate envelope');
  const { gate, gatePackedBytes, release } = JSON.parse(packet[1]);
  const material = await emptyPasswordMaterial('page', release.credentials.page);
  try {
    const key = await unwrapContentKey(release, material);
    const bytes = await crypto.subtle.decrypt(
      payloadCipher(release.id, unhex(release.iv, 12)),
      key,
      decode91(release.ciphertext, release.sealedBytes)
    );
    return [Buffer.from(decode91(gate, gatePackedBytes)), Buffer.from(bytes)];
  } finally {
    material.fill(0);
  }
}

const report = {
  host: {
    platform: os.platform(),
    arch: os.arch(),
    cpu: os.cpus()[0]?.model,
    node: process.version,
    libraries: process.versions
  },
  tools: await encoderVersions(projectDir),
  methodology:
    'Frozen production input. Fresh encoder process and offline browser context per trial. CPU is user plus system time, 100% is one logical CPU. RSS is process high water. Renderer PSS increase is sampled during decode. Complete HTML includes the offline decoder and text transport. Each candidate is sealed once with fresh encryption material.',
  runs,
  default: 'xz-6',
  results: [],
  errors: []
};
let browser;
try {
  const assets = await prepareRelease(),
    input = [Buffer.from(assets.gate), Buffer.from(packBusiness(assets.payload))];
  report.input = input.map((bytes, i) => ({
    section: ['gate', 'business'][i],
    bytes: bytes.length,
    sha256: sha256(bytes)
  }));
  await Promise.all(
    ['gate', 'business'].map((key, i) => fs.writeFile(path.join(directory, key + '.raw'), input[i]))
  );
  const inputBytes = input[0].length + input[1].length;
  for (const wasm of [assets.payload.recordWasm, assets.payload.solverWasm, assets.payload.glogWasm]) {
    const encoded = Buffer.from(wasm).toString('base64');
    for (const name of ['body', 'js', 'analysis', 'conversion', 'logging'])
      assert(!assets.payload[name].includes(encoded), 'Duplicate WASM in ' + name);
  }
  browser = await chromium.launch({
    channel: 'msedge',
    headless: true,
    env: { ...process.env, XDG_CONFIG_HOME: directory, XDG_CACHE_HOME: directory }
  });
  report.host.browser = browser.version();
  const session = await browser.newBrowserCDPSession();
  const loaders = new Map(),
    probes = new Map(),
    rows = new Map(),
    stored = new Map();
  for (const { family } of candidates) {
    if (loaders.has(family)) continue;
    loaders.set(
      family,
      family === 'xz' ? assets.loader : await assets.loaderFor(decoderModules[family], family === 'bzip2')
    );
    probes.set(family, await probeFile(family));
  }
  let credentials;
  for (let round = 0; round < runs; round++) {
    const split = (round * 5) % candidates.length,
      order = [...candidates.slice(split), ...candidates.slice(0, split)];
    if (round % 2) order.reverse();
    for (const candidate of order) {
      const { name, family } = candidate;
      if (report.errors.some((e) => e.name === name)) continue;
      try {
        const measured = spawnSync(process.execPath, [encoder, name, directory], { encoding: 'utf8' });
        if (measured.status !== 0) throw measured.error ?? Error(measured.stderr);
        const timing = JSON.parse(measured.stdout),
          packed = await Promise.all(
            ['gate', 'business'].map((k) => fs.readFile(path.join(directory, k + '.packed')))
          );
        const file = path.join(directory, name + '.html');
        if (!rows.has(name)) {
          const sections = {
            gatePacked: packed[0],
            businessPacked: packed[1],
            gateBytes: input[0].length,
            rawBytes: input[1].length
          };
          const result = await protectBusiness({
            ...assets,
            loader: loaders.get(family),
            passwords: { page: '', settings: '' },
            previous: credentials,
            sections
          });
          credentials = result.credentials;
          await fs.writeFile(file, result.html);
          stored.set(name, await storedSections(file));
          assert.deepEqual(
            stored.get(name).map(sha256),
            timing.hashes,
            'Candidate bytes differ from encoder output'
          );
          const compressedBytes = packed[0].length + packed[1].length;
          rows.set(name, {
            ...candidate,
            default: name === report.default,
            compressedBytes,
            savedPercent: 100 * (1 - compressedBytes / inputBytes),
            htmlBytes: (await fs.stat(file)).size,
            htmlSha512: createHash('sha512').update(result.html).digest('hex'),
            packedHashes: timing.hashes,
            trials: []
          });
        }
        const row = rows.get(name);
        assert.deepEqual(timing.hashes, row.packedHashes);
        const measuredPage = await checkInBrowser(
          browser,
          session,
          file,
          probes.get(family),
          stored.get(name),
          input
        );
        row.trials.push({
          wallMs: timing.wallMs,
          cpuMs: timing.cpuMs,
          cpuPercent: (100 * timing.cpuMs) / timing.wallMs,
          rssMiB: timing.rssMiB,
          ...measuredPage
        });
      } catch (e) {
        report.errors.push({ name, round: round + 1, error: String(e) });
        console.error(name, String(e));
      }
    }
    console.log('Completed compression round ' + (round + 1) + '/' + runs);
  }
  for (const row of rows.values()) {
    if (row.trials.length !== runs) continue;
    row.median = Object.fromEntries(
      Object.keys(row.trials[0]).map((k) => [k, median(row.trials.map((t) => t[k]))])
    );
    report.results.push(row);
  }
  report.results.sort((a, b) => a.htmlBytes - b.htmlBytes);
  const output = path.join(projectDir, 'artifacts', 'compression-benchmark.json');
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.writeFile(output, JSON.stringify(report, null, 2) + '\n');
  console.table(
    report.results.map((r) => ({
      codec: r.name,
      default: r.default,
      htmlBytes: r.htmlBytes,
      savedPct: +r.savedPercent.toFixed(2),
      cpuMs: Math.round(r.median.cpuMs),
      cpuPct: +r.median.cpuPercent.toFixed(1),
      rssMiB: r.median.rssMiB?.toFixed(1),
      decodeMs: r.median.decodeMs.toFixed(1),
      pssMiB: r.median.rendererPssIncreaseMiB?.toFixed(1),
      startupMs: Math.round(r.median.startupMs)
    }))
  );
  if (report.errors.length) throw Error('Compression benchmark failed. See ' + output);
} finally {
  await browser?.close();
  await fs.rm(directory, { recursive: true, force: true });
}
