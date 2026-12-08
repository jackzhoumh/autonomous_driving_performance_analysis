import assert from 'node:assert/strict';
import test from 'node:test';
import {compareModelRuns,validateModel,type ModelContract} from './model-contract';

const model:ModelContract = {id:'periodic',format:1,revision:'1',states:[{id:'yaw',unit:'rad',period:2*Math.PI}],
  controls:[{id:'rate',unit:'rad/s'}], parameters:[],stageOutputs:[{id:'yaw',unit:'rad'}],
  terminalOutputs:[{id:'yaw',unit:'rad'}],timeGrid:[0,.1],recordMapping:'fixture'};
const a = {states:[[0],[Math.PI-.01]],controls:[[0]],objective:0};
const b = {states:[[0],[-Math.PI+.01]],controls:[[0]],objective:0};

test('different solvers require per-channel registered bounds, including exact valid zeroes',()=>{
  assert.equal(compareModelRuns(model,a,b).status,'unverified');
  const limits = {states:{yaw:.021},controls:{rate:0},objective:{absolute:0,relative:0}};
  assert.equal(compareModelRuns({...model,limits},a,b).status,'passed');
  assert.equal(compareModelRuns({...model,limits:{...limits,states:{yaw:.01}}},a,b).status,'failed');
  assert.equal(compareModelRuns({...model,limits:{states:{yaw:.021}}},a,b).status,'unverified');
  assert.equal(compareModelRuns({...model,limits:{states:{yaw:0}}},a,b).status,'failed');
  assert.equal(compareModelRuns({...model,limits},a,{...b,states:[...b.states,[0]]}).status,'unverified');
  assert.throws(()=>validateModel({...model,limits:{states:{yaw:-1}}}));
});
