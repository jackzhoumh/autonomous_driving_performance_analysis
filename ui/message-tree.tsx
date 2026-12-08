import {Tree,type TreeDataNode} from 'antd';
import {useMemo,useState} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {t} from '../base/i18n/i18n';
import {AntProvider} from './ant-provider';

interface Item extends TreeDataNode {key:string; value:unknown; children?:Item[];}
const roots=new WeakMap<HTMLElement,{mount:HTMLElement;root:Root;version:number}>();
function item(name:string,value:unknown,key:string):Item {
  const branch=typeof value==='object' && value!==null;
  const entries=branch ? Object.keys(value) : [];
  const suffix=branch ? (Array.isArray(value)?' ['+entries.length+']':' {'+entries.length+'}') :
      ': '+String(value ?? t('未记录'));
  return {key,value,title:name+suffix,isLeaf:!branch || !entries.length};
}
function children(node:Item) {
  return Object.entries(node.value as Record<string,unknown>).map(([name,value],i)=>item(name,value,node.key+'/'+i));
}
function MessageTree({name,value}: {name:string;value:unknown}) {
  const root = useMemo(()=>item(name,value,'root'),[name,value]);
  const [expanded,setExpanded]=useState<readonly React.Key[]>(['root']);
  const loaded=useMemo(()=>new Map<string,Item[]>(),[root]);
  const visible=(row:Item):Item=>{
    if (row.isLeaf || !expanded.includes(row.key)) return row;
    if (!loaded.has(row.key)) loaded.set(row.key,children(row));
    return {...row,children:loaded.get(row.key)!.map(visible)};
  };
  return <Tree selectable={false} showLine expandedKeys={[...expanded]} onExpand={setExpanded}
      treeData={[visible(root)]}/>;
}
export function renderMessageTree(host:HTMLElement,value:unknown,name:string) {
  let view=roots.get(host);
  if (!view || view.mount.parentElement!==host) {
    view?.root.unmount();
    const mount=document.createElement('div');
    host.replaceChildren(mount);
    view={mount,root:createRoot(mount),version:0}; roots.set(host,view);
  }
  view.root.render(<AntProvider container={host}>
    <MessageTree key={++view.version} value={value} name={name}/>
  </AntProvider>);
}
