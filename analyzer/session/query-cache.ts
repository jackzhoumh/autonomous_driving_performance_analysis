/** One cache per committed engine. Cancellations detach individual subscribers.
 * Only a successful result that still has an owner may enter the LRU.
 */
type Cancel = () => boolean;
interface Job {
  subscribers: Set<Cancel>;
  promise: Promise<unknown>;
}
export class QueryCache {
  private readonly rows = new Map<string, {data: unknown; bytes: number}>();
  private readonly jobs = new Map<string, Job>();
  private used = 0;
  constructor(private readonly budget: number) {}

  clear() {
    this.rows.clear();
    this.jobs.clear();
    this.used = 0;
  }

  async query<T>(key: string, cancelled: Cancel, compute: (cancel: Cancel) => Promise<T>,
      size: (value:T) => number): Promise<T> {
    if (cancelled()) throw Error('操作已取消');
    const hit = this.rows.get(key);
    if (hit) {
      this.rows.delete(key);
      this.rows.set(key, hit);
      return hit.data as T;
    }
    let job = this.jobs.get(key);
    if (!job || [...job.subscribers].every(isCancelled=>isCancelled())) {
      const subscribers = new Set<Cancel>();
      const active = () => this.jobs.get(key)?.subscribers === subscribers;
      const abandoned = () => !active() || [...subscribers].every(isCancelled => isCancelled());
      const promise = Promise.resolve().then(() => compute(abandoned)).then(data => {
        if (abandoned()) throw Error('操作已取消');
        const bytes = size(data);
        if (bytes <= this.budget) {
          while (this.rows.size && (this.used + bytes > this.budget || this.rows.size >= 16)) {
            const oldest = this.rows.keys().next().value!;
            this.used -= this.rows.get(oldest)!.bytes;
            this.rows.delete(oldest);
          }
          this.rows.set(key,{data, bytes});
          this.used += bytes;
        }
        return data;
      }).finally(() => { if (active()) this.jobs.delete(key); });
      job = {promise, subscribers};
      this.jobs.set(key, job);
    }
    const subscription = () => cancelled();
    job.subscribers.add(subscription);
    try {
      const data = await job.promise;
      if (cancelled()) throw Error('操作已取消');
      return data as T;
    } finally {
      job.subscribers.delete(subscription);
    }
  }
}
