# VodHub

私人影视站：接入苹果 CMS v10 采集源，跨源智能合并影片，内置 m3u8 去广告代理、多线路健康检测与自动切线、追剧多渠道提醒、TMDB 元数据与本地推荐。

## 核心能力

- **采集与跨源融合**：支持苹果 CMS v10（JSON / XML），自动识别并仅保留 m3u8 线路，按分类猜测绑定并屏蔽伦理/福利类；支持按豆瓣 ID 与归一化片名自动合并，以及带双侧视觉预览与批量智能互补融合的「待确认合并」工作台。
- **播放与去广告**：`hls.js` 播放器支持故障自动切换线路、本机浏览器按集测速与本地测速优先排序（结果仅保存在当前设备 `localStorage`）、片头片尾跳过、自动连播、画中画、网页全屏与画面截图。服务端 m3u8 代理通过 R1–R5 启发式规则与自定义正则规则（内置 ReDoS 校验）过滤插播切片广告，ts 分片仍由浏览器直连源 CDN。
- **三层健康检测与熔断**：接口层（5 分钟）、播放层（30 分钟）、用户层（实时上报）共同计算健康分，接口连续失败自动触发指数退避熔断，并支持最多 5 个备用接口地址自动回退。
- **追剧、预约与多渠道推送**：追剧专项采集（防抖 + 可播放校验）、关键词预约上线、按周更新日历；支持站内信、浏览器推送（Web Push）、Telegram、Bark、Webhook 与 SMTP 邮件（含邮箱验证码与频控），支持免打扰时段、每日汇总与按用户时区计算。
- **TMDB 元数据与海报代理**：后台配置 TMDB v3/v4 密钥后定时补全评分、简介、演职员、海报/背景图及分集排期；图片代理带源请求头防盗链、严格魔数校验与磁盘缓存（按需安装可选模块 `sharp` 时亦支持 WebP 缩放转码）。
- **收藏、统计与本地推荐**：收藏支持自定义分组与备注；按用户隐藏不感兴趣分类；观看统计支持多周期趋势、热力图、CSV 导出（防公式注入）、年度回顾与 PNG 分享图；详情页「相似影片」与首页「为你推荐」全部在本地服务器基于本站数据计算。
- **多用户与安全加固**：支持免密码开发模式、站长密码与登录模式；后台支持**管理员手动添加成员**与可选的站点开放注册开关；支持 TOTP 两步验证与一次性恢复码、登录设备列表管理、邮箱找回密码；敏感配置使用按子系统（`notify` / `tmdb` / `2fa`）HKDF 隔离派生的 AES-256-GCM 加密，支持 `SECRET_KEY` / `OLD_SECRET_KEY` 平滑轮换与启动自动重加密；全链路出站请求默认拦截内网与私网地址（防 SSRF）并支持优雅停机。
- **本地定时备份与系统告警**：每日自动备份（PGlite 导出 `.tar.gz`，PostgreSQL 调用 `pg_dump -Fc`），保留指定份数并支持后台手动备份与下载；任务失败或恢复时自动通知管理员。
- **PWA**：支持「添加到主屏幕」、Service Worker 外壳缓存与浏览器通知直达。

## 本地开发

需要 Node.js 22+ 与 pnpm 11+（`corepack enable`）。未设置 `DATABASE_URL` 时自动使用内嵌 PGlite，数据保存在 `./data/pglite`，无需额外安装数据库。

```bash
pnpm install
pnpm mock:cms     # 可选：启动模拟资源站（127.0.0.1:8790），片名均为虚构
pnpm dev          # API http://127.0.0.1:8787 + Web http://localhost:5173
```

打开 `http://localhost:5173/admin/sources` 添加采集源。演示时可使用模拟资源站：

| 名称    | 接口地址                                      | 说明                                                 |
| ------- | --------------------------------------------- | ---------------------------------------------------- |
| 演示源A | `http://127.0.0.1:8790/a/api.php/provide/vod` | 正常；每集 m3u8 插入假广告，可用于体验去广告与调试器 |
| 演示源B | `http://127.0.0.1:8790/b/api.php/provide/vod` | 播放地址失效；调高权重后可演示自动切线               |

## 常用脚本

```bash
pnpm lint         # Biome 代码检查与格式校验
pnpm lint:fix     # Biome 安全自动修复与格式化
pnpm format       # 仅执行格式化
pnpm typecheck    # 全仓库 TypeScript / Vue 类型检查
pnpm test         # 运行 shared / web / api 全部单元测试与集成测试
pnpm build        # 构建前端静态资源与 API 产物
pnpm start        # 以生产模式启动 API（同时托管前端页面）
pnpm db:generate  # 生成 Drizzle 数据库迁移文件
```

## Docker 部署

镜像由 GitHub Actions 自动构建多架构产物（`linux/amd64` / `linux/arm64`）并发布到 GHCR：`ghcr.io/speedupmaster/vodhub:latest`。

```bash
cp .env.example .env   # 必填：SITE_PASSWORD、COOKIE_SECRET、外部 PostgreSQL 的 DATABASE_URL
docker compose pull
docker compose up -d   # 默认监听 8787（可通过 HOST_PORT 调整映射端口）
```

> `docker-compose.yml` 不内置数据库容器，且 Docker 镜像为控制体积与内存已移除内嵌 PGlite，必须通过 `.env` 中的 `DATABASE_URL` 连接外部 PostgreSQL（本地源码开发仍默认支持内嵌 PGlite）。如需本地源码构建，可执行 `docker build -t vodhub .`。

关键环境变量说明（完整列表见 `.env.example`）：

| 变量                                         | 说明                                                                                          |
| -------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `SITE_PASSWORD`                              | 生产环境必填，站长账号初始密码；站长在「账号」页设置个人密码后不再使用它登录                  |
| `COOKIE_SECRET`                              | 生产环境必填，至少 32 位随机字符，用于会话签名；未设 `SECRET_KEY` 时兼作加密主密钥            |
| `SECRET_KEY` / `OLD_SECRET_KEY`              | 可选的独立数据库敏感配置加密密钥；密钥轮换时填入 `OLD_SECRET_KEY`，启动后会自动重加密历史密文 |
| `COOKIE_SECURE`                              | 局域网纯 HTTP 访问时设为 `false`，否则浏览器不会保存登录 Cookie；公网建议走 HTTPS 反代        |
| `TRUST_PROXY`                                | 默认 `false`；部署在 Nginx / Caddy / Cloudflare 后按需设为代理跳数（如 `1`）或可信网段        |
| `ALLOW_PRIVATE_URLS`                         | 生产环境默认 `false`（禁止出站请求访问内网地址，防 SSRF）；开发环境默认 `true`                |
| `DATABASE_URL`                               | PostgreSQL 连接串（Docker 部署必填）；本地开发留空则使用内嵌 PGlite（`./data/pglite`）        |
| `PUBLIC_URL`                                 | 站点公网地址（如 `https://vod.example.com`），外部推送消息会据此拼接直达链接                  |
| `IMAGE_PROXY`                                | 默认 `true`；服务端代理并缓存海报/背景图，`false` 时直接跳转原图                              |
| `BACKUP_DIR` / `BACKUP_KEEP` / `BACKUP_HOUR` | 本地每日备份目录（默认 `/data/backups`）、保留份数（默认 `7`）与触发小时（默认 `4`）          |
| `RESET_OWNER_PASSWORD`                       | 忘记站长密码且无法邮箱找回时临时设为 `true` 重启，可清除站长密码与两步验证                    |

`/api/health` 会检查数据库连通性，异常时返回 503，可供 Docker `HEALTHCHECK` 与反向代理探活使用。

## 备份与恢复

每日定时备份文件默认存放在 `BACKUP_DIR`（Docker 卷 `/data/backups`）：

1. 停止 VodHub 服务（`docker compose stop app` 或结束进程）。
2. **PGlite（`.tar.gz`）**：备份当前 `data/pglite` 后，将压缩包解压回 `data/pglite`。
3. **PostgreSQL（`.dump`）**：执行 `pg_restore --clean --if-exists -d <数据库> <备份文件>`（Docker 镜像已内置 Alpine 最新主版本 `postgresql-client`，向下兼容更低版本的 PostgreSQL 服务端）。
4. 使用原有的 `SECRET_KEY` / `COOKIE_SECRET` 启动服务，保证已加密的推送渠道、SMTP、TMDB 与两步验证密钥可正常解密。

## 项目结构

```text
apps/api         Fastify 5 + Drizzle + PGlite/PostgreSQL：采集、目录、HLS 代理、健康检测、追剧推送、后台与定时任务
apps/web         Vue 3.5 + Vite 8 + hls.js：前台观影与播放器、追剧/收藏/统计、更新日历与管理后台
packages/shared  前后端共用：片名归一化、集数与播放串解析、m3u8 广告过滤核心、时区与设备识别、共享类型
designs/         UI/UX 设计稿
```

## 运维与设计备注

- **单进程内建调度器**：定时采集、健康检测、追剧比对、推送队列与清理任务均由 API 进程内的 `TaskRunner` 统一调度（同名任务互斥，支持后台手动触发），收到 `SIGINT` / `SIGTERM` 时会通过 `AbortSignal` 通知任务优雅中止并等待资源释放后再退出，无需额外维护 Redis / BullMQ。
- **去广告过滤策略**：按 `#EXT-X-DISCONTINUITY` 分段并使用 R1–R5 启发式规则与自定义规则（域名 / 路径包含 / 正则）综合打分，默认阈值 60；首尾两段仅命中自定义规则才移除，单集移除时长超过上限比例（默认 10%）时自动放弃过滤以防误伤正片。
- **成员管理方式**：管理员可在后台「用户」页直接手动添加成员（支持指定密码或自动生成一次性临时密码），也可按需开启站点公开注册开关；支持停用、重置密码、关闭成员两步验证与删除账号。
- **线路测速策略**：测速在浏览器端发起，仅反映当前设备到各片源线路的真实速度，记录保存在当前浏览器 `localStorage` 中，不上传服务器、不跨账号共享。
