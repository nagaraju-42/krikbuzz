import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { jwtVerify } from 'jose';
import {
  computeScoreboardFromBalls,
  getPredictionLockReason,
  rankLeaderboardRows,
  scorePredictionBucket,
  type BallEvent,
  type ChatMessage,
  type ExtraType,
  type InningsSummaryRecord,
  type LeaderboardEntry,
  type MatchSummary,
  type PredictionBucket,
  type PredictionRecord,
  type PublicUser,
  type PushSubscriptionRecord,
  type UserRole,
} from '@krikbuzz/shared';
import type { AppConfig } from '../config/env.js';
import { HttpError } from '../errors.js';
import type {
  AppendBallInput,
  AuthResult,
  CreatePredictionInput,
  DataStore,
  MatchUpdatePatch,
  SeedMatchInput,
} from './store.js';

interface DbMatchRow {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  status: MatchSummary['status'];
  overs_per_innings: number;
  current_cycle: number;
  current_innings: 1 | 2;
  batting_team: string;
  bowling_team: string;
  target_runs: number | null;
  last_seq: number;
}

interface DbBallRow {
  id: string;
  match_id: string;
  cycle: number;
  seq: number;
  innings: 1 | 2;
  over_number: number;
  ball_in_over: number;
  overs_display: string;
  runs: number;
  batsman_runs: number;
  extras: number;
  extra_type: ExtraType | null;
  is_legal: boolean;
  is_wicket: boolean;
  wicket_type: string | null;
  batter: string;
  non_striker: string;
  bowler: string;
  total_runs: number;
  wickets: number;
  commentary: string;
  created_at: string;
}

function mapBallRow(row: DbBallRow): BallEvent {
  return {
    id: row.id,
    matchId: row.match_id,
    cycle: Number(row.cycle),
    seq: Number(row.seq),
    innings: row.innings,
    over: Number(row.over_number),
    ballInOver: Number(row.ball_in_over),
    oversDisplay: row.overs_display,
    runs: Number(row.runs),
    batsmanRuns: Number(row.batsman_runs),
    extras: Number(row.extras),
    extraType: row.extra_type,
    isLegal: Boolean(row.is_legal),
    isWicket: Boolean(row.is_wicket),
    wicketType: row.wicket_type,
    batter: row.batter,
    nonStriker: row.non_striker,
    bowler: row.bowler,
    totalRuns: Number(row.total_runs),
    wickets: Number(row.wickets),
    commentary: row.commentary ?? '',
    createdAt: row.created_at,
  };
}

/**
 * Full Supabase DataStore (Supabase Auth + Supabase PostgreSQL via HTTPS).
 * Uses service_role on the server for atomic ball sequencing and role enforcement,
 * avoiding IPv4/IPv6 direct Postgres socket issues on free-tier hosts.
 */
export class SupabaseStore implements DataStore {
  public readonly kind = 'supabase' as const;
  private readonly admin: SupabaseClient;
  private readonly anon: SupabaseClient;
  private readonly jwtSecretKey: Uint8Array | null;

  constructor(cfg: AppConfig) {
    this.admin = createClient(cfg.supabaseUrl, cfg.supabaseServiceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    this.anon = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    this.jwtSecretKey = cfg.supabaseJwtSecret ? new TextEncoder().encode(cfg.supabaseJwtSecret) : null;
  }

  async signup(input: { email: string; password: string; name: string }): Promise<AuthResult> {
    const email = input.email.toLowerCase();

    // Admin createUser with email_confirm:true avoids email-delivery delays/rate limits
    // during live automated tests while still creating a real auth.users account.
    const { data: created, error: createErr } = await this.admin.auth.admin.createUser({
      email,
      password: input.password,
      email_confirm: true,
      user_metadata: { name: input.name },
    });

    if (createErr) {
      const msg = createErr.message.toLowerCase();
      if (msg.includes('already') || msg.includes('exists') || createErr.status === 422) {
        throw new HttpError(409, 'Email is already registered');
      }
      throw new HttpError(400, createErr.message);
    }

    const userId = created.user.id;
    const { error: profileErr } = await this.admin.from('profiles').upsert({
      id: userId,
      email,
      name: input.name,
      role: 'fan',
    });

    if (profileErr) {
      throw new HttpError(500, `Failed to persist profile: ${profileErr.message}`);
    }

    return this.login({ email, password: input.password });
  }

  async login(input: { email: string; password: string }): Promise<AuthResult> {
    const email = input.email.toLowerCase();
    const { data, error } = await this.anon.auth.signInWithPassword({
      email,
      password: input.password,
    });

    if (error || !data.session || !data.user) {
      throw new HttpError(401, 'Invalid email or password');
    }

    const profile = await this.fetchProfile(data.user.id, email, data.user.user_metadata?.name);
    return {
      token: data.session.access_token,
      user: profile,
    };
  }

  async verifyToken(token: string): Promise<PublicUser> {
    let userId: string | null = null;

    // Fast path: verify HS256 JWT locally when SUPABASE_JWT_SECRET is provided;
    // gracefully fall back to auth.getUser() for asymmetric (JWKS/ES256) projects.
    if (this.jwtSecretKey) {
      try {
        const { payload } = await jwtVerify(token, this.jwtSecretKey);
        if (typeof payload.sub === 'string' && payload.sub) {
          userId = payload.sub;
        }
      } catch {
        userId = null;
      }
    }

    if (!userId) {
      const { data, error } = await this.admin.auth.getUser(token);
      if (error || !data.user) {
        throw new HttpError(401, 'Invalid or expired bearer token');
      }
      userId = data.user.id;
    }

    const { data: profile, error: profileErr } = await this.admin
      .from('profiles')
      .select('id, email, name, role')
      .eq('id', userId)
      .maybeSingle();

    if (profileErr || !profile) {
      throw new HttpError(401, 'User profile not found');
    }

    return {
      id: profile.id,
      email: profile.email,
      name: profile.name,
      role: profile.role as UserRole,
    };
  }

  private async fetchProfile(userId: string, fallbackEmail: string, fallbackName?: string): Promise<PublicUser> {
    const { data, error } = await this.admin
      .from('profiles')
      .select('id, email, name, role')
      .eq('id', userId)
      .maybeSingle();

    if (error) {
      throw new HttpError(500, `Failed to read profile: ${error.message}`);
    }

    if (!data) {
      const created: PublicUser = {
        id: userId,
        email: fallbackEmail,
        name: fallbackName || fallbackEmail.split('@')[0],
        role: 'fan',
      };
      await this.admin.from('profiles').upsert(created);
      return created;
    }

    return {
      id: data.id,
      email: data.email,
      name: data.name,
      role: data.role as UserRole,
    };
  }

  async ensureSeedUser(input: { email: string; password: string; name: string; role: UserRole }): Promise<PublicUser> {
    const email = input.email.toLowerCase();
    const { data: existingProfile } = await this.admin
      .from('profiles')
      .select('id, email, name, role')
      .eq('email', email)
      .maybeSingle();

    if (existingProfile) {
      if (existingProfile.role !== input.role || existingProfile.name !== input.name) {
        await this.admin
          .from('profiles')
          .update({ role: input.role, name: input.name })
          .eq('id', existingProfile.id);
      }
      return {
        id: existingProfile.id,
        email: existingProfile.email,
        name: input.name,
        role: input.role,
      };
    }

    const { data: created, error } = await this.admin.auth.admin.createUser({
      email,
      password: input.password,
      email_confirm: true,
      user_metadata: { name: input.name },
    });

    let userId = created?.user?.id;
    if (error) {
      // If auth.users already exists without a profile row, locate by email
      const { data: listData } = await this.admin.auth.admin.listUsers();
      const matched = listData?.users?.find((u) => u.email?.toLowerCase() === email);
      if (!matched) throw new HttpError(500, `Seed user error: ${error.message}`);
      userId = matched.id;
    }

    if (!userId) throw new HttpError(500, 'Failed to resolve seeded user ID');

    const profile: PublicUser = { id: userId, email, name: input.name, role: input.role };
    const { error: upsertErr } = await this.admin.from('profiles').upsert(profile);
    if (upsertErr) throw new HttpError(500, `Failed to upsert seed profile: ${upsertErr.message}`);
    return profile;
  }

  private async toMatchSummary(row: DbMatchRow): Promise<MatchSummary> {
    const { data: ballRows, error } = await this.admin
      .from('balls')
      .select('*')
      .eq('match_id', row.id)
      .eq('cycle', row.current_cycle)
      .eq('innings', row.current_innings)
      .order('seq', { ascending: true });

    if (error) {
      throw new HttpError(500, `Failed to load innings balls: ${error.message}`);
    }

    const inningsBalls = ((ballRows ?? []) as DbBallRow[]).map(mapBallRow);
    return {
      id: row.id,
      title: row.title,
      teamA: row.team_a,
      teamB: row.team_b,
      status: row.status,
      oversPerInnings: Number(row.overs_per_innings),
      currentCycle: Number(row.current_cycle),
      currentInnings: row.current_innings,
      battingTeam: row.batting_team,
      bowlingTeam: row.bowling_team,
      targetRuns: row.target_runs === null ? null : Number(row.target_runs),
      lastSeq: Number(row.last_seq),
      scoreboard: computeScoreboardFromBalls({
        matchId: row.id,
        cycle: Number(row.current_cycle),
        innings: row.current_innings,
        battingTeam: row.batting_team,
        bowlingTeam: row.bowling_team,
        targetRuns: row.target_runs === null ? null : Number(row.target_runs),
        oversPerInnings: Number(row.overs_per_innings),
        lastSeq: Number(row.last_seq),
        inningsBalls,
      }),
    };
  }

  async ensureMatch(input: SeedMatchInput): Promise<MatchSummary> {
    const existing = await this.getMatch(input.id);
    if (existing) return existing;

    const { data, error } = await this.admin
      .from('matches')
      .insert({
        id: input.id,
        title: input.title,
        team_a: input.teamA,
        team_b: input.teamB,
        status: 'live',
        overs_per_innings: input.oversPerInnings,
        current_cycle: 1,
        current_innings: 1,
        batting_team: input.teamA,
        bowling_team: input.teamB,
        target_runs: null,
        last_seq: 0,
      })
      .select('*')
      .single();

    if (error || !data) {
      throw new HttpError(500, `Failed to initialize match '${input.id}': ${error?.message}`);
    }
    return this.toMatchSummary(data as DbMatchRow);
  }

  async getMatches(): Promise<MatchSummary[]> {
    const { data, error } = await this.admin.from('matches').select('*').order('created_at', { ascending: true });
    if (error) throw new HttpError(500, `Failed to load matches: ${error.message}`);
    return Promise.all(((data ?? []) as DbMatchRow[]).map((row) => this.toMatchSummary(row)));
  }

  async getMatch(matchId: string): Promise<MatchSummary | null> {
    const { data, error } = await this.admin.from('matches').select('*').eq('id', matchId).maybeSingle();
    if (error) throw new HttpError(500, `Failed to load match: ${error.message}`);
    return data ? this.toMatchSummary(data as DbMatchRow) : null;
  }

  private async fetchAllBallPages(
    fetchPage: (
      from: number,
      to: number
    ) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>
  ): Promise<BallEvent[]> {
    // PostgREST caps responses at 1000 rows by default; paginate so ?since=0 never truncates.
    const pageSize = 1000;
    const rows: DbBallRow[] = [];
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await fetchPage(offset, offset + pageSize - 1);
      if (error) throw new HttpError(500, `Failed to fetch balls: ${error.message}`);
      const batch = (data ?? []) as DbBallRow[];
      rows.push(...batch);
      if (batch.length < pageSize) break;
    }
    return rows.map(mapBallRow);
  }

  async getBallsAfter(matchId: string, sinceSeq: number): Promise<BallEvent[]> {
    const match = await this.getMatch(matchId);
    if (!match) throw new HttpError(404, `Match '${matchId}' not found`);

    return this.fetchAllBallPages((from, to) =>
      this.admin
        .from('balls')
        .select('*')
        .eq('match_id', matchId)
        .gt('seq', sinceSeq)
        .order('seq', { ascending: true })
        .range(from, to)
    );
  }

  async getCurrentInningsBalls(matchId: string): Promise<BallEvent[]> {
    const { data: match, error: mErr } = await this.admin
      .from('matches')
      .select('current_cycle, current_innings')
      .eq('id', matchId)
      .maybeSingle();

    if (mErr) throw new HttpError(500, mErr.message);
    if (!match) throw new HttpError(404, `Match '${matchId}' not found`);

    const { data, error } = await this.admin
      .from('balls')
      .select('*')
      .eq('match_id', matchId)
      .eq('cycle', match.current_cycle)
      .eq('innings', match.current_innings)
      .order('seq', { ascending: true });

    if (error) throw new HttpError(500, error.message);
    return ((data ?? []) as DbBallRow[]).map(mapBallRow);
  }

  async getCycleBalls(matchId: string, cycle?: number): Promise<BallEvent[]> {
    const { data: match, error: mErr } = await this.admin
      .from('matches')
      .select('current_cycle')
      .eq('id', matchId)
      .maybeSingle();

    if (mErr) throw new HttpError(500, mErr.message);
    if (!match) throw new HttpError(404, `Match '${matchId}' not found`);

    const targetCycle = cycle ?? Number(match.current_cycle);
    return this.fetchAllBallPages((from, to) =>
      this.admin
        .from('balls')
        .select('*')
        .eq('match_id', matchId)
        .eq('cycle', targetCycle)
        .order('seq', { ascending: true })
        .range(from, to)
    );
  }

  async appendBall(input: AppendBallInput): Promise<BallEvent> {
    const { data, error } = await this.admin.rpc('append_ball', {
      p_match_id: input.matchId,
      p_cycle: input.cycle,
      p_innings: input.innings,
      p_over_number: input.over,
      p_ball_in_over: input.ballInOver,
      p_overs_display: input.oversDisplay,
      p_runs: input.runs,
      p_batsman_runs: input.batsmanRuns,
      p_extras: input.extras,
      p_extra_type: input.extraType,
      p_is_legal: input.isLegal,
      p_is_wicket: input.isWicket,
      p_wicket_type: input.wicketType,
      p_batter: input.batter,
      p_non_striker: input.nonStriker,
      p_bowler: input.bowler,
      p_total_runs: input.totalRuns,
      p_wickets: input.wickets,
      p_commentary: input.commentary,
    });

    if (error || !data) {
      throw new HttpError(500, `Failed to append ball: ${error?.message}`);
    }
    return mapBallRow(data as DbBallRow);
  }

  async updateBallCommentary(matchId: string, seq: number, commentary: string): Promise<void> {
    const { error } = await this.admin
      .from('balls')
      .update({ commentary })
      .eq('match_id', matchId)
      .eq('seq', seq);

    if (error) {
      console.error('[supabase] failed to update ball commentary:', error.message);
    }
  }

  async updateMatch(matchId: string, patch: MatchUpdatePatch): Promise<MatchSummary> {
    const dbPatch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.status !== undefined) dbPatch.status = patch.status;
    if (patch.currentCycle !== undefined) dbPatch.current_cycle = patch.currentCycle;
    if (patch.currentInnings !== undefined) dbPatch.current_innings = patch.currentInnings;
    if (patch.battingTeam !== undefined) dbPatch.batting_team = patch.battingTeam;
    if (patch.bowlingTeam !== undefined) dbPatch.bowling_team = patch.bowlingTeam;
    if (patch.targetRuns !== undefined) dbPatch.target_runs = patch.targetRuns;

    const { data, error } = await this.admin
      .from('matches')
      .update(dbPatch)
      .eq('id', matchId)
      .select('*')
      .single();

    if (error || !data) {
      throw new HttpError(500, `Failed to update match: ${error?.message}`);
    }
    return this.toMatchSummary(data as DbMatchRow);
  }

  async createPrediction(input: CreatePredictionInput): Promise<PredictionRecord> {
    const { data: row, error: matchErr } = await this.admin
      .from('matches')
      .select('*')
      .eq('id', input.matchId)
      .maybeSingle();

    if (matchErr) throw new HttpError(500, `Failed to load match: ${matchErr.message}`);
    if (!row) throw new HttpError(404, `Match '${input.matchId}' not found`);

    const matchRow = row as DbMatchRow;
    const { data: ballRows, error: ballsErr } = await this.admin
      .from('balls')
      .select('*')
      .eq('match_id', matchRow.id)
      .eq('cycle', matchRow.current_cycle)
      .eq('innings', matchRow.current_innings)
      .order('seq', { ascending: true });

    if (ballsErr) throw new HttpError(500, `Failed to load innings balls: ${ballsErr.message}`);
    const currentInningsBalls = ((ballRows ?? []) as DbBallRow[]).map(mapBallRow);
    const match: MatchSummary = {
      id: matchRow.id,
      title: matchRow.title,
      teamA: matchRow.team_a,
      teamB: matchRow.team_b,
      status: matchRow.status,
      oversPerInnings: Number(matchRow.overs_per_innings),
      currentCycle: Number(matchRow.current_cycle),
      currentInnings: matchRow.current_innings,
      battingTeam: matchRow.batting_team,
      bowlingTeam: matchRow.bowling_team,
      targetRuns: matchRow.target_runs === null ? null : Number(matchRow.target_runs),
      lastSeq: Number(matchRow.last_seq),
      scoreboard: computeScoreboardFromBalls({
        matchId: matchRow.id,
        cycle: Number(matchRow.current_cycle),
        innings: matchRow.current_innings,
        battingTeam: matchRow.batting_team,
        bowlingTeam: matchRow.bowling_team,
        targetRuns: matchRow.target_runs === null ? null : Number(matchRow.target_runs),
        oversPerInnings: Number(matchRow.overs_per_innings),
        lastSeq: Number(matchRow.last_seq),
        inningsBalls: currentInningsBalls,
      }),
    };

    const inningsBalls = input.innings === match.currentInnings ? currentInningsBalls : [];
    const lockReason = getPredictionLockReason(match, inningsBalls, input.innings, input.over);
    if (lockReason) {
      throw new HttpError(409, lockReason);
    }

    const { data, error } = await this.admin
      .from('predictions')
      .insert({
        match_id: input.matchId,
        cycle: match.currentCycle,
        user_id: input.userId,
        innings: input.innings,
        over_number: input.over,
        bucket: input.bucket,
      })
      .select('*')
      .single();

    if (error) {
      if (error.code === '23505') {
        throw new HttpError(409, 'Prediction already submitted for this over');
      }
      throw new HttpError(500, `Failed to save prediction: ${error.message}`);
    }

    return mapPredictionRow(data as DbPredictionRow);
  }

  async getUserPredictions(matchId: string, userId: string): Promise<PredictionRecord[]> {
    const match = await this.getMatch(matchId);
    if (!match) throw new HttpError(404, `Match '${matchId}' not found`);

    const { data, error } = await this.admin
      .from('predictions')
      .select('*')
      .eq('match_id', matchId)
      .eq('cycle', match.currentCycle)
      .eq('user_id', userId)
      .order('innings', { ascending: true })
      .order('over_number', { ascending: true });

    if (error) throw new HttpError(500, `Failed to load predictions: ${error.message}`);
    return ((data ?? []) as DbPredictionRow[]).map(mapPredictionRow);
  }

  async scoreOverPredictions(input: {
    matchId: string;
    cycle: number;
    innings: 1 | 2;
    over: number;
    actualRuns: number;
  }): Promise<number> {
    const { data: unscored, error } = await this.admin
      .from('predictions')
      .select('id, bucket')
      .eq('match_id', input.matchId)
      .eq('cycle', input.cycle)
      .eq('innings', input.innings)
      .eq('over_number', input.over)
      .eq('scored', false);

    if (error) throw new HttpError(500, `Failed to load predictions for scoring: ${error.message}`);
    if (!unscored || unscored.length === 0) return 0;

    // Group by the 3 possible buckets so at most 3 batch updates execute per completed over.
    const bucketsPresent = new Set(unscored.map((r) => r.bucket as PredictionBucket));
    await Promise.all(
      Array.from(bucketsPresent).map(async (bucket) => {
        const points = scorePredictionBucket(bucket, input.actualRuns);
        const { error: updErr } = await this.admin
          .from('predictions')
          .update({ actual_runs: input.actualRuns, points, scored: true })
          .eq('match_id', input.matchId)
          .eq('cycle', input.cycle)
          .eq('innings', input.innings)
          .eq('over_number', input.over)
          .eq('bucket', bucket)
          .eq('scored', false);

        if (updErr) throw new HttpError(500, `Failed to score predictions: ${updErr.message}`);
      })
    );

    return unscored.length;
  }

  async getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
    const { data: match, error: mErr } = await this.admin
      .from('matches')
      .select('current_cycle')
      .eq('id', matchId)
      .maybeSingle();

    if (mErr) throw new HttpError(500, `Failed to load match: ${mErr.message}`);
    if (!match) throw new HttpError(404, `Match '${matchId}' not found`);

    const pageSize = 1000;
    const allRows: Array<Record<string, unknown>> = [];
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await this.admin
        .from('predictions')
        .select('user_id, points, scored, profiles(name)')
        .eq('match_id', matchId)
        .eq('cycle', match.current_cycle)
        .range(offset, offset + pageSize - 1);

      if (error) throw new HttpError(500, `Failed to load leaderboard: ${error.message}`);
      const batch = (data ?? []) as Array<Record<string, unknown>>;
      allRows.push(...batch);
      if (batch.length < pageSize) break;
    }

    const rows = allRows.map((row) => {
      const profileRel = row.profiles as { name?: string } | Array<{ name?: string }> | null;
      const name = Array.isArray(profileRel) ? profileRel[0]?.name : profileRel?.name;
      return {
        userId: String(row.user_id),
        name: name || 'Fan',
        points: row.points === null || row.points === undefined ? null : Number(row.points),
        scored: Boolean(row.scored),
      };
    });

    return rankLeaderboardRows(rows);
  }

  async createChatMessage(input: {
    matchId: string;
    userId: string;
    userName: string;
    text: string;
  }): Promise<ChatMessage> {
    const match = await this.getMatch(input.matchId);
    if (!match) throw new HttpError(404, `Match '${input.matchId}' not found`);

    const { data, error } = await this.admin
      .from('chat_messages')
      .insert({
        match_id: input.matchId,
        user_id: input.userId,
        user_name: input.userName,
        text: input.text,
      })
      .select('*')
      .single();

    if (error || !data) {
      throw new HttpError(500, `Failed to save chat message: ${error?.message}`);
    }
    return mapChatRow(data as DbChatRow);
  }

  async getChatMessages(matchId: string, limit = 50): Promise<ChatMessage[]> {
    const match = await this.getMatch(matchId);
    if (!match) throw new HttpError(404, `Match '${matchId}' not found`);

    const { data, error } = await this.admin
      .from('chat_messages')
      .select('*')
      .eq('match_id', matchId)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) throw new HttpError(500, `Failed to load chat messages: ${error.message}`);
    return ((data ?? []) as DbChatRow[]).map(mapChatRow).reverse();
  }

  async saveInningsSummary(input: {
    matchId: string;
    cycle: number;
    innings: 1 | 2;
    summary: string;
    highlights: string[];
  }): Promise<InningsSummaryRecord> {
    const { data, error } = await this.admin
      .from('innings_summaries')
      .upsert(
        {
          match_id: input.matchId,
          cycle: input.cycle,
          innings: input.innings,
          summary: input.summary,
          highlights: input.highlights,
        },
        { onConflict: 'match_id,cycle,innings' }
      )
      .select('*')
      .single();

    if (error || !data) {
      throw new HttpError(500, `Failed to save innings summary: ${error?.message}`);
    }
    return mapSummaryRow(data as DbSummaryRow);
  }

  async getInningsSummaries(matchId: string, cycle?: number): Promise<InningsSummaryRecord[]> {
    const match = await this.getMatch(matchId);
    if (!match) throw new HttpError(404, `Match '${matchId}' not found`);

    const targetCycle = cycle ?? match.currentCycle;
    const { data, error } = await this.admin
      .from('innings_summaries')
      .select('*')
      .eq('match_id', matchId)
      .eq('cycle', targetCycle)
      .order('innings', { ascending: true });

    if (error) throw new HttpError(500, `Failed to load innings summaries: ${error.message}`);
    return ((data ?? []) as DbSummaryRow[]).map(mapSummaryRow);
  }

  async savePushSubscription(input: PushSubscriptionRecord): Promise<void> {
    const match = await this.getMatch(input.matchId);
    if (!match) throw new HttpError(404, `Match '${input.matchId}' not found`);

    const { error } = await this.admin.from('push_subscriptions').upsert(
      {
        match_id: input.matchId,
        user_id: input.userId,
        endpoint: input.endpoint,
        p256dh: input.p256dh,
        auth: input.auth,
      },
      { onConflict: 'endpoint' }
    );

    if (error) throw new HttpError(500, `Failed to save push subscription: ${error.message}`);
  }

  async deletePushSubscription(endpoint: string): Promise<void> {
    const { error } = await this.admin.from('push_subscriptions').delete().eq('endpoint', endpoint);
    if (error) throw new HttpError(500, `Failed to delete push subscription: ${error.message}`);
  }

  async getPushSubscriptions(matchId: string): Promise<PushSubscriptionRecord[]> {
    const { data, error } = await this.admin
      .from('push_subscriptions')
      .select('match_id, user_id, endpoint, p256dh, auth')
      .eq('match_id', matchId);

    if (error) throw new HttpError(500, `Failed to load push subscriptions: ${error.message}`);
    return (data ?? []).map((row) => ({
      matchId: row.match_id,
      userId: row.user_id,
      endpoint: row.endpoint,
      p256dh: row.p256dh,
      auth: row.auth,
    }));
  }

  async pruneOldCycles(matchId: string, minCycleToKeep: number): Promise<void> {
    if (minCycleToKeep <= 1) return;
    // Keep only recent cycles in Postgres so 24/7 demo loops stay under free storage limits
    // while matches.last_seq keeps climbing monotonically.
    const tables = ['balls', 'predictions', 'innings_summaries'] as const;
    await Promise.all(
      tables.map((table) =>
        this.admin.from(table).delete().eq('match_id', matchId).lt('cycle', minCycleToKeep)
      )
    );
  }
}

interface DbSummaryRow {
  id: string;
  match_id: string;
  cycle: number;
  innings: 1 | 2;
  summary: string;
  highlights: string[];
  created_at: string;
}

function mapSummaryRow(row: DbSummaryRow): InningsSummaryRecord {
  return {
    id: row.id,
    matchId: row.match_id,
    cycle: Number(row.cycle),
    innings: row.innings,
    summary: row.summary,
    highlights: Array.isArray(row.highlights) ? row.highlights : [],
    createdAt: row.created_at,
  };
}

interface DbChatRow {
  id: string;
  match_id: string;
  user_id: string;
  user_name: string;
  text: string;
  created_at: string;
}

function mapChatRow(row: DbChatRow): ChatMessage {
  return {
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    userName: row.user_name,
    text: row.text,
    createdAt: row.created_at,
  };
}

interface DbPredictionRow {
  id: string;
  match_id: string;
  cycle: number;
  user_id: string;
  innings: 1 | 2;
  over_number: number;
  bucket: PredictionBucket;
  actual_runs: number | null;
  points: number | null;
  scored: boolean;
  created_at: string;
}

function mapPredictionRow(row: DbPredictionRow): PredictionRecord {
  return {
    id: row.id,
    matchId: row.match_id,
    cycle: Number(row.cycle),
    userId: row.user_id,
    innings: row.innings,
    over: Number(row.over_number),
    bucket: row.bucket,
    actualRuns: row.actual_runs === null ? null : Number(row.actual_runs),
    points: row.points === null ? null : Number(row.points),
    scored: Boolean(row.scored),
    createdAt: row.created_at,
  };
}
