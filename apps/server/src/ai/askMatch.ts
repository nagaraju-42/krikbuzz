import type { DataStore } from '../db/store.js';
import { HttpError } from '../errors.js';
import type { LlmProvider } from './geminiClient.js';
import { buildGroundedMatchFacts, type GroundedMatchFacts, type InningsFacts } from './matchStats.js';

const OUT_OF_SCOPE_PATTERNS: RegExp[] = [
  /\b(weather|rain|forecast|humidity|temperature|wind)\b/i,
  /\b(pitch report|toss|umpire|referee|stadium|crowd|attendance|tickets)\b/i,
  /\b(who will win|predict.*winner|winning probability|odds|betting|dream11|fantasy)\b/i,
  /\b(career|odi|test match|world cup|ipl|average|net worth|salary|wife|age|coach)\b/i,
  /\b(capital of|prime minister|president|python|javascript|recipe)\b/i,
];

function extractNumberTokens(text: string): string[] {
  return text.match(/\b\d+(?:\.\d+)?\b/g) ?? [];
}

function collectAllowedNumbers(facts: GroundedMatchFacts | InningsFacts): Set<string> {
  const allowed = new Set<string>(['0', '1', '2', '3', '4', '6', '10', '20']);
  const serialized = JSON.stringify(facts);
  for (const num of extractNumberTokens(serialized)) {
    allowed.add(num);
  }
  return allowed;
}

/**
 * Prevents the model from slipping in made-up numbers (like career averages or fake scores).
 * Every numeric literal in the LLM output must exist in our DB-derived MatchFacts JSON.
 */
export function passesNumericGroundingAudit(answer: string, facts: GroundedMatchFacts | InningsFacts): boolean {
  const allowed = collectAllowedNumbers(facts);
  const numbers = extractNumberTokens(answer);
  return numbers.every((n) => allowed.has(n));
}

function parseJsonResponse(raw: string): { answerable?: boolean; answer?: string } | null {
  const cleaned = raw
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned) as { answerable?: boolean; answer?: string };
  } catch {
    return null;
  }
}

/**
 * Deterministic fallback grounded solely in MatchFacts. Also used if Gemini
 * times out, hits rate limits, or emits an ungrounded numeric token.
 */
export function answerFromFactsOnly(question: string, facts: GroundedMatchFacts): string {
  const q = question.toLowerCase();

  if (OUT_OF_SCOPE_PATTERNS.some((re) => re.test(q))) {
    return 'I cannot answer that because only ball-by-ball deliveries from the current match are stored in the database (no weather, toss, career stats, or future predictions).';
  }

  if (facts.totalDeliveriesStored === 0) {
    return `No deliveries have been bowled yet in the current cycle for ${facts.title}.`;
  }

  const currentInn =
    facts.innings.find((i) => i.innings === facts.currentInnings) ?? facts.innings[facts.innings.length - 1];

  // Check if the question names a specific batter or bowler in the match
  const allBatters = facts.innings.flatMap((i) => i.batters);
  const allBowlers = facts.innings.flatMap((i) => i.bowlers);

  const matchedBatters = allBatters.filter((b) => {
    const parts = b.name.toLowerCase().split(/[\s.]+/).filter((p) => p.length >= 3);
    return q.includes(b.name.toLowerCase()) || parts.some((p) => q.includes(p));
  });
  const exactBatter = matchedBatters.find((b) => q.includes(b.name.toLowerCase()));
  const matchedBowler = allBowlers.find((bw) => {
    const parts = bw.name.toLowerCase().split(/[\s.]+/).filter((p) => p.length >= 3);
    return q.includes(bw.name.toLowerCase()) || parts.some((p) => q.includes(p));
  });

  if (/\b(top\s*scorer|highest\s*(run|scorer)|most\s*runs|leading\s*scorer)\b/.test(q)) {
    const top = facts.overallTopScorer;
    if (!top) return 'No batter has faced a ball yet in this match.';
    return `The top scorer so far is ${top.name} with ${top.runs} runs off ${top.ballsFaced} balls (${top.fours} fours, ${top.sixes} sixes, SR ${top.strikeRate}).`;
  }

  if (/\b(best\s*bowler|most\s*wickets|leading\s*wicket|top\s*bowler)\b/.test(q)) {
    const best = facts.overallBestBowler;
    if (!best) return 'No bowling figures are recorded yet.';
    return `The leading bowler so far is ${best.name} with ${best.wickets} wicket${best.wickets === 1 ? '' : 's'} for ${best.runsConceded} runs in ${best.overs} overs (econ ${best.economy}).`;
  }

  if (/\b(six|sixes|6s|four|fours|4s|boundar)\b/.test(q)) {
    const totalFours = facts.innings.reduce((s, i) => s + i.fours, 0);
    const totalSixes = facts.innings.reduce((s, i) => s + i.sixes, 0);
    return `Across stored deliveries in this cycle, batters have hit ${totalFours} four${totalFours === 1 ? '' : 's'} and ${totalSixes} six${totalSixes === 1 ? '' : 'es'}.`;
  }

  if (/\b(extra|extras|wide|wides|no\s*ball|noball|bye|byes)\b/.test(q) && currentInn) {
    const ex = currentInn.extras;
    return `${currentInn.battingTeam} have received ${ex.total} extras in innings ${currentInn.innings} (${ex.wides} wides, ${ex.noballs} no-balls, ${ex.byes} byes, ${ex.legbyes} leg-byes).`;
  }

  if (/\b(fall of wickets|wickets fell|dismissals|who got out|out)\b/.test(q) && currentInn) {
    if (currentInn.fallOfWickets.length === 0) {
      return `No wickets have fallen yet in innings ${currentInn.innings} (${currentInn.totalRuns}/0 in ${currentInn.overs} overs).`;
    }
    const list = currentInn.fallOfWickets
      .map((f) => `${f.batter} (${f.wicketType} at ${f.score}/${f.wicketNumber}, ${f.overs} ov)`)
      .join('; ');
    return `Fall of wickets in innings ${currentInn.innings}: ${list}.`;
  }

  if (matchedBatters.length > 0 && !/\b(bowler|bowl|economy|conceded)\b/.test(q)) {
    const targets = exactBatter ? [exactBatter] : matchedBatters;
    return targets
      .map(
        (b) =>
          `${b.name} (innings ${b.innings}) has scored ${b.runs} runs off ${b.ballsFaced} balls (${b.fours} fours, ${b.sixes} sixes, SR ${b.strikeRate})${b.out ? ` — ${b.dismissal}` : ' (not out)'}.`
      )
      .join(' ');
  }

  if (matchedBowler) {
    return `${matchedBowler.name} (innings ${matchedBowler.innings}) has figures of ${matchedBowler.wickets}/${matchedBowler.runsConceded} in ${matchedBowler.overs} overs (economy ${matchedBowler.economy}).`;
  }

  if (/\b(score|scorecard|runs|run rate|overs|target|status|last ball|recent)\b/.test(q) && currentInn) {
    const targetNote = facts.targetRuns !== null ? ` Target is ${facts.targetRuns}.` : '';
    const last = facts.recentBalls[facts.recentBalls.length - 1];
    const lastNote = last
      ? ` Last ball (${last.overs}): ${last.batter} scored ${last.runs} off ${last.bowler}${last.isWicket ? ' (WICKET)' : ''}.`
      : '';
    return `${currentInn.battingTeam} are ${currentInn.totalRuns}/${currentInn.wickets} in ${currentInn.overs} overs (run rate ${currentInn.runRate}).${targetNote}${lastNote}`;
  }

  return 'I can only answer questions backed by stored deliveries from this match (scores, run rate, batters, bowlers, boundaries, extras, and wickets). That specific detail is not in the match database.';
}

export async function askTheMatch(
  store: DataStore,
  llm: LlmProvider,
  matchId: string,
  question: string
): Promise<string> {
  const match = await store.getMatch(matchId);
  if (!match) throw new HttpError(404, `Match '${matchId}' not found`);

  const cycleBalls = await store.getCycleBalls(matchId, match.currentCycle);
  const facts = buildGroundedMatchFacts(match, cycleBalls);

  if (OUT_OF_SCOPE_PATTERNS.some((re) => re.test(question))) {
    return answerFromFactsOnly(question, facts);
  }
  if (facts.totalDeliveriesStored === 0) {
    return answerFromFactsOnly(question, facts);
  }

  if (llm.enabled) {
    const raw = await llm.generateText({
      priority: 'user',
      temperature: 0,
      maxTokens: 220,
      jsonMode: true,
      timeoutMs: 5000,
      systemPrompt:
        'You are Krikbuzz Live Match Analyst. Answer the user question using ONLY the provided MATCH_FACTS_JSON. ' +
        'Return strict JSON: {"answerable": boolean, "answer": string}. ' +
        'Never invent numbers, player career history, weather, toss, or future outcomes. ' +
        'If MATCH_FACTS_JSON lacks the information, set answerable=false and politely refuse.',
      userPrompt: `QUESTION: ${question}\n\nMATCH_FACTS_JSON:\n${JSON.stringify(facts)}`,
    });

    if (raw) {
      const parsed = parseJsonResponse(raw);
      if (parsed?.answer) {
        if (passesNumericGroundingAudit(parsed.answer, facts)) {
          return parsed.answer;
        }
      }
    }
  }

  return answerFromFactsOnly(question, facts);
}
