import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { releaseJs } from '../../../build/release-dom.mjs';

// Compile test-owned selectors before Playwright serializes callbacks. The browser's
// DOM APIs and the production page stay untouched, including queries made by the app.
globalThis[Symbol.for('analysis.release-test-selectors')] = true;
const directory = new URL('./', import.meta.url).href;
registerHooks({
  load(url, context, next) {
    if (
      (url.startsWith(directory) || url === new URL('../integration/conversion-records.mjs', directory).href) &&
      url.endsWith('.mjs') &&
      url !== import.meta.url
    ) {
      return {
        format: 'module',
        shortCircuit: true,
        source: releaseJs(readFileSync(new URL(url), 'utf8'), true)
      };
    }
    return next(url, context);
  }
});
