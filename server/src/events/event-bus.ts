/**
 * In-process events for live updates (one app process per instance, plan
 * §7.3 as built): chat and notifications emit per member; long-polling
 * devices wait on them. Also tracks which devices are connected right now,
 * so push notifications only go to devices that are not.
 */
import { EventEmitter } from 'node:events';

export interface LiveEvent { type: string; [k: string]: unknown }

export class EventBus {
  readonly #emitter = new EventEmitter();
  readonly #online = new Map<string, number>();

  constructor() {
    this.#emitter.setMaxListeners(0);
  }

  emit(identityUuids: Iterable<string>, event: LiveEvent) {
    for (const u of identityUuids) this.#emitter.emit(`member:${u}`, event);
  }

  /** Wait up to `seconds` for an event for this member, or until `gone` (the device hung up); the device counts as online meanwhile. */
  async wait(identityUuid: string, deviceId: string | null, seconds: number, gone?: AbortSignal): Promise<LiveEvent[]> {
    if (deviceId) this.#online.set(deviceId, (this.#online.get(deviceId) ?? 0) + 1);
    const events: LiveEvent[] = [];
    try {
      await new Promise<void>((resolve) => {
        const channel = `member:${identityUuid}`;
        const emitter = this.#emitter;
        const onEvent = (e: LiveEvent) => { events.push(e); done(); };
        const timer = setTimeout(done, seconds * 1000);
        function done() {
          clearTimeout(timer);
          emitter.off(channel, onEvent);
          gone?.removeEventListener('abort', done);
          resolve();
        }
        emitter.on(channel, onEvent);
        gone?.addEventListener('abort', done);
        if (gone?.aborted) done();
      });
    } finally {
      if (deviceId) {
        const n = (this.#online.get(deviceId) ?? 1) - 1;
        if (n <= 0) this.#online.delete(deviceId); else this.#online.set(deviceId, n);
      }
    }
    return events;
  }

  isOnline(deviceId: string): boolean {
    return this.#online.has(deviceId);
  }
}
