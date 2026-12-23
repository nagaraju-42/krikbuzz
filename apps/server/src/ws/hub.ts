import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { BallEvent, ScoreboardSnapshot, WsOutgoingMessage } from '@krikbuzz/shared';
import type { DataStore } from '../db/store.js';
import { LocalPubSub, type PubSubBus } from './pubsub.js';

interface ClientSession {
  ws: WebSocket;
  matchId: string;
  replaying: boolean;
  lastSentSeq: number;
  pendingLive: BallEvent[];
  pendingScoreboards: Map<number, ScoreboardSnapshot>;
  pendingRaw: string[];
  isAlive: boolean;
}

/**
 * Native WebSocket hub mounted at `/ws?matchId=<id>&since=<seq>`.
 *
 * We attach the socket in `replaying` state before reading missed balls from the DB
 * so any live delivery emitted mid-query gets queued and drained in seq order
 * right after DB history, avoiding both gaps and duplicate frames.
 */
export class MatchWsHub {
  private readonly wss: WebSocketServer;
  private readonly rooms = new Map<string, Set<ClientSession>>();
  private readonly heartbeatTimer: NodeJS.Timeout;
  private readonly bus: PubSubBus;
  public readonly instanceId: string;

  constructor(
    httpServer: HttpServer,
    private readonly store: DataStore,
    options?: { bus?: PubSubBus; instanceId?: string }
  ) {
    this.bus = options?.bus ?? new LocalPubSub();
    this.instanceId = options?.instanceId ?? `hub-${process.pid}`;
    this.wss = new WebSocketServer({ noServer: true });

    void this.bus
      .subscribe((envelope) => {
        // Ignore our own published events; local clients already received them directly.
        if (envelope.sourceInstanceId === this.instanceId) return;
        if (envelope.message.type === 'ball') {
          this.deliverLocalBall(envelope.message.ball, envelope.message.scoreboard);
        } else {
          this.deliverLocalRaw(envelope.matchId, envelope.message);
        }
      })
      .catch((err) => {
        console.error('[ws-hub] pubsub subscribe failed:', err);
      });

    httpServer.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url || '/', 'http://localhost');
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }

      this.wss.handleUpgrade(req, socket, head, (ws) => {
        void this.handleConnection(ws, req, url);
      });
    });

    this.heartbeatTimer = setInterval(() => {
      for (const clients of this.rooms.values()) {
        for (const session of clients) {
          if (!session.isAlive) {
            session.ws.terminate();
            this.removeSession(session);
            continue;
          }
          session.isAlive = false;
          if (session.ws.readyState === WebSocket.OPEN) {
            session.ws.ping();
          }
        }
      }
    }, 30000);
    this.heartbeatTimer.unref();
  }

  private async handleConnection(ws: WebSocket, _req: IncomingMessage, url: URL): Promise<void> {
    const matchId = url.searchParams.get('matchId') || 'demo';
    const rawSince = url.searchParams.get('since');
    const hasSince = rawSince !== null && rawSince !== '';
    const parsedSince = hasSince ? Number(rawSince) : 0;

    if (hasSince && (!Number.isInteger(parsedSince) || parsedSince < 0)) {
      this.safeSend(ws, { type: 'error', message: 'Invalid since query parameter' });
      ws.close(1008, 'Invalid since parameter');
      return;
    }

    // Register the session synchronously in `replaying` state BEFORE any async DB
    // lookup so live balls emitted mid-handshake are buffered instead of dropped.
    const session: ClientSession = {
      ws,
      matchId,
      replaying: true,
      lastSentSeq: hasSince ? parsedSince : 0,
      pendingLive: [],
      pendingScoreboards: new Map(),
      pendingRaw: [],
      isAlive: true,
    };

    let room = this.rooms.get(matchId);
    if (!room) {
      room = new Set();
      this.rooms.set(matchId, room);
    }
    room.add(session);
    this.bus.setLocalActive(true);

    ws.on('pong', () => {
      session.isAlive = true;
    });

    ws.on('close', () => {
      this.removeSession(session);
    });

    ws.on('error', () => {
      this.removeSession(session);
    });

    try {
      if (hasSince) {
        // Allow the HTTP 101 upgrade packet to flush so reconnecting clients finish binding message handlers.
        await new Promise<void>((resolve) => setTimeout(resolve, 15));
      }

      const match = await this.store.getMatch(matchId);
      if (!match) {
        this.safeSend(ws, { type: 'error', message: `Match '${matchId}' not found` });
        ws.close(1008, 'Match not found');
        this.removeSession(session);
        return;
      }

      if (!hasSince) {
        session.pendingLive.sort((a, b) => a.seq - b.seq);
        // Any ball already in pendingLive arrived AFTER socket registration, so keep baseline strictly before it.
        session.lastSentSeq =
          session.pendingLive.length > 0
            ? Math.min(match.lastSeq, session.pendingLive[0].seq - 1)
            : match.lastSeq;
        this.drainPendingLive(session, match.scoreboard);
        return;
      }

      const missedBalls = await this.store.getBallsAfter(matchId, parsedSince);
      if (ws.readyState !== WebSocket.OPEN) {
        this.removeSession(session);
        return;
      }

      const latestMatch = (await this.store.getMatch(matchId)) ?? match;

      for (const ball of missedBalls) {
        if (ball.seq > session.lastSentSeq) {
          const snapshot =
            session.pendingScoreboards.get(ball.seq) ??
            this.buildReplayScoreboard(latestMatch.scoreboard, ball);
          this.sendBall(session, ball, snapshot);
        }
      }

      this.drainPendingLive(session, latestMatch.scoreboard);
    } catch {
      this.safeSend(ws, { type: 'error', message: 'Failed to replay missed balls' });
      ws.close(1011, 'Replay failed');
      this.removeSession(session);
    }
  }

  private drainPendingLive(session: ClientSession, fallbackScoreboard: ScoreboardSnapshot): void {
    session.pendingLive.sort((a, b) => a.seq - b.seq);
    for (const liveBall of session.pendingLive) {
      if (liveBall.seq > session.lastSentSeq) {
        const snapshot =
          session.pendingScoreboards.get(liveBall.seq) ??
          this.buildReplayScoreboard(fallbackScoreboard, liveBall);
        this.sendBall(session, liveBall, snapshot);
      }
    }
    session.pendingLive = [];
    session.pendingScoreboards.clear();
    for (const rawPayload of session.pendingRaw) {
      if (session.ws.readyState === WebSocket.OPEN) {
        session.ws.send(rawPayload);
      }
    }
    session.pendingRaw = [];
    session.replaying = false;
  }

  private buildReplayScoreboard(latest: ScoreboardSnapshot, ball: BallEvent): ScoreboardSnapshot {
    return {
      ...latest,
      cycle: ball.cycle,
      innings: ball.innings,
      runs: ball.totalRuns,
      wickets: ball.wickets,
      overs: ball.oversDisplay,
      currentOver: ball.over,
      lastSeq: ball.seq,
    };
  }

  broadcastBall(ball: BallEvent, scoreboard: ScoreboardSnapshot): void {
    this.deliverLocalBall(ball, scoreboard);
    void this.bus
      .publish({
        sourceInstanceId: this.instanceId,
        matchId: ball.matchId,
        message: {
          type: 'ball',
          seq: ball.seq,
          matchId: ball.matchId,
          ball,
          scoreboard,
        },
      })
      .catch((err) => console.error('[ws-hub] pubsub ball publish failed:', err));
  }

  broadcastRaw(matchId: string, msg: WsOutgoingMessage): void {
    this.deliverLocalRaw(matchId, msg);
    void this.bus
      .publish({
        sourceInstanceId: this.instanceId,
        matchId,
        message: msg,
      })
      .catch((err) => console.error('[ws-hub] pubsub event publish failed:', err));
  }

  private deliverLocalBall(ball: BallEvent, scoreboard: ScoreboardSnapshot): void {
    const room = this.rooms.get(ball.matchId);
    if (!room || room.size === 0) return;

    // Serialize once per hub rather than calling JSON.stringify separately per viewer.
    let serializedFrame: string | null = null;

    for (const session of room) {
      if (session.ws.readyState !== WebSocket.OPEN) {
        this.removeSession(session);
        continue;
      }

      if (session.replaying) {
        session.pendingLive.push(ball);
        session.pendingScoreboards.set(ball.seq, scoreboard);
        continue;
      }

      if (ball.seq > session.lastSentSeq) {
        session.lastSentSeq = ball.seq;
        serializedFrame ??= JSON.stringify({
          type: 'ball',
          seq: ball.seq,
          matchId: ball.matchId,
          ball,
          scoreboard,
        });
        session.ws.send(serializedFrame);
      }
    }
  }

  private deliverLocalRaw(matchId: string, msg: WsOutgoingMessage): void {
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) return;

    const payload = JSON.stringify(msg);
    for (const session of room) {
      if (session.ws.readyState !== WebSocket.OPEN) {
        this.removeSession(session);
        continue;
      }
      if (session.replaying) {
        // Buffer commentary/summary/leaderboard frames until ?since= ball replay finishes.
        session.pendingRaw.push(payload);
      } else {
        session.ws.send(payload);
      }
    }
  }

  hasActiveViewers(matchId: string): boolean {
    return this.getClientCount(matchId) > 0 || this.bus.hasRemoteActive();
  }

  getPubSubKind(): string {
    return this.bus.kind;
  }

  getClientCount(matchId?: string): number {
    if (matchId) return this.rooms.get(matchId)?.size ?? 0;
    let total = 0;
    for (const room of this.rooms.values()) total += room.size;
    return total;
  }

  private sendBall(session: ClientSession, ball: BallEvent, scoreboard: ScoreboardSnapshot): void {
    session.lastSentSeq = ball.seq;
    this.safeSend(session.ws, {
      type: 'ball',
      seq: ball.seq,
      matchId: ball.matchId,
      ball,
      scoreboard,
    });
  }

  private safeSend(ws: WebSocket, payload: WsOutgoingMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  private removeSession(session: ClientSession): void {
    const room = this.rooms.get(session.matchId);
    if (!room) return;
    room.delete(session);
    if (room.size === 0) {
      this.rooms.delete(session.matchId);
    }
    this.bus.setLocalActive(this.getClientCount() > 0);
  }

  async close(): Promise<void> {
    clearInterval(this.heartbeatTimer);
    for (const room of this.rooms.values()) {
      for (const session of room) {
        session.ws.close();
      }
    }
    this.rooms.clear();
    await this.bus.close();
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }
}
