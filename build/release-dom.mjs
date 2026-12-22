import { parse } from 'acorn';
import { parseFragment, serialize } from 'parse5';
import postcss from 'postcss';
import selectors from 'postcss-selector-parser';
import { mapDom } from './dom-names.mjs';

// A Playwright callback can be serialized into a fresh browser realm. Keep its inline helper on one line for source locations.
const inlineTestMapper = mapDom.toString().replace(/^ *\/\/[^\n]*$/gm, '').replaceAll('\n', ' ');
const staticNames = new Map();
function checkedName(name) {
  const short = mapDom(name), previous = staticNames.get(short);
  if (previous !== undefined && previous !== name) throw Error('Conflicting release DOM names: ' + previous + ', ' + name);
  staticNames.set(short,name);
  return short;
}

const elementLookups = new Set(['$', 'inputById', 'selectById', 'buttonById', 'dialogById', 'progressById', 'textareaById']);
const idRefs = new Set(['for', 'aria-controls', 'aria-labelledby', 'aria-describedby', 'aria-owns', 'aria-activedescendant', 'headers']);
export function releaseMarkup(source) {
  const root = parseFragment(source);
  function visit(node, preserve = false) {
    for (const attr of node.attrs ?? []) {
      if (attr.name === 'id') attr.value = checkedName(attr.value);
      else if (attr.name === 'class' || idRefs.has(attr.name)) attr.value = attr.value.replace(/\S+/g,checkedName);
      else if (attr.name === 'href' && attr.value.startsWith('#')) attr.value = '#' + mapDom(attr.value.slice(1));
      else if (attr.value.startsWith('url(#')) attr.value = mapDom(attr.value, 'fragment');
    }
    preserve ||= ['pre','textarea','script','style'].includes(node.tagName);
    if (!preserve && node.nodeName === '#text') node.value = node.value.replace(/[ \r\n\t\f]+/g, ' ');
    if (node.childNodes) {
      node.childNodes = node.childNodes.filter(child => child.nodeName !== '#comment');
      node.childNodes.forEach(child => visit(child, preserve));
    }
    if (node.content) visit(node.content, preserve);
  }
  visit(root);
  return serialize(root);
}

export function releaseCss(source) {
  const css = postcss.parse(source);
  css.walkRules(rule => {
    rule.selector = selectors(tree => {
      tree.walkIds(node => { node.value = checkedName(node.value); });
      tree.walkClasses(node => { node.value = checkedName(node.value); });
    }).processSync(rule.selector);
  });
  css.walkDecls(decl => { if (decl.value.includes('url(#')) decl.value = mapDom(decl.value, 'fragment'); });
  return css.toString();
}

// Transform only DOM sinks. Protocol ids, tab keys, labels and exported JSON remain semantic values.
export function releaseJs(code, test = false) {
  const ast = parse(code, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true });
  const jsxFactories = new Set(ast.body.filter(node => node.type === 'ImportDeclaration' &&
    node.source.value === 'react/jsx-runtime').flatMap(node => node.specifiers
      .filter(item => item.imported?.name === 'jsx' || item.imported?.name === 'jsxs')
      .map(item => item.local.name)));
  const prefix = new Map(), suffix = new Map(), literals = new Map();
  let helper = false;
  function translate(node, kind, dynamicKind) {
    if (!node || node.type === 'SpreadElement' || literals.has(node.start)) return;
    if (node.type === 'Literal' && !dynamicKind) {
      if (typeof node.value === 'string') literals.set(node.start, [node.end, JSON.stringify(mapDom(node.value, kind))]);
      return;
    }
    if (prefix.has(node.start) && suffix.has(node.end)) return;
    const name = test ? '(' + inlineTestMapper + ')' : '__releaseDom';
    helper = true;
    prefix.set(node.start, (prefix.get(node.start) ?? '') + name + '(');
    suffix.set(node.end, ',' + (dynamicKind ?? JSON.stringify(kind)) + ')' + (suffix.get(node.end) ?? ''));
  }
  function visit(n) {
    if (!n || typeof n !== 'object') return;
    const prop = n.callee?.property?.name, args = n.arguments ?? [];
    if (n.type === 'CallExpression') {
      if (jsxFactories.has(n.callee.name) && args[1]?.type === 'ObjectExpression') {
        for (const item of args[1].properties) {
          const key = item.key?.name ?? item.key?.value;
          if (key === 'id' || key === 'htmlFor') translate(item.value, 'id');
          if (key === 'className' || idRefs.has(key)) translate(item.value, 'tokens');
        }
      }
      if (!test && elementLookups.has(n.callee.name) && args[0]?.type === 'Literal' && typeof args[0].value === 'string') {
        checkedName(args[0].value); translate(args[0], 'id');
      }
      if (prop === 'getElementById') translate(args[0], 'id');
      if ((['querySelector','querySelectorAll','closest'].includes(prop) || (prop === 'matches' && args[0]?.type === 'Literal'))) translate(args[0], 'selector');
      if (n.callee?.object?.property?.name === 'classList') {
        const tokens = prop === 'toggle' || prop === 'contains' ? args.slice(0,1) : args;
        tokens.forEach(arg => translate(arg, 'id'));
      }
      if (prop === 'setAttribute') {
        const key = args[0]?.value;
        if (args[0]?.type === 'Identifier') translate(args[1], null, args[0].name);
        if (key === 'id') translate(args[1], 'id');
        if (key === 'class' || idRefs.has(key)) translate(args[1], 'tokens');
        if (['clip-path','marker-end','marker-start'].includes(key)) translate(args[1], 'fragment');
      }
      if (test && ['locator','waitForSelector','click','dblclick','fill','hover','press','setInputFiles','selectOption','dragAndDrop','dispatchEvent','textContent','inputValue','isVisible','check','uncheck','focus','innerText','$','$eval','$$','$$eval'].includes(prop)) {
        // Page methods accept selectors. Locator methods often accept text or keys instead.
        if (prop === 'locator' || n.callee.object?.name?.toLowerCase().includes('page') || ['waitForSelector','$eval','$$eval'].includes(prop)) translate(args[0], 'selector');
        if (prop === 'dragAndDrop') translate(args[1], 'selector');
      }
    }
    if (n.type === 'AssignmentExpression' && n.operator === '=' && n.left.type === 'MemberExpression') {
      if (n.left.property.name === 'className') translate(n.right,'tokens');
      if (n.left.property.name === 'htmlFor') translate(n.right,'id');
    }
    for (const child of Object.values(n)) if (Array.isArray(child)) child.forEach(visit); else if (child && typeof child === 'object') visit(child);
  }
  visit(ast);
  const points = [...new Set([...prefix.keys(), ...suffix.keys(), ...literals.keys()])].sort((a,b) => a-b);
  let out = '', last = 0;
  for (const i of points) {
    if (i < last) continue;
    out += code.slice(last,i) + (suffix.get(i) ?? '') + (prefix.get(i) ?? ''); last = i;
    const lit = literals.get(i); if (lit) { out += lit[1]; last = lit[0]; }
  }
  out += code.slice(last);
  return !test && helper ? 'import {mapDom as __releaseDom} from "release-dom-names";\n' + out : out;
}
