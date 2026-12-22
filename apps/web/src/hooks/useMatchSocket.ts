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
  simulatedOffline: boolean;
  toggleSimulatedOffline: () => void;
  refreshNow: () => void;
}

export function useMatchSocket(matchId: string): MatchSocketState {
  const [match, setMatch] = useState<MatchSummary | null>(null);
  const [scoreboard, setScoreboard] = useState<ScoreboardSnapshot | null>(null);
  const [balls, setBalls] = useState<BallEvent[]>([]);
  const [stats, setStats] = useState<GroundedStatsResponse | null>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [summaries, setSummaries] = useState<InningsSummaryRecord[]>([]);
  const [wsStatus, setWsStatus] = useState<WsStatus>('connecting');
  const [lastSeq, setLastSeq] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [simulatedOffline, setSimulatedOffline] = useState(false);

  const lastSeqRef = useRef(0);
  const reconnectAttemptRef = useRef(0);
  const wsRef = useRef<WebSocket | null>(null);

  const hydrate = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [
        { matches },
        { balls: initialBalls },
        { stats: initialStats },
        { leaderboard: lb },
        { messages },
        { summaries: sumList },
      ] = await Promise.all([
        api.getMatches(),
        api.getBalls(matchId, 0),
        api.getStats(matchId),
        api.getLeaderboard(matchId),
        api.getChat(matchId),
        api.getSummaries(matchId),
      ]);

      const active = matches.find((m) => m.id === matchId) ?? matches[0] ?? null;
      setMatch(active);
      setScoreboard(active?.scoreboard ?? null);
      setBalls(initialBalls);
      setStats(initialStats);
      setLeaderboard(lb);
      setChatMessages(messages);
      setSummaries(sumList);

      const latest = initialBalls.length > 0 ? initialBalls[initialBalls.length - 1].seq : active?.lastSeq ?? 0;
      lastSeqRef.current = latest;
      setLastSeq(latest);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load match data');
    } finally {
      setLoading(false);
    }
  }, [matchId]);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  useEffect(() => {
    if (simulatedOffline) {
      wsRef.current?.close();
      wsRef.current = null;
      setWsStatus('offline');
      return;
    }

    let unmounted = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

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
          lastSeqRef.current = Math.max(lastSeqRef.current, msg.seq);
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
        reconnectAttemptRef.current += 1;
        const delayMs = Math.min(8000, 800 * Math.pow(1.6, reconnectAttemptRef.current - 1));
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
      wsRef.current?.close();
    };
  }, [matchId, simulatedOffline]);

  // Keep cached batting/bowling scorecard in sync whenever a new ball arrives.
  useEffect(() => {
    if (lastSeq === 0) return;
    let active = true;
    api
      .getStats(matchId)
      .then((res) => {
        if (active) setStats(res.stats);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [matchId, lastSeq]);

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
    simulatedOffline,
    toggleSimulatedOffline,
    refreshNow: () => void hydrate(),
  };
}
