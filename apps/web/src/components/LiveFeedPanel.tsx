import { Sparkles } from 'lucide-react';
import type { BallEvent, InningsSummaryRecord } from '@krikbuzz/shared';

interface Props {
  balls: BallEvent[];
  summaries: InningsSummaryRecord[];
  loading: boolean;
}

function outcomeBadge(ball: BallEvent): { text: string; cls: string; bar: string } {
  if (ball.isWicket) {
    return {
      text: 'WICKET',
      cls: 'bg-rose-50 text-rose-700 border-rose-200',
      bar: 'border-l-rose-500',
    };
  }
  if (ball.extraType === 'wide') {
    return {
      text: `${ball.runs} WD`,
      cls: 'bg-sky-50 text-sky-700 border-sky-200',
      bar: 'border-l-sky-500',
    };
  }
  if (ball.extraType === 'noball') {
    return {
      text: `${ball.runs} NB`,
      cls: 'bg-sky-50 text-sky-700 border-sky-200',
      bar: 'border-l-sky-500',
    };
  }
  if (ball.batsmanRuns === 6) {
    return {
      text: 'SIX',
      cls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      bar: 'border-l-emerald-500',
    };
  }
  if (ball.batsmanRuns === 4 && !ball.extraType) {
    return {
      text: 'FOUR',
      cls: 'bg-amber-50 text-amber-800 border-amber-200',
      bar: 'border-l-amber-500',
    };
  }
  if (ball.runs === 0) {
    return {
      text: 'DOT',
      cls: 'bg-slate-100 text-slate-600 border-slate-200',
      bar: 'border-l-slate-300',
    };
  }
  return {
    text: `${ball.runs} RUN${ball.runs > 1 ? 'S' : ''}`,
    cls: 'bg-slate-50 text-slate-700 border-slate-200',
    bar: 'border-l-emerald-300',
  };
}

export function LiveFeedPanel({ balls, summaries, loading }: Props) {
  const reversed = [...balls].reverse().slice(0, 60);

  const overRunsMap = new Map<string, { runs: number; wickets: number }>();
  for (const b of balls) {
    const key = `${b.cycle}:${b.innings}:${b.over}`;
    const prev = overRunsMap.get(key) ?? { runs: 0, wickets: 0 };
    prev.runs += b.runs;
    if (b.isWicket) prev.wickets += 1;
    overRunsMap.set(key, prev);
  }

  if (loading && balls.length === 0) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="Loading ball feed">
        {[1, 2, 3, 4].map((n) => (
          <div key={n} className="relief-card-sm h-20 animate-pulse rounded-2xl bg-white/80" />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* G2 Innings Summaries */}
      {summaries.map((sum) => (
        <section
          key={sum.id}
          aria-label={`Innings ${sum.innings} AI highlights`}
          className="relief-card rounded-2xl border-l-4 border-l-amber-500 p-4"
        >
          <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-amber-700">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
            Innings {sum.innings} Broadcast Wrap
          </div>
          <p className="mt-1.5 text-sm font-bold text-slate-900">{sum.summary}</p>
          <ul className="mt-2 space-y-1 text-xs text-slate-600 list-disc pl-4">
            {sum.highlights.map((h, i) => (
              <li key={i}>{h}</li>
            ))}
          </ul>
        </section>
      ))}

      {reversed.length === 0 ? (
        <div className="relief-card-sm rounded-2xl border-dashed p-8 text-center">
          <p className="text-sm font-bold text-slate-800">Players taking the field...</p>
          <p className="mt-1 text-xs text-slate-500">Live deliveries stream here automatically every ~2.5s.</p>
        </div>
      ) : (
        <ul className="space-y-2.5" aria-live="polite" aria-label="Ball by ball commentary feed">
          {reversed.map((ball, idx) => {
            const chip = outcomeBadge(ball);
            const isOverEnd = ball.isLegal && ball.oversDisplay.endsWith('.0');
            const overStats = isOverEnd
              ? overRunsMap.get(`${ball.cycle}:${ball.innings}:${ball.over}`)
              : null;

            return (
              <li key={ball.seq} className="space-y-2">
                {isOverEnd && overStats && (
                  <div className="flex items-center justify-between rounded-xl bg-slate-900 px-4 py-2.5 text-[11px] font-bold uppercase tracking-wider text-white shadow-sm tabular-nums">
                    <span className="text-emerald-300">End of Over {ball.over} · Inn {ball.innings}</span>
                    <span className="font-mono-num">
                      {overStats.runs} runs · {overStats.wickets} wkt · {ball.totalRuns}/{ball.wickets}
                    </span>
                  </div>
                )}

                <div
                  className={`relief-card-sm rounded-2xl border-l-4 p-4 transition ${chip.bar} ${
                    idx === 0 ? 'animate-ball-enter ring-1 ring-emerald-500/20' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="rounded-lg bg-slate-900 px-2.5 py-0.5 font-mono-num text-xs font-bold text-white">
                        {ball.oversDisplay}
                      </span>
                      <span className={`rounded-lg border px-2 py-0.5 text-[11px] font-extrabold ${chip.cls}`}>
                        {chip.text}
                      </span>
                      <span className="font-mono-num text-[11px] font-medium text-slate-400">
                        Inn {ball.innings} · #{ball.seq}
                      </span>
                    </div>
                    <span className="font-mono-num text-xs font-bold text-slate-700">
                      {ball.totalRuns}/{ball.wickets}
                    </span>
                  </div>

                  <p className="mt-2.5 text-sm font-medium text-slate-800 leading-relaxed">{ball.commentary}</p>

                  <p className="mt-1.5 text-[11px] text-slate-500">
                    {ball.bowler} to <span className="font-semibold text-slate-700">{ball.batter}</span>
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
