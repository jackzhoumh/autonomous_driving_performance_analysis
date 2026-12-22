import { createHash, randomUUID } from 'node:crypto';
import { compressXz } from './release-compression.mjs';
import {sealReleaseShells} from './release-shell.mjs';
import {maskedShellAnchor} from '../components/security/release-shell.ts';
import {attachmentGuide, startupHelp, startupWaiting} from '../base/i18n/startup.ts';
import { mapDom } from './dom-names.mjs';
import { releaseJs } from './release-dom.mjs';
import { encode91, packBusiness, packMascotPanel, packModelPack } from '../components/security/release-payload.ts';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Writable } from 'node:stream';
import { createInterface } from 'node:readline/promises';
import { stdin, stderr } from 'node:process';
import JavaScriptObfuscator from 'javascript-obfuscator';
import { transform } from 'esbuild';
import product from '../base/i18n/product.json' with { type: 'json' };
import { ITERATIONS, base64, emptyPasswordMaterial, hex, makeVerifier, mascotSectionCipher, resourceCipher, matchesCredential, pageWrappingKey, passwordMaterial,
  payloadCipher, randomBytes, utf8 } from '../components/security/format.ts';

export async function readPassword(scope, previous, {defaultPasswordless = false} = {}) {
  const name = `CONTROL_ANALYSIS_${scope.toUpperCase()}_PASSWORD`;
  if (process.env[name] !== undefined) return process.env[name];
  if (!stdin.isTTY) {
    if (previous?.passwordless === true) {
      const material = await emptyPasswordMaterial(scope, previous);
      material.fill(0);
      return '';
    }
    if (!previous && defaultPasswordless) return '';
    throw Error(`Set ${name} explicitly or run the build in an interactive terminal.`);
  }
  const mute = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const prompt = createInterface({ input: stdin, output: mute, terminal: true });
  stderr.write(`${scope === 'page' ? '网页' : '设置'}构建密码（无回显，留空免密） `);
  try { return await prompt.question(''); }
  finally { prompt.close(); stderr.write('\n'); }
}

/** Transform authored code before bundling, leaving public field names and third-party code intact. */
export function obfuscateSources(sourceRoots) {
  const cache = new Map();
  const domMapper = path.join(import.meta.dirname, 'dom-names.mjs');
  const dictionary = path.resolve(import.meta.dirname, '../base/i18n/english.ts');
  const authored = file => file === domMapper || (sourceRoots.some(root => file.startsWith(root + path.sep)) && !file.split(path.sep).includes('prebuilt'));
  const script = /\.(?:tsx?|jsx|[cm]?js)$/;
  return { name: 'obfuscate-analysis', setup(plugin) {
    plugin.onResolve({ filter: /^release-dom-names$/ }, () => ({ path: domMapper }));
    plugin.onLoad({ filter: script, namespace: 'file' }, async args => {
      if (!authored(args.path)) return;
      if (!cache.has(args.path)) cache.set(args.path, (async () => {
        const input = await fs.readFile(args.path, 'utf8');
        const extension = path.extname(args.path).slice(1);
        const { code } = await transform(input, { loader: ['ts', 'tsx', 'jsx'].includes(extension) ? extension : 'js',
          jsx: 'automatic',
          format: args.path.endsWith('.cjs') ? 'cjs' : 'esm', target: 'es2022' });
        const result = JavaScriptObfuscator.obfuscate(releaseJs(code), { target: 'browser-no-eval', advertisement: false, compact: true, simplify: false,
          seed: createHash('sha256').update(code).digest('hex'), ignoreImports: true, renameGlobals: false, renameProperties: false, stringArray: args.path !== dictionary, stringArrayRotate: false,
          stringArrayThreshold: .75, reservedNames: ['^__.*__$'], sourceMap: false });
        return { contents: result.getObfuscatedCode(), loader: 'js', resolveDir: path.dirname(args.path) };
      })());
      return cache.get(args.path);
    });
    plugin.onEnd(result => {
      for (const input of Object.keys(result.metafile?.inputs ?? {})) {
        const file = path.resolve(plugin.initialOptions.absWorkingDir ?? process.cwd(), input);
        if (script.test(file) && authored(file) && !cache.has(file))
          return { errors: [{ text: 'Unprocessed release module: ' + input }] };
      }
    });
  } };
}

async function credential(scope, password, previous) {
  if (typeof password !== 'string') throw Error(`Missing ${scope} password`);
  const mode = password === '' ? { passwordless: true } : {};
  if (previous) {
    const material = await passwordMaterial(password, previous.salt);
    if (await matchesCredential(scope, previous, material)) return { record: { salt: previous.salt, verifier: previous.verifier, ...mode }, material };
    material.fill(0);
  }
  const salt = hex(randomBytes(32));
  const material = await passwordMaterial(password, salt);
  return { record: { salt, verifier: await makeVerifier(scope, material), ...mode }, material };
}

const cspHash = script => `'sha512-${createHash('sha512').update(script).digest('base64')}'`;

export async function compressSections(payload, gate, compress = compressXz, mascot) {
  const empty = new Uint8Array(0);
  const raw = packBusiness({...payload,analysis:'',conversion:'',recordWasm:empty,solverWasm:empty,binaries:undefined,features:undefined});
  const resources = {};
  for (const id of ['analysis','conversion','recordWasm','solverWasm', ...Object.keys(payload.features ?? {})]) {
    const bytes = Buffer.from(payload.features?.[id] ?? payload[id]);
    resources[id] = {rawBytes:bytes.length, packed:await compress(bytes)};
  }
  for (const {id,tools,bytes} of payload.binaries ?? []) {
    resources[id] = {tools, rawBytes:bytes.length, packed:await compress(bytes)};
  }
  const gateText = Buffer.from(gate);
  // Serialize the encodes so peak memory is bounded by one encoder.
  const gatePacked = await compress(gateText);
  const businessPacked = await compress(raw);
  let mascotSections;
  if (mascot) {
    const panelRaw = packMascotPanel({ js: mascot.panelJs, catalogJson: mascot.catalogJson });
    const panelPacked = await compress(panelRaw);
    const runtimeRaw = Buffer.from(mascot.runtimeJs);
    const runtimePacked = await compress(runtimeRaw);
    const models = {};
    for (const id of Object.keys(mascot.models).sort()) {
      const modelRaw = packModelPack(mascot.models[id]);
      const modelPacked = await compress(modelRaw);
      models[id] = { rawBytes: modelRaw.length, packed: modelPacked };
    }
    mascotSections = {
      panelJs: mascot.panelJs,
      runtimeJs: mascot.runtimeJs,
      panel: { rawBytes: panelRaw.length, packed: panelPacked },
      runtime: { rawBytes: runtimeRaw.length, packed: runtimePacked },
      models,
    };
  }
  return { gatePacked, businessPacked, gateBytes: gateText.length, rawBytes: raw.length, resources, mascot: mascotSections };
}

async function sealSection(id, slot, dek, item, cipher = mascotSectionCipher) {
  const iv = randomBytes(12);
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(cipher(id, slot, iv), dek, item.packed));
  return { rawBytes: item.rawBytes, sealedBytes: encrypted.length, iv: hex(iv), ciphertext: encode91(encrypted) };
}

export async function protectBusiness({ payload, gate, loader, passwords, previous, sections, mascot }) {
  sections ??= await compressSections(payload, gate, compressXz, mascot);
  const page = await credential('page', passwords.page, previous?.page);
  try {
    const settings = await credential('settings', passwords.settings, previous?.settings);
    settings.material.fill(0);
    const credentials = { page: page.record, settings: settings.record };
    const id = hex(randomBytes(16)), iv = randomBytes(12);
    const dek = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    const wrapped = await crypto.subtle.wrapKey('raw', dek, await pageWrappingKey(page.material, page.record.salt, 'wrapKey'), 'AES-KW');
    const encrypted = new Uint8Array(await crypto.subtle.encrypt(payloadCipher(id, iv), dek, sections.businessPacked));
    let sealedMascot;
    if (sections.mascot) {
      const models = {};
      for (const [modelId, item] of Object.entries(sections.mascot.models)) {
        models[modelId] = await sealSection(id, 'model:' + modelId, dek, item);
      }
      sealedMascot = {
        ...(Object.keys(models).length ? {} : {importOnly: true}),
        panel: await sealSection(id, 'panel', dek, sections.mascot.panel),
        runtime: await sealSection(id, 'runtime', dek, sections.mascot.runtime),
        models,
      };
    }
    const resources = {};
    for (const [slot, item] of Object.entries(sections.resources ?? {})) {
      resources[slot] = {...await sealSection(id, slot, dek, item, resourceCipher), ...(item.tools && {tools:item.tools})};
    }
    const release = { ...(sections.resources ? {format:3, resources} : {format:2}), iterations: ITERATIONS, id, credentials, iv: hex(iv), rawBytes: sections.rawBytes, sealedBytes: encrypted.length,
      wrappedKey: base64(new Uint8Array(wrapped)), ciphertext: encode91(encrypted),
      ...(sealedMascot ? { mascot: sealedMascot } : {}) };
    const packet = JSON.stringify({ release, gate: encode91(sections.gatePacked), gateBytes: sections.gateBytes, gatePackedBytes: sections.gatePacked.length });
    // Inline script hashes gate all executable stages, including optional lazy mascot bundles.
    const inlineLoader = loader.replaceAll('</script', '<\\/script');
    const scriptHashes = [inlineLoader, gate, payload.js, ...Object.values(payload.features ?? {}),
      ...(sections.mascot ? [sections.mascot.panelJs, sections.mascot.runtimeJs] : [])];
    const csp = `default-src 'none'; script-src ${scriptHashes.map(cspHash).join(' ')} 'unsafe-eval'; worker-src blob:; connect-src blob:; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'`;
    const slot = maskedShellAnchor;
    const waiting = `<div id="${mapDom('startupPanel')}" style="margin:1rem;overflow-wrap:anywhere">` +
      `<p id="${mapDom('integrityStatus')}" role="status" aria-atomic="true" data-startup-stage="waiting">` +
      `${startupWaiting[0]} / <span lang="en">${startupWaiting[1]}</span></p>` +
      `<details id="${mapDom('startupHelp')}"><summary>${startupHelp[0]} / <span lang="en">${startupHelp[1]}</span></summary>` +
      `<p>${attachmentGuide[0]}<br><span lang="en">${attachmentGuide[1]}</span></p></details></div>`;
    const root = `<html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="release-sha512" content="${slot}"><title>${product['zh-CN']}</title></head><body>${waiting}<script id="${mapDom('sealedRelease')}" type="application/json">${packet}</script><script>${inlineLoader}</script></body></html>`;
    return {credentials, html: sealReleaseShells('<!doctype html>' + root)};
  } finally { page.material.fill(0); }
}

/** Stage all outputs before publishing. Each destination is replaced with a complete file. */
export async function publishFiles(files) {
  const run = randomUUID();
  const staged = [], published = [];
  try {
    for (const [destination, contents, mode] of files) {
      await fs.mkdir(path.dirname(destination), { recursive: true });
      const item = { destination, temporary: `${destination}.${run}.tmp`, backup: `${destination}.${run}.bak`, existed: false };
      staged.push(item);
      try { await fs.copyFile(destination, item.backup, fs.constants.COPYFILE_EXCL); item.existed = true; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      await fs.writeFile(item.temporary, contents, { flag: 'wx', mode });
    }
    for (const item of staged) { await fs.rename(item.temporary, item.destination); published.push(item); }
  } catch (error) {
    for (const item of published.reverse()) {
      if (item.existed) await fs.rename(item.backup, item.destination);
      else await fs.rm(item.destination, { force: true });
    }
    throw error;
  } finally {
    await Promise.all(staged.flatMap(item => [item.temporary, item.backup]).map(file => fs.rm(file, { force: true })));
  }
}
