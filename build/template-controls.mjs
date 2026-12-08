import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Alert, Button, Card, ConfigProvider, Input, theme} from 'antd';
import {StyleProvider, createCache, extractStyle} from '@ant-design/cssinjs';
import {parseFragment, serialize} from 'parse5';
import postcss from 'postcss';
import {mapDom} from './dom-names.mjs';

const slot = 'adpa-content-slot';
const variants = {
  button:createElement(Button,{htmlType:'button'},slot),
  primary:createElement(Button,{type:'primary',htmlType:'button'},slot),
  input:createElement(Input),
  textarea:createElement(Input.TextArea),
  card:createElement(Card,null,slot),
  alert:createElement(Alert,{type:'error',showIcon:true,title:slot}),
};

function templates(dark) {
  const cache = createCache(), result = {};
  for (const [name,element] of Object.entries(variants)) {
    result[name] = renderToStaticMarkup(createElement(StyleProvider,{cache},createElement(ConfigProvider,{
      prefixCls:'adp',button:{autoInsertSpace:false},
      theme:{hashed:false,cssVar:{key:'adpa-controls'},algorithm:dark ? theme.darkAlgorithm : theme.defaultAlgorithm},
    },element)));
  }
  const styles = postcss.parse(extractStyle(cache,true));
  styles.walkRules(rule => {
    if (rule.parent.type === 'atrule' && rule.parent.name.includes('keyframes')) return;
    const scope = dark ? 'html[data-theme="dark"]' : 'html:not([data-theme="dark"])';
    rule.selectors = rule.selectors.map(selector => scope + ' ' + selector);
  });
  return {result,css:styles.toString()};
}

function replaceSlot(node,content) {
  if (!node.childNodes) return;
  for (let i=0;i<node.childNodes.length;i++) {
    const child=node.childNodes[i];
    if (child.nodeName==='#text' && child.value===slot) {
      node.childNodes.splice(i,1,...content);
      content.forEach(item=>{item.parentNode=node;});
      return;
    }
    replaceSlot(child,content);
  }
}

/** Stateless controls retain their native activation, validation and form attributes. */
export function renderTemplateControls(html) {
  const light=templates(false), dark=templates(true);
  const root=parseFragment(html);
  const attribute=(node,key)=>node.attrs?.find(a=>a.name===key)?.value;
  function visit(parent) {
    if (!parent.childNodes) return;
    parent.childNodes = parent.childNodes.map(node=>{
      visit(node);
      if (node.content) visit(node.content);
      const name=node.tagName;
      const classes=(attribute(node,'class')??'').split(/\s+/);
      let kind;
      if (name==='button') kind=classes.includes(mapDom('primary')) ? 'primary':'button';
      else if (name==='textarea') kind='textarea';
      else if (name==='input' && ['text','number','search'].includes(attribute(node,'type')??'text')) kind='input';
      else if (name==='section' && classes.includes(mapDom('page'))) kind='card';
      else if (attribute(node,'data-workspace-alert') !== undefined) kind='alert';
      if (!kind) return node;
      const component=parseFragment(light.result[kind]).childNodes[0];
      if (kind==='card' || kind==='alert') {
        replaceSlot(component,node.childNodes);
        component.parentNode=node;
        node.childNodes=[component];
        if (kind==='card') node.attrs.push({name:'data-card-panel',value:''});
        return node;
      }
      if (kind==='button' || kind==='primary') replaceSlot(component,node.childNodes);
      if ((kind==='button' || kind==='primary') && !attribute(node,'type')) {
        for (let ancestor=parent; ancestor; ancestor=ancestor.parentNode) {
          if (ancestor.tagName==='form') {
            component.attrs.find(attr=>attr.name==='type').value='submit';
            break;
          }
        }
      }
      if (kind==='textarea') {
        component.childNodes=node.childNodes;
        node.childNodes.forEach(item=>{item.parentNode=component;});
      }
      for (const attr of node.attrs) {
        const old=component.attrs.find(a=>a.name===attr.name);
        if (!old) component.attrs.push(attr);
        else if (attr.name==='class') old.value += ' ' + attr.value;
        else old.value=attr.value;
      }
      component.parentNode=parent;
      return component;
    });
  }
  visit(root);
  return {html:serialize(root),css:'body{font-family:'+theme.getDesignToken().fontFamily+'}\n'+light.css+'\n'+dark.css};
}
