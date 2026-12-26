import {LayoutOutlined} from '@ant-design/icons';
import {Button, Checkbox, Popover, Radio, Slider} from 'antd';
import {useState} from 'react';
import {t} from '../../base/i18n/i18n';
import {$, buttonById, dialogById, text} from '../../ui/ui';
import {normalizeWorkbench,type WorkbenchLayout} from '../common/workbench';
import {appearancePreferences,saveWorkbench} from './appearance';

const panes = {directory:'本页目录',cycle:'周期信息',readings:'节点读数',sources:'信号来源',hidden:'隐藏'};
const modes = {standard:'标准',compact:'紧凑',focus:'专注'};
const options = (labels:Record<string,string>) => Object.entries(labels).map(([value,label])=>({value,label:t(label)}));

export function LayoutMenu() {
  const [layout,setLayout] = useState(appearancePreferences().workbench);
  const [open,setOpen] = useState(false);
  function change(patch:Partial<WorkbenchLayout>) {
    const next = normalizeWorkbench({...layout,...patch});
    setLayout(next);
    saveWorkbench(next);
    applyLayout();
  }
  function view() {
    setOpen(false);
    const drawer = dialogById('inspectorDrawer');
    if ($('analysisInspector').hidden) drawer.showModal();
    refreshInspector();
  }
  return <Popover trigger="click" open={open} onOpenChange={setOpen} placement="bottomRight"
    content={<div data-layout-menu="" data-keyboard-local="" onKeyDown={e=>{
      if (e.key==='Escape') {setOpen(false); buttonById('workspaceLayout').focus();}
    }}>
      <strong>{t('工作区布局')}</strong>
      <Radio.Group aria-label={t('工作区布局')} optionType="button" buttonStyle="solid"
        options={options(modes)} value={layout.mode} onChange={e=>change({mode:e.target.value})}/>
      <Checkbox checked={layout.collapsed} onChange={e=>change({collapsed:e.target.checked})}>{t('收起左侧导航')}</Checkbox>
      <span>{t('导航宽度')} · {layout.sidebar} px</span>
      <Slider aria-label={t('导航宽度')} min={160} max={260} value={layout.sidebar}
        onChange={sidebar=>setLayout({...layout,sidebar})} onChangeComplete={sidebar=>change({sidebar})}/>
      <strong>{t('辅助区域')}</strong>
      <Radio.Group aria-label={t('辅助区域')} options={options(panes)} value={layout.pane}
        onChange={e=>change({pane:e.target.value})}/>
      <span>{t('详情宽度')} · {layout.inspector} px</span>
      <Slider aria-label={t('详情宽度')} min={260} max={420} value={layout.inspector}
        onChange={inspector=>setLayout({...layout,inspector})} onChangeComplete={inspector=>change({inspector})}/>
      <div className="row"><Button onClick={()=>change(normalizeWorkbench(null))}>{t('恢复默认布局')}</Button>
        {layout.pane!=='directory' && layout.pane!=='hidden' &&
          <Button type="primary" onClick={view}>{t('查看详情')}</Button>}
      </div>
    </div>}>
    <Button id="workspaceLayout" data-help="workspace-layout" aria-expanded={open} icon={<LayoutOutlined/>}>{t('布局')}</Button>
  </Popover>;
}

function applyLayout() {
  const layout = appearancePreferences().workbench, host = $('analysisWorkspace');
  host.dataset.mode = layout.mode;
  host.dataset.pane = layout.pane;
  host.toggleAttribute('data-rail',layout.collapsed);
  host.style.setProperty('--rail-width',(layout.collapsed ? 48 : layout.sidebar)+'px');
  host.style.setProperty('--inspector-width',layout.inspector+'px');
  const docked = layout.mode!=='focus' && host.clientWidth >= 1200 && innerHeight>=600 &&
    layout.pane!=='directory' && layout.pane!=='hidden';
  $('analysisInspector').hidden = !docked;
  if (docked) dialogById('inspectorDrawer').close();
  refreshInspector();
}

let refreshFrame = 0;
export function refreshInspector() {
  if (refreshFrame || ($('analysisInspector').hidden && !dialogById('inspectorDrawer').open)) return;
  refreshFrame = requestAnimationFrame(()=>{
    refreshFrame = 0;
    const {pane} = appearancePreferences().workbench;
    const drawer = dialogById('inspectorDrawer').open;
    const holder = drawer ? $('drawerContents') : $('analysisInspector').querySelector('div')!;
    const title = drawer ? $('inspectorHeading') : $('analysisInspector').querySelector('h3')!;
    title.textContent = t(panes[pane]);
    const panel = $('analysisSections').querySelector<HTMLElement>('.page:not([hidden])');
    const values = new Set<string>();
    if (pane==='cycle' && !$('timelinePanel').hidden) {
      for (const el of $('cycleMeta').querySelectorAll<HTMLElement>(':scope > :not([hidden])')) values.add(el.textContent ?? '');
      for (const el of $('pinList').querySelectorAll('label span')) values.add(t('叠加周期')+' · '+el.textContent);
    } else if (panel && $('cycleNotice').hidden && !$('timelinePanel').hidden) {
      if (pane==='readings') {
        const active = panel.querySelector<HTMLElement>('[data-reading-active] [data-chart-readout]');
        if (active?.dataset.readingTime) values.add(active.innerText);
      } else {
        for (const node of panel.querySelectorAll<HTMLElement>('[data-curve-source]')) {
          if (node.dataset.curveSource && !node.closest('[hidden]')) values.add(node.dataset.curveSource);
        }
      }
    }
    if (!values.size) values.add(t(pane==='readings'?'请在图表上选择采样点。':'暂无可用数据'));
    const lines = [...values];
    if (lines.length!==holder.children.length || lines.some((line,i)=>holder.children[i]?.textContent!==line)) {
      holder.replaceChildren(...lines.map(line=>text('p',line)));
    }
  });
}

export function installWorkbench() {
  const host = $('analysisWorkspace'), toggle = buttonById('toggleTools');
  function expand(value:boolean) {
    host.toggleAttribute('data-expanded-tools',value);
    toggle.setAttribute('aria-expanded',String(value));
    toggle.textContent = t(value?'收起':'更多操作');
  }
  toggle.onclick = ()=>expand(!host.hasAttribute('data-expanded-tools'));
  $('closeInspector').onclick = ()=>dialogById('inspectorDrawer').close();
  host.addEventListener('chart-reading',refreshInspector);
  host.addEventListener('change',refreshInspector);
  host.addEventListener('click',refreshInspector);
  host.addEventListener('focusin',event=>{
    const node=event.target;
    if (!(node instanceof HTMLElement) || !node.closest('#analysisSections') || node.closest('dialog,.is-fullscreen')) return;
    requestAnimationFrame(()=>{
      if (node!==document.activeElement || !node.matches(':focus-visible')) return;
      const top=$('analysisNavigation').getBoundingClientRect().bottom;
      const y=node.getBoundingClientRect().top;
      if (y<top) window.scrollBy({top:y-top-8,behavior:'instant'});
    });
  });
  const resize = new ResizeObserver(applyLayout);
  resize.observe(host);
  window.addEventListener('resize',applyLayout);
  new MutationObserver(()=>expand(host.hasAttribute('data-expanded-tools')))
      .observe(document.documentElement,{attributes:true,attributeFilter:['lang']});
  applyLayout();
}
