# syntax=docker/dockerfile:1.7
# The DreamDevOps dashboard: nginx serves the built files, and passes /api to the API, so the
# browser sees one address. Build it from the repository root, which is the build context:
#   docker build -f apps/dashboard/Dockerfile .
# It listens on port 8080, and API_URL says where the API is. See apps/dashboard/README.md.

# Same Node image as the API and the agent, pinned by digest.
FROM node:24-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8 AS build
WORKDIR /app
# Only the manifests are copied first, so this layer is reused until one changes.
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/agent/package.json apps/agent/
COPY apps/dashboard/package.json apps/dashboard/
COPY packages/shared-kernel/package.json packages/shared-kernel/
COPY packages/contracts/package.json packages/contracts/
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund -w @dreamdevops/dashboard -w @dreamdevops/contracts
# The dashboard reads the contracts as source, so they need no build first.
COPY tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY apps/dashboard apps/dashboard
RUN npm run build -w @dreamdevops/dashboard

FROM nginx:1.30.9-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce
# System packages with their latest fixes. Then what nginx needs to run as its own user, without
# root: folders it can write to, and a port above 1024, which the template sets.
RUN apk upgrade --no-cache \
 && sed -i -e '/^user /d' -e 's#^pid .*#pid /tmp/nginx.pid;#' /etc/nginx/nginx.conf \
 && rm /etc/nginx/conf.d/default.conf \
 && chown -R nginx:nginx /var/cache/nginx /etc/nginx/conf.d
USER nginx
# Fills NGINX_LOCAL_RESOLVERS in the template with the container's own DNS servers.
ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1
COPY apps/dashboard/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/apps/dashboard/dist/dashboard/browser /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO /dev/null http://127.0.0.1:8080/ || exit 1
