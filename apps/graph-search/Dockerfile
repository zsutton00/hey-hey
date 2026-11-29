# Build from the repository root: docker build -f apps/graph-search/Dockerfile .
FROM node:24.16.0-bookworm-slim AS contracts
RUN corepack enable && corepack prepare pnpm@10.18.1 --activate
WORKDIR /workspace
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/ui/package.json apps/ui/
COPY apps/api/package.json apps/api/
COPY apps/cli/package.json apps/cli/
COPY apps/graph-search/package.json apps/graph-search/
COPY packages/ui-common/package.json packages/ui-common/
COPY packages/contracts/package.json packages/contracts/
COPY openapi/package.json openapi/
RUN pnpm install --frozen-lockfile --filter @hey-hey/graph-search --filter hey-hey-openapi
COPY . .
# Generated code is not committed: the context must already hold it
# (pnpm generate:contracts, or CI's restore step). Refuse to compile when it does
# not match these specifications. No .git in the context, so pin the source root.
RUN HEY_HEY_OPENAPI_ROOT=/workspace/openapi node scripts/generate-contracts.mjs --verify --target=graph-search

FROM rust:1.97.0-trixie AS build
WORKDIR /app
COPY apps/graph-search/ ./
COPY --from=contracts /workspace/apps/graph-search/src/graph/generated/ ./src/graph/generated/
RUN cargo build --locked --release

FROM debian:trixie-slim AS runtime
ARG APP_VERSION=local
ARG SOURCE_REVISION=unknown
LABEL org.opencontainers.image.title="hey-hey-graph-search"
LABEL org.opencontainers.image.version="${APP_VERSION}"
LABEL org.opencontainers.image.revision="${SOURCE_REVISION}"
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && \
    rm -rf /var/lib/apt/lists/*
COPY --from=build /app/target/release/hey-hey-graph-search /usr/local/bin/hey-hey-graph-search
USER 65532:65532
ENV GRAPH_SEARCH_BIND=0.0.0.0:8090
ENV SEARCH_EMBEDDING_MODEL_DIR=/models/snowflake-arctic-embed-s
EXPOSE 8090
HEALTHCHECK --interval=10s --timeout=6s --start-period=10s --retries=3 \
    CMD curl --fail --silent http://127.0.0.1:8090/healthz || exit 1
ENTRYPOINT ["hey-hey-graph-search"]
