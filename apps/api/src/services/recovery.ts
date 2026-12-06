import type { Logger } from '../collector/collector.ts';
import { EMAIL_RE, maskEmail } from '../notify/mail.ts';
import type { NotifyService } from '../notify/service.ts';
import { CodeCooldownError } from './codes.ts';
import { UserError, type UsersService, validPassword } from './users.ts';

/**
 * 忘记密码：给账号在“推送设置”里验证过的邮箱发 6 位验证码，输入验证码后设置新密码。
 * 不管账号是否存在都返回同样的结果，避免被用来探测用户名和邮箱。
 */
export class RecoveryService {
  constructor(
    private readonly users: UsersService,
    private readonly notify: NotifyService,
    private readonly log?: Logger,
  ) {}

  /** 找回密码是否可用：登录模式且配置了 SMTP */
  async available() {
    return (await this.users.authRequired()) && (await this.notify.mailConfigured());
  }

  /** 用户名或验证过的邮箱 → 账号 */
  private async find(login: string) {
    const v = login.trim();
    if (!v) return null;
    if (EMAIL_RE.test(v)) {
      const key = await this.notify.userByEmail(v);
      return key ? this.users.byKey(key) : null;
    }
    return this.users.findByUsername(v);
  }

  /** 申请验证码；结果对外总是一样的 */
  async request(login: string): Promise<void> {
    if (!(await this.users.authRequired())) throw new UserError('现在是免密码模式，不需要找回密码');
    if (!(await this.notify.mailConfigured())) throw new UserError('站点没有配置邮件服务，请联系管理员重置密码');
    const user = await this.find(login);
    if (!user || user.disabled) return;
    const emails = await this.notify.verifiedEmails(user.key);
    if (!emails.length) return;
    let code: string;
    try {
      code = await this.notify.codes.issue(user.key, 'reset');
    } catch (err) {
      if (err instanceof CodeCooldownError) return; // 1 分钟内发过了
      throw err;
    }
    const body = [
      `有人（希望是你）在找回 VodHub 账号“${user.username}”的密码。`,
      `验证码：${code}，15 分钟内有效。`,
      '如果不是你本人操作，忽略这封邮件即可，密码不会改变。',
    ].join('\n');
    for (const to of emails) {
      try {
        await this.notify.sendSystemMail(to, `VodHub 找回密码验证码 ${code}`, {
          title: `找回密码验证码：${code}`,
          body,
        });
      } catch (err) {
        this.log?.warn({ to: maskEmail(to), err: (err as Error).message }, '找回密码邮件发送失败');
      }
    }
  }

  /** 用验证码设置新密码；成功返回账号 key 和新的 sessionVersion（其他设备退出登录） */
  async reset(login: string, code: string, password: string): Promise<{ key: string; version: number }> {
    validPassword(password);
    const user = await this.find(login);
    if (!user || user.disabled || !(await this.notify.codes.consume(user.key, 'reset', null, code))) {
      throw new UserError('验证码不对或已过期');
    }
    const version = await this.users.resetPassword(user.key, password);
    return { key: user.key, version };
  }
}
