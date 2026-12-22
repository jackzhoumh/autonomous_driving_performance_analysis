import { readPassword } from '../../../build/protect-build.mjs';

const passwords = new Map();
export async function testPassword(scope) {
  if (!passwords.has(scope)) passwords.set(scope, await readPassword(scope));
  return passwords.get(scope);
}

/** Use the real form even for the broader functional regression suites. */
export async function unlock(page, scope, password) {
  const prompt = page.locator(`#accessDialog[open][data-scope="${scope}"]`);
  const ready = page.locator(scope === 'page' ? '#businessHost:not([hidden]):not([inert]) main' : '#settingsDialog[open]');
  await prompt.or(ready).first().waitFor({ state: 'visible' });
  if (await prompt.isVisible()) {
    await page.locator('#accessPassword').fill(password ?? await testPassword(scope));
    await page.locator('#accessSubmit').click();
  }
  await ready.waitFor({ state: 'visible' });
}
