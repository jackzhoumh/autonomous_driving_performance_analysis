import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {build} from 'esbuild';
import {createReleaseCompiler} from './release-assets.mjs';
import {entryFlags, resolveBuildOptions} from './build-config.mjs';
import {host, outputRoot, pythonCommand, root} from '../buildtools/host.mjs';

const releaseEntries = ['integrity', 'auth', 'main', 'analysis', 'conversion', 'logging', 'mascot-panel', 'mascot-runtime', 'plot', 'diagram', 'rails'];
const codecs = {
  zip: {bridge:'components/conversion/native', libraries:['libzip','zlib']},
  record: {bridge:'components/recording/native/cyber', libraries:['protobuf-cpp']},
  proto: {bridge:'components/recording/native/proto', libraries:['protocompile','protobuf-go','go-golang.org--x--sync']},
};
const script = /\.(?:tsx?|jsx?|mjs|cjs)$/;
const sharedInputs = ['build/targets.mjs', 'build/release-assets.mjs', 'build/release-dom.mjs',
  'build/dom-names.mjs', 'build/protect-build.mjs', 'build/web-template.mjs', 'build/template-controls.mjs',
  'build/model-assets.mjs', 'build/build-config.mjs', 'build/mascot-assets.mjs', 'buildtools/host.mjs',
  'buildtools/build-options.mjs',
  'config/build-options.json', 'package.json', 'package-lock.json', 'tsconfig.json'];

async function filesIn(directory, recursive = false) {
  const entries = await fs.readdir(path.join(root, directory), {withFileTypes: true});
  const files = await Promise.all(entries.map(entry => {
    const file = path.posix.join(directory, entry.name);
    if (entry.isFile()) return [file];
    return recursive && entry.isDirectory() ? filesIn(file, true) : [];
  }));
  return files.flat().sort();
}

export async function targets() {
  const map = new Map();
  async function add(id, directory, recursive = false, testOnly = false) {
    const files = await filesIn(directory, recursive);
    const entries = files.filter(file => script.test(file) && !file.endsWith('.d.ts') &&
        (testOnly || !file.endsWith('.test.ts')) && !file.includes('/prebuilt/'));
    const assets = files.filter(file => /\.(?:css|html|json|py)$/.test(file));
    map.set(id, {kind: 'module', directory, entries, assets, files: [...entries, ...assets]});
  }
  await add('base', 'base', true);
  await add('ui', 'ui');
  await add('common', 'analyzer/common', true);
  await add('session', 'analyzer/session');
  for (const name of ['recording', 'conversion', 'contracts', 'security', 'logging', 'mascot']) {
    await add(name, 'components/' + name);
  }
  for (const entry of await fs.readdir(path.join(root, 'components/analysis'), {withFileTypes: true})) {
    if (entry.isDirectory()) await add('analysis/' + entry.name, 'components/analysis/' + entry.name);
  }
  for (const entry of await fs.readdir(path.join(root, 'analyzer/webui/pages'), {withFileTypes: true})) {
    if (entry.isDirectory()) await add('page/' + entry.name, 'analyzer/webui/pages/' + entry.name);
  }
  const sequence = map.get('page/trajectory_sequence');
  const sharedTrajectoryView = 'analyzer/webui/pages/trajectory_preview/panel.ts';
  sequence.entries.push(sharedTrajectoryView);
  sequence.files.push(sharedTrajectoryView);
  sequence.entryBase = 'analyzer/webui/pages';
  for (const area of ['settings', 'conversion', 'timeline', 'logging', 'resources', 'mascot']) {
    await add('webui/' + area, 'analyzer/webui/' + area);
  }
  await add('build', 'build');
  await add('buildtools', 'buildtools');
  await add('tools', 'tools', true);
  await add('testing', 'testing', true, true);
  for (const area of ['browser', 'integration']) await add('test/' + area, 'analyzer/test/' + area, true, true);
  const units = (await Promise.all(['analyzer', 'components', 'base', 'build', 'ui', 'tools'].map(dir =>
    filesIn(dir, true)))).flat().filter(file => file.endsWith('.test.ts')).sort();
  map.set('test/unit', {kind: 'module', directory: '.', entries: units, assets: [], files: units});
  for (const entry of releaseEntries) map.set('entry/' + entry, {kind: 'entry', entry});
  for (const name of ['mpc', 'logging']) map.set('native/' + name, {kind: 'native', name});
  for (const name of Object.keys(codecs)) map.set('native/' + name, {kind:'codec', name});
  const vendors = JSON.parse(await fs.readFile(path.join(root, 'third_party/catalog.json'), 'utf8'));
  for (const lib of vendors.libraries) {
    map.set(lib.id, {kind: 'vendor', library: lib});
    for (const alias of lib.aliases) map.set(alias, {kind: 'vendor', library: lib});
  }
  return map;
}

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, {cwd: root, stdio: 'inherit', ...options});
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(command + ' failed (' + (result.signal ?? result.status) + ')');
}

async function sum(file) {
  return createHash('sha256').update(await fs.readFile(file)).digest('hex');
}
async function hashes(files, directory) {
  return Object.fromEntries(await Promise.all([...new Set(files)].sort().map(async file =>
    [file, await sum(path.resolve(directory, file))])));
}
async function cacheOK(receipt, directory, signature) {
  try {
    if (receipt.signature !== signature) return false;
    for (const [file, digest] of Object.entries(receipt.inputs)) if (await sum(path.resolve(root, file)) !== digest) return false;
    for (const [file, digest] of Object.entries(receipt.outputs)) if (await sum(path.join(directory, file)) !== digest) return false;
    return true;
  } catch { return false; }
}

async function compileModule(target, stage) {
  const files = new Set(target.files);
  if (target.entries.length) {
    const result = await build({
      absWorkingDir: root, entryPoints: target.entries, outbase: target.entryBase || target.directory, outdir: path.join(stage, 'js'),
      format: 'esm', platform: 'node', target: 'node22', bundle: true, packages: 'external',
      plugins: [{name: 'compiled-descriptors', setup(plugin) {
        plugin.onResolve({filter: /\/century-planning-roots$/}, () => ({path: path.join(root,
          'third_party/cyber-record/src/cyber_record/century_planning_roots.pb')}));
      }}], loader: {'.wasm': 'binary', '.pb': 'binary'}, outExtension: {'.js': '.mjs'}, metafile: true, logLevel: 'silent',
      external: ['release-dom-names', 'recording-worker-entry', 'live2d-cubism-runtime'],
    });
    for (const file of Object.keys(result.metafile.inputs).filter(name => !name.startsWith('(disabled):'))) files.add(file.replace(/ with \{[^}]*\}$/, ''));
    const typescript = target.entries.filter(file => /\.tsx?$/.test(file));
    if (typescript.length) {
      const config = path.join(stage, 'typecheck.json');
      await fs.writeFile(config, JSON.stringify({extends: path.join(root, 'tsconfig.json'), include: [],
        files: [...typescript, 'base/vendor.d.ts', 'base/browser.d.ts'].map(file => path.resolve(root, file))}));
      const checked = spawnSync(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'),
        '--project', config, '--noEmit', '--listFiles'], {cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024});
      if (checked.error || checked.status !== 0) {
        throw checked.error || Error(checked.stdout.split('\n').filter(line => /error TS\d+/.test(line)).join('\n') || checked.stderr);
      }
      for (const item of checked.stdout.split(/\r?\n/)) {
        if (path.isAbsolute(item)) files.add(path.relative(root, item).split(path.sep).join('/'));
      }
      await fs.unlink(config);
    }
  }
  for (const file of target.assets) {
    const destination = path.join(stage, 'resources', path.relative(target.directory, file));
    await fs.mkdir(path.dirname(destination), {recursive: true});
    await fs.copyFile(path.join(root, file), destination);
    if (file.endsWith('.py')) run(pythonCommand, ['-m', 'compileall', '-q', '--invalidation-mode', 'checked-hash', '-d', path.dirname(file), destination]);
  }
  return files;
}

async function compileEntry(target, stage, buildOptions) {
  const compiler = createReleaseCompiler(buildOptions);
  const result = await compiler.entries[target.entry]();
  await fs.writeFile(path.join(stage, 'entry.js'), result.outputFiles[0].contents);
  if (compiler.binaries.size) {
    const directory = path.join(stage,'wasm');
    await fs.mkdir(directory);
    for (const {id,bytes} of compiler.binaries.values()) await fs.writeFile(path.join(directory,id+'.wasm'),bytes);
  }
  const inputs = Object.keys(result.metafile.inputs).filter(file => !file.startsWith('<') && !file.startsWith('(disabled):') && !file.startsWith('gate-react:') && !file.startsWith('live2d-cubism:')).map(file => file.replace(/ with \{[^}]*\}$/, ''));
  if (target.entry === 'auth') inputs.push('analyzer/webui/resources/prompt.css', 'analyzer/webui/resources/prompt.html');
  if (target.entry === 'integrity') inputs.push('build/fixtures/feishu-shell.json.gz', 'build/release-shell.mjs',
    'build/xz-decoder.mjs', 'third_party/xz-decompress/prebuilt/source.json');
  if (target.entry === 'mascot-runtime') inputs.push('third_party/live2d-cubism-core/src/live2dcubismcore.min.js');
  return inputs;
}

export async function compileTarget(id, target, argv = []) {
  if (target.kind === 'vendor') {
    run(pythonCommand, ['-B', path.join(root, 'tools/vendor/build-library.py'), target.library.path, outputRoot]);
    return;
  }
  const directory = path.join(outputRoot, 'targets', ...id.split('/'));
  await fs.mkdir(directory, {recursive: true});
  const pointer = path.join(directory, 'current.json');
  const names = await Promise.all(['analyzer','base','components','ui','build','testing','tools'].map(folder => filesIn(folder, true)));
  const resolution = createHash('sha256').update(JSON.stringify(names.flat().filter(file => !file.includes('__pycache__')))).digest('hex');
  const options = target.kind === 'entry' ? await resolveBuildOptions(argv) : undefined;
  const signature = JSON.stringify([id, target.files, resolution, host, process.version,
    ...(options ? [options.includeMascot, options.useWebCrypto] : []),
    ...(target.entry === 'integrity' ? [options.integrityChecks, options.startupDiagnostics] : []),
    target.entry === 'main' ? new Date().toISOString().slice(0, 10) : null]);
  let previous;
  try { previous = JSON.parse(await fs.readFile(pointer, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (['entry', 'module'].includes(target.kind) && previous &&
      await cacheOK(previous, path.join(directory, previous.directory), signature)) {
    console.log(id + ' verified ' + previous.directory);
    return;
  }
  const stage = await fs.mkdtemp(path.join(directory, '.build-'));
  try {
    let inputs;
    if (target.kind === 'codec') {
      const {bridge,libraries} = codecs[target.name];
      const command = 'build/build-native-codec.mjs';
      run(process.execPath, [command,target.name], {env:{...process.env,ANALYSIS_NATIVE_OUT:stage}});
      inputs = [command,...await filesIn(bridge,true)];
      for (const library of libraries) {
        const dir = 'third_party/'+library;
        inputs.push(dir+'/source.json', ...await filesIn(dir+'/src',true));
      }
    } else if (target.kind === 'native') {
      const logging = target.name === 'logging';
      const command = logging ? 'build/build-logging.mjs' : 'build/build-solver.mjs';
      const native = logging ? 'components/logging/native' : 'components/analysis/mpc/native';
      run(process.execPath, ['--import', 'tsx', command], {env: {...process.env, ANALYSIS_NATIVE_OUT: stage}});
      const library = logging ? 'third_party/glog' : 'third_party/qpoases';
      inputs = [command, library+'/build.json', ...await filesIn(native, true),
        ...await filesIn(library+'/src', true)];
    } else if (target.kind === 'entry') inputs = await compileEntry(target, stage, options);
    else inputs = await compileModule(target, stage);
    const files = await filesIn(path.relative(root, stage), true);
    const names = files.map(file => path.relative(stage, path.resolve(root, file)));
    const receipt = {id, host, signature, inputs: await hashes([...sharedInputs, ...inputs], root),
      outputs: await hashes(names, stage)};
    const key = createHash('sha256').update(JSON.stringify(receipt)).digest('hex');
    const destination = path.join(directory, key);
    try { await fs.rename(stage, destination); }
    catch (error) {
      if (!['ENOTEMPTY', 'EEXIST'].includes(error.code) || !await cacheOK(receipt, destination, signature)) throw error;
    }
    const temp = path.join(directory, path.basename(stage) + '.json');
    await fs.writeFile(temp, JSON.stringify({...receipt, directory: key}, null, 2) + '\n');
    await fs.rename(temp, pointer);
    console.log(id + ' built ' + key);
  } finally { await fs.rm(stage, {recursive: true, force: true}); }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const registry = await targets();
  const [id, ...rest] = process.argv.slice(2);
  if ((!registry.has(id) && id !== '--list') || (rest.length && registry.get(id)?.kind !== 'entry')) {
    throw Error('Use --list or specify one listed target with applicable entry flags');
  }
  parseArgs({args: rest, options: entryFlags});
  if (id === '--list') console.log([...registry.keys()].sort().join('\n'));
  else await compileTarget(id, registry.get(id), rest);
}
