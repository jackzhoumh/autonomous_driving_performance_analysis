import {spawnSync} from 'node:child_process';
import {crossPlatformToggle, resolveCrossPlatformValidation} from './build-options.mjs';
import {host, pythonCommand, root} from './host.mjs';

function run(executable, args) {
  const result = spawnSync(executable, args, {cwd: root, stdio: 'inherit'});
  if (result.error) throw result.error;
  if (result.signal) console.error(`${executable} exited with ${result.signal}`);
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function verifyPlatforms(source) {
  if (host !== 'linux-x64') throw Error(`Docker platform verification requires Linux x86-64 (current host: ${host})`);
  const npm = process.env.npm_execpath;
  if (!npm) throw Error('Invoke platform verification through npm run build or npm run build:all');
  console.log(`Cross-platform validation enabled by ${source}`);
  run(pythonCommand, ['-B', 'testing/docker/verify.py', 'matrix', '--node', process.execPath, '--npm', npm]);
}

const [command, ...argv] = process.argv.slice(2);
if (command !== 'release' && command !== 'all') throw Error('Use project-build.mjs release or all');
const validation = await resolveCrossPlatformValidation(argv, process.env);
const {on, off} = crossPlatformToggle;
const args = argv.filter(arg => arg !== on && arg !== off);
const localOnly = command === 'all' && args.includes('--check');

if (validation.enabled && command === 'release') verifyPlatforms(validation.source);
run(process.execPath, ['buildtools/prepare-build.mjs', command, ...args]);
if (validation.enabled && command === 'all' && !localOnly) verifyPlatforms(validation.source);
