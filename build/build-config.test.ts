import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {releaseShells} from '../components/security/release-shell';
// @ts-expect-error Build helpers are native Node ESM.
import { resolveBuildOptions } from './build-config.mjs';
// @ts-expect-error Build helpers are native Node ESM.
import { resolveCrossPlatformValidation } from '../buildtools/build-options.mjs';

test('Docker platform validation defaults off and follows project build option precedence', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'adpa-platform-options-'));
  const config = path.join(folder, 'options.json');
  const base = {format: 1, mascot: {enabled: true}};
  const resolve = (argv: string[] = [], env = {}) => resolveCrossPlatformValidation(argv, env, config);
  try {
    assert.deepEqual(await resolve(), {enabled: false, source: 'default'});
    await fs.writeFile(config, JSON.stringify(base));
    assert.equal((await resolve()).enabled, false);
    await fs.writeFile(config, JSON.stringify({...base, crossPlatformValidation: {enabled: true}}));
    assert.equal((await resolve()).enabled, true);
    assert.equal((await resolve([], {ANALYSIS_CROSS_PLATFORM_VALIDATION: '0'})).enabled, false);
    assert.equal((await resolve(['--with-cross-platform-validation'], {ANALYSIS_CROSS_PLATFORM_VALIDATION: '0'})).enabled, true);
    assert.equal((await resolve(['--no-cross-platform-validation'], {ANALYSIS_CROSS_PLATFORM_VALIDATION: '1'})).enabled, false);
    await assert.rejects(resolve(['--with-cross-platform-validation', '--no-cross-platform-validation']), /Cannot specify both/);
    await assert.rejects(resolve(['--with-cross-platform-validation=false']), /without a value/);
    await assert.rejects(resolve([], {ANALYSIS_CROSS_PLATFORM_VALIDATION: 'maybe'}), /Invalid boolean/);
    await fs.writeFile(config, JSON.stringify({...base, crossPlatformValidation: {enabled: 'yes'}}));
    await assert.rejects(resolve(), /Invalid build-options/);
  } finally {
    await fs.rm(folder, {recursive: true, force: true});
  }
});

test('project builds dispatch the opt-in matrix at the correct stage',
  {skip: process.platform !== 'linux' || process.arch !== 'x64'}, async () => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'adpa-platform-dispatch-'));
    const tools = path.join(folder, 'buildtools');
    const python = path.join(tools, 'python-stub');
    try {
      await fs.mkdir(tools);
      for (const name of ['project-build.mjs', 'build-options.mjs', 'host.mjs']) {
        await fs.copyFile(new URL('../buildtools/' + name, import.meta.url), path.join(tools, name));
      }
      await fs.writeFile(path.join(tools, 'prepare-build.mjs'),
        'console.log("step:local " + process.argv.slice(2).join(" ")); process.exitCode = +(process.env.FAIL_LOCAL || 0);\n');
      await fs.writeFile(python,
        '#!/usr/bin/env node\nconsole.log("step:matrix"); process.exitCode = +(process.env.FAIL_MATRIX || 0);\n',
        {mode: 0o755});
      const run = (args: string[], env = {}) => {
        const result = spawnSync(process.execPath, [path.join(tools, 'project-build.mjs'), ...args], {
          env: {...process.env, npm_execpath: 'npm-stub', ANALYSIS_BOOTSTRAP_PYTHON: python,
            ANALYSIS_CROSS_PLATFORM_VALIDATION: '', ...env},
          encoding: 'utf8',
        });
        assert.ifError(result.error);
        return {status: result.status, steps: result.stdout.split('\n').filter(line => line.startsWith('step:'))};
      };
      const enable = '--with-cross-platform-validation';
      assert.deepEqual(run(['release', '--no-mascot']), {status: 0, steps: ['step:local release --no-mascot']});
      assert.deepEqual(run(['release', enable]), {status: 0, steps: ['step:matrix', 'step:local release']});
      assert.deepEqual(run(['release', enable], {FAIL_MATRIX: '2'}), {status: 2, steps: ['step:matrix']});
      assert.deepEqual(run(['all', enable]), {status: 0, steps: ['step:local all', 'step:matrix']});
      assert.deepEqual(run(['all', enable], {FAIL_LOCAL: '2'}), {status: 2, steps: ['step:local all']});
      assert.deepEqual(run(['all', '--check', enable]), {status: 0, steps: ['step:local all --check']});
    } finally {
      await fs.rm(folder, {recursive: true, force: true});
    }
  });

test('startup diagnostics are opt-in and use the build option precedence', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'adpa-startup-options-'));
  const file = path.join(dir, 'options.json');
  const resolve = (argv: string[] = [], env = {}) => resolveBuildOptions(argv, env, file);
  const base = {format: 1, mascot: {enabled: true}};
  try {
    assert.equal((await resolve()).startupDiagnostics, false);
    await fs.writeFile(file, JSON.stringify(base));
    assert.equal((await resolve()).startupDiagnostics, false);
    await fs.writeFile(file, JSON.stringify({...base, startupDiagnostics: {enabled: true}}));
    assert.equal((await resolve()).startupDiagnostics, true);
    assert.equal((await resolve([], {ANALYSIS_STARTUP_DIAGNOSTICS: 'off'})).startupDiagnostics, false);
    assert.equal((await resolve(['--with-startup-diagnostics'], {ANALYSIS_STARTUP_DIAGNOSTICS: '0'})).startupDiagnostics, true);
    assert.equal((await resolve(['--no-startup-diagnostics'])).startupDiagnosticsSource, 'cli:--no-startup-diagnostics');
    await assert.rejects(resolve(['--with-startup-diagnostics', '--no-startup-diagnostics']), /Cannot specify both/);
    await fs.writeFile(file, JSON.stringify({...base, startupDiagnostics: {enabled: 'true'}}));
    await assert.rejects(resolve(), /Invalid build-options/);
  } finally { await fs.rm(dir, {recursive: true, force: true}); }
});

test('integrity selection defaults to all checks and resolves each nonempty subset in canonical order', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'adpa-integrity-options-'));
  const file = path.join(dir, 'options.json');
  const resolve = (argv: string[] = [], env = {}) => resolveBuildOptions(argv, env, file);
  const legacy = {format: 1, mascot: {enabled: true}, webCrypto: {enabled: false}};
  try {
    assert.deepEqual((await resolve()).integrityChecks, releaseShells);
    await fs.writeFile(file, JSON.stringify(legacy));
    assert.equal((await resolve()).integritySource, 'default');
    assert.deepEqual((await resolve()).integrityChecks, releaseShells);
    await fs.writeFile(file, JSON.stringify({...legacy, integrity: {checks: ['feishu']}}));
    assert.deepEqual((await resolve()).integrityChecks, ['feishu']);
    const env = {ANALYSIS_INTEGRITY_CHECKS: 'kdocs, full'};
    assert.deepEqual((await resolve([], env)).integrityChecks, ['full', 'kdocs']);
    const expectedSets = [['full'], ['feishu'], ['kdocs'], ['full', 'feishu'],
      ['full', 'kdocs'], ['feishu', 'kdocs'], [...releaseShells]];
    for (const checks of expectedSets) {
      const value = checks.slice().reverse().join(',');
      for (const args of [['--integrity-checks', value], ['--integrity-checks=' + value]]) {
        const result = await resolve([...args, '--no-mascot'], env);
        assert.deepEqual(result.integrityChecks, checks);
        assert.equal(result.integritySource, 'cli:--integrity-checks');
        assert.equal(result.includeMascot, false);
        assert.equal(result.useWebCrypto, false);
      }
    }
  } finally { await fs.rm(dir, {recursive: true, force: true}); }
});

test('invalid or ambiguous integrity settings reject the build', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'adpa-invalid-integrity-'));
  const file = path.join(dir, 'options.json');
  const resolve = (argv: string[] = [], env = {}) => resolveBuildOptions(argv, env, file);
  try {
    for (const value of ['', 'full,', 'none', 'full,full', 'full,other']) {
      await assert.rejects(resolve(['--integrity-checks=' + value]), /Integrity checks/);
      await assert.rejects(resolve([], {ANALYSIS_INTEGRITY_CHECKS: value}), /Integrity checks/);
    }
    await assert.rejects(resolve(['--integrity-checks']), /comma-separated list/);
    await assert.rejects(resolve(['--integrity-checks', '--no-mascot']), /Integrity checks/);
    await assert.rejects(resolve(['--integrity-checks=full', '--integrity-checks', 'kdocs']), /only once/);
    for (const integrity of [null, {}, {checks: 'full'}, {checks: []}, {checks: ['full', false]},
      {checks: ['feishu', 'feishu']}]) {
      await fs.writeFile(file, JSON.stringify({format: 1, mascot: {enabled: true}, integrity}));
      await assert.rejects(resolve(), /Integrity checks/);
    }
  } finally { await fs.rm(dir, {recursive: true, force: true}); }
});

test('web crypto independently resolves defaults, legacy configuration, environment and CLI', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'adpa-crypto-options-'));
  const file = path.join(dir, 'options.json');
  const options = (argv: string[] = [], env = {}) => resolveBuildOptions(argv, env, file);
  try {
    assert.equal((await options()).useWebCrypto, true);
    const config = {format: 1, mascot: {enabled: false}};
    await fs.writeFile(file, JSON.stringify(config));
    assert.equal((await options()).webCryptoSource, 'default');
    await fs.writeFile(file, JSON.stringify({...config, webCrypto: {enabled: false}}));
    assert.equal((await options()).useWebCrypto, false);
    const env = {ANALYSIS_USE_WEB_CRYPTO: 'on'};
    assert.equal((await options([], env)).useWebCrypto, true);
    const forced = await options(['--no-web-crypto', '--with-mascot'], env);
    assert.equal(forced.useWebCrypto, false);
    assert.equal(forced.webCryptoSource, 'cli:--no-web-crypto');
    assert.equal(forced.includeMascot, true);
    assert.equal((await options(['--with-web-crypto'], {ANALYSIS_USE_WEB_CRYPTO: '0'})).useWebCrypto, true);
    await assert.rejects(options(['--with-web-crypto', '--no-web-crypto']), /Cannot specify both/);
    await assert.rejects(options([], {ANALYSIS_USE_WEB_CRYPTO: 'maybe'}), /Invalid boolean/);
    await fs.writeFile(file, JSON.stringify({...config, webCrypto: {enabled: 0}}));
    await assert.rejects(options(), /Invalid build-options/);
  } finally {
    await fs.rm(dir, {recursive: true, force: true});
  }
});

test('resolveBuildOptions detects the runner and respects CLI > env > config file precedence', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'adpa-build-config-'));
  try {
    const configEnabled = path.join(temp, 'enabled.json');
    const configDisabled = path.join(temp, 'disabled.json');
    await fs.writeFile(configEnabled, JSON.stringify({ format: 1, mascot: { enabled: true } }));
    await fs.writeFile(configDisabled, JSON.stringify({ format: 1, mascot: { enabled: false } }));

    // All launchers use the same resolver, including in a clean checkout.
    const repoDefault = await resolveBuildOptions([], {});
    assert.equal(repoDefault.includeMascot, true);
    assert.equal(repoDefault.source, 'auto:local');
    for (const runner of ['GITHUB_ACTIONS', 'GITLAB_CI', 'CI']) {
      const env = {[runner]: 'true'};
      assert.equal((await resolveBuildOptions([], env)).includeMascot, false);
      assert.equal((await resolveBuildOptions([], env)).source, 'auto:' + runner);
      assert.equal((await resolveBuildOptions([], {[runner]: 'false'})).includeMascot, true);
      assert.equal((await resolveBuildOptions(['--with-mascot'], env)).includeMascot, true);
    }
    assert.equal((await resolveBuildOptions([], {GITLAB_CI: '1', CI: 'false'})).includeMascot, false);
    assert.equal((await resolveBuildOptions([], {ANALYSIS_INCLUDE_MASCOT: '0'})).includeMascot, false);
    assert.equal((await resolveBuildOptions(['--no-mascot'], {ANALYSIS_INCLUDE_MASCOT: '1'})).includeMascot, false);
    const invalid = path.join(temp, 'invalid.json');
    await fs.writeFile(invalid, JSON.stringify({format: 1, mascot: {enabled: 'automatic'}}));
    await assert.rejects(resolveBuildOptions([], {}, invalid), /Invalid build-options/);

    // Config file disables mascot when neither env nor CLI overrides
    const fromFile = await resolveBuildOptions([], {}, configDisabled);
    assert.equal(fromFile.includeMascot, false);
    assert.equal(fromFile.source, 'config/build-options.json');

    // Env overrides config file
    const envEnable = await resolveBuildOptions([], { ANALYSIS_INCLUDE_MASCOT: '1' }, configDisabled);
    assert.equal(envEnable.includeMascot, true);
    assert.equal(envEnable.source, 'env:ANALYSIS_INCLUDE_MASCOT');

    const envDisable = await resolveBuildOptions([], { ANALYSIS_INCLUDE_MASCOT: 'false' }, configEnabled);
    assert.equal(envDisable.includeMascot, false);

    // CLI overrides both env and config file
    const cliDisable = await resolveBuildOptions(['--no-mascot'], { ANALYSIS_INCLUDE_MASCOT: '1' }, configEnabled);
    assert.equal(cliDisable.includeMascot, false);
    assert.equal(cliDisable.source, 'cli:--no-mascot');

    const cliEnable = await resolveBuildOptions(['--with-mascot'], { ANALYSIS_INCLUDE_MASCOT: '0' }, configDisabled);
    assert.equal(cliEnable.includeMascot, true);
    assert.equal(cliEnable.source, 'cli:--with-mascot');

    // Conflicting CLI flags reject cleanly
    await assert.rejects(
      () => resolveBuildOptions(['--no-mascot', '--with-mascot'], {}, configEnabled),
      /Cannot specify both --no-mascot and --with-mascot/,
    );

    // Invalid env value rejects cleanly
    await assert.rejects(
      () => resolveBuildOptions([], { ANALYSIS_INCLUDE_MASCOT: 'maybe' }, configEnabled),
      /Invalid boolean value for ANALYSIS_INCLUDE_MASCOT/,
    );
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});
