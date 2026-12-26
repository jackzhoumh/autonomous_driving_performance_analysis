import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {pointDifference} from './measurement';
import {normalizeWorkbench} from '../analyzer/common/workbench';

test('workbench preferences are local, bounded and tolerate missing legacy fields',()=>{
  const defaults={mode:'standard',pane:'directory',sidebar:184,collapsed:false,inspector:300};
  for (const raw of [undefined,null,'',{}, {mode:'narrow',pane:'bad',sidebar:Infinity,collapsed:'false'}]) {
    assert.deepEqual(normalizeWorkbench(raw),defaults);
  }
  assert.deepEqual(normalizeWorkbench({mode:'focus',pane:'cycle',collapsed:true,sidebar:30,inspector:500}),
    {mode:'focus',pane:'cycle',collapsed:true,sidebar:160,inspector:420});
  assert.deepEqual(normalizeWorkbench({mode:'compact',sidebar:320,inspector:10}),
    {...defaults,mode:'compact',sidebar:260,inspector:260});
});

test('measurement uses source times, signed differences, angular wrap and real zeros',()=>{
  const a={x:10,y:179,t:0}, b={x:0,y:-179,t:0.5};
  assert.deepEqual(pointDifference([a,b],a,b,true),{dt:0.5,dx:-10,dy:2,gap:false});
  assert.deepEqual(pointDifference([a,b],b,a,true),{dt:-0.5,dx:10,dy:-2,gap:false});
  assert.equal(pointDifference([a,b],a,b,false).dy,-358);
  assert.equal(pointDifference([a,b],a,a,false).dy,0);
});
test('measurements expose segment boundaries without filling holes',()=>{
  const a={x:0,y:0}, b={x:1,y:2,breakBefore:true}, c={x:2,y:3};
  assert(pointDifference([a,b,c],a,c,false).gap);
  assert(!pointDifference([a,b,c],b,c,false).gap);
  assert(pointDifference([a,{x:1,y:NaN},c],a,c,false).gap);
});
