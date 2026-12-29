# 0001: Run the API in Docker for local development

- **Status:** accepted
- **Date:** 2026-11-20
- **Task:** [Development plan, task 1](../development-plan.md#task-1-run-the-api-in-docker-and-debug-it-from-webstorm)

## Context

The API ran only on the host, through `npm run start:api`, so nothing could kill it, pause it or cut its network, as later tasks need. `apps/api/scripts/start-local.ts` sets every address to `localhost`, and other containers reach the API at `host.docker.internal:4000`: Forgejo's webhooks, CI jobs, and the local target's gateway.

## Decisions

### 1. One multi-stage Dockerfile, with `dev` and `runtime` targets

`apps/api/Dockerfile` has the stages `base` → `deps` → `dev` → `prod-deps` → `runtime`. `dev` and `runtime` share the base image, the Docker command line and the dependency install, so they can't drift apart on Node's version or on the lockfile.

Turned down: two Dockerfiles. Every change to the base image or the install would have to be made twice.

### 2. `docker compose watch` with `sync`, not a bind mount

On Windows, Docker Desktop doesn't pass file change events from a bind-mounted `C:\` folder into the container, so `tsc --watch` and `node --watch` wouldn't see edits. A bind mount also puts `node_modules` across the Windows file share, which is slow. `develop.watch` copies each changed file into the container, where the change event fires normally, and rebuilds the image when a `package.json` or the lockfile changes.

Turned down: a bind mount with `node_modules` in a named volume, which needs polling (`CHOKIDAR_USEPOLLING`, or `tsc`'s `--watchFile priorityPollingInterval`) to see changes, and costs CPU all the time.

Measured with watch: an edit to a `.ts` file shows in the running API in 2.3 to 2.8 seconds, and 7.6 seconds for the first edit after the watch starts. The bind mount wasn't measured: it would need polling, which the paragraph above turns down. See the [replication guide](../tasks/task-01-api-in-docker.md#results).

### 3. The Docker socket through a filtering proxy

Deployments to This machine run the `docker` command line (`deployments/infrastructure/local-docker-runtime.ts`). Mounting `/var/run/docker.sock` into the API would give it root on the Docker host. Instead, `docker-socket-proxy` holds the socket and allows only the API sections the runtime uses: containers, images, networks and `POST`. Volumes, exec, swarm, secrets, plugins, system and the rest stay refused. The API reaches it with `DOCKER_HOST=tcp://docker-socket-proxy:2375`, on a network only the two share.

Turned down: mounting the socket (root on the host), and leaving This machine deployments to an API on the host (the container would then not be the API that later tasks test).

Still true: anyone who can create containers can start a privileged one, so the proxy narrows what a bug can do, but isn't a security boundary against a hostile API.

### 4. Service names inside Docker, and one loopback forwarder for Keycloak

Inside the container, `localhost` is the container. Every address the API uses only for itself becomes a Compose service name: `postgres:5432`, `forgejo:3000`, `mailpit:1025`, `openbao:8200` and the monitoring stores.

Keycloak is different. Its issuer is `http://localhost:8081/realms/dreamdevops`, which the browser follows and which `openid-client` compares with the issuer in Keycloak's answer. A different address in the container would fail that check. So a small `socat` container, `api-keycloak-loopback`, shares the API's network namespace and forwards `localhost:8081` to `keycloak:8080`, the same pattern as `runner-forgejo-proxy`. The API connects to Keycloak on first use, so the forwarder can start after it.

Forgejo needs no forwarder: `FORGEJO_URL` is `http://forgejo:3000`, `FORGEJO_PUBLIC_URL` stays `http://localhost:3000` for links, and the registry client already rewrites Forgejo's sign-in address to `FORGEJO_URL`'s origin.

Addresses that other containers use to reach the API don't change: the API's port is still published on `127.0.0.1:4000`, so `host.docker.internal:4000` reaches it from Forgejo, the CI jobs and the target gateway, and no repository's webhook needs changing.

Turned down: `host.docker.internal:8081` as the issuer (the browser can't use it), and changing Keycloak's `KC_HOSTNAME` (it would change every sign-in link).

### 5. Forgejo's SSH host key from its volume

`start-local.ts` read Forgejo's host key with `docker compose exec`, which the container can't run. The container mounts `forgejo-data` read-only, and the script reads the key from the file named by `FORGEJO_SSH_HOST_KEY_FILE` first.

### Other decisions

The [task's guide](../tasks/task-01-api-in-docker.md#part-2-decide) compares every option for these five, and also covers the base image, how the API runs during development, how other containers reach the API, migrations, the init process, the user, and the inspector's address.

## Consequences

- `npm run start:api` on the host still works as before. Run one or the other, since both use port 4000.
- Migrations still run from the host, with `npm run db:migrate`.
- A change in `packages/shared-kernel` or `packages/contracts` rebuilds the image (about 25 seconds), because the API reads their built output.
