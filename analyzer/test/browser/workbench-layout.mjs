import assert from 'node:assert/strict';
import path from 'node:path';
import {unlock} from './login.mjs';

const settle = page => page.evaluate(() => new Promise(done =>
  requestAnimationFrame(() => requestAnimationFrame(done))));

async function checkPlacement(page, scope, vertical) {
  const analysis = scope === 'analysis';
  const nav = page.locator(analysis ? '#tabs' : '#settingsTabs');
  const list = nav.getByRole('tablist');
  await page.waitForFunction(({scope, vertical}) => {
    const host = document.getElementById(scope === 'analysis' ? 'tabs' : 'settingsTabs');
    return host.querySelector('[role="tablist"]').ariaOrientation === (vertical ? 'vertical' : 'horizontal');
  }, {scope, vertical});
  await settle(page);
  const [tabs, content] = await page.evaluate(analysis => {
    const ids = analysis ? ['tabs', 'analysisSections'] : ['settingsTabs', 'settingsBody'];
    return ids.map(id => document.getElementById(id).getBoundingClientRect().toJSON());
  }, analysis);
  if (vertical) {
    assert.equal(tabs.width, 184);
    assert(tabs.x + tabs.width <= content.x + 1, JSON.stringify({scope, vertical, tabs, content}));
  } else {
    assert(tabs.y + tabs.height <= content.y + 1, JSON.stringify({scope, vertical, tabs, content}));
  }
  assert(await list.getByRole('tab').evaluateAll(nodes => nodes.every(tab => {
    const panel = document.getElementById(tab.getAttribute('aria-controls'));
    return panel && panel.getAttribute('aria-labelledby') === tab.id;
  })));
  return {placement: vertical ? 'start' : 'top', navigationWidth: tabs.width, bodyWidth: content.width};
}

/** Exercise navigation from the same encrypted file, including true touch input. */
export async function checkWorkbenchLayout(page, {width, height, locale, shots}) {
  const phone = width < 600, next = phone ? 'ArrowRight' : 'ArrowDown';
  const nav = page.locator('#tabs');
  const analysisPlacement = await checkPlacement(page, 'analysis', !phone);
  const tab = key => nav.locator('[data-tab="' + key + '"]').locator('..');
  await tab('trajectory').press(next);
  assert.equal(await tab('localizationPose').getAttribute('aria-selected'), 'true');
  if (phone) {
    await nav.getByRole('button', {name:/More|更多/}).tap();
    const item = page.getByRole('menuitem', {name:/MPC/});
    await item.tap();
    await page.locator('#solverPage').waitFor();
    assert.equal(await tab('solver').getAttribute('aria-selected'), 'true');
  }
  await tab(phone ? 'solver' : 'localizationPose').press('Home');
  await page.locator('#trajectoryPage').waitFor();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({path:path.join(shots, 'workbench-home-' + width + '.png'), animations:'disabled'});

  // Set the actual container width on both sides of the breakpoint. Modal and
  // page thresholds are independent of browser chrome, scrollbars and padding.
  await page.setViewportSize({width:1440, height:1000});
  for (const size of [991, 992]) {
    await page.locator('#analysisWorkspace').evaluate((node, w) => node.style.width = w + 'px', size);
    await checkPlacement(page, 'analysis', size === 992);
  }
  await page.locator('#analysisWorkspace').evaluate(node => node.style.removeProperty('width'));
  await page.setViewportSize({width, height});
  await page.locator('#settings').click();
  await unlock(page, 'settings');
  const settingsPlacement = await checkPlacement(page, 'settings', !phone);
  const settings = page.locator('#settingsTabs');
  const more = settings.getByRole('button', {name:/More|更多/});
  if (phone) {
    await more.press('ArrowDown');
    const menu = page.getByRole('menu');
    await menu.waitFor();
    // Wait for keyboard autofocus. Escape dismisses the focused item's hint first.
    await menu.locator('[role="menuitem"]:focus').waitFor();
    const hint = page.getByRole('tooltip');
    await hint.waitFor();
    await page.keyboard.press('Escape');
    await hint.waitFor({state:'hidden'});
    assert(await menu.isVisible());
    await page.keyboard.press('Escape');
    await menu.waitFor({state:'hidden'});
    assert(await more.evaluate(button => button === document.activeElement));
    assert(await page.locator('#settingsDialog').isVisible());
    await more.tap();
    await page.getByRole('menuitem', {name:locale === 'en' ? /licen/i : /许可/}).tap();
    await page.locator('#thirdPartyLicenses').waitFor();
    await page.locator('#settings-tab-licenses').press('Home');
  }
  const name = page.locator('#profileName');
  const saved = await name.inputValue();
  await name.fill(saved + '-draft');
  if (phone) {
    await more.tap();
    await page.getByRole('menuitem', {name:locale === 'en' ? /licen/i : /许可/}).tap();
    await page.locator('#settingsLeaveCancel').click();
    assert.equal(await name.inputValue(), saved + '-draft');
    assert.equal(await page.locator('#settings-tab-profile').getAttribute('aria-selected'), 'true');
  }
  await page.locator('#settings-tab-profile').press(next);
  await page.locator('#settingsLeaveCancel').click();
  assert.equal(await name.inputValue(), saved + '-draft');
  assert(await page.locator('#settings-tab-profile').evaluate(node => node === document.activeElement));
  await name.fill(saved);
  await page.locator('#settings-tab-display').click();
  if (phone) {
    const fits = await page.evaluate(() => {
      const body = document.getElementById('settingsBody').getBoundingClientRect();
      const move = document.getElementById('tab-down-trajectory').getBoundingClientRect();
      const title = document.getElementById('settingsTitle').getBoundingClientRect();
      const close = document.querySelector('#settingsDialog > form button[type="submit"]').getBoundingClientRect();
      return move.right <= body.right && close.left >= title.right && close.top < title.bottom;
    });
    assert(fits, 'Close and reorder buttons fit the narrow settings dialog');
  }
  await page.screenshot({path:path.join(shots, 'workbench-settings-' + width + '.png'), animations:'disabled'});
  await page.setViewportSize({width:1440, height:1000});
  for (const size of [991, 992]) {
    await page.locator('#settingsLayout').evaluate((node, w) => node.style.width = w + 'px', size);
    await checkPlacement(page, 'settings', size === 992);
    assert.deepEqual(await page.locator('#tabVisibility tbody tr[data-row-key]').count(), 13);
  }
  await page.locator('#settingsLayout').evaluate(node => node.style.removeProperty('width'));
  await page.setViewportSize({width, height});
  await page.keyboard.press('Escape');
  await settle(page);
  assert(await page.locator('#settingsDialog').isHidden());
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  return {analysis: analysisPlacement, settings: settingsPlacement, containerBreakpoints: [991, 992],
    touchOverflow: phone, cancelledDraftPreserved: true};
}
