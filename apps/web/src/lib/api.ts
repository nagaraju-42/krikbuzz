import type {
  BallEvent,
  ChatMessage,
  ExtraType,
  InningsSummaryRecord,
  LeaderboardEntry,
  MatchSummary,
  PredictionBucket,
  PredictionRecord,
  PublicUser,
} from '@krikbuzz/shared';

export interface GroundedStatsResponse {
  matchId: string;
  title: string;
  status: MatchSummary['status'];
  cycle: number;
  currentInnings: 1 | 2;
  targetRuns: number | null;
  totalDeliveriesStored: number;
  innings: Array<{
    innings: 1 | 2;
    battingTeam: string;
    bowlingTeam: string;
    totalRuns: number;
    wickets: number;
    legalBalls: number;
    overs: string;
    runRate: number;
    fours: number;
    sixes: number;
    extras: { total: number; wides: number; noballs: number; byes: number; legbyes: number };
    batters: Array<{
      name: string;
      runs: number;
      ballsFaced: number;
      fours: number;
      sixes: number;
      strikeRate: number;
      out: boolean;
      dismissal: string | null;
    }>;
    bowlers: Array<{
      name: string;
      overs: string;
      runsConceded: number;
      wickets: number;
      economy: number;
      wides: number;
      noballs: number;
    }>;
    fallOfWickets: Array<{
      wicketNumber: number;
      score: number;
      overs: string;
      batter: string;
      bowler: string;
      wicketType: string;
    }>;
  }>;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
  }
}

export interface AuthSession {
  token: string;
  user: PublicUser;
}

const SESSION_KEY = 'krikbuzz:session';

export function loadSavedSession(): AuthSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as AuthSession) : null;
  } catch {
    return null;
  }
}

export function saveSession(session: AuthSession | null): void {
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    // Ignore storage quota errors in restricted privacy modes
  }
}

async function apiFetch<T>(path: string, opts?: RequestInit & { token?: string | null }): Promise<T> {
  const headers = new Headers(opts?.headers);
  if (opts?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (opts?.token) {
    headers.set('Authorization', `Bearer ${opts.token}`);
  }

  const res = await fetch(path, { ...opts, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, (data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  signup: (payload: { email: string; password: string; name: string }) =>
    apiFetch<AuthSession>('/api/auth/signup', { method: 'POST', body: JSON.stringify(payload) }),

  login: (payload: { email: string; password: string }) =>
    apiFetch<AuthSession>('/api/auth/login', { method: 'POST', body: JSON.stringify(payload) }),

  getMatches: () => apiFetch<{ matches: MatchSummary[] }>('/api/matches'),

  getBalls: (matchId: string, since = 0) =>
    apiFetch<{ balls: BallEvent[] }>(`/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`),

  getStats: (matchId: string) =>
    apiFetch<{ stats: GroundedStatsResponse }>(`/api/matches/${encodeURIComponent(matchId)}/stats`),

  getSummaries: (matchId: string) =>
    apiFetch<{ summaries: InningsSummaryRecord[] }>(`/api/matches/${encodeURIComponent(matchId)}/summary`),

  getLeaderboard: (matchId: string) =>
    apiFetch<{ leaderboard: LeaderboardEntry[] }>(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`),

  getMyPredictions: (matchId: string, token: string) =>
    apiFetch<{ predictions: PredictionRecord[] }>(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
      token,
    }),

  submitPrediction: (
    matchId: string,
    token: string,
    payload: { innings: 1 | 2; over: number; bucket: PredictionBucket }
  ) =>
    apiFetch<{ prediction: PredictionRecord }>(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
      method: 'POST',
      token,
      body: JSON.stringify(payload),
    }),

  getChat: (matchId: string) =>
    apiFetch<{ messages: ChatMessage[] }>(`/api/matches/${encodeURIComponent(matchId)}/chat`),

  sendChat: (matchId: string, token: string, text: string) =>
    apiFetch<{ message: ChatMessage }>(`/api/matches/${encodeURIComponent(matchId)}/chat`, {
      method: 'POST',
      token,
      body: JSON.stringify({ text }),
    }),

  askMatch: (matchId: string, question: string) =>
    apiFetch<{ answer: string }>(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
      method: 'POST',
      body: JSON.stringify({ question }),
    }),

  simulate: (
    matchId: string,
    token: string,
    payload: {
      action?: 'step' | 'pause' | 'resume' | 'reset';
      runs?: number;
      extraType?: ExtraType | null;
      isWicket?: boolean;
      wicketType?: string | null;
    }
  ) =>
    apiFetch<Record<string, unknown>>(`/api/matches/${encodeURIComponent(matchId)}/simulate`, {
      method: 'POST',
      token,
      body: JSON.stringify(payload),
    }),

  getPushPublicKey: (matchId: string) =>
    apiFetch<{ enabled: boolean; publicKey: string | null }>(
      `/api/matches/${encodeURIComponent(matchId)}/push/public-key`
    ),

  subscribePush: (
    matchId: string,
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    token?: string
  ) =>
    apiFetch<{ subscription: Record<string, unknown> }>(
      `/api/matches/${encodeURIComponent(matchId)}/push/subscribe`,
      {
        method: 'POST',
        token,
        body: JSON.stringify(subscription),
      }
    ),

  unsubscribePush: (matchId: string, endpoint: string) =>
    apiFetch<{ ok: boolean }>(`/api/matches/${encodeURIComponent(matchId)}/push/subscribe`, {
      method: 'DELETE',
      body: JSON.stringify({ endpoint }),
    }),
};
