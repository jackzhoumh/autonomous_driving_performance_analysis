import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import fs from 'node:fs/promises';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {analysisPython, projectDir} from '../../../build/paths.ts';
import {readBuiltRelease} from '../../../build/release-files.ts';
import {evidenceRecording} from '../../../testing/fixtures/conversion.ts';
import {openProfileFile} from '../../common/profile-file.ts';
import {MAX_AGE} from '../../../components/security/format.ts';
import {readResolutionReport} from './descriptor-recovery.mjs';
import {useReleaseSelectors} from './direct-entry.mjs';
import {unlock} from './login.mjs';
import {chooseLanguage} from './choose-option.mjs';
import {downloadConversionZip} from './conversion-zip.mjs';

useReleaseSelectors(import.meta.url);
const {dependencies} = JSON.parse(await fs.readFile(path.join(projectDir, 'package.json'), 'utf8'));
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'adpa-web-crypto-'));
const privateFixture = path.join(projectDir, 'out', 'local-mascot', `web-crypto-${randomUUID()}.html`);

async function fixtures() {
  const [locked, forced] = process.argv.slice(2);
  if (locked || forced) {
    const {CONTROL_ANALYSIS_PAGE_PASSWORD: page, CONTROL_ANALYSIS_SETTINGS_PASSWORD: settings} = process.env;
    assert(locked && forced && page && settings, 'Supply both protected test files and both test passwords');
    return {locked, forced, page, settings};
  }
  const page = randomUUID(), settings = randomUUID();
  const env = {...process.env, CONTROL_ANALYSIS_PAGE_PASSWORD: page, CONTROL_ANALYSIS_SETTINGS_PASSWORD: settings};
  delete env.CENTURY_ROOT;
  const result = {page, settings};
  for (const [name, flags] of [['locked', ['--with-web-crypto', '--no-mascot']], ['forced', ['--no-web-crypto', '--with-mascot']]]) {
    result[name] = name === 'forced' ? privateFixture : path.join(temp, name + '.html');
    const build = spawnSync(process.execPath, ['--import', 'tsx', 'build/build.mjs', ...flags, '--out', result[name]],
      {cwd: projectDir, env, stdio: 'inherit'});
    assert.equal(build.status, 0);
  }
  return result;
}

// Runs inside the browser realm. A disabled algorithm may only be called by the capability probe.
function observeCrypto(mode) {
  const trace = {secure: isSecureContext, subtle: Boolean(crypto.subtle), uuid: typeof crypto.randomUUID,
    calls: 0, sha256: 0, sha512: 0, passwords: 0, unwraps: 0, accessOpens: 0};
  globalThis.cryptoTrace = trace;
  const open = IDBFactory.prototype.open;
  IDBFactory.prototype.open = function(...args) {
    if (args[0] === 'century-control-access-v1') trace.accessOpens++;
    return open.apply(this, args);
  };
  if (!crypto.subtle) return;
  const proto = Object.getPrototypeOf(crypto.subtle);
  for (const name of ['digest', 'generateKey', 'importKey', 'deriveBits', 'deriveKey', 'sign', 'verify',
    'wrapKey', 'unwrapKey', 'encrypt', 'decrypt']) {
    const original = proto[name];
    proto[name] = function(...args) {
      trace.calls++;
      if (name === 'digest' && args[1].byteLength && args[0] === 'SHA-512') trace.sha512++;
      if (name === 'digest' && args[1].byteLength && args[0] === 'SHA-256') trace.sha256++;
      if (name === 'deriveBits' && args[0].iterations === 220000) trace.passwords++;
      if (name === 'unwrapKey') trace.unwraps++;
      if (mode === 'forced' || (mode === 'partial' && name === 'unwrapKey') ||
          (mode === 'no-digest' && name === 'digest' && args[0] === 'SHA-512')) {
        throw new DOMException('Test capability unavailable', 'NotSupportedError');
      }
      return original.apply(this, args);
    };
  }
}

async function wrongPassword(page, scope, password) {
  await page.locator('#accessDialog[open][data-scope="' + scope + '"]').waitFor();
  await page.locator('#accessPassword').fill(password);
  await page.locator('#accessSubmit').click();
  await page.locator('#accessError').filter({hasText: /密码不正确|Incorrect password/}).waitFor();
}

async function checkConversion(page, mode) {
  const started = page.waitForEvent('worker');
  await page.locator('#openConversion').click();
  const worker = await started;
  await worker.evaluate(observeCrypto, mode);
  const file = evidenceRecording();
  await page.locator('#conversionFiles').setInputFiles({name: file.name, mimeType: 'application/octet-stream',
    buffer: Buffer.from(await file.arrayBuffer())});
  await page.locator('#conversionMode').selectOption('mcap');
  await page.locator('#conversionRun').click();
  await page.locator('#conversionZip').waitFor();
  const report = await readResolutionReport(page);
  assert.equal(report.length, 2);
  const digests = report.map(row => /SHA-256 · ([a-f0-9]{64})/.exec(row.text)[1]);
  const recording = path.join(temp, mode + '.mcap');
  await downloadConversionZip(page, ['evidence.mcap'], {extractTo: recording});
  const verify = spawnSync(analysisPython, [path.join(projectDir, 'analyzer/test/integration/verify-conversion.py'),
    '.', '--channel-evidence', recording], {encoding:'utf8'});
  assert.equal(verify.status, 0, verify.stderr);
  assert.deepEqual(JSON.parse(verify.stdout).map(item => item.evidence.schema_sha256).sort(), [...digests].sort());
  const trace = await worker.evaluate(() => globalThis.cryptoTrace);
  if (mode === 'native') assert(trace.sha256 > 0);
  else assert.equal(trace.calls, 0);
  await page.locator('#conversionClose').click();
  return digests;
}

async function checkMode(browser, mode, url, files, incomingProfile) {
  const native = mode === 'native';
  const viewport = mode === 'http' ? {width: 390, height: 844} : {width: 1440, height: 1000};
  const context = await browser.newContext({viewport});
  const errors = [];
  try {
    await context.addInitScript(observeCrypto, mode);
    const page = await context.newPage();
    page.setDefaultTimeout(45000);
    page.on('pageerror', error => errors.push(error.message));
    context.on('request', request => {
      if (/^https?:/.test(request.url()) && request.url() !== url) errors.push(request.url());
    });
    await page.goto(url);
    await page.locator('#accessHint').waitFor();
    assert.equal((await page.locator('#accessHint').innerText()).includes('刷新'), !native);
    if (mode === 'http') {
      await chooseLanguage(page, 'en', true);
      assert.match(await page.locator('#accessHint').innerText(), /refreshing or reopening/);
    }
    await wrongPassword(page, 'page', files.settings);
    await unlock(page, 'page', files.page);
    if (mode === 'http') await page.locator('#theme').click();
    await page.locator('#settings').click();
    await wrongPassword(page, 'settings', files.page);
    await unlock(page, 'settings', files.settings);
    const pending = page.waitForEvent('download');
    await page.locator('#profileExport').click();
    const profile = await fs.readFile(await (await pending).path(), 'utf8');
    assert.equal((await openProfileFile(profile)).legacy, false);
    await page.locator('#profileFile').setInputFiles({name:'profile.json', mimeType:'application/json',
      buffer:Buffer.from(incomingProfile ?? profile)});
    await page.locator('#profileImportStatus').filter({hasText:/通过|verified/}).waitFor();
    const notices = await page.locator('#thirdPartyLicenses').textContent();
    for (const name of ['@noble/hashes', '@noble/ciphers']) {
      const label = name + ' ' + dependencies[name];
      assert(notices.includes(label), 'Missing release license for ' + label);
    }
    if (mode === 'forced') {
      await page.locator('#settings-tab-mascot').click();
      const resources = process.env.MASCOT_TEST_RESOURCES ||
        path.join(projectDir, 'third_party/live2d-cubism-web-samples/src/Samples/Resources');
      await page.locator('#mascotImportFolderInput').setInputFiles(path.join(resources, 'Mark'));
      await page.locator('#mascotImportedGrid [data-model-origin="imported"]').waitFor();
      assert.equal(await page.locator('#mascotBuiltinGrid [data-model-origin="builtin"]').count(), 0);
      await page.locator('#mascotEnabledSwitch').click();
      await page.locator('#profileApply').click();
      await page.waitForFunction(() => document.querySelector('#mascotStage')?.dataset.mascotState === 'running');
    } else {
      await page.locator('#profileApply').click();
    }
    await page.locator('#settingsDialog').waitFor({state:'hidden'});
    const digests = mode === 'partial' ? [] : await checkConversion(page, mode);
    const trace = await page.evaluate(() => globalThis.cryptoTrace);
    assert.equal(trace.secure, mode !== 'http');
    assert.equal(trace.subtle, mode !== 'http');
    if (mode === 'http') assert.equal(trace.uuid, 'undefined');
    if (native) assert(trace.sha512 > 0 && trace.passwords > 0 && trace.accessOpens > 0);
    if (mode === 'partial') assert(trace.sha512 > 0 && trace.unwraps === 1 && trace.passwords === 0);
    if (mode === 'forced' || mode === 'http') assert.equal(trace.calls, 0);
    if (!native) assert.equal(trace.accessOpens, 0);
    await page.reload();
    if (!native) {
      await page.locator('#accessDialog[open][data-scope="page"]').waitFor();
      await unlock(page, 'page', files.page);
    }
    await page.locator('#settings').click();
    if (!native) {
      await page.locator('#accessDialog[open][data-scope="settings"]').waitFor();
      await unlock(page, 'settings', files.settings);
    }
    await page.locator('#settingsDialog[open]').waitFor();
    await page.evaluate(age => {
      const now = Date.now.bind(Date);
      Date.now = () => now() + age;
      dispatchEvent(new Event('pageshow'));
    }, MAX_AGE);
    await page.locator('#accessDialog[open][data-scope="page"]').waitFor();
    assert.deepEqual(errors, []);
    console.log(mode, JSON.stringify(trace));
    return {digests, profile};
  } finally { await context.close(); }
}

let browser, server;
try {
  const files = await fixtures();
  const {primary: release, source: original} = await readBuiltRelease();
  const damaged = path.join(temp, 'damaged.html');
  const changed = original.replace('<title>', '<title> ');
  assert(changed !== original, 'The integrity fixture must modify the delivered title');
  await fs.writeFile(damaged, changed);
  const routes = new Map([['/locked.html', files.locked], ['/release.html', release], ['/damaged.html', damaged]]);
  server = createServer((request, response) => {
    const file = routes.get(request.url);
    if (!file) { response.writeHead(404).end(); return; }
    response.writeHead(200, {'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store'});
    createReadStream(file).pipe(response);
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const origin = 'http://adpa-crypto.test:' + server.address().port;
  browser = await chromium.launch({channel:'msedge', headless:true,
    env:{...process.env, XDG_CONFIG_HOME:temp, XDG_CACHE_HOME:temp},
    args:['--no-proxy-server', '--host-resolver-rules=MAP adpa-crypto.test 127.0.0.1',
      '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']});
  console.log('Browser', browser.version());
  const native = await checkMode(browser, 'native', pathToFileURL(files.locked).href, files);
  const lan = await checkMode(browser, 'http', origin + '/locked.html', files, native.profile);
  assert.deepEqual(lan.digests, native.digests);
  const forced = await checkMode(browser, 'forced', pathToFileURL(files.forced).href, files, lan.profile);
  assert.deepEqual(forced.digests, native.digests);
  await checkMode(browser, 'partial', pathToFileURL(files.locked).href, files, forced.profile);
  const page = await browser.newPage();
  await page.goto(origin + '/release.html');
  await unlock(page, 'page');
  await page.locator('#settings').click();
  await unlock(page, 'settings');
  await page.goto(origin + '/damaged.html');
  await page.locator('[role="alert"][data-startup-error="mismatch"]').waitFor();
  assert.equal(await page.locator('#businessHost').count(), 0);
  await page.addInitScript(observeCrypto, 'no-digest');
  await page.goto(pathToFileURL(files.locked).href);
  await unlock(page, 'page', files.page);
  const digestFallback = await page.evaluate(() => globalThis.cryptoTrace);
  assert.equal(digestFallback.sha512, 0);
  assert.equal(digestFallback.passwords, 1);
  console.log('Unavailable native SHA-512 used JavaScript integrity verification with native authentication.');
  console.log('Distributed HTTP entry and damaged-file rejection passed. Conversion SHA-256:', native.digests.join(', '));
} finally {
  await browser?.close();
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  await fs.rm(privateFixture, {force: true});
  await fs.rm(temp, {recursive:true, force:true});
}
