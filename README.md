# Krikbuzz Live

A real-time, mobile-first cricket match centre with live WebSocket ball fan-out, guaranteed reconnect replay, over predictions, AI commentary, moderated fan chat, and grounded match Q&A.

## Build Roadmap (5-Day Progress)

- [x] **Day 1 (21 Dec):** Monorepo setup, Supabase PostgreSQL schema & RLS (`001_init.sql`), Supabase Auth (`fan`/`admin` roles), T20 `demo` simulator, native `/ws?matchId=<id>&since=<seq>` hub with ordered replay, and Day 1 unit & 50-client contract tests.
- [ ] **Day 2 (22 Dec):** Over-by-over predictions (`0-5`, `6-10`, `11+`), live leaderboard, rate-limited fan chat, and Redis Pub/Sub multi-instance scaling (`G1`).
- [ ] **Day 3 (23 Dec):** OpenRouter AI integration — non-blocking ball commentary, SQL/TS-grounded "Ask the match" with strict refusal guardrails, HTTP 422 chat moderation, and 3-highlight AI innings summary (`G2`).
- [ ] **Day 4 (24 Dec):** Mobile-first React + Tailwind UI, accessible scoreboard, ball feed, prediction cards, chat, Ask-the-Match, and Admin panel.
- [ ] **Day 5 (25 Dec):** Bonus features (Web Push wicket alerts, Offline PWA scorecard, Voice Ask-the-Match), Render deployment + `ARCHITECTURE.md` + final audit.

## Setup (Day 1)

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy environment variables:
   ```bash
   cp .env.example .env
   ```
3. In your Supabase SQL Editor, run `supabase/migrations/001_init.sql`.
4. Seed demo match & test users (or start the server directly, which auto-ensures them):
   ```bash
   npm run seed
   ```
5. Run Day 1 tests & build:
   ```bash
   npm run build
   npm test
   ```
6. Start the API + `/ws` server:
   ```bash
   npm run dev:server
   ```

## Test Logins (Configured via `.env` / Seed)

- **Admin:** `admin@krikbuzz.live` / `Admin@Krikbuzz123` (or your `.env` `SEED_ADMIN_*` values)
- **Fan:** `fan@krikbuzz.live` / `Fan@Krikbuzz123` (or your `.env` `SEED_FAN_*` values)

## Implemented Contract (Day 1)

- `GET /api/health` → `{ "status": "ok" }`
- `POST /api/auth/signup` `{ email, password, name }` → `{ token, user }` (enforces `fan`)
- `POST /api/auth/login` `{ email, password }` → `{ token, user }`
- `GET /api/matches`
- `GET /api/matches/:id/balls?since=<seq>` → `{ balls: [...] }`
- `WS /ws?matchId=<id>&since=<seq>` → `{ type: "ball", seq, ... }` (ordered replay + live fan-out)
- `POST /api/matches/:id/simulate` (Admin only)

## AI Usage Log

- **Day 1 (21 Dec):** Used AI assistant to co-design the monorepo structure, draft the initial Supabase SQL schema + atomic `append_ball` RPC, and scaffold the Day 1 server + Vitest contract suite. Manually reviewed and verified legal-vs-illegal ball math (wides/no-balls), monotonic `seq` continuity across T20 loop resets, and the WebSocket replay buffer-and-drain race condition guard.
