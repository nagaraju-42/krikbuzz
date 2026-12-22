import { describe, expect, it } from 'vitest';
import type { BallEvent, MatchSummary } from '@krikbuzz/shared';
import { buildGroundedMatchFacts } from '../src/ai/matchStats.js';

function makeMatch(): MatchSummary {
  return {
    id: 'demo',
    title: 'Mumbai Strikers vs Bengaluru Royals — Live T20',
    teamA: 'Mumbai Strikers',
    teamB: 'Bengaluru Royals',
    status: 'live',
    oversPerInnings: 20,
    currentCycle: 1,
    currentInnings: 1,
    battingTeam: 'Mumbai Strikers',
    bowlingTeam: 'Bengaluru Royals',
    targetRuns: null,
    lastSeq: 5,
    scoreboard: {
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      battingTeam: 'Mumbai Strikers',
      bowlingTeam: 'Bengaluru Royals',
      runs: 14,
      wickets: 2,
      legalBalls: 3,
      overs: '0.3',
      runRate: 28,
      targetRuns: null,
      currentOver: 1,
      nextPredictableOver: 2,
      lastSeq: 5,
    },
  };
}

function ball(over: Partial<BallEvent>): BallEvent {
  return {
    id: 'id',
    matchId: 'demo',
    cycle: 1,
    seq: 1,
    innings: 1,
    over: 1,
    ballInOver: 1,
    oversDisplay: '0.1',
    runs: 0,
    batsmanRuns: 0,
    extras: 0,
    extraType: null,
    isLegal: true,
    isWicket: false,
    wicketType: null,
    batter: 'R. Sharma',
    nonStriker: 'I. Kishan',
    bowler: 'M. Siraj',
    totalRuns: 0,
    wickets: 0,
    commentary: '',
    createdAt: '2026-12-22T00:00:00.000Z',
    ...over,
  };
}

describe('buildGroundedMatchFacts cricket stats accuracy', () => {
  it('excludes wides from balls faced, excludes byes from bowler runs, and excludes run-outs from bowler wickets', () => {
    const balls: BallEvent[] = [
      ball({ seq: 1, oversDisplay: '0.1', runs: 6, batsmanRuns: 6, batter: 'R. Sharma', bowler: 'M. Siraj' }),
      ball({ seq: 2, oversDisplay: '0.1', runs: 1, batsmanRuns: 0, extras: 1, extraType: 'wide', isLegal: false, batter: 'R. Sharma', bowler: 'M. Siraj' }),
      ball({ seq: 3, oversDisplay: '0.1', runs: 5, batsmanRuns: 4, extras: 1, extraType: 'noball', isLegal: false, batter: 'R. Sharma', bowler: 'M. Siraj' }),
      ball({ seq: 4, oversDisplay: '0.2', runs: 2, batsmanRuns: 0, extras: 2, extraType: 'bye', isLegal: true, batter: 'I. Kishan', bowler: 'M. Siraj' }),
      ball({ seq: 5, oversDisplay: '0.3', runs: 0, batsmanRuns: 0, isLegal: true, isWicket: true, wicketType: 'run out', batter: 'I. Kishan', bowler: 'M. Siraj' }),
    ];

    const facts = buildGroundedMatchFacts(makeMatch(), balls);
    const inn1 = facts.innings[0];

    expect(inn1.totalRuns).toBe(14);
    expect(inn1.overs).toBe('0.3');
    expect(inn1.wickets).toBe(1);
    expect(inn1.sixes).toBe(1);
    expect(inn1.fours).toBe(1);
    expect(inn1.extras).toEqual({ total: 4, wides: 1, noballs: 1, byes: 2, legbyes: 0 });

    const rohit = inn1.batters.find((b) => b.name === 'R. Sharma')!;
    expect(rohit.runs).toBe(10);
    // 6 (legal) + noball 4 = 2 balls faced; wide did NOT count as ball faced
    expect(rohit.ballsFaced).toBe(2);
    expect(rohit.strikeRate).toBe(500);

    const siraj = inn1.bowlers.find((b) => b.name === 'M. Siraj')!;
    // 6 + 1 wide + (4+1 nb) = 12 runs conceded; 2 byes excluded; run out excluded from bowler wickets
    expect(siraj.runsConceded).toBe(12);
    expect(siraj.wickets).toBe(0);
    expect(siraj.legalBalls).toBe(3);

    expect(facts.overallTopScorer?.name).toBe('R. Sharma');
  });
});
