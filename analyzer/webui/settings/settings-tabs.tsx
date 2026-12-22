import {t} from '../../../base/i18n/i18n';
import {createWorkbenchTabs} from '../../../ui/workbench-tabs';
import {$} from '../../../ui/ui';

const allTabs = {
  profile: '配置管理',
  sources: '消息源与时间关联',
  signals: '信号映射',
  display: '标签页显示',
  mascot: '看板娘',
  advanced: '高级配置',
  logs: '日志',
  licenses: '第三方组件与许可',
} as const;
export type SettingsTab = keyof typeof allTabs;
const bundledMascot = typeof __MASCOT_BUNDLED__ === 'undefined' ? true : __MASCOT_BUNDLED__;
export const settingsTabs = (Object.keys(allTabs) as SettingsTab[]).filter(key => bundledMascot || key !== 'mascot');
export const tabLabel = (id:SettingsTab) => t(allTabs[id]);
export const panelId = (key:SettingsTab) => key === 'licenses' ? 'thirdPartyLicenses' : 'settings-'+key;

export function createSettingsTabs(host: HTMLElement, choose: (key: SettingsTab) => void) {
  const render = createWorkbenchTabs(host, $('settingsLayout'), 'settings', choose);
  return (active: SettingsTab) => render(settingsTabs.map(key => ({
    key, label: tabLabel(key), panel: $(panelId(key)),
  })), active);
}
