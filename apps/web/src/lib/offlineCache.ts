import type {
  BallEvent,
  InningsSummaryRecord,
  LeaderboardEntry,
  MatchSummary,
  ScoreboardSnapshot,
} from '@krikbuzz/shared';
import type { GroundedStatsResponse } from './api';

export interface OfflineMatchSnapshot {
  match: MatchSummary | null;
  scoreboard: ScoreboardSnapshot | null;
  balls: BallEvent[];
  stats: GroundedStatsResponse | null;
  leaderboard: LeaderboardEntry[];
  summaries: InningsSummaryRecord[];
  lastSeq: number;
  savedAt: string;
}

const keyFor = (matchId: string) => `krikbuzz:offline:${matchId}`;

export function loadOfflineSnapshot(matchId: string): OfflineMatchSnapshot | null {
  try {
    const raw = localStorage.getItem(keyFor(matchId));
    return raw ? (JSON.parse(raw) as OfflineMatchSnapshot) : null;
  } catch {
    return null;
  }
}

export function saveOfflineSnapshot(matchId: string, snapshot: OfflineMatchSnapshot): void {
  try {
    const trimmed: OfflineMatchSnapshot = {
      ...snapshot,
      balls: snapshot.balls.slice(-150),
    };
    localStorage.setItem(keyFor(matchId), JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors in restricted browsing modes
  }
}
