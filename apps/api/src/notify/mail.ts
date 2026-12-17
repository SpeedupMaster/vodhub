import type { SmtpSecurity } from '@vodhub/shared';

export interface SmtpConfig {
  host: string;
  port: number;
  security: SmtpSecurity;
  user: string;
  pass: string;
  from: string;
}

export interface MailMessage {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** 按 SMTP 配置创建发送器（测试注入假的） */
export type MailTransportFactory = (cfg: SmtpConfig) => { sendMail(m: MailMessage): Promise<unknown> };

export const smtpTransport: MailTransportFactory = (cfg) => ({
  async sendMail(m) {
    const { default: nodemailer } = await import('nodemailer');
    const transport = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      // tls：465 端口直接加密；starttls：587 端口先明文再升级（必须升级成功）；none：不加密（只用于内网中继）
      secure: cfg.security === 'tls',
      requireTLS: cfg.security === 'starttls',
      ignoreTLS: cfg.security === 'none',
      auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
    return transport.sendMail(m);
  },
});

export const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

/** a***@example.com */
export function maskEmail(address: string) {
  const [local = '', domain = ''] = address.split('@');
  return `${local.slice(0, 1)}${'*'.repeat(Math.min(3, Math.max(1, local.length - 1)))}@${domain}`;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 通知邮件正文：纯文本 + 简单 HTML */
export function renderMail(msg: { title: string; body: string; url: string | null; footer?: string }) {
  const footer = msg.footer ?? '可在 VodHub 的“推送设置”里停用或删除邮件提醒。';
  const text = [msg.body, msg.url ? `打开：${msg.url}` : '', `—— ${footer}`].filter(Boolean).join('\n\n');
  const lines = msg.body
    .split('\n')
    .map((l) => escapeHtml(l))
    .join('<br>');
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f6f9;font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;color:#0b0c0e">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:10px;padding:24px 28px;border:1px solid #e6eaf2">
<div style="font-size:13px;color:#3d5a99;font-weight:600;letter-spacing:.04em">VodHub</div>
<h1 style="font-size:19px;line-height:1.4;margin:8px 0 12px">${escapeHtml(msg.title)}</h1>
${lines ? `<p style="font-size:15px;line-height:1.7;margin:0 0 18px;color:#3c4252">${lines}</p>` : ''}
${msg.url ? `<a href="${escapeHtml(msg.url)}" style="display:inline-block;padding:10px 18px;border-radius:6px;background:#0b0c0e;color:#fff;text-decoration:none;font-size:14px">去看看</a>` : ''}
<p style="font-size:12px;color:#7c8496;margin:22px 0 0">${escapeHtml(footer)}</p>
</div></body></html>`;
  return { text, html };
}
