/**
 * 解密异地备份：
 *   node dist/decrypt-backup.js <备份.enc> [输出文件]
 * 口令从环境变量 VODHUB_BACKUP_PASSPHRASE 读取，没有时在终端里输入（不回显）。
 * 先写到“输出文件.part”，全部校验通过才改名，失败时删除，不会留下半个备份。
 */
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { DecryptStream, ENC_SUFFIX } from '../services/backup-crypto.ts';

function askHidden(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    // 管道输入：读第一行
    return new Promise((ok) => {
      let s = '';
      stdin.setEncoding('utf8');
      stdin.on('data', (d) => (s += d));
      stdin.on('end', () => ok(s.split(/\r?\n/)[0] ?? ''));
    });
  }
  return new Promise((ok) => {
    process.stderr.write(prompt);
    let s = '';
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.resume();
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stderr.write('\n');
          ok(s);
          return;
        }
        if (c === '\u0003') {
          process.stderr.write('\n');
          process.exit(130);
        }
        if (c === '\u007f' || c === '\b') s = [...s].slice(0, -1).join('');
        else s += c;
      }
    };
    stdin.on('data', onData);
  });
}

async function main() {
  const args = process.argv.slice(2).filter((a) => a !== '--force');
  const force = process.argv.includes('--force');
  const input = args[0];
  if (!input || input === '-h' || input === '--help') {
    console.error('用法：node dist/decrypt-backup.js <备份.enc> [输出文件] [--force]');
    console.error('口令：环境变量 VODHUB_BACKUP_PASSPHRASE，或运行后输入');
    process.exit(input ? 0 : 2);
  }
  const output = args[1] ?? (input.endsWith(ENC_SUFFIX) ? input.slice(0, -ENC_SUFFIX.length) : `${input}.dec`);
  if (existsSync(output) && !force) {
    console.error(`${output} 已存在；确认要覆盖请加 --force`);
    process.exit(1);
  }
  const pass = process.env.VODHUB_BACKUP_PASSPHRASE ?? (await askHidden('加密口令：'));
  if (!pass) {
    console.error('没有口令');
    process.exit(2);
  }
  const part = `${output}.part`;
  try {
    await pipeline(createReadStream(input), new DecryptStream(pass), createWriteStream(part));
    await rename(part, output);
    console.error(`已解密：${output}`);
  } catch (err) {
    await rm(part, { force: true });
    console.error(`解密失败：${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

void main();
