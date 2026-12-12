// Usage: npm run seed            -> seed an empty database
//        npm run seed -- --reset -> delete the database and uploads, then seed
import fs from 'node:fs';
import path from 'node:path';

process.removeAllListeners('warning');
const { config } = await import('../config');
if (process.argv.includes('--reset')) {
  for (const f of [config.dbFile, `${config.dbFile}-wal`, `${config.dbFile}-shm`]) if (fs.existsSync(f)) fs.rmSync(f);
  if (fs.existsSync(config.uploadDir)) fs.rmSync(config.uploadDir, { recursive: true });
  console.log('[seed] database reset');
}
const { seedDemoData } = await import('./seed');
const { scalar } = await import('./index');
if (scalar<number>('SELECT COUNT(*) FROM organizations')) {
  console.log('[seed] database already has data - use "npm run seed -- --reset" to start over');
} else {
  seedDemoData();
}
console.log(`[seed] ${path.relative(process.cwd(), config.dbFile)}`);
