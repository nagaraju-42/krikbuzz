# Krikbuzz Live — Architecture

## 1. System Overview

Krikbuzz Live is structured as a single-origin TypeScript monorepo (`packages/shared`, `apps/server`, and `apps/web`) backed by Supabase (Auth + PostgreSQL), optional Redis Pub/Sub (`ioredis`) for multi-instance WebSocket fan-out, and Google Gemini AI Studio for commentary, moderation, Q&A, and innings highlights.

```mermaid
flowchart LR
  Client["Mobile / Desktop PWA (React + Vite)"]
  Proxy["Reverse Proxy / Port Entry (cluster.ts)"]
  Hub1["Node Worker hub-1 (REST + /ws + T20 Simulator)"]
  Hub2["Node Worker hub-2 (REST + /ws)"]
  Redis["Redis Pub/Sub (Upstash / ioredis)"]
  Supabase["Supabase (PostgreSQL + Auth + RLS)"]
  Gemini["Gemini AI Studio (REST API)"]

  Client -- "HTTPS /api/* & WSS /ws?matchId=...&since=..." --> Proxy
  Proxy --> Hub1
  Proxy --> Hub2
  Hub1 <-- "events & viewer presence" --> Redis
  Hub2 <-- "events & viewer presence" --> Redis
  Hub1 -- "append_ball RPC / queries / JWT auth" --> Supabase
  Hub2 -- "queries / JWT auth" --> Supabase
  Hub1 -- "async commentary / ask / moderation" --> Gemini
  Hub2 -- "ask / moderation" --> Gemini
```

Why one origin matters: Automated evaluation hits a single public URL for both REST calls (`/api/health`, `/api/matches`, etc.) and raw WebSocket upgrades (`/ws?matchId=demo&since=<seq>`). Serving the static frontend, REST API, and `/ws` from the same Node HTTP server avoids CORS complexity and prevents serverless WebSocket proxy drops.

---

## 2. Data Model (Supabase PostgreSQL)

Defined in `supabase/migrations/001_init.sql` with Row-Level Security enabled on all tables:

- **`profiles`** (`id`, `email`, `name`, `role`: `'fan' | 'admin'`): Linked 1-to-1 with `auth.users`. Public signup always inserts `'fan'`; role enforcement happens strictly server-side.
- **`matches`** (`id`, `status`, `overs_per_innings`, `current_cycle`, `current_innings`, `batting_team`, `bowling_team`, `target_runs`, `last_seq`): Holds match state and the monotonic `last_seq` counter.
- **`balls`** (`match_id`, `cycle`, `seq`, `innings`, `over_number`, `ball_in_over`, `overs_display`, `runs`, `batsman_runs`, `extras`, `extra_type`, `is_legal`, `is_wicket`, `batter`, `non_striker`, `bowler`, `total_runs`, `wickets`, `commentary`): Unique `(match_id, seq)` guarantees ordered replay.
  - **Monotonic `seq` across `demo` loops:** When a 20-over match completes and loops back to `0/0 (0.0)`, `current_cycle` increments while `seq` keeps climbing forever so `?since=<seq>` never breaks. Old cycles (`cycle < current_cycle - 2`) are automatically pruned in the background on cycle rollover so free-tier Postgres storage and `?since=0` reads stay fast and small through Jan 31.
  - **Atomic sequencing (`append_ball` RPC):** Locks the `matches` row `FOR UPDATE`, increments `last_seq`, and inserts the delivery inside one transaction.
- **`predictions`** (`match_id`, `cycle`, `user_id`, `innings`, `over_number`, `bucket`, `actual_runs`, `points`, `scored`): `UNIQUE (match_id, cycle, user_id, innings, over_number)` prevents double predictions at the database level.
- **`chat_messages`**, **`innings_summaries`** (`UNIQUE (match_id, cycle, innings)`), and **`push_subscriptions`**.

---

## 3. Reconnect Replay Algorithm (`/ws?matchId=<id>&since=<seq>`)

When a fan loses mobile network at `seq = 12` and reconnects with `/ws?matchId=demo&since=12`, there is a classic race condition: a live ball (`#14`) can fire *while* the server is reading missed balls (`#13`) from Postgres.

How `MatchWsHub` (`apps/server/src/ws/hub.ts`) prevents gaps, duplicates, and out-of-order frames:
1. Register the socket in the match room **synchronously before any `await`** in `replaying = true` state.
2. Any live ball emitted during the DB read is queued into `session.pendingLive` instead of sent immediately.
3. Flush a brief `15ms` handshake window when `?since=` is present (prevents TCP packet coalescing on fast loopback clients) and query `balls WHERE seq > since ORDER BY seq ASC`.
4. Send DB missed balls in order, updating `session.lastSentSeq`.
5. Sort `session.pendingLive` by `seq`, send only items with `seq > session.lastSentSeq`, clear the buffer, and set `replaying = false`.

---

## 4. Stopping the AI from Inventing Stats (`POST /api/matches/:id/ask`)

`askTheMatch` (`apps/server/src/ai/askMatch.ts`) enforces four guardrails:
1. **Aggregate from DB truth first (`matchStats.ts`):** TypeScript computes exact batting/bowling figures, boundaries, extras, and fall of wickets from stored deliveries (`balls`) before any LLM call.
2. **Scope pre-filter:** Questions about weather, toss, pitch reports, career averages, or future winners are refused upfront because those fields do not exist in our match tables.
3. **Strict JSON prompt at `temperature: 0`:** Gemini receives only `MATCH_FACTS_JSON` and must return `{"answerable": boolean, "answer": string}`.
4. **Numeric grounding audit:** `passesNumericGroundingAudit` extracts every number from Gemini's answer and verifies it exists in `MATCH_FACTS_JSON`. If the model fabricates any ungrounded number (e.g., a career average), the answer is rejected and replaced by a deterministic facts-only response.

Non-blocking commentary (`commentary.ts`) runs fire-and-forget *after* `hub.broadcastBall` so LLM latency never delays the <1s live ball stream.

---

## 5. Multi-Instance Scaling & Key Trade-Offs

- **Redis Pub/Sub (`G1`):** `RedisPubSubBus` (`apps/server/src/ws/pubsub.ts`) syncs balls, chat, and leaderboards across multiple Node hubs (`cluster.ts` runs `hub-1` + `hub-2` on one host or across separate containers). Nodes exchange lightweight presence flips (`0 <-> >=1` local clients) so idle overnight loops spend zero Redis `PUBLISH` commands on free tiers.
- **Trade-offs made:**
  - **Custom Express + `ws` vs Supabase Realtime:** Supabase Realtime uses Phoenix channel frames rather than raw `/ws?matchId=<id>&since=<seq>` JSON frames (`{"type":"ball","seq":...}`). Keeping Supabase for Auth/Postgres and Node `ws` for `/ws` satisfies the exact contract while staying on ₹0 hosting.
  - **Shared Redis sliding-window rate limiter with in-memory fallback (`apps/server/src/middleware/rateLimit.ts`):** When `REDIS_URL` is configured across `hub-1` and `hub-2`, `SlidingWindowRateLimiter` executes an atomic Lua sorted-set script (`ZREMRANGEBYSCORE` + `ZCARD` + `ZADD` + `PEXPIRE`) so `5 msgs / 10s` (`429`) holds cluster-wide, only using Redis when a user posts chat (and falling back cleanly to local `Map` memory in tests/single-node dev).

---

## 6. What Breaks First at 100,000 Concurrent Fans?

If 100,000 fans open the live match simultaneously, here is what fails in order and how we scale past it:

1. **Single Node process file descriptors, event-loop JSON serialization & outbound bandwidth (breaks first around ~5k–15k sockets/process):**
   - Calling `JSON.stringify` and `ws.send` in a loop across 100k sockets saturates one CPU core and memory buffers.
   - **Fix:** Shard WebSocket edges behind an L4/L7 load balancer (10–20 edge WS pods, ~5k–10k sockets each), serialize each ball frame **once** per hub before writing, and fan out via Redis Pub/Sub or NATS/Kafka.
2. **Thundering-herd reconnect storms after brief stadium/CDN blips:**
   - If 100k fans drop and reconnect at the exact same second with `?since=<seq>`, running 100k `SELECT * FROM balls WHERE seq > ...` queries against Postgres will exhaust DB connections and CPU.
   - **Fix:** Serve `?since=<seq>` replay from a shared **Redis cache / ring buffer** of the last ~250 balls per match (only hitting Postgres read-replicas for deep history) + jittered exponential backoff on client reconnects.
3. **Database write & leaderboard read amplification:**
   - Running `SELECT ... JOIN profiles` on `predictions` for every fan reload or over completion slows Postgres.
   - **Fix:** Compute leaderboard scores in a background worker on over-end, cache top-100 leaderboard JSON in Redis with a 2–5s TTL, and batch writes.
4. **LLM rate limits on chat moderation & Ask-the-Match:**
   - At 100k viewers, chat spikes and repeated `/ask` queries ("who is top scorer?") would instantly hit Gemini API RPM/RPD limits.
   - **Fix:** Normalize and cache `/ask` responses per `(matchId, lastSeq, normalizedQuestion)` in Redis, run fast local toxicity classification (`ONNX`/regex/Perspective) before escalating ambiguous chat messages to an LLM, and push moderation checks into a worker queue if needed.

---

## 7. Bonus Enhancements (Offline PWA, Push Wickets & Sixes, Voice Q&A)

- **Offline PWA Scorecard (`apps/web/public/sw.js` & `offlineCache.ts`):** Pre-caches the Vite shell, caches GET match/ball/stats/leaderboard responses network-first, persists the latest live snapshot in `localStorage`, and automatically resumes `/ws?since=<lastSeq>` once back online.
- **Web Push Wicket & Six Alerts (`apps/server/src/notifications/webPush.ts`):** Uses `web-push` with VAPID keys to dispatch background notifications on wickets and sixes (`batsmanRuns === 6`) while pruning `404`/`410` revoked browser endpoints automatically.
- **Voice "Ask the Match" (`AskMatchPanel.tsx`):** Pairs Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`) with `speechSynthesis` so fans can ask match questions hands-free and hear strictly DB-grounded answers read aloud.
