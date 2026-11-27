/**
 * 后端统一业务异常基类。
 * 路由层只需捕获 AppError 并按 err.status 返回，避免冗长的 instanceof 分支。
 */
export class AppError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = new.target.name;
  }
}
