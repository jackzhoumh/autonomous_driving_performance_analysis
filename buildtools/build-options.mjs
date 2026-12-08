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
  if (config?.format !== 1 || typeof config?.mascot?.enabled !== 'boolean' ||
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

export async function resolveCrossPlatformValidation(argv, env, configPath) {
  const {name, variable, on, off} = crossPlatformToggle;
  if (argv.some(arg => arg.startsWith(on + '=') || arg.startsWith(off + '='))) {
    throw Error(`Use ${on} or ${off} without a value`);
  }
  const config = await readBuildConfig(configPath);
  return resolveToggle(config.crossPlatformValidation, name, variable, argv, env, false);
}
