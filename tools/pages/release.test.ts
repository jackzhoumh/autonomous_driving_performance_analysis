import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

test('Pages verifies the source and HTML before reuse and only replaces the site after a successful build', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pages-release-'));
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  const sourcePath = path.join(directory, 'base', 'source.ts');
  const releasePath = path.join(directory, 'index.html');
  const manifestPath = path.join(directory, 'deploy', 'pages', 'manifest.json');
  const outputPath = path.join(directory, 'out', 'pages', 'index.html');
  const fixture = (settings: object) => '<!doctype html><title>Registered fixture</title>' +
      '<script id="fixture-packet" type="application/json">' +
      JSON.stringify({release: {credentials: {page: {passwordless: true}, settings}}}) + '</script>';
  const registered = fixture({passwordless: true});
  const protectedRelease = fixture({});
  const built = '<!doctype html><title>Built fixture</title>';
  const environment = {...process.env, CONTROL_ANALYSIS_PAGE_PASSWORD: '', CONTROL_ANALYSIS_SETTINGS_PASSWORD: ''};
  const inputs = new Map([
    ['package.json', JSON.stringify({type: 'module', scripts: {build: 'node build/build.mjs'}})],
    ['base/source.ts', 'export const version = 1;\n'],
    ['index.html', registered],
    ['build/build-config.mjs', "export const resolveBuildOptions = () => ({integrityChecks: ['kdocs']});\n"],
    ['build/dom-names.mjs', "export const mapDom = () => 'fixture-packet';\n"],
    ['components/security/format.ts', 'export const emptyPasswordMaterial = () => new Uint8Array();\n'],
    ['build/release-shell.mjs', `export function verifyReleaseShells(html) {
      if (html !== ${JSON.stringify(registered)}) throw new Error('Invalid release fixture');
    }\n`],
    ['build/build.mjs', `import assert from 'node:assert/strict';
      import {writeFile} from 'node:fs/promises';
      const args = process.argv.slice(2);
      assert(args.includes('--no-cross-platform-validation'));
      assert(args.includes('--no-mascot'));
      assert(args.includes('--integrity-checks=full,kdocs'));
      const destination = args[args.indexOf('--out') + 1];
      if (process.env.PAGES_FIXTURE_BUILD_FAIL === '1') {
        await writeFile(destination, 'Partial output');
        process.exitCode = 1;
      } else {
        await writeFile(destination, ${JSON.stringify(built)});
      }
    `],
  ]);
  for (const [name, content] of inputs) {
    const file = path.join(directory, name);
    await fs.mkdir(path.dirname(file), {recursive: true});
    await fs.writeFile(file, content);
  }
  const script = path.join('tools', 'pages', 'release.mjs');
  await fs.mkdir(path.join(directory, path.dirname(script)), {recursive: true});
  await fs.copyFile(new URL('./release.mjs', import.meta.url), path.join(directory, script));
  execFileSync('git', ['init', '--quiet', '--initial-branch=main'], {cwd: directory});
  execFileSync('git', ['add', '--', ...inputs.keys()], {cwd: directory});

  function run(command: string, env: NodeJS.ProcessEnv = environment) {
    return execFileSync(process.execPath, [script, command], {cwd: directory, encoding: 'utf8', env});
  }

  assert.match(run('verify'), /both empty-password checks/);
  assert.match(run('register'), /Registered index.html/);
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  assert.equal(manifest.htmlSha512, createHash('sha512').update(registered).digest('hex'));
  await fs.writeFile(path.join(directory, 'README.md'), '# New documentation\n');
  assert.match(run('prepare'), /Reused the registered index.html/);
  assert.equal(await fs.readFile(outputPath, 'utf8'), registered);
  assert.match(run('prepare', {...environment, CONTROL_ANALYSIS_SETTINGS_PASSWORD: randomUUID()}),
      /a deployment password is configured/);
  assert.equal(await fs.readFile(outputPath, 'utf8'), built);

  // A matching digest and empty credentials cannot authorize a private runtime.
  const local = registered.replace('"credentials":', '"mascot":{"importOnly":true},"credentials":');
  await fs.writeFile(releasePath, local);
  const localRegistration = spawnSync(process.execPath, [script, 'register'], {
    cwd: directory, encoding: 'utf8', env: environment,
  });
  assert.equal(localRegistration.status, 1);
  await fs.writeFile(manifestPath, JSON.stringify({...manifest, htmlSha512: createHash('sha512').update(local).digest('hex')}));
  assert.match(run('prepare', {...environment, ANALYSIS_INCLUDE_MASCOT: '1'}), /Building the Pages release/);
  assert.equal(await fs.readFile(outputPath, 'utf8'), built);

  await fs.writeFile(releasePath, protectedRelease);
  const protectedRegistration = spawnSync(process.execPath, [script, 'register'], {
    cwd: directory, encoding: 'utf8', env: environment,
  });
  assert.equal(protectedRegistration.status, 1);
  assert.match(protectedRegistration.stderr, /requires passwordless page and settings/);
  const protectedManifest = {...manifest, htmlSha512: createHash('sha512').update(protectedRelease).digest('hex')};
  await fs.writeFile(manifestPath, JSON.stringify(protectedManifest));
  assert.match(run('prepare'), /requires a password or has invalid authorization records/);
  assert.equal(await fs.readFile(outputPath, 'utf8'), built);
  await fs.writeFile(manifestPath, JSON.stringify(manifest));

  await fs.writeFile(releasePath, 'Corrupted HTML');
  assert.match(run('prepare'), /index.html SHA-512 does not match/);
  assert.equal(await fs.readFile(outputPath, 'utf8'), built);

  await fs.unlink(releasePath);
  assert.match(run('prepare'), /index.html is missing/);
  assert.equal(await fs.readFile(outputPath, 'utf8'), built);

  await fs.writeFile(releasePath, registered);
  await fs.writeFile(sourcePath, 'export const version = 2;\n');
  execFileSync('git', ['add', '--', 'base/source.ts'], {cwd: directory});
  assert.match(run('prepare'), /release sources have changed/);
  assert.equal(await fs.readFile(outputPath, 'utf8'), built);

  const failure = spawnSync(process.execPath, [script, 'prepare'], {
    cwd: directory, encoding: 'utf8', env: {...environment, PAGES_FIXTURE_BUILD_FAIL: '1'},
  });
  assert.equal(failure.status, 1, failure.stderr);
  assert.match(failure.stderr, /Pages build failed/);
  assert.equal(await fs.readFile(outputPath, 'utf8'), built);
  assert.equal(await fs.readFile(releasePath, 'utf8'), registered);
});
