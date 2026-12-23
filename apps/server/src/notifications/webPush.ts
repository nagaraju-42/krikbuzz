import { createRequire } from 'node:module';
import type webpushTypes from 'web-push';
import type { BallEvent, PushSubscriptionRecord } from '@krikbuzz/shared';
import type { DataStore } from '../db/store.js';

const require = createRequire(import.meta.url);
const webpush = require('web-push') as typeof webpushTypes;

export type PushSenderFn = (
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string
) => Promise<void>;

function buildAlertPayload(ball: BallEvent): string | null {
  if (ball.isWicket) {
    return JSON.stringify({
      title: `WICKET! ${ball.batter} OUT (${ball.totalRuns}/${ball.wickets})`,
      body: `${ball.oversDisplay} ov: ${ball.bowler} strikes (${ball.wicketType || 'out'})!`,
      url: '/',
      seq: ball.seq,
    });
  }

  if (ball.batsmanRuns === 6) {
    return JSON.stringify({
      title: `SIX! ${ball.batter} smashes 6! (${ball.totalRuns}/${ball.wickets})`,
      body: `${ball.oversDisplay} ov: ${ball.batter} launches ${ball.bowler} into the stands!`,
      url: '/',
      seq: ball.seq,
    });
  }

  return null;
}

/**
 * Dispatches Web Push notifications on wickets and sixes using VAPID keys without
 * blocking the real-time WebSocket loop, pruning expired endpoints automatically.
 */
export class WicketPushNotifier {
  private readonly enabled: boolean;
  private readonly sender: PushSenderFn;

  constructor(
    private readonly publicKey: string,
    private readonly privateKey: string,
    subject = 'mailto:admin@krikbuzz.live',
    customSender?: PushSenderFn
  ) {
    this.enabled = Boolean(publicKey && privateKey);
    if (this.enabled && !customSender) {
      webpush.setVapidDetails(subject, publicKey, privateKey);
    }
    this.sender =
      customSender ??
      (async (sub, payload) => {
        await webpush.sendNotification(sub, payload);
      });
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getPublicKey(): string | null {
    return this.enabled ? this.publicKey : null;
  }

  async notifyAlert(ball: BallEvent, store: DataStore): Promise<number> {
    if (!this.enabled) return 0;
    const payload = buildAlertPayload(ball);
    if (!payload) return 0;

    const subs: PushSubscriptionRecord[] = await store.getPushSubscriptions(ball.matchId);
    if (subs.length === 0) return 0;

    let delivered = 0;
    await Promise.all(
      subs.map(async (sub) => {
        try {
          await this.sender(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            payload
          );
          delivered += 1;
        } catch (err) {
          const statusCode = (err as { statusCode?: number }).statusCode;
          // 404/410 means the browser revoked/expired the push endpoint.
          if (statusCode === 404 || statusCode === 410) {
            await store.deletePushSubscription(sub.endpoint).catch(() => {});
          }
        }
      })
    );

    return delivered;
  }

  async notifyWicket(ball: BallEvent, store: DataStore): Promise<number> {
    return this.notifyAlert(ball, store);
  }
}
