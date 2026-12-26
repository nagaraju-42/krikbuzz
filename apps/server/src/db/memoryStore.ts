import crypto from 'node:crypto';
import {
  computeScoreboardFromBalls,
  getPredictionLockReason,
  rankLeaderboardRows,
  scorePredictionBucket,
  type BallEvent,
  type ChatMessage,
  type InningsSummaryRecord,
  type LeaderboardEntry,
  type MatchSummary,
  type PredictionRecord,
  type PublicUser,
  type PushSubscriptionRecord,
  type UserRole,
} from '@krikbuzz/shared';
import { HttpError } from '../errors.js';
import type {
  AppendBallInput,
  AuthResult,
  CreatePredictionInput,
  DataStore,
  MatchUpdatePatch,
  SeedMatchInput,
} from './store.js';

interface StoredUser extends PublicUser {
  passwordHash: string;
}

interface StoredMatch {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  status: MatchSummary['status'];
  oversPerInnings: number;
  currentCycle: number;
  currentInnings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  targetRuns: number | null;
  lastSeq: number;
}

/**
 * In-memory DataStore used by automated unit/contract tests so tests run
 * hermetically without requiring live Supabase credentials or polluting live DB.
 */
export class MemoryStore implements DataStore {
  public readonly kind = 'memory' as const;
  private readonly usersByEmail = new Map<string, StoredUser>();
  private readonly usersById = new Map<string, StoredUser>();
  private readonly matches = new Map<string, StoredMatch>();
  private readonly ballsByMatch = new Map<string, BallEvent[]>();
  private readonly predictionsByMatch = new Map<string, PredictionRecord[]>();
  private readonly chatByMatch = new Map<string, ChatMessage[]>();
  private readonly summariesByMatch = new Map<string, InningsSummaryRecord[]>();
  private readonly pushSubs = new Map<string, PushSubscriptionRecord>();
  private readonly jwtSecret = crypto.randomBytes(32).toString('hex');

  private hashPassword(password: string): string {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${derived}`;
  }

  private verifyPassword(password: string, stored: string): boolean {
    const [salt, expectedHex] = stored.split(':');
    if (!salt || !expectedHex) return false;
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  }

  private signToken(user: PublicUser): string {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({
        sub: user.id,
        email: user.email,
        role: user.role,
        exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24,
      })
    ).toString('base64url');
    const sig = crypto.createHmac('sha256', this.jwtSecret).update(`${header}.${payload}`).digest('base64url');
    return `${header}.${payload}.${sig}`;
  }

  async signup(input: { email: string; password: string; name: string }): Promise<AuthResult> {
    const normalized = input.email.toLowerCase();
    if (this.usersByEmail.has(normalized)) {
      throw new HttpError(409, 'Email is already registered');
    }

    // Security: public signup ALWAYS forces role='fan' regardless of caller payload.
    const user: StoredUser = {
      id: crypto.randomUUID(),
      email: normalized,
      name: input.name,
      role: 'fan',
      passwordHash: this.hashPassword(input.password),
    };
    this.usersByEmail.set(normalized, user);
    this.usersById.set(user.id, user);

    const publicUser: PublicUser = { id: user.id, email: user.email, name: user.name, role: user.role };
    return { token: this.signToken(publicUser), user: publicUser };
  }

  async login(input: { email: string; password: string }): Promise<AuthResult> {
    const user = this.usersByEmail.get(input.email.toLowerCase());
    if (!user || !this.verifyPassword(input.password, user.passwordHash)) {
      throw new HttpError(401, 'Invalid email or password');
    }

    const publicUser: PublicUser = { id: user.id, email: user.email, name: user.name, role: user.role };
    return { token: this.signToken(publicUser), user: publicUser };
  }

  async verifyToken(token: string): Promise<PublicUser> {
    const parts = token.split('.');
    if (parts.length !== 3) throw new HttpError(401, 'Invalid bearer token');
    const [header, payload, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', this.jwtSecret)
      .update(`${header}.${payload}`)
      .digest('base64url');

    if (sig.length !== expectedSig.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) {
      throw new HttpError(401, 'Invalid bearer token');
    }

    let decoded: { sub?: string; exp?: number };
    try {
      decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      throw new HttpError(401, 'Malformed bearer token');
    }

    if (!decoded.sub || !decoded.exp || decoded.exp * 1000 < Date.now()) {
      throw new HttpError(401, 'Token expired');
    }

    const user = this.usersById.get(decoded.sub);
    if (!user) throw new HttpError(401, 'User no longer exists');

    return { id: user.id, email: user.email, name: user.name, role: user.role };
  }

  async ensureSeedUser(input: { email: string; password: string; name: string; role: UserRole }): Promise<PublicUser> {
    const normalized = input.email.toLowerCase();
    const existing = this.usersByEmail.get(normalized);
    if (existing) {
      existing.role = input.role;
      existing.name = input.name;
      return { id: existing.id, email: existing.email, name: existing.name, role: existing.role };
    }

    const user: StoredUser = {
      id: crypto.randomUUID(),
      email: normalized,
      name: input.name,
      role: input.role,
      passwordHash: this.hashPassword(input.password),
    };
    this.usersByEmail.set(normalized, user);
    this.usersById.set(user.id, user);
    return { id: user.id, email: user.email, name: user.name, role: user.role };
  }

  private toSummary(m: StoredMatch): MatchSummary {
    const allBalls = this.ballsByMatch.get(m.id) ?? [];
    const currentInningsBalls = allBalls.filter(
      (b) => b.cycle === m.currentCycle && b.innings === m.currentInnings
    );

    return {
      ...m,
      scoreboard: computeScoreboardFromBalls({
        matchId: m.id,
        cycle: m.currentCycle,
        innings: m.currentInnings,
        battingTeam: m.battingTeam,
        bowlingTeam: m.bowlingTeam,
        targetRuns: m.targetRuns,
        oversPerInnings: m.oversPerInnings,
        lastSeq: m.lastSeq,
        inningsBalls: currentInningsBalls,
      }),
    };
  }

  async ensureMatch(input: SeedMatchInput): Promise<MatchSummary> {
    const existing = this.matches.get(input.id);
    if (existing) return this.toSummary(existing);

    const created: StoredMatch = {
      id: input.id,
      title: input.title,
      teamA: input.teamA,
      teamB: input.teamB,
      status: 'live',
      oversPerInnings: input.oversPerInnings,
      currentCycle: 1,
      currentInnings: 1,
      battingTeam: input.teamA,
      bowlingTeam: input.teamB,
      targetRuns: null,
      lastSeq: 0,
    };
    this.matches.set(input.id, created);
    this.ballsByMatch.set(input.id, []);
    return this.toSummary(created);
  }

  async getMatches(): Promise<MatchSummary[]> {
    return Array.from(this.matches.values()).map((m) => this.toSummary(m));
  }

  async getMatch(matchId: string): Promise<MatchSummary | null> {
    const match = this.matches.get(matchId);
    return match ? this.toSummary(match) : null;
  }

  async getBallsAfter(matchId: string, sinceSeq: number): Promise<BallEvent[]> {
    if (!this.matches.has(matchId)) {
      throw new HttpError(404, `Match '${matchId}' not found`);
    }
    const balls = this.ballsByMatch.get(matchId) ?? [];
    return balls.filter((b) => b.seq > sinceSeq);
  }

  async getCurrentInningsBalls(matchId: string): Promise<BallEvent[]> {
    const match = this.matches.get(matchId);
    if (!match) throw new HttpError(404, `Match '${matchId}' not found`);
    const balls = this.ballsByMatch.get(matchId) ?? [];
    return balls.filter((b) => b.cycle === match.currentCycle && b.innings === match.currentInnings);
  }

  async getCycleBalls(matchId: string, cycle?: number): Promise<BallEvent[]> {
    const match = this.matches.get(matchId);
    if (!match) throw new HttpError(404, `Match '${matchId}' not found`);
    const targetCycle = cycle ?? match.currentCycle;
    const balls = this.ballsByMatch.get(matchId) ?? [];
    return balls.filter((b) => b.cycle === targetCycle);
  }

  async appendBall(input: AppendBallInput): Promise<BallEvent> {
    const match = this.matches.get(input.matchId);
    if (!match) throw new HttpError(404, `Match '${input.matchId}' not found`);

    match.lastSeq += 1;
    const ball: BallEvent = {
      id: crypto.randomUUID(),
      ...input,
      seq: match.lastSeq,
      createdAt: new Date().toISOString(),
    };
    const list = this.ballsByMatch.get(input.matchId) ?? [];
    list.push(ball);
    this.ballsByMatch.set(input.matchId, list);
    return ball;
  }

  async updateBallCommentary(matchId: string, seq: number, commentary: string): Promise<void> {
    const list = this.ballsByMatch.get(matchId);
    if (!list) return;
    const found = list.find((b) => b.seq === seq);
    if (found) found.commentary = commentary;
  }

  async updateMatch(matchId: string, patch: MatchUpdatePatch): Promise<MatchSummary> {
    const match = this.matches.get(matchId);
    if (!match) throw new HttpError(404, `Match '${matchId}' not found`);

    if (patch.status !== undefined) match.status = patch.status;
    if (patch.currentCycle !== undefined) match.currentCycle = patch.currentCycle;
    if (patch.currentInnings !== undefined) match.currentInnings = patch.currentInnings;
    if (patch.battingTeam !== undefined) match.battingTeam = patch.battingTeam;
    if (patch.bowlingTeam !== undefined) match.bowlingTeam = patch.bowlingTeam;
    if (patch.targetRuns !== undefined) match.targetRuns = patch.targetRuns;

    return this.toSummary(match);
  }

  async createPrediction(input: CreatePredictionInput): Promise<PredictionRecord> {
    const match = await this.getMatch(input.matchId);
    if (!match) throw new HttpError(404, `Match '${input.matchId}' not found`);

    const inningsBalls =
      input.innings === match.currentInnings ? await this.getCurrentInningsBalls(input.matchId) : [];
    const lockReason = getPredictionLockReason(match, inningsBalls, input.innings, input.over);
    if (lockReason) {
      throw new HttpError(409, lockReason);
    }

    const list = this.predictionsByMatch.get(input.matchId) ?? [];
    const duplicate = list.find(
      (p) =>
        p.cycle === match.currentCycle &&
        p.userId === input.userId &&
        p.innings === input.innings &&
        p.over === input.over
    );
    if (duplicate) {
      throw new HttpError(409, 'Prediction already submitted for this over');
    }

    const record: PredictionRecord = {
      id: crypto.randomUUID(),
      matchId: input.matchId,
      cycle: match.currentCycle,
      userId: input.userId,
      innings: input.innings,
      over: input.over,
      bucket: input.bucket,
      actualRuns: null,
      points: null,
      scored: false,
      createdAt: new Date().toISOString(),
    };
    list.push(record);
    this.predictionsByMatch.set(input.matchId, list);
    return record;
  }

  async getUserPredictions(matchId: string, userId: string): Promise<PredictionRecord[]> {
    const match = await this.getMatch(matchId);
    if (!match) throw new HttpError(404, `Match '${matchId}' not found`);
    const list = this.predictionsByMatch.get(matchId) ?? [];
    return list.filter((p) => p.cycle === match.currentCycle && p.userId === userId);
  }

  async scoreOverPredictions(input: {
    matchId: string;
    cycle: number;
    innings: 1 | 2;
    over: number;
    actualRuns: number;
  }): Promise<number> {
    const list = this.predictionsByMatch.get(input.matchId) ?? [];
    let count = 0;

    for (const pred of list) {
      if (
        !pred.scored &&
        pred.cycle === input.cycle &&
        pred.innings === input.innings &&
        pred.over === input.over
      ) {
        pred.actualRuns = input.actualRuns;
        pred.points = scorePredictionBucket(pred.bucket, input.actualRuns);
        pred.scored = true;
        count += 1;
      }
    }
    return count;
  }

  async getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
    const match = this.matches.get(matchId);
    if (!match) {
      throw new HttpError(404, `Match '${matchId}' not found`);
    }
    const list = (this.predictionsByMatch.get(matchId) ?? []).filter((p) => p.cycle === match.currentCycle);
    const rows = list.map((p) => ({
      userId: p.userId,
      name: this.usersById.get(p.userId)?.name || 'Fan',
      points: p.points,
      scored: p.scored,
    }));
    return rankLeaderboardRows(rows);
  }

  async createChatMessage(input: {
    matchId: string;
    userId: string;
    userName: string;
    text: string;
  }): Promise<ChatMessage> {
    if (!this.matches.has(input.matchId)) {
      throw new HttpError(404, `Match '${input.matchId}' not found`);
    }
    const msg: ChatMessage = {
      id: crypto.randomUUID(),
      matchId: input.matchId,
      userId: input.userId,
      userName: input.userName,
      text: input.text,
      createdAt: new Date().toISOString(),
    };
    const list = this.chatByMatch.get(input.matchId) ?? [];
    list.push(msg);
    this.chatByMatch.set(input.matchId, list);
    return msg;
  }

  async getChatMessages(matchId: string, limit = 50): Promise<ChatMessage[]> {
    if (!this.matches.has(matchId)) {
      throw new HttpError(404, `Match '${matchId}' not found`);
    }
    const list = this.chatByMatch.get(matchId) ?? [];
    return list.slice(-limit);
  }

  async saveInningsSummary(input: {
    matchId: string;
    cycle: number;
    innings: 1 | 2;
    summary: string;
    highlights: string[];
  }): Promise<InningsSummaryRecord> {
    const list = this.summariesByMatch.get(input.matchId) ?? [];
    const existing = list.find((s) => s.cycle === input.cycle && s.innings === input.innings);
    if (existing) {
      existing.summary = input.summary;
      existing.highlights = input.highlights;
      return existing;
    }

    const record: InningsSummaryRecord = {
      id: crypto.randomUUID(),
      matchId: input.matchId,
      cycle: input.cycle,
      innings: input.innings,
      summary: input.summary,
      highlights: input.highlights,
      createdAt: new Date().toISOString(),
    };
    list.push(record);
    this.summariesByMatch.set(input.matchId, list);
    return record;
  }

  async getInningsSummaries(matchId: string, cycle?: number): Promise<InningsSummaryRecord[]> {
    const match = this.matches.get(matchId);
    if (!match) throw new HttpError(404, `Match '${matchId}' not found`);
    const targetCycle = cycle ?? match.currentCycle;
    const list = this.summariesByMatch.get(matchId) ?? [];
    return list.filter((s) => s.cycle === targetCycle).sort((a, b) => a.innings - b.innings);
  }

  async pruneOldCycles(matchId: string, minCycleToKeep: number): Promise<void> {
    if (minCycleToKeep <= 1) return;
    const balls = this.ballsByMatch.get(matchId);
    if (balls) {
      this.ballsByMatch.set(matchId, balls.filter((b) => b.cycle >= minCycleToKeep));
    }
    const preds = this.predictionsByMatch.get(matchId);
    if (preds) {
      this.predictionsByMatch.set(matchId, preds.filter((p) => p.cycle >= minCycleToKeep));
    }
    const sums = this.summariesByMatch.get(matchId);
    if (sums) {
      this.summariesByMatch.set(matchId, sums.filter((s) => s.cycle >= minCycleToKeep));
    }
  }

  async savePushSubscription(input: PushSubscriptionRecord): Promise<void> {
    if (!this.matches.has(input.matchId)) {
      throw new HttpError(404, `Match '${input.matchId}' not found`);
    }
    this.pushSubs.set(input.endpoint, input);
  }

  async deletePushSubscription(endpoint: string): Promise<void> {
    this.pushSubs.delete(endpoint);
  }

  async getPushSubscriptions(matchId: string): Promise<PushSubscriptionRecord[]> {
    return Array.from(this.pushSubs.values()).filter((s) => s.matchId === matchId);
  }
}
