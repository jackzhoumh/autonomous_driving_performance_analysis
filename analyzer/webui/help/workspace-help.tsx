import {Button, Empty, Input, Menu, Modal, Select} from 'antd';
import {useLayoutEffect, useMemo, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {currentLanguage, t} from '../../../base/i18n/i18n';
import type {AnalysisProfile} from '../../../components/contracts/types';
import {AntProvider} from '../../../ui/ant-provider';
import {byAction, byChapter, chapters, local, type Article, type Chapter} from './manual';
import {signalArticle, signalDictionary} from './signals';

export const guideLabel = () => t('使用帮助');
function searchText(article:Article) {
  return [article.id,article.terms,...article.title,...article.body].join(' ').normalize('NFKC').toLowerCase();
}
function Manual({initial, sections, close, host}:{initial:string;sections:Chapter[];close:()=>void;host:HTMLElement}) {
  const [key,setKey]=useState(initial), [query,setQuery]=useState(''), [entry,setEntry]=useState('');
  const reading=useRef<HTMLDivElement>(null), menu=useRef<HTMLElement>(null);
  const chapter=sections.find(section=>section.id===key) ?? sections[0];
  const index=useMemo(()=>sections.flatMap(section=>[section,...section.entries].map(article=>
    ({section,article,text:searchText(article)}))),[sections]);
  const words=query.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean);
  const hits=words.length ? index.filter(row=>words.every(term=>row.text.includes(term))) : [];
  function go(section:string, id='') { setKey(section); setEntry(id); setQuery(''); }
  useLayoutEffect(()=>{
    const nav=menu.current;
    const selected=Array.from(nav?.querySelectorAll<HTMLElement>('[data-guide-nav]') ?? []).find(el=>el.dataset.guideNav===key);
    if (nav && selected && nav.clientHeight>0) {
      const item=selected.getBoundingClientRect(), bounds=nav.getBoundingClientRect();
      if (item.top<bounds.top || item.bottom>bounds.bottom) nav.scrollTop+=item.top-bounds.top-nav.clientHeight/2;
    }
    const pane=reading.current;
    if (!pane) return;
    pane.scrollTop=0;
    if (words.length) return;
    const item=Array.from(pane.querySelectorAll<HTMLElement>('[data-guide-article]')).find(el=>el.dataset.guideArticle===entry);
    if (item) { pane.scrollTop+=item.getBoundingClientRect().top-pane.getBoundingClientRect().top; item.focus({preventScroll:true}); }
    else if (entry) pane.focus({preventScroll:true});
  },[key,entry,query]);
  const options=sections.map(s=>({value:s.id,label:local(s.title)}));
  return <AntProvider container={host}><Modal open centered getContainer={false} onCancel={close}
    width="min(980px, 97vw)" footer={null} title={guideLabel()} keyboard={false}
    focusable={{focusTriggerAfterClose:false}} styles={{body:{minWidth:0}}}>
    <div data-guide-layout="">
      <Input.Search allowClear aria-label={t('搜索帮助')} placeholder={t('搜索功能、信号或字段路径')}
        value={query} onChange={e=>setQuery(e.target.value)} onSearch={value=>setQuery(value)}/>
      <div data-guide-columns="">
        <nav ref={menu} data-guide-menu="" aria-label={t('帮助目录')}><Menu mode="inline" selectedKeys={[key]}
          items={options.map(o=>({key:o.value,label:<span data-guide-nav={o.value}>{o.label}</span>}))} onClick={e=>go(e.key)}/></nav>
        <div data-guide-select=""><Select virtual={false} aria-label={t('帮助目录')} value={key} options={options}
          getPopupContainer={trigger=>trigger.parentElement!} onChange={value=>go(value)}/></div>
        <div data-guide-reading="" ref={reading} role="region" aria-label={t('帮助正文')} tabIndex={0}>
          {words.length ? <>
            <p role="status">{t('找到 {0} 条帮助',hits.length)}</p>
            {hits.length ? <ul>{hits.map(({section,article})=><li key={article.id}>
              <Button type="link" onClick={()=>go(section.id,article.id)}>{local(article.title)}</Button>
              <small>{section.id==='dictionary' && article!==section ? article.id.replace(/^binding\./,'') : local(section.title)}</small></li>)}</ul> :
              <Empty description={t('未找到匹配项，可改用曲线名、逻辑键或字段路径。')}/>}
          </> : <>
            <h3>{local(chapter.title)}</h3><p>{local(chapter.body)}</p>
            {chapter.entries.map(article=><section key={article.id} data-guide-article={article.id} aria-current={entry===article.id?'location':undefined} tabIndex={-1}>
              <h4>{local(article.title)}</h4>
              {chapter.id==='dictionary' && <code>{article.id.startsWith('binding.')?article.id.slice(8):article.id}</code>}
              <p>{local(article.body)}</p>
            </section>)}
          </>}
        </div>
      </div>
    </div>
  </Modal></AntProvider>;
}

export function createWorkspaceHelp(workspace:HTMLElement, profile:()=>AnalysisProfile, initial: (source:string)=>string, hasRecording:()=>boolean) {
  const shell=document.createElement('dialog');
  shell.dataset.guideDocument=''; shell.setAttribute('role','presentation');
  workspace.append(shell);
  const root=createRoot(shell);
  let opener:HTMLElement|undefined;
  function close() {
    if (!shell.open) return;
    flushSync(()=>root.render(null));
    shell.close();
    if (opener?.isConnected && !opener.closest('[inert],[hidden]')) opener.focus({preventScroll:true});
    opener=undefined;
  }
  shell.addEventListener('cancel',event=>{event.preventDefault();close();});
  shell.addEventListener('keydown',event=>{
    if (event.key==='Escape' && shell.querySelector('[role="combobox"][aria-expanded="true"]')) event.preventDefault();
  },true);
  shell.addEventListener('keydown',event=>{
    if (event.key==='Escape' && !event.defaultPrevented) {
      event.preventDefault(); event.stopPropagation(); close();
    }
  });
  workspace.addEventListener('click',event=>{
    const button=event.target instanceof Element ? event.target.closest<HTMLElement>('[data-guide-open]') : null;
    if (!button || shell.open || !window.centuryAccess.allowed('page')) return;
    const chapter=initial(button.dataset.guideOpen!);
    opener=button; shell.showModal();
    const entries=signalDictionary(profile());
    // Runtime timing names and raw evidence can be specific to the currently visible recording and tab.
    const observed=new Map<string,Set<string>>(), live=new Map<string,Article>();
    const locale=currentLanguage()==='en'?1:0;
    if (hasRecording()) for (const row of workspace.querySelectorAll<HTMLElement>('[data-curve-source]')) {
      if (row.closest('[hidden],[inert]') || !row.getClientRects().length) continue;
      const name=row.dataset.seriesLabel ?? row.textContent?.trim(), evidence=row.dataset.curveSource;
      if (!name || !evidence) continue;
      const key=row.dataset.signal;
      if (key) {
        const values=observed.get(key) ?? new Set<string>();
        values.add(evidence); observed.set(key,values);
      } else {
        const identity=name+'\n'+evidence;
        if (!live.has(identity)) live.set(identity,{id:'recording.'+live.size,title:[name,name],body:[evidence,evidence]});
      }
    }
    for (const entry of entries) {
      const values=observed.get(entry.id);
      if (!values) continue;
      const text=[local(entry.body),locale?'Current recording':'当前录包',...values].join('\n');
      entry.body=locale?[entry.body[0],text]:[text,entry.body[1]];
    }
    const sections=chapters.map(c=>c.id==='dictionary' ? {...c,entries:[...entries,...live.values()]} : c);
    flushSync(()=>root.render(<Manual initial={chapter} sections={sections} close={close} host={shell}/>));
  });
  return close;
}

function actionOf(node:HTMLElement) {
  const action=node.dataset.chartAction ?? node.dataset.fitAxis ?? node.dataset.part;
  if (action && byAction.has(action)) return byAction.get(action);
  if (node.id) {
    // Look up through the same DOM API as the release mapper, including controls rebuilt by React.
    for (const [id,article] of byAction) if (document.getElementById(id)===node) return article;
  }
  const marked=node.closest<HTMLElement>('[data-help]')?.dataset.help;
  if (marked && byAction.has(marked)) return byAction.get(marked);
}
export function describeControl(node:HTMLElement, profile:AnalysisProfile, chapterKey:string):string {
  const evidence=node.dataset.curveSource;
  const signal=node.dataset.signal && signalArticle(profile,node.dataset.signal);
  if (signal) return [local(signal.title),evidence,local(signal.body)].filter(Boolean).join('\n');
  if (evidence) return evidence;
  if (node.hasAttribute('data-guide-open')) return local(byAction.get('help')!.body);
  const tab=node.closest<HTMLElement>('[role="tab"]');
  const tabChapter=tab && byChapter.get(tab.dataset.guideChapter ?? '');
  if (tabChapter) return local(tabChapter.body);
  if (node===document.getElementById('bindingKey') && node instanceof HTMLSelectElement) {
    const selected=signalArticle(profile,'binding.'+node.value);
    if (selected) return [local(byAction.get('bindingKey')!.body),local(selected.title),local(selected.body)].join('\n');
  }
  const parameter=node.dataset.mpcParameter;
  if (parameter) {
    const info=node.closest('label'), notes=info?.querySelector('small')?.textContent;
    return [info?.querySelector('span')?.textContent, local(byAction.get('solverBounds')!.body), notes].filter(Boolean).join('\n');
  }
  const feature=actionOf(node);
  const native=node.dataset.hintText ?? node.dataset.hintTitle ?? node.title;
  const label=node.closest('label');
  const name=node.getAttribute('aria-label') || node.getAttribute('placeholder') ||
    label?.querySelector('span')?.textContent || label?.firstChild?.textContent?.trim() ||
    (node.matches('button,summary,a,[role="menuitem"],[role="option"]')?node.textContent?.trim():'');
  if (feature) return [name || local(feature.title),local(feature.body),native].filter((v,i,a)=>v && a.indexOf(v)===i).join('\n');
  if (native) return native;
  const context=byChapter.get(chapterKey);
  if (!context) return name ?? '';
  return [name,local(context.body)].filter(Boolean).join('\n');
}
