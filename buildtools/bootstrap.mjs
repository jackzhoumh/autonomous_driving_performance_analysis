import {createHash, randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {distReleaseFiles, releaseFilename} from '../build/paths.ts';
import {host, outputRoot, pythonCommand, root, supportedHosts} from './host.mjs';

const checkOnly = process.argv.length === 3 && process.argv[2] === '--check';
if (process.argv.length > 2 && !checkOnly) throw Error('Usage: bootstrap.mjs [--check]');
const readJson = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const catalog = (await readJson(path.join(root,'third_party/catalog.json'))).libraries
    .filter(library => library.purpose !== 'platform-verification');
const manifest = await readJson(path.join(root,'third_party/manifest.json'));
const seeds = (await readJson(path.join(root,'buildtools/seeds.json'))).platforms[host];
const embedded = await readJson(path.join(root,'buildtools/embedded-libraries.json'));
const releaseDir = path.join(outputRoot,'full');
await fs.mkdir(releaseDir,{recursive:true});
const report = {host, complete:false, stages:[], blockers:[]};
const env = {...process.env, npm_config_offline:'true', PIP_NO_INDEX:'1', GOTOOLCHAIN:'local', GOPROXY:'off'};
delete env.CENTURY_ROOT;

function run(command, args, cwd = root) {
  const r = spawnSync(command, args, {cwd, env, stdio:'inherit'});
  if (r.error) throw r.error;
  if (r.status !== 0) throw Error(command + ' exited with ' + (r.signal ?? r.status));
}
async function inspectSeeds() {
  if (!supportedHosts.includes(host) || !seeds?.nativeTools.length) {
    report.blockers.push('Native seed registration required for ' + host);
    return;
  }
  for (const tool of seeds.nativeTools) {
    const candidates = tool.name === 'node' ? [process.execPath] :
      (env.PATH || '').split(path.delimiter).map(dir => path.join(dir, tool.name));
    let digest;
    for (const candidate of candidates) {
      try { digest=createHash('sha256').update(await fs.readFile(candidate)).digest('hex'); break; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    if (digest !== tool.sha256) report.blockers.push('Missing or mismatched seed: ' + tool.name);
  }
  if (!env.GOROOT_BOOTSTRAP) {
    try {
      const archive=await fs.readFile(path.join(root,seeds.go.archive));
      if (createHash('sha256').update(archive).digest('hex')!==seeds.go.sha256) report.blockers.push('Go seed archive mismatch');
    } catch { report.blockers.push('Missing registered Go seed archive'); }
  }
  else {
    try {
      const go = path.join(env.GOROOT_BOOTSTRAP,'bin',process.platform === 'win32' ? 'go.exe' : 'go');
      const digest = createHash('sha256').update(await fs.readFile(go)).digest('hex');
      if (!seeds.go.executableSha256 || seeds.go.executableSha256 !== digest) report.blockers.push('Go seed digest mismatch');
    } catch { report.blockers.push('Go seed missing'); }
  }
}
async function buildLibrary(lib) {
  run(env.ANALYSIS_PYTHON || pythonCommand, ['-B', 'tools/vendor/build-inputs.py', '--host', host, 'source', lib.path]);
  run(env.ANALYSIS_PYTHON || pythonCommand, ['-B',path.join(root,'tools/vendor/build-library.py'), lib.path, outputRoot]);
  const dir = path.join(outputRoot,'libraries',lib.path);
  const receipt = await readJson(path.join(dir,'current.json'));
  if (receipt.source !== lib.treeSha256) throw Error('Stale source result for ' + lib.id);
  const install = path.join(dir,receipt.artifact);
  report.stages.push({target:lib.id,source:receipt.source,output:receipt.artifact});
  return install;
}
function order(lib) {
  if (lib.name === 'make') return -2;
  if (lib.name === 'gcc') return -1;
  if (lib.name === 'go') return 0;
  if (['cmake','ninja','cpython','node'].includes(lib.name)) return 1;
  if (['llvm-project','binaryen','npm'].includes(lib.name)) return 2;
  if (['esbuild','emscripten'].includes(lib.name)) return 3;
  if (lib.name === 'typescript' || lib.goModule) return 4;
  if (['@vercel/cli-config', '@vercel/cli-exec'].includes(lib.name)) return 6;
  if (lib.name === '@vercel/oidc') return 7;
  return 5;
}
function installedOnHost(pkg) {
  const allows = (array, value) => !array || (!array.includes('!' + value) &&
    (!array.some(v => !v.startsWith('!')) || array.includes(value)));
  return allows(pkg.os, process.platform) && allows(pkg.cpu, process.arch);
}
async function fullBuild() {
  if (!env.GOROOT_BOOTSTRAP) {
    const directory=path.join(releaseDir,'seed-'+randomUUID());
    run(pythonCommand,['-B',path.join(root,'buildtools/prepare-seed.py'),host,directory]);
    env.GOROOT_BOOTSTRAP=path.join(directory,'go');
  }
  env.ANALYSIS_FULL_SOURCE='1';
  const state = await fs.mkdtemp(path.join(releaseDir,'inputs-'));
  env.ANALYSIS_WHEELHOUSE=path.join(state,'wheels');
  await fs.mkdir(env.ANALYSIS_WHEELHOUSE);
  env.ANALYSIS_NPM_ARTIFACTS=path.join(state,'npm.json');
  env.ANALYSIS_NPM_MODULES=path.join(state,'node_modules');
  await fs.mkdir(env.ANALYSIS_NPM_MODULES);
  const npmArtifacts={};
  await fs.writeFile(env.ANALYSIS_NPM_ARTIFACTS,'{}');
  const built = new Map();
  for (const lib of [...catalog].sort((a,b)=>order(a)-order(b))) {
    if (lib.hosts && !lib.hosts.includes(host)) continue;
    const result = await buildLibrary(lib);
    built.set(lib.path,result);
    for (const file of await fs.readdir(result)) {
      if (file.endsWith('.whl')) await fs.copyFile(path.join(result,file),path.join(env.ANALYSIS_WHEELHOUSE,file));
      if (file.endsWith('.tgz')) {
        const dist=manifest.npm.find(p=>path.basename(p.file)===file || p.name.replace(/^@/,'').replaceAll('/','-')+'-'+p.version+'.tgz'===file);
        if (dist) {
          const archive=path.join(result,file);
          npmArtifacts[dist.name+'@'+dist.version]={file:archive,
            integrity:'sha512-'+createHash('sha512').update(await fs.readFile(archive)).digest('base64')};
          const top=JSON.parse(await fs.readFile(path.join(root,'package-lock.json'),'utf8')).packages['node_modules/'+dist.name];
          if (top?.version===dist.version) run(env.ANALYSIS_PYTHON || pythonCommand, ['-B',
            path.join(root,'buildtools/unpack-package.py'),archive,path.join(env.ANALYSIS_NPM_MODULES,dist.name)]);
        }
      }
    }
    await fs.writeFile(env.ANALYSIS_NPM_ARTIFACTS,JSON.stringify(npmArtifacts));
    if (lib.name === 'esbuild') {
      env.ANALYSIS_ESBUILD = path.join(result, process.platform === 'win32' ? 'esbuild.exe' : 'esbuild');
    }
    if (lib.name === 'typescript') env.ANALYSIS_TSC = path.join(result, process.platform === 'win32' ? 'tsgo.exe' : 'tsgo');
    if (lib.name === 'node') {
      env.ANALYSIS_NODE=path.join(result,process.platform==='win32'?'node.exe':'bin/node');
      env.npm_node_execpath=env.ANALYSIS_NODE;
    }
    if (lib.name === 'npm') env.npm_execpath=path.join(result,'bin/npm-cli.js');
    if (lib.name === 'cpython') env.ANALYSIS_PYTHON=path.join(result,process.platform==='win32'?'python.exe':'bin/python3');
    if (lib.name === 'go') env.ANALYSIS_GO=path.join(result,'go/bin',process.platform==='win32'?'go.exe':'go');
    if (lib.name === 'emscripten') {
      env.ANALYSIS_EMCC = path.join(result, 'emscripten', process.platform === 'win32' ? 'emcc.bat' : 'emcc');
      env.EM_CONFIG = path.join(result, 'emscripten/.emscripten');
    }
    if (['node','cmake','ninja','cpython','gcc','make'].includes(lib.name)) env.PATH=path.join(result, 'bin')+path.delimiter+result+path.delimiter+env.PATH;
  }
  const stage = await fs.mkdtemp(path.join(releaseDir, 'workspace-'));
  for (const folder of ['analyzer','base','build','buildtools','components','config','testing','tools','ui']) {
    await fs.cp(path.join(root, folder), path.join(stage,folder),{recursive:true});
  }
  await fs.symlink(path.join(root,'third_party'),path.join(stage,'third_party'),process.platform === 'win32'?'junction':'dir');
  for (const file of ['package.json','tsconfig.json','.npmrc']) await fs.copyFile(path.join(root,file),path.join(stage,file));
  const lock = await readJson(path.join(root,'package-lock.json'));
  for (const [location, pkg] of Object.entries(lock.packages)) {
    if (!location || !installedOnHost(pkg)) continue;
    const name = pkg.name || location.split('node_modules/').at(-1);
    const source = manifest.npm.find(p => p.name === name && p.version === pkg.version);
    if (!source) throw Error('No source identity for ' + name);
    const directory = built.get(path.posix.dirname(source.sourceDirectory));
    const tarName = name.replace(/^@/,'').replaceAll('/','-')+'-'+pkg.version+'.tgz';
    const tar = path.join(directory,tarName);
    const data = await fs.readFile(tar);
    pkg.resolved='file:'+path.relative(stage,tar).split(path.sep).join('/');
    pkg.integrity='sha512-'+createHash('sha512').update(data).digest('base64');
  }
  await fs.writeFile(path.join(stage,'package-lock.json'),JSON.stringify(lock,null,2)+'\n');
  const node = env.ANALYSIS_NODE;
  const npm = (...args) => run(node,[env.npm_execpath,...args],stage);
  run(env.ANALYSIS_PYTHON,['-m','venv',path.join(stage,'.venv')],stage);
  const python = path.join(stage,process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python');
  const wheels=[];
  for (const pkg of manifest.python.wheels.filter(p=>p.group==='test')) {
    const dir=built.get(path.posix.dirname(pkg.sourceDirectory));
    const matches=(await fs.readdir(dir)).filter(file=>file.endsWith('.whl'));
    if (matches.length!==1) throw Error('Expected one source-built wheel for '+pkg.name);
    wheels.push(path.join(dir,matches[0]));
  }
  run(python,['-m','pip','--isolated','install','--no-index','--no-deps',...wheels],stage);
  run(python,['-m','pip','check'],stage);
  env.ANALYSIS_PYTHON=python;
  env.npm_config_cache=path.join(stage,'.npm-cache');
  npm('ci','--offline','--no-audit','--no-fund');
  for (const name of ['logging','mpc']) {
    env.ANALYSIS_NATIVE_OUT=path.join(stage,name==='logging'?'components/logging/prebuilt':'components/analysis/mpc/prebuilt');
    run(node,['--import','tsx',name==='mpc'?'build/build-solver.mjs':'build/build-logging.mjs'],stage);
  }
  delete env.ANALYSIS_NATIVE_OUT;
  for (const codec of ['record','proto','zip']) {
    run(node,['build/build-native-codec.mjs',codec],stage);
  }
  npm('run','check');
  npm('test');
  npm('run','build:no-mascot','--','--no-cross-platform-validation');
  const release = path.join(stage, releaseFilename);
  const html = await fs.readFile(release);
  for (const file of distReleaseFiles(stage)) {
    if (!html.equals(await fs.readFile(file))) throw Error('Release copies disagree: ' + file);
  }
  report.release = {file:release,bytes:html.length,sha512:createHash('sha512').update(html).digest('hex')};
  report.complete=true;
}
await inspectSeeds();
for (const lib of catalog) {
  if (lib.builder === 'unresolved' || lib.provenance === 'published-distribution')
    report.blockers.push('Unverified source/recipe: '+lib.id);
}
for (const binary of embedded.filter(record => record.platform === host)) {
  if (!catalog.some(lib => lib.id === binary.sourceProject && lib.provenance === 'upstream'))
    report.blockers.push('Unmapped embedded binary: '+binary.member+' '+binary.sha256);
}
try {
  const required = spawnSync(pythonCommand, ['-B', path.join(root, 'tools/vendor/npm_inputs.py')],
    {cwd: root, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024});
  if (required.error || required.status !== 0) throw required.error || Error(required.stderr);
  report.npmBuildInputs = JSON.parse(required.stdout);
  for (const item of report.npmBuildInputs) {
    report.blockers.push(item.id + ' needs ' + item.unavailable.length +
      ' locked build inputs to reproduce ' + item.requiredOutput);
  }
  if (!report.blockers.length && !checkOnly) await fullBuild();
} catch (error) { report.blockers.push(error.message); }
const tmp=path.join(releaseDir,randomUUID()+'.json');
await fs.writeFile(tmp,JSON.stringify(report,null,2)+'\n');
await fs.rename(tmp,path.join(releaseDir,'status.json'));
console.log((report.complete?'Built':report.blockers.length?'Blocked':'Ready')+' — '+path.join(releaseDir,'status.json'));
if (report.blockers.length) {
  console.error(report.blockers.join('\n'));
  process.exitCode=1;
}
