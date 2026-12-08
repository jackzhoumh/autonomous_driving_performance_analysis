import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = 'docs/examples/antd';
const bundle = await build({
  absWorkingDir: root,
  entryPoints: [`${directory}/workbench.tsx`],
  outfile: 'workbench.js',
  bundle: true,
  minify: true,
  metafile: true,
  write: false,
  format: 'iife',
  target: ['chrome110', 'edge110'],
  supported: {'inline-script': true},
  define: {'process.env.NODE_ENV': '"production"'},
  legalComments: 'inline',
});

// Include the archived license for each npm package that contributed emitted code.
const {npm} = JSON.parse(await readFile(path.join(root, 'third_party/manifest.json'), 'utf8'));
const packages = new Map(npm.map(pkg => [`${pkg.name}@${pkg.version}`, pkg]));
const directories = new Set();
for (const [input, usage] of Object.entries(bundle.metafile.outputs['workbench.js'].inputs)) {
  const packageRoot = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input)?.[1];
  if (packageRoot && usage.bytesInOutput) directories.add(packageRoot);
}
const notices = new Map();
for (const packageRoot of [...directories].sort()) {
  const {name, version} = JSON.parse(await readFile(path.join(root, packageRoot, 'package.json'), 'utf8'));
  const key = `${name}@${version}`;
  if (notices.has(key)) continue;
  const pkg = packages.get(key);
  if (!pkg) throw new Error(`Missing archived package ${key}`);
  const license = path.join(root, 'third_party', pkg.sourceDirectory, '../LICENSE');
  notices.set(key, `${key}\n${await readFile(license, 'utf8')}`);
}
const noticeText = [...notices.values()].join('\n\n').replaceAll('&', '&amp;').replaceAll('<', '&lt;');
const shell = await readFile(path.join(root, directory, 'template.html'), 'utf8');
const output = shell.replace('<!-- APP_BUNDLE -->', () =>
  `<script>${bundle.outputFiles[0].text}</script>\n` +
  `  <template id="third-party-notices"><pre>${noticeText}</pre></template>`);
await writeFile(path.join(root, directory, 'index.html'), output);
console.log(`${directory}/index.html (${Buffer.byteLength(output)} bytes)`);
