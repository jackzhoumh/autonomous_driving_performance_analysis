import path from 'node:path';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const host = process.platform + '-' + process.arch;
export const supportedHosts = ['linux-x64', 'win32-x64', 'darwin-arm64'];
const localPython = path.join(root, 'out/cpython/bin/python3');
export const pythonCommand = process.env.ANALYSIS_BOOTSTRAP_PYTHON ||
    (process.platform === 'win32' ? 'python' : existsSync(localPython) ? localPython : 'python3');
export const pythonBin = name => path.join(root, '.venv', process.platform === 'win32' ?
  path.join('Scripts', name + '.exe') : path.join('bin', name));
export const outputRoot = path.resolve(process.env.ANALYSIS_OUT || path.join(root, 'out'), host, 'release');
