import {ConfigProvider, theme} from 'antd';
import enUS from 'antd/locale/en_US';
import zhCN from 'antd/locale/zh_CN';
import type {ReactNode} from 'react';
import {useSyncExternalStore} from 'react';

function observeAppearance(update: () => void) {
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, {
    attributes: true, attributeFilter: ['lang', 'data-theme'],
  });
  return () => observer.disconnect();
}

function appearance() {
  return document.documentElement.lang + '/' + document.documentElement.dataset.theme;
}

/** Keep every popup within the authorization and scroll surface of its trigger. */
export function AntProvider({children, container, language}: {
  children: ReactNode;
  container: HTMLElement;
  language?: string;
}) {
  const [currentLanguage, mode] = useSyncExternalStore(observeAppearance, appearance).split('/');
  return <ConfigProvider locale={(language ?? currentLanguage) === 'en' ? enUS : zhCN}
      button={{autoInsertSpace:false}}
      theme={{algorithm: mode === 'dark' ? theme.darkAlgorithm : theme.defaultAlgorithm}}
      getPopupContainer={trigger => trigger?.closest<HTMLElement>('dialog[open]') ?? container}>
    {children}
  </ConfigProvider>;
}
