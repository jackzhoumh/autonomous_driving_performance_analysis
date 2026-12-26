import {renderTemplateControls} from './template-controls.mjs';
import {modelRegistryPlugin, publicModels} from './model-assets.mjs';
import {normalizeIntegrityChecks, resolveBuildOptions} from './build-config.mjs';
import {live2dCubismPlugin} from './mascot-assets.mjs';
import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import { build, transform } from 'esbuild';
import { projectDir as here } from './paths.ts';
import { obfuscateSources } from './protect-build.mjs';
import {readWebStyle, readWebTemplate} from './web-template.mjs';
import {verifyDecoder} from './xz-decoder.mjs';
import {releaseShells} from '../components/security/release-shell.ts';
import { releaseMarkup, releaseCss } from './release-dom.mjs';
import product from '../base/i18n/product.json' with { type: 'json' };

// User-supplied relinks stay outside the signed-off stock compiler inputs.
const localSolver = process.env.ANALYSIS_RELINKED_SOLVER;
const solverDir = path.resolve(localSolver || path.join(here, 'components/analysis/mpc/prebuilt'));
const escape = value => value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');

export function shippedDirectories(bundles) {
  const directories = new Set(['node_modules/@foxglove/wasm-zstd']);
  for (const bundle of bundles) {
    for (const output of Object.values(bundle.metafile.outputs)) {
      for (const [input, usage] of Object.entries(output.inputs)) {
        const dir = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input)?.[1];
        if (dir && usage.bytesInOutput) directories.add(dir);
      }
    }
  }
  return [...directories].sort();
}

async function runtimeNotices(bundles, includeMascot = false) {
  const sections = [];
  const archived = JSON.parse(await fs.readFile(path.join(here, 'third_party/manifest.json'), 'utf8'));
  const seen = new Set();
  function section(name, heading, content) {
    // The inner span preserves licenses that start with a newline across HTML parsing.
    sections.push('<section><h3 data-jump="' + escape(name).replaceAll('"', '&quot;') + '">' + escape(heading) +
      '</h3><pre><span>' + escape(content) + '</span></pre></section>');
  }
  for (const [name, file] of [
    ['Project · Apache-2.0', 'LICENSE'], ['Third-party notices & relinking', 'THIRD_PARTY_NOTICES.md'],
    ['GPL-3.0', 'LICENSES/GPL-3.0.txt'], ['LGPL-2.1', 'LICENSES/LGPL-2.1.txt'],
    ['LGPL-3.0', 'LICENSES/LGPL-3.0.txt'],
  ]) section(name, name, await fs.readFile(path.join(here, file), 'utf8'));
  for (const relative of shippedDirectories(bundles)) {
    const dir = path.join(here, relative);
    const pkg = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
    const label = pkg.name + ' ' + pkg.version;
    if (seen.has(label)) continue;
    seen.add(label);
    const files = (await fs.readdir(dir, {withFileTypes:true}))
      .filter(f => f.isFile() && /^(?:licen[cs]e|copying|notice)(?:$|[.-])/i.test(f.name))
      .map(f => f.name).sort();
    const texts = await Promise.all(files.map(f => fs.readFile(path.join(dir, f), 'utf8')));
    if (['lz4js', 'xz-decompress'].includes(pkg.name))
      texts.push(await fs.readFile(path.join(here, 'third_party/notices', pkg.name + '.txt'), 'utf8'));
    if (!texts.length) {
      const record = archived.npm.find(item => item.name === pkg.name && item.version === pkg.version);
      if (!record) throw Error('Missing offline license record for ' + label);
      texts.push(await fs.readFile(path.join(here, 'third_party', record.sourceDirectory, '../LICENSE'), 'utf8'));
    }
    section(label, label + ' · ' + (pkg.license ?? 'See original notice'), texts.join('\n\n'));
  }
  for (const [name, heading] of [['Zstandard', 'Zstandard 1.6.0'],
    ['cyber_record', 'cyber_record · Copyright 2022 daohu527 · conversion and schema compatibility adapted to TypeScript'],
    ['glog', 'Google glog 0.7.1 · BSD-3-Clause'], ['qpOASES', 'qpOASES'], ['ACADO', 'ACADO generated code notice'],
    ['acados','acados 0.6.2'], ['BLASFEO','BLASFEO · 0a3df868'], ['HPIPM','HPIPM · 802bbac2'],
    ['libzip','libzip 1.12.1'], ['zlib','zlib 1.4'], ['protobuf-cpp','Protobuf C++ 7.37.1'],
    ['abseil-cpp','Abseil 20260817.0'], ['utf8-range','utf8_range · Protobuf v37.1'],
    ['Go','Go 1.27.5'], ['protocompile','protocompile v0.14.1'], ['protobuf-go','protobuf-go v1.36.12'],
    ['go-x-sync','golang.org/x/sync v0.25.0'], ['ACADO-Toolkit','ACADO Toolkit 1.2.2beta'],
    ...(includeMascot ? [['live2d-cubism', 'Live2D Cubism SDK for Web · Framework 5-r.6 / Core 06.00.0001']] : [])]) {
    section(name, heading, await fs.readFile(path.join(here, 'third_party/notices', name + '.txt'), 'utf8'));
  }
  return {html:sections.join('<hr>'), npm:[...seen].map(label=>label.replace(/ ([^ ]+)$/, '@$1')).sort()};
}

export function createReleaseCompiler(options = {}) {
  const includeMascot = options.includeMascot ?? false;
  const checks = normalizeIntegrityChecks(options.integrityChecks === undefined ? releaseShells : options.integrityChecks);
  const binaries = new Map();
  const binaryModule = path.join(here,'base/worker-binaries.ts');
  const binarySections = tool => ({name:'worker-binary-sections',setup(plugin) {
    plugin.onLoad({filter:/\.wasm$/},async args=>{
      const bytes = await fs.readFile(args.path);
      const id = createHash('sha256').update(bytes).digest('hex');
      const item = binaries.get(id) ?? {id,bytes,tools:[]};
      if (!item.tools.includes(tool)) item.tools.push(tool);
      binaries.set(id,item);
      return {contents:'module.exports = '+JSON.stringify(id)+';',
        loader:'js',resolveDir:here};
    });
  }});
  const runtimeKeys = {react: 'react', 'react-dom': 'dom', 'react-dom/client': 'client', 'react/jsx-runtime': 'jsx'};
  const sharedReact = {name: 'gate-react-runtime', setup(plugin) {
    plugin.onResolve({filter: /^(?:react|react-dom|react-dom\/client|react\/jsx-runtime)$/},
      args => ({path: runtimeKeys[args.path], namespace: 'gate-react'}));
    plugin.onLoad({filter: /.*/, namespace: 'gate-react'}, args =>
      ({contents: 'module.exports = __gateReactRuntime.' + args.path}));
  }};
  // Dexie 4.4.7 uses a SHA-512 call only to discover the Promise prototype.
  // Select its built-in Promise.resolve branch in our browser bundles, including partial Web Crypto hosts.
  const dexiePromise = {name: 'dexie-promise', setup(plugin) {
    plugin.onLoad({filter: /[/\\]dexie[/\\]dist[/\\](?:modern[/\\])?dexie\.m?js$/}, async ({path: file}) => {
      const {code} = await transform(await fs.readFile(file, 'utf8'), {define: {'crypto.subtle': 'undefined'}});
      return {contents: code, loader: 'js', resolveDir: path.dirname(file)};
    });
  }};
  const common = { bundle: true, write: false, metafile: true, absWorkingDir: here, platform: 'browser', target: ['chrome110','edge110'], format:'iife', minify: true, legalComments:'inline', plugins: [dexiePromise, obfuscateSources(['analyzer','components','base','ui'].map(dir => path.join(here,dir)))], inject:[path.join(here,'base/shims.ts')], loader:{ '.wasm':'binary' }, external:['node:*'], alias: { '@mcap/support': path.join(here,'node_modules/@mcap/support/dist/esm/protobufDescriptors.js') } };
  // Resolve this entry only in the browser Worker. Node tools use the package's Node decoder.
  const offlineZstd = { name: 'embedded-zstd', setup(build) {
    build.onResolve({ filter: /^@foxglove\/wasm-zstd$/ }, () => ({
      path: path.join(here, 'components/recording/zstd-browser.ts'),
    }));
    if (localSolver) build.onResolve({filter:/\/acado\.mjs$/}, args =>
      path.resolve(path.dirname(args.importer), args.path) === path.join(here, 'components/analysis/mpc/prebuilt/acado.mjs')
        ? {path: path.join(solverDir, 'acado.mjs')} : undefined);
    build.onResolve({filter:/\/acado\.wasm$/},args=>
      path.resolve(path.dirname(args.importer),args.path)===path.join(here,'components/analysis/mpc/prebuilt/acado.wasm') ?
        {path:binaryModule} : undefined);
    build.onResolve({ filter: /\/wasm-zstd\.wasm$/ }, () => ({ path: path.join(here, 'components/recording/zstd-wasm.cjs') }));
    build.onResolve({ filter: /^\.\/century-planning-roots$/ }, () => ({
      path: path.join(here, 'third_party/cyber-record/src/cyber_record/century_planning_roots.pb'),
    }));
  } };
  const compile = settings => build({...common, ...settings,
    define: {...settings.define, __USE_WEB_CRYPTO__: String(options.useWebCrypto ?? true)},
  });
  const buildWorker = entry => compile({ loader: { ...common.loader, '.pb': 'binary' }, plugins: [modelRegistryPlugin(), ...common.plugins, offlineZstd,binarySections(entry)], external: [...common.external, 'fs', 'path', 'module'],
    entryPoints:[path.join(here,'analyzer/workers/worker-bootstrap.ts')], alias: { ...common.alias, '@duckdb/duckdb-wasm/blocking':path.join(here,'node_modules/@duckdb/duckdb-wasm/dist/duckdb-browser-blocking.mjs'), 'recording-worker-entry': path.join(here,'analyzer/workers',entry,'worker.ts') },
    define: { __OFFLINE_PRODUCT__: 'true', 'import.meta.url': '"file:///adpa/worker.mjs"' } });
  const styles = async source => (await transform(releaseCss(source), {loader:'css', minify:true, target:['chrome110','edge110']})).code;
  const buildGate = async () => compile({ inject: [], entryPoints: [path.join(here, 'analyzer/app/gate.ts')], define: {
    __ACCESS_FORM__: JSON.stringify(releaseMarkup(await fs.readFile(path.join(here,'analyzer/webui/resources/prompt.html'),'utf8'))),
    __ACCESS_STYLE__: JSON.stringify(await styles(await fs.readFile(path.join(here,'analyzer/webui/resources/prompt.css'),'utf8'))),
  } });
  async function buildLoader(decoderSource, needsBuffer = false) {
    await verifyDecoder();
    const plugins = [...common.plugins];
    if (decoderSource) plugins.unshift({ name:'benchmark-decoder', setup(plugin) {
      plugin.onResolve({ filter: /\/security\/xz$/ }, () => ({ path:'decoder', namespace:'benchmark' }));
      plugin.onLoad({ filter: /.*/, namespace:'benchmark' }, () => ({ contents:decoderSource, resolveDir:here }));
    } });
    return compile({ plugins, inject:needsBuffer ? common.inject : [],
      define: {
        __INTEGRITY_FULL__: String(checks.includes('full')),
        __INTEGRITY_FEISHU__: String(checks.includes('feishu')),
        __INTEGRITY_KDOCS__: String(checks.includes('kdocs')),
        __STARTUP_DIAGNOSTICS_DEFAULT__: String(options.startupDiagnostics ?? false),
      },
      entryPoints:[path.join(here,'analyzer/app/integrity.ts')] });
  }
  const feature = entry => compile({plugins:[...common.plugins, sharedReact],entryPoints:[entry], globalName:'offlineFeature',
    banner:{js:'{const __gateReactRuntime=document.currentScript.reactRuntime;'},
    footer:{js:'document.currentScript.registerFeature(offlineFeature);}'}
  });
  const entries = {
    plot: () => feature('ui/plot-surface.ts'),
    rails: () => feature('analyzer/webui/timeline/rails.ts'),
    diagram: () => feature('node_modules/@mermaid-js/diagram-state/dist/language.js'),
    integrity: () => buildLoader(),
    auth: buildGate,
    main: async () => compile({plugins: [...common.plugins, sharedReact],
      // A page grant can expire while the workspace restores its settings. Its next
      // authorized start needs a fresh lexical scope for the same inline entry.
      banner: {js: '{const __gateReactRuntime=document.currentScript.reactRuntime;'},
      footer: {js: '}'},
      entryPoints: ['analyzer/app/workspace-entry.ts'],
      define: {__REGISTERED_MODELS__: JSON.stringify(await publicModels()),
        __MASCOT_BUNDLED__: JSON.stringify(includeMascot),
        __BUILD_INFO__: JSON.stringify('v1.0 · ' + new Date().toISOString().slice(0, 10))}}),
    analysis: () => buildWorker('analysis'),
    conversion: () => buildWorker('conversion'),
    logging: () => compile({entryPoints: ['analyzer/workers/logging/worker.ts'],
      define: {'import.meta.url': '"file:///adpa/worker.mjs"'}}),
    'mascot-panel': () => compile({plugins: [...common.plugins, sharedReact],
      banner: {js: '{const __gateReactRuntime=document.currentScript.reactRuntime;'},
      footer: {js: '}'},
      entryPoints: ['analyzer/webui/mascot/panel-entry.ts'],
      define: {__MASCOT_BUNDLED__: 'true'}}),
    'mascot-runtime': () => compile({plugins: [...common.plugins, live2dCubismPlugin()],
      external: [...common.external, 'fs', 'path'],
      entryPoints: ['analyzer/webui/mascot/runtime-entry.ts'],
      define: {__MASCOT_BUNDLED__: 'true'}}),
  };
  return {entries, styles, buildLoader, binaries};
}

export async function prepareRelease(options) {
  const defaults = options?.includeMascot === undefined || options?.useWebCrypto === undefined ||
    options?.integrityChecks === undefined || options?.startupDiagnostics === undefined
    ? await resolveBuildOptions() : options;
  const includeMascot = options?.includeMascot ?? defaults.includeMascot;
  const useWebCrypto = options?.useWebCrypto ?? defaults.useWebCrypto;
  const integrityChecks = options?.integrityChecks === undefined ? defaults.integrityChecks : options.integrityChecks;
  const startupDiagnostics = options?.startupDiagnostics ?? defaults.startupDiagnostics;
  const {entries, styles, buildLoader, binaries} = createReleaseCompiler({includeMascot, useWebCrypto, integrityChecks, startupDiagnostics});
  const [loader, gate, main, worker, converter, logger, mascotPanel, mascotRuntime] = await Promise.all([
    entries.integrity(), entries.auth(), entries.main(), entries.analysis(), entries.conversion(), entries.logging(),
    includeMascot ? entries['mascot-panel']() : Promise.resolve(undefined),
    includeMascot ? entries['mascot-runtime']() : Promise.resolve(undefined),
  ]);
  const [plot, diagram, rails] = await Promise.all([entries.plot(),entries.diagram(),entries.rails()]);
  const [template, css, recordWasm, solverWasm, glogWasm] = await Promise.all([
    readWebTemplate({includeMascot}),
    readWebStyle(),
    fs.readFile(path.join(here, 'node_modules/@foxglove/wasm-zstd/dist/wasm-zstd.wasm')),
    fs.readFile(path.join(solverDir, 'acado.wasm')),
    fs.readFile(path.join(here, 'components/logging/prebuilt/glog.wasm')),
  ]);
  const markup = template.replaceAll('__PRODUCT_NAME__', () => escape(product['zh-CN']));
  const body = /<body>([\s\S]+?)<script>__SCRIPT__<\/script>\s*<\/body>/.exec(markup)?.[1];
  if (!body) throw Error('Missing application template body');
  const allBundles = [loader, gate, main, worker, converter, logger, plot, diagram, rails, ...(includeMascot ? [mascotPanel, mascotRuntime] : [])];
  const notices = await runtimeNotices(allBundles, includeMascot);
  const presentation = renderTemplateControls(releaseMarkup(body.replace('__THIRD_PARTY_LICENSES__', () => notices.html)));
  const publicStyles = await transform(presentation.css,{loader:'css',minify:true,target:['chrome110','edge110']});
  const loaderFor = async (...args) => (await buildLoader(...args)).outputFiles[0].text;
  const mascot = includeMascot ? {
    panelJs: mascotPanel.outputFiles[0].text,
    catalogJson: '[]',
    runtimeJs: mascotRuntime.outputFiles[0].text,
    models: {},
  } : undefined;
  return { includeMascot, shippedNpm:notices.npm, gate:gate.outputFiles[0].text, loader:loader.outputFiles[0].text, loaderFor, mascot, payload: {
    features:{plot:plot.outputFiles[0].text,diagram:diagram.outputFiles[0].text,rails:rails.outputFiles[0].text},
    body:presentation.html, css:(await styles(css))+'\n'+publicStyles.code,
    js:main.outputFiles[0].text, analysis:worker.outputFiles[0].text, conversion:converter.outputFiles[0].text, recordWasm, solverWasm,
    logging:logger.outputFiles[0].text, glogWasm,
    binaries:[...binaries.values()].sort((a,b)=>a.id.localeCompare(b.id)).map(b=>({...b,tools:b.tools.sort()})),
  } };
}
