import type {
  BallEvent,
  ChatMessage,
  ExtraType,
  InningsSummaryRecord,
  LeaderboardEntry,
  MatchStatus,
  MatchSummary,
  PredictionBucket,
  PredictionRecord,
  PublicUser,
  PushSubscriptionRecord,
  UserRole,
} from '@krikbuzz/shared';

export interface AuthResult {
  token: string;
  user: PublicUser;
}

export interface AppendBallInput {
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  over: number;
  ballInOver: number;
  oversDisplay: string;
  runs: number;
  batsmanRuns: number;
  extras: number;
  extraType: ExtraType | null;
  isLegal: boolean;
  isWicket: boolean;
  wicketType: string | null;
  batter: string;
  nonStriker: string;
  bowler: string;
  totalRuns: number;
  wickets: number;
  commentary: string;
}

export interface MatchUpdatePatch {
  status?: MatchStatus;
  currentCycle?: number;
  currentInnings?: 1 | 2;
  battingTeam?: string;
  bowlingTeam?: string;
  targetRuns?: number | null;
}

export interface SeedMatchInput {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  oversPerInnings: number;
}

export interface CreatePredictionInput {
  matchId: string;
  userId: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
}

export interface DataStore {
  readonly kind: 'supabase' | 'memory';
  signup(input: { email: string; password: string; name: string }): Promise<AuthResult>;
  login(input: { email: string; password: string }): Promise<AuthResult>;
  verifyToken(token: string): Promise<PublicUser>;
  ensureSeedUser(input: { email: string; password: string; name: string; role: UserRole }): Promise<PublicUser>;

  ensureMatch(input: SeedMatchInput): Promise<MatchSummary>;
  getMatches(): Promise<MatchSummary[]>;
  getMatch(matchId: string): Promise<MatchSummary | null>;
  getBallsAfter(matchId: string, sinceSeq: number): Promise<BallEvent[]>;
  getCurrentInningsBalls(matchId: string): Promise<BallEvent[]>;
  getCycleBalls(matchId: string, cycle?: number): Promise<BallEvent[]>;
  appendBall(input: AppendBallInput): Promise<BallEvent>;
  updateBallCommentary(matchId: string, seq: number, commentary: string): Promise<void>;
  updateMatch(matchId: string, patch: MatchUpdatePatch): Promise<MatchSummary>;

  createPrediction(input: CreatePredictionInput): Promise<PredictionRecord>;
  getUserPredictions(matchId: string, userId: string): Promise<PredictionRecord[]>;
  scoreOverPredictions(input: {
    matchId: string;
    cycle: number;
    innings: 1 | 2;
    over: number;
    actualRuns: number;
  }): Promise<number>;
  getLeaderboard(matchId: string): Promise<LeaderboardEntry[]>;

  createChatMessage(input: {
    matchId: string;
    userId: string;
    userName: string;
    text: string;
  }): Promise<ChatMessage>;
  getChatMessages(matchId: string, limit?: number): Promise<ChatMessage[]>;

  saveInningsSummary(input: {
    matchId: string;
    cycle: number;
    innings: 1 | 2;
    summary: string;
    highlights: string[];
  }): Promise<InningsSummaryRecord>;
  getInningsSummaries(matchId: string, cycle?: number): Promise<InningsSummaryRecord[]>;

  savePushSubscription(input: PushSubscriptionRecord): Promise<void>;
  deletePushSubscription(endpoint: string): Promise<void>;
  getPushSubscriptions(matchId: string): Promise<PushSubscriptionRecord[]>;

  pruneOldCycles?(matchId: string, minCycleToKeep: number): Promise<void>;
}
