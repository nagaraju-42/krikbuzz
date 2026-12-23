import type { BallEvent, InningsSummaryRecord, MatchSummary } from '@krikbuzz/shared';
import type { DataStore } from '../db/store.js';
import type { MatchWsHub } from '../ws/hub.js';
import { passesNumericGroundingAudit } from './askMatch.js';
import type { LlmProvider } from './geminiClient.js';
import { buildGroundedMatchFacts, type InningsFacts } from './matchStats.js';

/**
 * Generates a single line of AI commentary strictly from that delivery's data
 * and pushes it asynchronously so the live <1s ball feed is never delayed.
 */
export async function enrichBallCommentaryAsync(params: {
  ball: BallEvent;
  store: DataStore;
  hub: MatchWsHub;
  llm: LlmProvider;
}): Promise<void> {
  const { ball, store, hub, llm } = params;
  // Generate commentary whenever any local or remote hub viewer is connected.
  if (!llm.enabled || !hub.hasActiveViewers(ball.matchId)) {
    return;
  }

  const ballData = {
    overs: ball.oversDisplay,
    batter: ball.batter,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    runs: ball.runs,
    batsmanRuns: ball.batsmanRuns,
    extras: ball.extras,
    extraType: ball.extraType,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    teamScore: `${ball.totalRuns}/${ball.wickets}`,
  };

  const line = await llm.generateText({
    priority: 'background',
    temperature: 0.4,
    maxTokens: 100,
    timeoutMs: 4500,
    systemPrompt:
      'Write exactly ONE crisp cricket commentary line (under 22 words) describing ONLY the supplied ball JSON. ' +
      'Prefix with the over (e.g. "0.4: "). Never invent player history, crowd details, or future events.',
    userPrompt: JSON.stringify(ballData),
  });

  if (!line) return;
  const singleLine = line.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!singleLine) return;

  await store.updateBallCommentary(ball.matchId, ball.seq, singleLine);
  hub.broadcastRaw(ball.matchId, {
    type: 'commentary',
    seq: ball.seq,
    matchId: ball.matchId,
    commentary: singleLine,
  });
}

function buildDeterministicSummary(inningsFacts: InningsFacts): { summary: string; highlights: string[] } {
  const top = inningsFacts.topScorer;
  const best = inningsFacts.bestBowler;
  const summary = `${inningsFacts.battingTeam} posted ${inningsFacts.totalRuns}/${inningsFacts.wickets} in ${inningsFacts.overs} overs (RR ${inningsFacts.runRate}).`;

  const highlights: string[] = [
    `Innings total: ${inningsFacts.totalRuns}/${inningsFacts.wickets} (${inningsFacts.overs} ov) with ${inningsFacts.fours} fours and ${inningsFacts.sixes} sixes.`,
    top
      ? `Top batter: ${top.name} made ${top.runs} off ${top.ballsFaced} balls (SR ${top.strikeRate}).`
      : `Extras contributed ${inningsFacts.extras.total} runs.`,
    best
      ? `Standout bowler: ${best.name} returned ${best.wickets}/${best.runsConceded} in ${best.overs} overs (econ ${best.economy}).`
      : `${inningsFacts.bowlingTeam} bowled ${inningsFacts.legalBalls} legal deliveries.`,
  ];

  return { summary, highlights };
}

/**
 * Generates and stores a G2 3-highlight summary at innings completion without
 * blocking the final delivery's WebSocket broadcast.
 */
export async function generateInningsSummaryAsync(params: {
  match: MatchSummary;
  cycle: number;
  innings: 1 | 2;
  store: DataStore;
  hub: MatchWsHub;
  llm: LlmProvider;
}): Promise<InningsSummaryRecord | null> {
  const { match, cycle, innings, store, hub, llm } = params;
  const cycleBalls = await store.getCycleBalls(match.id, cycle);
  const facts = buildGroundedMatchFacts(match, cycleBalls);
  const innFacts = facts.innings.find((i) => i.innings === innings);
  if (!innFacts) return null;

  let result = buildDeterministicSummary(innFacts);

  if (llm.enabled) {
    const raw = await llm.generateText({
      priority: 'user',
      temperature: 0.2,
      maxTokens: 240,
      jsonMode: true,
      timeoutMs: 5000,
      systemPrompt:
        'Summarize this cricket innings using ONLY the provided INNINGS_JSON. ' +
        'Return JSON {"summary": string, "highlights": [string, string, string]} with exactly 3 concise highlights.',
      userPrompt: JSON.stringify(innFacts),
    });

    if (raw) {
      try {
        const cleaned = raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
        const parsed = JSON.parse(cleaned) as { summary?: string; highlights?: string[] };
        if (parsed.summary && Array.isArray(parsed.highlights) && parsed.highlights.length === 3) {
          const candidateHighlights = parsed.highlights.map((h) => String(h));
          const allGrounded =
            passesNumericGroundingAudit(parsed.summary, innFacts) &&
            candidateHighlights.every((h) => passesNumericGroundingAudit(h, innFacts));
          if (allGrounded) {
            result = {
              summary: parsed.summary,
              highlights: candidateHighlights,
            };
          }
        }
      } catch {
        // Fall back to deterministic grounded highlights.
      }
    }
  }

  const saved = await store.saveInningsSummary({
    matchId: match.id,
    cycle,
    innings,
    summary: result.summary,
    highlights: result.highlights,
  });

  hub.broadcastRaw(match.id, {
    type: 'innings_summary',
    matchId: match.id,
    summary: saved,
  });

  return saved;
}
