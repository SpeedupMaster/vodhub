# ---- 构建 ----
FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN pnpm install --frozen-lockfile
COPY . .
# 纯 JS 依赖已由 tsup 打包进 apps/api/dist，运行时镜像无需 node_modules；
# 迁移目录仅保留运行所需的 *.sql 与 meta/_journal.json
RUN pnpm build \
 && mkdir -p /out/dist /out/drizzle/meta /out/web \
 && printf '{"type":"module"}\n' > /out/package.json \
 && cp -r apps/api/dist/. /out/dist/ \
 && cp apps/api/drizzle/*.sql /out/drizzle/ \
 && cp apps/api/drizzle/meta/_journal.json /out/drizzle/meta/ \
 && cp -r apps/web/dist/. /out/web/

# ---- 运行 ----
# 跟踪 Alpine 3 最新稳定分支，确保 postgresql-client 的 pg_dump 主版本不落后于外部 PostgreSQL 服务端
FROM alpine:3
# nodejs：Alpine 官方动态链接当前 Node LTS（不含 npm/yarn/corepack/头文件）
# tzdata：使 TZ=Asia/Shanghai 对系统时区与每日备份钟点生效
# postgresql-client：提供最新主版本 pg_dump，向下兼容外部 PostgreSQL 服务端每日备份
RUN apk add --no-cache nodejs tzdata postgresql-client \
 && addgroup -g 1000 -S node \
 && adduser -u 1000 -S node -G node \
 && mkdir -p /data/backups /data/image-cache \
 && chown -R node:node /data
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 WEB_DIST=/app/web \
    BACKUP_DIR=/data/backups IMAGE_CACHE_DIR=/data/image-cache
COPY --from=build --chown=node:node /out .
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:8787/api/health || exit 1
CMD ["node", "--max-semi-space-size=2", "--optimize-for-size", "dist/main.js"]
