import {readdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const tests = ['analyzer', 'base', 'build', 'components', 'tools', 'ui'].flatMap(dir =>
  readdirSync(path.join(root, dir), {recursive: true})
    .filter(name => name.endsWith('.test.ts')).map(name => path.join(dir, name))
).sort();
if (!tests.length) throw new Error('No unit tests found');
const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', ...tests], {
  cwd: root, stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
