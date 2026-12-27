/**
 * One long-poll endpoint for everything live on a device: new chat messages
 * and new notifications. Returns at once if there is anything newer than the
 * device's cursors, else waits (up to 25 s) for an event.
 */
import type { AuthedMember } from '../identity/member-service.js';
import type { ChatService } from '../chat/chat-service.js';
import type { NotificationService } from '../notifications/notification-service.js';
import type { EventBus } from './event-bus.js';

const MAX_WAIT_S = 25;

export class LiveService {
  readonly #bus: EventBus;
  readonly #chat: ChatService;
  readonly #notifications: NotificationService;

  constructor(deps: { bus: EventBus; chat: ChatService; notifications: NotificationService }) {
    this.#bus = deps.bus;
    this.#chat = deps.chat;
    this.#notifications = deps.notifications;
  }

  async events(m: AuthedMember, cursors: { since: number; notificationsSince?: number }, waitSeconds: number, gone?: AbortSignal) {
    const state = async () => ({
      latestSeq: await this.#chat.latestSeq(m.identityUuid),
      latestNotification: await this.#notifications.latestId(m.identityUuid),
      unreadNotifications: await this.#notifications.unread(m.identityUuid),
      unreadMessages: await this.#chat.unread(m),
    });
    const now = await state();
    const wait = Math.max(0, Math.min(MAX_WAIT_S, waitSeconds));
    const fresh = now.latestSeq > cursors.since || (cursors.notificationsSince !== undefined && now.latestNotification > cursors.notificationsSince);
    if (fresh || wait === 0) return { ...now, events: [] as unknown[] };
    // Devices waiting here count as connected (no push needed). Phones are 'phone:<id>', browsers their device id.
    const deviceId = m.deviceId ?? `phone:${m.identityUuid}`;
    const events = await this.#bus.wait(m.identityUuid, deviceId, wait, gone);
    return { ...(await state()), events };
  }
}
