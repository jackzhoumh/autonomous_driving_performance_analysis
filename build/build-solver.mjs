import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {configuredWasmCompiler, wasmCompilerVersion, wasmInvocation} from '../buildtools/wasm-compiler.mjs';
import {projectDir} from './paths.ts';

const native = path.join(projectDir, 'components/analysis/mpc/native');
const generated = path.resolve(process.env.ANALYSIS_ACADO_GENERATED || path.join(native, 'generated'));
const qp = path.resolve(process.env.ANALYSIS_QPOASES_SOURCE || path.join(projectDir, 'third_party/qpoases/src'));
const output = process.env.ANALYSIS_NATIVE_OUT || path.resolve(native, '../prebuilt');
const compiler = configuredWasmCompiler();
const relative = file => path.relative(projectDir, file).split(path.sep).join('/');
const common = ['-O2', '-ffile-prefix-map=' + projectDir + '=.',
  '-ffile-prefix-map=' + relative(qp) + '=vendor/qpOASES',
  '-ffile-prefix-map=' + relative(generated) + '=native/mpc/acado', '-sDEFAULT_TO_CXX=1',
  ...[generated, qp, path.join(qp, 'INCLUDE'), path.join(qp, 'SRC')].map(dir => '-I' + relative(dir))];
const model = ['acado_integrator.c', 'acado_solver.c', 'acado_qpoases_interface.cpp'].map(file => path.join(generated,file));
model.push(process.env.ANALYSIS_ACADO_BRIDGE || path.join(native,'solver_bridge.cpp'));
const libraries = (await fs.readdir(path.join(qp,'SRC'))).filter(s => s.endsWith('.cpp')).sort().map(s => path.join(qp,'SRC',s));
const linkFlags = ['-sMODULARIZE=1', '-sEXPORT_ES6=1', '-sENVIRONMENT=web,worker,node', '-sALLOW_MEMORY_GROWTH=1',
  '-sFILESYSTEM=0', '-sSTACK_SIZE=2097152', '-sEXPORTED_RUNTIME_METHODS=HEAPF64',
  '-sEXPORTED_FUNCTIONS=_analysis_buffer,_acado_initializeSolver,_acado_initializeNodesByForwardSimulation,_acado_preparationStep,_acado_feedbackStep,_acado_getKKT,_acado_getObjective,_acado_getNWSR'+(process.env.ANALYSIS_ACADO_BRIDGE?',_analysis_buffer_size':'')];
const tmp = await fs.mkdtemp(path.join(os.tmpdir(),'adpa-mpc-'));
const run = (tool, args) => {
  const [command, parameters] = wasmInvocation(tool, args);
  return execFileSync(command, parameters, {cwd: projectDir, stdio: 'inherit'});
};
try {
  const database = [];
  function object(file) {
    const out = path.join(tmp, path.basename(file) + '.o');
    const args = [...common, '-c', relative(file), '-o', out];
    run(compiler,args);
    database.push({directory:projectDir,file,arguments:[compiler,...args]});
    return out;
  }
  const qpObjects = libraries.map(object);
  const archive = path.join(tmp,'libanalysis_qpoases.a');
  const emar = path.join(path.dirname(compiler),process.platform==='win32'?'emar.bat':'emar');
  run(emar,['rcs',archive,...qpObjects]);
  const objects = model.map(object);
  await fs.mkdir(output,{recursive:true});
  run(compiler,[...objects,'-Wl,--whole-archive',archive,'-Wl,--no-whole-archive',
    ...common,...linkFlags,'-o',relative(path.join(output,'acado.mjs'))]);
  if (process.env.ANALYSIS_NATIVE_OUT) {
    await fs.copyFile(archive,path.join(output,'libanalysis_qpoases.a'));
    await fs.writeFile(path.join(output,'compile_commands.json'),JSON.stringify(database,null,2)+'\n');
  }
  const logicalSource = file => file.startsWith(generated+path.sep) ? 'native/mpc/acado/'+path.basename(file) :
    file.startsWith(qp+path.sep) ? 'vendor/qpOASES/'+relative(file).slice(relative(qp).length+1) : 'native/mpc/'+path.basename(file);
  const hashes = Object.fromEntries(await Promise.all([...model,...libraries].map(async file =>
    [logicalSource(file),createHash('sha256').update(await fs.readFile(file)).digest('hex')])));
  const version = wasmCompilerVersion(compiler);
  const dimensions = process.env.ANALYSIS_ACADO_DIMENSIONS ? JSON.parse(process.env.ANALYSIS_ACADO_DIMENSIONS) : {states:7,controls:3,intervals:30,stepSec:.1};
  const record = {compiler:version,model:dimensions,hashes};
  const reference = JSON.parse(await fs.readFile(path.resolve(native,'../prebuilt/provenance.json'),'utf8'));
  if (version.replace(/-git(?= \()/,'') === reference.compiler.replace(/-git(?= \()/,'') &&
      JSON.stringify(hashes) === JSON.stringify(reference.hashes)) record.compiler=reference.compiler;
  await fs.writeFile(path.join(output,'provenance.json'),JSON.stringify(record,null,2)+'\n');
} finally {
  await fs.rm(tmp,{recursive:true,force:true});
}
