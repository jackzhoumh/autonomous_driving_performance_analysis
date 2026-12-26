import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {outputRoot, root} from '../../../buildtools/host.mjs';
import {compileTarget,targets} from '../../../build/targets.mjs';
import {readBuiltRelease} from '../../../build/release-files.ts';
import {expand} from '../../../components/security/xz.ts';
import {decode91, readMascotPanel} from '../../../components/security/release-payload.ts';
import {decryptPayload,decryptSealedSection,matchesCredential,passwordMaterial,unwrapContentKey} from '../../../components/security/format.ts';
import {testPassword} from '../browser/login.mjs';

const {source, release} = await readBuiltRelease();
const contents=/<script id="[^"]+" type="application\/json">([^<]+)<\/script><script>([\s\S]+?)<\/script><\/body>/.exec(source);
assert(contents);
const {gate,gateBytes,gatePackedBytes}=JSON.parse(contents[1]);
const credential=release.credentials.page;
const material=await passwordMaterial(credential.passwordless?'':await testPassword('page'),credential.salt);
assert(await matchesCredential('page',credential,material));
const contentKey=await unwrapContentKey(release,material);
const payload=await decryptPayload(release,contentKey,expand);
const registry=await targets();
const expected={integrity:contents[2],auth:new TextDecoder().decode(await expand(decode91(gate,gatePackedBytes),gateBytes)),
  ...payload.features, main:payload.js,analysis:payload.analysis,conversion:payload.conversion,logging:payload.logging};
if (release.mascot) {
  expected['mascot-panel']=readMascotPanel(await decryptSealedSection(release.id,'panel',release.mascot.panel,contentKey,expand)).js;
  expected['mascot-runtime']=new TextDecoder().decode(await decryptSealedSection(release.id,'runtime',release.mascot.runtime,contentKey,expand));
}
const hashes={};
for (const [name,published] of Object.entries(expected)) {
  const id='entry/'+name;
  await compileTarget(id,registry.get(id), [release.mascot ? '--with-mascot' : '--no-mascot']);
  const dir=path.join(outputRoot,'targets',id);
  const receipt=JSON.parse(await fs.readFile(path.join(dir,'current.json'),'utf8'));
  const script=await fs.readFile(path.join(dir,receipt.directory,'entry.js'),'utf8');
  assert.equal(name==='integrity'?script.replaceAll('</script','<\\/script'):script,published,id);
  hashes[id]=createHash('sha256').update(script).digest('hex');
}
for(const [id,files] of Object.entries({'native/mpc':['acado.mjs','acado.wasm'],'native/logging':['glog.mjs','glog.wasm']})) {
  const dir=path.join(outputRoot,'targets',id);
  const receipt=JSON.parse(await fs.readFile(path.join(dir,'current.json'),'utf8'));
  const original=path.join(root,id==='native/mpc'?'components/analysis/mpc/prebuilt':'components/logging/prebuilt');
  for(const file of files){
    const built=await fs.readFile(path.join(dir,receipt.directory,file));
    assert(built.equals(await fs.readFile(path.join(original,file))),id+'/'+file);
    hashes[id+'/'+file]=createHash('sha256').update(built).digest('hex');
  }
}
await fs.mkdir(path.join(root,'artifacts/refactor'),{recursive:true});
await fs.writeFile(path.join(root,'artifacts/refactor/block-equivalence.json'),JSON.stringify({
  releaseSha512:createHash('sha512').update(source).digest('hex'),hashes},null,2)+'\n');
console.log(`${Object.keys(expected).length} independently compiled scripts and four rebuilt native assets match the release.`);
