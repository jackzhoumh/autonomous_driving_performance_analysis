let channel: MessageChannel | undefined;
const waiting: (() => void)[] = [];
let foreground = 0;
let settleUntil = 0;

/** Foreground file reads can yield many times to Blob I/O. During the read,
 * let the next I/O completion run ahead of another full statistics batch.
 * Bound the delay so continuous keyboard navigation still allows progress. */
export async function prioritize<T>(operation:()=>Promise<T>) {
  foreground++;
  try { return await operation(); }
  finally {
    foreground--;
    settleUntil = performance.now() + 32;
  }
}
export async function yieldBackground() {
  await yieldTask();
  if (!foreground && performance.now() >= settleUntil) return;
  const deadline=performance.now()+180;
  do {
    await new Promise(resolve=>setTimeout(resolve,4));
  } while ((foreground || performance.now()<settleUntil) && performance.now()<deadline);
}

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
