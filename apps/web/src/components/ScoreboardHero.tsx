import { useEffect, useState } from 'react';
import { Bell, BellRing, LogIn, LogOut, RefreshCw, Shield, Wifi, WifiOff } from 'lucide-react';
import type { BallEvent, MatchSummary, PublicUser, ScoreboardSnapshot } from '@krikbuzz/shared';
import type { WsStatus } from '../hooks/useMatchSocket';
import { CricketBallIcon, TeamCrest, WicketsIcon } from './CricketBallIcon';

interface Props {
  match: MatchSummary | null;
  scoreboard: ScoreboardSnapshot | null;
  balls: BallEvent[];
  wsStatus: WsStatus;
  lastSeq: number;
  user: PublicUser | null;
  simulatedOffline: boolean;
  alertsEnabled: boolean;
  alertsBusy: boolean;
  onToggleAlerts: () => void;
  onToggleOffline: () => void;
  onOpenAuth: () => void;
  onLogout: () => void;
}

function ballChipStyle(ball: BallEvent): { label: string; cls: string } {
  if (ball.isWicket) {
    return {
      label: 'W',
      cls: 'bg-rose-600 text-white border-rose-700 shadow-sm font-extrabold',
    };
  }
  if (ball.extraType === 'wide') {
    return { label: `${ball.runs}wd`, cls: 'bg-sky-50 text-sky-700 border-sky-200 font-semibold' };
  }
  if (ball.extraType === 'noball') {
    return { label: `${ball.runs}nb`, cls: 'bg-sky-50 text-sky-700 border-sky-200 font-semibold' };
  }
  if (ball.batsmanRuns === 6) {
    return {
      label: '6',
      cls: 'bg-emerald-600 text-white border-emerald-700 shadow-sm font-extrabold',
    };
  }
  if (ball.batsmanRuns === 4 && !ball.extraType) {
    return {
      label: '4',
      cls: 'bg-amber-400 text-amber-950 border-amber-500 shadow-sm font-extrabold',
    };
  }
  if (ball.runs === 0) {
    return { label: '•', cls: 'bg-slate-100 text-slate-500 border-slate-200' };
  }
  return { label: String(ball.runs), cls: 'bg-white text-slate-800 border-slate-200 font-bold shadow-2xs' };
}

function getMomentBanner(
  ball: BallEvent | undefined
): { label: string; detail: string; cls: string; isWicket: boolean } | null {
  if (!ball) return null;
  if (ball.isWicket) {
    return {
      label: 'WICKET!',
      detail: `${ball.batter} ${ball.wicketType || 'out'} · b ${ball.bowler}`,
      cls: 'bg-rose-600 text-white border-rose-700 shadow-sm',
      isWicket: true,
    };
  }
  if (ball.batsmanRuns === 6) {
    return {
      label: 'MAXIMUM SIX!',
      detail: `${ball.batter} clears the ropes off ${ball.bowler}`,
      cls: 'bg-emerald-600 text-white border-emerald-700 shadow-sm',
      isWicket: false,
    };
  }
  if (ball.batsmanRuns === 4 && !ball.extraType) {
    return {
      label: 'BOUNDARY FOUR!',
      detail: `${ball.batter} threads the gap for 4`,
      cls: 'bg-amber-500 text-white border-amber-600 shadow-sm',
      isWicket: false,
    };
  }
  return null;
}

export function ScoreboardHero({
  match,
  scoreboard,
  balls,
  wsStatus,
  lastSeq,
  user,
  simulatedOffline,
  alertsEnabled,
  alertsBusy,
  onToggleAlerts,
  onToggleOffline,
  onOpenAuth,
  onLogout,
}: Props) {
  const [flashSeq, setFlashSeq] = useState<number | null>(null);

  const currentInningsBalls = scoreboard
    ? balls.filter((b) => b.cycle === scoreboard.cycle && b.innings === scoreboard.innings)
    : balls;

  const currentOverBalls = scoreboard
    ? currentInningsBalls.filter((b) => b.over === scoreboard.currentOver)
    : [];

  const latestBall = currentInningsBalls[currentInningsBalls.length - 1] ?? balls[balls.length - 1];
  const moment = latestBall && latestBall.seq === flashSeq ? getMomentBanner(latestBall) : null;

  const getBatterLine = (name: string) => {
    let runs = 0;
    let ballsFaced = 0;
    for (const b of currentInningsBalls) {
      if (b.batter !== name) continue;
      runs += b.batsmanRuns;
      if (b.extraType !== 'wide') ballsFaced += 1;
    }
    return `${runs}(${ballsFaced})`;
  };

  const getBowlerLine = (name: string) => {
    let runsConceded = 0;
    let wickets = 0;
    for (const b of currentInningsBalls) {
      if (b.bowler !== name) continue;
      if (b.extraType !== 'bye' && b.extraType !== 'legbye') {
        runsConceded += b.batsmanRuns + b.extras;
      }
      if (b.isWicket && b.wicketType !== 'run out') wickets += 1;
    }
    return `${wickets}/${runsConceded}`;
  };

  useEffect(() => {
    if (!latestBall) return;
    if (latestBall.isWicket || (latestBall.batsmanRuns === 4 && !latestBall.extraType) || latestBall.batsmanRuns === 6) {
      setFlashSeq(latestBall.seq);
      const t = setTimeout(() => setFlashSeq(null), 2300);
      return () => clearTimeout(t);
    }
  }, [latestBall?.seq]);

  const oversPerInnings = match?.oversPerInnings ?? 20;
  const maxBalls = oversPerInnings * 6;
  const ballsLeft = scoreboard ? Math.max(0, maxBalls - scoreboard.legalBalls) : maxBalls;
  const runsNeeded =
    scoreboard?.targetRuns !== null && scoreboard?.targetRuns !== undefined
      ? Math.max(0, scoreboard.targetRuns - scoreboard.runs)
      : null;
  const rrr = runsNeeded !== null && ballsLeft > 0 ? ((runsNeeded * 6) / ballsLeft).toFixed(2) : null;

  const legalInCurrentOver = scoreboard ? scoreboard.legalBalls % 6 : 0;
  const emptyOverSlots =
    legalInCurrentOver === 0 && currentOverBalls.length > 0 && currentOverBalls.some((b) => b.isLegal)
      ? 0
      : Math.max(0, 6 - legalInCurrentOver);

  return (
    <header className="border-b border-slate-200/80 bg-white/85 backdrop-blur-lg sm:sticky sm:top-0 sm:z-30">
      <div className="mx-auto max-w-6xl px-3 py-3 sm:px-6">
        {/* Top Studio Navigation Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-50 to-white border border-emerald-100 shadow-sm">
              <CricketBallIcon className="h-7 w-7" spin={wsStatus === 'live'} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-extrabold tracking-tight text-slate-900 text-base sm:text-lg">
                  Krikbuzz <span className="text-emerald-600">Live</span>
                </span>
                <span
                  role="status"
                  aria-live="polite"
                  className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-widest text-emerald-700"
                >
                  <span className="relative flex h-2 w-2">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-75" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-600" />
                  </span>
                  {match?.status === 'innings_break'
                    ? 'Innings Break'
                    : match?.status === 'completed'
                      ? 'Completed'
                      : 'Live'}
                </span>
              </div>
              <p className="text-xs font-medium text-slate-500 line-clamp-1">
                {match?.title ?? 'Connecting to match centre...'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleAlerts}
              disabled={alertsBusy}
              aria-pressed={alertsEnabled}
              title={
                alertsEnabled
                  ? 'Wicket & six push alerts active — tap to pause'
                  : 'Enable push notifications on wickets and sixes'
              }
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                alertsEnabled
                  ? 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100/80'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 shadow-2xs'
              }`}
            >
              {alertsEnabled ? (
                <BellRing className="h-3.5 w-3.5 text-rose-600" aria-hidden="true" />
              ) : (
                <Bell className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">{alertsEnabled ? 'Alerts On' : 'Match Alerts'}</span>
            </button>

            <button
              type="button"
              onClick={onToggleOffline}
              title={
                simulatedOffline
                  ? 'Tap to reconnect and replay missed balls via ?since='
                  : 'Tap to simulate network drop and verify ?since= catch-up'
              }
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                wsStatus === 'live'
                  ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-100/70'
                  : wsStatus === 'offline'
                    ? 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100'
                    : 'border-amber-200 bg-amber-50 text-amber-800'
              }`}
            >
              {wsStatus === 'live' ? (
                <Wifi className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
              ) : wsStatus === 'offline' ? (
                <WifiOff className="h-3.5 w-3.5 text-rose-600" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-amber-600" aria-hidden="true" />
              )}
              <span className="font-mono-num">
                {wsStatus === 'live'
                  ? `SYNC #${lastSeq}`
                  : wsStatus === 'offline'
                    ? 'Offline · Sync'
                    : 'Syncing...'}
              </span>
            </button>

            {user ? (
              <div className="flex items-center gap-1.5">
                <span className="hidden sm:inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700">
                  {user.role === 'admin' && <Shield className="h-3.5 w-3.5 text-amber-600" aria-hidden="true" />}
                  {user.name}
                </span>
                <button
                  type="button"
                  onClick={onLogout}
                  aria-label="Sign out"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 shadow-2xs focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Sign out</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={onOpenAuth}
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-1.5 text-xs font-bold text-white shadow-sm hover:bg-emerald-700 transition focus:outline-none focus:ring-2 focus:ring-emerald-500"
              >
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                Sign in
              </button>
            )}
          </div>
        </div>

        {/* White Relief Flagship Scoreboard Card */}
        {scoreboard && (
          <div
            className={`relief-card relative mt-3 overflow-hidden rounded-2xl p-4 sm:p-5 ${
              moment?.isWicket ? 'animate-wicket-shake ring-2 ring-rose-500/40' : ''
            }`}
          >
            {/* Precision top stadium trim */}
            <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-emerald-600 via-emerald-400 to-amber-400" />

            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              {/* Left: Teams & Score */}
              <div>
                <div className="flex items-center gap-2.5">
                  <TeamCrest team={scoreboard.battingTeam} active />
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="font-extrabold text-slate-900">{scoreboard.battingTeam}</span>
                      <span className="text-slate-400 font-medium">vs</span>
                      <span className="font-semibold text-slate-600">{scoreboard.bowlingTeam}</span>
                      <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-600">
                        Inn {scoreboard.innings}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="mt-2.5 flex flex-wrap items-baseline gap-3">
                  <span
                    key={scoreboard.lastSeq}
                    aria-live="polite"
                    className="animate-score-pop font-mono-num text-4xl sm:text-5xl font-bold tracking-tight text-slate-900"
                  >
                    {scoreboard.runs}/{scoreboard.wickets}
                  </span>
                  <span className="font-mono-num text-lg sm:text-xl font-bold text-slate-500">
                    ({scoreboard.overs} / {oversPerInnings})
                  </span>
                  <span className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 font-mono-num text-xs font-bold text-emerald-800">
                    CRR {scoreboard.runRate.toFixed(2)}
                  </span>
                  {runsNeeded === null && scoreboard.legalBalls >= 6 && (
                    <span className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-0.5 font-mono-num text-xs font-semibold text-slate-700">
                      Proj {Math.round(scoreboard.runRate * oversPerInnings)}
                    </span>
                  )}
                </div>

                {runsNeeded !== null && scoreboard.targetRuns && (
                  <div className="mt-2 inline-block max-w-full rounded-xl bg-amber-50 border border-amber-200 px-3 py-1.5">
                    <p className="text-xs font-semibold text-amber-800 tabular-nums">
                      Target {scoreboard.targetRuns} · Need {runsNeeded} off {ballsLeft} balls
                      {rrr ? ` · RRR ${rrr}` : ''}
                    </p>
                    <div
                      className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-amber-200/70"
                      role="progressbar"
                      aria-label="Chase progress toward target"
                      aria-valuenow={Math.min(scoreboard.runs, scoreboard.targetRuns)}
                      aria-valuemin={0}
                      aria-valuemax={scoreboard.targetRuns}
                    >
                      <div
                        style={{
                          width: `${Math.min(100, Math.round((scoreboard.runs / scoreboard.targetRuns) * 100))}%`,
                        }}
                        className="h-full rounded-full bg-gradient-to-r from-amber-500 to-emerald-500 transition-all duration-300"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Right: Clay Pitch Crease + 6-Ball Over Track */}
              <div className="flex flex-col items-start sm:items-end gap-2.5">
                {latestBall && (
                  <div className="pitch-clay flex items-center gap-2.5 rounded-xl px-3.5 py-2 text-xs shadow-2xs tabular-nums">
                    <WicketsIcon className="h-4 w-4 text-amber-900/75 shrink-0" />
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-extrabold text-slate-900">
                        {latestBall.batter}
                        <span className="text-emerald-700">*</span>{' '}
                        <span className="font-mono-num text-[11px] font-bold text-emerald-800">
                          {getBatterLine(latestBall.batter)}
                        </span>
                      </span>
                      <span className="text-slate-600 font-medium">
                        {latestBall.nonStriker}{' '}
                        <span className="font-mono-num text-[11px] text-slate-500">
                          {getBatterLine(latestBall.nonStriker)}
                        </span>
                      </span>
                      <span className="text-amber-900/30">|</span>
                      <span className="font-bold text-amber-900">
                        {latestBall.bowler}{' '}
                        <span className="font-mono-num text-[11px] text-amber-800">
                          {getBowlerLine(latestBall.bowler)}
                        </span>
                      </span>
                    </div>
                    <WicketsIcon className="h-4 w-4 text-amber-900/75 shrink-0" />
                  </div>
                )}

                <div className="flex items-center gap-1.5" aria-label={`Over ${scoreboard.currentOver} balls`}>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mr-1 tabular-nums">
                    Over {scoreboard.currentOver}
                  </span>
                  {currentOverBalls.map((b) => {
                    const { label, cls } = ballChipStyle(b);
                    return (
                      <span
                        key={b.seq}
                        className={`inline-flex h-7 min-w-7 items-center justify-center rounded-full border px-1.5 font-mono-num text-xs transition-transform ${cls}`}
                      >
                        {label}
                      </span>
                    );
                  })}
                  {Array.from({ length: emptyOverSlots }).map((_, idx) => (
                    <span
                      key={`empty-${idx}`}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-dashed border-slate-300 bg-slate-50"
                    />
                  ))}
                </div>
              </div>
            </div>

            {moment && (
              <div
                key={flashSeq}
                role="status"
                className={`animate-event-banner mt-3 flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-xs ${moment.cls}`}
              >
                <span className="shrink-0 whitespace-nowrap font-extrabold tracking-wider">{moment.label}</span>
                <span className="min-w-0 truncate font-semibold text-right">{moment.detail}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </header>
  );
}
