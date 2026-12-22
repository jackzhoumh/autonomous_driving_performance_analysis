import fs from 'node:fs/promises';
import path from 'node:path';
import {root} from './host.mjs';

const configFile = 'config/build-options.json';
export const crossPlatformToggle = {
  name: 'cross-platform-validation',
  variable: 'ANALYSIS_CROSS_PLATFORM_VALIDATION',
  on: '--with-cross-platform-validation',
  off: '--no-cross-platform-validation',
};

export async function readBuildConfig(configPath = path.join(root, configFile)) {
  let config;
  try {
    config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  const optionalToggles = ['webCrypto', 'startupDiagnostics', 'crossPlatformValidation'];
  if (config?.format !== 1 || (config?.mascot?.enabled !== 'auto' && typeof config?.mascot?.enabled !== 'boolean') ||
      optionalToggles.some(key => Object.hasOwn(config, key) && typeof config[key]?.enabled !== 'boolean')) {
    throw new Error(`Invalid build-options.json format in ${configPath}`);
  }
  return config;
}

function parseFlag(value, label) {
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  throw new Error(`Invalid boolean value for ${label}: ${value}`);
}

export function resolveToggle(setting, name, variable, argv, env, defaultEnabled = true) {
  const fromEnv = env[variable] !== undefined && env[variable] !== '';
  const enabled = fromEnv ? parseFlag(env[variable], variable) : setting?.enabled ?? defaultEnabled;
  const off = '--no-' + name;
  const on = '--with-' + name;
  if (argv.includes(off) && argv.includes(on)) {
    throw new Error(`Cannot specify both ${off} and ${on}`);
  }
  if (argv.includes(off)) return {enabled: false, source: 'cli:' + off};
  if (argv.includes(on)) return {enabled: true, source: 'cli:' + on};
  return {enabled, source: fromEnv ? 'env:' + variable : setting ? configFile : 'default'};
}

// Resolve once by the same rules for source preparation and for the compiler.
// CLI overrides remain available. A Pages build always passes --no-mascot.
export function resolveMascot(setting, argv, env) {
  const automatic = setting?.enabled === 'auto' || setting === undefined;
  const runner = ['GITHUB_ACTIONS', 'GITLAB_CI', 'CI'].find(name => {
    const value = env[name]?.trim().toLowerCase();
    return value && !['0', 'false', 'off', 'no'].includes(value);
  });
  const result = resolveToggle(automatic ? undefined : setting, 'mascot',
    'ANALYSIS_INCLUDE_MASCOT', argv, env, !runner);
  if (result.source === 'default') result.source = runner ? 'auto:' + runner : 'auto:local';
  return result;
}

export async function resolveCrossPlatformValidation(argv, env, configPath) {
  const {name, variable, on, off} = crossPlatformToggle;
  if (argv.some(arg => arg.startsWith(on + '=') || arg.startsWith(off + '='))) {
    throw Error(`Use ${on} or ${off} without a value`);
  }
  const config = await readBuildConfig(configPath);
  return resolveToggle(config.crossPlatformValidation, name, variable, argv, env, false);
}
