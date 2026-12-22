/**
 * Explicit finite state machine (XState) for Live2D mascot lifecycle:
 * unloaded -> settingsOnly -> loadingRuntime -> running <-> paused -> disposing.
 */

import { assign, createActor, setup } from 'xstate';

export type MascotPauseReason = 'background' | 'locked' | 'contextLost';

export type MascotLifecycleState =
  | 'unloaded'
  | 'settingsOnly'
  | 'loadingRuntime'
  | 'running'
  | 'paused'
  | 'disposing';

interface MascotLifecycleContext {
  panelLoaded: boolean;
  pauseReasons: MascotPauseReason[];
  modelId: string | null;
}

export type MascotLifecycleEvent =
  | { type: 'OPEN_SETTINGS' }
  | { type: 'ENABLE'; modelId: string }
  | { type: 'RUNTIME_READY' }
  | { type: 'RUNTIME_FAILED' }
  | { type: 'SWITCH_MODEL'; modelId: string }
  | { type: 'PAUSE'; reason: MascotPauseReason }
  | { type: 'RESUME'; reason: MascotPauseReason }
  | { type: 'DISABLE' }
  | { type: 'DISPOSED' };

function addReason(list: readonly MascotPauseReason[], reason: MascotPauseReason): MascotPauseReason[] {
  return list.includes(reason) ? [...list] : [...list, reason];
}

function removeReason(list: readonly MascotPauseReason[], reason: MascotPauseReason): MascotPauseReason[] {
  return list.filter(item => item !== reason);
}

export function createMascotLifecycleMachine(initialPaused: readonly MascotPauseReason[] = []) {
  const machine = setup({
    types: {
      context: {} as MascotLifecycleContext,
      events: {} as MascotLifecycleEvent,
    },
    guards: {
      hasPauseReasons: ({ context }) => context.pauseReasons.length > 0,
      willBeUnpaused: ({ context, event }) => {
        if (event.type !== 'RESUME') return context.pauseReasons.length === 0;
        return removeReason(context.pauseReasons, event.reason).length === 0;
      },
      panelLoaded: ({ context }) => context.panelLoaded,
    },
    actions: {
      markPanelLoaded: assign({ panelLoaded: true }),
      setModelId: assign({
        modelId: ({ context, event }) =>
          event.type === 'ENABLE' || event.type === 'SWITCH_MODEL' ? event.modelId : context.modelId,
      }),
      clearModelId: assign({ modelId: null }),
      addPauseReason: assign({
        pauseReasons: ({ context, event }) =>
          event.type === 'PAUSE' ? addReason(context.pauseReasons, event.reason) : context.pauseReasons,
      }),
      removePauseReason: assign({
        pauseReasons: ({ context, event }) =>
          event.type === 'RESUME' ? removeReason(context.pauseReasons, event.reason) : context.pauseReasons,
      }),
    },
  }).createMachine({
    id: 'mascotLifecycle',
    initial: 'unloaded',
    context: {
      panelLoaded: false,
      pauseReasons: [...initialPaused],
      modelId: null,
    },
    states: {
      unloaded: {
        on: {
          OPEN_SETTINGS: { target: 'settingsOnly', actions: 'markPanelLoaded' },
          ENABLE: { target: 'loadingRuntime', actions: 'setModelId' },
          PAUSE: { actions: 'addPauseReason' },
          RESUME: { actions: 'removePauseReason' },
        },
      },
      settingsOnly: {
        on: {
          OPEN_SETTINGS: { actions: 'markPanelLoaded' },
          ENABLE: { target: 'loadingRuntime', actions: 'setModelId' },
          PAUSE: { actions: 'addPauseReason' },
          RESUME: { actions: 'removePauseReason' },
        },
      },
      loadingRuntime: {
        on: {
          OPEN_SETTINGS: { actions: 'markPanelLoaded' },
          PAUSE: { actions: 'addPauseReason' },
          RESUME: { actions: 'removePauseReason' },
          SWITCH_MODEL: { target: 'loadingRuntime', actions: 'setModelId' },
          RUNTIME_READY: [
            { guard: 'hasPauseReasons', target: 'paused' },
            { target: 'running' },
          ],
          RUNTIME_FAILED: { target: 'disposing', actions: 'clearModelId' },
          DISABLE: { target: 'disposing', actions: 'clearModelId' },
        },
      },
      running: {
        on: {
          OPEN_SETTINGS: { actions: 'markPanelLoaded' },
          PAUSE: { target: 'paused', actions: 'addPauseReason' },
          RESUME: { actions: 'removePauseReason' },
          SWITCH_MODEL: { target: 'loadingRuntime', actions: 'setModelId' },
          DISABLE: { target: 'disposing', actions: 'clearModelId' },
        },
      },
      paused: {
        on: {
          OPEN_SETTINGS: { actions: 'markPanelLoaded' },
          PAUSE: { actions: 'addPauseReason' },
          RESUME: [
            { guard: 'willBeUnpaused', target: 'running', actions: 'removePauseReason' },
            { actions: 'removePauseReason' },
          ],
          SWITCH_MODEL: { target: 'loadingRuntime', actions: 'setModelId' },
          DISABLE: { target: 'disposing', actions: 'clearModelId' },
        },
      },
      disposing: {
        on: {
          OPEN_SETTINGS: { actions: 'markPanelLoaded' },
          PAUSE: { actions: 'addPauseReason' },
          RESUME: { actions: 'removePauseReason' },
          DISPOSED: [
            { guard: 'panelLoaded', target: 'settingsOnly' },
            { target: 'unloaded' },
          ],
        },
      },
    },
  });

  const actor = createActor(machine);
  actor.start();
  return actor;
}
