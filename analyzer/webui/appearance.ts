import {normalizeWorkbench,type WorkbenchLayout} from '../common/workbench';
import { setLanguage, t, translate, type Language, type UiMessage } from '../../base/i18n/i18n';
import product from '../../base/i18n/product.json';
import type { AnalysisTab } from '../../components/contracts/types';
import { normalizeTabLayout, type TabLayout } from '../common/tab-layout';
import { $ } from '../../ui/ui';
import {settingsCache} from '../app/worker-asset';
import {accessOperation} from '../../components/security/access';
import {trackButtonWork} from './logging/button-timing';

type Theme = 'light' | 'dark';
interface AppearancePreferences { workbench: WorkbenchLayout; locale: Language; theme: Theme; tabLayout: TabLayout; startupDiagnostics?: boolean; }
export const analysisTabs = new Map([...$('tabs').querySelectorAll<HTMLButtonElement>('[data-tab]')].map(button => {
  const id = button.dataset.tab as AnalysisTab;
  return [id, {label: button.textContent!, page: $(id + 'Page')}] as const;
}));
export const defaultTabOrder = [...analysisTabs.keys()];
const statuses = new Map<HTMLElement, UiMessage | undefined>();
const preferences = loadPreferences();

function loadPreferences(): AppearancePreferences {
  const saved = settingsCache.read('appearance');
  return {
    workbench:normalizeWorkbench(saved?.workbench),
    locale: saved?.locale === 'en' ? 'en' : 'zh-CN',
    theme: saved?.theme === 'dark' ? 'dark' : 'light',
    tabLayout: normalizeTabLayout(saved, defaultTabOrder),
    startupDiagnostics: saved?.startupDiagnostics,
  };
}

function savePreferences(before: object, after: object) {
  void trackButtonWork(settingsCache.save([{group: 'appearance', before, after}], accessOperation('page')))
      .catch(reason => { if (reason?.name !== 'AbortError') throw reason; });
}

export function saveWorkbench(layout:WorkbenchLayout) {
  const before = preferences.workbench;
  preferences.workbench = layout;
  savePreferences({workbench:before}, {workbench:layout});
}

export function analysisTabLayout(): TabLayout { return preferences.tabLayout; }

export function applyAnalysisTabLayout(layout: TabLayout) {
  preferences.tabLayout = layout;
}

export function applyStartupDiagnostics(value: boolean | undefined) {
  preferences.startupDiagnostics = value;
}

export function showStatus(id: string, copy?: UiMessage) {
  const element = $(id);
  statuses.set(element, copy);
  renderStatus(element, copy);
}

function renderStatus(element: HTMLElement, copy?: UiMessage) {
  element.textContent = copy ? translate(copy) : '';
  element.title = copy?.detail ?? '';
}

let refreshAppearance = () => {};
export function appearancePreferences() { return preferences; }
export function changeLanguage(locale: Language) {
  savePreferences({locale: preferences.locale}, {locale});
  preferences.locale = locale;
  refreshAppearance();
}
export function toggleTheme() {
  const theme = preferences.theme === 'light' ? 'dark' : 'light';
  savePreferences({theme: preferences.theme}, {theme});
  preferences.theme = theme;
  refreshAppearance();
}
export function initAppearance(onLanguageChange: () => void, renderHeader: () => void) {
  const staticText = new Map<Text, string>();
  const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (node.data.trim() && !node.parentElement?.closest('title, script, style, pre, textarea')) staticText.set(node, node.data);
  }
  const attributes = ['aria-label', 'placeholder', 'title'] as const;
  const staticAttributes = [...document.querySelectorAll('[aria-label], [placeholder], [title]')].flatMap(element =>
    attributes.flatMap(name => {
      const value = element.getAttribute(name);
      return value ? [{ element, name, value }] : [];
    }),
  );

  function refreshLanguage() {
    const { locale } = preferences;
    setLanguage(locale);
    document.documentElement.lang = locale;
    document.title = product[locale];
    document.documentElement.dataset.theme = preferences.theme;
    for (const [node, original] of staticText) {
      if (node.isConnected) node.data = original.replace(original.trim(), t(original.trim()));
    }
    for (const { element, name, value } of staticAttributes) element.setAttribute(name, t(value));
    for (const [element, copy] of statuses) renderStatus(element, copy);
    renderHeader();
    onLanguageChange();
  }
  refreshAppearance = refreshLanguage;
  refreshLanguage();
}
