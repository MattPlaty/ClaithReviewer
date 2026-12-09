FROM node:24-trixie-slim

WORKDIR /app
COPY tools/assessment-service/package.json tools/assessment-service/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src/server ./src/server
COPY src/domain ./src/domain
COPY scripts/serve-assessments.ts ./scripts/serve-assessments.ts
RUN chmod -R a+rX /app/src /app/scripts /app/package.json

USER node
CMD ["node", "scripts/serve-assessments.ts"]
