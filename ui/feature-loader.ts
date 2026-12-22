import type {FeatureId} from '../components/security/release-payload';
import {accessOperation} from '../components/security/access';

let load: (id: FeatureId) => Promise<Blob>;
let reactRuntime: unknown;
const modules = new Map<FeatureId, Promise<unknown>>();

export function bindFeatureLoader(read: typeof load, react: unknown) {
  load = read;
  reactRuntime = react;
}

export async function loadFeature<T>(id: FeatureId): Promise<T> {
  const access = accessOperation('page');
  let pending = modules.get(id);
  if (!pending) {
    pending = (async () => {
      const source = await (await load(id)).text();
      access.check();
      let api: unknown;
      const script = Object.assign(document.createElement('script'), {
        reactRuntime, registerFeature(value: unknown) { api = value; }
      });
      script.textContent = source;
      try { document.body.append(script); }
      finally { script.remove(); }
      if (!api) throw Error('Offline feature did not start: ' + id);
      return api;
    })();
    modules.set(id, pending);
  }
  try {
    const api = await pending;
    access.check();
    return api as T;
  } catch (error) {
    if (modules.get(id) === pending) modules.delete(id);
    throw error;
  }
}
