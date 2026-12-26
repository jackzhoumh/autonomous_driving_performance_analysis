import {closeHintPanel} from './curve-source';
import {Button, Dropdown, Tabs} from 'antd';
import {useLayoutEffect, useRef, useState, type KeyboardEvent} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {t} from '../base/i18n/i18n';
import {AntProvider} from './ant-provider';

const glyphs:Record<string,string> = {
  trajectory:'⌖', localizationPose:'⊕', trajectorySequence:'XY', heading:'θ', speed:'v',
  controlErrors:'Δ', faults:'!', obstacles:'▱', statistics:'Σ', runtimeState:'⇄', timing:'◷', cilqrCost:'Ci', solver:'M',
};

interface WorkbenchTab<K extends string> {
  key: K;
  label: string;
  panel: HTMLElement;
}

/** The session owns each panel and authorizes selection. Tabs only present it. */
export function createWorkbenchTabs<K extends string>(
    host: HTMLElement, layout: HTMLElement, scope: 'analysis' | 'settings',
    choose: (key: K) => void) {
  const root = createRoot(host);
  const tabId = (key: K) => scope + '-tab-' + key;

  function Strip({items, active}: {items: WorkbenchTab<K>[]; active: K | null}) {
    const viewport = useRef<HTMLDivElement>(null);
    const content = useRef<HTMLDivElement>(null);
    const moreButton = useRef<HTMLButtonElement>(null);
    const [vertical, setVertical] = useState(layout.clientWidth >= 992);
    const [clipped, setClipped] = useState<K[]>([]);
    const [menuOpen, setMenuOpen] = useState(false);

    useLayoutEffect(() => {
      const orient = () => {
        const side = layout.clientWidth >= 992;
        layout.dataset.tabPlacement = side ? 'start' : 'top';
        setVertical(side);
      };
      orient();
      const observer = new ResizeObserver(orient);
      observer.observe(layout);
      return () => observer.disconnect();
    }, []);

    useLayoutEffect(() => {
      const row = content.current!, scroller = viewport.current!;
      const tabs = Array.from(row.querySelectorAll<HTMLElement>('[role="tab"]'));
      const linkPanels = () => {
        tabs.forEach((tab, index) => {
          const {key, label, panel} = items[index]!;
          tab.dataset.guideChapter = key;
          if (scope==='analysis') tab.dataset.icon = glyphs[key] ?? '';
          if (document.getElementById(tabId(key)) !== tab) tab.setAttribute('id', tabId(key));
          if (tab.getAttribute('aria-controls') !== panel.id) tab.setAttribute('aria-controls', panel.id);
          if (tab.getAttribute('aria-label') !== label) tab.setAttribute('aria-label', label);
          panel.setAttribute('role', 'tabpanel');
          panel.setAttribute('aria-labelledby', tab.id);
          const live = tab.querySelector('[aria-live="polite"]');
          const position = t('第 {0} 个标签，共 {1} 个', index + 1, items.length);
          if (live && live.textContent !== position) live.textContent = position;
        });
      };
      linkPanels();
      const labels = new MutationObserver(linkPanels);
      labels.observe(row, {subtree: true, childList: true, characterData: true,
        attributes: true, attributeFilter: ['id', 'aria-controls']});

      const measure = () => {
        const bounds = scroller.getBoundingClientRect();
        const stripWidth = scroller.parentElement!.clientWidth;
        const hidden = !vertical && bounds.width > 0 && row.scrollWidth > stripWidth
          ? items.filter((_, index) => {
            const rect = tabs[index]!.getBoundingClientRect();
            return rect.left < bounds.left - 1 || rect.right > bounds.right + 1;
          }).map(item => item.key) : [];
        setClipped(previous => previous.join() === hidden.join() ? previous : hidden);
        if (!hidden.length) setMenuOpen(false);
      };
      const resized = () => {
        const selected = tabs.find(tab => tab.getAttribute('aria-selected') === 'true');
        if (selected) {
          const rect = selected.getBoundingClientRect(), bounds = scroller.getBoundingClientRect();
          if (vertical) {
            scroller.scrollTop += Math.min(0, rect.top - bounds.top) + Math.max(0, rect.bottom - bounds.bottom);
          } else {
            scroller.scrollLeft += Math.min(0, rect.left - bounds.left) + Math.max(0, rect.right - bounds.right);
          }
        }
        measure();
      };
      resized();
      const size = new ResizeObserver(resized);
      size.observe(scroller);
      size.observe(row);
      scroller.addEventListener('scroll', measure, {passive: true});
      return () => {
        size.disconnect();
        labels.disconnect();
        scroller.removeEventListener('scroll', measure);
      };
    }, [items, active, vertical]);

    function openMore(open:boolean) {
      if (open && moreButton.current) closeHintPanel(moreButton.current);
      setMenuOpen(open);
    }
    function navigate(key: K) {
      setMenuOpen(false);
      choose(key);
      if (scope === 'analysis') document.getElementById(tabId(key))?.focus({preventScroll: true});
    }

    function onKey(event: KeyboardEvent<HTMLDivElement>) {
      if (event.key === 'Escape' && menuOpen) {
        event.preventDefault();
        event.stopPropagation();
        setMenuOpen(false);
        moreButton.current?.focus({preventScroll: true});
        return;
      }
      const tab = (event.target as Element).closest('[role="tab"]');
      if (!tab) return;
      const index = items.findIndex(item => document.getElementById(tabId(item.key)) === tab);
      const previous = vertical ? 'ArrowUp' : 'ArrowLeft';
      const next = vertical ? 'ArrowDown' : 'ArrowRight';
      const directions: Record<string, number> = {
        [previous]: (index + items.length - 1) % items.length,
        [next]: (index + 1) % items.length, Home: 0, End: items.length - 1,
      };
      const destination = directions[event.key];
      if (destination !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        navigate(items[destination]!.key);
      }
    }

    const more = !vertical && clipped.length > 0;
    return <div className="workbench-tab-strip" onKeyDownCapture={onKey}>
      <div className="workbench-tab-viewport" ref={viewport}>
        <div className="workbench-tab-content" ref={content}>
          <Tabs activeKey={active ?? ''} tabPlacement={vertical ? 'start' : 'top'}
              animated={false} tabBarGutter={vertical ? 0 : 16}
              styles={{header: {margin: 0, width: vertical ? '100%' : undefined},
                item: vertical ? {padding: 0, justifyContent: 'stretch'} : undefined,
                body: {display: 'none'}}}
              onTabClick={key => choose(key as K)}
              items={items.map(({key, label}) => ({key, label:
                <span data-tab={scope === 'analysis' ? key : undefined}
                    data-settings-key={scope === 'settings' ? key : undefined}
                    className={active === key ? 'active' : undefined}>{label}</span>}))}/>
        </div>
      </div>
      {more && <Dropdown trigger={['click']} open={menuOpen} onOpenChange={openMore}
          autoFocus destroyOnHidden placement="bottomRight"
          getPopupContainer={trigger => trigger.closest<HTMLElement>('dialog[open]') ?? host}
          menu={{items: items.filter(item => clipped.includes(item.key)).map(({key, label}) => ({key, label})),
            onClick: ({key}) => navigate(key as K)}}>
        <Button data-help="more-tabs" ref={moreButton} type="text" aria-haspopup="menu" aria-expanded={menuOpen}
            onKeyDown={event => {
              if (event.key === 'ArrowDown') { event.preventDefault(); openMore(true); }
            }}>{t('更多')} ▾</Button>
      </Dropdown>}
    </div>;
  }

  return (items: WorkbenchTab<K>[], active: K | null) => {
    host.hidden = items.length === 0;
    flushSync(() => root.render(<AntProvider container={host}><Strip items={items} active={active}/></AntProvider>));
  };
}
