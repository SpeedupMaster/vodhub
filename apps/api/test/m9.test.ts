import type { BackupFile } from '@vodhub/shared';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, type Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDb, type DbHandle } from '../src/db/client.ts';
import { CHUNK, createEncryptStream, DecryptStream, encryptedSize, HEADER_LEN, MAGIC } from '../src/services/backup-crypto.ts';
import type { BackupService } from '../src/services/backups.ts';
import { OffsiteError, OffsiteService } from '../src/services/offsite.ts';
import { SettingsService } from '../src/services/settings.ts';

const PASS = 'correct horse battery staple';

/** 把 buf 分成若干小块送进 stream，收集输出 */
async function run(stream: Transform, buf: Buffer, piece = 64 * 1024): Promise<Buffer> {
  const parts: Buffer[] = [];
  const chunks: Buffer[] = [];
  for (let i = 0; i < buf.length; i += piece) chunks.push(buf.subarray(i, i + piece));
  await pipeline(Readable.from(chunks), stream, async (src: AsyncIterable<Buffer>) => {
    for await (const c of src) parts.push(c);
  });
  return Buffer.concat(parts);
}

const encrypt = async (buf: Buffer, pass = PASS) => run(await createEncryptStream(pass), buf);
const decrypt = (buf: Buffer, pass = PASS, piece?: number) => run(new DecryptStream(pass), buf, piece);

describe('备份加密', () => {
  it.each([0, 1, CHUNK - 1, CHUNK, CHUNK + 1, Math.floor(CHUNK * 2.5)])('%i 字节：大小可预知，解密还原', async (size) => {
    const plain = randomBytes(size);
    const enc = await encrypt(plain);
    expect(enc.length).toBe(encryptedSize(size));
    expect(enc.subarray(0, MAGIC.length).equals(MAGIC)).toBe(true);
    if (size > 64) expect(enc.includes(plain.subarray(0, 64))).toBe(false);
    // 输入切得很碎、或者一次给完都能解开
    expect((await decrypt(enc, PASS, 7919)).equals(plain)).toBe(true);
    expect((await decrypt(enc, PASS, enc.length || 1)).equals(plain)).toBe(true);
  });

  it('同样的内容和口令，每次加密结果都不同（随机盐和 nonce）', async () => {
    const plain = Buffer.from('same bytes');
    expect((await encrypt(plain)).equals(await encrypt(plain))).toBe(false);
  });

  it('口令错、文件被截断、被改动、不是加密文件，都会报错而不是输出坏数据', async () => {
    const plain = randomBytes(CHUNK + 1000);
    const enc = await encrypt(plain);

    await expect(decrypt(enc, 'wrong passphrase!!')).rejects.toThrow('口令不对');
    // 截掉最后一块：最后一块的“结束”标记丢了，不能当成完整文件
    await expect(decrypt(enc.subarray(0, HEADER_LEN + CHUNK + 16))).rejects.toThrow('口令不对，或者文件不完整');
    await expect(decrypt(enc.subarray(0, enc.length - 5))).rejects.toThrow('口令不对');
    await expect(decrypt(enc.subarray(0, 10))).rejects.toThrow();

    const flipped = Buffer.from(enc);
    flipped[HEADER_LEN + 100]! ^= 1;
    await expect(decrypt(flipped)).rejects.toThrow('口令不对');

    const notOurs = Buffer.from(enc);
    notOurs.write('XXXXXXXX', 0);
    await expect(decrypt(notOurs)).rejects.toThrow('不是 VodHub 加密备份文件');
  });
});

// ---------------------------------------------------------------- 加密后异地上传

function fakeDav() {
  const files = new Map<string, Buffer>();
  const body = (req: IncomingMessage) =>
    new Promise<Buffer>((ok) => {
      const parts: Buffer[] = [];
      req.on('data', (c: Buffer) => parts.push(c));
      req.on('end', () => ok(Buffer.concat(parts)));
    });
  const server: Server = createServer(async (req, res) => {
    const key = decodeURIComponent(new URL(req.url!, 'http://x').pathname);
    const data = await body(req);
    if (req.method === 'PUT') {
      files.set(key, data);
      return res.writeHead(201).end();
    }
    if (req.method === 'DELETE') return res.writeHead(files.delete(key) ? 204 : 404).end();
    if (req.method === 'MKCOL') return res.writeHead(405).end();
    if (req.method === 'PROPFIND') {
      const dir = key.endsWith('/') ? key : `${key}/`;
      const hrefs = [dir, ...[...files.keys()].filter((k) => k.startsWith(dir))].map((k) => `<d:response><d:href>${encodeURI(k)}</d:href></d:response>`);
      return res.writeHead(207).end(`<d:multistatus xmlns:d="DAV:">${hrefs.join('')}</d:multistatus>`);
    }
    res.writeHead(400).end();
  });
  return {
    files,
    async start() {
      await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
    close: () => new Promise<void>((ok) => server.close(() => ok())),
  };
}

describe('加密异地备份', () => {
  let handle: DbHandle;
  let dir: string;
  let origin: string;
  const dav = fakeDav();
  const local: BackupFile[] = [];
  const backups = {
    list: async () => [...local].sort((a, b) => b.name.localeCompare(a.name)),
    path: (name: string) => join(dir, name),
  } as unknown as BackupService;

  beforeAll(async () => {
    handle = await openDb('memory:');
    await handle.migrate();
    dir = await mkdtemp(join(tmpdir(), 'vodhub-m9-'));
    origin = await dav.start();
  });

  afterAll(async () => {
    await dav.close();
    await rm(dir, { recursive: true, force: true });
    await handle?.close();
  });

  it('校验口令；上传加密文件，能用口令解回原文件；开关加密会重新上传', async () => {
    const settings = new SettingsService(handle.db);
    const svc = new OffsiteService(settings, backups, { secretKey: 'k'.repeat(32) });
    const webdav = { url: `${origin}/dav/vh`, user: 'me', password: 'pw' };

    await expect(svc.save({ kind: 'webdav', keep: 2, webdav, encrypt: true })).rejects.toThrow('开启加密需要设置口令');
    await expect(svc.save({ kind: 'webdav', keep: 2, webdav, encrypt: true, passphrase: 'short' })).rejects.toBeInstanceOf(OffsiteError);
    const info = await svc.save({ kind: 'webdav', keep: 2, webdav, encrypt: true, passphrase: PASS });
    expect(info).toMatchObject({ encrypt: true, hasPassphrase: true });
    expect(JSON.stringify(info)).not.toContain(PASS);
    expect(JSON.stringify(await settings.offsite())).not.toContain(PASS);

    const plain = randomBytes(CHUNK * 2 + 12345);
    await writeFile(join(dir, 'vodhub-20261121-040000.tar.gz'), plain);
    local.push({ name: 'vodhub-20261121-040000.tar.gz', size: plain.length, createdAt: new Date().toISOString() });

    expect(await svc.upload()).toMatch(/已上传 vodhub-20261121-040000\.tar\.gz\.enc（.*已加密/);
    const up = dav.files.get('/dav/vh/vodhub-20261121-040000.tar.gz.enc')!;
    expect(up.length).toBe(encryptedSize(plain.length));
    expect((await decrypt(up)).equals(plain)).toBe(true);
    expect(await svc.info()).toMatchObject({ lastFile: 'vodhub-20261121-040000.tar.gz', remoteCount: 1 });

    // 只改保留份数：不重传；口令留空表示不改
    expect((await svc.save({ kind: 'webdav', keep: 3, webdav: { ...webdav, password: undefined } })).lastFile).toBe('vodhub-20261121-040000.tar.gz');
    // 换口令 / 关掉加密：下次重新上传
    expect((await svc.save({ kind: 'webdav', keep: 3, webdav, passphrase: 'another long passphrase' })).lastFile).toBeNull();
    await svc.upload();
    expect((await decrypt(dav.files.get('/dav/vh/vodhub-20261121-040000.tar.gz.enc')!, 'another long passphrase')).equals(plain)).toBe(true);

    expect((await svc.save({ kind: 'webdav', keep: 3, webdav, encrypt: false })).lastFile).toBeNull();
    expect(await svc.upload()).not.toMatch('已加密');
    expect(dav.files.get('/dav/vh/vodhub-20261121-040000.tar.gz')!.equals(plain)).toBe(true);
    // 加密和未加密的都算远端备份
    expect((await svc.info()).remoteCount).toBe(2);

    // 加密开着时不能清空口令
    await svc.save({ kind: 'webdav', keep: 3, webdav, encrypt: true });
    await expect(svc.save({ kind: 'webdav', keep: 3, webdav, passphrase: '' })).rejects.toThrow('开启加密需要设置口令');
  });
});
