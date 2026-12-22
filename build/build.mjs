import {generateProfileValidator} from './profile-validator.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { projectDir as here, centuryRoot, productReleaseFilename, releaseBasename, releaseFilename } from './paths.ts';
import { resolveBuildOptions } from './build-config.mjs';
import { prepareRelease } from './release-assets.mjs';
import { protectBusiness, publishFiles, readPassword } from './protect-build.mjs';
import { ITERATIONS, unhex } from '../components/security/format.ts';
const argv = process.argv.slice(2);
const syncCentury = argv.includes('--sync-century');
const outIndex = argv.indexOf('--out');
let customOut = outIndex >= 0 ? argv[outIndex + 1] : undefined;
if (outIndex >= 0 && !customOut) throw Error('Specify a file path after --out');
const buildOptions = await resolveBuildOptions(argv);
if (buildOptions.includeMascot) {
  const local = path.join(here, 'out', 'local-mascot');
  customOut ??= path.join(local, productReleaseFilename);
  if (syncCentury || path.dirname(path.resolve(customOut)) !== local) {
    throw Error('Local Live2D builds must stay in out/local-mascot/. Use --no-mascot for publication.');
  }
  await fs.mkdir(local, {recursive: true});
  if (await fs.realpath(local) !== local) throw Error('Local mascot output must not be a symlink.');
}
const repo = syncCentury ? centuryRoot(true) : centuryRoot();
const recordPath = path.join(here, 'out', 'auth-credentials.json');
let previous;
try {
  const saved = JSON.parse(await fs.readFile(recordPath, 'utf8'));
  if (saved.format !== 1 || saved.iterations !== ITERATIONS) throw Error('Unsupported credential records');
  for (const scope of ['page', 'settings']) { unhex(saved.credentials[scope].salt, 32); unhex(saved.credentials[scope].verifier, 64); }
  previous = saved.credentials;
} catch (error) {
  if (error instanceof SyntaxError) throw Error('Invalid JSON in out/auth-credentials.json.');
  if (error.code !== 'ENOENT') throw error;
}
const defaults = {defaultPasswordless: true};
const passwords = {
  page: await readPassword('page', previous?.page, defaults),
  settings: await readPassword('settings', previous?.settings, defaults),
};
const passwordless = passwords.page === '' && passwords.settings === '';
const repositoryRelease = path.join(here, releaseFilename);
const explicitDestination = customOut && path.resolve(customOut);
if (!passwordless && explicitDestination && path.basename(explicitDestination).toLowerCase() === releaseFilename) {
  const parent = path.dirname(explicitDestination);
  const outputDirectory = await fs.realpath(parent).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return parent;
  });
  if (path.relative(here, outputDirectory) === '') {
    throw Error('The repository index.html requires both passwords to be empty. Use dist/ or another local output path.');
  }
}
await generateProfileValidator();
if (repo) await import('../tools/catalog/generate-catalog.mjs');
const prepared = await prepareRelease(buildOptions);
const {html,credentials} = await protectBusiness({...prepared,passwords,previous});
const destinations = new Set(explicitDestination ? [explicitDestination] : [
  ...(passwordless ? [repositoryRelease] : []),
  path.join(here, 'dist', releaseFilename),
  path.join(here, 'dist', productReleaseFilename),
]);
const centuryTool = repo && path.join(repo, 'tools', releaseBasename);
if (!customOut && repo && (syncCentury || here === centuryTool)) {
  const {samples} = await import('./recording-samples.ts');
  const legacy = samples.legacyOutput;
  for (const target of [
    path.join(centuryTool, productReleaseFilename),
    path.join(centuryTool, 'dist', productReleaseFilename),
    ...(legacy ? [path.join(legacy, productReleaseFilename), path.join(legacy, 'heading_horizons.html')] : []),
  ]) destinations.add(target);
}
const files = [...destinations].map(name => [name, html]);
if (!customOut && JSON.stringify(previous) !== JSON.stringify(credentials)) {
  files.push([recordPath, JSON.stringify({format: 1, iterations: ITERATIONS, credentials}, null, 2) + '\n', 0o600]);
}
const shippedFile = path.join(here,'third_party/shipped-npm.json');
const shipped = JSON.stringify(prepared.shippedNpm,null,2)+'\n';
if (!customOut && !buildOptions.includeMascot && await fs.readFile(shippedFile,'utf8') !== shipped) files.push([shippedFile,shipped]);
await publishFiles(files);
if (!passwordless && !customOut) console.log('Password-protected HTML written to dist/.');
console.log(`Protected standalone HTML (${buildOptions.includeMascot ? 'with' : 'without'} mascot, ${buildOptions.source}; ` +
  `crypto: ${buildOptions.useWebCrypto ? 'prefer native with JavaScript fallback' : 'JavaScript'}, ${buildOptions.webCryptoSource}; ` +
  `integrity checks: ${buildOptions.integrityChecks.join(',')}, ${buildOptions.integritySource}; ` +
  `startup diagnostics default: ${buildOptions.startupDiagnostics ? 'on' : 'off'}, ${buildOptions.startupDiagnosticsSource}): ` +
  `${Buffer.byteLength(html).toLocaleString()} bytes.`);
