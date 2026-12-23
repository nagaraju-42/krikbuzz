import { z } from 'zod';

export type UserRole = 'fan' | 'admin';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye';
export type PredictionBucket = '0-5' | '6-10' | '11+';
export type MatchStatus = 'upcoming' | 'live' | 'innings_break' | 'completed';

export interface BallEvent {
  id: string;
  matchId: string;
  cycle: number;
  seq: number;
  innings: 1 | 2;
  /** 1-based over number matching prediction overs (1..oversPerInnings) */
  over: number;
  /** 1-based delivery index inside the over (counts legal balls; extras keep current legal count) */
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
  createdAt: string;
}

export interface ScoreboardSnapshot {
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  targetRuns: number | null;
  currentOver: number;
  nextPredictableOver: number | null;
  lastSeq: number;
}

export interface MatchSummary {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  status: MatchStatus;
  oversPerInnings: number;
  currentCycle: number;
  currentInnings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  targetRuns: number | null;
  lastSeq: number;
  scoreboard: ScoreboardSnapshot;
}

export interface PredictionRecord {
  id: string;
  matchId: string;
  cycle: number;
  userId: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  actualRuns: number | null;
  points: number | null;
  scored: boolean;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  totalPoints: number;
  predictionsCount: number;
  exactHits: number;
}

export interface ChatMessage {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface InningsSummaryRecord {
  id: string;
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  summary: string;
  highlights: string[];
  createdAt: string;
}

export type WsOutgoingMessage =
  | {
      type: 'ball';
      seq: number;
      matchId: string;
      ball: BallEvent;
      scoreboard: ScoreboardSnapshot;
    }
  | {
      type: 'commentary';
      seq: number;
      matchId: string;
      commentary: string;
    }
  | {
      type: 'leaderboard';
      matchId: string;
      innings: 1 | 2;
      over: number;
      actualRuns: number;
      leaderboard: LeaderboardEntry[];
    }
  | {
      type: 'chat';
      matchId: string;
      message: ChatMessage;
    }
  | {
      type: 'innings_summary';
      matchId: string;
      summary: InningsSummaryRecord;
    }
  | {
      type: 'match_state';
      matchId: string;
      status: MatchStatus;
      scoreboard: ScoreboardSnapshot;
    }
  | {
      type: 'error';
      message: string;
    };

export const signupSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(6, 'Password must be at least 6 characters'),
  name: z.string().trim().min(1, 'Name is required').max(80),
});

export const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

export const predictionSchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(1),
  bucket: z.enum(['0-5', '6-10', '11+']),
});

export const chatSchema = z.object({
  text: z.string().trim().min(1, 'Message cannot be empty').max(400),
});

export const askSchema = z.object({
  question: z.string().trim().min(2, 'Question is too short').max(300),
});

export const simulateSchema = z.object({
  action: z.enum(['step', 'pause', 'resume', 'reset']).optional().default('step'),
  runs: z.number().int().min(0).max(7).optional(),
  extraType: z.enum(['wide', 'noball', 'bye', 'legbye']).nullable().optional(),
  isWicket: z.boolean().optional(),
  wicketType: z.string().max(40).nullable().optional(),
});

export interface PushSubscriptionRecord {
  matchId: string;
  userId: string | null;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export const pushSubscribeSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({
    p256dh: z.string().min(10),
    auth: z.string().min(6),
  }),
});
