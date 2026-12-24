import { useState } from 'react';
import type { BallEvent } from '@krikbuzz/shared';
import type { GroundedStatsResponse } from '../lib/api';

interface Props {
  stats: GroundedStatsResponse | null;
  balls: BallEvent[];
  loading: boolean;
}

export function ScorecardPanel({ stats, balls, loading }: Props) {
  const [selectedInn, setSelectedInn] = useState<1 | 2 | null>(null);

  if (loading && !stats) {
    return <div className="relief-card-sm h-48 animate-pulse rounded-2xl bg-white/80" />;
  }

  if (!stats || stats.innings.length === 0) {
    return (
      <div className="relief-card-sm rounded-2xl border-dashed p-6 text-center text-xs text-slate-500">
        Scorecard will populate once the first ball is bowled.
      </div>
    );
  }

  const activeInnNumber = selectedInn ?? stats.currentInnings;
  const inn = stats.innings.find((i) => i.innings === activeInnNumber) ?? stats.innings[0];

  // Aggregate per-over runs & wickets for the selected innings in the current match cycle.
  const latestCycle = balls.length > 0 ? balls[balls.length - 1].cycle : null;
  const overMap = new Map<number, { over: number; runs: number; wickets: number }>();
  for (const b of balls) {
    if (latestCycle !== null && b.cycle !== latestCycle) continue;
    if (b.innings !== inn.innings) continue;
    const entry = overMap.get(b.over) ?? { over: b.over, runs: 0, wickets: 0 };
    entry.runs += b.runs;
    if (b.isWicket) entry.wickets += 1;
    overMap.set(b.over, entry);
  }
  const overBars = Array.from(overMap.values()).sort((a, b) => a.over - b.over);
  const maxOverRuns = Math.max(12, ...overBars.map((o) => o.runs));

  return (
    <div className="space-y-4">
      {stats.innings.length > 1 && (
        <div className="inline-flex gap-1.5 rounded-xl bg-slate-200/70 p-1" role="tablist" aria-label="Innings selector">
          {stats.innings.map((item) => (
            <button
              key={item.innings}
              type="button"
              role="tab"
              aria-selected={inn.innings === item.innings}
              onClick={() => setSelectedInn(item.innings)}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
                inn.innings === item.innings
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.battingTeam} ({item.totalRuns}/{item.wickets})
            </button>
          ))}
        </div>
      )}

      {/* Batting Card */}
      <div className="relief-card overflow-x-auto rounded-2xl">
        <div className="flex items-center justify-between border-b border-slate-100 bg-emerald-50/70 px-4 py-3">
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-emerald-900">
            {inn.battingTeam} Batting
          </h3>
          <span className="font-mono-num text-xs font-bold text-slate-900">
            {inn.totalRuns}/{inn.wickets} ({inn.overs} ov)
          </span>
        </div>
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-100 bg-slate-50/80 text-slate-500">
            <tr>
              <th className="px-4 py-2.5 font-semibold">Batter</th>
              <th className="px-2 py-2.5 text-right font-semibold">R</th>
              <th className="px-2 py-2.5 text-right font-semibold">B</th>
              <th className="px-2 py-2.5 text-right font-semibold">4s</th>
              <th className="px-2 py-2.5 text-right font-semibold">6s</th>
              <th className="px-4 py-2.5 text-right font-semibold">SR</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 font-mono-num">
            {inn.batters.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-5 text-center font-sans text-slate-400">
                  No batters recorded yet.
                </td>
              </tr>
            ) : (
              inn.batters.map((b) => (
                <tr key={b.name} className="hover:bg-emerald-50/40 transition-colors">
                  <td className="px-4 py-2.5 font-sans">
                    <div className="flex items-center gap-1.5 font-bold text-slate-900">
                      {!b.out && (
                        <span className="h-2 w-2 rounded-full bg-emerald-500" title="Not out" />
                      )}
                      <span>{b.name}</span>
                    </div>
                    <div className="text-[11px] text-slate-500">{b.dismissal ?? 'not out'}</div>
                  </td>
                  <td className="px-2 py-2.5 text-right font-bold text-slate-900">{b.runs}</td>
                  <td className="px-2 py-2.5 text-right text-slate-600">{b.ballsFaced}</td>
                  <td className="px-2 py-2.5 text-right text-amber-700 font-medium">{b.fours}</td>
                  <td className="px-2 py-2.5 text-right text-emerald-700 font-medium">{b.sixes}</td>
                  <td
                    className={`px-4 py-2.5 text-right font-semibold ${
                      b.strikeRate >= 150 ? 'text-emerald-700' : 'text-slate-600'
                    }`}
                  >
                    {b.strikeRate.toFixed(1)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        <div className="border-t border-slate-100 bg-slate-50/70 px-4 py-2.5 text-[11px] text-slate-600 tabular-nums">
          Extras: <span className="font-bold text-slate-900">{inn.extras.total}</span> (wd {inn.extras.wides}, nb{' '}
          {inn.extras.noballs}, b {inn.extras.byes}, lb {inn.extras.legbyes})
        </div>
      </div>

      {/* Over-by-Over Runs Pulse */}
      {overBars.length > 0 && (
        <section className="relief-card rounded-2xl p-4" aria-label={`Innings ${inn.innings} over-by-over scoring chart`}>
          <div className="flex items-center justify-between gap-2 mb-3">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-800">
              Over-by-Over Scoring
            </h3>
            <span className="text-[11px] font-medium text-slate-500">
              <span className="inline-block h-2 w-2 rounded-full bg-emerald-500 mr-1" /> 11+ runs ·{' '}
              <span className="inline-block h-2 w-2 rounded-full bg-rose-500 ml-1.5 mr-1" /> Wicket over
            </span>
          </div>
          <div className="flex items-end gap-1.5 overflow-x-auto pb-1 pt-4">
            {overBars.map((o) => {
              const heightPct = Math.max(12, Math.round((o.runs / maxOverRuns) * 100));
              const barColor =
                o.runs >= 11 ? 'bg-emerald-500' : o.runs >= 6 ? 'bg-amber-400' : 'bg-sky-400';
              return (
                <div
                  key={o.over}
                  title={`Over ${o.over}: ${o.runs} runs${o.wickets ? `, ${o.wickets} wkt` : ''}`}
                  className="flex min-w-[26px] flex-1 flex-col items-center gap-1"
                >
                  <div className="flex flex-col items-center h-24 w-full justify-end">
                    {o.wickets > 0 && (
                      <span
                        className="mb-0.5 rounded-full bg-rose-600 px-1 text-[9px] font-extrabold text-white leading-tight"
                        aria-label={`${o.wickets} wicket`}
                      >
                        {o.wickets > 1 ? `${o.wickets}W` : 'W'}
                      </span>
                    )}
                    <span className="font-mono-num text-[10px] font-bold text-slate-700 mb-0.5">
                      {o.runs}
                    </span>
                    <div
                      style={{ height: `${Math.round(heightPct * 0.62)}px` }}
                      className={`w-full max-w-[22px] rounded-t-md ${barColor} transition-all`}
                    />
                  </div>
                  <span className="font-mono-num text-[10px] text-slate-400">{o.over}</span>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Bowling Card */}
      <div className="relief-card overflow-x-auto rounded-2xl">
        <div className="border-b border-slate-100 bg-amber-50/70 px-4 py-3">
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-amber-900">
            {inn.bowlingTeam} Bowling
          </h3>
        </div>
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-100 bg-slate-50/80 text-slate-500">
            <tr>
              <th className="px-4 py-2.5 font-semibold">Bowler</th>
              <th className="px-2 py-2.5 text-right font-semibold">O</th>
              <th className="px-2 py-2.5 text-right font-semibold">R</th>
              <th className="px-2 py-2.5 text-right font-semibold">W</th>
              <th className="px-4 py-2.5 text-right font-semibold">Econ</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 font-mono-num">
            {inn.bowlers.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-5 text-center font-sans text-slate-400">
                  No bowlers recorded yet.
                </td>
              </tr>
            ) : (
              inn.bowlers.map((bw) => (
                <tr key={bw.name} className="hover:bg-slate-50 transition-colors">
                  <td className="px-4 py-2.5 font-sans font-bold text-slate-900">{bw.name}</td>
                  <td className="px-2 py-2.5 text-right text-slate-600">{bw.overs}</td>
                  <td className="px-2 py-2.5 text-right text-slate-600">{bw.runsConceded}</td>
                  <td className="px-2 py-2.5 text-right font-bold text-rose-600">{bw.wickets}</td>
                  <td
                    className={`px-4 py-2.5 text-right font-semibold ${
                      bw.economy <= 7 ? 'text-emerald-700' : bw.economy >= 11 ? 'text-rose-600' : 'text-slate-600'
                    }`}
                  >
                    {bw.economy.toFixed(2)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Fall of Wickets */}
      {inn.fallOfWickets.length > 0 && (
        <div className="relief-card rounded-2xl p-4">
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 mb-2.5">
            Fall of Wickets
          </h3>
          <div className="flex flex-wrap gap-2">
            {inn.fallOfWickets.map((fow) => (
              <span
                key={fow.wicketNumber}
                className="rounded-xl border border-rose-200 bg-rose-50/70 px-2.5 py-1 text-[11px] text-slate-700 tabular-nums"
              >
                <strong className="font-mono-num text-rose-700">
                  {fow.score}/{fow.wicketNumber}
                </strong>{' '}
                ({fow.batter}, {fow.overs} ov)
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
