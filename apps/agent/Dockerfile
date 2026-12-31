# The DreamDevOps agent. It has no dependencies: Node runs its TypeScript directly.
FROM node:24-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8
# System packages with their latest fixes, and no npm: it isn't used here, and its own
# dependencies only add to what has to be kept free of vulnerabilities.
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
WORKDIR /agent
COPY package.json ./
COPY src ./src
USER node
CMD ["node", "src/main.ts"]
