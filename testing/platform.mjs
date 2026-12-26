import {spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {host, root, supportedHosts} from '../buildtools/host.mjs';

const [baseline] = process.argv.slice(2);
if (!baseline || !supportedHosts.includes(host)) throw Error('Supply a baseline HTML on one of the three supported native hosts');
const npm = process.env.npm_execpath;
if (!npm) throw Error('Invoke this runner via npm run validate:platform');
const steps = [];
function check(script, args=[]) {
  const result = spawnSync(process.execPath,[npm,'run',script,...args],{cwd:root,stdio:'inherit'});
  steps.push({script,args,exit:result.status,signal:result.signal,error:result.error?.message});
  return result.status===0;
}
const destination = path.join(root,'artifacts/refactor/platforms');
await fs.mkdir(destination,{recursive:true});
let hashes;
const localBuild = ['--', '--no-cross-platform-validation'];
if (check('deps:offline') && check('check') && check('test') && check('build', localBuild)) {
  // tsx is available only after the offline dependency installation above.
  const {tsImport} = await import('tsx/esm/api');
  const {readBuiltRelease} = await tsImport('../build/release-files.ts', import.meta.url);
  try {
    const {source, primary} = await readBuiltRelease();
    hashes={bytes:Buffer.byteLength(source),sha512:createHash('sha512').update(source).digest('hex'),identical:true};
    check('test:equivalence',['--',path.resolve(baseline),primary]);
  } catch (error) {
    hashes = {identical: false, error: error.message};
    console.error(error.message);
  }
  check('test:auth');
  check('test:proto');
  check('test:conversion');
  check('test:browser');
  check('build:all', localBuild);
}
const verified = hashes?.identical === true && steps.every(s=>s.exit===0);
await fs.writeFile(path.join(destination,host+'.json'),JSON.stringify({host,verified,hashes,steps},null,2)+'\n');
if (!verified) process.exitCode=1;
