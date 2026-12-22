import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {pythonCommand} from './host.mjs';

export const wasmToolchain = JSON.parse(readFileSync(new URL('./wasm-tools.json', import.meta.url), 'utf8'));

const overrides = ['ANALYSIS_EMCC', 'ANALYSIS_EMCC_MPC', 'ANALYSIS_EMCC_LOGGING', 'ANALYSIS_EMCC_ZSTD'];

export function wasmOverrides(env = process.env) {
  return [...new Set(overrides.map(name => env[name]).filter(Boolean))];
}

export function wasmInvocation(executable, args) {
  if (process.platform === 'win32' && path.isAbsolute(executable)) {
    const script = executable.replace(/\.bat$/i, '') + '.py';
    if (existsSync(script)) return [pythonCommand, [script, ...args]];
  }
  return [executable, args];
}

export function wasmCompilerVersion(executable, env = process.env) {
  const [command, args] = wasmInvocation(executable, ['--version']);
  return execFileSync(command, args, {env, encoding: 'utf8'}).split('\n')[0];
}

export function verifyWasmCompiler(executable, env = process.env) {
  const options = {env, encoding: 'utf8'};
  const directory = path.dirname(path.resolve(executable));
  const driver = path.join(directory, 'emcc.py');
  // The Python entry also works for the Windows SDK's batch-file wrapper.
  const command = path.isAbsolute(executable) && existsSync(driver)
    ? [pythonCommand, driver]
    : [executable];
  const probe = spawnSync(command[0], [...command.slice(1), '-v'], options);
  if (probe.error) throw probe.error;
  const report = probe.stdout + probe.stderr;
  if (probe.status !== 0 || !report.includes(wasmToolchain.revision) || !report.includes(wasmToolchain.llvmRevision)) {
    throw Error(`Expected Emscripten ${wasmToolchain.version} and LLVM ${wasmToolchain.llvmRevision}: ${executable}`);
  }
  const config = path.join(directory, 'em-config.py');
  const binaryenRoot = (path.isAbsolute(executable) && existsSync(config)
    ? execFileSync(pythonCommand, [config, 'BINARYEN_ROOT'], options)
    : execFileSync('em-config', ['BINARYEN_ROOT'], options)).trim();
  const binaryenBin = path.join(binaryenRoot, 'bin');
  const wasmOpt = path.join(binaryenBin, process.platform === 'win32' ? 'wasm-opt.exe' : 'wasm-opt');
  const binaryen = execFileSync(wasmOpt, ['--version'], options);
  if (!binaryen.includes(wasmToolchain.binaryenRevision.slice(0, 9))) {
    throw Error(`Expected Binaryen ${wasmToolchain.binaryenRevision}: ${wasmOpt}`);
  }
  return binaryenBin;
}

export function configuredWasmCompiler(explicit, env = process.env) {
  const candidates = [...new Set([explicit, ...wasmOverrides(env)].filter(Boolean))];
  if (!candidates.length) candidates.push('emcc');
  for (const candidate of candidates) verifyWasmCompiler(candidate, env);
  return candidates[0];
}
