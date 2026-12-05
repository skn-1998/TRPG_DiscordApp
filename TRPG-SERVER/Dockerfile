# マルチステージビルド: 開発・本番両対応
FROM node:22-bookworm-slim AS base

# 必要なパッケージをインストール
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates wget curl && rm -rf /var/lib/apt/lists/*

# pnpmをグローバルにインストール
RUN npm install -g pnpm@11.5.1

# workspace root を作業ディレクトリにする
WORKDIR /usr/src/app

# manifest COPY は lockfile の全 importer に必要（frozen-lockfile 検証のため）。
# install filter / build / dist COPY は実際に消費するパッケージのみ。
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY TRPG-SERVER/package.json ./TRPG-SERVER/package.json
COPY trpg-next-app/package.json ./trpg-next-app/package.json
COPY packages/sheet-engine/package.json ./packages/sheet-engine/package.json
COPY packages/sheet-projection/package.json ./packages/sheet-projection/package.json
COPY packages/api-contract/package.json ./packages/api-contract/package.json
# tools/* も workspace importer（欠くと COPY . . 後に verifyDepsBeforeRun が
# 「workspace structure has changed」で pnpm run を拒否する）
COPY tools/static-analysis/package.json ./tools/static-analysis/package.json
COPY tools/sheet-image-worker/package.json ./tools/sheet-image-worker/package.json
COPY tools/pdf-worker/package.json ./tools/pdf-worker/package.json

FROM base AS browser-runtime
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/sheet-browsers
# workerが依存する版のheadless shellだけを入れる。実行時のダウンロードは不要。
RUN browser_version=$(node -p "require('./tools/sheet-image-worker/package.json').dependencies['playwright-core']") && \
    npx --yes "playwright-core@$browser_version" install --with-deps --only-shell chromium

FROM browser-runtime AS sheet-image-check
RUN pnpm install --frozen-lockfile --filter @trpg/sheet-image-worker...
COPY packages/api-contract ./packages/api-contract
COPY packages/sheet-engine ./packages/sheet-engine
COPY tools/sheet-image-worker ./tools/sheet-image-worker
RUN pnpm --filter "@trpg/sheet-image-worker^..." run build
WORKDIR /usr/src/app/tools/sheet-image-worker
CMD ["node", "--test", "render.test.mjs"]

# 開発ステージ
FROM browser-runtime AS development
# optional native binding の node-gyp build に必要。
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
# 開発用の依存関係をインストール
RUN pnpm install --frozen-lockfile --filter trpg-server...

# アプリケーションコードをコピー
COPY . .

# ポートをExpose
EXPOSE 3000

# Healthcheck追加
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/ || exit 1

# bind mount より古い named volume を現在の lockfile へ同期してから起動する。
CMD ["sh", "-c", "CI=true pnpm install --frozen-lockfile --filter trpg-server... && pnpm --filter \"trpg-server^...\" run build && pnpm --filter trpg-server run start:dev"]

# 本番ビルドステージ
FROM base AS build
# optional native binding の node-gyp build に必要。本番 runtime には持ち込まない。
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
# 全ての依存関係をインストール
RUN pnpm install --frozen-lockfile --filter trpg-server...

# アプリケーションコードをコピー
COPY . .

# TypeScriptをビルド
RUN pnpm --filter trpg-server... run build

# 本番ステージ
FROM browser-runtime AS production
# 本番用依存関係のみインストール
RUN pnpm install --frozen-lockfile --prod --filter trpg-server...

# ビルド済みアプリケーションをコピー
COPY --from=build /usr/src/app/TRPG-SERVER/dist ./TRPG-SERVER/dist
COPY --from=build /usr/src/app/packages/sheet-engine/dist ./packages/sheet-engine/dist
COPY --from=build /usr/src/app/packages/sheet-projection/dist ./packages/sheet-projection/dist
COPY --from=build /usr/src/app/packages/api-contract/dist ./packages/api-contract/dist
COPY tools/sheet-image-worker/*.mjs tools/sheet-image-worker/*.html ./tools/sheet-image-worker/

# ポートをExpose
EXPOSE 3000

# Healthcheck追加
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/ || exit 1

# 本番モードで起動
CMD ["pnpm", "--filter", "trpg-server", "run", "start:prod"]
