import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';

const zip = await import(pathToFileURL(process.argv[2]));
zip.configure({useWebWorkers: false});
const writer = new zip.ZipWriter(new zip.BlobWriter());
await writer.add('样例.txt', new zip.TextReader('offline ZIP'));
const reader = new zip.ZipReader(new zip.BlobReader(await writer.close()));
try {
  const entries = await reader.getEntries();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].filename, '样例.txt');
  assert.equal(await entries[0].getData(new zip.TextWriter()), 'offline ZIP');
} finally {
  await reader.close();
}
