# Krikbuzz Live

A real-time cricket match centre built with TypeScript, Node.js (`Express` + native `ws`), Supabase, and React. It streams ball-by-ball updates for an always-running `demo` T20 match, catches reconnecting clients up from their last seen ball without skipping a delivery, and adds over predictions, fan chat, and AI match features.

## Feature status

- [x] **Auth & roles:** Supabase Auth signup/login with Bearer JWT checks and server-side `fan` / `admin` roles
- [x] **Live scoreboard & ball feed:** Sequenced deliveries (`seq`), legal-ball-only overs (wides/no-balls add runs without advancing overs), run rate, and looping `demo` T20 match
- [x] **WebSocket hub & replay:** Native `/ws?matchId=<id>&since=<seq>` fan-out and ordered reconnect catch-up
- [x] **Predictions & leaderboard:** Over-locking before ball 1, one prediction per fan per over, `10 / 3 / 0` scoring, and live leaderboard endpoints
- [x] **Fan chat & moderation baseline:** Realtime match chat, 5 messages / 10 seconds rate limiter (`429`), and baseline abuse block (`422`)
- [x] **Multi-instance WebSocket scaling (`G1`):** Redis Pub/Sub adapter (`ioredis`) and 2-worker cluster proxy (`npm run start:cluster --workspace=@krikbuzz/server`)
- [x] **Gemini AI features:** Non-blocking per-ball commentary, grounded "Ask the match" Q&A, AI chat moderation (`422`), and 3-highlight innings summaries (`G2`)
- [x] **Mobile-first React UI:** Responsive scoreboard with live crease figures, ball-by-ball feed with reconnect catch-up toast, scorecard with over-by-over scoring bars, predictions, moderated chat, Ask-the-Match, and admin controls
- [x] **Offline PWA scorecard (Bonus):** Web App Manifest, Service Worker app-shell/API caching, local scorecard snapshot, and automatic `?since=` catch-up on reconnect
- [x] **Web Push wicket & six alerts (Bonus):** VAPID push subscriptions (`GET /push/public-key`, `POST /push/subscribe`), background Service Worker notifications on wickets and sixes, and stale-endpoint cleanup
- [x] **Voice "Ask the match" (Bonus):** Web Speech API microphone input (`SpeechRecognition`) and optional spoken answer readback (`speechSynthesis`)
- [x] **Production deployment & load verification:** `Dockerfile`, `render.yaml` Blueprint, and 50-client live WebSocket `<1s` verifier (`scripts/load-test.mjs`)

## Setup

### 1. Prerequisites
- Node.js 20+ (tested on Node 22)
- A Supabase project

### 2. Environment variables
Copy `.env.example` to `.env` and fill in your Supabase keys:

```bash
cp .env.example .env
```

Check [.env.example](.env.example) for all variables (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET`, plus simulator settings).

### 3. Database schema & seed
Run the SQL in `supabase/migrations/001_init.sql` inside your Supabase SQL Editor, then install packages and seed the `demo` match + test users:

```bash
npm install
npm run seed
```

### 4. Run tests and start the server
Unit and contract tests run against an in-memory store so they don't touch your live database:

```bash
npm run build
npm test
npm run dev:server
```

To verify 50 concurrent WebSocket clients (`<1s` fan-out + `?since=` replay) or all live contract endpoints against a running local or deployed server:

```bash
node scripts/load-test.mjs http://127.0.0.1:3001
node scripts/verify-live.mjs http://127.0.0.1:3001
```

To deploy with Render Free (`render.yaml`) or Docker (`Dockerfile`), set your Supabase, Gemini, Redis (`REDIS_URL`), and optional VAPID (`npx web-push generate-vapid-keys`) keys and run:

```bash
npm run build
npm run start:cluster --workspace=@krikbuzz/server
```

## Test logins

Seeded via `npm run seed` (values can be changed in `.env`):

| Role  | Email               | Password          |
| ----- | ------------------- | ----------------- |
| Admin | `admin@krikbuzz.live` | `Admin@Krikbuzz123` |
| Fan   | `fan@krikbuzz.live`   | `Fan@Krikbuzz123`   |

## Current API & WebSocket routes

- `GET /api/health` -> `{ "status": "ok" }`
- `POST /api/auth/signup` `{ email, password, name }` -> `{ token, user }` (always assigns `fan`)
- `POST /api/auth/login` `{ email, password }` -> `{ token, user }`
- `GET /api/matches`
- `GET /api/matches/:id/balls?since=<seq>` -> `{ balls: [...] }`
- `POST /api/matches/:id/predictions` `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`)
- `GET /api/matches/:id/leaderboard`
- `GET /api/matches/:id/chat` & `POST /api/matches/:id/chat` `{ text }` (5 msgs / 10s limit + moderation)
- `POST /api/matches/:id/ask` `{ question }` -> `{ answer }`
- `GET /api/matches/:id/summary` & `GET /api/matches/:id/stats`
- `GET /api/matches/:id/push/public-key` & `POST /api/matches/:id/push/subscribe` (Web Push wicket alerts)
- `POST /api/matches/:id/simulate` (admin only)
- `WS /ws?matchId=<id>&since=<seq>` -> streams `{ type: "ball", seq, ... }`

## Docs

- [ARCHITECTURE.md](ARCHITECTURE.md) — system diagram, Supabase data model, reconnect replay design, AI grounding guardrails, and 100k-fan scaling trade-offs

## AI usage log

I used an AI coding assistant as a pair programmer while building this project—mainly for scaffolding the TypeScript workspace setup, drafting the initial SQL tables/RPC, and writing repetitive test cases.

Things I verified and debugged directly:
- Caught an issue where wides and no-balls could unlock or miscount overs, and added explicit `isLegal` tracking plus over-lock checks even when an over opens with a wide.
- Kept `balls.seq` strictly increasing across `demo` match resets using a `cycle` counter so reconnecting clients with `?since=<seq>` never break when a match loops.
- Fixed two real timing bugs in `MatchWsHub` found by my WebSocket tests: buffering live balls during async DB replay, and flushing the `101` handshake so fast loopback clients don't drop initial replayed frames.
- Fixed a `.env` path resolution issue in `apps/server/src/config/env.ts` when running npm workspace scripts from `apps/server`.
- Verified non-blocking commentary and numeric anti-hallucination guardrails using a delayed/rogue mock `LlmProvider` in `apps/server/tests/contract.ai.test.ts`.
- Caught a subtle split-rate-limit bug when running 2 cluster workers (`hub-1` and `hub-2`), and moved chat & Q&A throttling into an atomic Redis Lua sorted-set window in `apps/server/src/middleware/rateLimit.ts`.
- Fixed PostgREST's default 1,000-row query cutoff by paginating `getBallsAfter`, `getCycleBalls`, and `getLeaderboard` cleanly via `.range()`.
- Added automatic archived-cycle retention (`cycle < current_cycle - 2`) on match rollover so 24/7 `demo` loops stay fast and compact in Postgres without breaking monotonic `seq`.
