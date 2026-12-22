import {execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {mapDom} from '../../build/dom-names.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const releaseFile = path.join(root, 'index.html');
const manifestFile = path.join(root, 'deploy', 'pages', 'manifest.json');
const output = path.join(root, 'out', 'pages');
const sourcePaths = [
  'LICENSE', 'THIRD_PARTY_NOTICES.md', 'LICENSES',
  '.npmrc', 'package.json', 'package-lock.json', 'tsconfig.json', 'analyzer/app',
  'analyzer/common', 'analyzer/session', 'analyzer/webui', 'analyzer/workers', 'base',
  'build', 'buildtools', 'components', 'config', 'third_party', 'tools/catalog', 'tools/vendor', 'ui',
];

function digest(algorithm, bytes) {
  return createHash(algorithm).update(bytes).digest('hex');
}

function git(args) {
  return execFileSync('git', ['--no-optional-locks', ...args, '--', ...sourcePaths], {cwd: root});
}

function stagedSource() {
  const entries = git(['ls-files', '--stage', '-z']);
  if (!entries.length) throw new Error('Stage the release sources in Git first.');
  const changed = git(['diff', '--no-ext-diff', '--name-only', '-z']);
  const untracked = git(['ls-files', '--others', '--exclude-standard', '-z']);
  return {sha256: digest('sha256', entries), clean: !changed.length && !untracked.length};
}

function passwordlessCredentials(html) {
  const marker = `<script id="${mapDom('sealedRelease')}" type="application/json">`;
  const offset = html.indexOf(marker);
  if (offset < 0) return undefined;
  const start = offset + marker.length;
  const end = html.indexOf('</script>', start);
  if (end < 0) return undefined;
  try {
    const release = JSON.parse(html.slice(start, end))?.release;
    if (release?.mascot !== undefined) return undefined;
    const credentials = release?.credentials;
    if (credentials?.page?.passwordless === true && credentials?.settings?.passwordless === true) {
      return credentials;
    }
  } catch {
    // A malformed packet is ineligible for repository publication.
  }
  return undefined;
}

async function verifyRepositoryRelease() {
  if (!(await fs.lstat(releaseFile)).isFile()) throw new Error('index.html must be a regular file.');
  const html = await fs.readFile(releaseFile);
  const text = html.toString('utf8');
  const credentials = passwordlessCredentials(text);
  if (!credentials) throw new Error('Repository index.html requires passwordless page and settings.');
  const {verifyReleaseShells} = await import('../../build/release-shell.mjs');
  verifyReleaseShells(text);
  const {emptyPasswordMaterial} = await import('../../components/security/format.ts');
  for (const scope of ['page', 'settings']) {
    const material = await emptyPasswordMaterial(scope, credentials[scope]);
    material.fill(0);
  }
  return html;
}

async function register(source) {
  if (!source.clean) throw new Error('Stage the release input changes before registering its HTML.');
  const html = await verifyRepositoryRelease();
  const manifest = {format: 1, sourceSha256: source.sha256, htmlSha512: digest('sha512', html)};
  const directory = path.dirname(manifestFile);
  await fs.mkdir(directory, {recursive: true});
  const temporary = await fs.mkdtemp(path.join(directory, '.manifest-'));
  try {
    const staged = path.join(temporary, 'manifest.json');
    await fs.writeFile(staged, JSON.stringify(manifest, null, 2) + '\n');
    await fs.rename(staged, manifestFile);
  } finally {
    await fs.rm(temporary, {recursive: true, force: true});
  }
  console.log(`Registered index.html (${html.length} bytes, SHA-512 ${manifest.htmlSha512})`);
}

async function reusableRelease(source) {
  if (process.env.CONTROL_ANALYSIS_PAGE_PASSWORD || process.env.CONTROL_ANALYSIS_SETTINGS_PASSWORD) {
    return {reason: 'a deployment password is configured'};
  }
  if (!source.clean) return {reason: 'release inputs differ from the Git index'};
  let manifest;
  try {
    manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {reason: 'release manifest is missing'};
    if (error instanceof SyntaxError) return {reason: 'release manifest is invalid'};
    throw error;
  }
  if (manifest?.format !== 1 || !/^[a-f0-9]{64}$/.test(manifest.sourceSha256) ||
      !/^[a-f0-9]{128}$/.test(manifest.htmlSha512)) return {reason: 'release manifest is invalid'};
  if (manifest.sourceSha256 !== source.sha256) return {reason: 'release sources have changed'};
  let html;
  try {
    if (!(await fs.lstat(releaseFile)).isFile()) return {reason: 'index.html must be a regular file'};
    html = await fs.readFile(releaseFile);
  } catch (error) {
    if (error.code === 'ENOENT') return {reason: 'index.html is missing'};
    throw error;
  }
  if (!html.length || digest('sha512', html) !== manifest.htmlSha512) {
    return {reason: 'index.html SHA-512 does not match the release manifest'};
  }
  if (!passwordlessCredentials(html.toString('utf8'))) {
    return {reason: 'index.html requires a password or has invalid authorization records'};
  }
  return {html, sha512: manifest.htmlSha512};
}

async function buildRelease(destination) {
  const {resolveBuildOptions} = await import('../../build/build-config.mjs');
  const {integrityChecks} = await resolveBuildOptions([]);
  const checks = [...new Set(['full', ...integrityChecks])];
  const npm = process.platform === 'win32'
    ? [process.execPath, path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')]
    : ['npm'];
  const [executable, ...prefix] = npm;
  const result = spawnSync(executable, [...prefix, 'run', 'build', '--', '--no-cross-platform-validation', '--no-mascot',
    `--integrity-checks=${checks.join(',')}`, '--out', destination], {cwd: root, stdio: 'inherit'});
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Pages build failed (${result.signal ?? result.status}).`);
  const html = await fs.readFile(destination);
  if (!html.length) throw new Error('Pages build produced an empty index.html.');
  if (/"mascot"\s*:\s*\{/.test(html.toString('utf8'))) throw Error('Pages cannot include a local mascot runtime.');
  return {bytes: html.length, sha512: digest('sha512', html)};
}

async function prepare(source) {
  const cached = await reusableRelease(source);
  await fs.mkdir(output, {recursive: true});
  if ((await fs.readdir(output)).some(name => name !== 'index.html')) {
    throw new Error('Pages output directory contains files other than index.html.');
  }
  const temporary = await fs.mkdtemp(path.join(path.dirname(output), 'pages-'));
  try {
    const staged = path.join(temporary, 'index.html');
    let result;
    if (cached.html) {
      await fs.writeFile(staged, cached.html);
      result = {bytes: cached.html.length, sha512: cached.sha512};
      console.log('Reused the registered index.html.');
    } else {
      console.log(`Building the Pages release because ${cached.reason}.`);
      result = await buildRelease(staged);
    }
    await fs.rename(staged, path.join(output, 'index.html'));
    console.log(`Pages index.html ready (${result.bytes} bytes, SHA-512 ${result.sha512})`);
  } finally {
    await fs.rm(temporary, {recursive: true, force: true});
  }
}

const [command, ...args] = process.argv.slice(2);
if (args.length || !['register', 'prepare', 'verify'].includes(command)) {
  throw new Error('Usage: node tools/pages/release.mjs <register|prepare|verify>');
}
if (command === 'verify') {
  await verifyRepositoryRelease();
  console.log('Repository index.html passed startup integrity and both empty-password checks.');
} else {
  const source = stagedSource();
  if (command === 'register') await register(source);
  else await prepare(source);
}
