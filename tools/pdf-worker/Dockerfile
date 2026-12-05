FROM node:24-bookworm-slim
RUN npm install -g pnpm@11.5.1
WORKDIR /app
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY TRPG-SERVER/package.json ./TRPG-SERVER/package.json
COPY trpg-next-app/package.json ./trpg-next-app/package.json
COPY packages/sheet-engine/package.json ./packages/sheet-engine/package.json
COPY packages/sheet-projection/package.json ./packages/sheet-projection/package.json
COPY packages/api-contract/package.json ./packages/api-contract/package.json
COPY tools/static-analysis/package.json ./tools/static-analysis/package.json
COPY tools/pdf-worker/package.json ./tools/pdf-worker/package.json
COPY tools/sheet-image-worker/package.json ./tools/sheet-image-worker/package.json
RUN pnpm install --frozen-lockfile --prod --filter @trpg/pdf-worker
COPY tools/pdf-worker/*.mjs ./tools/pdf-worker/
USER node
ENV PDF_WORKER_HOST=0.0.0.0
CMD ["node", "tools/pdf-worker/server.mjs"]
