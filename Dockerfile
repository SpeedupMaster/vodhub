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
RUN pnpm build
# 只带生产依赖的 API 目录 + 迁移文件 + 前端产物
RUN pnpm --filter @vodhub/api deploy --prod --legacy /out \
 && mkdir -p /out/dist /out/drizzle /out/web \
 && cp -r apps/api/dist/. /out/dist/ \
 && cp -r apps/api/drizzle/. /out/drizzle/ \
 && cp -r apps/web/dist/. /out/web/

# ---- 运行 ----
FROM node:22-alpine
# pg_dump：连接外部 Postgres 时的每日备份用（使用 Alpine 默认最新主版本，向下兼容旧版服务端）
RUN apk add --no-cache postgresql-client \
 && mkdir -p /data/backups /data/image-cache \
 && chown -R node:node /data
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 WEB_DIST=/app/web \
    BACKUP_DIR=/data/backups IMAGE_CACHE_DIR=/data/image-cache
COPY --from=build --chown=node:node /out .
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:8787/api/health || exit 1
CMD ["node", "dist/main.js"]
