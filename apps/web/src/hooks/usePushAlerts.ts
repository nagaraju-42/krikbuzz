import { useCallback, useEffect, useRef, useState } from 'react';
import type { BallEvent } from '@krikbuzz/shared';
import { api } from '../lib/api';

const PREF_KEY = 'krikbuzz_wicket_alerts_v1';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const output = new Uint8Array(new ArrayBuffer(rawData.length));
  for (let i = 0; i < rawData.length; i += 1) {
    output[i] = rawData.charCodeAt(i);
  }
  return output;
}

function bufferToBase64Url(buf: ArrayBuffer | null): string {
  if (!buf) return '';
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export interface WicketAlertBanner {
  seq: number;
  kind: 'wicket' | 'six';
  title: string;
  body: string;
}

export function usePushAlerts(matchId: string, balls: BallEvent[], token?: string) {
  const supported = typeof window !== 'undefined' && 'Notification' in window;
  const [enabled, setEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem(PREF_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [busy, setBusy] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [wicketToast, setWicketToast] = useState<WicketAlertBanner | null>(null);

  const hydratedSeqRef = useRef<number | null>(null);
  const notifiedSeqsRef = useRef<Set<number>>(new Set());

  const showNotice = useCallback((msg: string) => {
    setStatusNote(msg);
    setTimeout(() => {
      setStatusNote((prev) => (prev === msg ? null : prev));
    }, 4000);
  }, []);

  const toggleAlerts = useCallback(async () => {
    setBusy(true);
    try {
      if (enabled) {
        if ('serviceWorker' in navigator) {
          const reg = await navigator.serviceWorker.getRegistration();
          const existing = await reg?.pushManager?.getSubscription();
          if (existing) {
            await api.unsubscribePush(matchId, existing.endpoint).catch(() => {});
            await existing.unsubscribe().catch(() => {});
          }
        }
        setEnabled(false);
        localStorage.setItem(PREF_KEY, 'false');
        showNotice('Wicket & six alerts paused');
        return;
      }

      if (supported && Notification.permission === 'default') {
        const perm = await Notification.requestPermission();
        if (perm === 'denied') {
          showNotice('Browser notifications blocked — using in-app wicket & six alerts instead');
        }
      }

      // Attempt full VAPID Web Push registration when service worker + server key are ready.
      if ('serviceWorker' in navigator && 'PushManager' in window) {
        try {
          const keyInfo = await api.getPushPublicKey(matchId);
          if (keyInfo.enabled && keyInfo.publicKey) {
            const reg = await navigator.serviceWorker.ready;
            let sub = await reg.pushManager.getSubscription();
            if (!sub) {
              sub = await reg.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: urlBase64ToUint8Array(keyInfo.publicKey),
              });
            }
            const p256dh = bufferToBase64Url(sub.getKey('p256dh'));
            const auth = bufferToBase64Url(sub.getKey('auth'));
            if (p256dh && auth) {
              await api.subscribePush(matchId, { endpoint: sub.endpoint, keys: { p256dh, auth } }, token);
            }
          }
        } catch {
          // Graceful fallback: live WebSocket wicket listener below still triggers notifications.
        }
      }

      setEnabled(true);
      localStorage.setItem(PREF_KEY, 'true');
      showNotice('Alerts active for wickets & sixes');
    } finally {
      setBusy(false);
    }
  }, [enabled, matchId, showNotice, supported, token]);

  // Trigger instant notification on newly arriving live wickets or sixes without re-alerting replay history.
  useEffect(() => {
    if (balls.length === 0) return;
    const latest = balls[balls.length - 1];
    if (!latest) return;

    if (hydratedSeqRef.current === null) {
      hydratedSeqRef.current = latest.seq;
      return;
    }

    const isSix = !latest.isWicket && latest.batsmanRuns === 6;
    if (!enabled || (!latest.isWicket && !isSix) || latest.seq <= hydratedSeqRef.current) {
      hydratedSeqRef.current = Math.max(hydratedSeqRef.current, latest.seq);
      return;
    }

    hydratedSeqRef.current = latest.seq;
    if (notifiedSeqsRef.current.has(latest.seq)) return;
    notifiedSeqsRef.current.add(latest.seq);

    const kind = latest.isWicket ? 'wicket' : 'six';
    const title = latest.isWicket
      ? `WICKET! ${latest.batter} OUT (${latest.totalRuns}/${latest.wickets})`
      : `SIX! ${latest.batter} smashes 6! (${latest.totalRuns}/${latest.wickets})`;
    const body = latest.isWicket
      ? `${latest.oversDisplay} ov: ${latest.bowler} strikes (${latest.wicketType || 'out'})!`
      : `${latest.oversDisplay} ov: ${latest.batter} launches ${latest.bowler} into the stands!`;
    setWicketToast({ seq: latest.seq, kind, title, body });
    const clearTimer = setTimeout(() => {
      setWicketToast((prev) => (prev?.seq === latest.seq ? null : prev));
    }, 5500);

    if (supported && Notification.permission === 'granted' && document.visibilityState === 'hidden') {
      if ('serviceWorker' in navigator) {
        void navigator.serviceWorker.ready
          .then((reg) =>
            reg.showNotification(title, {
              body,
              icon: '/icon.svg',
              tag: `krikbuzz-${kind}-${latest.seq}`,
            })
          )
          .catch(() => new Notification(title, { body }));
      } else {
        new Notification(title, { body });
      }
    }

    return () => clearTimeout(clearTimer);
  }, [balls, enabled, supported]);

  return {
    alertsEnabled: enabled,
    alertsBusy: busy,
    alertStatusNote: statusNote,
    wicketToast,
    dismissWicketToast: () => setWicketToast(null),
    toggleAlerts,
  };
}
