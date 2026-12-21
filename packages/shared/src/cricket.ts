import type {
  BallEvent,
  ExtraType,
  LeaderboardEntry,
  MatchSummary,
  PredictionBucket,
  ScoreboardSnapshot,
} from './types.js';

/**
 * Only legal deliveries advance the over counter (wides and no-balls do not).
 * Byes and leg-byes are still legal deliveries, even though batsmanRuns is 0.
 */
export function isLegalDelivery(extraType: ExtraType | null): boolean {
  return extraType !== 'wide' && extraType !== 'noball';
}

/**
 * Formats total legal balls (e.g. 14) into standard cricket overs notation ("2.2").
 */
export function formatOvers(legalBalls: number): string {
  const completedOvers = Math.floor(legalBalls / 6);
  const ballsInOver = legalBalls % 6;
  return `${completedOvers}.${ballsInOver}`;
}

/**
 * Run rate = runs / (legalBalls / 6), rounded to 2 decimal places.
 */
export function calculateRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

/**
 * Given legal balls bowled so far in an innings:
 * - Before ball 1 (legalBalls = 0), currentOver = 1 and nextPredictableOver = 1.
 * - Once ball 1 of over 1 is bowled (legalBalls >= 1), over 1 is locked and nextPredictableOver = 2.
 * - If oversPerInnings is complete, nextPredictableOver becomes null.
 */
export function getOverCursor(
  legalBalls: number,
  oversPerInnings: number
): { currentOver: number; nextPredictableOver: number | null; overStarted: boolean } {
  const completedOvers = Math.floor(legalBalls / 6);
  const ballsIntoCurrentOver = legalBalls % 6;

  if (completedOvers >= oversPerInnings) {
    return {
      currentOver: oversPerInnings,
      nextPredictableOver: null,
      overStarted: true,
    };
  }

  const currentOver = completedOvers + 1;
  // Once any ball (even an illegal wide/no-ball) has been bowled in currentOver,
  // we track overStarted separately on the server; based purely on legalBalls,
  // ballsIntoCurrentOver > 0 means currentOver already started.
  const overStarted = ballsIntoCurrentOver > 0;
  const next = overStarted ? currentOver + 1 : currentOver;

  return {
    currentOver,
    nextPredictableOver: next <= oversPerInnings ? next : null,
    overStarted,
  };
}

/**
 * Computes a complete ScoreboardSnapshot directly from the current innings' balls.
 * Keeping this pure lets both the server and offline PWA derive identical scoreboards.
 */
export function computeScoreboardFromBalls(params: {
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  targetRuns: number | null;
  oversPerInnings: number;
  lastSeq: number;
  inningsBalls: BallEvent[];
}): ScoreboardSnapshot {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let currentOverHasAnyDelivery = false;

  const completedOversCount = () => Math.floor(legalBalls / 6);

  for (const ball of params.inningsBalls) {
    runs += ball.runs;
    if (ball.isWicket) wickets += 1;
    if (ball.isLegal) legalBalls += 1;
  }

  const activeOverNumber = completedOversCount() + 1;
  currentOverHasAnyDelivery = params.inningsBalls.some((b) => b.over === activeOverNumber);

  const cursor = getOverCursor(legalBalls, params.oversPerInnings);
  // If an over began with a wide/no-ball before the first legal ball, it is already locked!
  const lockedCurrentOver = cursor.overStarted || currentOverHasAnyDelivery;
  const nextPredictableOver =
    completedOversCount() >= params.oversPerInnings
      ? null
      : lockedCurrentOver
        ? cursor.currentOver + 1 <= params.oversPerInnings
          ? cursor.currentOver + 1
          : null
        : cursor.currentOver;

  return {
    matchId: params.matchId,
    cycle: params.cycle,
    innings: params.innings,
    battingTeam: params.battingTeam,
    bowlingTeam: params.bowlingTeam,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: calculateRunRate(runs, legalBalls),
    targetRuns: params.targetRuns,
    currentOver: cursor.currentOver,
    nextPredictableOver,
    lastSeq: params.lastSeq,
  };
}

export function runsToBucket(runsInOver: number): PredictionBucket {
  if (runsInOver <= 5) return '0-5';
  if (runsInOver <= 10) return '6-10';
  return '11+';
}

/**
 * Scoring per M4 contract: 10 points for exact bucket, 3 points for the adjacent bucket.
 */
export function scorePredictionBucket(predicted: PredictionBucket, actualRunsInOver: number): number {
  const actual = runsToBucket(actualRunsInOver);
  if (predicted === actual) return 10;

  const order: PredictionBucket[] = ['0-5', '6-10', '11+'];
  const distance = Math.abs(order.indexOf(predicted) - order.indexOf(actual));
  return distance === 1 ? 3 : 0;
}

/**
 * Validates whether a prediction for (innings, over) can still be accepted.
 * Returns null if open, or a human-readable rejection reason if locked/invalid.
 */
export function getPredictionLockReason(
  match: MatchSummary,
  currentInningsBalls: BallEvent[],
  innings: 1 | 2,
  over: number
): string | null {
  if (over < 1 || over > match.oversPerInnings) {
    return `Over must be between 1 and ${match.oversPerInnings}`;
  }
  if (match.status === 'completed') {
    return 'Current match cycle is completed; predictions open on the next ball';
  }
  if (innings < match.currentInnings) {
    return `Innings ${innings} has already ended`;
  }
  if (match.status === 'innings_break' && innings === 1) {
    return 'Innings 1 has ended; predict for innings 2';
  }
  if (innings === match.currentInnings && currentInningsBalls.some((b) => b.over >= over)) {
    return `Over ${over} has already started and is locked`;
  }
  return null;
}

/**
 * Aggregates scored prediction rows into a deterministically ranked leaderboard.
 */
export function rankLeaderboardRows(
  rows: Array<{ userId: string; name: string; points: number | null; scored: boolean }>
): LeaderboardEntry[] {
  const byUser = new Map<
    string,
    { userId: string; name: string; totalPoints: number; predictionsCount: number; exactHits: number }
  >();

  for (const row of rows) {
    const entry = byUser.get(row.userId) ?? {
      userId: row.userId,
      name: row.name,
      totalPoints: 0,
      predictionsCount: 0,
      exactHits: 0,
    };
    entry.predictionsCount += 1;
    if (row.scored && row.points !== null) {
      entry.totalPoints += row.points;
      if (row.points === 10) entry.exactHits += 1;
    }
    byUser.set(row.userId, entry);
  }

  return Array.from(byUser.values())
    .sort(
      (a, b) =>
        b.totalPoints - a.totalPoints ||
        b.exactHits - a.exactHits ||
        a.predictionsCount - b.predictionsCount ||
        a.name.localeCompare(b.name)
    )
    .map((entry, idx) => ({
      rank: idx + 1,
      ...entry,
    }));
}
