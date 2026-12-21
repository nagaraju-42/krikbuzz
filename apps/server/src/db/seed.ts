import { hasSupabaseConfig, loadConfig } from '../config/env.js';
import { SupabaseStore } from './supabaseStore.js';

async function main() {
  const cfg = loadConfig();
  if (!hasSupabaseConfig(cfg)) {
    throw new Error('Missing SUPABASE_URL, SUPABASE_ANON_KEY, or SUPABASE_SERVICE_ROLE_KEY in .env');
  }

  const store = new SupabaseStore(cfg);
  const admin = await store.ensureSeedUser({
    email: cfg.seedAdminEmail,
    password: cfg.seedAdminPassword,
    name: cfg.seedAdminName,
    role: 'admin',
  });
  const fan = await store.ensureSeedUser({
    email: cfg.seedFanEmail,
    password: cfg.seedFanPassword,
    name: cfg.seedFanName,
    role: 'fan',
  });
  const match = await store.ensureMatch({
    id: 'demo',
    title: 'Mumbai Strikers vs Bengaluru Royals — Live T20',
    teamA: 'Mumbai Strikers',
    teamB: 'Bengaluru Royals',
    oversPerInnings: cfg.demoOversPerInnings,
  });

  console.log('Seed complete:', { admin: admin.email, fan: fan.email, matchId: match.id });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
