import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { mapDom } from '../../../build/dom-names.mjs';
import { readPassword } from '../../../build/protect-build.mjs';
import { projectDir } from '../../../build/paths.ts';

/** Historical files supply their own DOM names and loader. Exercise both releases with identical actions. */
export async function measureStartup(browser, baseline, current, reportFile = path.join(projectDir, 'artifacts', 'compression-startup.json')) {
  const reports = {};
  const cases = [];
  for (const [name, file] of [
    ['prior', baseline],
    ['current', current]
  ]) {
    if (!file) continue;
    const html = await fs.readFile(file, 'utf8');
    const packet = /<script id="[^"]+" type="application\/json">([^<]+)<\/script>/.exec(html);
    if (!packet) throw Error('Missing release envelope');
    const { release } = JSON.parse(packet[1]);
    const id = (key) => '#' + (release.format === 1 ? key : mapDom(key));
    cases.push({ name, file, id, protected: !release.credentials.page.passwordless });
    reports[name] = {
      bytes: Buffer.byteLength(html),
      sha512: createHash('sha512').update(html).digest('hex'),
      trials: []
    };
  }
  for (let i = 0; i < 5; i++)
    for (const item of i % 2 ? [...cases].reverse() : cases) {
      const context = await browser.newContext({ offline: true, viewport: { width: 1440, height: 1000 } }),
        page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('request', (r) => {
        if (/^https?:/.test(r.url())) errors.push(r.url());
      });
      try {
        await page.addInitScript(
          (selector) => {
            const observer = new MutationObserver(() => {
              if (document.querySelector(selector)) {
                window.measuredMount = performance.now();
                observer.disconnect();
              }
            });
            observer.observe(document, { subtree: true, attributes: true, childList: true });
            const WorkerBase = window.Worker;
            window.Worker = class extends WorkerBase {
              constructor(...args) {
                super(...args);
                this.addEventListener('message', (e) => {
                  if (e.data?.ready) window.measuredActivation = performance.now() - window.activateAt;
                });
              }
            };
          },
          item.id('businessHost') + ':not([hidden]) ' + item.id('import')
        );
        await page.goto(pathToFileURL(path.resolve(item.file)).href);
        if (item.protected) {
          await page.locator(item.id('accessPassword')).fill(await readPassword('page'));
          await page.locator(item.id('accessSubmit')).click();
        }
        await page.waitForFunction(() => Number.isFinite(window.measuredMount));
        const button = page.locator(item.id('openConversion'));
        await button.evaluate((el) =>
          el.addEventListener(
            'click',
            () => {
              window.activateAt = performance.now();
            },
            { once: true, capture: true }
          )
        );
        await button.click();
        await page.waitForFunction(() => Number.isFinite(window.measuredActivation));
        reports[item.name].trials.push(
          await page.evaluate(() => ({
            startupMs: window.measuredMount,
            activationMs: window.measuredActivation
          }))
        );
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  for (const report of Object.values(reports)) {
    report.medianMs = report.trials.map((r) => r.startupMs).sort((a, b) => a - b)[2];
    report.medianActivationMs = report.trials.map((r) => r.activationMs).sort((a, b) => a - b)[2];
  }
  if (baseline) {
    await fs.mkdir(path.dirname(reportFile), { recursive: true });
    await fs.writeFile(
      reportFile,
      JSON.stringify({ browser: browser.version(), ...reports }, null, 2) + '\n'
    );
  }
  return reports;
}
