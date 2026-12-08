import {createHash, randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {root, host, outputRoot, pythonCommand, supportedHosts} from '../../buildtools/host.mjs';
import {assessDecision} from './assessment.mjs';
import {targets} from '../../build/targets.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const readJson = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const read = file => fs.readFile(path.resolve(root, file));
const args = process.argv.slice(2);
const isAll = args.length === 1 && args[0] === '--all';
if (!isAll && !(args.length === 2 && args[0] === '--target')) throw Error('Use --all or --target <build target>');
const registry = await targets();
if (!isAll && !registry.has(args[1])) throw Error('Unknown build target ' + args[1]);
const standards = await readJson(path.join(root, 'tools/review/standards.json'));
const findings = [];
const add = (target, issue) => findings.push({target, issue});
const files = new Map();
const policyFile = 'docs/AGENTS.md';
try {
  const policy = await read(policyFile);
  for (const standard of standards) {
    if (!policy.includes(Buffer.from('](' + standard.url + ')'))) {
      throw Error('Missing original link in AGENTS: ' + standard.id);
    }
  }
  files.set(policyFile, sha(policy));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  add(policyFile, 'Local review guide is missing');
}
const matrixFile = path.resolve(process.env.ANALYSIS_REVIEW_RECORDS || path.join(root, 'docs/review/records.json'));
const records = await readJson(matrixFile);
if (records.format !== 1 || !Array.isArray(records.controls) || !Array.isArray(records.decisions)) throw Error('Unsupported review evidence format');
async function inventory(dir) {
  for (const entry of await fs.readdir(path.join(root,dir), {withFileTypes: true})) {
    const file = path.posix.join(dir,entry.name);
    if (entry.isDirectory() && entry.name !== '__pycache__') await inventory(file);
    if (entry.isFile() && !file.endsWith('.pyc')) files.set(file, sha(await read(file)));
  }
}
for (const dir of ['analyzer','base','components','ui','build','buildtools','tools','testing','config']) await inventory(dir);
for (const file of ['.npmrc','.gitattributes','.gitignore','docs/.gitignore','third_party/.gitignore','package.json','package-lock.json','tsconfig.json','third_party/catalog.json','third_party/manifest.json','third_party/shipped-npm.json']) {
  files.set(file,sha(await read(file)));
}
const libraries=(await readJson(path.join(root,'third_party/catalog.json'))).libraries;
for (const lib of libraries) {
  const recipe = await readJson(path.join(root, 'third_party', lib.path, 'build.json'));
  const prebuilt = path.posix.join('third_party', lib.path, 'prebuilt');
  if (existsSync(path.join(root, prebuilt))) await inventory(prebuilt);
  const patches = [...(recipe.patches ?? [])];
  if (recipe.vercelRelease?.patch) {
    patches.push({file: recipe.vercelRelease.patch, sha256: recipe.vercelRelease.patchSha256});
  }
  for (const patch of patches) {
    const file = path.posix.join('third_party', lib.path, patch.file);
    try {
      const digest = sha(await read(file));
      files.set(file, digest);
      if (digest !== patch.sha256) add(lib.id, 'Release patch digest mismatch');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      add(lib.id, 'Missing release patch');
    }
  }
  for (const name of ['source.json','build.json','README.md','LICENSE']) {
    const file=path.posix.join('third_party',lib.path,name);
    try { files.set(file,sha(await read(file))); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
await inventory('third_party/notices');
for (const name of await fs.readdir(path.join(root,'third_party'))) {
  if (name.startsWith('requirements') && name.endsWith('.lock')) {
    const file=path.posix.join('third_party',name);
    files.set(file,sha(await read(file)));
  }
}
const sourceRevision = sha(JSON.stringify([...files].sort(([a],[b])=>a < b ? -1 : a > b ? 1 : 0)));
const baseline = sha(JSON.stringify([sourceRevision, standards, supportedHosts]));
async function evidence(item) {
  if (!item?.file || !/^[a-f0-9]{64}$/.test(item.sha256 || '')) return false;
  try { return sha(await fs.readFile(path.resolve(path.dirname(matrixFile), item.file))) === item.sha256; }
  catch { return false; }
}

const selected = isAll ? [...registry.keys()].filter(id => {
  const t = registry.get(id);
  return t.kind !== 'vendor' || id === t.library.id;
}).sort() : [args[1]];
for (const standard of standards) {
  const copy = records.copies[standard.id];
  if (!await evidence(copy)) add(standard.id, 'Controlled standard copy has not been verified');
  const controls = records.controls.filter(row => row.standard === standard.id);
  if (!controls.length || !copy?.matrixReviewer || !copy?.matrixAuthor || copy.matrixReviewer === copy.matrixAuthor ||
      copy.matrixSha256 !== sha(JSON.stringify(controls))) add(standard.id, 'Independent clause inventory incomplete');
}
for (const id of selected) {
  const t = registry.get(id);
  if (t.kind === 'vendor') {
    const result = spawnSync(pythonCommand, [path.join(root,'tools/vendor/source_tree.py'),
      path.join(root,'third_party',t.library.path,'src'), t.library.treeSha256], {encoding:'utf8'});
    if (result.status !== 0) add(id,'Source tree digest mismatch');
    if (!t.library.licenseFile || t.library.provenance === 'published-distribution' || t.library.builder === 'unresolved')
      add(id,'Upstream source, license or build recipe needs verification');
  }
  for (const control of records.controls) {
    if (!standards.some(s => s.id === control.standard) || !control.clause || typeof control.deviationAllowed !== 'boolean') {
      add(id,'Invalid controlled rule'); continue;
    }
    const matches = records.decisions.filter(row => row.target === id && row.standard === control.standard &&
      row.clause === control.clause && row.baseline === baseline);
    if (matches.length !== 1) { add(id,'Missing unique decision for ' + control.standard + '/' + control.clause); continue; }
    const row = matches[0];
    const verified = row.evidence?.length > 0 && (await Promise.all(row.evidence.map(evidence))).every(Boolean);
    if (!assessDecision(control, row, verified)) add(id,'Unverified assessment ' + control.standard + '/' + control.clause);
  }
}
for (const platform of supportedHosts) {
  const result = records.platforms[platform];
  if (result?.baseline !== baseline || !await evidence(result?.build) || !await evidence(result?.regression))
    add(platform,'Native source build and functional-equivalence reports pending');
}
const nativeScans = [];
const scans = path.join(outputRoot,'code-review');
try {
  for (const file of (await fs.readdir(scans)).filter(name => name.endsWith('.json')).sort()) {
    const summary = await readJson(path.join(scans,file));
    if (!summary.sources) continue;
    const xml=path.join(scans,file.replace(/\.json$/,'.xml'));
    const verified = sha(await fs.readFile(xml)) === summary.xmlSha256 &&
      (await Promise.all(Object.entries(summary.sources).map(async ([source,digest]) => {
        try { return sha(await read(source)) === digest; } catch { return false; }
      }))).every(Boolean);
    nativeScans.push({report:path.relative(root,path.join(scans,file)), analyzer:summary.analyzer,
      units:summary.units, findings:summary.findings, verified, xmlSha256:summary.xmlSha256});
  }
} catch (error) { if (error.code !== 'ENOENT') throw error; }
const report = {format:1, baseline, sourceRevision, host, requested: isAll ? 'all' : args[1], selected,
  passed: findings.length === 0, findings, nativeScans, sources: Object.fromEntries(files), standards};
const dir = path.join(root,'artifacts/review',baseline);
await fs.mkdir(dir,{recursive:true});
const name = isAll ? 'all' : args[1].replaceAll('/','_');
const temp = path.join(dir,randomUUID()+'.json');
await fs.writeFile(temp,JSON.stringify(report,null,2)+'\n');
await fs.rename(temp,path.join(dir,name+'.json'));
console.log((report.passed?'Passed':'Pending') + ' — ' + findings.length + ' findings. ' + path.relative(root,path.join(dir,name+'.json')));
if (!report.passed) process.exitCode=1;
