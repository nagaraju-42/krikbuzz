import { describe, expect, it } from 'vitest';
import {
  calculateRunRate,
  computeScoreboardFromBalls,
  formatOvers,
  isLegalDelivery,
  runsToBucket,
  scorePredictionBucket,
  type BallEvent,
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
});
