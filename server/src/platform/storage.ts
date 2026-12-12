import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config';

/** File storage behind one interface: local disk in development, S3-compatible in production. */
export interface StorageDriver {
  name: 'local' | 's3';
  put(key: string, body: Buffer, mime: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
}

class LocalStorage implements StorageDriver {
  name = 'local' as const;
  constructor(private root: string) {}
  private resolve(key: string) {
    const full = path.resolve(this.root, key);
    if (!full.startsWith(path.resolve(this.root) + path.sep)) throw new Error('Invalid storage key');
    return full;
  }
  async put(key: string, body: Buffer) {
    const full = this.resolve(key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, body);
  }
  get(key: string) {
    return fs.readFile(this.resolve(key));
  }
  async remove(key: string) {
    await fs.rm(this.resolve(key), { force: true });
  }
}

class S3Storage implements StorageDriver {
  name = 's3' as const;
  private clientP = import('@aws-sdk/client-s3').then((m) => ({
    m,
    client: new m.S3Client({
      region: config.storage.s3.region,
      endpoint: config.storage.s3.endpoint,
      forcePathStyle: config.storage.s3.forcePathStyle,
      credentials: config.storage.s3.accessKeyId
        ? { accessKeyId: config.storage.s3.accessKeyId, secretAccessKey: config.storage.s3.secretAccessKey }
        : undefined,
    }),
  }));
  async put(key: string, body: Buffer, mime: string) {
    const { m, client } = await this.clientP;
    await client.send(new m.PutObjectCommand({ Bucket: config.storage.s3.bucket, Key: key, Body: body, ContentType: mime, ServerSideEncryption: 'AES256' }));
  }
  async get(key: string) {
    const { m, client } = await this.clientP;
    const out = await client.send(new m.GetObjectCommand({ Bucket: config.storage.s3.bucket, Key: key }));
    return Buffer.from(await out.Body!.transformToByteArray());
  }
  async remove(key: string) {
    const { m, client } = await this.clientP;
    await client.send(new m.DeleteObjectCommand({ Bucket: config.storage.s3.bucket, Key: key }));
  }
}

let driver: StorageDriver | null = null;
export function storage(): StorageDriver {
  driver ??= config.storage.driver === 's3' ? new S3Storage() : new LocalStorage(config.storage.localDir);
  return driver;
}
export function setStorage(d: StorageDriver) {
  driver = d;
}
