# syntax=docker/dockerfile:1.7
# Multi-arch Pixro gateway / EIP-1193 bridge image (linux/arm64 + linux/amd64).
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PIXRO_BIND=0.0.0.0 \
    PIXRO_HTTP_PORT=8788 \
    PIXRO_ALLOW_OFFLINE=1

RUN groupadd --system --gid 10001 pixro \
 && useradd --system --uid 10001 --gid pixro --home-dir /app --shell /usr/sbin/nologin pixro \
 && mkdir -p /app/gateway \
 && chown -R pixro:pixro /app

COPY --from=deps --chown=pixro:pixro /app/node_modules ./node_modules
COPY --chown=pixro:pixro package.json ./
COPY --chown=pixro:pixro gateway ./gateway

USER pixro
EXPOSE 8788

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PIXRO_HTTP_PORT||8788)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "gateway/local-bridge.mjs", "--bind", "0.0.0.0", "--allow-offline", "--http-port", "8788"]
