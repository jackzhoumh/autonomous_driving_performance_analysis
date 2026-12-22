import {spawnSync} from 'node:child_process';
import {readBuildConfig, resolveMascot} from './build-options.mjs';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {host, outputRoot, pythonCommand, root} from './host.mjs';
import {configuredWasmCompiler, verifyWasmCompiler, wasmOverrides, wasmToolchain} from './wasm-compiler.mjs';

const [command, ...args] = process.argv.slice(2);
const cache = path.join(root, 'out/vendor-cache');
const npmOptions = process.env.npm_execpath ? ['--node', process.execPath, '--npm', process.env.npm_execpath] : [];
const json = async file => JSON.parse(await fs.readFile(path.join(root, file), 'utf8'));
const exists = file => fs.access(file).then(() => true, () => false);

function run(executable, parameters, env = process.env) {
  const result = spawnSync(executable, parameters, {cwd: root, env, stdio: 'inherit'});
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(`${executable} ${parameters[0]} exited with ${result.signal ?? result.status}`);
}

function node(script, parameters = [], env = process.env, typed = true) {
  run(process.execPath, [...(typed ? ['--import', 'tsx'] : []), script, ...parameters], env);
}

function prepare(profile, ...options) {
  run(pythonCommand, ['-B', 'tools/vendor/build-inputs.py', '--host', host, profile, ...options]);
}

async function compiler() {
  if (wasmOverrides().length) return {...process.env, ANALYSIS_EMCC: configuredWasmCompiler()};
  const {version, platforms} = wasmToolchain;
  const record = platforms[host];
  if (!record) throw Error(`Missing locked Emscripten SDK for ${host}`);
  prepare('sdk', version);
  const directory = path.join(cache, 'sdk', host, version, record.sha256);
  const emscripten = path.join(directory, 'emscripten');
  const config = path.join(cache, 'compiler-config', `${host}-${version}.cfg`);
  const temporary = config + '.' + randomUUID() + '.tmp';
  await fs.mkdir(path.dirname(config), {recursive: true});
  try {
    await fs.writeFile(temporary, [
      `LLVM_ROOT = ${JSON.stringify(path.join(directory, 'bin'))}`,
      `BINARYEN_ROOT = ${JSON.stringify(directory)}`,
      `EMSCRIPTEN_ROOT = ${JSON.stringify(emscripten)}`,
      `NODE_JS = ${JSON.stringify([process.execPath])}`,
      '',
    ].join('\n'));
    await fs.rename(temporary, config);
  } finally {
    await fs.rm(temporary, {force: true});
  }
  const emcc = path.join(emscripten, process.platform === 'win32' ? 'emcc.bat' : 'emcc');
  const env = {...process.env, ANALYSIS_EMCC: emcc, EM_CONFIG: config};
  verifyWasmCompiler(emcc, env);
  return env;
}

async function goCompiler() {
  if (process.env.ANALYSIS_GO) return process.env;
  prepare('seeds', 'go');
  const record = (await json('buildtools/seeds.json')).platforms[host].go;
  const go = path.join(cache, 'go', host, record.sha256, 'go', 'bin', process.platform === 'win32' ? 'go.exe' : 'go');
  return {...process.env, ANALYSIS_GO: go};
}

async function nativeEnvironment(name) {
  prepare('native', name);
  return name === 'proto' ? goCompiler() : compiler();
}

function nativeCommand(name, parameters, env) {
  if (name === 'logging' || name === 'solver') {
    node(`build/build-${name}.mjs`, parameters, env, name === 'solver');
  } else {
    node('build/build-native-codec.mjs', [name, ...parameters], env, false);
  }
}

async function publish(input, output) {
  await fs.mkdir(path.dirname(output), {recursive: true});
  const temporary = output + '.' + randomUUID() + '.tmp';
  try {
    await fs.copyFile(input, temporary);
    await fs.rename(temporary, output);
  } finally {
    await fs.rm(temporary, {force: true});
  }
}

async function rebuildReleaseInputs() {
  const payloads = await json('buildtools/prebuilt-inputs.json');
  const native = new Map([
    ['logging', ['components/logging/prebuilt', ['glog.mjs', 'glog.wasm']]],
    ['solver', ['components/analysis/mpc/prebuilt', ['acado.mjs', 'acado.wasm']]],
    ['zip', ['components/conversion/prebuilt', ['conversion_zip.mjs', 'conversion_zip.wasm']]],
    ['record', ['components/recording/prebuilt', ['record_codec.mjs', 'record_codec.wasm']]],
    ['proto', ['components/recording/prebuilt', ['wasm_exec.js', 'protocompile.wasm']]],
  ]);
  await fs.mkdir(cache, {recursive: true});
  const temporary = await fs.mkdtemp(path.join(cache, 'native-'));
  const ready = [];
  try {
    for (const [name, [destination, files]] of native) {
      if ((await Promise.all(files.map(file => exists(path.join(root, destination, file))))).every(Boolean)) continue;
      const out = path.join(temporary, name);
      nativeCommand(name, [], {...await nativeEnvironment(name), ANALYSIS_NATIVE_OUT: out});
      for (const file of files) ready.push([path.join(out, file), path.join(root, destination, file)]);
    }
    const decoder = 'third_party/xz-decompress/prebuilt/decoder.generated.js';
    if (!(await exists(path.join(root, decoder)))) {
      const env = await compiler();
      const binaryen = verifyWasmCompiler(env.ANALYSIS_EMCC, env);
      const output = path.join(temporary, 'decoder.generated.js');
      node('build/xz-decoder.mjs', [binaryen, output], env, false);
      ready.push([output, path.join(root, decoder)]);
    }
    const modelRoot = 'components/analysis/mpc/prebuilt/models';
    for (const model of ['century-4ws', 'double-integrator']) {
      const prefix = `${modelRoot}/${model}/`;
      const files = Object.keys(payloads).filter(file => file.startsWith(prefix));
      if ((await Promise.all(files.map(file => exists(path.join(root, file))))).every(Boolean)) continue;
      prepare('model');
      const output = path.join(outputRoot, 'models', model);
      const backend = model === 'century-4ws' ? 'acados' : 'both';
      node('build/model.mjs', ['--manifest', `components/analysis/mpc/models/${model}/model.json`,
        '--backend', backend, '--output', output], await compiler());
      const {id} = JSON.parse(await fs.readFile(path.join(output, 'current.json'), 'utf8'));
      for (const file of files) ready.push([path.join(output, id, file.slice(prefix.length)), path.join(root, file)]);
    }
    for (const [input, output] of ready) await publish(input, output);
  } finally {
    await fs.rm(temporary, {recursive: true, force: true});
  }
}

async function releaseInputs(parameters) {
  const config = await readBuildConfig();
  const mascot = resolveMascot(config.mascot, parameters, process.env);
  prepare('release', ...(mascot.enabled ? ['local-mascot'] : []), ...npmOptions);
}

if (command === 'release') {
  await releaseInputs(args);
  node('build/build.mjs', args);
} else if (command === 'native-release') {
  await rebuildReleaseInputs();
} else if (command === 'target') {
  const [target, ...flags] = args;
  if (target === '--list') {
    prepare('npm', ...npmOptions);
    node('build/targets.mjs', args);
  } else if (target?.startsWith('native/')) {
    prepare('npm', ...npmOptions);
    const kind = target.slice('native/'.length);
    node('build/targets.mjs', args, await nativeEnvironment(kind === 'mpc' ? 'solver' : kind));
  } else if (target?.startsWith('vendor/') || target?.startsWith('toolchain/')) {
    prepare('npm', ...npmOptions);
    const {libraries} = await json('third_party/catalog.json');
    const library = libraries.find(item => item.id === target || item.aliases.includes(target));
    if (library) prepare('source', library.path);
    if (library?.name === '@foxglove/wasm-zstd') {
      prepare('source', 'zstandard');
      node('build/targets.mjs', args, await compiler());
    } else if (['go-binary', 'go-module'].includes(library?.builder)) {
      node('build/targets.mjs', args, await goCompiler());
    } else {
      node('build/targets.mjs', args);
    }
  } else {
    await releaseInputs(flags);
    node('build/targets.mjs', args);
  }
} else if (command === 'all') {
  prepare('npm');
  prepare('seeds');
  node('buildtools/bootstrap.mjs', args, process.env, false);
} else if (command === 'model') {
  prepare('npm', ...npmOptions);
  prepare('model');
  node('build/model.mjs', args, await compiler());
} else if (['zip', 'record', 'proto', 'solver', 'logging'].includes(command)) {
  if (command === 'solver') prepare('npm', ...npmOptions);
  nativeCommand(command, args, await nativeEnvironment(command));
} else {
  throw Error(`Unknown build entry: ${command}`);
}
