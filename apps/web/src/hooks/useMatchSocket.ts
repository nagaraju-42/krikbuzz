import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BallEvent,
  ChatMessage,
  InningsSummaryRecord,
  LeaderboardEntry,
  MatchSummary,
  ScoreboardSnapshot,
  WsOutgoingMessage,
} from '@krikbuzz/shared';
import { api, type GroundedStatsResponse } from '../lib/api';
import { loadOfflineSnapshot, saveOfflineSnapshot } from '../lib/offlineCache';

export type WsStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

interface MatchSocketState {
  match: MatchSummary | null;
  scoreboard: ScoreboardSnapshot | null;
  balls: BallEvent[];
  stats: GroundedStatsResponse | null;
  leaderboard: LeaderboardEntry[];
  chatMessages: ChatMessage[];
  summaries: InningsSummaryRecord[];
  wsStatus: WsStatus;
  lastSeq: number;
  loading: boolean;
  error: string | null;
  isOfflineCached: boolean;
  cachedSavedAt: string | null;
  catchupNotice: string | null;
  simulatedOffline: boolean;
  toggleSimulatedOffline: () => void;
  refreshNow: () => void;
}

export function useMatchSocket(matchId: string, options?: { watchStats?: boolean }): MatchSocketState {
  const watchStats = Boolean(options?.watchStats);
  const initialCache = loadOfflineSnapshot(matchId);
  const [match, setMatch] = useState<MatchSummary | null>(initialCache?.match ?? null);
  const [scoreboard, setScoreboard] = useState<ScoreboardSnapshot | null>(initialCache?.scoreboard ?? null);
  const [balls, setBalls] = useState<BallEvent[]>(initialCache?.balls ?? []);
  const [stats, setStats] = useState<GroundedStatsResponse | null>(initialCache?.stats ?? null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>(initialCache?.leaderboard ?? []);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [summaries, setSummaries] = useState<InningsSummaryRecord[]>(initialCache?.summaries ?? []);
  const [wsStatus, setWsStatus] = useState<WsStatus>(
    typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'connecting'
  );
  const [lastSeq, setLastSeq] = useState(initialCache?.lastSeq ?? 0);
  const [loading, setLoading] = useState(!initialCache);
  const [error, setError] = useState<string | null>(null);
  const [browserOffline, setBrowserOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [cachedSavedAt, setCachedSavedAt] = useState<string | null>(initialCache?.savedAt ?? null);
  const [simulatedOffline, setSimulatedOffline] = useState(false);
  const [hydratedOnce, setHydratedOnce] = useState(Boolean(initialCache));
  const [catchupNotice, setCatchupNotice] = useState<string | null>(null);

  const lastSeqRef = useRef(initialCache?.lastSeq ?? 0);
  const reconnectAttemptRef = useRef(0);
  const wsRef = useRef<WebSocket | null>(null);
  const latestBallRef = useRef<BallEvent | null>(
    initialCache?.balls?.length ? initialCache.balls[initialCache.balls.length - 1] : null
  );
  const lastStatsSeqRef = useRef(0);
  const disconnectedAtSeqRef = useRef<number | null>(null);
  const pendingCatchupRef = useRef(false);
  const catchupCountRef = useRef(0);
  const catchupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const hydrate = useCallback(async () => {
    if (!loadOfflineSnapshot(matchId)) {
      setLoading(true);
    }
    setError(null);
    try {
      const { matches } = await api.getMatches();
      const active = matches.find((m) => m.id === matchId) ?? matches[0] ?? null;
      const recentSince = active ? Math.max(0, active.lastSeq - 300) : 0;

      const [
        { balls: initialBalls },
        { stats: initialStats },
        { leaderboard: lb },
        { messages },
        { summaries: sumList },
      ] = await Promise.all([
        api.getBalls(matchId, recentSince),
        api.getStats(matchId),
        api.getLeaderboard(matchId),
        api.getChat(matchId),
        api.getSummaries(matchId),
      ]);

      setMatch(active);
      setScoreboard(active?.scoreboard ?? null);
      const bounded = initialBalls.slice(-300);
      latestBallRef.current = bounded.length > 0 ? bounded[bounded.length - 1] : null;
      setBalls(bounded);
      setStats(initialStats);
      setLeaderboard(lb);
      setChatMessages(messages);
      setSummaries(sumList);

      const latest = initialBalls.length > 0 ? initialBalls[initialBalls.length - 1].seq : active?.lastSeq ?? 0;
      lastSeqRef.current = latest;
      lastStatsSeqRef.current = latest;
      setLastSeq(latest);
      setCachedSavedAt(new Date().toISOString());
    } catch (err) {
      const cached = loadOfflineSnapshot(matchId);
      if (cached) {
        // Keep serving the cached offline scorecard gracefully instead of blocking the UI
        setMatch(cached.match);
        setScoreboard(cached.scoreboard);
        setBalls(cached.balls.slice(-300));
        setStats(cached.stats);
        setLeaderboard(cached.leaderboard);
        setSummaries(cached.summaries);
        setLastSeq(cached.lastSeq);
        setCachedSavedAt(cached.savedAt);
        lastSeqRef.current = cached.lastSeq;
      } else {
        setError(err instanceof Error ? err.message : 'Failed to load match data');
      }
    } finally {
      setLoading(false);
      setHydratedOnce(true);
    }
  }, [matchId]);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  useEffect(() => {
    const onOnline = () => {
      setBrowserOffline(false);
      void hydrate();
    };
    const onOffline = () => {
      setBrowserOffline(true);
      setWsStatus('offline');
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [hydrate]);

  // Persist scorecard & recent deliveries locally for offline PWA viewing
  useEffect(() => {
    if (!scoreboard) return;
    const nowIso = new Date().toISOString();
    saveOfflineSnapshot(matchId, {
      match,
      scoreboard,
      balls,
      stats,
      leaderboard,
      summaries,
      lastSeq,
      savedAt: nowIso,
    });
    setCachedSavedAt(nowIso);
  }, [matchId, match, scoreboard, balls, stats, leaderboard, summaries, lastSeq]);

  useEffect(() => {
    if (!hydratedOnce) return;
    if (simulatedOffline || browserOffline) {
      if (disconnectedAtSeqRef.current === null) {
        disconnectedAtSeqRef.current = lastSeqRef.current;
      }
      pendingCatchupRef.current = true;
      catchupCountRef.current = 0;
      wsRef.current?.close();
      wsRef.current = null;
      setWsStatus('offline');
      return;
    }

    let unmounted = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (unmounted) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const since = lastSeqRef.current;
      const url = `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`;
      setWsStatus(reconnectAttemptRef.current > 0 ? 'reconnecting' : 'connecting');

      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        if (unmounted) return;
        reconnectAttemptRef.current = 0;
        setWsStatus('live');

        if (pendingCatchupRef.current) {
          const dropSeq = disconnectedAtSeqRef.current ?? since;
          if (settleTimer) clearTimeout(settleTimer);
          settleTimer = setTimeout(() => {
            if (unmounted) return;
            const missed = catchupCountRef.current;
            pendingCatchupRef.current = false;
            disconnectedAtSeqRef.current = null;
            catchupCountRef.current = 0;

            const msg =
              missed > 0
                ? `Reconnected · Caught up +${missed} missed ball${missed === 1 ? '' : 's'} cleanly via ?since=${dropSeq}`
                : `Reconnected · Live stream synced at #${lastSeqRef.current}`;
            setCatchupNotice(msg);
            if (catchupTimerRef.current) clearTimeout(catchupTimerRef.current);
            catchupTimerRef.current = setTimeout(() => {
              setCatchupNotice((prev) => (prev === msg ? null : prev));
            }, 4500);
          }, 450);
        }
      };

      ws.onmessage = (event) => {
        if (unmounted) return;
        let msg: WsOutgoingMessage;
        try {
          msg = JSON.parse(String(event.data)) as WsOutgoingMessage;
        } catch {
          return;
        }

        if (msg.type === 'ball') {
          if (
            pendingCatchupRef.current &&
            disconnectedAtSeqRef.current !== null &&
            msg.seq > disconnectedAtSeqRef.current
          ) {
            catchupCountRef.current += 1;
          }
          lastSeqRef.current = Math.max(lastSeqRef.current, msg.seq);
          latestBallRef.current = msg.ball;
          setLastSeq(lastSeqRef.current);
          setScoreboard(msg.scoreboard);
          setBalls((prev) => {
            if (prev.some((b) => b.seq === msg.ball.seq)) return prev;
            const next = [...prev, msg.ball];
            // Keep UI memory bounded while keeping full current innings
            return next.length > 300 ? next.slice(-300) : next;
          });
        } else if (msg.type === 'commentary') {
          setBalls((prev) =>
            prev.map((b) => (b.seq === msg.seq ? { ...b, commentary: msg.commentary } : b))
          );
        } else if (msg.type === 'leaderboard') {
          setLeaderboard(msg.leaderboard);
        } else if (msg.type === 'chat') {
          setChatMessages((prev) => {
            if (prev.some((m) => m.id === msg.message.id)) return prev;
            return [...prev.slice(-99), msg.message];
          });
        } else if (msg.type === 'innings_summary') {
          setSummaries((prev) => {
            const filtered = prev.filter(
              (s) => !(s.cycle === msg.summary.cycle && s.innings === msg.summary.innings)
            );
            return [...filtered, msg.summary].sort((a, b) => a.innings - b.innings);
          });
        } else if (msg.type === 'match_state') {
          setScoreboard(msg.scoreboard);
          setMatch((prev) => (prev ? { ...prev, status: msg.status, scoreboard: msg.scoreboard } : prev));
        }
      };

      ws.onclose = () => {
        if (unmounted || simulatedOffline) return;
        if (disconnectedAtSeqRef.current === null) {
          disconnectedAtSeqRef.current = lastSeqRef.current;
        }
        pendingCatchupRef.current = true;
        reconnectAttemptRef.current += 1;
        const baseDelay = Math.min(8000, 800 * Math.pow(1.6, reconnectAttemptRef.current - 1));
        const delayMs = Math.round(baseDelay * (0.8 + Math.random() * 0.4));
        setWsStatus('reconnecting');
        reconnectTimer = setTimeout(connect, delayMs);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();

    return () => {
      unmounted = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (settleTimer) clearTimeout(settleTimer);
      wsRef.current?.close();
    };
  }, [matchId, hydratedOnce, simulatedOffline, browserOffline]);

  // Refresh /stats only when the Scorecard view is open, or on wickets / end-of-over milestones.
  useEffect(() => {
    if (lastSeq === 0 || lastSeq === lastStatsSeqRef.current) return;
    const latest = latestBallRef.current;
    const isMilestone =
      !latest ||
      latest.isWicket ||
      (latest.isLegal && latest.oversDisplay.endsWith('.0'));
    if (!watchStats && !isMilestone) return;

    let active = true;
    lastStatsSeqRef.current = lastSeq;
    api
      .getStats(matchId)
      .then((res) => {
        if (active) setStats(res.stats);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [matchId, lastSeq, watchStats]);

  const toggleSimulatedOffline = useCallback(() => {
    setSimulatedOffline((v) => !v);
  }, []);

  return {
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
    isOfflineCached: (browserOffline || simulatedOffline) && Boolean(scoreboard),
    cachedSavedAt,
    catchupNotice,
    simulatedOffline,
    toggleSimulatedOffline,
    refreshNow: () => void hydrate(),
  };
}
