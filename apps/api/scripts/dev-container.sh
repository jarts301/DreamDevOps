#!/bin/sh
# Runs the API in its dev container: tsc rebuilds dist/ on every change that Compose watch
# copies in, and node restarts on every rebuilt file, with the inspector open for WebStorm.
# The container runs with an init process (init: true), which stops both on docker stop.
set -eu
cd "$(dirname "$0")/.."

# preserveWatchOutput keeps earlier errors in docker compose logs.
npx tsc -p tsconfig.build.json --watch --preserveWatchOutput &

# 0.0.0.0 inside the container only: Compose publishes the port on 127.0.0.1.
exec node --watch --inspect=0.0.0.0:9229 scripts/start-local.ts
