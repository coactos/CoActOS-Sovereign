/**
 * Notifications on members' phones while the app is closed.
 *
 * Apple and Google only take them from whoever holds the app's own keys, and no
 * organization's server does. So they go through CoActOS's sending service
 * (`control/src/push.ts`), which knows a phone by a handle that the app got there
 * and gave to this server. What is sent says that there is something new, and where:
 * never what it says or who it is from.
 */
export interface PushMessage {
  /** The handle the phone's app gave this server. */
  to: string;
  kind: 'message' | 'notification';
  /** The organization's name, shown as the title. */
  title: string;
  /** What the app opens when it is tapped. */
  data: { instance: string; conversationId?: string };
}

export interface PushSender {
  send(messages: PushMessage[]): Promise<void>;
}

/** What a handle looks like. Anything else (such as the bare address that older apps give) can't be sent to. */
export const isPushHandle = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{43}$/.test(v);

export class PushServiceSender implements PushSender {
  readonly #url: string;
  readonly #fetch: typeof fetch;

  constructor(url: string, deps: { fetch?: typeof fetch } = {}) {
    this.#url = url;
    this.#fetch = deps.fetch ?? fetch;
  }

  /** Phones that get the same thing go in one request. Whatever goes wrong stays here: a push is an extra. */
  async send(messages: PushMessage[]): Promise<void> {
    const same = new Map<string, { to: string[]; rest: Omit<PushMessage, 'to'> }>();
    for (const { to, ...rest } of messages) {
      const key = JSON.stringify(rest);
      const have = same.get(key);
      if (have) have.to.push(to); else same.set(key, { to: [to], rest });
    }
    for (const { to, rest } of same.values()) {
      for (let i = 0; i < to.length; i += 500) {
        try {
          const res = await this.#fetch(`${this.#url}/api/v1/push/send`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...rest, to: to.slice(i, i + 500) }), signal: AbortSignal.timeout(10_000),
          });
          if (!res.ok) console.error(`[push] the sending service answered ${res.status}`);
        } catch (e) { console.error('[push] the sending service could not be reached:', (e as Error).message); }
      }
    }
  }
}
