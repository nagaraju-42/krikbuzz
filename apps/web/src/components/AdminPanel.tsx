import { useState } from 'react';
import { Shield } from 'lucide-react';
import { api, ApiError } from '../lib/api';

interface Props {
  matchId: string;
  token: string;
}

export function AdminPanel({ matchId, token }: Props) {
  const [busy, setBusy] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const runSim = async (payload: Parameters<typeof api.simulate>[2], label: string) => {
    setBusy(true);
    try {
      await api.simulate(matchId, token, payload);
      setStatusNote(`Executed: ${label}`);
    } catch (err) {
      setStatusNote(err instanceof ApiError ? err.message : 'Simulation failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="relief-card rounded-2xl border-l-4 border-l-amber-500 p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Shield className="h-4 w-4 text-amber-600" aria-hidden="true" />
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-amber-800">
            Match Referee · Admin Controls
          </h3>
        </div>
        {statusNote && <span className="text-[11px] font-semibold text-amber-700">{statusNote}</span>}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {[
          { label: 'Dot (0)', payload: { runs: 0 } },
          { label: '1 Run', payload: { runs: 1 } },
          { label: '4 Runs', payload: { runs: 4 } },
          { label: '6 Runs', payload: { runs: 6 } },
          { label: 'Wide', payload: { extraType: 'wide' as const, runs: 1 } },
          { label: 'No-Ball + 4', payload: { extraType: 'noball' as const, runs: 5 } },
          { label: 'Wicket!', payload: { runs: 0, isWicket: true, wicketType: 'caught' } },
        ].map((btn) => (
          <button
            key={btn.label}
            type="button"
            disabled={busy}
            onClick={() => void runSim(btn.payload, btn.label)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-800 shadow-2xs hover:border-amber-400 hover:bg-amber-50 active:scale-95 disabled:opacity-50 transition"
          >
            {btn.label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap gap-2 pt-0.5">
        <button
          type="button"
          disabled={busy}
          onClick={() => void runSim({ action: 'pause' }, 'Paused loop')}
          className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
        >
          Pause Auto-Loop
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void runSim({ action: 'resume' }, 'Resumed loop')}
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
        >
          Resume Auto-Loop
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void runSim({ action: 'reset' }, 'Started new cycle')}
          className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100"
        >
          Reset Match Cycle
        </button>
      </div>
    </section>
  );
}
