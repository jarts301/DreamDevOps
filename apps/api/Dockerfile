# syntax=docker/dockerfile:1.7
# The DreamDevOps API. Build it from the repository root, which is the build context:
#   docker build -f apps/api/Dockerfile --target dev .
#   docker build -f apps/api/Dockerfile --target runtime .
# The local stack builds the dev target, under the platform profile. See
# docs/tasks/task-01-api-in-docker.md.

# Same Node image as the agent, pinned by digest.
ARG NODE_IMAGE=node:24-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8

# Node and the Docker command line, which deployments to This machine run.
FROM ${NODE_IMAGE} AS base
RUN apk add --no-cache docker-cli
WORKDIR /app

# Every dependency of the API and the packages it uses, dev ones included, to build.
# Only the manifests are copied first, so this layer is reused until one changes.
FROM base AS deps
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/agent/package.json apps/agent/
COPY apps/dashboard/package.json apps/dashboard/
COPY packages/shared-kernel/package.json packages/shared-kernel/
COPY packages/contracts/package.json packages/contracts/
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund \
      -w @dreamdevops/api -w @dreamdevops/shared-kernel -w @dreamdevops/contracts

# The source, built once, then rebuilt on every change by tsc --watch. Compose watch copies
# changed files in, so the files belong to the node user, who runs everything here.
FROM deps AS dev
RUN mkdir -p apps/api/dist packages/shared-kernel/dist packages/contracts/dist \
 && chown node:node /app /app/apps /app/apps/api /app/apps/api/dist /app/packages \
      /app/packages/shared-kernel /app/packages/shared-kernel/dist \
      /app/packages/contracts /app/packages/contracts/dist
COPY --chown=node:node tsconfig.base.json ./
COPY --chown=node:node packages/shared-kernel packages/shared-kernel
COPY --chown=node:node packages/contracts packages/contracts
COPY --chown=node:node apps/api apps/api
COPY --chown=node:node blueprints blueprints
COPY --chown=node:node pipelines pipelines
USER node
RUN npm run build -w @dreamdevops/api
ENV NODE_ENV=development
EXPOSE 4000 9229
CMD ["sh", "apps/api/scripts/dev-container.sh"]

# Production dependencies only, installed apart, so no dev dependency reaches runtime.
FROM deps AS prod-deps
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund --omit=dev \
      -w @dreamdevops/api -w @dreamdevops/shared-kernel -w @dreamdevops/contracts

# The migrations alone, in their folders, because runtime has no other source.
FROM dev AS migrations
RUN mkdir /tmp/migrations \
 && find apps/api/src packages/shared-kernel/migrations -name '*.sql' | tar -cf - -T - | tar -xf - -C /tmp/migrations

# The built API, its production dependencies, and the files it reads at runtime.
# Every setting comes from the environment; see apps/api/README.md. The same image brings a
# database up to its version, with: node apps/api/dist/migrate.js
FROM base AS runtime
# System packages with their latest fixes, and no npm: it isn't used here, and its own
# dependencies only add to what has to be kept free of vulnerabilities.
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
ENV NODE_ENV=production
COPY --from=prod-deps /app/node_modules node_modules
COPY --from=dev /app/package.json ./
COPY --from=dev /app/packages/shared-kernel/package.json packages/shared-kernel/
COPY --from=dev /app/packages/shared-kernel/dist packages/shared-kernel/dist
COPY --from=dev /app/packages/contracts/package.json packages/contracts/
COPY --from=dev /app/packages/contracts/dist packages/contracts/dist
COPY --from=dev /app/apps/api/package.json apps/api/
COPY --from=dev /app/apps/api/dist apps/api/dist
COPY --from=migrations /tmp/migrations ./
COPY --from=dev /app/blueprints blueprints
COPY --from=dev /app/pipelines pipelines
USER node
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=6 \
  CMD wget -qO- "http://127.0.0.1:${API_PORT:-4000}/api/v1/health/ready" >/dev/null || exit 1
CMD ["node", "apps/api/dist/main.js"]
