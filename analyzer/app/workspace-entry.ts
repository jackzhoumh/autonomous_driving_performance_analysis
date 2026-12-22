import {normalizeMascotConfig} from '../../components/mascot/types';
import {accessOperation} from '../../components/security/access';
import {validateProfile} from '../common/profile';
import {settingsCache} from './worker-asset';

const script = document.currentScript as HTMLScriptElement & {ready: Promise<void>; reveal(): void};
script.ready = (async () => {
  const access = accessOperation('page');
  await settingsCache.restore({
    profile: validateProfile,
    ...(__MASCOT_BUNDLED__ ? {mascot: normalizeMascotConfig} : {}),
  }, access);
  access.check();
  script.reveal();
  await import('./main');
})();
