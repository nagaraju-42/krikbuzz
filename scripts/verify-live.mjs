import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');

const base = (process.argv[2] || process.env.TARGET_URL || 'http://127.0.0.1:3001').replace(/\/+$/, '');
const wsBase = base.replace(/^http/i, 'ws') + '/ws';

async function main() {
  console.log(`\n[verify-live] Checking all contract & bonus checks against ${base}`);

  // 1. Health & Details
  const hRes = await fetch(`${base}/api/health`);
  assert.equal(hRes.status, 200);
  assert.deepEqual(await hRes.json(), { status: 'ok' });

  const details = await (await fetch(`${base}/api/health/details`)).json();
  console.log('[verify-live] 1/9 Health OK:', details);

  // 2. Auth signup (forced fan role) & login
  const email = `verify_${Date.now()}@example.com`;
  const password = 'Password123!';
  const signup = await fetch(`${base}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, name: 'Live Verifier', role: 'admin' }),
  });
  assert.equal(signup.status, 201);
  const sData = await signup.json();
  assert.equal(sData.user.role, 'fan');

  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 200);
  const token = (await login.json()).token;
  console.log('[verify-live] 2/9 Auth & role enforcement OK');

  // 3. Admin-only /simulate guard
  const unauthSim = await fetch(`${base}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(unauthSim.status, 401);

  const fanSim = await fetch(`${base}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: '{}',
  });
  assert.equal(fanSim.status, 403);
  console.log('[verify-live] 3/9 Simulate 401/403 guards OK');

  // 4. Matches, balls replay & stats
  const { matches } = await (await fetch(`${base}/api/matches`)).json();
  const demo = matches.find((m) => m.id === 'demo');
  assert.ok(demo, 'demo match missing');

  const replaySince = Math.max(0, demo.lastSeq - 3);
  const { balls } = await (await fetch(`${base}/api/matches/demo/balls?since=${replaySince}`)).json();
  assert.ok(balls.length > 0 && balls.every((b) => b.seq > replaySince));

  const statsRes = await fetch(`${base}/api/matches/demo/stats`);
  assert.equal(statsRes.status, 200);
  console.log(`[verify-live] 4/9 Matches/balls/stats OK (tip seq=${demo.lastSeq})`);

  // 5. Predictions locking, single-entry, leaderboard
  const nextOver = demo.scoreboard.nextPredictableOver;
  if (nextOver) {
    const p1 = await fetch(`${base}/api/matches/demo/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ innings: demo.currentInnings, over: nextOver, bucket: '6-10' }),
    });
    assert.ok([201, 409].includes(p1.status));
    if (p1.status === 201) {
      const pDup = await fetch(`${base}/api/matches/demo/predictions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ innings: demo.currentInnings, over: nextOver, bucket: '0-5' }),
      });
      assert.equal(pDup.status, 409);
    }
  }
  const lb = await fetch(`${base}/api/matches/demo/leaderboard`);
  assert.equal(lb.status, 200);
  console.log('[verify-live] 5/9 Predictions & leaderboard OK');

  // 6. Chat AI moderation (422) & rate limit (429 across cluster hubs)
  const abuse = await fetch(`${base}/api/matches/demo/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ text: 'kill yourself idiot' }),
  });
  assert.equal(abuse.status, 422);

  const burstStatuses = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      fetch(`${base}/api/matches/demo/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ text: `Live cheer #${i + 1}` }),
      }).then((r) => r.status)
    )
  );
  assert.ok(burstStatuses.includes(429), `Expected 429 in burst [${burstStatuses.join(',')}]`);
  console.log(`[verify-live] 6/9 Chat 422 & cluster 429 OK (${burstStatuses.join(',')})`);

  // 7. Ask-the-Match grounded + refusal
  const askOk = await (
    await fetch(`${base}/api/matches/demo/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Who is the top scorer?' }),
    })
  ).json();
  assert.ok(typeof askOk.answer === 'string' && askOk.answer.length > 5);

  const askRefuse = await (
    await fetch(`${base}/api/matches/demo/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'What is the weather in Mumbai?' }),
    })
  ).json();
  assert.match(askRefuse.answer, /cannot|only|not/i);
  console.log('[verify-live] 7/9 Ask-the-Match grounded & refusal OK');

  // 8. G2 summary + PWA & Web Push bonus endpoints
  const sum = await fetch(`${base}/api/matches/demo/summary`);
  assert.equal(sum.status, 200);
  const pushKey = await (await fetch(`${base}/api/matches/demo/push/public-key`)).json();
  const swRes = await fetch(`${base}/sw.js`);
  const manifestRes = await fetch(`${base}/manifest.webmanifest`);
  assert.equal(swRes.status, 200);
  assert.equal(manifestRes.status, 200);
  console.log(`[verify-live] 8/9 Bonus PWA & Push OK (pushEnabled=${pushKey.enabled})`);

  // 9. WS ?since= ordered replay check
  const wsSince = Math.max(0, demo.lastSeq - 2);
  const replayed = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBase}?matchId=demo&since=${wsSince}`);
    const seqs = [];
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error(`WS replay timeout (got ${seqs.length})`));
    }, 8000);
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'ball' && typeof msg.seq === 'number') {
        seqs.push(msg.seq);
        if (seqs.length >= 2) {
          clearTimeout(timer);
          ws.close();
          resolve(seqs);
        }
      }
    });
    ws.on('error', reject);
  });
  for (let i = 1; i < replayed.length; i += 1) {
    assert.ok(replayed[i] > replayed[i - 1], 'WS seqs must be strictly increasing');
  }
  console.log(`[verify-live] 9/9 WS ?since=${wsSince} ordered replay OK: [${replayed.join(', ')}]\n`);
}

main().catch((err) => {
  console.error('[verify-live] FAILED:', err);
  process.exit(1);
});
