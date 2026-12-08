import assert from 'node:assert/strict';
import test from 'node:test';
import { AnalysisEngine } from '../../../analyzer/session/engine';
import { DEFAULT_PROFILE } from '../../../analyzer/common/profile';
import { builtInMpcStateMachine, controlStateLabel, controlStateTone } from './mpc-state-machine';
import { currentLanguage, setLanguage } from '../../../base/i18n/i18n';
import { builtInPlanningStateMachine } from './planning-state-machine';
import { readStateMachines, stateChange, type StateTransition } from './state-machine';
import { confirmedGuard, legacyMpcGuardRevision, mpcGuardRevision, mpcGuardRevision801d3b53f, planningGuardRevision, readEvidence, startingMaximum, startingConverged } from './state-evidence';
import { upgradeFixture } from '../../../testing/fixtures/upgrade-fixture';

const preset = { role:'control', create: builtInMpcStateMachine };
test('control state labels follow the recording, selected definition and current language', () => {
  const language = currentLanguage();
  try {
    setLanguage('zh-CN');
    const [custom] = readStateMachines('custom.json', JSON.stringify({states:[{id:'WAIT', label:'等待输入', values:[0]}], transitions:[]}));
    const savedPreset = { ...builtInMpcStateMachine(), preset: 'control' };
    assert.equal(controlStateLabel(undefined), '未记录');
    assert.equal(controlStateLabel('99'), '99');
    assert.equal(controlStateLabel('0'), '关闭');
    assert.equal(controlStateLabel('0', custom), '等待输入');
    assert.equal(controlStateLabel('MPC_CONTROLLER_STATE_NORMAL', custom), '正常');
    assert.equal(controlStateLabel('3', savedPreset), 'NORMAL · 正常');
    assert.equal(controlStateTone(undefined), 'unknown');
    assert.equal(controlStateTone('0'), 'unknown');
    assert.equal(controlStateTone('1'), 'info');
    assert.equal(controlStateTone('MPC_CONTROLLER_STATE_STARTING'), 'abnormal');
    assert.equal(controlStateTone('MPC_CONTROLLER_STATE_NORMAL'), 'normal');
    assert.equal(controlStateTone('STOPPING'), 'abnormal');
    assert.equal(controlStateTone('5'), 'error');
    assert.equal(controlStateTone('99'), 'unknown');
    assert.equal(controlStateTone('0', custom), 'info');
    assert.equal(controlStateTone('3', savedPreset), 'normal');
    setLanguage('en');
    assert.equal(controlStateLabel('3', savedPreset), 'NORMAL');
    assert.equal(controlStateLabel('0', custom), '等待输入');
    assert.equal(controlStateLabel('STATIONARY'), 'Stationary');
  } finally { setLanguage(language); }
});

const base = 'debug.simple_mpc_debug.decision.';
const parameters = { minimumDuration:1, maximumDuration:10, stationThreshold:.5, speedThreshold:.2, confirmationDuration:1 };
const values = { stationError:0, speedError:0, stationErrorValid:true, speedErrorValid:true, speed:1, stopped:false, referenceUsable:true, feedbackUsable:true, speedValid:true };
const inputs = Object.fromEntries(['clock',...Object.keys(values)].map(k => [k,base+k]));
function file(blob: Blob, name='fixture.mcap') { return {name, size:blob.size, slice:(a:number,b:number)=>blob.slice(a,b)}; }

test('state entries share native adjacency and aliases with the diagram; explicit false and zero remain states', () => {
  const machine = readStateMachines('states.json', JSON.stringify({states:[{id:'OFF',values:[0,'false']},{id:'ON',values:[1,'true']}],transitions:[]}))[0];
  const prev = {file:0,logNs:'9007199254740993001',seq:'9007199254740993',state:'false'};
  const now = {file:0,logNs:'9007199254740993002',seq:'9007199254740994',state:'true'};
  assert.equal(stateChange(machine,prev,now,false).changed,true);
  for (const current of [{...now,state:'0'},{...now,state:undefined},{...now,file:1},{...now,logNs:prev.logNs},{...now,seq:prev.seq},{...now,seq:'9007199254740995'}]) {
    assert.equal(stateChange(machine,prev,current,false).changed,false);
  }
  assert.equal(stateChange(machine,undefined,now,false).changed,false);
  assert.equal(stateChange(machine,prev,{...now,seq:undefined},false).changed,true);
});

test('per-source events include unassociated messages, first repeated consumer and exact cycle highlights', async () => {
  const b = await upgradeFixture(false,undefined,[0,1,1,0],{chassis:[0,1,2,0],planning:[0,1,1,0]});
  const engine = new AnalysisEngine(structuredClone(DEFAULT_PROFILE));
  const info = await engine.open([file(b)],()=>{});
  const control = await engine.stateEvents('control',builtInMpcStateMachine());
  assert.deepEqual(control.map(e => [e.from,e.to,e.seq,e.cycleIndex]),[['OFF','STATIONARY',2,1],['STATIONARY','OFF',4,3]]);
  const chassis = await engine.stateEvents('chassis');
  assert.deepEqual(chassis.map(e => [e.seq,e.cycleIndex]),[[12,undefined],[13,1],[14,3]]);
  for (const e of chassis.filter(e => e.cycleIndex!==undefined)) {
    const view=await engine.cycleView(info.cycles[e.cycleIndex!].id);
    assert.equal(view.associations.find(a => a.role==='chassis')?.messageId,e.messageId);
    assert.equal(e.to,view.componentStates.chassis.current.state);
  }
  const planning=await engine.stateEvents('planning',builtInPlanningStateMachine());
  assert.deepEqual(planning.map(e=>[e.from,e.to,e.cycleIndex]),[['DEFAULT','PREPARE',1],['PREPARE','DEFAULT',3]]);
  const profile=structuredClone(DEFAULT_PROFILE); profile.bindings.chassisState.path='front_drive_wheel_speed';
  const prepared=await engine.prepareConfiguration(profile,()=>{},()=>false);
  assert.deepEqual(await prepared.next.stateEvents('chassis'),[]);
  assert.equal((await engine.stateEvents('chassis')).length,3);
  const wrongHeader = structuredClone(DEFAULT_PROFILE);
  wrongHeader.bindings.consumedChassis.path = 'header';
  const missing = await engine.prepareConfiguration(wrongHeader,()=>{},()=>false);
  const orphaned = await missing.next.stateEvents('chassis');
  assert.equal(orphaned.length,3);
  assert(orphaned.every(e=>e.cycleIndex === undefined));
  const onlyChassis = structuredClone(DEFAULT_PROFILE);
  onlyChassis.sources.control.topics = ['/missing-control'];
  const noControl = await engine.prepareConfiguration(onlyChassis,()=>{},()=>false);
  assert.equal(noControl.data.cycles.length,0);
  assert.deepEqual((await noControl.next.stateEvents('chassis')).map(e=>[e.seq,e.cycleIndex]),[[12,undefined],[13,undefined],[14,undefined]]);
  const segments=await engine.open([file(b,'a.mcap'),file(b,'b.mcap')],()=>{});
  for (const e of await engine.stateEvents('chassis')) {
    if (e.cycleIndex!==undefined) assert.equal(segments.cycles[e.cycleIndex].file,e.file);
  }
  await assert.rejects(engine.stateEvents('control',undefined,()=>true));
  engine.close();
});

test('matched MPC inputs replay max duration before the error confirmation window, using scheduler clock', async () => {
  async function run(max:number, changes:Record<string,unknown>={}, second:Record<string,unknown>={}, revision=mpcGuardRevision, wrongSize=false, recordedRevision=mpcGuardRevision) {
    const decisions=[0,1,2,3].map(clock=>({...values,clock,revision:recordedRevision,...(clock===2?second:clock===3?changes:{})}));
    const b=await upgradeFixture(false,undefined,[1,2,2,3],{decisions});
    const engine=new AnalysisEngine(structuredClone(DEFAULT_PROFILE)); const source=file(b);
    const info=await engine.open([source],()=>{});
    const [machine]=readStateMachines('e.json',JSON.stringify({preset:'control',evidence:{revision,recordings:[{name:source.name,size:source.size+(wrongSize?1:0)}],
      revisionPath:base+'revision',branchPath:base+'executed',inputs,parameters:{...parameters,maximumDuration:max}}}),preset);
    const events=await engine.stateEvents('control',machine);
    assert.equal(events.length,2); assert.equal(info.cycles[events[1].cycleIndex!].seq,4);
    engine.close(); return events[1].guard;
  }
  assert.equal((await run(10))?.id,startingConverged);
  assert.equal((await run(2))?.id,startingMaximum);
  assert.equal((await run(10, {}, {}, legacyMpcGuardRevision, false, legacyMpcGuardRevision))?.id, startingConverged);
  assert.equal((await run(10,{executed:startingConverged}))?.kind,'recorded');
  for (const hit of [await run(2,{executed:startingConverged}),await run(10,{}, {stationError:.5}),await run(10,{speedValid:undefined}),
    await run(10,{}, {clock:undefined}),await run(10,{}, {revision:'another-build'}),await run(10,{}, {},'another-build'),await run(10,{}, {},mpcGuardRevision,true)]) assert.equal(hit,undefined);
});

test('versioned native guard predicates require same-direction priority and original scalar types', () => {
  const direct = {revision:mpcGuardRevision,revisionPath:'rev',inputs:{ automationValid:'av',automationEnabled:'ae',
    reachedStation:'station',stopped:'stopped',planningGearChangedFromAccepted:'gear',externalTrajectoryUsable:'external',
    terminalDistanceValid:'valid',terminalDistance:'distance',terminalMotionRequested:'moving' },
    parameters:{stoppingDistance:1.5,movingStoppingDistance:0.9}};
  const [mpc] = readStateMachines('control.json',JSON.stringify({preset:'control',evidence:direct}),preset);
  const rules=mpc.transitions.filter(g=>g.from==='NORMAL' && g.to==='STOPPING');
  const raw={ av:true,ae:true,station:false,stopped:false,gear:false,external:true,valid:true,distance:1.5,moving:false };
  const currentHit = (changes: Record<string, unknown>) => confirmedGuard(rules, {...raw, ...changes}, mpc.evidence!, true)?.id;
  assert.equal(currentHit({distance: 1.499}), 'NORMAL.STOPPING.endpoint_distance');
  assert.equal(currentHit({distance: 1.5}), undefined);
  assert.equal(currentHit({moving: true, distance: 0.899}), 'NORMAL.STOPPING.moving_endpoint_distance');
  assert.equal(currentHit({moving: true, distance: 0.9}), undefined);
  assert.equal(currentHit({distance: 1.501}), undefined);
  assert.equal(currentHit({moving: undefined, distance: 0}), undefined);
  assert.equal(currentHit({moving: 0, distance: 0}), undefined);
  assert.equal(currentHit({moving: true, valid: false, distance: 0}), undefined);
  assert.equal(currentHit({moving: true, distance: 0, gear: true}), 'NORMAL.STOPPING.gear_change');
  const [previous] = readStateMachines('previous.json', JSON.stringify({
    preset: 'control', evidence: {...direct, revision: mpcGuardRevision801d3b53f},
  }), preset);
  const previousRules = previous.transitions.filter(g => g.from === 'NORMAL' && g.to === 'STOPPING');
  assert.equal(confirmedGuard(previousRules, raw, previous.evidence!, true)?.id, 'NORMAL.STOPPING.endpoint_distance');
  assert.equal(confirmedGuard(previousRules, {...raw, moving: true, distance: 0.9}, previous.evidence!, true), undefined);
  const [legacy] = readStateMachines('legacy.json', JSON.stringify({
    preset: 'control', evidence: {...direct, revision: legacyMpcGuardRevision, parameters: {stoppingDistance: 3}},
  }), preset);
  const legacyRules = legacy.transitions.filter(g => g.from === 'NORMAL' && g.to === 'STOPPING');
  assert.equal(legacyRules.some(g => g.guardId?.endsWith('moving_endpoint_distance')), false);
  assert.equal(confirmedGuard(legacyRules, {...raw, distance: 3, moving: undefined}, legacy.evidence!, true)?.id,
    'NORMAL.STOPPING.endpoint_distance');
  assert.equal(confirmedGuard(rules,{...raw,ae:false,gear:true},mpc.evidence!,true)?.id,'NORMAL.STOPPING.automation_exit');
  assert.equal(confirmedGuard(rules,{...raw,station:undefined},mpc.evidence!,true),undefined);
  assert.equal(confirmedGuard(rules,{...raw,distance:'3'},mpc.evidence!,true),undefined);
  const [planning] = readStateMachines('p.json',JSON.stringify({preset:'planning',evidence:{ revision:planningGuardRevision, revisionPath:'rev', inputs:{stateTicks:'ticks'} }}),
    {role:'planning',create:builtInPlanningStateMachine});
  const finish=planning.transitions.filter(g=>g.from==='FINISH' && g.to==='DEFAULT');
  assert.equal(confirmedGuard(finish,{ticks:9},planning.evidence!,true),undefined);
  assert.equal(confirmedGuard(finish,{ticks:10},planning.evidence!,true)?.id,'FINISH.DEFAULT');
});

test('a pending near-endpoint shift at standstill precedes the precision-stop fallback', () => {
  const raw = {automationValid: true, automationEnabled: true, exitPending: false, reachedStation: false,
    stoppingTrajectoryReady: true, directionRequested: true, nearRestartShiftPending: true,
    stopped: true, precisionStopPending: false};
  const inputs = Object.fromEntries(Object.keys(raw).map(key => [key, key]));
  const [machine] = readStateMachines('control.json', JSON.stringify({preset: 'control',
    evidence: {revision: mpcGuardRevision, revisionPath: 'rev', inputs}}), preset);
  const branches = machine.transitions.filter(g => g.from === 'STOPPING' && g.to === 'STATIONARY');
  const hit = (changes: Record<string, unknown>) =>
    confirmedGuard(branches, {...raw, ...changes}, machine.evidence!, true)?.id;
  assert.equal(hit({}), 'STOPPING.STATIONARY.near_shift_standstill');
  assert.equal(hit({precisionStopPending: true}), 'STOPPING.STATIONARY.near_shift_standstill');
  assert.equal(hit({reachedStation: true}), 'STOPPING.STATIONARY.station_standstill');
  assert.equal(hit({nearRestartShiftPending: false}), 'STOPPING.STATIONARY.standstill');
  assert.equal(hit({nearRestartShiftPending: undefined}), undefined);
  assert.equal(hit({nearRestartShiftPending: false, precisionStopPending: true}), undefined);
  assert.equal(hit({stopped: false}), undefined);
});

test('stable guards distinguish confirmed, unavailable, conflicting, disabled and self transitions', () => {
  const ev=readEvidence({revision:'known',revisionPath:'revision',branchPath:'branch',inputs:{a:'a',b:'b'},parameters:{limit:3}})!;
  const branches:StateTransition[]=[
    {from:'A',to:'B',label:'one',guardId:'one',guardValue:0,when:[{input:'a',op:'lt',parameter:'limit'}]},
    {from:'A',to:'B',label:'two',guardId:'two',guardValue:false,when:[{input:'b',op:'eq',value:true}]},
  ];
  assert.equal(confirmedGuard(branches,{a:0,b:true},ev,true)?.id,'one');
  assert.equal(confirmedGuard(branches,{a:3,b:true},ev,true)?.id,'two');
  assert.equal(confirmedGuard(branches,{branch:false,a:3,b:true},ev,true)?.kind,'recorded');
  assert.equal(confirmedGuard(branches,{branch:0},ev,true)?.id,'one');
  assert.equal(confirmedGuard(branches,{branch:false,a:0,b:true},ev,true),undefined);
  assert.equal(confirmedGuard(branches,{b:true},ev,true),undefined);
  assert.equal(confirmedGuard(branches,{branch:'0'},ev,true),undefined);
  const loop=[{...branches[0],to:'A'}];
  assert.equal(confirmedGuard(loop,{a:1},ev,false),undefined);
  assert.equal(confirmedGuard(loop,{branch:0},ev,false)?.id,'one');
  assert.equal(confirmedGuard([{...loop[0],disabled:true}],{branch:0},ev,false),undefined);
  assert.throws(()=>readEvidence({revision:'v',inputs:{x:'a.b'}}));
  assert.throws(()=>readEvidence({revision:'v',revisionPath:'__proto__.x'}));
  assert.throws(()=>readStateMachines('bad.json',JSON.stringify({states:[{id:'A'},{id:'B'}],transitions:[branches[0],branches[0]]})));
  for (const machine of [builtInMpcStateMachine(),builtInPlanningStateMachine()]) {
    const ids=machine.transitions.flatMap(g=>g.guardId?[g.guardId]:[]);
    assert.equal(ids.length,new Set(ids).size);
  }
});

