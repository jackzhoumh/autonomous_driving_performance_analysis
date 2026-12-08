import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {root, host, outputRoot} from '../../buildtools/host.mjs';

const database = process.argv[2];
if (!database || process.argv.length !== 3) throw Error('Supply one compile_commands.json');
const commands = await fs.readFile(path.resolve(database));
const units = JSON.parse(commands);
if (!Array.isArray(units) || !units.length || !units.every(u => u.file && u.directory && (u.command || u.arguments))) {
  throw Error('Incomplete compilation database');
}
const executable = process.env.ANALYSIS_CPPCHECK || 'cppcheck';
const version = spawnSync(executable,['--version'],{encoding:'utf8'});
if (version.status !== 0) throw version.error || Error('Cppcheck unavailable');
const reportDir=path.join(outputRoot,'code-review');
await fs.mkdir(reportDir,{recursive:true});
const hash = data => createHash('sha256').update(data).digest('hex');
const id = hash(commands);
const args = ['--project='+path.resolve(database),'--enable=warning,style,performance,portability',
  '--xml','--xml-version=2','--output-file='+path.join(reportDir,id+'.xml')];
const result=spawnSync(executable,args,{cwd:root,stdio:'inherit'});
if (result.error || result.status !== 0) throw result.error || Error('Cppcheck failed: '+result.status);
const xml=await fs.readFile(path.join(reportDir,id+'.xml'));
await fs.writeFile(path.join(reportDir,id+'.json'),JSON.stringify({
  host, compilerDatabase:path.resolve(database), compilerDatabaseSha256:id, units:units.length,
  analyzer:version.stdout.trim(), command:args, xmlSha256:hash(xml),
  findings:(xml.toString().match(/<error\s/g)||[]).length,
  sources: Object.fromEntries(await Promise.all(units.map(async unit => {
    const file = path.resolve(unit.directory, unit.file);
    return [path.relative(root,file), hash(await fs.readFile(file))];
  }))),
  scope:'Static diagnostics for these compilation units. Independent rule-level review required.',
},null,2)+'\n');
console.log(path.join(reportDir,id+'.json'));
