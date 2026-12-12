import fs from 'node:fs';
import { closeDb, initDb } from '../db/client';
import { OFFICIAL_INDEXES, importNoticeIndex, registryStatus } from '../modules/controlroom/registry';

/**
 * Import the Customs Broker notice indexes published by Mumbai Customs Zone-I.
 *
 *   npm run registry:import                       – download the official pages now
 *   npm run registry:import -- --file page.html --url <official url> --title "<title>" [--retrieved 2026-12-12]
 *                                                 – import a page you saved yourself (keeps the official URL)
 *
 * Only official pages are fetched; nothing behind a CAPTCHA or login is accessed.
 */
const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

await initDb();
try {
  const file = arg('file');
  if (file) {
    const url = arg('url');
    const title = arg('title');
    if (!url || !title || !/^https:\/\/[a-z0-9.-]+\.gov\.in\//.test(url)) throw new Error('--url (official https://….gov.in address) and --title are required with --file');
    const r = await importNoticeIndex({ url, title, html: fs.readFileSync(file, 'utf8'), retrievedAt: arg('retrieved') ? new Date(arg('retrieved')!) : fs.statSync(file).mtime });
    console.log(title, r);
  } else {
    for (const src of OFFICIAL_INDEXES) {
      const res = await fetch(src.url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; registry-snapshot)' }, signal: AbortSignal.timeout(60_000) });
      if (!res.ok) {
        console.error(`${src.url}: HTTP ${res.status} – skipped`);
        continue;
      }
      const html = await res.text();
      const r = await importNoticeIndex({ url: src.url, title: src.title, html, retrievedAt: new Date() });
      console.log(src.title, r);
    }
  }
  const s = await registryStatus();
  console.log(`Registry: ${s.brokers} licence numbers; latest notice ${s.latestNoticeDate}; snapshot ${s.latestRetrievedAt?.toISOString()}`);
} finally {
  await closeDb();
}
