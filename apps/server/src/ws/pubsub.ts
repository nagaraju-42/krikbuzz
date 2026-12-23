import { EventEmitter } from 'node:events';
import { Redis } from 'ioredis';
import type { WsOutgoingMessage } from '@krikbuzz/shared';

export interface PubSubEnvelope {
  sourceInstanceId: string;
  matchId: string;
  message: WsOutgoingMessage;
}

export interface PubSubBus {
  readonly kind: 'local' | 'memory-bus' | 'redis';
  publish(envelope: PubSubEnvelope): Promise<void>;
  subscribe(handler: (envelope: PubSubEnvelope) => void): Promise<void>;
  setLocalActive(hasClients: boolean): void;
  hasRemoteActive(): boolean;
  close(): Promise<void>;
}

/**
 * Default no-op bus for single-instance local dev when REDIS_URL isn't set.
 */
export class LocalPubSub implements PubSubBus {
  public readonly kind = 'local' as const;
  async publish(): Promise<void> {}
  async subscribe(): Promise<void> {}
  setLocalActive(): void {}
  hasRemoteActive(): boolean {
    return false;
  }
  async close(): Promise<void> {}
}

/**
 * Shared in-process Pub/Sub bus so integration tests can verify 2 independent
 * MatchWsHub instances without needing an external Redis server running.
 */
export class MemoryPubSubCluster {
  private readonly emitter = new EventEmitter();
  private readonly activePeers = new Set<string>();

  createEndpoint(peerId = `peer-${this.activePeers.size}-${Math.random()}`): PubSubBus {
    const emitter = this.emitter;
    const activePeers = this.activePeers;
    const handlers = new Set<(env: PubSubEnvelope) => void>();
    const onEvent = (env: PubSubEnvelope) => {
      for (const h of handlers) h(env);
    };
    emitter.on('message', onEvent);

    return {
      kind: 'memory-bus',
      async publish(envelope) {
        queueMicrotask(() => emitter.emit('message', envelope));
      },
      async subscribe(handler) {
        handlers.add(handler);
      },
      setLocalActive(hasClients: boolean) {
        if (hasClients) activePeers.add(peerId);
        else activePeers.delete(peerId);
      },
      hasRemoteActive() {
        for (const id of activePeers) {
          if (id !== peerId) return true;
        }
        return false;
      },
      async close() {
        activePeers.delete(peerId);
        handlers.clear();
        emitter.off('message', onEvent);
      },
    };
  }
}

const EVENTS_CHANNEL = 'krikbuzz:ws:events';
const PRESENCE_CHANNEL = 'krikbuzz:ws:presence';

/**
 * Redis Pub/Sub adapter built with ioredis (works with Upstash rediss:// TLS).
 *
 * To avoid wasting free-tier Redis commands during unattended 3am demo loops,
 * nodes announce presence ONLY when transitioning between 0 and >=1 local WS clients,
 * and skip publishing events while zero remote nodes have connected viewers.
 */
export class RedisPubSubBus implements PubSubBus {
  public readonly kind = 'redis' as const;
  private readonly pub: Redis;
  private readonly sub: Redis;
  private readonly handlers = new Set<(envelope: PubSubEnvelope) => void>();
  private readonly remoteActive = new Set<string>();
  private localActive = false;
  private subscribed = false;

  constructor(
    redisUrl: string,
    private readonly instanceId: string,
    private readonly forcePublish = false
  ) {
    // Upstash TCP snippets sometimes show redis:// even when TLS is required on port 6379.
    const isTls = redisUrl.startsWith('rediss://') || redisUrl.includes('.upstash.io');
    const opts = {
      lazyConnect: true,
      maxRetriesPerRequest: null,
      ...(isTls ? { tls: { rejectUnauthorized: false } } : {}),
    };
    this.pub = new Redis(redisUrl, opts);
    this.sub = new Redis(redisUrl, opts);
    this.pub.on('error', (err) => console.error('[redis-pub]', err.message));
    this.sub.on('error', (err) => console.error('[redis-sub]', err.message));
  }

  async subscribe(handler: (envelope: PubSubEnvelope) => void): Promise<void> {
    this.handlers.add(handler);
    if (this.subscribed) return;
    this.subscribed = true;

    await Promise.all([this.pub.connect(), this.sub.connect()]);
    await this.sub.subscribe(EVENTS_CHANNEL, PRESENCE_CHANNEL);

    this.sub.on('message', (channel: string, raw: string) => {
      try {
        if (channel === PRESENCE_CHANNEL) {
          const evt = JSON.parse(raw) as { instanceId: string; active?: boolean; ping?: boolean };
          if (evt.instanceId === this.instanceId) return;
          if (evt.ping) {
            // Re-announce if a peer restarts while we already hold live local viewers.
            if (this.localActive) {
              void this.pub
                .publish(PRESENCE_CHANNEL, JSON.stringify({ instanceId: this.instanceId, active: true }))
                .catch(() => {});
            }
            return;
          }
          if (evt.active) this.remoteActive.add(evt.instanceId);
          else this.remoteActive.delete(evt.instanceId);
          return;
        }

        if (channel === EVENTS_CHANNEL) {
          const env = JSON.parse(raw) as PubSubEnvelope;
          for (const h of this.handlers) h(env);
        }
      } catch (err) {
        console.error('[redis-pubsub] failed to parse message:', err);
      }
    });

    // Discover already-active peer hubs after worker boot without idling publish traffic.
    void this.pub
      .publish(PRESENCE_CHANNEL, JSON.stringify({ instanceId: this.instanceId, ping: true }))
      .catch(() => {});
  }

  setLocalActive(hasClients: boolean): void {
    if (this.localActive === hasClients) return;
    this.localActive = hasClients;
    void this.pub
      .publish(PRESENCE_CHANNEL, JSON.stringify({ instanceId: this.instanceId, active: hasClients }))
      .catch(() => {});
  }

  hasRemoteActive(): boolean {
    return this.forcePublish || this.remoteActive.size > 0;
  }

  async publish(envelope: PubSubEnvelope): Promise<void> {
    if (!this.forcePublish && this.remoteActive.size === 0) {
      return;
    }
    await this.pub.publish(EVENTS_CHANNEL, JSON.stringify(envelope));
  }

  async close(): Promise<void> {
    this.setLocalActive(false);
    this.handlers.clear();
    await Promise.allSettled([this.sub.quit(), this.pub.quit()]);
  }
}
