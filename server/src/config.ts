import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(serverRoot, '.env');
if (fs.existsSync(envFile) && process.env.NODE_ENV !== 'test') process.loadEnvFile(envFile);

const env = (key: string, fallback = '') => process.env[key] ?? fallback;
const bool = (key: string, fallback: boolean) => (process.env[key] == null ? fallback : process.env[key] === 'true');
const isProd = env('NODE_ENV') === 'production';
const isTest = env('NODE_ENV') === 'test';
const dataDir = path.resolve(serverRoot, env('DATA_DIR', './data'));

/** The deployed site. Placeholder values (e.g. https://YOUR-PROJECT.vercel.app) count as unset. */
const PRODUCTION_URL = 'https://logithon2026.vercel.app';
const usable = (v: string | undefined) => (v && !/YOUR-PROJECT/i.test(v) ? v : '');
const publicUrl = (
  usable(env('PUBLIC_URL')) ||
  (process.env.VERCEL ? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : PRODUCTION_URL) : 'http://localhost:5173')
).replace(/\/$/, '');

export const config = {
  serverRoot,
  isProd,
  isTest,
  port: Number(env('PORT', '4000')),
  publicUrl,
  corsOrigins: [...new Set([...usable(env('CORS_ORIGINS')).split(','), publicUrl].map((s) => s.trim().replace(/\/$/, '')).filter(Boolean))],

  /** postgres://… uses node-postgres; empty uses embedded PGlite in DATA_DIR (or memory for tests). */
  databaseUrl: env('DATABASE_URL'),
  pgliteDir: isTest ? 'memory://' : env('PGLITE_DIR', path.join(dataDir, 'pglite')),
  dataDir,

  jwtSecret: env('JWT_SECRET', 'dev-only-secret-change-me-0123456789'),
  accessTokenMinutes: Number(env('ACCESS_TOKEN_MINUTES', '15')),
  refreshTokenDays: Number(env('REFRESH_TOKEN_DAYS', '14')),
  requireEmailVerification: bool('REQUIRE_EMAIL_VERIFICATION', isProd),
  requireAdminMfa: bool('REQUIRE_ADMIN_MFA', isProd),

  /** Demo accounts can log in only outside production unless explicitly allowed. */
  demoEnabled: bool('DEMO_ENABLED', !isProd),
  /** Demo data never loads by itself: the app starts empty. Developers can opt in with AUTO_SEED=true (refused in production). */
  autoSeed: bool('AUTO_SEED', false) && !isProd,
  /** Marketplace scheduler (cutoffs, delays…) is not part of the control-room pilot. */
  runScheduler: bool('RUN_SCHEDULER', false),

  storage: {
    driver: env('STORAGE_DRIVER', env('S3_BUCKET') ? 's3' : 'local') as 'local' | 's3',
    localDir: path.join(dataDir, 'files'),
    s3: {
      bucket: env('S3_BUCKET'),
      region: env('S3_REGION', 'ap-south-1'),
      endpoint: env('S3_ENDPOINT') || undefined,
      accessKeyId: env('S3_ACCESS_KEY_ID'),
      secretAccessKey: env('S3_SECRET_ACCESS_KEY'),
      forcePathStyle: bool('S3_FORCE_PATH_STYLE', !!env('S3_ENDPOINT')),
    },
  },
  maxUploadBytes: Number(env('MAX_UPLOAD_MB', '20')) * 1024 * 1024,
  clamavHost: env('CLAMAV_HOST'),
  clamavPort: Number(env('CLAMAV_PORT', '3310')),

  smtpUrl: env('SMTP_URL'),
  mailFrom: env('MAIL_FROM', 'Softlink <no-reply@softlink.local>'),
  mailOverrideTo: env('MAIL_OVERRIDE_TO'),
  whatsapp: { token: env('WHATSAPP_TOKEN'), phoneNumberId: env('WHATSAPP_PHONE_NUMBER_ID') },
  sms: { url: env('SMS_API_URL'), key: env('SMS_API_KEY'), sender: env('SMS_SENDER', 'SFTLNK') },
  anthropicApiKey: env('ANTHROPIC_API_KEY'),
  aiModel: env('AI_MODEL', 'claude-opus-5-5'),
  groqApiKey: env('GROQ_API_KEY'),
  groqModel: env('GROQ_MODEL', 'openai/gpt-oss-120b'),

  schedulerIntervalMs: Number(env('SCHEDULER_INTERVAL_SECONDS', '60')) * 1000,
  queuePollMs: Number(env('QUEUE_POLL_MS', '1000')),
  runWorkers: bool('RUN_WORKERS', !isTest),
  logLevel: env('LOG_LEVEL', isTest ? 'silent' : 'info'),
  webDist: path.resolve(serverRoot, '../web/dist'),

  // Shipment Control Room
  brokerInviteDays: Number(env('BROKER_INVITE_DAYS', '7')),
  brokerSessionHours: Number(env('BROKER_SESSION_HOURS', '12')),
  fileLinkSeconds: Number(env('FILE_LINK_SECONDS', '300')),
  /** A registry snapshot older than this is shown as possibly outdated. */
  registryStaleDays: Number(env('REGISTRY_STALE_DAYS', '30')),
  /**
   * Broker invitations need a working email channel for the one-time code. In production they are
   * refused without SMTP; in development the code goes to the dev outbox (never in production).
   */
  allowDevOutboxInvites: !isProd && bool('ALLOW_DEV_OUTBOX_INVITES', true),
};

if (isProd && config.jwtSecret.startsWith('dev-only')) throw new Error('JWT_SECRET must be set in production');
if (config.jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
