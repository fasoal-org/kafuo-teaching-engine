# syntax=docker/dockerfile:1

# ---- Stage 1: Base ----
FROM node:22-alpine AS base

ARG ALPINE_MIRROR=""
ARG NPM_REGISTRY=""

RUN if [ -n "$ALPINE_MIRROR" ]; then \
  sed -i "s|dl-cdn.alpinelinux.org|$ALPINE_MIRROR|g" /etc/apk/repositories; \
  fi && \
  apk add --no-cache libc6-compat

RUN npm_registry="$NPM_REGISTRY"; \
  while [ "${npm_registry%/}" != "$npm_registry" ]; do \
  npm_registry="${npm_registry%/}"; \
  done; \
  if [ -n "$npm_registry" ]; then \
  export COREPACK_NPM_REGISTRY="$npm_registry"; \
  fi && \
  corepack enable && \
  corepack prepare pnpm@10.28.0 --activate

WORKDIR /app

# ---- Stage 2: Dependencies ----
FROM base AS deps

ARG NPM_REGISTRY

# Native build tools for sharp, @napi-rs/canvas
RUN apk add --no-cache python3 build-base g++ cairo-dev pango-dev jpeg-dev giflib-dev librsvg-dev

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/ ./packages/
COPY scripts/ ./scripts/

RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
  npm_registry="$NPM_REGISTRY"; \
  while [ "${npm_registry%/}" != "$npm_registry" ]; do \
  npm_registry="${npm_registry%/}"; \
  done; \
  if [ -n "$npm_registry" ]; then \
  pnpm config set registry "$npm_registry"; \
  fi && \
  pnpm install --frozen-lockfile

# ---- Stage 3: Builder ----
FROM base AS builder

ARG ALLOWED_FRAME_ANCESTORS
ARG NEXT_PUBLIC_PERSISTENCE
ARG NEXT_PUBLIC_PERSISTENCE_TOKEN
ARG NEXT_PUBLIC_MAIC_EDITOR_ENABLED
ARG NEXT_PUBLIC_MAIC_EDITOR_RENDERER_ENABLED
ARG NEXT_PUBLIC_MAIC_PLAYBACK_RENDERER_ENABLED
ARG NEXT_PUBLIC_PI_CHAT_ENABLED
ARG NEXT_PUBLIC_COURSEWARE_REFERENCE_ENABLED
ARG NEXT_PUBLIC_SHOW_VOCATIONAL_TEST_UI
ARG NEXT_PUBLIC_ENABLE_VIDEO_EXPORT
ARG NEXT_PUBLIC_VIDEO_EXPORT_CTA_DESTINATION
ARG NEXT_PUBLIC_ENABLE_PPTX_IMPORT
ENV ALLOWED_FRAME_ANCESTORS=$ALLOWED_FRAME_ANCESTORS
ENV NEXT_PUBLIC_PERSISTENCE=$NEXT_PUBLIC_PERSISTENCE
ENV NEXT_PUBLIC_PERSISTENCE_TOKEN=$NEXT_PUBLIC_PERSISTENCE_TOKEN
ENV NEXT_PUBLIC_MAIC_EDITOR_ENABLED=$NEXT_PUBLIC_MAIC_EDITOR_ENABLED
ENV NEXT_PUBLIC_MAIC_EDITOR_RENDERER_ENABLED=$NEXT_PUBLIC_MAIC_EDITOR_RENDERER_ENABLED
ENV NEXT_PUBLIC_MAIC_PLAYBACK_RENDERER_ENABLED=$NEXT_PUBLIC_MAIC_PLAYBACK_RENDERER_ENABLED
ENV NEXT_PUBLIC_PI_CHAT_ENABLED=$NEXT_PUBLIC_PI_CHAT_ENABLED
ENV NEXT_PUBLIC_COURSEWARE_REFERENCE_ENABLED=$NEXT_PUBLIC_COURSEWARE_REFERENCE_ENABLED
ENV NEXT_PUBLIC_SHOW_VOCATIONAL_TEST_UI=$NEXT_PUBLIC_SHOW_VOCATIONAL_TEST_UI
ENV NEXT_PUBLIC_ENABLE_VIDEO_EXPORT=$NEXT_PUBLIC_ENABLE_VIDEO_EXPORT
ENV NEXT_PUBLIC_VIDEO_EXPORT_CTA_DESTINATION=$NEXT_PUBLIC_VIDEO_EXPORT_CTA_DESTINATION
ENV NEXT_PUBLIC_ENABLE_PPTX_IMPORT=$NEXT_PUBLIC_ENABLE_PPTX_IMPORT

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/packages ./packages
COPY . .
COPY --from=deps /app/public/vendor ./public/vendor

RUN pnpm build && cp -RL node_modules/playwright-core /tmp/whiteboard-playwright

# ---- Stage 4: Runner ----
FROM node:22-alpine AS runner

ARG ALPINE_MIRROR=""

WORKDIR /app

ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
ENV WHITEBOARD_CHROMIUM_PATH=/usr/bin/chromium

RUN if [ -n "$ALPINE_MIRROR" ]; then \
  cp /etc/apk/repositories /tmp/apk.repositories; \
  sed -i "s|dl-cdn.alpinelinux.org|$ALPINE_MIRROR|g" /etc/apk/repositories; \
  fi && \
  apk add --no-cache libc6-compat cairo pango jpeg giflib librsvg ffmpeg chromium font-noto font-noto-arabic && \
  if [ -n "$ALPINE_MIRROR" ]; then \
  mv /tmp/apk.repositories /etc/apk/repositories; \
  fi

RUN addgroup --system --gid 1001 nodejs && \
  adduser --system --uid 1001 nextjs

COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# Playwright loads drivers dynamically. Copy the resolved pnpm package and the
# verified runtime inputs read dynamically by the standalone player.
COPY --from=builder /tmp/whiteboard-playwright ./node_modules/playwright-core
COPY --from=builder /app/packages/@openmaic/whiteboard-runtime/assets/ ./packages/@openmaic/whiteboard-runtime/assets/
COPY --from=builder /app/packages/@openmaic/whiteboard-runtime/vendor/upstream/ ./packages/@openmaic/whiteboard-runtime/vendor/upstream/
COPY --from=builder /app/packages/@openmaic/whiteboard-runtime/src/ ./packages/@openmaic/whiteboard-runtime/src/
COPY --from=builder /app/packages/@openmaic/whiteboard-runtime/scripts/ ./packages/@openmaic/whiteboard-runtime/scripts/
COPY --from=builder /app/packages/@openmaic/whiteboard-runtime/patches/ ./packages/@openmaic/whiteboard-runtime/patches/
COPY --from=builder /app/packages/@openmaic/whiteboard-runtime/UPSTREAM.md ./packages/@openmaic/whiteboard-runtime/UPSTREAM.md
COPY --from=builder /app/packages/@openmaic/whiteboard-runtime/package.json ./packages/@openmaic/whiteboard-runtime/package.json
USER nextjs

# Verify that the complete Arabic runtime can be built from the shipped files.
RUN node --input-type=module -e "import {getRuntimeDocument} from './packages/@openmaic/whiteboard-runtime/scripts/build-document.mjs'; getRuntimeDocument('native-rasters', true); getRuntimeDocument('native-regions', true, true)"

# Exercise the installed browser as the runtime user before shipping the image.
RUN node --input-type=module -e "import {chromium} from 'playwright-core'; const browser = await chromium.launch({executablePath:process.env.WHITEBOARD_CHROMIUM_PATH}); await browser.close()"

EXPOSE 3000

# The commit the image was built from (S5.5 tracing): recorded on each generation
# attempt as `input_snapshot.engineBuild`. Not a secret. Last, so a new commit only
# rebuilds this layer.
ARG KAFUO_BUILD_SHA=""
ENV KAFUO_BUILD_SHA=$KAFUO_BUILD_SHA

CMD ["node", "server.js"]
