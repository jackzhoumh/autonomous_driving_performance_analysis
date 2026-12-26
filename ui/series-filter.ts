import {t} from '../base/i18n/i18n';
import {text} from './ui';

/** Search hides choices only. Apply bulk edits once per action, including integral cards. */
export function seriesFilter(host:HTMLElement, commit:()=>void) {
  const bar=text('div',''), query=document.createElement('input'), count=document.createElement('span');
  const group=document.createElement('select');
  bar.dataset.seriesFilter='';
  query.type='search';
  const choices=Array.from(host.children).flatMap(card=>{
    const input=card.querySelector('input[type=checkbox]') as HTMLInputElement|null;
    if (!input || input.matches('#fullPlanning')) return [];
    return [{card:card as HTMLElement, input, initial:input.checked}];
  });
  const names=['全部来源','规划','控制','定位','道路'];
  const actions=['显示匹配','关闭匹配','恢复默认'];
  const buttons=actions.map((_,i)=>{
    const button=document.createElement('button');
    button.type='button';
    button.onclick=()=>{
      if (i===2) { query.value=''; group.value='0'; }
      for(const {card,input,initial} of choices) {
        if (i===2 || !card.hidden && !input.disabled) input.checked=i===2?initial:i===0;
      }
      commit();
      update();
    };
    return button;
  });
  names.forEach((_,i)=>group.add(new Option('',String(i))));
  bar.append(query,group,...buttons,count);
  for(const el of [query,group,...buttons])el.dataset.help='filter-series';
  host.before(bar);
  function update() {
    const term=query.value.trim().normalize('NFKC').toLowerCase();
    query.placeholder=t('搜索曲线、字段或单位');
    query.setAttribute('aria-label',query.placeholder);
    group.setAttribute('aria-label',t('筛选信号来源'));
    buttons.forEach((b,i)=>b.textContent=t(actions[i]!));
    names.forEach((n,i)=>group.options[i]!.label=t(n));
    let matched=0, chosen=0, valid=0;
    const present=new Set<number>();
    for(const {card,input} of choices) {
      const label=input.closest('label')!, signal=label.dataset.signal ?? '';
      const key=signal.slice(signal.indexOf('.')+1);
      const kind=/planning|integrated/i.test(key) ? 1 : /localization/.test(key) ? 3 :
        /lane|road|line/.test(key) ? 4 : 2;
      present.add(kind);
      const hide=!!(term && ![signal,label.textContent,label.dataset.curveSource].join(' ').normalize('NFKC').toLowerCase().includes(term)) ||
          !!group.selectedIndex && group.selectedIndex!==kind;
      if(card.hidden!==hide)card.hidden=hide;
      if(!card.hidden)++matched;
      if(input.checked)++chosen;
      if(!label.querySelector('.unavailable') && !input.disabled)++valid;
    }
    for (let i=1;i<names.length;i++) group.options[i]!.disabled=!present.has(i);
    buttons[0]!.disabled=buttons[1]!.disabled=!matched;
    count.textContent=t('匹配 {0} · 已选 {1} · 可用 {2} / {3}',matched,chosen,valid,choices.length);
  }
  query.oninput=group.onchange=update;
  update();
  return update;
}
