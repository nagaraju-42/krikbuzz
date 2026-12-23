import { calculateRunRate, formatOvers, type BallEvent, type MatchSummary } from '@krikbuzz/shared';

export interface BatterStat {
  name: string;
  innings: 1 | 2;
  runs: number;
  ballsFaced: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  out: boolean;
  dismissal: string | null;
}

export interface BowlerStat {
  name: string;
  innings: 1 | 2;
  legalBalls: number;
  overs: string;
  runsConceded: number;
  wickets: number;
  economy: number;
  wides: number;
  noballs: number;
}

export interface FallOfWicket {
  wicketNumber: number;
  score: number;
  overs: string;
  batter: string;
  bowler: string;
  wicketType: string;
}

export interface InningsFacts {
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
  batters: BatterStat[];
  bowlers: BowlerStat[];
  fallOfWickets: FallOfWicket[];
  topScorer: BatterStat | null;
  bestBowler: BowlerStat | null;
}

export interface GroundedMatchFacts {
  matchId: string;
  title: string;
  status: MatchSummary['status'];
  cycle: number;
  currentInnings: 1 | 2;
  targetRuns: number | null;
  totalDeliveriesStored: number;
  innings: InningsFacts[];
  overallTopScorer: BatterStat | null;
  overallBestBowler: BowlerStat | null;
  recentBalls: Array<{
    seq: number;
    innings: 1 | 2;
    overs: string;
    runs: number;
    batter: string;
    bowler: string;
    isWicket: boolean;
    extraType: string | null;
  }>;
}

function aggregateInnings(
  innings: 1 | 2,
  battingTeam: string,
  bowlingTeam: string,
  balls: BallEvent[]
): InningsFacts {
  const batterMap = new Map<string, BatterStat>();
  const bowlerMap = new Map<string, BowlerStat>();
  const fallOfWickets: FallOfWicket[] = [];

  let totalRuns = 0;
  let wickets = 0;
  let legalBalls = 0;
  let fours = 0;
  let sixes = 0;
  const extras = { total: 0, wides: 0, noballs: 0, byes: 0, legbyes: 0 };

  const getBatter = (name: string): BatterStat => {
    const existing = batterMap.get(name);
    if (existing) return existing;
    const created: BatterStat = {
      name,
      innings,
      runs: 0,
      ballsFaced: 0,
      fours: 0,
      sixes: 0,
      strikeRate: 0,
      out: false,
      dismissal: null,
    };
    batterMap.set(name, created);
    return created;
  };

  const getBowler = (name: string): BowlerStat => {
    const existing = bowlerMap.get(name);
    if (existing) return existing;
    const created: BowlerStat = {
      name,
      innings,
      legalBalls: 0,
      overs: '0.0',
      runsConceded: 0,
      wickets: 0,
      economy: 0,
      wides: 0,
      noballs: 0,
    };
    bowlerMap.set(name, created);
    return created;
  };

  for (const ball of balls) {
    totalRuns += ball.runs;
    if (ball.isLegal) legalBalls += 1;

    const batter = getBatter(ball.batter);
    getBatter(ball.nonStriker);
    const bowler = getBowler(ball.bowler);

    // Official cricket rule: wides do not count as a ball faced by the batter,
    // whereas no-balls and all legal deliveries do.
    if (ball.extraType !== 'wide') {
      batter.ballsFaced += 1;
    }

    batter.runs += ball.batsmanRuns;
    if (ball.batsmanRuns === 4) {
      batter.fours += 1;
      fours += 1;
    } else if (ball.batsmanRuns === 6) {
      batter.sixes += 1;
      sixes += 1;
    }

    extras.total += ball.extras;
    if (ball.extraType === 'wide') {
      extras.wides += ball.extras;
      bowler.wides += 1;
    } else if (ball.extraType === 'noball') {
      extras.noballs += ball.extras;
      bowler.noballs += 1;
    } else if (ball.extraType === 'bye') {
      extras.byes += ball.extras;
    } else if (ball.extraType === 'legbye') {
      extras.legbyes += ball.extras;
    }

    // Byes and leg-byes are team extras and do not count against the bowler's figures.
    const bowlerExtraCharge =
      ball.extraType === 'wide' || ball.extraType === 'noball' ? ball.extras : 0;
    bowler.runsConceded += ball.batsmanRuns + bowlerExtraCharge;
    if (ball.isLegal) bowler.legalBalls += 1;

    if (ball.isWicket) {
      wickets += 1;
      const wType = ball.wicketType || 'out';
      batter.out = true;
      batter.dismissal = wType === 'run out' ? 'run out' : `${wType} b ${ball.bowler}`;
      if (wType !== 'run out') {
        bowler.wickets += 1;
      }
      fallOfWickets.push({
        wicketNumber: wickets,
        score: totalRuns,
        overs: ball.oversDisplay,
        batter: ball.batter,
        bowler: ball.bowler,
        wicketType: wType,
      });
    }
  }

  const batters = Array.from(batterMap.values()).map((b) => ({
    ...b,
    strikeRate: b.ballsFaced > 0 ? Number(((b.runs * 100) / b.ballsFaced).toFixed(1)) : 0,
  }));

  const bowlers = Array.from(bowlerMap.values()).map((bw) => ({
    ...bw,
    overs: formatOvers(bw.legalBalls),
    economy: calculateRunRate(bw.runsConceded, bw.legalBalls),
  }));

  const topScorer =
    [...batters].sort((a, b) => b.runs - a.runs || a.ballsFaced - b.ballsFaced)[0] ?? null;

  const bestBowler =
    [...bowlers].sort(
      (a, b) =>
        b.wickets - a.wickets ||
        a.runsConceded - b.runsConceded ||
        b.legalBalls - a.legalBalls
    )[0] ?? null;

  return {
    innings,
    battingTeam,
    bowlingTeam,
    totalRuns,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: calculateRunRate(totalRuns, legalBalls),
    fours,
    sixes,
    extras,
    batters,
    bowlers,
    fallOfWickets,
    topScorer,
    bestBowler,
  };
}

/**
 * Builds verified, SQL/store-backed match facts from persisted balls.
 * Ask-the-Match feeds only this derived struct to Gemini so numbers are never guessed.
 */
export function buildGroundedMatchFacts(match: MatchSummary, cycleBalls: BallEvent[]): GroundedMatchFacts {
  const inn1Balls = cycleBalls.filter((b) => b.innings === 1);
  const inn2Balls = cycleBalls.filter((b) => b.innings === 2);

  const innings: InningsFacts[] = [];
  if (inn1Balls.length > 0 || match.currentInnings === 1) {
    innings.push(aggregateInnings(1, match.teamA, match.teamB, inn1Balls));
  }
  if (inn2Balls.length > 0 || match.currentInnings === 2) {
    innings.push(aggregateInnings(2, match.teamB, match.teamA, inn2Balls));
  }

  const allBatters = innings.flatMap((i) => i.batters);
  const allBowlers = innings.flatMap((i) => i.bowlers);

  const overallTopScorer =
    [...allBatters].sort((a, b) => b.runs - a.runs || a.ballsFaced - b.ballsFaced)[0] ?? null;
  const overallBestBowler =
    [...allBowlers].sort(
      (a, b) =>
        b.wickets - a.wickets ||
        a.runsConceded - b.runsConceded ||
        b.legalBalls - a.legalBalls
    )[0] ?? null;

  const recentBalls = cycleBalls.slice(-6).map((b) => ({
    seq: b.seq,
    innings: b.innings,
    overs: b.oversDisplay,
    runs: b.runs,
    batter: b.batter,
    bowler: b.bowler,
    isWicket: b.isWicket,
    extraType: b.extraType,
  }));

  return {
    matchId: match.id,
    title: match.title,
    status: match.status,
    cycle: match.currentCycle,
    currentInnings: match.currentInnings,
    targetRuns: match.targetRuns,
    totalDeliveriesStored: cycleBalls.length,
    innings,
    overallTopScorer,
    overallBestBowler,
    recentBalls,
  };
}
