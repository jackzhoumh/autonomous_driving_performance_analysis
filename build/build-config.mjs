import {parseArgs} from 'node:util';
import {readBuildConfig, resolveToggle} from '../buildtools/build-options.mjs';
import {releaseShells} from '../components/security/release-shell.ts';

export const entryFlags = {
  'with-mascot': {type: 'boolean'},
  'no-mascot': {type: 'boolean'},
  'with-web-crypto': {type: 'boolean'},
  'no-web-crypto': {type: 'boolean'},
  'with-startup-diagnostics': {type: 'boolean'},
  'no-startup-diagnostics': {type: 'boolean'},
  'integrity-checks': {type: 'string', multiple: true},
};

export function normalizeIntegrityChecks(checks) {
  if (!Array.isArray(checks) || checks.length === 0 ||
      checks.some(check => !releaseShells.includes(check)) || new Set(checks).size !== checks.length) {
    throw Error('Integrity checks must be a nonempty list of unique values from ' + releaseShells.join(', '));
  }
  return releaseShells.filter(shell => checks.includes(shell));
}

function resolveIntegrity(config, argv, env) {
  const configured = Object.hasOwn(config, 'integrity') ? normalizeIntegrityChecks(config.integrity?.checks) : undefined;
  const {values} = parseArgs({args: argv, options: entryFlags, strict: false, allowPositionals: true});
  const cli = values['integrity-checks'];
  if (cli && cli.length !== 1) throw Error('Specify --integrity-checks only once');
  const source = cli ? 'cli:--integrity-checks' : 'env:ANALYSIS_INTEGRITY_CHECKS';
  const selection = cli ? cli[0] : env.ANALYSIS_INTEGRITY_CHECKS;
  if (selection === undefined) {
    return {checks: configured ?? [...releaseShells], source: configured ? 'config/build-options.json' : 'default'};
  }
  if (typeof selection !== 'string') throw Error('Expected a comma-separated list for ' + source);
  return {checks: normalizeIntegrityChecks(selection.split(',').map(check => check.trim())), source};
}

/** Command-line overrides take precedence over environment, file and defaults. */
export async function resolveBuildOptions(
  argv = process.argv.slice(2),
  env = process.env,
  configPath,
) {
  const config = await readBuildConfig(configPath);
  const mascot = resolveToggle(config.mascot, 'mascot', 'ANALYSIS_INCLUDE_MASCOT', argv, env);
  const crypto = resolveToggle(config.webCrypto, 'web-crypto', 'ANALYSIS_USE_WEB_CRYPTO', argv, env);
  const diagnostics = resolveToggle(config.startupDiagnostics, 'startup-diagnostics', 'ANALYSIS_STARTUP_DIAGNOSTICS', argv, env, false);
  const integrity = resolveIntegrity(config, argv, env);
  return {includeMascot: mascot.enabled, source: mascot.source,
    useWebCrypto: crypto.enabled, webCryptoSource: crypto.source,
    startupDiagnostics: diagnostics.enabled, startupDiagnosticsSource: diagnostics.source,
    integrityChecks: integrity.checks, integritySource: integrity.source};
}
