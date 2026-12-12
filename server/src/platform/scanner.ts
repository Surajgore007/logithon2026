import net from 'node:net';
import { config } from '../config';
import { logger } from '../lib/logger';

/**
 * Malware-scan hook. With CLAMAV_HOST set, every upload is streamed to clamd (INSTREAM);
 * otherwise files are stored as "not scanned" and the UI shows that status honestly.
 */
export type ScanResult = 'clean' | 'infected' | 'not_scanned' | 'error';
export const scannerMode = () => (config.clamavHost ? 'clamav' : 'none');

export async function scanBuffer(buf: Buffer): Promise<ScanResult> {
  if (!config.clamavHost) return 'not_scanned';
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: config.clamavHost, port: config.clamavPort });
    let reply = '';
    sock.setTimeout(20_000);
    sock.on('connect', () => {
      sock.write('zINSTREAM\0');
      for (let i = 0; i < buf.length; i += 64 * 1024) {
        const chunk = buf.subarray(i, i + 64 * 1024);
        const len = Buffer.alloc(4);
        len.writeUInt32BE(chunk.length);
        sock.write(len);
        sock.write(chunk);
      }
      sock.write(Buffer.alloc(4));
    });
    sock.on('data', (d) => (reply += d.toString()));
    sock.on('end', () => resolve(/FOUND/.test(reply) ? 'infected' : /OK/.test(reply) ? 'clean' : 'error'));
    sock.on('timeout', () => {
      sock.destroy();
      resolve('error');
    });
    sock.on('error', (err) => {
      logger.warn({ err: err.message }, 'clamav scan failed');
      resolve('error');
    });
  });
}
