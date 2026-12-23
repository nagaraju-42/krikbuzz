import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');

const targetHttp = (process.argv[2] || process.env.TARGET_URL || 'http://127.0.0.1:3001').replace(/\/+$/, '');
const targetWs = targetHttp.replace(/^http/i, 'ws') + '/ws';
const clientCount = Math.max(1, Number(process.env.CLIENTS || 50));
const adminEmail = process.env.SEED_ADMIN_EMAIL || 'admin@krikbuzz.live';
const adminPassword = process.env.SEED_ADMIN_PASSWORD || 'Admin@Krikbuzz123';

function waitForOpen(ws) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WS open timeout')), 10000);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function main() {
  console.log(`\n[load-test] Target: ${targetHttp} | Clients: ${clientCount}`);

  const healthRes = await fetch(`${targetHttp}/api/health`);
  const health = await healthRes.json();
  if (healthRes.status !== 200 || health.status !== 'ok') {
    throw new Error(`Unexpected /api/health response: ${healthRes.status} ${JSON.stringify(health)}`);
  }
  console.log('[load-test] 1/4 Health check passed:', health);

  const loginRes = await fetch(`${targetHttp}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: adminEmail, password: adminPassword }),
  });
  if (!loginRes.ok) {
    throw new Error(`Admin login failed (${loginRes.status}) — check SEED_ADMIN_* credentials`);
  }
  const { token } = await loginRes.json();

  // Pause background loop briefly so POST /simulate does not queue behind an earlier tick,
  // then always resume inside finally so the live demo continues uninterrupted.
  await fetch(`${targetHttp}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action: 'pause' }),
  });

  try {
    const matchesRes = await fetch(`${targetHttp}/api/matches`);
    const { matches } = await matchesRes.json();
    const demo = matches.find((m) => m.id === 'demo');
    if (!demo) throw new Error('demo match missing from /api/matches');
    const startSeq = demo.lastSeq || 0;

    // Connect all N sockets subscribed at current tip and buffer arrivals cleanly.
    const clients = [];
    for (let i = 0; i < clientCount; i += 1) {
      const ws = new WebSocket(`${targetWs}?matchId=demo&since=${startSeq}`);
      const client = { ws, arrivedAt: new Map(), waiters: new Map() };
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'ball' && typeof msg.seq === 'number') {
          const now = performance.now();
          client.arrivedAt.set(msg.seq, now);
          const w = client.waiters.get(msg.seq);
          if (w) {
            client.waiters.delete(msg.seq);
            w(now);
          }
        }
      });
      clients.push(client);
    }
    await Promise.all(clients.map((c) => waitForOpen(c.ws)));
    console.log(`[load-test] 2/4 Connected ${clientCount} WebSocket clients at seq=${startSeq}`);

    const waitForSeq = (client, idx, seq) => {
      const hit = client.arrivedAt.get(seq);
      if (hit !== undefined) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          client.waiters.delete(seq);
          reject(new Error(`Client #${idx} missed seq ${seq} within 5000ms`));
        }, 5000);
        client.waiters.set(seq, (ts) => {
          clearTimeout(timer);
          resolve(ts);
        });
      });
    };

    const stepStart = performance.now();
    const simRes = await fetch(`${targetHttp}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ action: 'step', runs: 4, isWicket: false }),
    });
    if (simRes.status !== 201) {
      throw new Error(`Simulate failed: ${simRes.status} ${await simRes.text()}`);
    }
    const simData = await simRes.json();
    const simDoneAt = performance.now();
    const targetSeq = simData.ball.seq;

    const arrivalTimestamps = await Promise.all(clients.map((c, idx) => waitForSeq(c, idx, targetSeq)));
    const minArrival = Math.min(...arrivalTimestamps);
    const maxArrival = Math.max(...arrivalTimestamps);
    const spreadMs = (maxArrival - minArrival).toFixed(1);
    const postBroadcastMs = Math.max(0, maxArrival - simDoneAt).toFixed(1);
    const e2eMs = (maxArrival - stepStart).toFixed(1);

    console.log(
      `[load-test] 3/4 ${clientCount}/${clientCount} received ball seq=${targetSeq} (hub spread ${spreadMs}ms, delta after HTTP 201 ${postBroadcastMs}ms, total w/ DB ${e2eMs}ms)`
    );
    if (Number(spreadMs) >= 1000 || Number(postBroadcastMs) >= 1000) {
      throw new Error(`SLA breach: fan-out spread ${spreadMs}ms / post-broadcast ${postBroadcastMs}ms >= 1000ms`);
    }

    for (const c of clients) c.ws.close();

    // Verify ?since= replay guarantees zero missed balls after a network drop.
    const dropSeq = targetSeq;
    const missedStepRes = await fetch(`${targetHttp}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ action: 'step', runs: 6, isWicket: false }),
    });
    const missedData = await missedStepRes.json();
    const missedSeq = missedData.ball.seq;

    const replayWs = new WebSocket(`${targetWs}?matchId=demo&since=${dropSeq}`);
    const replaySeqs = [];
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Reconnect missed seq ${missedSeq}; received [${replaySeqs.join(',')}]`)),
        5000
      );
      replayWs.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'ball' && typeof msg.seq === 'number') {
          replaySeqs.push(msg.seq);
          if (msg.seq >= missedSeq) {
            clearTimeout(timer);
            replayWs.close();
            resolve();
          }
        }
      });
    });
    console.log(
      `[load-test] 4/4 Reconnect ?since=${dropSeq} replayed seqs [${replaySeqs.join(', ')}] cleanly!\n`
    );
  } finally {
    await fetch(`${targetHttp}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: 'resume' }),
    }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('[load-test] FAILED:', err);
  process.exit(1);
});
