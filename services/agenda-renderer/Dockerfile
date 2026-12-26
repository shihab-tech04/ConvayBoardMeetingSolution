FROM node:22-bookworm

WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
    fontconfig fonts-inter fonts-noto-core ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@10.34.3 --activate
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm exec node scripts/agenda-renderer/build.mjs /app/.convay-renderer/assets \
    && node services/agenda-renderer/embed-fonts.mjs /app/.convay-renderer/fonts.css
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN npm install --prefix /opt/convay-browser --no-audit --no-fund --save-exact playwright@1.56.1 \
    && /opt/convay-browser/node_modules/.bin/playwright install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_PATH=/opt/convay-browser/node_modules
ENV CONVAY_RENDER_ASSET_DIR=/app/.convay-renderer
ENV PORT=10000
EXPOSE 10000
USER node
CMD ["node", "services/agenda-renderer/container-entry.mjs"]
