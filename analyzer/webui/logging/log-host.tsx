import {Card} from 'antd';
import {useLayoutEffect, useRef} from 'react';
import {createPortal, flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {AntProvider} from '../../../ui/ant-provider';

/** Keep the log reader, active filters and its inner viewport across both hosts. */
export function createLogHost(reader: HTMLElement, viewport: HTMLElement) {
  const root = createRoot(document.createElement('div'));
  function Reader({host}: {host:HTMLElement}) {
    const slot = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
      slot.current!.append(reader);
    }, [host]);
    return <AntProvider container={host}><Card size="small"><div ref={slot}/></Card></AntProvider>;
  }
  return (host: HTMLElement) => {
    const top = viewport.scrollTop, left = viewport.scrollLeft;
    flushSync(()=>root.render(createPortal(<Reader host={host}/>,host)));
    viewport.scrollTo(left,top);
  };
}
