import {createActor, setup} from 'xstate';

import type {SettingsTab} from './settings-tabs';
export type Destination = SettingsTab | 'close' | 'float';
type LeaveEvent = {type:'LEAVE'; destination:Destination; dirty:boolean} |
    {type:'SAVE'|'DISCARD'|'STAY'|'DONE'|'RESET'};

/** Serialize a requested navigation with its optional draft transaction. */
export function leaveFlow(actions:{
  prompt:(destination:Destination)=>void; leave:(destination:Destination,discard:boolean)=>void;
  save:(destination:Destination)=>Promise<void>; closePrompt:()=>void; restoreFocus:()=>void;
}) {
  let destination:Destination = 'close';
  const actor = createActor(setup({
    types:{events:{} as LeaveEvent},
    actions:{
      ask:({event})=>{if (event.type==='LEAVE') {destination=event.destination;actions.prompt(destination);}},
      navigate:({event})=>{if (event.type==='LEAVE') actions.leave(event.destination,false);},
      close:actions.closePrompt,
      discard:()=>actions.leave(destination,true),
      save:()=>{void actions.save(destination).finally(()=>actor.send({type:'DONE'}));},
      focus:actions.restoreFocus,
    },
    guards:{dirty:({event})=>event.type==='LEAVE' && event.dirty},
  }).createMachine({
    initial:'editing',on:{RESET:{target:'.editing'}},
    states:{
      editing:{on:{LEAVE:[{guard:'dirty',target:'confirming',actions:'ask'},{actions:'navigate'}]}},
      confirming:{exit:'close',on:{SAVE:{target:'saving',actions:'save'},
        STAY:{target:'editing',actions:'focus'},DISCARD:{target:'editing',actions:'discard'}}},
      saving:{on:{DONE:'editing'}},
    },
  }));
  actor.start();
  return actor;
}
