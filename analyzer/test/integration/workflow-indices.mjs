import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {openAsBlob} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

// Run against each source snapshot with the same immutable recording pair.
const [checkout, ...paths] = process.argv.slice(2);
if (!checkout || !paths.length) throw Error('Expected a checkout and one or more recording paths');
const source = name => import(pathToFileURL(path.resolve(checkout,name)).href);
const {AnalysisEngine} = await source('analyzer/session/engine.ts');
const {DEFAULT_PROFILE} = await source('analyzer/common/profile.ts');
const {messageTime} = await source('components/recording/message-index.ts');
const hashValue = (hash,value) => hash.update(JSON.stringify(value)).update('\n');
const reports=[];
for (const filePath of paths) {
  const file = await openAsBlob(filePath);
  const name = path.basename(filePath);
  const engine=new AnalysisEngine(structuredClone(DEFAULT_PROFILE));
  try {
    const data=await engine.open([{name,size:file.size,slice:(a,b)=>file.slice(a,b)}],()=>{});
    const cycles=createHash('sha256'), links=createHash('sha256');
    let associations=0;
    for (const cycle of data.cycles) {
      const control=engine.index.controls.get(cycle.id);
      assert(control);
      hashValue(cycles,cycle);
      for (const role of Object.keys(engine.profile.sources)) {
        const a=await engine.index.messages.associated(engine.profile,engine.files,role,control,control.consumedHeaders?.[role],cycle.solve??messageTime(control));
        hashValue(links,[cycle.id,role,a.mode,a.ref?.id,a.stale,a.age,a.note]);
        associations++;
      }
    }
    reports.push({name,messages:data.totalMessages,cycles:data.cycles.length,associations,
      indexSha256:cycles.digest('hex'),associationsSha256:links.digest('hex')});
  } finally {engine.close();}
}
console.log(JSON.stringify(reports,null,2));
