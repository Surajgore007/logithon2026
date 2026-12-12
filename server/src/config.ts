import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(serverRoot, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const env = (key: string, fallback: string) => process.env[key] ?? fallback;
const dataDir = path.resolve(serverRoot, env('DATA_DIR', './data'));

export const config = {
  serverRoot,
  port: Number(env('PORT', '4000')),
  jwtSecret: env('JWT_SECRET', 'dev-only-secret-change-me'),
  jwtExpiresIn: env('JWT_EXPIRES_IN', '7d'),
  publicUrl: env('PUBLIC_URL', 'http://localhost:5173').replace(/\/$/, ''),
  dataDir,
  dbFile: process.env.DB_FILE ?? path.join(dataDir, 'logiconnect.db'),
  uploadDir: path.join(dataDir, 'uploads'),
  autoSeed: env('AUTO_SEED', 'true') === 'true',
  schedulerIntervalMs: Number(env('SCHEDULER_INTERVAL_SECONDS', '60')) * 1000,
  maxUploadBytes: Number(env('MAX_UPLOAD_MB', '20')) * 1024 * 1024,
  clientDist: path.resolve(serverRoot, '../client/dist'),
  isProd: process.env.NODE_ENV === 'production',
};

if (config.isProd && config.jwtSecret === 'dev-only-secret-change-me') {
  throw new Error('JWT_SECRET must be set in production');
}
