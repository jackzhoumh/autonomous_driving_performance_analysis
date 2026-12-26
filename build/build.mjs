import {generateProfileValidator} from './profile-validator.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {projectDir as here, centuryRoot, productReleaseFilename, releaseBasename} from './paths.ts';
import {releaseDestinations} from './release-files.ts';
import { resolveBuildOptions } from './build-config.mjs';
import { prepareRelease } from './release-assets.mjs';
import { protectBusiness, publishFiles, readPassword } from './protect-build.mjs';
import { ITERATIONS, unhex } from '../components/security/format.ts';
const argv = process.argv.slice(2);
const syncCentury = argv.includes('--sync-century');
const outIndex = argv.indexOf('--out');
const customOut = outIndex >= 0 ? argv[outIndex + 1] : undefined;
if (outIndex >= 0 && !customOut) throw Error('Specify a file path after --out');
const buildOptions = await resolveBuildOptions(argv);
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
const destinations = new Set(await releaseDestinations({
  includeMascot: buildOptions.includeMascot, passwordless, customOut, syncCentury,
}));
const repo = syncCentury ? centuryRoot(true) : centuryRoot();
await generateProfileValidator();
if (repo) await import('../tools/catalog/generate-catalog.mjs');
const prepared = await prepareRelease(buildOptions);
const {html,credentials} = await protectBusiness({...prepared,passwords,previous});
const centuryTool = repo && path.join(repo, 'tools', releaseBasename);
if (!buildOptions.includeMascot && !customOut && repo && (syncCentury || here === centuryTool)) {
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
console.log('Wrote ' + [...destinations].map(file => path.relative(here, file)).join(', '));
console.log(`Protected standalone HTML (${buildOptions.includeMascot ? 'with' : 'without'} mascot, ${buildOptions.source}; ` +
  `crypto: ${buildOptions.useWebCrypto ? 'prefer native with JavaScript fallback' : 'JavaScript'}, ${buildOptions.webCryptoSource}; ` +
  `integrity checks: ${buildOptions.integrityChecks.join(',')}, ${buildOptions.integritySource}; ` +
  `startup diagnostics default: ${buildOptions.startupDiagnostics ? 'on' : 'off'}, ${buildOptions.startupDiagnosticsSource}): ` +
  `${Buffer.byteLength(html).toLocaleString()} bytes.`);
