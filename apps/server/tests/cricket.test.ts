import { describe, expect, it } from 'vitest';
import {
  calculateRunRate,
  computeScoreboardFromBalls,
  formatOvers,
  getPredictionLockReason,
  isLegalDelivery,
  rankLeaderboardRows,
  runsToBucket,
  scorePredictionBucket,
  type BallEvent,
  type MatchSummary,
} from '@krikbuzz/shared';

function makeBall(partial: Partial<BallEvent>): BallEvent {
  return {
    id: 'b',
    matchId: 'demo',
    cycle: 1,
    seq: 1,
    innings: 1,
    over: 1,
    ballInOver: 1,
    oversDisplay: '0.1',
    runs: 1,
    batsmanRuns: 1,
    extras: 0,
    extraType: null,
    isLegal: true,
    isWicket: false,
    wicketType: null,
    batter: 'Batter A',
    nonStriker: 'Batter B',
    bowler: 'Bowler C',
    totalRuns: 1,
    wickets: 0,
    commentary: '',
    createdAt: new Date().toISOString(),
    ...partial,
  };
}

describe('cricket math & scoring rules', () => {
  it('treats wides and no-balls as illegal deliveries while byes/legbyes are legal', () => {
    expect(isLegalDelivery(null)).toBe(true);
    expect(isLegalDelivery('bye')).toBe(true);
    expect(isLegalDelivery('legbye')).toBe(true);
    expect(isLegalDelivery('wide')).toBe(false);
    expect(isLegalDelivery('noball')).toBe(false);
  });

  it('formats overs and run rate accurately across over boundaries', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(5)).toBe('0.5');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(14)).toBe('2.2');
    expect(calculateRunRate(18, 12)).toBe(9);
    expect(calculateRunRate(10, 0)).toBe(0);
  });

  it('locks over prediction even if the over starts with a wide delivery', () => {
    const balls = [
      makeBall({ seq: 1, over: 1, isLegal: false, extraType: 'wide', runs: 1, batsmanRuns: 0, extras: 1 }),
    ];

    const sb = computeScoreboardFromBalls({
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      battingTeam: 'Mumbai Strikers',
      bowlingTeam: 'Bengaluru Royals',
      targetRuns: null,
      oversPerInnings: 20,
      lastSeq: 1,
      inningsBalls: balls,
    });

    expect(sb.runs).toBe(1);
    expect(sb.legalBalls).toBe(0);
    expect(sb.overs).toBe('0.0');
    expect(sb.currentOver).toBe(1);
    expect(sb.nextPredictableOver).toBe(2);
  });

  it('scores over buckets with 10 exact, 3 adjacent, 0 distant', () => {
    expect(runsToBucket(0)).toBe('0-5');
    expect(runsToBucket(5)).toBe('0-5');
    expect(runsToBucket(6)).toBe('6-10');
    expect(runsToBucket(10)).toBe('6-10');
    expect(runsToBucket(11)).toBe('11+');

    expect(scorePredictionBucket('0-5', 4)).toBe(10);
    expect(scorePredictionBucket('6-10', 4)).toBe(3);
    expect(scorePredictionBucket('11+', 4)).toBe(0);
    expect(scorePredictionBucket('0-5', 8)).toBe(3);
    expect(scorePredictionBucket('11+', 8)).toBe(3);
  });

  it('validates prediction locking edge states and ranks leaderboard tie-breakers deterministically', () => {
    const match: MatchSummary = {
      id: 'demo',
      title: 'Demo',
      teamA: 'Mumbai Strikers',
      teamB: 'Bengaluru Royals',
      status: 'innings_break',
      oversPerInnings: 20,
      currentCycle: 1,
      currentInnings: 1,
      battingTeam: 'Mumbai Strikers',
      bowlingTeam: 'Bengaluru Royals',
      targetRuns: 150,
      lastSeq: 120,
      scoreboard: {
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        battingTeam: 'Mumbai Strikers',
        bowlingTeam: 'Bengaluru Royals',
        runs: 149,
        wickets: 5,
        legalBalls: 120,
        overs: '20.0',
        runRate: 7.45,
        targetRuns: 150,
        currentOver: 20,
        nextPredictableOver: null,
        lastSeq: 120,
      },
    };

    expect(getPredictionLockReason(match, [], 1, 0)).toMatch(/between 1 and 20/);
    expect(getPredictionLockReason(match, [], 1, 21)).toMatch(/between 1 and 20/);
    expect(getPredictionLockReason(match, [], 1, 5)).toMatch(/Innings 1 has ended/);
    expect(getPredictionLockReason({ ...match, status: 'live', currentInnings: 2 }, [], 1, 5)).toMatch(
      /Innings 1 has already ended/
    );
    expect(getPredictionLockReason({ ...match, status: 'completed' }, [], 2, 1)).toMatch(/completed/);
    expect(getPredictionLockReason({ ...match, status: 'live', currentInnings: 2 }, [makeBall({ over: 3 })], 2, 3)).toMatch(/locked/);
    expect(getPredictionLockReason({ ...match, status: 'live', currentInnings: 2 }, [makeBall({ over: 3 })], 2, 4)).toBeNull();

    const ranked = rankLeaderboardRows([
      { userId: 'u1', name: 'Zara', points: 10, scored: true },
      { userId: 'u1', name: 'Zara', points: 3, scored: true },
      { userId: 'u2', name: 'Asha', points: 10, scored: true },
      { userId: 'u2', name: 'Asha', points: 3, scored: true },
      { userId: 'u3', name: 'Bikram', points: 10, scored: true },
      { userId: 'u3', name: 'Bikram', points: 0, scored: true },
      { userId: 'u3', name: 'Bikram', points: 3, scored: true },
    ]);

    // Same total (13) & exactHits (1): Asha beats Zara alphabetically; fewer predictions (2 vs 3) beats Bikram.
    expect(ranked.map((r) => `${r.rank}:${r.name}:${r.totalPoints}`)).toEqual([
      '1:Asha:13',
      '2:Zara:13',
      '3:Bikram:13',
    ]);
  });
});
