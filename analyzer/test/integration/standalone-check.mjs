import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import {constants as fileConstants} from 'node:fs';
import path from 'node:path';
import {projectDir as source, releaseBasename, releaseFilename} from '../../../build/paths.ts';

// Exercise the portable source distribution away from Century and without preinstalled modules.
await fs.mkdir(path.join(source, 'out'), {recursive: true});
const temp = await fs.mkdtemp(path.join(source, 'out/control-analysis-standalone-'));
const root = path.join(temp, releaseBasename);
const env = { ...process.env, CONTROL_ANALYSIS_PAGE_PASSWORD: randomUUID(), CONTROL_ANALYSIS_SETTINGS_PASSWORD: randomUUID(),
  npm_config_cache: path.join(temp, 'npm-cache'), npm_config_offline: 'true', PIP_NO_INDEX: '1',
  PIP_CACHE_DIR: path.join(temp, 'pip-cache'), PYTHONNOUSERSITE: '1' };
for (const key of ['CENTURY_ROOT','CYBER_RECORD_ROOT','ANALYSIS_PYTHON','PYTHONPATH','VIRTUAL_ENV','NODE_PATH']) delete env[key];
env.ANALYSIS_DEPS_BUNDLE = path.resolve(source, env.ANALYSIS_DEPS_BUNDLE || 'out/vendor-inputs.tar.gz');
const excluded = new Set(['.git', '.venv', 'node_modules', 'out', 'artifacts', 'output', 'dist', '.playwright-cli', '.agents', '.codex', '.aws', '.venv-model', releaseFilename]);
// Immutable archives and sources may be hard-linked within one volume. Each
// installation, cache, generated file and mutable directory is independent.
async function copyImmutable(from,to) {
  const relative = path.relative(source,from).split(path.sep);
  if (relative.length === 3 && ['src','distfiles'].includes(relative[2])) return;
  if (relative.join('/') === 'third_party/xz-decompress/prebuilt/decoder.generated.js') return;
  const entry=await fs.lstat(from);
  if (entry.isSymbolicLink()) { await fs.symlink(await fs.readlink(from),to); return; }
  if (!entry.isDirectory()) {
    try { await fs.link(from,to); }
    catch (error) {
      if (!['EXDEV','EPERM','EACCES','EMLINK','ENOTSUP'].includes(error.code)) throw error;
      await fs.copyFile(from,to,fileConstants.COPYFILE_FICLONE);
    }
    return;
  }
  await fs.mkdir(to,{recursive:true});
  const entries=await fs.readdir(from,{withFileTypes:true});
  const files=entries.filter(item=>!item.isDirectory());
  for (let i=0;i<files.length;i+=16) {
    await Promise.all(files.slice(i,i+16).map(item=>copyImmutable(path.join(from,item.name),path.join(to,item.name))));
  }
  for (const item of entries.filter(entry=>entry.isDirectory())) {
    await copyImmutable(path.join(from,item.name),path.join(to,item.name));
  }
}
function runNpm(args) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, ...args], {cwd: root, env, encoding: 'utf8', maxBuffer: 12 * 1024 * 1024});
  if (result.status !== 0) throw Error(`${args.join(' ')} failed\n${(result.stderr + '\n' + result.stdout).slice(-4000)}`);
  console.log(`npm ${args.join(' ')} passed`);
}
async function checkDamagedArchive(pkg, label) {
  const file = path.join(root, 'third_party', pkg.file);
  const backup = file + '.original';
  await fs.rename(file, backup);
  try {
    for (const expected of ['Missing', 'Integrity mismatch for']) {
      const result = spawnSync(process.execPath, ['tools/vendor/offline-deps.mjs','--verify'], {cwd:root,env,encoding:'utf8'});
      assert.notEqual(result.status, 0);
      assert(result.stderr.includes(expected + ' ' + label), result.stderr);
      if (expected === 'Missing') await fs.writeFile(file, 'damaged');
    }
  } finally { await fs.rename(backup, file); }
}
try {
  const payloads = JSON.parse(await fs.readFile(path.join(source, 'buildtools/prebuilt-inputs.json'), 'utf8'));
  for (const name of await fs.readdir(source)) {
    if (excluded.has(name) || name === 'third_party') continue;
    await fs.cp(path.join(source, name), path.join(root, name), {
      recursive: true, mode: fileConstants.COPYFILE_FICLONE, verbatimSymlinks: true,
      filter: file => {
        const rel = path.relative(source, file).split(path.sep).join('/');
        return !(rel in payloads) && rel !== 'buildtools/seeds' && !rel.includes('__pycache__');
      },
    });
  }
  await copyImmutable(path.join(source,'third_party'),path.join(root,'third_party'));
  await fs.mkdir(path.join(root,'artifacts'),{recursive:true});
  await fs.copyFile(path.join(source,'artifacts/cycle-23278.json'),path.join(root,'artifacts/cycle-23278.json'));
  runNpm(['run','deps:offline']);
  const npm = JSON.parse(await fs.readFile(path.join(root,'third_party/manifest.json'),'utf8')).npm[0];
  const python = JSON.parse(await fs.readFile(path.join(root,'third_party/manifest.json'),'utf8')).python.wheels[0];
  await checkDamagedArchive(npm, npm.name + '@' + npm.version);
  await checkDamagedArchive(python, python.name + '==' + python.version);
  const glog = JSON.parse(await fs.readFile(path.join(root,'third_party/glog/source.json'),'utf8'));
  await checkDamagedArchive({file: glog.localArchive}, 'third_party/' + glog.localArchive);
  console.log('Missing and damaged npm, Python and glog archives named after initialization.');
  const steps = [['run','check'], ['test']];
  const natives = [
    {active:env.ANALYSIS_EMCC_MPC || env.ANALYSIS_EMCC, command:'build:solver', directory:'components/analysis/mpc/prebuilt', stem:'acado'},
    {active:env.ANALYSIS_EMCC_LOGGING || env.ANALYSIS_EMCC, command:'build:logging', directory:'components/logging/prebuilt', stem:'glog'},
  ].filter(item => item.active);
  for (const item of natives) steps.push(['run', item.command]);
  steps.push(['run','test:solver'],['run','build','--','--no-cross-platform-validation'],['run','test:auth'],['run','test:migration']);
  for (const args of steps) runNpm(args);
  const html = await fs.readFile(path.join(root, releaseFilename));
  assert(html.equals(await fs.readFile(path.join(root, 'dist', releaseFilename))));
  assert(html.includes('<title>自动驾驶性能分析</title>'));
  {
    for (const {directory, stem} of natives) {
      const provenance = directory + '/provenance.json';
      const recorded = JSON.parse(await fs.readFile(path.join(source, provenance), 'utf8'));
      const built = JSON.parse(await fs.readFile(path.join(root, provenance), 'utf8'));
      if (recorded.compiler.replace(/-git(?= \()/,'') === built.compiler.replace(/-git(?= \()/,'')) {
        for (const filename of [stem + '.mjs', stem + '.wasm']) {
          const artifact = path.join(directory, filename);
          assert((await fs.readFile(path.join(source, artifact))).equals(await fs.readFile(path.join(root, artifact))), filename);
        }
        console.log('Compiler-matched JS and WASM are byte-identical across directories.');
      }
    }
  }
} finally {
  try { await fs.rm(temp, {recursive: true, force: true}); }
  catch (error) {
    if (!['EACCES', 'EPERM'].includes(error.code)) throw error;
    // Upstream Go and toolchain archives can contain read-only directories.
    async function writableDirectories(directory) {
      await fs.chmod(directory, 0o700);
      for (const entry of await fs.readdir(directory, {withFileTypes: true})) {
        if (entry.isDirectory()) await writableDirectories(path.join(directory, entry.name));
      }
    }
    await writableDirectories(temp);
    await fs.rm(temp, {recursive: true, force: true});
  }
}
