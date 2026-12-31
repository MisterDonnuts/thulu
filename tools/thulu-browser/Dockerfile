FROM node:22-trixie-slim@sha256:68c76cfad89921b927eae28ba21407475e29d0ce450afcdbe70c1532db042b64

RUN echo 'Acquire::Retries "5";' > /etc/apt/apt.conf.d/80-retries

ARG NPM_CONFIG_FETCH_RETRIES=5
ARG NPM_CONFIG_FETCH_RETRY_MAXTIMEOUT=120000

WORKDIR /app

ARG TINI_VERSION=0.19.0
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg "tini=${TINI_VERSION}-*" \
 && rm -rf /var/lib/apt/lists/*

ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts \
 && node node_modules/playwright/cli.js install --with-deps --only-shell chromium \
 && rm -rf /var/lib/apt/lists/* \
 && npm cache clean --force \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /root/.npm /root/.cache /tmp/*

COPY server.js i18n.js ./
COPY locales ./locales
COPY lib ./lib
COPY evidence ./evidence
COPY drive ./drive

USER 1000:1000

EXPOSE 3000

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server.js"]
