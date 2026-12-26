import fs from 'node:fs/promises';
import path from 'node:path';
import {validRelease, type Release} from '../components/security/format';
import {distReleaseFiles, projectDir, releaseFilename} from './paths';

interface OutputOptions {
  includeMascot: boolean;
  passwordless: boolean;
  customOut?: string;
  syncCentury?: boolean;
}

/** Keep the private runtime out of the tracked homepage, Pages and external mirrors. */
export async function releaseDestinations(options: OutputOptions, root = projectDir): Promise<string[]> {
  const {includeMascot, passwordless, customOut, syncCentury} = options;
  const dist = distReleaseFiles(root);
  const homepage = path.join(root, releaseFilename);
  const target = customOut && path.resolve(root, customOut);
  if (includeMascot) {
    if (syncCentury) throw Error('Cannot sync a local Live2D build to Century.');
    const fixture = target && !dist.includes(target);
    const directory = fixture ? path.join(root, 'out', 'local-mascot') : path.dirname(dist[0]);
    if (fixture && path.dirname(target) !== directory) {
      throw Error('Live2D builds use the dist pair. Use --out out/local-mascot/<name>.html for a private test file.');
    }
    await fs.mkdir(directory, {recursive: true});
    if (await fs.realpath(directory) !== directory) throw Error('Local mascot output must not be a symlink.');
    return fixture ? [target] : dist;
  }

  if (target) {
    if (!passwordless && path.basename(target).toLowerCase() === releaseFilename) {
      const parent = path.dirname(target);
      const resolved = await fs.realpath(parent).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return parent;
      });
      if (!path.relative(root, resolved)) {
        throw Error('The repository index.html requires both passwords to be empty. Use dist/ or another local output path.');
      }
    }
    return [target];
  }
  return passwordless ? [homepage, ...dist] : dist;
}

/** Verify only copies from this publication. An explicit test file has no siblings. */
export async function readBuiltRelease(customFile?: string, root = projectDir) {
  const [primary, alternate] = customFile ?
    [path.resolve(root, customFile), path.resolve(root, customFile)] : distReleaseFiles(root);
  const bytes = await fs.readFile(primary);
  if (!customFile && !bytes.equals(await fs.readFile(alternate))) {
    throw Error('The two dist HTML files differ. Run a complete build before testing.');
  }
  const source = bytes.toString('utf8');
  const packet = /<script id="[^"]+" type="application\/json">([^<]+)<\/script>/.exec(source);
  const release: Release | undefined = packet ? JSON.parse(packet[1]).release : undefined;
  if (!release || !validRelease(release)) throw Error(`Invalid release in ${primary}`);
  const {page, settings} = release.credentials;
  if (!customFile && !release.mascot && page.passwordless && settings.passwordless &&
      !bytes.equals(await fs.readFile(path.join(root, releaseFilename)))) {
    throw Error('Public dist files differ from the repository index.html.');
  }
  return {primary, alternate, source, release};
}
