import {Affix, Anchor} from 'antd';
import {createRoot} from 'react-dom/client';
import {AntProvider} from './ant-provider';

export interface SectionLink {id:string; label:string;}
export function sectionLinks(host: HTMLElement, scroll: HTMLElement|undefined, jump:(i:number)=>void) {
  const root = createRoot(host);
  return (links:SectionLink[], active:number, offset:number) => {
    const container = () => scroll ?? window;
    const items = links.map(({id,label},i)=>({key:id,href:'#'+id,title:<span ref={node=>{
      const link=node?.closest('a');
      if (!link) return;
      link.dataset.help='jump-section';
      link.setAttribute('aria-controls',id);
      if (i===active) link.setAttribute('aria-current','location');
      else link.removeAttribute('aria-current');
    }}>{label}</span>}));
    root.render(<AntProvider container={host}>
      <div onClickCapture={event=>{
        const link = (event.target as Element).closest('a');
        const index = links.findIndex(item=>item.id===link?.getAttribute('aria-controls'));
        if (index < 0) return;
        // Anchor schedules an additional animated scroll even when default is
        // prevented. The workspace owns its sticky inset and instantaneous jump.
        event.preventDefault();
        event.stopPropagation();
        jump(index);
      }}>
        <Affix target={container} offsetTop={Math.max(0,offset)}>
          <Anchor affix={false} getContainer={container} targetOffset={offset} items={items}
              getCurrentAnchor={()=>items[active]?.href ?? ''}/>
        </Affix>
      </div>
    </AntProvider>);
  };
}
