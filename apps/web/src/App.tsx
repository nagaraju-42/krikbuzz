import { useEffect, useState } from 'react';
import { BellRing, Bot, ClipboardList, Flame, MessageSquare, Radio, Trophy, X } from 'lucide-react';
import { AdminPanel } from './components/AdminPanel';
import { AskMatchPanel } from './components/AskMatchPanel';
import { AuthModal } from './components/AuthModal';
import { FanChatPanel } from './components/FanChatPanel';
import { LiveFeedPanel } from './components/LiveFeedPanel';
import { PredictionsPanel } from './components/PredictionsPanel';
import { ScorecardPanel } from './components/ScorecardPanel';
import { ScoreboardHero } from './components/ScoreboardHero';
import { useMatchSocket } from './hooks/useMatchSocket';
import { usePushAlerts } from './hooks/usePushAlerts';
import { loadSavedSession, saveSession, type AuthSession } from './lib/api';

type MobileTab = 'feed' | 'predict' | 'chat' | 'ask' | 'scorecard';
type SideTab = 'predict' | 'chat' | 'ask';

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = () => setIsDesktop(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return isDesktop;
}

export function App() {
  const matchId = 'demo';
  const isDesktop = useIsDesktop();
  const [session, setSession] = useState<AuthSession | null>(() => loadSavedSession());
  const [authOpen, setAuthOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState<MobileTab>('feed');
  const [sideTab, setSideTab] = useState<SideTab>('predict');
  const [leftTab, setLeftTab] = useState<'feed' | 'scorecard'>('feed');

  const viewingScorecard = isDesktop ? leftTab === 'scorecard' : mobileTab === 'scorecard';

  const {
    match,
    scoreboard,
    balls,
    stats,
    leaderboard,
    chatMessages,
    summaries,
    wsStatus,
    lastSeq,
    loading,
    error,
    isOfflineCached,
    cachedSavedAt,
    catchupNotice,
    simulatedOffline,
    toggleSimulatedOffline,
    refreshNow,
  } = useMatchSocket(matchId, { watchStats: viewingScorecard });

  const {
    alertsEnabled,
    alertsBusy,
    alertStatusNote,
    wicketToast,
    dismissWicketToast,
    toggleAlerts,
  } = usePushAlerts(matchId, balls, session?.token);

  const handleLoginSuccess = (nextSession: AuthSession) => {
    setSession(nextSession);
    saveSession(nextSession);
  };

  const handleLogout = () => {
    setSession(null);
    saveSession(null);
  };

  return (
    <div className="min-h-screen text-slate-900 pb-20 lg:pb-10">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-xl focus:bg-slate-900 focus:px-3.5 focus:py-2 focus:text-xs focus:font-bold focus:text-white"
      >
        Skip to match centre
      </a>
      <ScoreboardHero
        match={match}
        scoreboard={scoreboard}
        balls={balls}
        wsStatus={wsStatus}
        lastSeq={lastSeq}
        user={session?.user ?? null}
        simulatedOffline={simulatedOffline}
        alertsEnabled={alertsEnabled}
        alertsBusy={alertsBusy}
        onToggleAlerts={() => void toggleAlerts()}
        onToggleOffline={toggleSimulatedOffline}
        onOpenAuth={() => setAuthOpen(true)}
        onLogout={handleLogout}
      />

      <main id="main-content" className="mx-auto max-w-6xl px-3 py-5 sm:px-6 space-y-5">
        {wicketToast && (
          <div
            role="alert"
            className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 shadow-sm ${
              wicketToast.kind === 'six'
                ? 'animate-six-glow border-emerald-200 bg-emerald-50 text-emerald-950'
                : 'animate-wicket-shake border-rose-200 bg-rose-50 text-rose-900'
            }`}
          >
            <div className="flex items-center gap-2.5">
              <span
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-white ${
                  wicketToast.kind === 'six' ? 'bg-emerald-600' : 'bg-rose-600'
                }`}
              >
                {wicketToast.kind === 'six' ? (
                  <Flame className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <BellRing className="h-4 w-4" aria-hidden="true" />
                )}
              </span>
              <div>
                <p
                  className={`text-xs font-extrabold uppercase tracking-wider ${
                    wicketToast.kind === 'six' ? 'text-emerald-700' : 'text-rose-700'
                  }`}
                >
                  {wicketToast.title}
                </p>
                <p
                  className={`text-xs font-medium ${
                    wicketToast.kind === 'six' ? 'text-emerald-900' : 'text-rose-900'
                  }`}
                >
                  {wicketToast.body}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={dismissWicketToast}
              aria-label="Dismiss match alert"
              className={`rounded-lg p-1 ${
                wicketToast.kind === 'six'
                  ? 'text-emerald-600 hover:bg-emerald-100'
                  : 'text-rose-500 hover:bg-rose-100'
              }`}
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}

        {alertStatusNote && !wicketToast && (
          <div
            role="status"
            className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-semibold text-emerald-800"
          >
            {alertStatusNote}
          </div>
        )}

        {catchupNotice && !isOfflineCached && (
          <div
            role="status"
            className="animate-ball-enter rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-semibold text-emerald-800 shadow-2xs"
          >
            {catchupNotice}
          </div>
        )}

        {isOfflineCached && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs font-medium text-amber-900 shadow-2xs"
          >
            <span>
              <strong>Offline PWA Mode:</strong> Showing cached scorecard synced at ball{' '}
              <span className="font-mono-num font-bold">#{lastSeq}</span>
              {cachedSavedAt
                ? ` (${new Date(cachedSavedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`
                : ''}
              . Missed balls catch up automatically when back online.
            </span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-3.5 text-xs font-medium text-rose-800 shadow-xs"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={refreshNow}
              className="rounded-lg bg-rose-600 px-3 py-1 text-white font-bold hover:bg-rose-700"
            >
              Retry
            </button>
          </div>
        )}

        {session?.user.role === 'admin' && (
          <AdminPanel matchId={matchId} token={session.token} />
        )}

        {isDesktop ? (
          <div className="grid grid-cols-12 gap-6">
            <div className="col-span-7 space-y-3.5">
              <div
                className="inline-flex gap-1 rounded-2xl bg-slate-200/75 p-1"
                role="tablist"
                aria-label="Match view"
                onKeyDown={(e) => {
                  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                    setLeftTab((prev) => (prev === 'feed' ? 'scorecard' : 'feed'));
                  }
                }}
              >
                <button
                  id="tab-feed"
                  type="button"
                  role="tab"
                  aria-controls="panel-match-left"
                  aria-selected={leftTab === 'feed'}
                  onClick={() => setLeftTab('feed')}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                    leftTab === 'feed'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Radio className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" /> Ball-by-Ball
                </button>
                <button
                  id="tab-scorecard"
                  type="button"
                  role="tab"
                  aria-controls="panel-match-left"
                  aria-selected={leftTab === 'scorecard'}
                  onClick={() => setLeftTab('scorecard')}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                    leftTab === 'scorecard'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <ClipboardList className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" /> Scorecard
                </button>
              </div>

              <div
                id="panel-match-left"
                role="tabpanel"
                aria-labelledby={leftTab === 'feed' ? 'tab-feed' : 'tab-scorecard'}
              >
                {leftTab === 'feed' ? (
                  <LiveFeedPanel balls={balls} summaries={summaries} loading={loading} />
                ) : (
                  <ScorecardPanel stats={stats} balls={balls} loading={loading} />
                )}
              </div>
            </div>

            <div className="col-span-5 space-y-3.5">
              <div
                className="grid grid-cols-3 gap-1 rounded-2xl bg-slate-200/75 p-1"
                role="tablist"
                aria-label="Fan features"
                onKeyDown={(e) => {
                  const order: SideTab[] = ['predict', 'chat', 'ask'];
                  const idx = order.indexOf(sideTab);
                  if (e.key === 'ArrowRight') setSideTab(order[(idx + 1) % order.length]);
                  if (e.key === 'ArrowLeft') setSideTab(order[(idx + order.length - 1) % order.length]);
                }}
              >
                {[
                  { id: 'predict' as const, label: 'Predict', icon: Trophy },
                  { id: 'chat' as const, label: 'Chat', icon: MessageSquare },
                  { id: 'ask' as const, label: 'Ask AI', icon: Bot },
                ].map((tab) => {
                  const Icon = tab.icon;
                  return (
                    <button
                      key={tab.id}
                      id={`tab-${tab.id}`}
                      type="button"
                      role="tab"
                      aria-controls="panel-fan-right"
                      aria-selected={sideTab === tab.id}
                      onClick={() => setSideTab(tab.id)}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-bold transition focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                        sideTab === tab.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" /> {tab.label}
                    </button>
                  );
                })}
              </div>

              <div
                id="panel-fan-right"
                role="tabpanel"
                aria-labelledby={`tab-${sideTab}`}
              >
                {sideTab === 'predict' && (
                  <PredictionsPanel
                    matchId={matchId}
                    scoreboard={scoreboard}
                    leaderboard={leaderboard}
                    token={session?.token ?? null}
                    user={session?.user ?? null}
                    onRequireAuth={() => setAuthOpen(true)}
                  />
                )}
                {sideTab === 'chat' && (
                  <FanChatPanel
                    matchId={matchId}
                    messages={chatMessages}
                    token={session?.token ?? null}
                    user={session?.user ?? null}
                    onRequireAuth={() => setAuthOpen(true)}
                  />
                )}
                {sideTab === 'ask' && <AskMatchPanel matchId={matchId} />}
              </div>
            </div>
          </div>
        ) : (
          <div>
            {mobileTab === 'feed' && <LiveFeedPanel balls={balls} summaries={summaries} loading={loading} />}
            {mobileTab === 'scorecard' && <ScorecardPanel stats={stats} balls={balls} loading={loading} />}
            {mobileTab === 'predict' && (
              <PredictionsPanel
                matchId={matchId}
                scoreboard={scoreboard}
                leaderboard={leaderboard}
                token={session?.token ?? null}
                user={session?.user ?? null}
                onRequireAuth={() => setAuthOpen(true)}
              />
            )}
            {mobileTab === 'chat' && (
              <FanChatPanel
                matchId={matchId}
                messages={chatMessages}
                token={session?.token ?? null}
                user={session?.user ?? null}
                onRequireAuth={() => setAuthOpen(true)}
              />
            )}
            {mobileTab === 'ask' && <AskMatchPanel matchId={matchId} />}
          </div>
        )}
      </main>

      {/* Mobile Bottom Nav */}
      <nav
        aria-label="Mobile sections"
        className="fixed bottom-0 inset-x-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur-md lg:hidden shadow-[0_-4px_16px_rgba(0,0,0,0.04)]"
      >
        <div className="grid grid-cols-5">
          {[
            { id: 'feed' as const, label: 'Live', icon: Radio },
            { id: 'scorecard' as const, label: 'Stats', icon: ClipboardList },
            { id: 'predict' as const, label: 'Predict', icon: Trophy },
            { id: 'chat' as const, label: 'Chat', icon: MessageSquare },
            { id: 'ask' as const, label: 'Ask AI', icon: Bot },
          ].map((item) => {
            const Icon = item.icon;
            const active = mobileTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setMobileTab(item.id)}
                className={`flex flex-col items-center justify-center gap-0.5 py-2.5 text-[11px] font-bold transition focus:outline-none focus:ring-2 focus:ring-inset focus:ring-emerald-500 ${
                  active ? 'text-emerald-700' : 'text-slate-400 hover:text-slate-700'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <AuthModal open={authOpen} onClose={() => setAuthOpen(false)} onSuccess={handleLoginSuccess} />
    </div>
  );
}
