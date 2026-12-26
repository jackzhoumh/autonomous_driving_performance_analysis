/** Lazy release entry (entry/mascot-runtime): registers MascotStageController via currentScript. */

import { setLanguage } from '../../../base/i18n/i18n';
import {CubismWebAdapter, measureModelCanvas, renderOptionsFromConfig} from '../../../components/mascot/cubism-web-adapter';
import type { MascotRuntimeModuleApi } from './protocol';
import { MascotStageController } from './stage';

function syncLocaleFromDocument(): void {
  setLanguage(document.documentElement.lang === 'en' ? 'en' : 'zh-CN');
}

syncLocaleFromDocument();

const api: MascotRuntimeModuleApi = {
  measureModelCanvas,
  createPreview() {
    const adapter = new CubismWebAdapter();
    return {
      async load(canvas, bundle, config, current) {
        await adapter.initialize(canvas, 1.5);
        if (!current()) throw new DOMException('Cancelled', 'AbortError');
        const loaded = await adapter.loadModel(bundle, {
          ...renderOptionsFromConfig(config), scale: 1, offsetX: 0, offsetY: 0,
          pointerTracking: false, tapInteraction: false,
        }, current);
        return {width: loaded.canvasWidth, height: loaded.canvasHeight};
      },
      resize: (width, height) => adapter.resize(width, height, 1.5),
      draw(dt) { adapter.update(dt); adapter.render(); },
      dispose: () => adapter.dispose(),
    };
  },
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
