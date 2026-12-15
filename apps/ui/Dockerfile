# Build context: the combined repository root (see /.dockerignore).
#   docker build -f apps/ui/Dockerfile .

ARG APP_VERSION=local
ARG SOURCE_REVISION=unknown

FROM node:24.16.0-bookworm-slim AS build

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN corepack enable && corepack prepare pnpm@10.18.1 --activate

WORKDIR /workspace

# Install the UI and its workspace dependencies (UI Common) from the root
# lockfile. Every workspace manifest is present so the frozen lockfile matches.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/ui/package.json apps/ui/
COPY apps/api/package.json apps/api/
COPY apps/cli/package.json apps/cli/
COPY apps/graph-search/package.json apps/graph-search/
COPY packages/ui-common/package.json packages/ui-common/
COPY packages/contracts/package.json packages/contracts/
COPY openapi/package.json openapi/
RUN pnpm install --frozen-lockfile --filter hey-hey... --filter hey-hey-openapi --filter @hey-hey/graph-search

COPY . .

# Generated code is not committed: the context must already hold it
# (pnpm generate:contracts, or CI's restore step). Refuse to compile when it does
# not match these specifications. No .git in the context, so pin the source root.
RUN HEY_HEY_OPENAPI_ROOT=/workspace/openapi node scripts/generate-contracts.mjs --verify

# Vite compiles UI Common from packages/ui-common/src.
RUN pnpm --filter @hey-hey/contracts build:unlocked
RUN NODE_OPTIONS="--max-old-space-size=4096" pnpm --filter hey-hey build:unlocked

# Public Help (Starlight) is served by this image under /help/. It reads the
# same Markdown and parser the API publishes from, so only those inputs are
# copied. Expose only the parser's dependencies at the workspace root so
# Astro's prerender bundle cannot pick up an unrelated version of cookie.
FROM node:24.16.0-bookworm-slim AS help-build

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV ASTRO_TELEMETRY_DISABLED=1

RUN corepack enable && corepack prepare pnpm@10.18.1 --activate

WORKDIR /workspace

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/help-site/package.json apps/help-site/
RUN printf 'public-hoist-pattern[]=js-yaml\npublic-hoist-pattern[]=uuid\n' > .npmrc \
    && pnpm install --frozen-lockfile --filter @hey-hey/help-site

COPY apps/help-site apps/help-site
COPY apps/api/content/help apps/api/content/help
COPY apps/api/src/services/help-content-source.ts apps/api/src/services/
COPY packages/ui-common/src/components/Help/helpFeatureFlags.ts packages/ui-common/src/components/Help/
RUN pnpm --filter @hey-hey/help-site build

# The public blog (plain Astro) is served under /blog/. It reads nothing outside
# its own folder.
FROM node:24.16.0-bookworm-slim AS blog-build

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV ASTRO_TELEMETRY_DISABLED=1

RUN corepack enable && corepack prepare pnpm@10.18.1 --activate

WORKDIR /workspace

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/blog/package.json apps/blog/
RUN pnpm install --frozen-lockfile --filter @hey-hey/blog

COPY apps/blog apps/blog
RUN pnpm --filter @hey-hey/blog build

FROM node:24.16.0-bookworm-slim AS runtime

ARG APP_VERSION
ARG SOURCE_REVISION

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=5173
ENV HOST=0.0.0.0
ENV LOG_LEVEL=info

LABEL org.opencontainers.image.title="hey-hey-ui"
LABEL org.opencontainers.image.version="${APP_VERSION}"
LABEL org.opencontainers.image.revision="${SOURCE_REVISION}"

COPY --from=build /workspace/apps/ui/dist ./dist
COPY --from=help-build /workspace/apps/help-site/dist ./dist/help
COPY --from=blog-build /workspace/apps/blog/dist ./dist/blog
COPY apps/ui/docker/server.mjs ./docker/server.mjs

EXPOSE 5173

CMD ["node", "docker/server.mjs"]
