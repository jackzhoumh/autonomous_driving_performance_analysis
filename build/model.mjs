import {createHash} from 'node:crypto';
import {execFileSync, spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {root, host, pythonCommand, outputRoot} from '../buildtools/host.mjs';
import {configuredWasmCompiler, wasmInvocation} from '../buildtools/wasm-compiler.mjs';
import {validateModel} from '../components/analysis/mpc/model-contract.ts';

const {values: args} = parseArgs({options:Object.fromEntries(
  ['manifest','backend','framework-source','model-script','generated-dir','toolkit-source',
   'acado-generator','wasm-sdk','emcc','python','output','renderer'].map(k => [k,{type:'string'}]))});
if (!args.manifest || !['acados','acado','both'].includes(args.backend ?? 'both')) {
  throw Error('Usage: npm run build:model -- --manifest <model.json> --backend acados|acado|both');
}
const manifestFile = path.resolve(args.manifest);
const folder = path.dirname(manifestFile);
const spec = JSON.parse(await fs.readFile(manifestFile, 'utf8'));
const {acado, acados, ...contract} = spec;
validateModel(contract);
const dest = path.resolve(args.output ?? path.join(outputRoot,'models',contract.id));
await fs.mkdir(dest,{recursive:true});
const stage = await fs.mkdtemp(path.join(dest,'.staging-'));
const work = await fs.mkdtemp(path.join(os.tmpdir(),'adpa-model-'));
const native = path.join(root,'components/analysis/mpc/native');
const sha = value => createHash('sha256').update(value).digest('hex');
const digest = async filename => sha(await fs.readFile(filename));
const report = {model:contract, manifestSha256:await digest(manifestFile), backends:{}};
const emcc = configuredWasmCompiler(args.emcc);
function run(command, argv, cwd = work, env = {}) {
  const [executable, parameters] = wasmInvocation(command, argv);
  const result = spawnSync(executable, parameters, {cwd,stdio:'inherit',env:{...process.env,...env}});
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(command + ' failed: ' + result.status);
}
// Tera 2 parses the whole glob before rendering a single-phase solver.
// Change only our temporary template tree, leaving caller-supplied tools alone.
async function prepareTeraTemplates(framework) {
  const templates = path.join(framework, 'interfaces/acados_template/acados_template/c_templates_tera');
  for (const file of await fs.readdir(templates, {recursive: true, withFileTypes: true})) {
    if (!file.isFile()) continue;
    const filename = path.join(file.parentPath, file.name);
    // MATLAB and multi-phase generators use the removed concat filter.
    if (['acados_mex_set.in.c', 'acados_solver_sfun.in.c', 'make_sfun.in.m',
         'main_multi.in.c', 'acados_multi_solver.in.c'].includes(file.name)) {
      await fs.unlink(filename);
      continue;
    }
    const original = await fs.readFile(filename, 'utf8');
    const adapted = original
        .replace(/\bis (?:not )?(?:containing|starting_with)\((?!pat=)/g, '$&pat=')
        .replaceAll('replace(from="\\",', 'replace(from="\\\\",');
    if (original !== adapted) await fs.writeFile(filename, adapted);
  }
}
async function acadosSdk(framework) {
  if (args['wasm-sdk']) return path.resolve(args['wasm-sdk']);
  const prefix = path.join(work,'sdk');
  const build = path.join(work,'build-sdk');
  const emcmake = path.isAbsolute(emcc) ? path.join(path.dirname(emcc),'emcmake') : 'emcmake';
  run(emcmake,['cmake','-S',framework,'-B',build,'-DBLASFEO_TARGET=GENERIC','-DHPIPM_TARGET=GENERIC',
    '-DBUILD_SHARED_LIBS=OFF','-DACADOS_WITH_OPENMP=OFF','-DCMAKE_BUILD_TYPE=Release','-DCMAKE_INSTALL_PREFIX='+prefix,
    '-DCMAKE_C_FLAGS=-ffile-prefix-map='+framework+'=acados','-DCMAKE_CXX_FLAGS=-ffile-prefix-map='+framework+'=acados']);
  run('cmake',['--build',build,'--parallel','4','--target','install']);
  return prefix;
}
async function buildB() {
  if (!acados) throw Error('Missing acados configuration');
  const suppliedFramework = path.resolve(args['framework-source'] ?? process.env.ACADOS_SOURCE_DIR ??
      (acados.frameworkSource ? path.resolve(folder, acados.frameworkSource) : path.join(root,'third_party/acados/src')));
  // acados CMake writes link_libs.json into the source tree during configuration.
  // Isolate those writes from the user's checkout and from the archived sources.
  const framework = path.join(work,'framework');
  if (args['wasm-sdk']) {
    await fs.mkdir(path.join(framework,'lib'),{recursive:true});
    await fs.cp(path.join(suppliedFramework,'interfaces/acados_template'),path.join(framework,'interfaces/acados_template'),{recursive:true});
    const optional = ['openmp','qpoases','daqp','qpdunes','osqp','clarabel','hpmpc','ooqp'];
    await fs.writeFile(path.join(framework,'lib/link_libs.json'),JSON.stringify(Object.fromEntries(optional.map(k=>[k,'']))));
  } else {
    await fs.cp(suppliedFramework,framework,{recursive:true,verbatimSymlinks:true,
      filter:file=>!['.git','__pycache__','build'].includes(path.basename(file))});
  }
  const sdk = await acadosSdk(framework);
  const target = path.join(stage,'acados');
  await fs.mkdir(target);
  if (args['generated-dir'] && args['model-script']) throw Error('Choose one acados source input');
  const supplied = args['generated-dir'] ?? (!args['model-script'] && acados.generatedDirectory);
  let src = supplied ? path.resolve(folder,supplied) : path.join(work,'generated');
  const provenance = {bridgeSha256:await digest(path.join(native,'acados_bridge.c')),sources:{}, libraries:{}};
  if (!supplied) {
    const generator = path.resolve(folder,args['model-script'] ?? acados.modelScript);
    await fs.mkdir(src);
    provenance.generatorSha256 = await digest(generator);
    let renderer = args.renderer ?? process.env.TERA_PATH;
    if (!renderer) {
      const tools = JSON.parse(await fs.readFile(path.join(root,'third_party/tera-renderer/source.json'),'utf8'));
      const binary = tools.hostTools[host];
      if (!binary) throw Error('No archived Tera renderer for '+host);
      renderer = path.join(root,'third_party',binary.localArchive);
      if (await digest(renderer) !== binary.sha256) throw Error('Template renderer digest mismatch');
      if (tools.version === '0.3.0') await prepareTeraTemplates(framework);
    }
    provenance.rendererSha256 = await digest(renderer);
    const python = args.python ?? process.env.ACADOS_PYTHON ?? execFileSync(pythonCommand,
      [path.join(root,'buildtools/prepare-model-python.py')],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','inherit']}).trim();
    run(python,[generator],work,{
      ACADOS_SOURCE_DIR:framework, ADPA_MODEL_OUTPUT:src,
      TERA_PATH:renderer, PYTHONDONTWRITEBYTECODE:'1',
      MPLCONFIGDIR:path.join(work,'matplotlib'),
      PYTHONPATH:[path.join(framework,'interfaces/acados_template'),process.env.PYTHONPATH].filter(Boolean).join(path.delimiter),
    });
  }
  const jsonName = acados.description ?? 'model.json';
  const generated = JSON.parse(await fs.readFile(path.join(src,jsonName),'utf8'));
  const prefix = generated.name;
  if (!/^[a-zA-Z_]\w*$/.test(prefix)) throw Error('Invalid generated C prefix');
  const dims = generated.dims;
  for (const [key,count] of Object.entries({nx:contract.states.length,nu:contract.controls.length,
      np:contract.parameters.length,ny:contract.stageOutputs.length,ny_e:contract.terminalOutputs.length,N:contract.timeGrid.length-1})) {
    if (dims[key] !== count) throw Error('Generated dimension differs from registered '+key);
  }
  if (generated.solver_options.qp_solver !== 'FULL_CONDENSING_HPIPM' && generated.solver_options.qp_solver !== 'PARTIAL_CONDENSING_HPIPM') {
    throw Error('The registered B backend requires HPIPM');
  }
  const intervals = generated.solver_options.time_steps;
  if (!Array.isArray(intervals) || intervals.length !== dims.N || intervals.some((t,i) =>
      Math.abs(t-(contract.timeGrid[i+1]-contract.timeGrid[i])) > 1e-10)) throw Error('Generated time grid differs');
  const header = 'acados_solver_'+prefix+'.h';
  await fs.writeFile(path.join(work,'adpa_model.h'),
    '#include "'+header+'"\n#define MODEL_PREFIX '+prefix+'\n#define MODEL_N '+dims.N+'\n#define MODEL_NP '+dims.np+'\n');
  const listed = [...new Set(['acados_solver_'+prefix+'.c',...generated.external_function_files_model,
    ...generated.external_function_files_ocp])];
  const sources = [];
  for (const name of listed) {
    if (!name.endsWith('.c') || path.isAbsolute(name) || name.split(/[\\/]/).includes('..')) throw Error('Invalid generated source path');
    const file = path.join(src,name);
    provenance.sources[name] = await digest(file);
    sources.push(file);
  }
  for (const name of ['acados','hpipm','blasfeo']) provenance.libraries[name] = await digest(path.join(sdk,'lib','lib'+name+'.a'));
  const inc = path.join(sdk,'include');
  run(emcc,[...sources,path.join(native,'acados_bridge.c'),...[
    src,work,inc,path.join(inc,'acados'),path.join(inc,'hpipm/include'),path.join(inc,'blasfeo/include')
  ].map(dir=>'-I'+dir),'-ffile-prefix-map='+src+'=generated','-ffile-prefix-map='+native+'=bridge',
    '-L'+path.join(sdk,'lib'),'-lacados','-lhpipm','-lblasfeo','-O2','--no-entry',
    '-sMODULARIZE=1','-sEXPORT_ES6=1','-sENVIRONMENT=web,worker','-sALLOW_MEMORY_GROWTH=1',
    '-sFILESYSTEM=0','-sEMULATE_FUNCTION_POINTER_CASTS=1','-sDYNAMIC_EXECUTION=0','-sINCOMING_MODULE_JS_API=wasmBinary,print,printErr',
    '-sEXPORTED_RUNTIME_METHODS=HEAPF64','-sEXPORTED_FUNCTIONS=_malloc,_free,_adpa_create,_adpa_destroy,_adpa_set,_adpa_get,_adpa_precompute,_adpa_step,_adpa_objective,_adpa_residual,_adpa_residual_value',
    '-o',path.join(target,'solver.mjs')]);
  report.backends.acados = {...provenance, dimensions:dims, solver:generated.solver_options.qp_solver,
    tolerances:['stat','eq','ineq','comp'].map(key=>generated.solver_options['nlp_solver_tol_'+key])};
}
async function buildA() {
  if (!acado) throw Error('Missing ACADO reference configuration');
  const registered = path.join(root,'third_party/acado');
  let toolkit = path.resolve(args['toolkit-source'] ?? process.env.ACADO_TOOLKIT_SOURCE ??
    path.join(registered,'src'));
  const generator = path.resolve(folder,args['acado-generator'] ?? acado.generator);
  const hash = await digest(generator);
  if (acado.sourceSha256 && hash !== acado.sourceSha256) throw Error('ACADO generator digest differs from model registration');
  const local = path.join(work,path.basename(generator));
  await fs.copyFile(generator,local);
  let hostBuild = path.join(toolkit,'build');
  if (!await fs.stat(path.join(hostBuild,'lib')).then(s=>s.isDirectory(),()=>false)) {
    hostBuild = path.join(work,'acado-build');
    // Apply the registered CMake compatibility patches to a private copy.
    if (toolkit === path.join(registered, 'src')) {
      const metadata = JSON.parse(await fs.readFile(path.join(registered, 'source.json'), 'utf8'));
      const copy = path.join(work, 'acado-source');
      await fs.cp(toolkit, copy, {recursive: true, verbatimSymlinks: true});
      for (const patch of metadata.buildPatches ?? []) {
        const file = path.join(registered, patch.file);
        if (await digest(file) !== patch.sha256) throw Error('ACADO patch digest differs');
        run('git', ['apply', '--no-index', '--', file], copy);
      }
      toolkit = copy;
    }
    run('cmake',['-S',toolkit,'-B',hostBuild,'-DACADO_WITH_EXAMPLES=OFF','-DCMAKE_BUILD_TYPE=Release']);
    run('cmake',['--build',hostBuild,'--parallel','4','--target','acado_toolkit_s']);
  }
  const lib = path.join(hostBuild,'lib');
  const exe = path.join(work,'generate'+(process.platform==='win32'?'.exe':''));
  run(process.env.CXX ?? 'c++',['-std=c++11','-O2','-DACADO_CMAKE_BUILD','-DACADO_HAS_CXX11',
    ...[toolkit,path.join(toolkit,'acado'),path.join(toolkit,'external_packages'),path.join(toolkit,'external_packages/qpOASES-3.2.0/include'),hostBuild].map(d=>'-I'+d),
    local,'-L'+lib,'-Wl,-rpath,'+lib,'-lacado_toolkit_s','-lacado_casadi','-lacado_qpoases','-lacado_csparse','-o',exe]);
  run(exe,[]);
  const generated = path.join(work,acado.exportDirectory);
  const header = await fs.readFile(path.join(generated,'acado_common.h'),'utf8');
  const dimensions = {states:contract.states.length,controls:contract.controls.length,
    intervals:contract.timeGrid.length-1,stepSec:contract.timeGrid[1]};
  for (const [name, value] of Object.entries({NX:dimensions.states,NU:dimensions.controls,N:dimensions.intervals,
    NY:contract.stageOutputs.length,NYN:contract.terminalOutputs.length,NOD:contract.parameters.length})) {
    const actual = new RegExp('#define\\s+ACADO_'+name+'\\s+(\\d+)').exec(header);
    if (!actual || Number(actual[1]) !== value) throw Error('ACADO dimension differs: '+name);
  }
  const fields = ['x','u','od','y','yN','W','WN','x0','lbValues','ubValues','lbAValues','ubAValues'];
  const present = fields.map(f=>new RegExp('real_t\\s+'+f+'\\s*\\[').test(header));
  const referenceBridge = path.join(work,'registered_reference.cpp');
  const cases = (size) => fields.map((f,i)=>'case '+i+': return '+(present[i] ?
    (size?'sizeof(acadoVariables.'+f+')/sizeof(real_t)':'acadoVariables.'+f) : (size?'0':'nullptr'))+';').join('\n');
  await fs.writeFile(referenceBridge,'extern "C" {\n#include "acado_common.h"\nACADOvariables acadoVariables;\nACADOworkspace acadoWorkspace;\n'+
    'real_t* analysis_buffer(int i){switch(i){'+cases(false)+'default:return nullptr;}}\n'+
    'int analysis_buffer_size(int i){switch(i){'+cases(true)+'default:return 0;}}\n}\n');
  const target = path.join(stage,'acado');
  run(process.execPath,['--import','tsx','build/build-solver.mjs'],root,{ANALYSIS_ACADO_GENERATED:generated,
    ANALYSIS_NATIVE_OUT:target,ANALYSIS_EMCC_MPC:emcc, ANALYSIS_ACADO_BRIDGE:referenceBridge, ANALYSIS_ACADO_DIMENSIONS:JSON.stringify(dimensions)});
  report.backends.acado = {generatorSha256:hash, solverSha256:await digest(path.join(generated,'acado_solver.c')),
    integratorSha256:await digest(path.join(generated,'acado_integrator.c'))};
}
try {
  if (args.backend !== 'acado') await buildB();
  if (args.backend !== 'acados') await buildA();
  for (const [name, metadata] of Object.entries(report.backends)) {
    const stem = name === 'acado' ? 'acado' : 'solver';
    metadata.wasmSha256 = await digest(path.join(stage,name,stem+'.wasm'));
    metadata.jsSha256 = await digest(path.join(stage,name,stem+'.mjs'));
  }
  const contents = JSON.stringify(report,null,2)+'\n';
  const id = sha(contents);
  await fs.writeFile(path.join(stage,'model.json'),contents);
  try { await fs.rename(stage,path.join(dest,id)); }
  catch (error) { if (!['EEXIST','ENOTEMPTY'].includes(error.code)) throw error; }
  async function pointToReceipt(name) {
    const pointer = path.join(dest,path.basename(stage)+'-'+name);
    await fs.writeFile(pointer,JSON.stringify({id})+'\n');
    await fs.rename(pointer,path.join(dest,name));
  }
  // Independent registrations of A and B can complete concurrently. Only
  // combine receipts made with the same manifest, including its input mapping.
  for (const name of Object.keys(report.backends)) {
    await pointToReceipt(report.manifestSha256+'-'+name+'.json');
  }
  await pointToReceipt('current.json');
  console.log('Registered '+contract.id+' '+id);
} finally {
  await fs.rm(work,{recursive:true,force:true});
  await fs.rm(stage,{recursive:true,force:true});
}
