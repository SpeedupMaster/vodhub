# ---- 构建 ----
FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /src
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm build
# 只带生产依赖的 API 目录 + 迁移文件 + 前端产物
RUN pnpm --filter @vodhub/api deploy --prod --legacy /out \
 && mkdir -p /out/dist /out/drizzle /out/web \
 && cp -r apps/api/dist/. /out/dist/ \
 && cp -r apps/api/drizzle/. /out/drizzle/ \
 && cp -r apps/web/dist/. /out/web/

# ---- 运行 ----
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 WEB_DIST=/app/web
COPY --from=build /out .
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:8787/api/health || exit 1
CMD ["node", "dist/main.js"]
