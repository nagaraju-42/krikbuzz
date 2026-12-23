import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

// Load workspace root .env when running from apps/server/src/config or apps/server/dist/config
const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });
dotenv.config();

export interface AppConfig {
  port: number;
  nodeEnv: string;
  instanceId: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey: string;
  supabaseJwtSecret: string;
  seedAdminEmail: string;
  seedAdminPassword: string;
  seedAdminName: string;
  seedFanEmail: string;
  seedFanPassword: string;
  seedFanName: string;
  demoSimulatorEnabled: boolean;
  demoBallIntervalMs: number;
  demoOversPerInnings: number;
  redisUrl: string;
  redisForcePublish: boolean;
  geminiApiKey: string;
  geminiModel: string;
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
}

export function loadConfig(): AppConfig {
  return {
    port: Number(process.env.PORT || 3001),
    nodeEnv: process.env.NODE_ENV || 'development',
    instanceId: process.env.INSTANCE_ID || `hub-${process.pid}`,
    supabaseUrl: process.env.SUPABASE_URL || '',
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
    supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    supabaseJwtSecret: process.env.SUPABASE_JWT_SECRET || '',
    seedAdminEmail: process.env.SEED_ADMIN_EMAIL || 'admin@krikbuzz.live',
    seedAdminPassword: process.env.SEED_ADMIN_PASSWORD || 'Admin@Krikbuzz123',
    seedAdminName: process.env.SEED_ADMIN_NAME || 'Match Admin',
    seedFanEmail: process.env.SEED_FAN_EMAIL || 'fan@krikbuzz.live',
    seedFanPassword: process.env.SEED_FAN_PASSWORD || 'Fan@Krikbuzz123',
    seedFanName: process.env.SEED_FAN_NAME || 'Demo Fan',
    demoSimulatorEnabled: process.env.DEMO_SIMULATOR_ENABLED !== 'false',
    demoBallIntervalMs: Math.max(500, Number(process.env.DEMO_BALL_INTERVAL_MS || 2500)),
    demoOversPerInnings: Math.max(1, Number(process.env.DEMO_OVERS_PER_INNINGS || 20)),
    redisUrl: process.env.REDIS_URL || '',
    redisForcePublish: process.env.REDIS_FORCE_PUBLISH === 'true',
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    vapidPublicKey: process.env.VAPID_PUBLIC_KEY || '',
    vapidPrivateKey: process.env.VAPID_PRIVATE_KEY || '',
    vapidSubject: process.env.VAPID_SUBJECT || 'mailto:admin@krikbuzz.live',
  };
}

export function hasSupabaseConfig(cfg: AppConfig): boolean {
  return Boolean(cfg.supabaseUrl && cfg.supabaseAnonKey && cfg.supabaseServiceRoleKey);
}
