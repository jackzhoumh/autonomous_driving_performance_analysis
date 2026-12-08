import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium, webkit} from 'playwright-core';
import {attachmentGuide, startupErrors, startupSteps, startupWaiting} from '../../../base/i18n/startup.ts';
import {productReleaseFilename, projectDir, releaseFilename} from '../../../build/paths.ts';
import {protectBusiness} from '../../../build/protect-build.mjs';
import {clearContentKey, openSection} from '../../../components/security/auth-crypto.ts';
import {MAX_AGE, matchesCredential, passwordMaterial, payloadCipher, resourceCipher, unhex, unwrapContentKey} from '../../../components/security/format.ts';
import {decode91, readBusiness} from '../../../components/security/release-payload.ts';
import {expand} from '../../../components/security/xz.ts';
import {chooseLanguage} from './choose-option.mjs';
import {useReleaseSelectors} from './direct-entry.mjs';
import {testPassword} from './login.mjs';
import {headingMcap} from '../../../testing/fixtures/travel-fixture.ts';
import {settingsDatabase, tabCacheKey} from '../../common/settings-cache.ts';

useReleaseSelectors(import.meta.url);
const engine = process.argv[2] ?? 'chromium';
assert(['chromium', 'webkit'].includes(engine));
const option = key => process.argv.includes(key) ? process.argv[process.argv.indexOf(key) + 1] : undefined;
const screenshots = option('--screenshots');
if (screenshots) await fs.mkdir(screenshots, {recursive: true});
const release = option('--release');
const diagnosticsRelease = option('--diagnostics-release');
const root = release ? path.resolve(release) : path.join(projectDir, releaseFilename);
const dist = release ? root : path.join(projectDir, 'dist', releaseFilename);
const source = await fs.readFile(root, 'utf8');
if (!release) {
  assert(source === await fs.readFile(dist, 'utf8'), 'Release copies differ');
  const namedRelease = path.join(projectDir, 'dist', productReleaseFilename);
  assert(source === await fs.readFile(namedRelease, 'utf8'), 'Project-named HTML differs from index.html');
}
const hashes = /script-src ((?:'sha512-[^']+' )+)/.exec(source)[1].trim().split(' ');
const releaseDigest = html => /name="release-sha512" content="v3:([0-9a-f]{128}):/.exec(html)[1];
const full = releaseDigest(source);
const url = 'https://startup.test/' + releaseFilename;
const passwords = {page: randomUUID(), settings: randomUUID()};

// Build valid outer documents with the real gate and workspace so inner failures are reachable.
async function fixtures() {
  const [, data, loader] = /<script id="[^"]+" type="application\/json">([^<]+)<\/script><script>([\s\S]+?)<\/script><\/body>/.exec(source);
  const {release, gate, gatePackedBytes, gateBytes} = JSON.parse(data);
  const credential = release.credentials.page;
  const material = await passwordMaterial(credential.passwordless ? '' : await testPassword('page'), credential.salt);
  let key;
  try {
    assert(await matchesCredential('page', credential, material));
    key = await unwrapContentKey(release, material);
    const businessPacked = await openSection(payloadCipher(release.id, unhex(release.iv, 12)), key,
      decode91(release.ciphertext, release.sealedBytes));
    const payload = readBusiness(await expand(businessPacked, release.rawBytes));
    const gatePacked = decode91(gate, gatePackedBytes);
    const gateSource = new TextDecoder().decode(await expand(gatePacked, gateBytes));
    const sections = {gatePacked, gateBytes, businessPacked, rawBytes: release.rawBytes};
    if (release.resources) {
      sections.resources = {};
      for (const [slot,item] of Object.entries(release.resources)) {
        const packed = await openSection(resourceCipher(release.id,slot,unhex(item.iv,12)), key,decode91(item.ciphertext,item.sealedBytes));
        sections.resources[slot] = {rawBytes:item.rawBytes,tools:item.tools,packed};
        if (['plot','diagram','rails'].includes(slot))
          (payload.features ??= {})[slot] = new TextDecoder().decode(await expand(packed,item.rawBytes));
      }
    }
    const pack = async overrides => (await protectBusiness({payload, gate: gateSource, loader, sections,
      passwords: {page: '', settings: ''}, ...overrides})).html;
    const damaged = Uint8Array.from(gatePacked);
    damaged[8] ^= 1;  // XZ stream header CRC32.
    const badGate = await pack({sections: {...sections, gatePacked: damaged}});
    const badLength = await pack({sections: {...sections, rawBytes: sections.rawBytes + 1}});
    const badFormat = await pack({sections: {...sections, rawBytes: 0}});
    const late = await pack({passwords, loader: "window.addEventListener('load',()=>setTimeout(()=>{\n" +
      loader + "\n},0),{once:true});"});
    return {badGate, badLength, badFormat, late};
  } finally {
    clearContentKey(key);
    material.fill(0);
  }
}

// Hold real browser operations. No production entry or digest reference is replaced.
function observe({mode, database}) {
  const trace = {resources: [], hashes: [], calls: 0, wasm: 0, holds: {}, readyAfterLock: false,
    violations: [], clockOffset: 0, appearanceRead: false, detailsShown: false};
  globalThis.startupProbe = trace;
  new MutationObserver(() => {
    const line = document.getElementById('integrityStatus');
    if (line?.getClientRects().length && /^[0-5]\/5\b/.test(line.textContent ?? '')) trace.detailsShown = true;
  }).observe(document, {subtree: true, childList: true, characterData: true});
  if (mode === 'openHelp') document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('startupHelp').open = true;
  }, {once: true});
  const now = Date.now.bind(Date);
  Date.now = () => now() + trace.clockOffset;
  const pauses = new Map();
  function hold(name) {
    if (mode !== 'steps' && !(mode === 'lock' && name === 'workspace')) return;
    if (!pauses.has(name)) pauses.set(name, new Promise(resolve => { trace.holds[name] = resolve; }));
    return pauses.get(name);
  }
  const cryptoApi = Object.getPrototypeOf(crypto.subtle);
  const digest = cryptoApi.digest;
  cryptoApi.digest = async function(algorithm, bytes) {
    if (algorithm !== 'SHA-512' || bytes.byteLength < 100000) return digest.call(this, algorithm, bytes);
    trace.calls++;
    if (mode === 'openHelp') trace.helpOpen = document.getElementById('startupHelp').open;
    await hold('verify');
    if (mode === 'digest') throw new Error('Digest provider unavailable');
    const result = await digest.call(this, algorithm, bytes);
    trace.hashes.push(Array.from(new Uint8Array(result), b => b.toString(16).padStart(2, '0')).join(''));
    return result;
  };
  const instantiate = WebAssembly.instantiate.bind(WebAssembly);
  WebAssembly.instantiate = async (...args) => {
    trace.wasm++;
    await hold('authEntry');
    return instantiate(...args);
  };
  const derive = cryptoApi.deriveBits;
  cryptoApi.deriveBits = async function(algorithm, ...args) {
    if (algorithm.iterations === 220000) {
      await hold('authorize');
      if (mode === 'authorization') throw new Error('Credential provider unavailable');
    }
    return derive.call(this, algorithm, ...args);
  };
  const decrypt = cryptoApi.decrypt;
  cryptoApi.decrypt = async function(algorithm, key, bytes) {
    if (mode === 'resourceRetry' && !trace.retried && algorithm.additionalData &&
        new TextDecoder().decode(algorithm.additionalData).includes('/resource/analysis/')) {
      trace.retried = true;
      throw new Error('Resource retry fixture');
    }
    if (algorithm.name === 'AES-GCM' && bytes.byteLength > 100000) {
      await hold('resources');
      if (mode === 'gcm') throw new DOMException('Authentication tag rejected', 'OperationError');
    }
    return decrypt.call(this, algorithm, key, bytes);
  };
  const append = Element.prototype.append;
  Element.prototype.append = function(...nodes) {
    for (const script of nodes) {
      if (!(script instanceof HTMLScriptElement) || !script.assets?.settingsCache) continue;
      const originalRead = script.assets.loadResource;
      if (originalRead) script.assets.loadResource = function(id,...args) {
        trace.resources.push(id);
        return originalRead(id,...args);
      };
      const cache = script.assets.settingsCache;
      const restore = cache.restore.bind(cache);
      cache.restore = async (...args) => {
        await hold('workspace');
        if (mode === 'workspace') throw new Error('Workspace initialization failed');
        try { return await restore(...args); }
        finally { trace.readyAfterLock = true; }
      };
    }
    return append.apply(this, nodes);
  };
  if (mode === 'digest') {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function(name, ...args) {
      if (name !== database) return open.call(this, name, ...args);
      trace.appearanceRead = true;
      // Leave the request pending. A digest error must surface before preferences return.
      return {};
    };
  }
  document.addEventListener('securitypolicyviolation', e => trace.violations.push(e.effectiveDirective));
}

const browser = await (engine === 'webkit' ? webkit : chromium).launch(engine === 'webkit' ?
    {headless: true} : {headless: true, channel: 'msedge'});
async function run(html, options, action) {
  const ctx = await browser.newContext({offline: true, javaScriptEnabled: options.js !== false,
    viewport: options.narrow ? {width: 390, height: 844} : {width: 1440, height: 1000}});
  try {
    if (options.js !== false) await ctx.addInitScript(observe, {mode: options.mode, database: settingsDatabase});
    if (options.diagnostics !== undefined) await ctx.addInitScript(({key, value}) => {
      sessionStorage.setItem(key, JSON.stringify({appearance: {value: {startupDiagnostics: value}, pending: [], revisions: {}}}));
    }, {key: tabCacheKey, value: options.diagnostics});
    if (!options.file) await ctx.route('**/*', route => route.request().url() === url ?
      route.fulfill({contentType: 'text/html; charset=utf-8', body: html,
        headers: options.policy ? {'Content-Security-Policy': options.policy} : {}}) : route.abort());
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message.slice(0, 160)));
    page.setDefaultTimeout(20000);
    await page.goto(options.file ? pathToFileURL(options.file).href : url, {waitUntil: 'load'});
    try { await action(page); }
    catch (error) {
      console.error('Startup at failure:', await page.locator('[data-startup-error], [role=status]:visible, dialog[open] [role=alert]').allTextContents(), errors);
      throw error;
    }
  } finally { await ctx.close(); }
}
const state = page => page.evaluate(() => globalThis.startupProbe);
const held = (page, name) => page.waitForFunction(key => typeof startupProbe.holds[key] === 'function', name);
const resume = (page, name) => page.evaluate(key => startupProbe.holds[key](), name);
async function ready(page) {
  const button = page.locator('#workspaceHeader').getByRole('button', {name: /^(添加录包|Add recordings)$/});
  await button.waitFor();
  await page.locator('#startupPanel').waitFor({state: 'detached'});
  assert(await button.isEnabled());
  assert.equal(await page.locator('#businessHost').evaluate(el => el.inert), false);
}
async function rejected(html, reason, options = {}) {
  await run(html, options, async page => {
    const error = page.locator('[role=alert][data-startup-error="' + reason + '"]');
    await error.filter({hasText: startupErrors[reason][0]}).waitFor();
    const trace = await state(page);
    const early = ['structure', 'unsupported', 'mismatch', 'digest'].includes(reason);
    if (early) assert.equal(trace.wasm, 0);
    if (!early) assert.equal(trace.hashes.length, 1);
    if (options.policy) {
      assert.deepEqual(trace.hashes, [full]);
      await page.waitForFunction(() => startupProbe.violations.length > 0);
    }
    if (reason === 'digest') assert(trace.appearanceRead);
    if (screenshots && reason === 'authScript') {
      await page.screenshot({path: path.join(screenshots, 'auth-entry-blocked.png'), animations: 'disabled'});
    }
    assert.equal(await page.locator('#accessDialog, #businessHost, #files').count(), 0);
    assert.equal(page.workers().length, 0);
  });
  console.log(engine, 'rejected:', reason);
}

async function checkStages(html, options, details) {
  await run(html, {...options, mode: 'steps'}, async page => {
    for (const name of ['verify', 'authEntry', 'authorize', 'resources', 'workspace']) {
      await held(page, name);
      const line = page.locator('#integrityStatus[data-startup-stage="' + name + '"]');
      await line.filter({hasText: details ? startupSteps[name][0] : startupWaiting[0]}).waitFor();
      if (name === 'workspace') assert(await page.locator('#businessHost').evaluate(el => el.inert));
      await resume(page, name);
    }
    await ready(page);
    await page.evaluate(() => document.dispatchEvent(new Event('DOMContentLoaded')));
    const trace = await state(page);
    assert.equal(trace.calls, 1);
    assert.deepEqual(trace.hashes, [releaseDigest(html)]);
    assert.deepEqual(trace.resources, [], 'empty workspace should not activate analysis or chart modules');
    assert.equal(trace.detailsShown, details, 'startup diagnostic visibility, including during settings recovery');
    console.log(engine, details ? 'detailed startup' : 'quiet startup', 'five real stages resumed; input ready; single full digest');
  });
}

try {
  for (const options of [{js: false, file: root}, {js: false, file: dist, narrow: true},
    {policy: "script-src 'none'", narrow: true}]) {
    await run(source, options, async page => {
      const line = page.getByRole('status').filter({hasText: startupWaiting[0]});
      await line.waitFor();
      assert(!(await line.innerText()).includes(startupSteps.waiting[0]));
      const help = page.locator('#startupHelp');
      const guide = help.locator('p');
      assert(await guide.isHidden());
      await help.locator('summary').press('Enter');
      await guide.waitFor();
      const text = await guide.innerText();
      for (const item of attachmentGuide) assert(text.includes(item));
      if (options.narrow) {
        assert(await page.locator('html').evaluate(el => el.scrollWidth <= window.innerWidth));
        if (screenshots && options.file) {
          await page.screenshot({path: path.join(screenshots, 'static-mobile.png'), animations: 'disabled'});
        }
      }
      assert.equal(await page.locator('[role=alert], #businessHost').count(), 0);
      assert.equal(page.workers().length, 0);
    });
  }
  await checkStages(source, {}, false);
  await checkStages(source, {diagnostics: true}, true);
  await run(source, {mode: 'openHelp'}, async page => {
    await ready(page);
    const trace = await state(page);
    assert(trace.helpOpen);
    assert.deepEqual(trace.hashes, [full]);
    console.log(engine, 'opening the static help before verification preserves the release digest');
  });
  if (diagnosticsRelease) {
    const enabled = await fs.readFile(diagnosticsRelease, 'utf8');
    await checkStages(enabled, {}, true);
    await checkStages(enabled, {diagnostics: false}, false);
  }
  if (engine === 'chromium') await run(source,{file:root,mode:'resourceRetry'},async page=>{
    await ready(page);
    assert.deepEqual((await state(page)).resources,[]);
    const fixture = {name: 'resource-retry.mcap', mimeType: 'application/octet-stream', buffer: await headingMcap()};
    await page.locator('#files').setInputFiles(fixture);
    await page.locator('#error[title="Resource retry fixture"]').waitFor();
    await page.locator('#importStatus').waitFor({state:'hidden'});
    assert(await page.locator('#import').isEnabled());
    await page.locator('#files').setInputFiles(fixture);
    await page.locator('#trajectoryChart[data-plot-state="ready"] [data-mark-kind="line"] path').first().waitFor();
    const modules=(await state(page)).resources;
    assert.equal(modules.filter(id=>id==='analysis').length,2);
    assert(modules.includes('plot'));
    assert(!modules.includes('diagram') && !modules.includes('solverWasm') && !modules.includes('conversion'));
    console.log(engine,'demand-loaded recording and plot, successful retry after first activation failed');
  });
  const changedGuide = source.replace(attachmentGuide[0], attachmentGuide[0] + ' ');
  assert(changedGuide !== source, 'The test must change the signed static attachment guide');
  await rejected(changedGuide, 'mismatch', {mode: 'openHelp'});
  await rejected(source.replace('name="release-sha512"', 'name="invalid-record"'), 'structure');
  await rejected(source, 'digest', {mode: 'digest'});
  await rejected(source, 'authScript', {policy: 'script-src ' + hashes[0] + " 'wasm-unsafe-eval'"});
  await rejected(source, 'authorization', {mode: 'authorization'});
  await rejected(source, 'resources', {mode: 'gcm'});
  await rejected(source, 'workspaceScript', {policy: 'script-src ' + hashes.slice(0, 2).join(' ') + " 'wasm-unsafe-eval'"});
  await rejected(source, 'workspace', {mode: 'workspace'});
  const {late, badGate, badLength, badFormat} = await fixtures();
  await rejected(badGate, 'authResource');
  await rejected(badLength, 'resources');
  await rejected(badFormat, 'releaseData');
  await run(late, {narrow: true}, async page => {
    const prompt = page.locator('#accessDialog[open][data-scope=page]');
    await prompt.locator('#accessPassword').waitFor();
    assert.equal(await prompt.getByRole('status').count(), 0);
    await page.locator('#accessPassword').fill('incorrect password');
    await page.locator('#accessSubmit').click();
    await page.locator('#accessError').filter({hasText: '密码不正确'}).waitFor();
    await page.locator('#accessPassword').fill(passwords.page);
    await page.locator('#accessSubmit').click();
    await ready(page);
  });
  await run(late, {mode: 'lock', narrow: true, diagnostics: true}, async page => {
    const prompt = page.locator('#accessDialog[open][data-scope=page]');
    const status = prompt.getByRole('status');
    await status.filter({hasText: startupSteps.password[0]}).waitFor();
    await chooseLanguage(page, 'en', true);
    await status.filter({hasText: startupSteps.password[1]}).waitFor();
    if (screenshots) {
      await page.locator('#accessPassword').click();
      await page.screenshot({path: path.join(screenshots, 'waiting-password.png'), animations: 'disabled'});
    }
    async function submit(value) {
      await page.locator('#accessPassword').fill(value);
      await page.locator('#accessSubmit').click();
    }
    await submit('incorrect password');
    await prompt.getByRole('alert').filter({hasText: 'Incorrect password'}).waitFor();
    await submit(passwords.page);
    await held(page, 'workspace');
    await status.filter({hasText: startupSteps.workspace[1]}).waitFor();
    await page.evaluate(offset => { startupProbe.clockOffset = offset; window.dispatchEvent(new Event('focus')); }, MAX_AGE + 1000);
    await status.filter({hasText: startupSteps.password[1]}).waitFor();
    await resume(page, 'workspace');
    await page.waitForFunction(() => startupProbe.readyAfterLock);
    assert(await prompt.isVisible());
    assert.equal(await page.locator('[data-startup-error]').count(), 0);
    await page.evaluate(() => { startupProbe.clockOffset = 0; window.dispatchEvent(new Event('focus')); });
    await submit(passwords.page);
    await ready(page);
    await page.locator('#settings').click();
    await page.locator('#accessDialog[open][data-scope=settings]').waitFor();
    await submit(passwords.settings);
    await page.locator('#profileName').waitFor();
    await page.reload();
    await held(page, 'workspace');
    await page.getByRole('status').filter({hasText: startupSteps.workspace[1]}).waitFor();
    assert.equal(await page.locator('#accessDialog[open]').count(), 0);
    await resume(page, 'workspace');
    await ready(page);
    assert.equal((await state(page)).calls, 1);
    console.log(engine, 'late entry, wrong password, lock during mounting, retry and restored grant passed');
  });
  console.log(browser.version(), 'startup feedback passed');
} finally { await browser.close(); }
