FROM gcr.io/cloud-sql-connectors/cloud-sql-proxy:2.28.2 AS sql-proxy

FROM node:24-trixie-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=sql-proxy /cloud-sql-proxy /usr/local/bin/cloud-sql-proxy
COPY tools/evidence-processor/package.json tools/evidence-processor/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src/server ./src/server
COPY src/domain ./src/domain
COPY scripts/process-evidence.ts ./scripts/process-evidence.ts
RUN chmod -R a+rX /app/src /app/scripts /app/package.json

USER node
CMD ["node", "scripts/process-evidence.ts"]
