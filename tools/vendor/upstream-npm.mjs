import fs from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {root} from '../../buildtools/host.mjs';

const [source, subdirectory, workspace, mode, reportFile] = process.argv.slice(2);
if (!source || subdirectory === undefined || !workspace) throw Error('Supply a source root, package subdirectory and staging workspace');
const vendor = path.join(root,'third_party');
const manifest = JSON.parse(await fs.readFile(path.join(vendor,'manifest.json'),'utf8'));
const pinned = new Map(manifest.npm.map(pkg=>[pkg.name+'@'+pkg.version,pkg]));
const sourceOnly = process.env.ANALYSIS_FULL_SOURCE === '1';
const rebuilt = sourceOnly ? JSON.parse(await fs.readFile(process.env.ANALYSIS_NPM_ARTIFACTS,'utf8')) : {};
const packageRoot=path.resolve(source,subdirectory);
const pkg=JSON.parse(await fs.readFile(path.join(packageRoot,'package.json'),'utf8'));
const diagnostics={name:pkg.name,version:pkg.version,script:pkg.scripts?.build || null,missing:[],lock:null};
let lockRoot, lock;
for (const directory of [...new Set([packageRoot,source])]) {
  try {
    const data=JSON.parse(await fs.readFile(path.join(directory,'package-lock.json'),'utf8'));
    if (data.packages) { lock=data;lockRoot=directory;diagnostics.lock=path.relative(source,directory) || '.';break; }
  } catch (error) { if (error.code!=='ENOENT') throw error; }
}
if (lock) {
  for (const [location,record] of Object.entries(lock.packages)) {
    if (!location || record.link || !location.includes('node_modules/')) continue;
    const name=record.name || location.split('node_modules/').at(-1);
    const id=name+'@'+record.version;
    const item=pinned.get(id);
    if (!item || (record.integrity && record.integrity!==item.integrity) || (sourceOnly && !rebuilt[id])) {
      diagnostics.missing.push(id);
    } else {
      const stagedRoot=path.resolve(workspace,path.relative(source,lockRoot));
      record.resolved='file:'+path.relative(stagedRoot,sourceOnly ? rebuilt[id].file : path.join(vendor,item.file)).split(path.sep).join('/');
      record.integrity=sourceOnly ? rebuilt[id].integrity : item.integrity;
    }
  }
} else {
  diagnostics.requiredBuildDependencies=pkg.devDependencies || {};
}
diagnostics.missing=[...new Set(diagnostics.missing)].sort();
if(reportFile) await fs.writeFile(reportFile,JSON.stringify(diagnostics,null,2)+'\n');
if(mode==='--inventory') {
  console.log(JSON.stringify(diagnostics));
} else {
  if(!diagnostics.script) throw Error('A verified upstream build command is required for '+pkg.name);
  if(!lockRoot) throw Error('Upstream yarn/pnpm or legacy lock needs an offline build recipe for '+pkg.name);
  if(diagnostics.missing.length) throw Error(pkg.name+' needs '+diagnostics.missing.length+' additional locked build inputs: '+diagnostics.missing.slice(0,6).join(', '));
  await fs.cp(source,workspace,{recursive:true,verbatimSymlinks:true});
  const packageDir=path.join(workspace,path.relative(source,packageRoot));
  const installDir=path.join(workspace,path.relative(source,lockRoot));
  await fs.writeFile(path.join(installDir,'package-lock.json'),JSON.stringify(lock));
  function npm(args,cwd) {
    const cli=process.env.npm_execpath;
    const command=cli?process.execPath:'npm';
    const result=spawnSync(command,cli?[cli,...args]:args,{cwd,stdio:'inherit',env:{...process.env,npm_config_offline:'true',
      npm_config_cache:path.join(workspace,'.build-cache'),npm_config_audit:'false',npm_config_fund:'false'}});
    if(result.status!==0) throw result.error || Error('npm '+args.join(' ')+' failed');
  }
  npm(['ci','--offline'],installDir);
  npm(['run','build'],packageDir);
}
