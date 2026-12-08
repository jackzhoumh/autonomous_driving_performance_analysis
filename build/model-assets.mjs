import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {root,outputRoot} from '../buildtools/host.mjs';

const shipped = path.join(root,'components/analysis/mpc/prebuilt/models');
const live = path.join(outputRoot,'models');

async function receipt(base, pointerName) {
  let pointer;
  try { pointer = JSON.parse(await fs.readFile(path.join(base,pointerName),'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (!/^[a-f0-9]{64}$/.test(pointer.id)) throw Error('Invalid model receipt');
  const folder = path.join(base,pointer.id);
  const bytes = await fs.readFile(path.join(folder,'model.json'));
  if (createHash('sha256').update(bytes).digest('hex') !== pointer.id) throw Error('Model receipt digest differs');
  return {folder,report:JSON.parse(bytes)};
}

async function records() {
  const models = new Map();
  for (const base of [shipped,live]) {
    const dirs = await fs.readdir(base,{withFileTypes:true}).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return [];
    });
    for (const dir of dirs.filter(d => d.isDirectory()).sort((a,b) => a.name.localeCompare(b.name))) {
      const directory = path.join(base,dir.name);
      const current = base === live ? await receipt(directory,'current.json') : {
        folder:directory, report:JSON.parse(await fs.readFile(path.join(directory,'model.json'),'utf8'))};
      if (!current) continue;
      const {report} = current;
      if (dir.name !== report.model.id) throw Error('Model registration identity differs');
      const prior = models.get(dir.name);
      const entry = {contract:report.model, manifest:report.manifestSha256, backends:{}};
      if (prior && prior.manifest === entry.manifest) Object.assign(entry.backends,prior.backends);
      for (const backend of ['acado','acados']) {
        if (base === shipped && await receipt(path.join(live, dir.name), report.manifestSha256+'-'+backend+'.json')) {
          continue;
        }
        const record = report.backends[backend] ? current : base === live ?
            await receipt(directory,report.manifestSha256+'-'+backend+'.json') : undefined;
        if (!record) continue;
        const proof = record.report.backends[backend];
        if (!proof || record.report.manifestSha256 !== entry.manifest || record.report.model.id !== dir.name) {
          throw Error('Incompatible backend receipt: '+dir.name+'/'+backend);
        }
        const stem = backend === 'acados' ? 'solver' : 'acado';
        // The shipped four-wheel reference already occupies the v2 solver WASM slot.
        if (backend === 'acado' && dir.name === 'century-4ws') {
          const original = await fs.readFile(path.join(shipped,'../provenance.json'),'utf8');
          const hashes = JSON.parse(original).hashes;
          if (proof.solverSha256 !== hashes['native/mpc/acado/acado_solver.c'] ||
              proof.integratorSha256 !== hashes['native/mpc/acado/acado_integrator.c']) {
            throw Error('The century-4ws reference differs from its registered production solver');
          }
          continue;
        }
        const asset = path.join(record.folder,backend,stem);
        for (const [ext,hash] of [['mjs',proof.jsSha256],['wasm',proof.wasmSha256]]) {
          if (createHash('sha256').update(await fs.readFile(asset+'.'+ext)).digest('hex') !== hash) {
            throw Error('Model artifact differs from receipt: '+dir.name+'/'+backend);
          }
        }
        entry.backends[backend] = {asset, proof};
      }
      models.set(dir.name,entry);
    }
  }
  return [...models.values()].filter(entry=>entry.backends.acados);
}

export async function publicModels() {
  return (await records()).map(({contract,backends}) => ({model:contract,
    reference:contract.id === 'century-4ws' || Boolean(backends.acado)}));
}

export function modelRegistryPlugin() {
  return {name:'registered-analysis-models',setup(build) {
    build.onLoad({filter:/[\\/]prebuilt[\\/]model-registry\.mjs$/}, async () => {
      const entries = [];
      for (const {contract,backends} of await records()) {
        const chunks = [];
        for (const [key,{asset,proof}] of Object.entries(backends)) {
          chunks.push(JSON.stringify(key)+':{digest:'+JSON.stringify(proof.wasmSha256)+',tolerances:'+JSON.stringify(proof.tolerances??null)+
            ',load:async()=>({factory:(await import('+JSON.stringify(asset+'.mjs')+')).default,'+
            'bytes:await require('+JSON.stringify(path.join(root,'base/worker-binaries.ts'))+').workerBytes(require('+JSON.stringify(asset+'.wasm')+'))})}');
        }
        entries.push('{model:'+JSON.stringify(contract)+',backends:{'+chunks.join(',')+'}}');
      }
      return {contents:'export const registeredModels=['+entries.join(',')+'];',loader:'js',resolveDir:root};
    });
  }};
}
