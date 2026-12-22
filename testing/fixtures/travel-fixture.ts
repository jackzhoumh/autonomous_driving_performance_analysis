import protobuf from 'protobufjs';
import descriptor from 'protobufjs/ext/descriptor/index.js';
import { protobufToDescriptor } from '@mcap/support';
import { McapWriter } from '@mcap/core';
import { writeFile } from 'node:fs/promises';
import { DEFAULT_PROFILE } from '../../analyzer/common/profile';
import { adaptCycle } from '../../analyzer/session/adapter';
import type { AnalysisProfile, Message } from '../../components/contracts/types';
import { wrap } from '../../base/util';

const lf = 1.5, lr = 3.5;
export const origin = 3.11;
export function recordSpec(i: number, reverse: boolean) {
  const refPsi = i === 30 ? -.31 : .06 + .001 * i;
  const refBeta = i === 30 ? .11 : -.022 + .0002 * i;
  const psi = i === 0 ? 0 : i === 30 ? -.185 : .105 + .002 * i;
  const front = .08 + i * .0009, rear = -.04 + i * .001;
  const beta = Math.atan((lr * Math.tan(front) + lf * Math.tan(rear)) / (lf + lr));
  const speed = reverse ? -2 : 2;
  return { refPsi, refBeta, psi, front, rear, beta, speed, reference:wrap(origin + refPsi + refBeta + (reverse ? Math.PI : 0)),
    target:wrap(origin + psi + beta + (reverse ? Math.PI : 0)) };
}
export function table(name: string, rows: number[][], from = 0, until = rows.length, split = false) {
  const range = split ? ', Rows ' + (from + 1) + '-' + until + ' of ' + rows.length : '';
  return name + ': (Size ' + (rows.length * rows[0].length) + range + ')\n[\n' +
    rows.slice(from,until).map(row => row.map(v => v.toExponential(5).padStart(12)).join('\t')).join('\n') + '\n]\n\n';
}
export function matrices(reverse: boolean) {
  const values = Array.from({length:31},(_,i)=>recordSpec(i,reverse));
  const y = values.map((q,i)=>[i,0,q.refPsi,q.refBeta,q.speed,0,0,0,0,0,0,0,0]);
  const dy = values.map(q=>[0,0,q.psi-q.refPsi,q.beta-q.refBeta,0,0,q.front,q.rear,0,0,0,0,0]);
  return { y:y.slice(0,30),dy:dy.slice(0,30),yn:[y[30].slice(0,10)],dyn:[dy[30].slice(0,10)],
    x:values.map((q,i)=>[i,0,q.psi,q.speed,0,q.front,q.rear]),od:values.map(()=>[lf,lr]) };
}

export function fixture(seq: number, reverse = false, kind = 'full') {
  const time=1000+seq*.1, header={timestamp_sec:time,sequence_num:seq};
  const m=matrices(reverse);
  const info=['---------- Print MPC Internal Information. ----------\nACADO_N: 30\nACADO_NX: 7\nACADO_NY: 13\nACADO_NYN: 10\nACADO_NOD: 2\nACADO_INITIAL_STATE_FIXED: 1\n',
    table('acadoVariables.y',m.y), table('acadoVariables.yN',m.yn)];
  if (kind !== 'yOnly') {
    info.push(table('acadoWorkspace.Dy',m.dy,0,10,true));
    if (kind !== 'partial') info.push(table('acadoWorkspace.Dy',m.dy,10,30,true),table('acadoWorkspace.DyN',m.dyn));
    if (kind !== 'partial') info.push(table('acadoVariables.x',m.x),table('acadoVariables.od',m.od));
  }
  const points=Array.from({length:31},(_,i)=>{
    const q=recordSpec(i,reverse);
    return { relative_time:.1*i,v:q.speed,a:0,path_point:{x:10+i*.2,y:20+i*.03,theta:wrap(origin+q.psi),kappa:0} };
  });
  const zero=recordSpec(0,reverse);
  const control: Message={header,debug:{input_debug:{trajectory_header:header},simple_mpc_debug:{
    controller_state:'MPC_CONTROLLER_STATE_NORMAL',optimized_trajectory:points,raw_input_debug:{
      solver_status:{attempted:kind!=='idle',succeeded:!['failed','idle'].includes(kind)},
      initial_state:{control_timestamp_sec:time,x_m:10,y_m:20,body_heading_rad:origin,velocity_mps:zero.speed,
        front_wheel_angle_rad:zero.front,rear_wheel_angle_rad:zero.rear},
      acado_information:kind==='empty'?[]:info}}}};
  const plan:Message={header,gear:reverse?'GEAR_REVERSE':'GEAR_DRIVE',need_diagonal:false,
    trajectory_point:points.map((q,i)=>({...q,path_point:{...q.path_point,s:i,theta:0}}))};
  return {control,plan};
}
export function snapshot(f:ReturnType<typeof fixture>,p:AnalysisProfile=DEFAULT_PROFILE) {
  return adaptCycle({id:'test',index:0,file:0,t:0,logNs:'0',solve:f.control.header.timestamp_sec,seq:f.control.header.sequence_num},
    f.control,[{role:'planning',mode:'consumed',stale:false,data:f.plan}],p);
}
export async function headingMcap(frames?: ReturnType<typeof fixture>[], schema?: 'point' | 'legacy') {
  const pointHeading = schema === 'point' ? 'optional double diagonal_heading=8;' : '';
  const frameHeading = schema ? 'optional double diagonal_heading=5;' : '';
  const root=protobuf.parse(`syntax="proto2";package heading;
  message Header{optional uint32 sequence_num=1; optional double timestamp_sec=2;}
  message PathPoint{optional double x=1;optional double y=2;optional double theta=3;optional double s=4;optional double kappa=5;}
  message Point{optional double relative_time=1;optional PathPoint path_point=2;optional double v=3;optional double a=4;${pointHeading}}
  message Initial{optional double x_m=1;optional double y_m=2;optional double body_heading_rad=3;optional double control_timestamp_sec=4;optional double velocity_mps=5;optional double front_wheel_angle_rad=6;optional double rear_wheel_angle_rad=7;}
  message Status{optional bool attempted=1;optional bool succeeded=2;optional uint32 attempt_count=3;optional int32 preparation_status=4;optional int32 feedback_status=5;optional int32 iterations=6;optional double kkt=7;optional double objective=8;}
  message Raw{optional Initial initial_state=1;optional Status solver_status=2;repeated string acado_information=3;}
  message MPC{repeated Point optimized_trajectory=1;optional Raw raw_input_debug=2;optional string controller_state=3;}
  message Input{optional Header trajectory_header=1;}
  message Debug{optional MPC simple_mpc_debug=1;optional Input input_debug=2;}
  message Control{optional Header header=1;optional Debug debug=2;}
  message Plan{optional Header header=1;optional string gear=2;optional bool need_diagonal=3;repeated Point trajectory_point=4;optional string alternate_gear=6;${frameHeading}}`,
  new protobuf.Root(),{keepCase:true}).root;
  const schemaData=(descriptor as any).FileDescriptorSet.encode(protobufToDescriptor(root as any)).finish();
  const chunks: Uint8Array[]=[];let pos=0n;
  const w=new McapWriter({writable:{position:()=>pos,write:async data=>{chunks.push(data.slice());pos+=BigInt(data.length);}}});
  await w.start({profile:'',library:'heading-verification'});
  const channel:Record<string,number>={};
  for(const [type,topic] of [['Control','/century/control'],['Plan','/century/planning']]){
    const schemaId=await w.registerSchema({name:'heading.'+type,encoding:'protobuf',data:schemaData});
    channel[type]=await w.registerChannel({topic,schemaId,messageEncoding:'protobuf',metadata:new Map()});
  }
  const messages = frames ?? ['full','full','partial','yOnly','failed','idle','empty'].map((kind,i)=>fixture(41+i,i===1,kind));
  for(const f of messages){
    const seq=f.control.header.sequence_num, t=BigInt(1000000+100*seq)*1000000n;
    for(const [type,data,dt] of [['Plan',f.plan,0n],['Control',f.control,2000000n]] as const){
      await w.addMessage({channelId:channel[type],sequence:seq,logTime:t+dt,publishTime:t+dt,data:root.lookupType('heading.'+type).encode(data).finish()});
    }
  }
  await w.end();
  return Buffer.concat(chunks);
}
export async function writeHeadingMcap(path: string, frames?: ReturnType<typeof fixture>[], schema?: 'point' | 'legacy') {
  await writeFile(path, await headingMcap(frames, schema));
}

export async function headingStreamFile(name: string, seqs: number[], plans: (number | undefined)[]) {
  const frames = seqs.map((seq, i) => {
    const f = fixture(seq, false, 'empty');
    f.plan.header = {timestamp_sec: f.control.header.timestamp_sec, sequence_num: plans[i]};
    f.plan.alternate_gear = 'GEAR_REVERSE';
    f.control.debug.input_debug.trajectory_header = f.plan.header;
    Object.assign(f.control.debug.simple_mpc_debug.raw_input_debug.initial_state, {velocity_mps: 0, body_heading_rad: 0});
    return f;
  });
  return new File([new Uint8Array(await headingMcap(frames))], name);
}
