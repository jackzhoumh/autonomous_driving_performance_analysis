import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

/** npm preloads the selector compiler. Preserve direct invocation of the individual suites as well. */
export function useReleaseSelectors(entry) {
  if (
    globalThis[Symbol.for('analysis.release-test-selectors')] ||
    !process.argv[1] ||
    pathToFileURL(path.resolve(process.argv[1])).href !== entry
  )
    return;
  const hook = fileURLToPath(new URL('./release-test-hook.mjs', import.meta.url));
  const child = spawnSync(process.execPath, [...process.execArgv, '--import', hook, ...process.argv.slice(1)], {
    stdio: 'inherit'
  });
  if (child.error) throw child.error;
  process.exit(child.status ?? 1);
}
