/** Lazy release entry (entry/mascot-panel): registers the Ant Design mascot settings UI via currentScript. */

import type { MascotPanelModuleApi } from './protocol';
import { mountMascotSettingsPanel } from './settings-panel';

const api: MascotPanelModuleApi = {
  mountSettingsPanel: mountMascotSettingsPanel,
};

const script = document.currentScript as (HTMLScriptElement & {
  mascotHost?: { register(moduleApi: MascotPanelModuleApi): void };
}) | null;
script?.mascotHost?.register(api);
