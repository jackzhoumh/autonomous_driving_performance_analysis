/** Lazy release entry (entry/mascot-runtime): registers MascotStageController via currentScript. */

import { setLanguage } from '../../../base/i18n/i18n';
import type { MascotRuntimeModuleApi } from './protocol';
import { MascotStageController } from './stage';

function syncLocaleFromDocument(): void {
  setLanguage(document.documentElement.lang === 'en' ? 'en' : 'zh-CN');
}

syncLocaleFromDocument();

const api: MascotRuntimeModuleApi = {
  createStage(host, callbacks) {
    syncLocaleFromDocument();
    const controller = new MascotStageController(host, callbacks);
    const originalRefresh = controller.refreshLanguage.bind(controller);
    controller.refreshLanguage = () => {
      syncLocaleFromDocument();
      originalRefresh();
    };
    return controller;
  },
};

const script = document.currentScript as (HTMLScriptElement & {
  mascotHost?: { register(moduleApi: MascotRuntimeModuleApi): void };
}) | null;
script?.mascotHost?.register(api);
