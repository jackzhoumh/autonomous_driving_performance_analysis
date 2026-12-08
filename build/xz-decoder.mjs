import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {readFile, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {wasmToolchain} from '../buildtools/wasm-compiler.mjs';

const require = createRequire(import.meta.url);
const directory = new URL('../third_party/xz-decompress/prebuilt/', import.meta.url);
const artifact = new URL('decoder.generated.js', directory);
const receipt = JSON.parse(await readFile(new URL('source.json', directory), 'utf8'));
const sum = bytes => createHash('sha256').update(bytes).digest('hex');

async function upstreamBinary() {
  const source = await readFile(require.resolve('xz-decompress'), 'utf8');
  const matches = [...source.matchAll(/data:application\/wasm;base64,([A-Za-z0-9+/=]+)/g)];
  if (matches.length !== 1) throw Error('Expected one embedded XZ decoder');
  const bytes = Buffer.from(matches[0][1], 'base64');
  if (sum(bytes) !== receipt.inputSha256) throw Error('Upstream XZ decoder digest differs');
  return bytes;
}

/** Normal builds read two locked inputs and need no Binaryen installation. */
export async function verifyDecoder() {
  await upstreamBinary();
  if (sum(await readFile(artifact)) !== receipt.outputSha256) throw Error('JavaScript XZ decoder digest differs');
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [bin, output] = process.argv.slice(2);
  if (!bin || process.argv.length > 4) throw Error('Supply the pinned Binaryen bin directory and optional output path');
  const run = (tool, args, input) => {
    const name = process.platform === 'win32' ? tool + '.exe' : tool;
    const result = spawnSync(path.join(bin, name), args, {input, maxBuffer: 8 * 1024 * 1024});
    if (result.status !== 0) throw result.error || Error(result.stderr.toString());
    return result.stdout;
  };
  if (receipt.toolRevision !== wasmToolchain.binaryenRevision ||
      !run('wasm2js', ['--version']).toString().includes(receipt.toolRevision.slice(0, 9))) {
    throw Error('Expected the locked Binaryen revision ' + wasmToolchain.binaryenRevision);
  }
  const wat = run('wasm-dis', ['-'], await upstreamBinary());
  const js = run('wasm2js', ['-', '-O'], wat);
  if (sum(js) !== receipt.outputSha256) throw Error('Regenerated XZ decoder differs from source.json');
  await writeFile(output ? path.resolve(output) : fileURLToPath(artifact), js);
}
