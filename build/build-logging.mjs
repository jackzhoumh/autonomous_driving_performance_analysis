import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {configuredWasmCompiler, wasmCompilerVersion, wasmInvocation} from '../buildtools/wasm-compiler.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const native = path.join(root, 'components/logging/native');
const out = process.env.ANALYSIS_NATIVE_OUT || path.resolve(native, '../prebuilt');
const glog = JSON.parse(await fs.readFile(path.join(root,'third_party/glog/source.json'),'utf8'));
const archive = 'third_party/' + glog.localArchive;
const expected = glog.archiveSha256;
const hash = async file => createHash('sha256').update(await fs.readFile(path.join(root, file))).digest('hex');
if (await hash(archive) !== expected) throw Error('glog 0.7.1 source integrity mismatch');
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'analysis-glog-'));
const emcc = configuredWasmCompiler();
const emcmake = path.join(path.dirname(emcc), 'emcmake');
const run = (cmd, args) => {
  const [command, parameters] = wasmInvocation(cmd, args);
  return execFileSync(command, parameters, {cwd: temp, stdio: 'inherit'});
};
try {
  await fs.cp(path.join(root, 'third_party/glog/src'), path.join(temp, 'glog-0.7.1'), {recursive: true});
  const flags = '-Oz -ffile-prefix-map=' + temp + '=. -ffile-prefix-map=' + root + '=./ -ffile-prefix-map=' + native + '=./native/logging';
  run(emcmake, ['cmake', '-S', native, '-B', 'build', '-G', process.env.CMAKE_GENERATOR || (process.platform === 'win32' ? 'Ninja' : 'Unix Makefiles'),
    '-DGLOG_SOURCE=' + path.join(temp, 'glog-0.7.1'), '-DBUILD_SHARED_LIBS=OFF', '-DBUILD_TESTING=OFF',
    '-DWITH_GTEST=OFF', '-DWITH_GFLAGS=OFF', '-DWITH_UNWIND=none', '-DWITH_SYMBOLIZE=OFF',
    '-DCMAKE_BUILD_TYPE=MinSizeRel', '-DCMAKE_CXX_FLAGS=' + flags]);
  run('cmake', ['--build', 'build', '--target', 'browser_glog', '--parallel', '4']);
  await fs.mkdir(out, { recursive: true });
  for (const file of ['glog.wasm', 'glog.mjs']) await fs.copyFile(path.join(temp, 'build', file), path.join(out, file));
  const files = [archive, 'third_party/notices/glog.txt', 'components/logging/native/bridge.cpp',
    'components/logging/native/CMakeLists.txt'];
  const hashes = Object.fromEntries(await Promise.all(files.map(async f => [f, await hash(f)])));
  for (const file of ['glog.wasm', 'glog.mjs']) {
    hashes['components/logging/prebuilt/' + file] = createHash('sha256').update(await fs.readFile(path.join(out, file))).digest('hex');
  }
  const compiler = wasmCompilerVersion(emcc);
  await fs.writeFile(path.join(out, 'provenance.json'), JSON.stringify({ version: '0.7.1', compiler, hashes }, null, 2) + '\n');
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
