import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// Only build and regression tools read this file. Never bundle local paths.
const output = fileURLToPath(new URL('../out/', import.meta.url));
const defaultMap = path.join(output, 'recording-samples.local.json');

export function loadSamples(file: string) {
  const entries = new Map<string, string>();
  if (existsSync(file)) {
    let config: unknown;
    try {
      config = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw Error('Cannot read the local recording sample map.');
    }
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw Error('Expected an object in the local recording sample map.');
    }
    for (const [id, value] of Object.entries(config)) {
      if (!/^(sample-[a-z0-9-]+|road-map|horizons|legacy-output)$/.test(id) ||
          typeof value !== 'string' || !value.trim() || value.includes('\0')) {
        throw Error('Invalid local recording sample entry.');
      }
      const resolved = path.resolve(path.dirname(file), value);
      if (id.startsWith('sample-') && /\.(mcap|record)$/i.test(value)) {
        throw Error('Use a recording stem without its file extension for ' + id);
      }
      if ([...entries.values()].includes(resolved)) {
        throw Error('Duplicate local sample path for ' + id);
      }
      entries.set(id, resolved);
    }
  }

  // Paired formats share a stable ID, even if their original stem is renamed.
  function resolve(name: string): string {
    const parts = /^(sample-[a-z0-9-]+)(\.(?:mcap|record(?:\.\d+)?))?$/.exec(name);
    if (parts) {
      const stem = entries.get(parts[1]) ?? path.join(path.dirname(file), 'samples', parts[1]);
      return stem + (parts[2] ?? '');
    }
    if (name === 'road-map' || name === 'horizons') {
      const value = entries.get(name);
      if (!value) throw Error('Configure ' + name + ' in the local recording sample map.');
      return value;
    }
    throw Error('Expected an anonymous recording sample ID.');
  }

  function input(arg: string, root = process.cwd()) {
    if (/^sample-[a-z0-9-]+\.(mcap|record(?:\.\d+)?)$/.test(arg) && !existsSync(arg)) {
      return {file: resolve(arg), name: arg};
    }
    const filePath = path.resolve(root, arg);
    const ext = /\.(?:mcap|record(?:\.\d+)?)$/i.exec(filePath)?.[0] ?? '';
    for (const [id, stem] of entries) {
      if (id.startsWith('sample-') && filePath === stem + ext) {
        return {file: filePath, name: id + ext};
      }
    }
    const basename = path.basename(filePath);
    const name = /^sample-[a-z0-9-]+\.(mcap|record(?:\.\d+)?)$/.test(basename)
      ? basename : 'external' + ext;
    return {file: filePath, name};
  }

  return {resolve, input, legacyOutput: entries.get('legacy-output')};
}

export const samples = loadSamples(defaultMap);
