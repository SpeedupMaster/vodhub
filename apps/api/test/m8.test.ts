import type { BackupFile } from '@vodhub/shared';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDb, type DbHandle } from '../src/db/client.ts';
import type { BackupService } from '../src/services/backups.ts';
import { CODE_COOLDOWN_MS, CODE_TTL_MS, CodeCooldownError, EmailCodes } from '../src/services/codes.ts';
import { OffsiteError, OffsiteService, signV4 } from '../src/services/offsite.ts';
import { SettingsService } from '../src/services/settings.ts';

let handle: DbHandle;

beforeAll(async () => {
  handle = await openDb('memory:');
  await handle.migrate();
});

afterAll(async () => {
  await handle?.close();
});

describe('邮件验证码', () => {
  it('冷却、错误次数上限、过期、一次性', async () => {
    let t = Date.UTC(2026, 10, 22);
    const codes = new EmailCodes(handle.db, 'secret', () => t);
    const c1 = await codes.issue('u1', 'reset');
    expect(c1).toMatch(/^\d{6}$/);
    await expect(codes.issue('u1', 'reset')).rejects.toBeInstanceOf(CodeCooldownError);
    // 不同用途 / 用户互不影响
    await codes.issue('u1', 'verify');
    const other = await codes.issue('u2', 'reset');

    const wrong = c1 === '000000' ? '111111' : '000000';
    if (other !== c1) expect(await codes.consume('u2', 'reset', null, c1)).toBe(false);
    expect(await codes.consume('u1', 'reset', null, wrong)).toBe(false);
    expect(await codes.consume('u1', 'reset', null, c1)).toBe(true);
    expect(await codes.consume('u1', 'reset', null, c1)).toBe(false); // 用过就删

    // 试满 5 次后，正确的也不行
    t += CODE_COOLDOWN_MS;
    const c2 = await codes.issue('u1', 'reset');
    const bad = c2 === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect(await codes.consume('u1', 'reset', null, bad)).toBe(false);
    expect(await codes.consume('u1', 'reset', null, c2)).toBe(false);

    // 过期
    t += CODE_COOLDOWN_MS;
    const c3 = await codes.issue('u1', 'reset');
    t += CODE_TTL_MS;
    expect(await codes.consume('u1', 'reset', null, c3)).toBe(false);

    // 重新发送会作废旧的
    const c4 = await codes.issue('u1', 'reset');
    t += CODE_COOLDOWN_MS;
    const c5 = await codes.issue('u1', 'reset');
    if (c4 !== c5) expect(await codes.consume('u1', 'reset', null, c4)).toBe(false);
    expect(await codes.consume('u1', 'reset', null, c5)).toBe(true);
  });
});

describe('S3 签名（AWS Signature V4）', () => {
  // AWS 文档里的示例：https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
  const base = {
    region: 'us-east-1',
    accessKey: 'AKIAIOSFODNN7EXAMPLE',
    secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    now: new Date('2013-05-24T00:00:00Z'),
  };

  it('GET Object', () => {
    const h = signV4({ ...base, method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', headers: { Range: 'bytes=0-9' } });
    expect(h.authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );
    expect(h['x-amz-date']).toBe('20130524T000000Z');
    expect(h.host).toBeUndefined();
  });

  it('GET Bucket（带查询参数）', () => {
    const h = signV4({ ...base, method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J' });
    expect(h.authorization).toMatch(/Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7$/);
  });
});

// ---------------------------------------------------------------- 异地备份

/** 只认本测试用到的几个请求的假 S3 / WebDAV 服务 */
function fakeStorage() {
  const files = new Map<string, Buffer>();
  const seen: { method: string; url: string; auth: string }[] = [];
  let denyPut = false;
  const body = (req: IncomingMessage) =>
    new Promise<Buffer>((ok) => {
      const parts: Buffer[] = [];
      req.on('data', (c: Buffer) => parts.push(c));
      req.on('end', () => ok(Buffer.concat(parts)));
    });
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://x');
    const auth = req.headers.authorization ?? '';
    seen.push({ method: req.method!, url: req.url!, auth });
    const data = await body(req);
    const isS3 = url.pathname.startsWith('/bk');
    if (isS3 ? !auth.startsWith('AWS4-HMAC-SHA256 Credential=AK/') : auth !== `Basic ${Buffer.from('me:pw').toString('base64')}`) {
      res.writeHead(403).end('<Error><Code>AccessDenied</Code></Error>');
      return;
    }
    const key = decodeURIComponent(url.pathname);
    if (req.method === 'PUT') {
      if (denyPut) return res.writeHead(507).end();
      files.set(key, data);
      return res.writeHead(isS3 ? 200 : 201).end();
    }
    if (req.method === 'DELETE') return res.writeHead(files.delete(key) ? 204 : 404).end();
    if (req.method === 'GET' && isS3 && url.searchParams.get('list-type') === '2') {
      const prefix = `/bk/${url.searchParams.get('prefix') ?? ''}`;
      const keys = [...files.keys()].filter((k) => k.startsWith(prefix)).map((k) => `<Contents><Key>${k.slice(4)}</Key></Contents>`);
      return res.writeHead(200, { 'content-type': 'application/xml' }).end(`<ListBucketResult>${keys.join('')}</ListBucketResult>`);
    }
    if (req.method === 'MKCOL') {
      const exists = files.has(key);
      files.set(key, Buffer.alloc(0));
      return res.writeHead(exists ? 405 : 201).end();
    }
    if (req.method === 'PROPFIND') {
      const dir = key.endsWith('/') ? key : `${key}/`;
      const hrefs = [dir, ...[...files.keys()].filter((k) => k.startsWith(dir) && k !== dir)].map(
        (k) => `<d:response><d:href>${encodeURI(k)}</d:href></d:response>`,
      );
      return res.writeHead(207, { 'content-type': 'application/xml' }).end(`<d:multistatus xmlns:d="DAV:">${hrefs.join('')}</d:multistatus>`);
    }
    res.writeHead(400).end();
  });
  return {
    files,
    seen,
    deny: (v: boolean) => (denyPut = v),
    async start() {
      await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
    close: () => new Promise<void>((ok) => server.close(() => ok())),
  };
}

describe('异地备份', () => {
  let dir: string;
  let origin: string;
  const store = fakeStorage();
  const local: BackupFile[] = [];
  const backups = {
    list: async () => [...local].sort((a, b) => b.name.localeCompare(a.name)),
    path: (name: string) => join(dir, name),
  } as unknown as BackupService;

  const addLocal = async (name: string, content: string) => {
    await writeFile(join(dir, name), content);
    local.push({ name, size: content.length, createdAt: new Date().toISOString() });
  };

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'vodhub-offsite-'));
    origin = await store.start();
  });

  afterAll(async () => {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('S3：校验配置、测试连接、上传最新备份并清理远端旧备份', async () => {
    const settings = new SettingsService(handle.db);
    const svc = new OffsiteService(settings, backups, { secretKey: 'k'.repeat(32) });
    const s3 = { endpoint: origin, region: 'us-east-1', bucket: 'bk', prefix: '/vodhub', accessKey: 'AK', pathStyle: true };

    await expect(svc.save({ kind: 's3', keep: 2, s3: { ...s3, endpoint: 'ftp://x' } })).rejects.toBeInstanceOf(OffsiteError);
    await expect(svc.save({ kind: 's3', keep: 2, s3: { ...s3, bucket: 'Bad_Bucket' } })).rejects.toThrow('存储桶');
    await expect(svc.save({ kind: 's3', keep: 2, s3 })).rejects.toThrow('Secret Key');
    const info = await svc.save({ kind: 's3', keep: 2, s3: { ...s3, secretKey: 'super-secret-key' } });
    expect(info).toMatchObject({ kind: 's3', keep: 2, s3: { prefix: 'vodhub', hasSecret: true } });
    expect(JSON.stringify(info)).not.toContain('super-secret');
    expect(JSON.stringify(await settings.offsite())).not.toContain('super-secret');

    expect(await svc.test()).toEqual({ ok: true, files: 0 });
    expect(store.files.size).toBe(0); // 测试文件已删除

    expect(await svc.upload()).toBe('还没有本地备份');
    // 远端已有两份旧备份和一个别的文件
    store.files.set('/bk/vodhub/vodhub-20261101-040000.tar.gz', Buffer.from('old1'));
    store.files.set('/bk/vodhub/vodhub-20261102-040000.tar.gz', Buffer.from('old2'));
    store.files.set('/bk/vodhub/readme.txt', Buffer.from('keep me'));
    await addLocal('vodhub-20261120-040000.tar.gz', 'older local');
    await addLocal('vodhub-20261121-040000.tar.gz', 'latest backup bytes');

    expect(await svc.upload()).toMatch('已上传 vodhub-20261121-040000.tar.gz');
    expect(store.files.get('/bk/vodhub/vodhub-20261121-040000.tar.gz')?.toString()).toBe('latest backup bytes');
    expect([...store.files.keys()].sort()).toEqual([
      '/bk/vodhub/readme.txt',
      '/bk/vodhub/vodhub-20261102-040000.tar.gz',
      '/bk/vodhub/vodhub-20261121-040000.tar.gz',
    ]);
    const put = store.seen.find((r) => r.method === 'PUT' && r.url.endsWith('20261121-040000.tar.gz'))!;
    expect(put.auth).toMatch(/SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    expect(await svc.info()).toMatchObject({ lastFile: 'vodhub-20261121-040000.tar.gz', remoteCount: 2, lastError: null, uploading: false });

    // 已经传过就跳过
    expect(await svc.upload()).toMatch('已上传');
    expect(store.seen.filter((r) => r.method === 'PUT').length).toBe(2);

    // 失败时记下原因并抛错（后台任务据此告警）
    store.deny(true);
    await expect(svc.upload(true)).rejects.toThrow('HTTP 507');
    expect((await svc.info()).lastError).toMatch('507');
    store.deny(false);

    // 只改保留份数不清空上传记录；换了桶就清空
    expect((await svc.save({ kind: 's3', keep: 3, s3 })).lastFile).toBe('vodhub-20261121-040000.tar.gz');
    expect((await svc.save({ kind: 's3', keep: 3, s3: { ...s3, bucket: 'other' } })).lastFile).toBeNull();
  });

  it('WebDAV：自动建目录、Basic 认证、清理旧备份；密码错误时报错', async () => {
    store.files.clear();
    const settings = new SettingsService(handle.db);
    const svc = new OffsiteService(settings, backups, { secretKey: 'k'.repeat(32) });
    await svc.save({ kind: 'webdav', keep: 1, webdav: { url: `${origin}/dav/vodhub`, user: 'me', password: 'pw' } });
    expect((await svc.info()).webdav).toEqual({ url: `${origin}/dav/vodhub`, user: 'me', hasPassword: true });

    expect(await svc.test()).toEqual({ ok: true, files: 0 });
    store.files.set('/dav/vodhub/vodhub-20261101-040000.dump', Buffer.from('old'));
    expect(await svc.upload()).toMatch('远端保留 1 份');
    expect([...store.files.keys()].filter((k) => k !== '/dav/vodhub/').sort()).toEqual(['/dav/vodhub/vodhub-20261121-040000.tar.gz']);

    // 密码不传表示不改；传错了测试连接会失败
    await svc.save({ kind: 'webdav', keep: 1, webdav: { url: `${origin}/dav/vodhub`, user: 'me' } });
    expect((await svc.test()).ok).toBe(true);
    await svc.save({ kind: 'webdav', keep: 1, webdav: { url: `${origin}/dav/vodhub`, user: 'me', password: 'wrong' } });
    await expect(svc.test()).rejects.toThrow('HTTP 403');

    // 关闭后不再上传
    await svc.save({ kind: 'none', keep: 1 });
    expect(await svc.enabled()).toBe(false);
    expect(await svc.upload()).toBe('未配置异地备份');
  });
});
