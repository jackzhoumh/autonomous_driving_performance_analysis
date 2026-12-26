import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import product from '../base/i18n/product.json' with { type: 'json' };

export const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectPython = path.join(projectDir, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
export const analysisPython = process.env.ANALYSIS_PYTHON || (existsSync(projectPython) ? projectPython : 'python3');
export const releaseBasename = product.en.toLowerCase().replaceAll(' ', '_');
export const releaseFilename = 'index.html';
export const productReleaseFilename = releaseBasename + '.html';

/** Both names are published from the same sealed HTML. */
export function distReleaseFiles(root = projectDir): [string, string] {
  return [path.join(root, 'dist', releaseFilename), path.join(root, 'dist', productReleaseFilename)];
}

export function centuryRoot(required: true): string;
export function centuryRoot(required?: false): string | undefined;
export function centuryRoot(required = false) {
  const supplied = process.env.CENTURY_ROOT?.trim();
  const root = path.resolve(supplied || path.join(projectDir, '../..'));
  if (existsSync(path.join(root, 'modules/control/common/control_signal.cc')) && existsSync(path.join(root, 'cyber/proto/record.proto'))) return root;
  if (supplied || required) throw Error('Set CENTURY_ROOT to a Century source checkout for this operation.');
  return undefined;
}
