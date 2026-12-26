import assert from 'node:assert/strict';
import {parseModelZip} from '../../../components/mascot/model-package.ts';
import {unlock} from './login.mjs';

async function seedLegacyModel(page, zip) {
  const [pkg] = await parseModelZip(zip);
  const files = [...pkg.files].map(([name, data]) =>
    [name === pkg.record.entryFile ? 'cached.model3.json' : name, Buffer.from(data).toString('base64')]);
  await page.evaluate(async ({record, files}) => {
    // Dexie maps version(1) to IndexedDB version 10.
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('adpa-mascot-models-v1', 10);
      request.onupgradeneeded = () => {
        const models = request.result.createObjectStore('models', {keyPath: 'id'});
        models.createIndex('name', 'name');
        models.createIndex('importedAt', 'importedAt');
        request.result.createObjectStore('blobs', {keyPath: 'key'}).createIndex('modelId', 'modelId');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(['models', 'blobs'], 'readwrite');
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
        tx.objectStore('models').put({...record, name: 'Existing', entryFile: 'cached.model3.json'});
        for (const [path, encoded] of files) {
          tx.objectStore('blobs').put({key: record.id + '::' + path, modelId: record.id, path,
            blob: new Blob([Uint8Array.from(atob(encoded), c => c.charCodeAt(0))])});
        }
      });
    } finally { db.close(); }
  }, {record: pkg.record, files});
  return pkg.record.id;
}

/** Use real structured-cloneable Chromium handles. Only the native dialog and grant are simulated. */
export async function verifyMascotDirectory(browser, html, idle, noIdle) {
  const context = await browser.newContext({offline: true, viewport: {width: 1440, height: 1000}});
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const url = 'http://127.0.0.1:39211/mascot-test.html';
  await page.route(url, route => route.fulfill({path: html, contentType: 'text/html'}));
  await page.addInitScript(() => {
    window.showDirectoryPicker = async ({mode}) => {
      if (mode !== 'read') throw Error('Expected a read-only picker');
      if (window.cancelSelection) throw new DOMException('Cancel', 'AbortError');
      return (await navigator.storage.getDirectory()).getDirectoryHandle('collection');
    };
    FileSystemHandle.prototype.queryPermission = async function() {
      window.queries = (window.queries ?? 0) + 1;
      return sessionStorage.getItem('test-grant') ?? 'granted';
    };
    FileSystemHandle.prototype.requestPermission = async function() {
      window.requests = (window.requests ?? 0) + 1;
      sessionStorage.setItem('test-grant', 'granted');
      return 'granted';
    };
  });
  const write = (name, data) => page.evaluate(async ([name, encoded]) => {
    let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('collection', {create: true});
    const parts = name.split('/');
    const file = parts.pop();
    for (const part of parts) dir = await dir.getDirectoryHandle(part, {create: true});
    const handle = await dir.getFileHandle(file, {create: true});
    const writer = await handle.createWritable();
    await writer.write(Uint8Array.from(atob(encoded), c => c.charCodeAt(0)));
    await writer.close();
  }, [name, data.toString('base64')]);
  const open = async () => {
    await page.locator('#settings').click();
    await unlock(page, 'settings');
    await page.locator('#settings-tab-mascot').click();
    await page.locator('#mascotImportFolderBtn').waitFor();
  };
  const apply = async () => {
    await page.locator('#profileApply').click();
    await page.locator('#settingsDialog').waitFor({state: 'hidden'});
  };
  const stage = page.locator('#mascotStage');
  const cards = page.locator('#mascotImportedGrid [data-model-origin="imported"]');
  const folder = page.locator('[data-mascot-directory]');
  const refresh = async (state, strategy = 'motion-first') => {
    await page.reload();
    await unlock(page, 'page');
    await page.waitForFunction(([state, strategy]) => {
      const data = document.querySelector('#mascotStage').dataset;
      return data.mascotFolder === state && data.mascotStrategy === strategy &&
        data.mascotState === 'running' && Number(data.mascotFrames) >= 2;
    }, [state, strategy]);
    assert.equal(await stage.locator('canvas').count(), 1);
    assert.equal(await stage.getAttribute('data-mascot-panel-loaded'), 'false');
  };
  const library = () => page.evaluate(async () => {
    const read = req => new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const db = await read(indexedDB.open('adpa-mascot-models-v1'));
    try {
      const tx = db.transaction(['models', 'blobs', 'state']);
      const [models, blobs, state] = await Promise.all([
        read(tx.objectStore('models').getAll()), read(tx.objectStore('blobs').count()),
        read(tx.objectStore('state').get('library')),
      ]);
      return {ids: models.map(m => m.id), names: models.map(m => m.name), blobs,
        bytes: models.reduce((n, m) => n + m.totalBytes, 0), handle: state.directory?.handle?.kind ?? null};
    } finally { db.close(); }
  });
  try {
    await page.goto(url);
    await unlock(page, 'page');
    const legacyId = await seedLegacyModel(page, idle);
    await write('model.ZIP', idle);
    await write('nested/ignored.zip', noIdle);
    await write('broken.zip', Buffer.from('invalid'));
    await open();
    await page.locator('#mascotImportFolderBtn').click();
    await folder.filter({hasText: /新增 0.*重复 1.*跳过 1.*失败 1/}).waitFor();
    assert.match(await folder.textContent(), /broken.zip/);
    await cards.first().waitFor();
    const id = await cards.first().getAttribute('data-model-id');
    assert.equal(id, legacyId);
    await cards.first().getByText('Existing', {exact: true}).waitFor();
    await cards.first().getByRole('button', {name: '已选用'}).waitFor();
    assert.equal((await library()).handle, 'directory');
    await cards.first().getByRole('button', {name: '重命名'}).click();
    await cards.first().getByRole('textbox').fill('My character');
    await cards.first().getByRole('button', {name: '保存'}).click();
    await cards.first().getByText('My character', {exact: true}).waitFor();
    await page.evaluate(() => { window.cancelSelection = true; });
    await page.locator('#mascotImportFolderBtn').click();
    await apply();
    const initial = await library();
    assert.deepEqual(initial.ids, [id]);

    // A remembered directory must remain untouched while disabled.
    await page.reload();
    await unlock(page, 'page');
    assert.equal(await page.evaluate(() => window.queries ?? 0), 0);
    assert.equal(await stage.getAttribute('data-mascot-runtime-loaded'), 'false');
    await open();
    await cards.first().waitFor();
    await page.locator('#mascotEnabledSwitch').click();
    await apply();
    await page.locator('#mascotStage[data-mascot-state="running"]').waitFor();
    for (let i = 0; i < 3; i++) {
      await refresh('ready');
      assert.equal(await page.evaluate(() => window.queries), 1);
      assert.deepEqual(await library(), initial);
    }

    // Same source, different assets: change the currently rendered model in place.
    await write('model.ZIP', noIdle);
    await refresh('ready', 'motion-fallback');
    const changed = await library();
    assert.deepEqual(changed.ids, [id]);
    assert.deepEqual(changed.names, ['My character']);
    assert(changed.blobs < initial.blobs, 'removed motions must not leave stale blobs');
    await write('new.zip', idle);
    await page.evaluate(() => sessionStorage.setItem('test-grant', 'prompt'));
    await refresh('permission', 'motion-fallback');
    assert.equal(await page.evaluate(() => window.requests ?? 0), 0);
    assert.deepEqual(await library(), changed);
    await stage.getByRole('button', {name: '模型文件夹需要授权'}).click();
    await page.locator('#mascotAuthorizeFolderBtn').click();
    await cards.nth(1).waitFor();
    assert.equal(await page.evaluate(() => window.requests), 1);
    assert.equal(await stage.getAttribute('data-mascot-model'), id);
    assert.equal((await library()).ids.length, 2);

    await page.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('collection');
      await dir.removeEntry('new.zip');
    });
    await page.locator('#mascotReloadFolderBtn').click();
    await folder.filter({hasText: /新增 0.*重复 1/}).waitFor();
    assert.equal((await library()).ids.length, 2);
    await page.locator('#mascotForgetFolderBtn').click();
    await folder.waitFor({state: 'hidden'});
    assert.equal((await library()).handle, null);
    await refresh('idle', 'motion-fallback');
    assert.equal(await page.evaluate(() => window.queries ?? 0), 0);
    assert.equal((await library()).ids.length, 2);
    assert.deepEqual(errors, []);
    console.log('PASS mascot directory persistence, 3 reloads, update, permission, cache and forget');
    return {mode: 'directory', picker: 'simulated', storage: 'OPFS + IndexedDB', reloads: 3,
      stableId: true, permissionRestored: true, cachedAfterForget: 2};
  } catch (error) {
    console.error('Folder sync diagnostics', errors, await stage.getAttribute('data-mascot-folder'),
      await folder.allTextContents(), await page.getByRole('alert').allTextContents());
    throw error;
  } finally { await context.close(); }
}
