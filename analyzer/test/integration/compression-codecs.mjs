import { brotliCompressSync, constants, gzipSync, zstdCompressSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import lzma from 'lzma-native';
import { compressXz } from '../../../build/release-compression.mjs';

export const candidates = Object.entries({
  gzip: [1, 6, 9],
  bzip2: [1, 9],
  brotli: [6, 9, 11],
  zstd: [3, 19, 22],
  xz: [1, 3, 6, 9, '9e'],
  lzma1: [6, '9e', 'tuned']
}).flatMap(([family, levels]) => levels.map((level) => ({ family, level, name: family + '-' + level })));

export const decoderModules = {
  gzip: 'export async function expand(b){return new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer())}',
  bzip2:
    'import bz from "seek-bzip";import {Buffer} from "buffer";export function expand(b,n){return new Uint8Array(bz.decode(b,n))}',
  brotli: 'import {decompress} from "brotli/decompress";export function expand(b,n){return decompress(b,n)}',
  zstd: 'import {decompress} from "fzstd";export function expand(b,n){return decompress(b,new Uint8Array(n))}',
  lzma1:
    'import lzma from "js-lzma";export function expand(b,n){let i=0,p=0;const out=new Uint8Array(n);lzma.decompressFile({size:b.length,readByte(){if(i>=b.length)throw Error("Truncated input");return b[i++]}},{writeByte(v){if(p>=n)throw Error("Output overflow");out[p++]=v}});if(p!==n)throw Error("Output length");return out}'
};

async function encode({ family, level }, data) {
  const preset = level === '9e' ? (9 | lzma.PRESET_EXTREME) >>> 0 : level;
  switch (family) {
    case 'xz':
      return compressXz(data, preset);
    case 'gzip':
      return gzipSync(data, { level });
    case 'brotli':
      return brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: level } });
    case 'zstd':
      return zstdCompressSync(data, { params: { [constants.ZSTD_c_compressionLevel]: level } });
    case 'lzma1': {
      const options =
        level === 'tuned'
          ? {
              dictSize: Math.min(4 << 20, Math.max(4096, 2 ** Math.ceil(Math.log2(data.length)))),
              lc: 3,
              lp: 0,
              pb: 0,
              mode: lzma.MODE_NORMAL,
              mf: lzma.MF_BT4,
              niceLen: 64,
              depth: 0
            }
          : { preset };
      return buffer(
        Readable.from([data]).pipe(lzma.createStream('aloneEncoder', { ...options, synchronous: true }))
      );
    }
    default:
      throw Error('Unsupported benchmark codec');
  }
}

export async function encoderVersions(root) {
  const versions = {
    liblzma: lzma.versionString(),
    python: spawnSync('python3', ['--version'], { encoding: 'utf8' }).stdout?.trim()
  };
  for (const name of ['lzma-native', 'xz-decompress', 'js-lzma', 'brotli', 'fzstd', 'seek-bzip']) {
    versions[name] = JSON.parse(
      await fs.readFile(path.join(root, 'node_modules', name, 'package.json'), 'utf8')
    ).version;
  }
  return versions;
}

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

export async function measureEncoding(candidate, directory) {
  if (candidate.family === 'bzip2') {
    // Python's standard library supplies the encoder. Account for its process, including RSS.
    const script = [
      'import bz2,json,pathlib,sys,time,hashlib',
      'p=pathlib.Path(sys.argv[1]); names=["gate","business"]; src=[(p/(n+".raw")).read_bytes() for n in names]',
      'start=time.perf_counter(); cpu=time.process_time()',
      'out=[bz2.compress(v,compresslevel=int(sys.argv[2])) for v in src]',
      'elapsed=(time.perf_counter()-start)*1000; used=(time.process_time()-cpu)*1000',
      'try:',
      ' import resource',
      ' rss=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/(1048576 if sys.platform=="darwin" else 1024)',
      'except ImportError: rss=None',
      'for n,v in zip(names,out): (p/(n+".packed")).write_bytes(v)',
      'print(json.dumps(dict(wallMs=elapsed,cpuMs=used,rssMiB=rss,hashes=[hashlib.sha256(v).hexdigest() for v in out])))'
    ].join('\n');
    const p = spawnSync('python3', ['-c', script, directory, String(candidate.level)], { encoding: 'utf8' });
    if (p.error || p.status !== 0) throw p.error ?? Error(p.stderr);
    return JSON.parse(p.stdout);
  }
  const files = ['gate', 'business'],
    source = await Promise.all(files.map((k) => fs.readFile(path.join(directory, k + '.raw'))));
  const started = performance.now(),
    cpu = process.cpuUsage(),
    packed = [];
  for (const part of source) packed.push(await encode(candidate, part));
  const wallMs = performance.now() - started,
    used = process.cpuUsage(cpu);
  const rssMiB = process.resourceUsage().maxRSS / 1024;
  await Promise.all(files.map((k, i) => fs.writeFile(path.join(directory, k + '.packed'), packed[i])));
  return { wallMs, cpuMs: (used.user + used.system) / 1000, rssMiB, hashes: packed.map(sha256) };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const candidate = candidates.find((c) => c.name === process.argv[2]);
  if (!candidate) throw Error('Unknown compression candidate');
  console.log(JSON.stringify(await measureEncoding(candidate, process.argv[3])));
}
