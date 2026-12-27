FROM node:22-bookworm-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/sdk/package.json packages/sdk/
COPY packages/cli/package.json packages/cli/
COPY packages/mcp-stdio/package.json packages/mcp-stdio/
RUN npm ci
COPY packages packages
COPY apps/web apps/web
RUN npm run build -w @pulsegrid/web

FROM node:22-bookworm-slim
# ffmpeg inspects uploaded video and makes new ones. The fonts are for titles and captions, Indian scripts included.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-noto-core && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data WEB_DIST=/app/apps/web/dist
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/sdk/package.json packages/sdk/
COPY packages/cli/package.json packages/cli/
COPY packages/mcp-stdio/package.json packages/mcp-stdio/
RUN npm ci --omit=dev --workspace=@pulsegrid/api --workspace=@pulsegrid/shared && npm cache clean --force
COPY packages/shared packages/shared
COPY apps/api/src apps/api/src
COPY --from=web /app/apps/web/dist apps/web/dist
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD node -e "fetch('http://127.0.0.1:4000/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["npx", "tsx", "apps/api/src/server.ts"]
