FROM gcr.io/cloud-sql-connectors/cloud-sql-proxy:2.28.2 AS sql-proxy

FROM node:22-bookworm-slim

# Prisma's Linux schema engine needs OpenSSL and the system CA bundle.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=sql-proxy /cloud-sql-proxy /usr/local/bin/cloud-sql-proxy
COPY tools/migration-job/package.json tools/migration-job/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY prisma.config.ts ./
COPY prisma ./prisma
COPY tools/migration-job/run.mjs ./

# Docker copies these files as root. Keep the sources readable by the runtime
# user even when the build archive uses owner-only permissions.
RUN chmod 0644 package.json package-lock.json prisma.config.ts run.mjs \
    && chmod -R a+rX prisma

USER node
RUN node --check /app/run.mjs \
    && test -r /app/prisma.config.ts \
    && test -r /app/prisma/schema.prisma

ENTRYPOINT ["node", "/app/run.mjs"]
CMD ["check"]
