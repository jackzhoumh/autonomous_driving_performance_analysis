let channel: MessageChannel | undefined;
const waiting: (() => void)[] = [];

/** Yield to queued Worker messages without accumulating the nested-timer delay. */
export function yieldTask(): Promise<void> {
  if (typeof WorkerGlobalScope === 'undefined' || !(globalThis instanceof WorkerGlobalScope))
    return new Promise(resolve => setTimeout(resolve,0));
  if (!channel) {
    channel = new MessageChannel();
    channel.port1.onmessage = () => waiting.shift()?.();
  }
  return new Promise(resolve => {
    waiting.push(resolve);
    channel!.port2.postMessage(0);
  });
}
