import { useEffect, useState } from 'react';
import { Flame, Lock, ShieldCheck, Target, Trophy } from 'lucide-react';
import type {
  LeaderboardEntry,
  PredictionBucket,
  PredictionRecord,
  PublicUser,
  ScoreboardSnapshot,
} from '@krikbuzz/shared';
import { api, ApiError } from '../lib/api';

interface Props {
  matchId: string;
  scoreboard: ScoreboardSnapshot | null;
  leaderboard: LeaderboardEntry[];
  token: string | null;
  user: PublicUser | null;
  onRequireAuth: () => void;
}

const BUCKETS: Array<{ value: PredictionBucket; label: string; hint: string; hover: string }> = [
  { value: '0-5', label: '0 – 5', hint: 'Tight spell', hover: 'hover:border-sky-400 hover:bg-sky-50/60' },
  { value: '6-10', label: '6 – 10', hint: 'Steady rotation', hover: 'hover:border-emerald-500 hover:bg-emerald-50/70' },
  { value: '11+', label: '11+', hint: 'Power surge', hover: 'hover:border-amber-400 hover:bg-amber-50/70' },
];

export function PredictionsPanel({ matchId, scoreboard, leaderboard, token, user, onRequireAuth }: Props) {
  const [myPredictions, setMyPredictions] = useState<PredictionRecord[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (!token) {
      setMyPredictions([]);
      return;
    }
    api
      .getMyPredictions(matchId, token)
      .then((res) => setMyPredictions(res.predictions))
      .catch(() => {});
  }, [matchId, token, leaderboard]);

  const targetOver = scoreboard?.nextPredictableOver ?? null;
  const targetInnings = scoreboard?.innings ?? 1;
  const alreadyPredicted =
    targetOver !== null &&
    myPredictions.some((p) => p.innings === targetInnings && p.over === targetOver);

  const handlePredict = async (bucket: PredictionBucket) => {
    if (!token || !user) {
      onRequireAuth();
      return;
    }
    if (targetOver === null) return;

    setSubmitting(true);
    setFeedback(null);
    try {
      const { prediction } = await api.submitPrediction(matchId, token, {
        innings: targetInnings,
        over: targetOver,
        bucket,
      });
      setMyPredictions((prev) => [...prev, prediction]);
      setFeedback({ type: 'ok', text: `Locked in "${bucket}" for Innings ${targetInnings}, Over ${targetOver}!` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Failed to submit prediction',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <section className="relief-card rounded-2xl p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700">
              <Target className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-slate-900">Over Challenge</h3>
              <p className="text-[11px] font-medium text-slate-500">
                10 pts exact · 3 pts adjacent · locks on ball 1
              </p>
            </div>
          </div>
          {targetOver !== null ? (
            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 font-mono-num text-xs font-bold text-emerald-800">
              Inn {targetInnings} · Ov {targetOver}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-500">
              <Lock className="h-3 w-3" /> Closed
            </span>
          )}
        </div>

        {feedback && (
          <div
            role="alert"
            className={`mt-3 rounded-xl border px-3 py-2 text-xs font-medium ${
              feedback.type === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-700'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {!user ? (
          <button
            type="button"
            onClick={onRequireAuth}
            className="mt-4 w-full rounded-xl bg-slate-900 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-emerald-700 transition"
          >
            Sign in to predict Over {targetOver ?? 1}
          </button>
        ) : targetOver === null ? (
          <p className="mt-3 text-xs text-slate-500">Waiting for next innings or cycle to open predictions.</p>
        ) : alreadyPredicted ? (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-slate-700">
            <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
            <span>
              Locked for Inn {targetInnings}, Over {targetOver}:{' '}
              <strong className="font-mono-num text-emerald-800">
                {myPredictions.find((p) => p.innings === targetInnings && p.over === targetOver)?.bucket}
              </strong>
            </span>
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-3 gap-2.5">
            {BUCKETS.map((b) => (
              <button
                key={b.value}
                type="button"
                disabled={submitting}
                onClick={() => void handlePredict(b.value)}
                className={`rounded-xl border border-slate-200 bg-white p-3 text-center shadow-xs transition hover:-translate-y-0.5 hover:shadow-md active:scale-95 disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-emerald-500 ${b.hover}`}
              >
                <div className="font-mono-num text-sm font-extrabold text-slate-900">{b.label}</div>
                <div className="mt-0.5 text-[11px] font-medium text-slate-500">{b.hint}</div>
              </button>
            ))}
          </div>
        )}

        {myPredictions.length > 0 && (
          <div className="mt-4 border-t border-slate-100 pt-3">
            <p className="text-[11px] font-semibold text-slate-500 mb-2">Your picks (this cycle):</p>
            <div className="flex flex-wrap gap-1.5">
              {myPredictions
                .slice(-6)
                .reverse()
                .map((p) => (
                  <span
                    key={p.id}
                    className={`rounded-lg border px-2.5 py-0.5 font-mono-num text-[11px] font-semibold ${
                      !p.scored
                        ? 'border-slate-200 bg-slate-50 text-slate-600'
                        : p.points === 10
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                          : p.points === 3
                            ? 'border-amber-200 bg-amber-50 text-amber-800'
                            : 'border-slate-200 bg-slate-50 text-slate-400'
                    }`}
                  >
                    I{p.innings}·O{p.over}: {p.bucket}
                    {p.scored ? ` (+${p.points})` : ' (live)'}
                  </span>
                ))}
            </div>
          </div>
        )}
      </section>

      <section className="relief-card rounded-2xl p-4 sm:p-5">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Trophy className="h-4 w-4 text-amber-500" aria-hidden="true" />
            <h3 className="text-sm font-extrabold text-slate-900">Fan Leaderboard</h3>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10px] font-bold text-amber-800">
            <Flame className="h-3 w-3" /> Live Ranks
          </span>
        </div>

        {leaderboard.length === 0 ? (
          <p className="text-xs text-slate-500">No predictions yet. Be the first fan on the board!</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-100 text-slate-500">
                <tr>
                  <th className="py-2 pr-2 font-semibold">#</th>
                  <th className="py-2 font-semibold">Fan</th>
                  <th className="py-2 text-right font-semibold">Exact</th>
                  <th className="py-2 pl-2 text-right font-semibold">Pts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 tabular-nums">
                {leaderboard.map((entry) => {
                  const medalCls =
                    entry.rank === 1
                      ? 'bg-amber-100 text-amber-800 border-amber-300'
                      : entry.rank === 2
                        ? 'bg-slate-100 text-slate-700 border-slate-300'
                        : entry.rank === 3
                          ? 'bg-orange-100 text-orange-800 border-orange-300'
                          : 'bg-slate-50 text-slate-500 border-slate-200';

                  return (
                    <tr key={entry.userId} className={entry.userId === user?.id ? 'bg-emerald-50/70' : ''}>
                      <td className="py-2.5 pr-2">
                        <span
                          className={`inline-flex h-6 w-6 items-center justify-center rounded-full border font-mono-num text-[10px] font-bold ${medalCls}`}
                        >
                          {entry.rank}
                        </span>
                      </td>
                      <td className="py-2.5 font-bold text-slate-900">
                        {entry.name}
                        {entry.userId === user?.id && (
                          <span className="ml-1.5 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[9px] font-extrabold text-emerald-800">
                            You
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 text-right font-mono-num text-slate-500">{entry.exactHits}</td>
                      <td className="py-2.5 pl-2 text-right font-mono-num font-bold text-emerald-700">
                        {entry.totalPoints}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
