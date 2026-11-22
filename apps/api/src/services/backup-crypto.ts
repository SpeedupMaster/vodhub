import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import { Transform, type TransformCallback } from 'node:stream';

/**
 * 异地备份的加密格式（M9）。只依赖 node:crypto，恢复脚本单独打包后可以拿到任何装了 Node 22 的机器上用。
 *
 *   文件头 33 字节：魔数 "VODHUBE1"(8) | scrypt logN(1) | salt(16) | nonce 前缀(8)
 *   之后是若干块：每块明文最多 1 MiB，AES-256-GCM 加密，密文后跟 16 字节认证标签。
 *   nonce = nonce 前缀(8) + 块序号(4, 大端)；附加数据 1 字节：最后一块为 1，其余为 0。
 *   密钥 = scrypt(口令 NFC, salt, 32, N = 2^logN, r = 8, p = 1)。
 *
 * 分块 + “最后一块”标记：截断、调换、篡改任何一块都会解密失败，不会悄悄恢复出半个数据库。
 */
export const MAGIC = Buffer.from('VODHUBE1', 'ascii');
export const HEADER_LEN = MAGIC.length + 1 + 16 + 8;
export const CHUNK = 1024 * 1024;
const TAG = 16;
const LOG_N = 15;
export const ENC_SUFFIX = '.enc';
export const MIN_PASSPHRASE = 12;

export class BackupCryptoError extends Error {}

function deriveKey(passphrase: string, salt: Buffer, logN: number): Promise<Buffer> {
  return new Promise((ok, fail) =>
    scrypt(passphrase.normalize('NFC'), salt, 32, { N: 2 ** logN, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }, (err, key) => (err ? fail(err) : ok(key))),
  );
}

function nonce(prefix: Buffer, counter: number) {
  const n = Buffer.alloc(12);
  prefix.copy(n, 0);
  n.writeUInt32BE(counter, 8);
  return n;
}

const aad = (final: boolean) => Buffer.from([final ? 1 : 0]);

/** 明文多大，加密后就是多大（上传 S3 需要提前知道长度） */
export function encryptedSize(plainBytes: number) {
  return HEADER_LEN + plainBytes + Math.max(1, Math.ceil(plainBytes / CHUNK)) * TAG;
}

class EncryptStream extends Transform {
  private buf: Buffer = Buffer.alloc(0);
  private counter = 0;
  private headerSent = false;

  constructor(
    private readonly key: Buffer,
    private readonly header: Buffer,
    private readonly prefix: Buffer,
  ) {
    super();
  }

  private seal(data: Buffer, final: boolean) {
    const c = createCipheriv('aes-256-gcm', this.key, nonce(this.prefix, this.counter++));
    c.setAAD(aad(final));
    return Buffer.concat([c.update(data), c.final(), c.getAuthTag()]);
  }

  private sendHeader() {
    if (this.headerSent) return;
    this.headerSent = true;
    this.push(this.header);
  }

  override _transform(chunk: Buffer, _enc: BufferEncoding, done: TransformCallback) {
    this.sendHeader();
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    // 正好 1 MiB 时先留着：要等后面还有没有数据，才知道它是不是最后一块
    while (this.buf.length > CHUNK) {
      this.push(this.seal(this.buf.subarray(0, CHUNK), false));
      this.buf = this.buf.subarray(CHUNK);
    }
    done();
  }

  override _flush(done: TransformCallback) {
    this.sendHeader();
    this.push(this.seal(this.buf, true));
    done();
  }
}

/** 生成一个加密流（随机 salt 和 nonce 前缀；派生密钥要 100 ms 左右） */
export async function createEncryptStream(passphrase: string): Promise<Transform> {
  const salt = randomBytes(16);
  const prefix = randomBytes(8);
  const key = await deriveKey(passphrase, salt, LOG_N);
  const header = Buffer.concat([MAGIC, Buffer.from([LOG_N]), salt, prefix]);
  return new EncryptStream(key, header, prefix);
}

const BAD = '口令不对，或者文件不完整 / 已损坏';

/** 读第一块需要的字节数（文件头 + 至多一整块） */
export const PROBE_LEN = HEADER_LEN + CHUNK + TAG;

/**
 * 只看文件开头（文件头 + 第一块）判断能不能用这个口令解开（M10，重新加密远端旧备份时用）。
 * head 至少要有 min(PROBE_LEN, total) 字节；total 是整个加密文件的长度。
 */
export async function opensWith(head: Buffer, total: number, passphrase: string): Promise<boolean> {
  if (total < HEADER_LEN + TAG || head.length < Math.min(PROBE_LEN, total)) return false;
  if (!head.subarray(0, MAGIC.length).equals(MAGIC)) return false;
  const logN = head[MAGIC.length]!;
  if (logN < 10 || logN > 22) return false;
  const salt = Buffer.from(head.subarray(MAGIC.length + 1, MAGIC.length + 17));
  const prefix = Buffer.from(head.subarray(MAGIC.length + 17, HEADER_LEN));
  const key = await deriveKey(passphrase, salt, logN);
  const final = total - HEADER_LEN <= CHUNK + TAG;
  const block = head.subarray(HEADER_LEN, HEADER_LEN + Math.min(CHUNK + TAG, total - HEADER_LEN));
  const d = createDecipheriv('aes-256-gcm', key, nonce(prefix, 0));
  d.setAAD(aad(final));
  d.setAuthTag(block.subarray(block.length - TAG));
  try {
    d.update(block.subarray(0, block.length - TAG));
    d.final();
    return true;
  } catch {
    return false;
  }
}

/** 解密流。认证失败时报错；调用方应先写到临时文件，成功后再改名 */
export class DecryptStream extends Transform {
  private buf: Buffer = Buffer.alloc(0);
  private key: Buffer | null = null;
  private prefix: Buffer | null = null;
  private counter = 0;

  constructor(private readonly passphrase: string) {
    super();
  }

  private open(data: Buffer, final: boolean) {
    if (data.length < TAG) throw new BackupCryptoError(BAD);
    const d = createDecipheriv('aes-256-gcm', this.key!, nonce(this.prefix!, this.counter++));
    d.setAAD(aad(final));
    d.setAuthTag(data.subarray(data.length - TAG));
    try {
      return Buffer.concat([d.update(data.subarray(0, data.length - TAG)), d.final()]);
    } catch {
      throw new BackupCryptoError(BAD);
    }
  }

  private async readHeader() {
    if (this.key || this.buf.length < HEADER_LEN) return;
    if (!this.buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new BackupCryptoError('不是 VodHub 加密备份文件');
    const logN = this.buf[MAGIC.length]!;
    if (logN < 10 || logN > 22) throw new BackupCryptoError('文件头参数不对，文件可能已损坏');
    const salt = this.buf.subarray(MAGIC.length + 1, MAGIC.length + 17);
    this.prefix = Buffer.from(this.buf.subarray(MAGIC.length + 17, HEADER_LEN));
    this.key = await deriveKey(this.passphrase, Buffer.from(salt), logN);
    this.buf = this.buf.subarray(HEADER_LEN);
  }

  override _transform(chunk: Buffer, _enc: BufferEncoding, done: TransformCallback) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    this.readHeader()
      .then(() => {
        if (!this.key) return done();
        while (this.buf.length > CHUNK + TAG) {
          this.push(this.open(this.buf.subarray(0, CHUNK + TAG), false));
          this.buf = this.buf.subarray(CHUNK + TAG);
        }
        done();
      })
      .catch((err: Error) => done(err));
  }

  override _flush(done: TransformCallback) {
    this.readHeader()
      .then(() => {
        if (!this.key) throw new BackupCryptoError('文件太短，不是完整的加密备份');
        this.push(this.open(this.buf, true));
        done();
      })
      .catch((err: Error) => done(err));
  }
}
