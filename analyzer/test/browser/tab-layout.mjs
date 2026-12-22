import {chooseLanguage,chooseOption,selectedLabel} from './choose-option.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { unlock } from './login.mjs';
import {settingsRecord} from './settings-record.mjs';

const labelsByKey = {trajectory:'轨迹预览',localizationPose:'定位位姿',trajectorySequence:'轨迹序列',heading:'航向序列',speed:'速度序列',controlErrors:'控制误差',
  faults:'故障列表',obstacles:'障碍物信息',statistics:'统计分析',runtimeState:'运行状态',timing:'运行耗时',cilqrCost:'CiLQR分析',solver:'MPC分析'};
const chooseStartup = (page, value) => chooseOption(page,page.locator('#startupTab'),value,labelsByKey[value]);
const stock = ['trajectory', 'localizationPose', 'trajectorySequence', 'heading', 'speed', 'controlErrors', 'faults', 'obstacles', 'statistics', 'runtimeState', 'timing', 'cilqrCost', 'solver'];
const custom = ['solver', 'trajectory', 'localizationPose', 'trajectorySequence', 'heading', 'speed', 'faults', 'controlErrors', 'obstacles', 'statistics', 'runtimeState', 'timing', 'cilqrCost'];
const navOrder = page => page.locator('#tabs [data-tab]').evaluateAll(nodes => nodes.map(node => node.dataset.tab));
const draftOrder = page => page.locator('#tabVisibility input[type="checkbox"]').evaluateAll(nodes => nodes.map(node => node.value));
const visible = (page, id) => page.locator('#tabVisibility input[value="' + id + '"]');
const active = page => page.locator('#tabs .active').getAttribute('data-tab');

async function openLayout(page) {
  await page.locator('#settings').click();
  await unlock(page, 'settings');
  await page.locator('#settings-tab-display').click();
}
async function save(page) {
  await page.locator('#profileApply').click();
  await page.locator('#settingsDialog').waitFor({ state: 'hidden' });
}
async function reload(page) {
  await page.reload();
  await unlock(page, 'page');
}
async function exportProfile(page) {
  await page.locator('#settings-tab-profile').click();
  const pending = page.waitForEvent('download');
  await page.locator('#profileExport').click();
  const download = await pending;
  return JSON.parse(await readFile(await download.path(), 'utf8'));
}
async function importProfile(page, profile) {
  await page.locator('#settings-tab-profile').click();
  await page.locator('#profileFile').setInputFiles({
    name: 'layout.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(profile)),
  });
  await page.waitForFunction(() => !document.querySelector('#profileFile').value);
  assert.equal(await page.locator('#settingsError').innerText(), '');
}

export async function checkTabLayout(browser, url, screenshot) {
  const errors = [];
  const newPage = async context => {
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (/^https?:/.test(request.url())) errors.push(request.url()); });
    await page.goto(url);
    await unlock(page, 'page');
    return page;
  };
  let portable;
  const source = await browser.newContext({ offline: true });
  try {
    const page = await newPage(source);
    await openLayout(page);
    assert.deepEqual(await draftOrder(page), stock);
    assert(await page.locator('#tab-up-trajectory').isDisabled());
    assert(await page.locator('#tab-down-solver').isDisabled());
    await page.getByRole('button', { name: '下移 轨迹预览' }).press('Space');
    await chooseStartup(page,'statistics');
    await visible(page, 'heading').uncheck();
    await page.keyboard.press('Escape');
    await page.locator('#settingsLeaveDiscard').click();
    await openLayout(page);
    assert.deepEqual(await draftOrder(page), stock);
    assert.equal(await selectedLabel(page,page.locator('#startupTab')),labelsByKey['trajectory']);
    assert(await visible(page, 'heading').isChecked());

    const row = id => page.locator('#tabVisibility tr[data-tab-id="' + id + '"]');
    const handle=row('solver').getByRole('button',{name:/拖动调整顺序/});
    await handle.scrollIntoViewIfNeeded();
    const box=await handle.boundingBox();
    const x=box.x+box.width/2, y=box.y+box.height/2;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x,y-8,{steps:4});
    await row('trajectory').scrollIntoViewIfNeeded();
    const target=await row('trajectory').boundingBox();
    await page.mouse.move(x,target.y+target.height/2,{steps:18});
    await page.mouse.up();
    await page.waitForFunction(()=>document.querySelector('#tab-up-solver')?.disabled);
    // dnd-kit's pointer sensor consumes the click after pointerup for 50 ms.
    await page.waitForTimeout(60);
    assert(await page.locator('#tab-up-solver').isDisabled());
    await visible(page, 'faults').uncheck();
    await page.getByRole('button', { name: '上移 故障列表' }).press('Enter');
    assert.deepEqual(await draftOrder(page), custom);
    assert.equal(await page.locator('#tab-up-faults').evaluate(button => button === document.activeElement), true);
    await chooseStartup(page,'timing');
    await page.screenshot({ path: screenshot });
    assert.deepEqual(await navOrder(page), stock);
    await page.locator('#settings-tab-profile').click();
    await page.locator('#settingsLeaveSave').click();
    portable = await exportProfile(page);
    assert.deepEqual(portable.tabLayout, { tabOrder: custom, hiddenTabs: ['faults'], startupTab: 'timing' });
    assert.deepEqual(await navOrder(page), custom.filter(key=>key!=='faults'));
    await page.keyboard.press('Escape');
    assert.equal(await active(page), 'trajectory');
    await reload(page);
    assert.equal(await active(page), 'timing');
    await openLayout(page);
    await visible(page, 'timing').uncheck();
    await save(page);
    assert.equal(await active(page), 'solver');
    await reload(page);
    assert.equal(await active(page), 'solver');
    await openLayout(page);
    assert.equal(await selectedLabel(page,page.locator('#startupTab')),labelsByKey['timing']);
  } finally { await source.close(); }

  const target = await browser.newContext({ offline: true, viewport: { width: 390, height: 780 } });
  try {
    const page = await newPage(target);
    assert.deepEqual(await navOrder(page), stock);
    const { labels, tabLayout, integrity, profileFileVersion, ...editable } = portable;
    assert.equal(profileFileVersion, 2);
    assert.equal(integrity.algorithm, 'SHA-512');
    const legacyLabels = { planning_travel: '历史自定义航向', extra: '额外曲线' };
    await page.evaluate(profile => localStorage.setItem('century-control-analysis-profile-v1', JSON.stringify(profile)),
      { ...editable, labels: legacyLabels });
    await reload(page);
    await page.locator('[data-tab="heading"]').click();
    const names = page.locator('#seriesSwitches .series-name');
    assert.deepEqual(await names.allTextContents(), Object.values(labels));
    await chooseLanguage(page,'en');
    assert((await names.allTextContents()).includes('Planned travel heading'));
    await chooseLanguage(page,'zh-CN');
    await openLayout(page);
    await importProfile(page, { ...editable, tabLayout, labels: legacyLabels });
    assert.deepEqual((await exportProfile(page)).labels, labels);
    await page.locator('#settings-tab-display').click();
    await page.locator('#settingsLeaveSave').click();
    assert.deepEqual(await draftOrder(page), custom);
    await reload(page);
    assert.deepEqual(await navOrder(page), custom.filter(key=>key!=='faults'));
    assert.equal(await active(page), 'timing');
    assert(await page.locator('#tabs [data-tab="faults"]').isHidden());
    await openLayout(page);
    await visible(page, 'faults').check();
    await page.locator('#settings-tab-profile').click();
    await page.locator('#settingsLeaveSave').click();
    await importProfile(page, editable);
    await page.locator('#settings-tab-display').click();
    assert.deepEqual(await draftOrder(page), custom);
    assert(await visible(page, 'faults').isChecked());
    await page.locator('#settings-tab-advanced').click();
    await page.locator('#refreshJson').click();
    const draft = JSON.parse(await page.locator('#profileJson').inputValue());
    assert(!Object.hasOwn(draft, 'labels'));
    assert.deepEqual(draft.tabLayout, { ...tabLayout, hiddenTabs: [] });
    draft.labels = legacyLabels;
    draft.name = '固定曲线名称验收';
    draft.tabLayout = { tabOrder: ['heading'], startupTab: 'heading', hiddenTabs: ['trajectory'] };
    await page.locator('#profileJson').fill(JSON.stringify(draft));
    await page.locator('#useJson').check();
    await page.locator('#settings-tab-profile').click();
    await page.locator('#settingsLeaveSave').click();
    const exported = await exportProfile(page);
    assert.deepEqual(exported.labels, labels);
    assert.equal(exported.tabLayout.startupTab, 'heading');
    await reload(page);
    assert.equal(await active(page), 'heading');
    assert.deepEqual(await names.allTextContents(), Object.values(labels));
    const stored = await settingsRecord(page, 'profile');
    assert.deepEqual(stored.labels, labels);
    assert.equal(stored.name, draft.name);
    assert.deepEqual(await navOrder(page), ['heading', ...stock.filter(id => id !== 'heading' && id !== 'trajectory')]);
    assert(exported.tabLayout.tabOrder.includes('trajectory'));
    await openLayout(page);
    await page.locator('#settings-tab-profile').click();
    await page.locator('#profileReset').click();
    await save(page);
    await reload(page);
    assert.deepEqual(await navOrder(page), stock);
    assert.equal(await active(page), 'trajectory');
    assert.equal(await page.locator('#tabs [data-tab]:visible').count(), stock.length);

    await settingsRecord(page, 'appearance', 'delete');
    await page.evaluate(order => localStorage.setItem('century-control-analysis-ui-v1', JSON.stringify({ tabOrder: order })),
      stock.filter(id => id !== 'controlErrors'));
    await reload(page);
    assert.deepEqual(await navOrder(page), [...stock.filter(id => id !== 'controlErrors'), 'controlErrors']);

    await settingsRecord(page, 'appearance', 'delete');
    const previousTabs=stock.filter(id=>id!=='obstacles');
    await page.evaluate(order=>localStorage.setItem('century-control-analysis-ui-v1',JSON.stringify({tabOrder:order,startupTab:'heading'})),previousTabs);
    await reload(page);
    assert.deepEqual(await navOrder(page),[...previousTabs,'obstacles']);
    assert.equal(await active(page),'heading');

    await settingsRecord(page, 'appearance', 'delete');
    await page.evaluate(() => localStorage.setItem('century-control-analysis-ui-v1', JSON.stringify({ hiddenTabs: ['trajectory'] })));
    await reload(page);
    assert.deepEqual(await navOrder(page), stock.filter(id=>id!=='trajectory'));
    assert.equal(await active(page), 'localizationPose');
    await page.addInitScript(() => {
      for (const key of ['indexedDB', 'sessionStorage', 'localStorage']) Object.defineProperty(window, key, {
        get() { throw new DOMException('Storage unavailable', 'SecurityError'); },
      });
    });
    await reload(page);
    await openLayout(page);
    await importProfile(page, portable);
    await save(page);
    assert.deepEqual(await navOrder(page), custom.filter(key=>key!=='faults'));
    await openLayout(page);
    assert.deepEqual((await exportProfile(page)).tabLayout, tabLayout);
  } finally { await target.close(); }
  assert.deepEqual(errors, []);
  return { dragAndKeyboard: true, startupFallback: true, portableJson: true, legacyMigration: true, memoryOnly: true };
}
