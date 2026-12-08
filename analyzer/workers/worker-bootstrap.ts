import { receiveWorkerBinaries } from '../../base/worker-binaries';

self.addEventListener('message', (event: MessageEvent<Parameters<typeof receiveWorkerBinaries>[0]>) => {
  receiveWorkerBinaries(event.data);
  // esbuild binds this literal to the selected worker. Synchronous initialization installs
  // its message handler before the browser can dispatch the next queued task.
  require('recording-worker-entry');
}, { once: true });
