# Mayo in a container: one Node.js 26 process, site data (SQLite database, uploads, uploaded themes and plugins,
# .env, setup code) in the /data volume. See docs: Deploy with Docker. Written, not tested on a live host yet.

FROM node:26-bookworm-slim AS build
# Tools to compile better-sqlite3, argon2 or sharp when no prebuilt binary fits the platform.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . .
RUN npm ci --no-audit --no-fund && npm run build

FROM node:26-bookworm-slim
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4444 \
    MAYO_SITE_DIR=/data
WORKDIR /app
COPY --from=build --chown=node:node /app /app
RUN mkdir -p /data && chown node:node /data
# Never run as root: the image's built-in unprivileged "node" user owns /data.
USER node
VOLUME ["/data"]
EXPOSE 4444
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4444)+'/api/v1/setup/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "deploy/docker-entrypoint.mjs"]
