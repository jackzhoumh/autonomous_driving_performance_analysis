import {settingsDatabase, settingsObjectStore} from '../../common/settings-cache.ts';
import {setTimeout as delay} from 'node:timers/promises';

/** Read the real committed record, or clear one group to reproduce a first migration. */
export function settingsRecord(page, group, operation = 'get') {
  return page.evaluate(async ({name, table, group, operation}) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(table, operation === 'get' ? 'readonly' : 'readwrite');
        const request = tx.objectStore(table)[operation](group);
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }, {name: settingsDatabase, table: settingsObjectStore, group, operation});
}

export async function waitForSettingsRecord(page, group, matches) {
  const end = Date.now() + 5000;
  do {
    const record = await settingsRecord(page, group);
    if (matches(record)) return record;
    await delay(25);
  } while (Date.now() < end);
  throw Error('Timed out waiting for a committed ' + group + ' setting');
}
