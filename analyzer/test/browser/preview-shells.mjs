import {samples} from '../../../build/recording-samples.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import fs from 'node:fs/promises';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {chromium, webkit} from 'playwright-core';
import {analysisPython, projectDir, releaseFilename} from '../../../build/paths.ts';
import {resolveBuildOptions} from '../../../build/build-config.mjs';
import {verifyReleaseShells} from '../../../build/release-shell.mjs';
import {releaseShells} from '../../../components/security/release-shell.ts';
import {shellNotice} from '../../../base/i18n/release-shell.ts';
import {chooseLanguage} from './choose-option.mjs';
import {downloadConversionZip} from './conversion-zip.mjs';
import {unlock} from './login.mjs';
import {useReleaseSelectors} from './direct-entry.mjs';

useReleaseSelectors(import.meta.url);
const args = process.argv.slice(2);
const option = key => args.includes(key) ? args[args.indexOf(key) + 1] : undefined;
const engine = option('--browser') ?? 'chromium';
assert(['chromium', 'webkit'].includes(engine));
const locked = option('--locked'), software = option('--software'), record = option('--record');
const evidence = option('--screenshots');
const releaseFile = option('--release');
const {integrityChecks, startupDiagnostics} = await resolveBuildOptions(args);
if (evidence) await fs.mkdir(evidence, {recursive: true});
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'adpa-preview-replay-'));
const official = releaseFile ? path.resolve(releaseFile) : path.join(projectDir, releaseFilename);
const src = await fs.readFile(official, 'utf8');
const dist = path.join(projectDir, 'dist', releaseFilename);
if (!releaseFile) assert(src === await fs.readFile(dist, 'utf8'), 'Release copies differ');
const refs = verifyReleaseShells(src);
const fixture = process.env.FEISHU_TEST_CAPTURE;
if (!fixture) throw Error('Set FEISHU_TEST_CAPTURE to the approved local replay fixture');
const capture = gunzipSync(await fs.readFile(fixture));
assert.equal(createHash('sha512').update(capture).digest('hex'), 'f2f054aa32893f2c6126795bc449886e10efd3f605437de3387e6251ba0e34253134a8d03a8029672d938fc3646055f941e0ca00fa2f6d7a0fe42ec0662457ae');
const [policy, guard, style] = JSON.parse(capture).nodes;
const originalPolicy = /<meta http-equiv="Content-Security-Policy" content="[^"]+">/;
const comment = '<!-- [sanitized: meta CSP removed] -->';

// Replay the attachment markup independently of the builder. The real guard creates the fourth node.
function markup([tag, attributes, children]) {
  const attrs = attributes.map(([name, value]) => ' ' + name + '="' +
    value.replaceAll('&', '&amp;').replaceAll('"', '&quot;') + '"').join('');
  const open = '<' + tag + attrs + '>';
  return tag === 'meta' ? open : open + children.join('') + '</' + tag + '>';
}
function preview(source, shell) {
  if (shell === 'full') return source;
  assert(originalPolicy.test(source));
  if (shell === 'kdocs') return source.replace(originalPolicy, comment);
  return source.replace(originalPolicy, '').replace('<head>', () => '<head>' + [policy, guard, style].map(markup).join(''));
}
async function write(name, html) {
  const file = path.join(temp, name);
  await fs.writeFile(file, html);
  return pathToFileURL(file).href;
}
const driver = engine === 'webkit' ? webkit : chromium;
const browser = await driver.launch({headless: true,
  executablePath: option('--executable') ?? (engine === 'chromium' ? '/opt/microsoft/msedge/msedge' : undefined)});
const credentials = {page: process.env.CONTROL_ANALYSIS_PAGE_PASSWORD, settings: process.env.CONTROL_ANALYSIS_SETTINGS_PASSWORD};

async function openCase(url, shell, options, check) {
  const localHttp = new URL(url).protocol === 'http:';
  const context = await browser.newContext({offline: !localHttp,
    viewport: options.narrow ? {width: 390, height: 844} : {width: 1440, height: 1000}});
  try {
    await context.addInitScript(({wasm, denyWorker, printStyle}) => {
      const trace = {wasm: 0, workers: 0, hashes: [], stages: []};
      globalThis.shellReplay = trace;
      new MutationObserver(changes => {
        for (const change of changes) trace.stages.push(change.oldValue, change.target.dataset.startupStage);
      }).observe(document, {subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['data-startup-stage']});
      if (crypto.subtle) {
        const api = Object.getPrototypeOf(crypto.subtle);
        const original = api.digest;
        api.digest = async function(algorithm, data) {
          const result = await original.call(this, algorithm, data);
          if (algorithm === 'SHA-512' && data.byteLength > 100000) {
            trace.hashes.push(Array.from(new Uint8Array(result), byte => byte.toString(16).padStart(2, '0')).join(''));
          }
          return result;
        };
      }
      if (wasm === 'absent') Object.defineProperty(globalThis, 'WebAssembly', {value: undefined});
      else {
        const instantiate = WebAssembly.instantiate.bind(WebAssembly);
        WebAssembly.instantiate = (...params) => {
          trace.wasm++;
          if (wasm === 'blocked') throw new WebAssembly.CompileError('Preview capability fixture');
          return instantiate(...params);
        };
      }
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        constructor(...params) {
          trace.workers++;
          if (denyWorker) throw new DOMException('Preview capability fixture', 'SecurityError');
          super(...params);
        }
      };
      if (printStyle) document.addEventListener('DOMContentLoaded', () => {
        document.querySelector('html > style').append(' ');
      }, {once: true});
    }, options);
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    const warnings = [], network = [];
    page.on('console', msg => {
      if (msg.type() === 'warning' && /飞书内嵌网页检查通过|金山文档小程序检查通过/.test(msg.text())) warnings.push(msg.text());
    });
    page.on('request', request => { if (/^https?:/.test(request.url()) && request.url() !== url) network.push(request.url()); });
    await page.goto(url, {waitUntil: 'domcontentloaded'});
    const view = options.embedded ? page.frames().find(frame => frame.parentFrame()) : page;
    assert(view, 'Missing attachment frame');
    await check(view, page);
    assert.deepEqual(network, []);
    assert.equal(warnings.length, shell === 'feishu' || shell === 'kdocs' ? 1 : 0);
    if (warnings.length) assert(warnings[0].includes(shellNotice[shell].en));
  } finally { await context.close(); }
}

async function exercise(view, shell, options) {
  const showNotice = shell !== 'full' && startupDiagnostics;
  if (options.locked) {
    const prompt = view.locator('#accessDialog[open]');
    await prompt.waitFor();
    const chinese = prompt.getByRole('alert').filter({hasText: shellNotice[shell]['zh-CN']});
    if (showNotice) await chinese.waitFor();
    else assert.equal(await chinese.count(), 0);
    if (showNotice && evidence && shell === 'feishu' && !options.software) {
      await view.locator('#accessPassword').click();
      await view.screenshot({path: path.join(evidence, 'feishu-unlock.png'), animations: 'disabled'});
    }
    await chooseLanguage(view, 'en', true);
    const english = prompt.getByRole('alert').filter({hasText: shellNotice[shell].en});
    if (showNotice) await english.waitFor();
    else assert.equal(await english.count(), 0);
  }
  await unlock(view, 'page', credentials.page);
  await view.locator('header h1').waitFor();
  const warning = view.locator('header [role="alert"]');
  if (showNotice) await warning.waitFor();
  else assert.equal(await warning.count(), 0);
  if (shell !== 'full') {
    await chooseLanguage(view, 'en');
    if (showNotice) assert.equal(await warning.innerText(), shellNotice[shell].en);
    await view.locator('#theme').click();
    assert.equal(await view.locator('html').getAttribute('data-theme'), 'dark');
    assert.equal(await warning.isVisible(), showNotice);
    if (showNotice && evidence && shell === 'kdocs' && !options.locked && !options.wasm) {
      await view.mouse.move(0, 0);
      await view.getByRole('option', {name: 'English', exact: true}).waitFor({state: 'hidden'});
      await view.screenshot({path: path.join(evidence, 'kdocs-workspace.png'), animations: 'disabled'});
    }
    await chooseLanguage(view, 'zh-CN');
    if (showNotice) {
      assert.equal(await warning.innerText(), shellNotice[shell]['zh-CN']);
      const bounds = await warning.boundingBox();
      assert(bounds.x >= 0 && bounds.x + bounds.width <= await view.evaluate(() => innerWidth) + 1);
    }
  }
  const trace = await view.evaluate(() => globalThis.shellReplay);
  if (options.refs === refs && src.includes('data-startup-stage="waiting"')) {
    for (const stage of ['verify', 'authEntry', 'authorize', 'resources', 'workspace']) {
      assert(trace.stages.includes(stage), 'Missing startup stage: ' + stage);
    }
  }
  if (trace.hashes.length) assert.deepEqual(trace.hashes, [options.refs[shell]]);
  if (options.wasm === 'blocked') assert.equal(trace.wasm, 1);
  await view.locator('#settings').click();
  if (options.locked && showNotice) {
    await view.locator('#accessDialog[open][data-scope="settings"]').getByRole('alert')
      .filter({hasText: shellNotice[shell]['zh-CN']}).waitFor();
  }
  await unlock(view, 'settings', credentials.settings);
  await view.locator('#profileName').waitFor();
  if (shell !== 'feishu' && !options.denyWorker && !options.wasm) {
    await view.locator('#settings-tab-logs').click();
    const level = shell === 'full' ? 'INFO' : 'WARNING';
    await view.locator('#logRows tr[data-level="' + level + '"]').filter({hasText: shellNotice[shell]['zh-CN']}).waitFor();
  }
  await view.locator('#profileCancel').click();
}

async function checkPreviewSetting(view) {
  const notice = view.locator('header [role="alert"]');
  for (const [label, visible] of [['显示', true], ['使用构建默认值', false]]) {
    await view.locator('#settings').click();
    await view.locator('#settings-tab-advanced').click();
    await view.locator('#startupDiagnostics').getByRole('radio', {name: label, exact: true}).check();
    await view.locator('#profileApply').click();
    await view.locator('#settingsDialog').waitFor({state: 'hidden'});
    assert.equal(await notice.isVisible(), visible);
    if (visible) assert.equal(await notice.innerText(), shellNotice.kdocs['zh-CN']);
  }
}

const workerNotice = /Worker.*系统浏览器/;
async function blockedOperations(view) {
  await view.locator('#files').setInputFiles({name: 'check.mcap', mimeType: 'application/octet-stream', buffer: Buffer.alloc(16)});
  await view.locator('#error').filter({hasText: workerNotice}).waitFor();
  assert(await view.locator('#import').isEnabled());
  await view.locator('#openConversion').click();
  await view.locator('#conversionStatus').filter({hasText: workerNotice}).waitFor();
  await view.locator('#conversionClose').click();
  await view.locator('#settings').click();
  await view.locator('#profileName').waitFor();
}

async function recordingResult(view, page, fileAccessMayBeRestricted = false) {
  await view.locator('#files').setInputFiles(record);
  const timeline = view.locator('#timelinePanel');
  const error = view.locator('#error:visible');
  await timeline.filter({visible:true}).or(error).first().waitFor({timeout: 120000});
  if (await error.isVisible()) {
    const detail = await error.innerText();
    assert(fileAccessMayBeRestricted && detail.includes('Worker 读取本地文件'), detail);
    assert(await view.locator('#import').isEnabled());
    console.log(engine, 'file:// Worker file access restricted:', detail);
    return;
  }
  const seq = view.locator('#seqInput');
  await view.waitForFunction(() => document.querySelector('#seqInput').value !== '');
  const first = await seq.inputValue();
  await view.locator('#next').click();
  await view.waitForFunction(value => document.querySelector('#seqInput').value !== value, first);
  const next = await seq.inputValue();
  await seq.fill(first);
  await seq.press('Enter');
  await view.waitForFunction(value => document.querySelector('#cycleSequence').textContent.includes(value), first);
  const cycle = await view.locator('#cycleCount').innerText();
  await view.locator('#openConversion').click();
  await view.locator('#conversionRun').click();
  const zip = view.locator('#conversionZip');
  const failure = view.locator('#conversionStatus').filter({hasText: /失败|failed|限制|restrict/i});
  await zip.filter({visible:true}).or(failure.filter({visible:true})).first().waitFor({timeout: 120000});
  assert(await zip.isVisible(), await view.locator('#conversionStatus').innerText());
  const resultPath = await view.locator('#conversionPaths').innerText();
  const extracted = path.join(temp, 'output.record');
  const {entries} = await downloadConversionZip(page, [resultPath], {extractTo: extracted});
  const reference = path.join(projectDir, 'third_party/cyber-record/src');
  const comparison = spawnSync(analysisPython, ['-B', path.join(projectDir, 'analyzer/test/integration/verify-conversion.py'),
    reference, '--mcap-record', record, extracted], {encoding: 'utf8'});
  assert.equal(comparison.status, 0, comparison.stderr);
  const digest = entries[0].sha256;
  return {first, next, cycle, resultPath, digest, ...JSON.parse(comparison.stdout)};
}

async function rejected(name, source, options = {}) {
  const url = await write('damaged.html', source);
  await openCase(url, undefined, options, async view => {
    await view.getByRole('alert').filter({hasText: /文件校验失败|verification failed/}).waitFor();
    assert.equal(await view.locator('#businessHost, #accessDialog, #files').count(), 0);
    const trace = await view.evaluate(() => globalThis.shellReplay);
    assert.equal(trace.wasm, 0);
    assert.equal(trace.workers, 0);
    if (options.disabled) {
      assert.deepEqual(trace.hashes, []);
      assert(!trace.stages.includes('verify'));
      assert.equal(await view.locator('[role="alert"]').getAttribute('data-startup-error'), 'unsupported');
    }
  });
  console.log('Rejected before XZ, auth and workers:', name);
}

let server;
async function checkSelectedRelease() {
  for (const shell of releaseShells) {
    const html = preview(src, shell);
    if (!integrityChecks.includes(shell)) {
      await rejected('disabled ' + shell + ' with its intact digest', html, {disabled: true});
      continue;
    }
    const url = shell === 'full' ? pathToFileURL(official).href : await write(shell + '.html', html);
    await openCase(url, shell, {refs}, view => exercise(view, shell, {refs}));
    await rejected(shell + ' with changed content', html.replace('<title>', '<title> '));
    console.log('Allowed verified shell:', shell);
  }
}

async function checkDefaultRelease() {
  const feishu = preview(src, 'feishu'), kdocs = preview(src, 'kdocs');
  const urls = {full: pathToFileURL(official).href, feishu: await write('feishu.html', feishu),
    kdocs: await write('kdocs.html', kdocs)};
  let baseline, restricted = false;
  for (const shell of ['full', 'feishu', 'kdocs']) {
    const options = {refs, narrow: shell === 'kdocs'};
    await openCase(urls[shell], shell, options, async (view, page) => {
      await exercise(view, shell, options);
      if (shell === 'kdocs' && !startupDiagnostics) await checkPreviewSetting(view);
      if (shell === 'feishu') await blockedOperations(view);
      else if (record) {
        const observed = await recordingResult(view, page, engine === 'webkit');
        if (observed) {
          if (baseline) assert.deepEqual(observed, baseline);
          else baseline = observed;
          console.log(engine, shell, samples.input(record).name, observed);
        } else restricted = true;
      }
    });
    console.log(engine, shell, 'independent startup and settings passed');
  }
  if (restricted) {
    // Compare the same files at a local origin where WebKit grants Worker Blob reads.
    const routes = new Map([['/full.html', dist], ['/kdocs.html', path.join(temp, 'kdocs.html')]]);
    server = createServer((request, response) => {
      const file = routes.get(request.url);
      if (!file) { response.writeHead(404).end(); return; }
      response.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
      createReadStream(file).pipe(response);
    });
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    for (const shell of ['full', 'kdocs']) {
      const url = 'http://127.0.0.1:' + server.address().port + '/' + shell + '.html';
      const options = {refs};
      await openCase(url, shell, options, async (view, page) => {
        await exercise(view, shell, options);
        const observed = await recordingResult(view, page);
        if (baseline) assert.deepEqual(observed, baseline);
        else baseline = observed;
        console.log(engine, shell, 'loopback', samples.input(record).name, observed);
      });
    }
  }
  const frame = await write('frame.html', '<iframe title="附件" sandbox="allow-scripts" width="1000" height="520" src="feishu.html"></iframe>');
  await openCase(frame, 'feishu', {embedded: true}, async view => {
    await view.locator('header h1').waitFor();
    assert.equal(await view.locator('header [role="alert"]').isVisible(), startupDiagnostics);
    await view.locator('#settings').click();
    await view.locator('#profileName').waitFor();
  });
  for (const wasm of ['absent', 'blocked']) {
    const options = {refs, wasm, denyWorker: true, narrow: true};
    await openCase(urls.kdocs, 'kdocs', options, async view => {
      await exercise(view, 'kdocs', options);
      await blockedOperations(view);
    });
  }
  if (locked) {
    const html = await fs.readFile(locked, 'utf8');
    const other = verifyReleaseShells(html);
    for (const shell of ['feishu', 'kdocs']) {
      const options = {refs: other, locked: true, narrow: shell === 'kdocs'};
      const url = await write('locked.html', preview(html, shell));
      await openCase(url, shell, options, view => exercise(view, shell, options));
      await rejected(shell + ' previous build digest', preview(src.replace(refs[shell], other[shell]), shell));
    }
  }
  if (software) {
    const html = await fs.readFile(software, 'utf8');
    for (const shell of ['feishu', 'kdocs']) {
      const options = {refs: verifyReleaseShells(html), locked: true, software: true, wasm: 'absent'};
      const url = await write('software.html', preview(html, shell));
      await openCase(url, shell, options, view => exercise(view, shell, options));
    }
  }
  const previous = option('--previous');
  if (previous) {
    const old = await fs.readFile(previous, 'utf8');
    assert(/name="release-sha512" content="[a-f0-9]{128}"/.test(old), 'Expected the original single-digest release');
    await openCase(pathToFileURL(path.resolve(previous)).href, 'full', {}, async view => {
      await view.getByRole('heading', {name: '自动驾驶性能分析', exact: true}).waitFor();
      await view.getByRole('button', {name: '设置', exact: true}).click();
      await view.locator('#profileName').waitFor();
    });
    for (const shell of ['feishu', 'kdocs']) await rejected('frozen single-digest release, ' + shell, preview(old, shell));
  }
  await rejected('full page title', src.replace('<title>', '<title> '));
  await rejected('missing original CSP', src.replace(originalPolicy, ''));
  await rejected('KDocs comment whitespace', kdocs.replace(comment, comment.replace(' -->', '-->')));
  await rejected('KDocs moved comment', kdocs.replace('<meta charset="utf-8">' + comment, comment + '<meta charset="utf-8">'));
  await rejected('Feishu CSP', feishu.replace(markup(policy), markup(policy).replace('base-uri', ' base-uri')));
  await rejected('Feishu guard text', feishu.replace(markup(guard), () => markup(guard).replace('<script>', '<script> ')));
  await rejected('Feishu head style', feishu.replace(markup(style), () => markup(style).replace('<style>', '<style> ')));
  await rejected('Feishu print style', feishu, {printStyle: true});
  await rejected('changed ciphertext in a preview', kdocs.replace(/("ciphertext":")([^"])/, (_, prefix, byte) => prefix + (byte === 'A' ? 'B' : 'A')));
  console.log(engine, browser.version(), 'preview release regression passed');
}

try {
  if (releaseFile || integrityChecks.length !== releaseShells.length) {
    await checkSelectedRelease();
    console.log(engine, browser.version(), 'selected integrity checks passed:', integrityChecks.join(','));
  } else {
    await checkDefaultRelease();
  }
} finally {
  if (server) await new Promise(resolve => server.close(resolve));
  await browser.close();
  await fs.rm(temp, {recursive: true, force: true});
}
