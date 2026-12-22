import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {root} from '../buildtools/host.mjs';
import {configuredWasmCompiler, wasmCompilerVersion, wasmInvocation} from '../buildtools/wasm-compiler.mjs';

const name = process.argv[2];
if (!['zip','record','proto'].includes(name)) throw Error('Expected zip, record or proto');
const work = await fs.mkdtemp(path.join(os.tmpdir(),'adpa-codec-'));
const output = path.resolve(process.env.ANALYSIS_NATIVE_OUT ?? path.join(root,'components',name==='zip'?'conversion':'recording','prebuilt'));
await fs.mkdir(output,{recursive:true});
const sourceDirectory = library => path.join(root, 'third_party', library);
const src = library => path.join(sourceDirectory(library), 'src');
const emcc = name === 'proto' ? null : configuredWasmCompiler();
const exe = (name) => path.isAbsolute(emcc) ? path.join(path.dirname(emcc),name+(process.platform==='win32'?'.bat':'')) : name;
const run = (bin, args, env = {}) => {
  const [command, parameters] = wasmInvocation(bin, args);
  return execFileSync(command, parameters, {cwd: work, stdio: 'inherit', env: {...process.env, ...env}});
};
const hash = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
const portablePath = directory => directory.split(path.sep).join('/');
const versions = {}, inputs = {};
async function cmake(dir,source,flags,target) {
  const dest = path.join(work,dir);
  run(exe('emcmake'),['cmake','-S',source,'-B',dest,'-DCMAKE_BUILD_TYPE=Release',...flags]);
  run('cmake',['--build',dest,'--parallel','4','--target',target]);
  return dest;
}
try {
  let files;
  if (name === 'proto') {
    const go = process.env.ANALYSIS_GO ?? 'go';
    const source = path.join(root,'components/recording/native/proto');
    for (const f of ['go.mod','go.sum','main.go']) await fs.copyFile(path.join(source,f),path.join(work,f));
    const libraries = ['protocompile', 'protobuf-go', 'go-golang.org--x--sync'];
    const modfile = path.join(work,'go.mod');
    await fs.mkdir(path.join(work, 'deps'));
    for (const library of libraries) {
      const descriptor = await fs.readFile(path.join(sourceDirectory(library), 'source.json'), 'utf8');
      const {goModule, version} = JSON.parse(descriptor);
      // Go retains module replacements in build metadata even with -trimpath.
      const localModule = 'deps/' + library;
      await fs.symlink(src(library), path.join(work, localModule), process.platform === 'win32' ? 'junction' : 'dir');
      await fs.appendFile(modfile, `\nreplace ${goModule} => ./${localModule}\n`);
      inputs[goModule] = version;
    }
    const env = {GOPROXY:'off',GOTOOLCHAIN:'local',GOOS:'js',GOARCH:'wasm',
      GOCACHE:path.join(work,'cache'),GOPATH:path.join(work,'gopath')};
    run(go,['build','-buildvcs=false','-trimpath','-ldflags=-s -w','-o',path.join(work,'protocompile.wasm'),'.'],env);
    const goroot = execFileSync(go,['env','GOROOT'],{encoding:'utf8'}).trim();
    await fs.copyFile(path.join(goroot,'lib/wasm/wasm_exec.js'),path.join(work,'wasm_exec.js'));
    versions.go = execFileSync(go,['version'],{encoding:'utf8'}).trim();
    inputs.bridge = await hash(path.join(source,'main.go'));
    files = ['wasm_exec.js','protocompile.wasm'];
  } else {
    const options=['--no-entry','-O2','-sMODULARIZE=1','-sEXPORT_ES6=1','-sENVIRONMENT=web,worker',
      '-sALLOW_MEMORY_GROWTH=1','-sFILESYSTEM=0','-sDYNAMIC_EXECUTION=0'];
    versions.emcc = wasmCompilerVersion(emcc);
    if (name==='zip') {
      const zlib = path.join(work,'zlib-install'), libzip = path.join(work,'zip-install');
      await cmake('zlib',src('zlib'),['-DCMAKE_INSTALL_PREFIX='+zlib,'-DZLIB_BUILD_EXAMPLES=OFF'],'install');
      await cmake('zip',src('libzip'),['-DCMAKE_INSTALL_PREFIX='+libzip,'-DBUILD_SHARED_LIBS=OFF',
        ...['BUILD_TOOLS','BUILD_EXAMPLES','BUILD_DOC','BUILD_REGRESS','ENABLE_BZIP2','ENABLE_LZMA','ENABLE_ZSTD',
          'ENABLE_OPENSSL','ENABLE_GNUTLS','ENABLE_MBEDTLS'].map(key=>'-D'+key+'=OFF'),
        '-DZLIB_LIBRARY='+path.join(zlib,'lib/libz.a'),'-DZLIB_INCLUDE_DIR='+path.join(zlib,'include')],'install');
      const bridge=path.join(root,'components/conversion/native/zip_bridge.c');
      inputs.bridge=await hash(bridge);inputs.libzip='1.12.1';inputs.zlib='1.3.1';
      run(emcc,[bridge,'-I'+path.join(libzip,'include'),path.join(libzip,'lib/libzip.a'),path.join(zlib,'lib/libz.a'),
        '-Wl,--wrap=zip_secure_random',...options,'-sASYNCIFY=1','-sINCOMING_MODULE_JS_API=wasmBinary,printErr',
        '-sEXPORTED_RUNTIME_METHODS=ccall','-sEXPORTED_FUNCTIONS=_adpa_zip_open,_adpa_zip_add,_zip_close,_zip_discard,_zip_strerror',
        '-o','conversion_zip.mjs']);
      files=['conversion_zip.mjs','conversion_zip.wasm'];
    } else {
      const pb=src('protobuf-cpp');
      const sourceMaps = [root, work].map(directory => '-ffile-prefix-map=' + portablePath(directory) + '=.');
      const cxxFlags = sourceMaps.map(flag => JSON.stringify(flag)).join(' ');
      const lib=await cmake('protobuf',pb,['-Dprotobuf_BUILD_TESTS=OFF','-Dprotobuf_BUILD_PROTOC_BINARIES=OFF',
        '-Dprotobuf_BUILD_SHARED_LIBS=OFF','-Dprotobuf_WITH_ZLIB=OFF','-DCMAKE_CXX_FLAGS='+cxxFlags],'libprotobuf');
      const bridge=path.join(root,'components/recording/native/cyber/record_codec.cc');
      inputs.bridge=await hash(bridge);inputs.protobuf='3.21.12';
      run(exe('em++'),['-std=c++17',...sourceMaps,portablePath(bridge),'-I'+portablePath(path.join(pb,'src')),path.join(lib,'libprotobuf.a'),...options,
        '-sINCOMING_MODULE_JS_API=wasmBinary,print,printErr','-sEXPORTED_RUNTIME_METHODS=ccall,HEAPU8,HEAPU32',
        '-sEXPORTED_FUNCTIONS=_malloc,_free,_adpa_zstd_frame,_adpa_read_chunk,_adpa_spans,_adpa_begin_chunk,_adpa_add_message,_adpa_chunk_bytes,_adpa_chunk_size,_adpa_schema,_adpa_free_schema,_adpa_validate',
        '-o','record_codec.mjs']);
      files=['record_codec.mjs','record_codec.wasm'];
    }
  }
  const buildPaths = new Set([root, work, portablePath(root), portablePath(work)]);
  const hashes = Object.fromEntries(await Promise.all(files.map(async file => {
    const bytes = await fs.readFile(path.join(work, file));
    if ([...buildPaths].some(directory => bytes.includes(directory))) {
      throw Error(`Local build path embedded in ${file}`);
    }
    return [file, createHash('sha256').update(bytes).digest('hex')];
  })));
  for (const file of files) await fs.copyFile(path.join(work,file),path.join(output,file));
  await fs.writeFile(path.join(output,name+'-provenance.json'),JSON.stringify({versions,inputs,hashes},null,2)+'\n');
} finally { await fs.rm(work,{recursive:true,force:true}); }
