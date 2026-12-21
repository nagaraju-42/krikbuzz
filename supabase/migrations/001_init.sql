-- Krikbuzz Live — Supabase PostgreSQL Schema (Day 1)
-- Run this in Supabase SQL Editor to initialize tables, RLS, constraints, and atomic RPCs.

create extension if not exists "pgcrypto";

-- 1. User profiles linked 1-to-1 with Supabase Auth (auth.users).
-- Role stays in this server-managed table rather than trusting client signup payloads.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text unique not null,
  name text not null,
  role text not null default 'fan' check (role in ('fan', 'admin')),
  created_at timestamptz not null default now()
);

-- 2. Matches table (holds 'demo' plus any admin-created matches).
-- current_cycle increments whenever the forever-looping demo match restarts,
-- while balls.seq keeps increasing monotonically so reconnect replay never resets.
create table if not exists public.matches (
  id text primary key,
  title text not null,
  team_a text not null,
  team_b text not null,
  status text not null default 'live' check (status in ('upcoming', 'live', 'innings_break', 'completed')),
  overs_per_innings int not null default 20,
  current_cycle int not null default 1,
  current_innings int not null default 1 check (current_innings in (1, 2)),
  batting_team text not null,
  bowling_team text not null,
  target_runs int,
  last_seq bigint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3. Ball-by-ball deliveries.
-- Unique (match_id, seq) enforces strict monotonic replay ordering per match.
create table if not exists public.balls (
  id uuid primary key default gen_random_uuid(),
  match_id text not null references public.matches(id) on delete cascade,
  cycle int not null default 1,
  seq bigint not null,
  innings int not null check (innings in (1, 2)),
  over_number int not null check (over_number >= 1),
  ball_in_over int not null check (ball_in_over >= 1),
  overs_display text not null,
  runs int not null check (runs >= 0),
  batsman_runs int not null default 0 check (batsman_runs >= 0),
  extras int not null default 0 check (extras >= 0),
  extra_type text check (extra_type in ('wide', 'noball', 'bye', 'legbye')),
  is_legal boolean not null default true,
  is_wicket boolean not null default false,
  wicket_type text,
  batter text not null,
  non_striker text not null,
  bowler text not null,
  total_runs int not null default 0,
  wickets int not null default 0,
  commentary text not null default '',
  created_at timestamptz not null default now(),
  unique (match_id, seq)
);

create index if not exists idx_balls_match_seq on public.balls (match_id, seq);
create index if not exists idx_balls_match_cycle_innings on public.balls (match_id, cycle, innings, seq);

-- 4. Over predictions (Day 2 wires routes/scoring; unique constraint prevents double-predicting).
create table if not exists public.predictions (
  id uuid primary key default gen_random_uuid(),
  match_id text not null references public.matches(id) on delete cascade,
  cycle int not null default 1,
  user_id uuid not null references public.profiles(id) on delete cascade,
  innings int not null check (innings in (1, 2)),
  over_number int not null check (over_number >= 1),
  bucket text not null check (bucket in ('0-5', '6-10', '11+')),
  actual_runs int,
  points int,
  scored boolean not null default false,
  created_at timestamptz not null default now(),
  unique (match_id, cycle, user_id, innings, over_number)
);

create index if not exists idx_predictions_leaderboard on public.predictions (match_id, cycle, user_id, scored);
create index if not exists idx_predictions_user_id on public.predictions (user_id);

-- 5. Fan chat messages (Day 2/3).
create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  match_id text not null references public.matches(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  user_name text not null,
  text text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_chat_match_created on public.chat_messages (match_id, created_at desc);
create index if not exists idx_chat_user_id on public.chat_messages (user_id);

-- 6. AI innings summaries (G2).
create table if not exists public.innings_summaries (
  id uuid primary key default gen_random_uuid(),
  match_id text not null references public.matches(id) on delete cascade,
  cycle int not null default 1,
  innings int not null check (innings in (1, 2)),
  summary text not null,
  highlights jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique (match_id, cycle, innings)
);

-- 7. Web Push subscriptions for wicket alerts (Bonus).
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete set null,
  match_id text not null references public.matches(id) on delete cascade,
  endpoint text unique not null,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_push_match_id on public.push_subscriptions (match_id);
create index if not exists idx_push_user_id on public.push_subscriptions (user_id);

-- Row Level Security: public read on live cricket tables, user-scoped read on private tables,
-- all writes performed strictly through our Express server using service_role.
alter table public.profiles enable row level security;
alter table public.matches enable row level security;
alter table public.balls enable row level security;
alter table public.predictions enable row level security;
alter table public.chat_messages enable row level security;
alter table public.innings_summaries enable row level security;
alter table public.push_subscriptions enable row level security;

create policy "Public read matches" on public.matches for select using (true);
create policy "Public read balls" on public.balls for select using (true);
create policy "Public read chat" on public.chat_messages for select using (true);
create policy "Public read summaries" on public.innings_summaries for select using (true);
create policy "Users read own profile" on public.profiles for select to authenticated using ((select auth.uid()) = id);
create policy "Users read own predictions" on public.predictions for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users read own push subscriptions" on public.push_subscriptions for select to authenticated using ((select auth.uid()) = user_id);

-- Atomic ball insert RPC: locks the match row so concurrent writers can never collide on seq.
create or replace function public.append_ball(
  p_match_id text,
  p_cycle int,
  p_innings int,
  p_over_number int,
  p_ball_in_over int,
  p_overs_display text,
  p_runs int,
  p_batsman_runs int,
  p_extras int,
  p_extra_type text,
  p_is_legal boolean,
  p_is_wicket boolean,
  p_wicket_type text,
  p_batter text,
  p_non_striker text,
  p_bowler text,
  p_total_runs int,
  p_wickets int,
  p_commentary text
) returns public.balls
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_next_seq bigint;
  v_row public.balls;
begin
  select last_seq + 1 into v_next_seq
  from public.matches
  where id = p_match_id
  for update;

  if v_next_seq is null then
    raise exception 'Match % not found', p_match_id;
  end if;

  update public.matches
  set last_seq = v_next_seq, updated_at = now()
  where id = p_match_id;

  insert into public.balls (
    match_id, cycle, seq, innings, over_number, ball_in_over, overs_display,
    runs, batsman_runs, extras, extra_type, is_legal, is_wicket, wicket_type,
    batter, non_striker, bowler, total_runs, wickets, commentary
  ) values (
    p_match_id, p_cycle, v_next_seq, p_innings, p_over_number, p_ball_in_over, p_overs_display,
    p_runs, p_batsman_runs, p_extras, p_extra_type, p_is_legal, p_is_wicket, p_wicket_type,
    p_batter, p_non_striker, p_bowler, p_total_runs, p_wickets, p_commentary
  ) returning * into v_row;

  return v_row;
end;
$$;

-- Lock down SECURITY DEFINER RPC so only the backend service_role can invoke it.
revoke all on function public.append_ball(
  text, int, int, int, int, text, int, int, int, text, boolean, boolean, text, text, text, text, int, int, text
) from public, anon, authenticated;
grant execute on function public.append_ball(
  text, int, int, int, int, text, int, int, int, text, boolean, boolean, text, text, text, text, int, int, text
) to service_role;
