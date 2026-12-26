import {
  formatOvers,
  isLegalDelivery,
  type BallEvent,
  type ExtraType,
  type MatchSummary,
  type ScoreboardSnapshot,
} from '@krikbuzz/shared';
import type { DataStore } from '../db/store.js';
import type { MatchWsHub } from '../ws/hub.js';
import { enrichBallCommentaryAsync, generateInningsSummaryAsync } from '../ai/commentary.js';
import { NoopLlmProvider, type LlmProvider } from '../ai/geminiClient.js';
import type { WicketPushNotifier } from '../notifications/webPush.js';

export interface SimulateOverrides {
  runs?: number;
  extraType?: ExtraType | null;
  isWicket?: boolean;
  wicketType?: string | null;
}

const TEAM_LINEUPS: Record<string, { batters: string[]; bowlers: string[] }> = {
  'Mumbai Strikers': {
    batters: [
      'R. Sharma',
      'I. Kishan',
      'S. Yadav',
      'T. Varma',
      'H. Pandya',
      'T. David',
      'N. Wadhera',
      'G. Coetzee',
      'P. Chawla',
      'J. Bumrah',
      'A. Madhwal',
    ],
    bowlers: ['J. Bumrah', 'G. Coetzee', 'H. Pandya', 'P. Chawla', 'A. Madhwal'],
  },
  'Bengaluru Royals': {
    batters: [
      'V. Kohli',
      'F. du Plessis',
      'R. Patidar',
      'G. Maxwell',
      'C. Green',
      'D. Karthik',
      'M. Lomror',
      'K. Sharma',
      'M. Siraj',
      'Y. Dayal',
      'L. Ferguson',
    ],
    bowlers: ['M. Siraj', 'L. Ferguson', 'Y. Dayal', 'C. Green', 'G. Maxwell'],
  },
};

const WICKET_TYPES = ['caught', 'bowled', 'lbw', 'caught behind', 'run out'];

function fallbackTeams(teamName: string) {
  return (
    TEAM_LINEUPS[teamName] ?? {
      batters: Array.from({ length: 11 }, (_, i) => `${teamName} Batter ${i + 1}`),
      bowlers: Array.from({ length: 5 }, (_, i) => `${teamName} Bowler ${i + 1}`),
    }
  );
}

/**
 * Reconstructs striker, non-striker, and bowler deterministically from the
 * current innings' persisted balls so container restarts never lose crease state.
 */
function deriveCreaseState(inningsBalls: BallEvent[], battingTeam: string, bowlingTeam: string) {
  const batters = fallbackTeams(battingTeam).batters;
  const bowlers = fallbackTeams(bowlingTeam).bowlers;

  let strikerIdx = 0;
  let nonStrikerIdx = 1;
  let nextBatterIdx = 2;
  let legalBalls = 0;
  let totalRuns = 0;
  let wickets = 0;

  for (const ball of inningsBalls) {
    totalRuns += ball.runs;
    if (ball.isLegal) legalBalls += 1;

    if (ball.isWicket) {
      wickets += 1;
      strikerIdx = Math.min(nextBatterIdx, batters.length - 1);
      nextBatterIdx += 1;
    } else {
      const swapRuns = ball.extraType === 'wide' ? Math.max(0, ball.extras - 1) : ball.batsmanRuns + (ball.extraType === 'bye' || ball.extraType === 'legbye' ? ball.extras : 0);
      if (swapRuns % 2 === 1) {
        [strikerIdx, nonStrikerIdx] = [nonStrikerIdx, strikerIdx];
      }
    }

    if (ball.isLegal && legalBalls % 6 === 0) {
      [strikerIdx, nonStrikerIdx] = [nonStrikerIdx, strikerIdx];
    }
  }

  const currentOver = Math.floor(legalBalls / 6) + 1;
  const bowler = bowlers[(currentOver - 1) % bowlers.length];

  return {
    striker: batters[strikerIdx],
    nonStriker: batters[nonStrikerIdx],
    bowler,
    legalBalls,
    totalRuns,
    wickets,
  };
}

function buildDeterministicCommentary(params: {
  batter: string;
  bowler: string;
  runs: number;
  extraType: ExtraType | null;
  isWicket: boolean;
  wicketType: string | null;
  oversDisplay: string;
}): string {
  const { batter, bowler, runs, extraType, isWicket, wicketType, oversDisplay } = params;
  if (isWicket) {
    return `${oversDisplay}: OUT! ${bowler} strikes — ${batter} departs (${wicketType || 'caught'})!`;
  }
  if (extraType === 'wide') {
    return `${oversDisplay}: Wide down the leg side from ${bowler}, ${runs} extra run${runs > 1 ? 's' : ''}.`;
  }
  if (extraType === 'noball') {
    return `${oversDisplay}: No-ball from ${bowler}! Free hit coming up, ${runs} off the delivery.`;
  }
  if (runs === 6) return `${oversDisplay}: SIX! ${batter} launches ${bowler} high over deep mid-wicket!`;
  if (runs === 4) return `${oversDisplay}: FOUR! Crisp boundary by ${batter} off ${bowler}.`;
  if (runs === 0) return `${oversDisplay}: Dot ball. Tight line from ${bowler} to ${batter}.`;
  return `${oversDisplay}: ${batter} works ${bowler} for ${runs} run${runs > 1 ? 's' : ''}.`;
}

function pickSimulatedDelivery(overrides?: SimulateOverrides): {
  batsmanRuns: number;
  extras: number;
  extraType: ExtraType | null;
  isWicket: boolean;
  wicketType: string | null;
} {
  if (overrides && (overrides.runs !== undefined || overrides.extraType !== undefined || overrides.isWicket !== undefined)) {
    const extraType = overrides.extraType ?? null;
    const isWicket = Boolean(overrides.isWicket);
    const rawRuns = overrides.runs ?? 0;

    if (extraType === 'wide' || extraType === 'bye' || extraType === 'legbye') {
      const extras = extraType === 'wide' ? Math.max(1, rawRuns) : rawRuns;
      return {
        batsmanRuns: 0,
        extras,
        extraType,
        isWicket,
        wicketType: isWicket ? overrides.wicketType ?? 'run out' : null,
      };
    }

    if (extraType === 'noball') {
      const batsmanRuns = Math.max(0, rawRuns - 1);
      return {
        batsmanRuns,
        extras: 1,
        extraType,
        isWicket,
        wicketType: isWicket ? overrides.wicketType ?? 'run out' : null,
      };
    }

    return {
      batsmanRuns: rawRuns,
      extras: 0,
      extraType: null,
      isWicket,
      wicketType: isWicket ? overrides.wicketType ?? 'caught' : null,
    };
  }

  const r = Math.random();
  if (r < 0.055) {
    return {
      batsmanRuns: 0,
      extras: 0,
      extraType: null,
      isWicket: true,
      wicketType: WICKET_TYPES[Math.floor(Math.random() * WICKET_TYPES.length)],
    };
  }
  if (r < 0.095) {
    return { batsmanRuns: 0, extras: 1, extraType: 'wide', isWicket: false, wicketType: null };
  }
  if (r < 0.115) {
    const bat = Math.random() < 0.4 ? 4 : 1;
    return { batsmanRuns: bat, extras: 1, extraType: 'noball', isWicket: false, wicketType: null };
  }
  if (r < 0.43) return { batsmanRuns: 0, extras: 0, extraType: null, isWicket: false, wicketType: null };
  if (r < 0.72) return { batsmanRuns: 1, extras: 0, extraType: null, isWicket: false, wicketType: null };
  if (r < 0.81) return { batsmanRuns: 2, extras: 0, extraType: null, isWicket: false, wicketType: null };
  if (r < 0.93) return { batsmanRuns: 4, extras: 0, extraType: null, isWicket: false, wicketType: null };
  return { batsmanRuns: 6, extras: 0, extraType: null, isWicket: false, wicketType: null };
}

/**
 * Serializes ball writes per match so background 2.5s simulator ticks and
 * admin POST /simulate requests never interleave or collide on seq/overs.
 */
export class MatchSimulator {
  private timer: NodeJS.Timeout | null = null;
  private paused = false;
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly store: DataStore,
    private readonly hub: MatchWsHub,
    private readonly intervalMs: number,
    private readonly llm: LlmProvider = new NoopLlmProvider(),
    private readonly pushNotifier?: WicketPushNotifier
  ) {}

  startDemoLoop(matchId = 'demo'): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.paused) return;
      void this.stepMatch(matchId).catch((err) => {
        console.error('[simulator] tick failed:', err);
      });
    }, this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
  }

  isPaused(): boolean {
    return this.paused;
  }

  private enqueue<T>(matchId: string, task: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(matchId) ?? Promise.resolve();
    const next = prev.then(task, task);
    this.queues.set(matchId, next);
    return next;
  }

  async resetMatchCycle(matchId: string): Promise<MatchSummary> {
    return this.enqueue(matchId, async () => {
      const match = await this.store.getMatch(matchId);
      if (!match) throw new Error(`Match '${matchId}' not found`);

      const updated = await this.store.updateMatch(matchId, {
        status: 'live',
        currentCycle: match.currentCycle + 1,
        currentInnings: 1,
        battingTeam: match.teamA,
        bowlingTeam: match.teamB,
        targetRuns: null,
      });

      this.hub.broadcastRaw(matchId, {
        type: 'match_state',
        matchId,
        status: updated.status,
        scoreboard: updated.scoreboard,
      });
      return updated;
    });
  }

  async stepMatch(
    matchId: string,
    overrides?: SimulateOverrides
  ): Promise<{ ball: BallEvent; scoreboard: ScoreboardSnapshot }> {
    return this.enqueue(matchId, async () => {
      let match = await this.store.getMatch(matchId);
      if (!match) throw new Error(`Match '${matchId}' not found`);

      // If previous innings/match just concluded, transition cleanly before bowling next ball.
      if (match.status === 'innings_break') {
        match = await this.store.updateMatch(matchId, {
          status: 'live',
          currentInnings: 2,
          battingTeam: match.teamB,
          bowlingTeam: match.teamA,
        });
      } else if (match.status === 'completed') {
        // Loop the forever-demo match into a fresh cycle while balls.seq keeps rising monotonically!
        const nextCycle = match.currentCycle + 1;
        match = await this.store.updateMatch(matchId, {
          status: 'live',
          currentCycle: nextCycle,
          currentInnings: 1,
          battingTeam: match.teamA,
          bowlingTeam: match.teamB,
          targetRuns: null,
        });
        if (nextCycle > 3) {
          void this.store.pruneOldCycles?.(matchId, nextCycle - 2).catch((err) => {
            console.error('[simulator] cycle retention prune error:', err);
          });
        }
      }

      const inningsBalls = await this.store.getCurrentInningsBalls(matchId);
      const state = deriveCreaseState(inningsBalls, match.battingTeam, match.bowlingTeam);

      const delivery = pickSimulatedDelivery(overrides);
      const isLegal = isLegalDelivery(delivery.extraType);
      const totalBallRuns = delivery.batsmanRuns + delivery.extras;
      const newTotalRuns = state.totalRuns + totalBallRuns;
      const newWickets = state.wickets + (delivery.isWicket ? 1 : 0);
      const legalBallsAfter = state.legalBalls + (isLegal ? 1 : 0);

      const over = Math.floor(state.legalBalls / 6) + 1;
      const ballInOver = (state.legalBalls % 6) + 1;
      const oversDisplay = formatOvers(legalBallsAfter);

      const commentary = buildDeterministicCommentary({
        batter: state.striker,
        bowler: state.bowler,
        runs: totalBallRuns,
        extraType: delivery.extraType,
        isWicket: delivery.isWicket,
        wicketType: delivery.wicketType,
        oversDisplay,
      });

      const savedBall = await this.store.appendBall({
        matchId,
        cycle: match.currentCycle,
        innings: match.currentInnings,
        over,
        ballInOver,
        oversDisplay,
        runs: totalBallRuns,
        batsmanRuns: delivery.batsmanRuns,
        extras: delivery.extras,
        extraType: delivery.extraType,
        isLegal,
        isWicket: delivery.isWicket,
        wicketType: delivery.wicketType,
        batter: state.striker,
        nonStriker: state.nonStriker,
        bowler: state.bowler,
        totalRuns: newTotalRuns,
        wickets: newWickets,
        commentary,
      });

      const maxLegalBalls = match.oversPerInnings * 6;
      const inningsEnded =
        newWickets >= 10 ||
        legalBallsAfter >= maxLegalBalls ||
        (match.currentInnings === 2 && match.targetRuns !== null && newTotalRuns >= match.targetRuns);

      if (inningsEnded) {
        if (match.currentInnings === 1) {
          await this.store.updateMatch(matchId, {
            status: 'innings_break',
            targetRuns: newTotalRuns + 1,
          });
        } else {
          await this.store.updateMatch(matchId, {
            status: 'completed',
          });
        }
      }

      const refreshedMatch = (await this.store.getMatch(matchId))!;
      this.hub.broadcastBall(savedBall, refreshedMatch.scoreboard);

      if ((savedBall.isWicket || savedBall.batsmanRuns === 6) && this.pushNotifier) {
        void this.pushNotifier.notifyAlert(savedBall, this.store).catch((err) => {
          console.error('[push] match alert notification error:', err);
        });
      }

      // Fire-and-forget AI commentary enrichment so the live <1s feed never waits on an LLM.
      void enrichBallCommentaryAsync({
        ball: savedBall,
        store: this.store,
        hub: this.hub,
        llm: this.llm,
      }).catch((err) => console.error('[ai-commentary] async error:', err));

      if (inningsEnded) {
        void generateInningsSummaryAsync({
          match: refreshedMatch,
          cycle: match.currentCycle,
          innings: match.currentInnings,
          store: this.store,
          hub: this.hub,
          llm: this.llm,
        }).catch((err) => console.error('[ai-summary] async error:', err));
      }

      // Score predictions as soon as the 6th legal ball finishes the over, OR if the innings ended early.
      const overFinished = (isLegal && legalBallsAfter % 6 === 0) || inningsEnded;
      if (overFinished) {
        const actualOverRuns = [...inningsBalls, savedBall]
          .filter((b) => b.over === over)
          .reduce((sum, b) => sum + b.runs, 0);

        const scoredCount = await this.store.scoreOverPredictions({
          matchId,
          cycle: match.currentCycle,
          innings: match.currentInnings,
          over,
          actualRuns: actualOverRuns,
        });

        if (scoredCount > 0) {
          const leaderboard = await this.store.getLeaderboard(matchId);
          this.hub.broadcastRaw(matchId, {
            type: 'leaderboard',
            matchId,
            innings: match.currentInnings,
            over,
            actualRuns: actualOverRuns,
            leaderboard,
          });
        }
      }

      return { ball: savedBall, scoreboard: refreshedMatch.scoreboard };
    });
  }
}
