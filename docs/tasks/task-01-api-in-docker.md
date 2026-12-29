# Task 1: Run the API in Docker and debug it from WebStorm

This guide records every step of [task 1 of the development plan](../development-plan.md#task-1-run-the-api-in-docker-and-debug-it-from-webstorm), so you can repeat it on another machine, or from a clean checkout of `main`. It also records why each choice was made, and why over the other options: the decisions are in [part 2](#part-2-decide), and the reasons for smaller details are next to each change in [part 3](#part-3-the-code-changes). [Decision 0001](../decisions/0001-run-the-api-in-docker.md) is the short record of the main ones.

Parts 1 to 4 are the work itself: what to read, what to decide, and the code to write. If you're replaying the branch rather than redoing the work, skip to [part 5](#part-5-start-the-api-in-docker).

## Contents

- [Why this task needs an experienced professional](#why-this-task-needs-an-experienced-professional)
- [Before you start](#before-you-start)
- [Part 1: Analyze what ties the API to your machine](#part-1-analyze-what-ties-the-api-to-your-machine)
- [Part 2: Decide](#part-2-decide)
- [Part 3: The code changes](#part-3-the-code-changes)
- [Part 4: Check the images](#part-4-check-the-images)
- [Part 5: Start the API in Docker](#part-5-start-the-api-in-docker)
- [Part 6: WebStorm](#part-6-webstorm)
- [Part 7: Debug a webhook](#part-7-debug-a-webhook)
- [Part 8: Check the rest in the browser](#part-8-check-the-rest-in-the-browser)
- [Results](#results)
- [Problems you may hit](#problems-you-may-hit)
- [Going back to the API on your machine](#going-back-to-the-api-on-your-machine)

## Why this task needs an experienced professional

"Put the API in a container" sounds like routine work: write a Dockerfile, add a service to Compose, done. The first version of that takes ten minutes and starts without errors. Then it fails, later and somewhere else: sign-in breaks, saves don't reload, webhooks stop arriving, or the container quietly gets root on the machine. Nothing in the error messages points back to the cause.

The task is hard for three reasons:

- **It needs several fields at once.** It touches container networking, operating system processes and signals, OAuth and OpenID Connect, Docker's security model, build systems and caching, how Docker Desktop works on Windows, and how WebStorm's debugger finds files. Each is learned separately, usually by being burned by it on a different project. This task needs all of them in the same 50 minutes.
- **The symptoms show up far from the cause.** The API connects to Keycloak on first use, so a wrong Keycloak address only fails when someone signs in. A missing file change event looks like "TypeScript is slow". A shortcut in the network only fails in Task 10, nine tasks later.
- **The right answer depends on what comes next.** Several options work today and break a later task, or quietly weaken security. Choosing well means knowing the plan and how systems fail, not just how they run.

The rest of this section goes through the parts that need experience. For each one it says what the experienced person sees, why that takes years to learn, and how someone with little experience fails, with the symptom they would see.

### 1. Finding what ties the code to the host

**What it takes:** reading code you didn't write and spotting assumptions that aren't written down anywhere. In this task:

- `start-local.ts` sets every address with `??=`, except the database URL, which uses `=`. One character decides whether a setting from Compose wins.
- The registry client quietly rewrites Forgejo's sign-in address, so Forgejo needs no special handling and Keycloak does.
- Keycloak is contacted lazily, which decides whether a forwarder can start after the API.
- Three other components call the API through `host.docker.internal:4000`, so its port has to stay where it is.

**Why it takes years:** knowing where to look comes from having moved many applications between environments. An experienced developer reads a start script asking "what does this assume about where it runs?", and checks who calls the service as well as what it calls. Both habits come from past moves that broke.

**How it fails without experience:**

- Setting `API_DATABASE_URL` in Compose and finding the API still connects to `localhost`, because the script overwrites it. Then hours of doubting Compose's precedence rules instead of reading the script.
- Changing the port or the address that others use, so Forgejo's webhooks, the CI jobs and the local target all stop reaching the API. Nobody notices until a push doesn't start a build.

### 2. Keycloak's issuer, and OpenID Connect

**What it takes:** knowing that in OpenID Connect the issuer is an identity, not just an address. The browser and the API must use the same issuer, and the client library refuses a mismatch on purpose.

**Why it takes years:** most developers use sign-in through a library and never see the protocol. Understanding issuers, discovery documents, front channel and back channel addresses (Keycloak's `KC_HOSTNAME_BACKCHANNEL_DYNAMIC`), and why the check exists comes from debugging sign-in across proxies, containers and several environments, and from security reviews.

**How it fails without experience:**

- Setting the issuer to `http://keycloak:8080/...`. The API starts fine, then every sign-in fails, because the browser can't resolve `keycloak`.
- Worse: "fixing" the mismatch by turning off the issuer check, or adding an option that skips it in development. That weakens authentication code, and such options have a way of reaching production.
- Editing Windows' `hosts` file. It works on their machine and nowhere else.

### 3. File change events on Docker Desktop for Windows

**What it takes:** knowing that Docker Desktop doesn't forward file change events from a `C:\` folder into a Linux container, so a bind mount looks right and never reloads. Then choosing Compose watch, which copies files in, over polling.

**Why it takes years:** this is platform behavior that isn't in any error message, and on macOS and Linux bind mounts usually work. It's learned by having lost an afternoon to it. Knowing that `compose watch` exists, and what `sync` and `rebuild` each do, is recent and specific knowledge.

**How it fails without experience:**

- A bind mount that copies the edits in, while `tsc --watch` and `node --watch` never react. The developer blames TypeScript, restarts by hand, and soon goes back to running the API on the host, which defeats the task.
- Polling (`CHOKIDAR_USEPOLLING`, `--watchFile`) that works, but keeps a CPU core busy and slows down as the repository grows.
- `node_modules` bind-mounted from Windows: very slow installs, and native binaries built for Windows inside a Linux container.

### 4. Giving the container Docker without giving it the machine

**What it takes:** knowing that the Docker socket is root on the host, knowing the safer options (a filtering proxy, which API sections to allow, an internal network), and knowing why the CI runners' Docker engine isn't one of them (ports published inside it never reach `localhost`).

**Why it takes years:** container security is learned from incidents, audits and threat modeling, not from tutorials. Most tutorials still show `-v /var/run/docker.sock:/var/run/docker.sock` without a warning. Telling which proxy sections a set of `docker` commands needs means knowing how the CLI maps to the engine's API.

**How it fails without experience:**

- Mounting the socket, because it works at once. Any bug in the API that lets someone influence a `docker` argument, such as an image name, now leads to root on the host. Nothing visible fails, which is what makes it dangerous.
- Reusing the CI's Docker-in-Docker engine because "it's already there". Deployments then "succeed", but the applications don't answer on `localhost`, and the bug report says "This machine deployments are broken".
- Allowing every proxy section, including `EXEC`, to get past one 403, which turns the proxy into a socket with extra steps.

### 5. Choosing the network with later tasks in mind

**What it takes:** seeing that `host.docker.internal` for every address would work today, and rejecting it because Task 10 cuts networks. Through the host, cutting the API off the database's network wouldn't cut anything, so Task 10's tests would pass for the wrong reason.

**Why it takes years:** this is architecture judgment. It means designing for how the system will be tested and how it fails, not only for whether it runs. That comes from having seen test environments that hid real failures, and production outages that "couldn't happen" because the tests said so.

**How it fails without experience:** choosing the setup with the fewest changes. Everything works, the task looks done, and much later a chaos test reports that the service survives a database outage it never actually had.

### 6. Building the image well

**What it takes:** several separate pieces of build knowledge:

- Copy the manifests before the source, so the slow install layer is reused.
- `npm ci` with workspaces needs every workspace's `package.json`, even ones it won't install.
- Use a BuildKit cache mount instead of keeping the npm cache in a layer.
- Install production dependencies fresh instead of pruning.
- Don't `chown -R` over `node_modules`, which writes a 255 MB second copy.
- Node's built-in TypeScript support can't run NestJS's parameter decorators, so a build is required.
- Workspace packages resolve to their built `dist/` through export conditions.

**Why it takes years:** each item is a lesson learned from a slow CI pipeline, a bloated image, or a build that worked on one machine. Knowing how Docker layers, npm workspaces and TypeScript's module resolution interact comes from maintaining builds over time, not from writing one.

**How it fails without experience:**

- `COPY . .` first, then `npm ci`: every saved file reinstalls everything, and builds take minutes.
- `npm ci` fails with a lockfile error that seems to make no sense, because the dashboard's `package.json` is missing.
- A runtime image with TypeScript, Vitest and the source inside it: about 646 MB, as the dev image is, against 383 MB, and more code an attacker could use.
- Running TypeScript directly, as the agent does, and getting confusing decorator errors at startup.

### 7. Processes, signals and users inside a container

**What it takes:** knowing that the first process in a container (PID 1) gets no default signal handling. Without an init process, `docker stop` waits 10 seconds and then kills everything, and a background `tsc` is never cleaned up. Also running as a non-root user and giving it only the folders it writes.

**Why it takes years:** this is Unix process knowledge (signals, reaping child processes, PID namespaces) that most application developers never need, until containers that are slow to stop, zombie processes or permission errors teach it.

**How it fails without experience:** every restart takes 10 seconds and nobody knows why. Or the container runs as root "to make the permissions work", which Task 12 then has to undo, under pressure.

### 8. The debugger

**What it takes:**

- The inspector runs any code it's sent, so it must never listen on `0.0.0.0` on the host. It listens on `0.0.0.0` only inside the container, published on `127.0.0.1`.
- Breakpoints bind only when the remote paths match the local ones, through source maps and a path mapping (`/app` or `file:///app`).
- Attaching to the running container is better than letting the IDE start one with its own command, which would bypass the dev script and the watch.

**Why it takes years:** remote debugging is used rarely, and its failures are silent: a grey, unverified breakpoint and no error. Knowing how source maps, inspector URLs and IDE path mappings fit together comes from having fixed it several times.

**How it fails without experience:**

- `--inspect=0.0.0.0:9229` published on all addresses: anyone on the same Wi-Fi can run code in the API.
- Breakpoints that never stop, followed by debugging with `console.log`, which brings back the slow loop the task was meant to remove.

### 9. Judging the result

**What it takes:** telling expected noise from real failures, and measuring instead of assuming. In this task:

- "The company's Git organization isn't ready yet" on a first start is normal: it's retried until it works.
- One failed `docker pull` was a DNS blip in Docker Desktop, not the proxy, as the next command proved.
- Two claims in an early draft of this guide, about sizes, were wrong until they were measured.

**Why it takes years:** judgment about what's normal for a system comes from having watched many systems start, fail and recover. Experienced people also know that "it started" isn't "it works". So they check the whole path: sign-in, a webhook from Forgejo, a deployment command through the proxy, a timed reload. Each of those checks is aimed at a specific way the setup could be wrong.

**How it fails without experience:**

- Stopping at "the container is healthy" and marking the task done, while sign-in and deployments are broken.
- Or the opposite: chasing the expected warnings for an hour, or adding proxy permissions to fix a network blip.

### Summary

| Part | Field of knowledge | What a less experienced person sees | When it shows |
|---|---|---|---|
| Hidden host ties | Reading code, migration between environments | Settings that don't take effect; webhooks that stop | On first use, or after the next push |
| Keycloak's issuer | OpenID Connect, security | Every sign-in fails, or a weakened check | At sign-in, not at startup |
| File change events | Docker Desktop on Windows | Saves that never reload | Every day, until the container is abandoned |
| Docker access | Container security | Nothing, which is the danger | When a bug is exploited |
| Network shortcut | Architecture, testability | Nothing | In Task 10, as tests that pass when they shouldn't |
| Image build | Build engineering | Slow builds, large images, odd lockfile errors | On every build |
| Processes and users | Unix | Slow stops, root containers | On every restart, and in Task 12 |
| Debugger | Tooling, security | Breakpoints that never stop; an open inspector | On first debug session |
| Judging the result | Operations | "Done" while broken, or time lost on noise | At review, or in production |

An experienced professional makes these calls in seconds because they've seen each failure before. Someone without that experience can still finish the task, but only by meeting each failure for the first time, usually one at a time, and some of them (the socket, the network shortcut, the open inspector) never show a symptom until the damage is done.

## Before you start

- Docker Desktop is running. If `docker info` fails with `dockerDesktopLinuxEngine ... cannot find the file`, start Docker Desktop and wait for it to say it's running.
- `infra/local/.env` exists (`cp infra/local/.env.example infra/local/.env`).
- Nothing is listening on ports 4000 or 9229. Stop `npm run start:api` if it's running. In PowerShell:

  ```powershell
  Get-NetTCPConnection -LocalPort 4000,9229 -State Listen -ErrorAction SilentlyContinue
  ```

- Work on a branch:

  ```powershell
  git checkout -b plan/01-api-in-docker
  ```

## Part 1: Analyze what ties the API to your machine

Read these files, in WebStorm, with **Navigate > File** (Ctrl+Shift+N):

| File | What to look for | What I found |
|---|---|---|
| `apps/api/package.json` | How the API starts | `start` runs `npm run build` (tsc, with the contracts and shared kernel built first by `prebuild`), then `node scripts/start-local.ts` |
| `apps/api/scripts/start-local.ts` | Every address it sets | All `localhost`, and the database URL is set with `=`, not `??=`, so no setting could change its host. It reads Forgejo's SSH key with `docker compose exec`. |
| `apps/api/tsconfig.build.json` | What the build needs | It reads the shared kernel and contracts from their `dist/`, and writes source maps |
| `apps/api/src/config/app-config.ts` | Files read at runtime, and the bind address | `blueprints/` and `pipelines/` four folders up from `dist/config/`; `API_HOST` defaults to `127.0.0.1` |
| `apps/api/src/deployments/infrastructure/local-docker-runtime.ts` | What it asks Docker to do | Only the `docker` command line: `pull`, `run -d`, `container inspect`, `logs`, `stop`, `rm`, `network create/inspect/rm`, `image inspect` |
| `apps/api/src/identity-access/infrastructure/keycloak-identity-provider.ts` | When it contacts Keycloak | On first use, not at startup, and it compares the issuer |
| `apps/api/src/builds/infrastructure/oci-registry.ts` | Forgejo's addresses | `#sameOrigin` rewrites the registry's sign-in address to `FORGEJO_URL`'s origin |
| `infra/local/compose.yaml` | Who calls the API | Forgejo (`ALLOWED_HOST_LIST: host.docker.internal`), the runner firewall (`API_PORT`), and the target gateway (`proxy_pass http://host.docker.internal:4000`) |

To find every `localhost` quickly, use **Edit > Find > Find in Files** (Ctrl+Shift+F) with `localhost`, limited to the directory `apps/api/scripts`.

What this means:

1. Other containers already reach the API at `host.docker.internal:4000`. If the container publishes port 4000 on `127.0.0.1`, none of them change.
2. Inside the container, `localhost` is the container. Each address the API uses for itself has to become a service name.
3. Keycloak's issuer, `http://localhost:8081/realms/dreamdevops`, has to stay the same for the browser and the API.
4. Deployments to This machine need Docker in the container.

## Part 2: Decide

Each decision below has the question, the options I weighed, what I chose, why, and what would make me choose differently. Write the main ones in `docs/decisions/0001-run-the-api-in-docker.md`, so later tasks can refer to them.

Four goals guided every choice, in this order:

1. **Later tasks must be able to break things.** Tasks 2, 8 and 10 kill the API, pause it and cut its network. The API's connections have to be real container-to-container links that Docker can cut, not detours through your machine.
2. **Nothing else changes.** Forgejo, the CI runners, the local target, the dashboard and `npm run start:api` keep working as before, so the task can be merged without breaking anyone's setup.
3. **The edit-and-debug loop stays fast on Windows.** If saving a file takes a rebuild, people will go back to running the API on the host, and the container stops being the thing that's tested.
4. **No more access than needed.** The API's container shouldn't be able to do more to your machine than the API itself needs.

### 2.1 One Dockerfile or two

| Option | For | Against |
|---|---|---|
| **One multi-stage file with `dev` and `runtime` targets** (chosen) | The base image, the Docker CLI and the dependency install are written once, so dev and runtime can't drift apart. BuildKit builds only the stages a target needs. | One file is longer, and a change to a shared stage rebuilds both targets |
| Two files, `Dockerfile` and `Dockerfile.dev` | Each is short and simple | Every change to Node's version, the lockfile install or the CLI has to be made twice. The usual failure is a dev image that works and a runtime image that doesn't. |
| No build at all, like the agent: run TypeScript directly with Node | Simplest image | The API can't run that way. See 2.4. |

**Why:** the runtime image is what Task 12 hardens and signs. If it shares its stages with the image people use every day, problems in those stages show up during development, not at release.

**Would change if:** the dev image needed tools the runtime must never have, such as a compiler toolchain for native modules. Even then, an extra stage is usually enough.

### 2.2 The base image

| Option | For | Against |
|---|---|---|
| **`node:24-alpine`, pinned by the same digest as the agent** (chosen) | Small. Already used and trusted in the repository. Has a shell and `wget` for the health check, and `apk` for the Docker CLI. | musl instead of glibc, which can break native modules (none of the API's dependencies have any) |
| `node:24-slim` (Debian) | glibc, so native modules always work | Larger, with more packages to scan and patch, and a second base image for the platform to keep up to date |
| Distroless | Smallest attack surface | No shell or package manager, so no `docker-cli`, no `wget` health check, and no `sh` to run the dev script. Fine for Task 12's final image, wrong for a dev image. |

**Why:** the same digest as the agent means one base image for the whole platform to update and scan. Pinning by digest means a rebuild next month gets the same bytes.

**Would change if:** a dependency needed glibc. Task 12 revisits this for the runtime image only.

### 2.3 How saved files reach the container

| Option | For | Against |
|---|---|---|
| **`docker compose watch` with `sync`** (chosen) | Each saved file is copied into the container's own file system, where change events fire normally. `node_modules` lives in the image, so it never crosses to Windows. A change to `package.json` or the lockfile rebuilds the image on its own. | Needs a second command running (`watch`). Files only go one way, into the container. |
| Bind mount the repository, `node_modules` in a named volume | The usual answer on Linux and macOS. Files go both ways. | Docker Desktop doesn't forward change events from a `C:\` folder into Linux containers, so `tsc --watch` and `node --watch` never see a save. Making it work means polling, which costs CPU all the time and is slow on a repository with 18 blueprints. File access across the Windows share is also slow. |
| Rebuild the image on every change | Nothing to set up | About 25 seconds a change, against 2 to 3. People would stop using it. |
| Keep the repository inside WSL's file system | Bind mounts get change events there | Moves everyone's checkout and changes how WebStorm opens the project. Too much to ask for one task. |

**Why:** it's the only option that's fast on Windows without polling. I measured 2.3 to 2.8 seconds from save to the new answer.

**Would change if:** everyone worked on Linux or macOS, or inside WSL. Then a bind mount is simpler, and files written in the container, such as test output, would come back.

### 2.4 How the API runs during development

| Option | For | Against |
|---|---|---|
| **`tsc --watch` writes `dist/`, `node --watch` runs it** (chosen) | The same compiler (TypeScript 7), settings and source maps as `npm run build` and CI, so what you debug is what ships. No new dependency. | Two processes in one container, so it needs an init process (2.10). |
| Node's built-in TypeScript support (type stripping) | No build step, as the agent does | It only removes types. The API uses NestJS decorators on constructor parameters (`experimentalDecorators` in `apps/api/tsconfig.json`), which have to be compiled. It doesn't run. |
| `tsx` or `ts-node` | One process, quick restarts | A second compiler that can disagree with `tsc` about decorators and module resolution, and a new dev dependency to keep up to date |
| Nest's own `nest start --watch` | Familiar to NestJS developers | Needs `@nestjs/cli`, which the project doesn't use, and it wraps `tsc` anyway |

**Why:** a debugger is only useful if it runs the same code as production. The workspace packages (the shared kernel and the contracts) are read from their built `dist/`, as `tsconfig.build.json` says, which is also why a change under `packages/` rebuilds the image instead of syncing.

### 2.5 How the API gets Docker, for deployments to This machine

| Option | For | Against |
|---|---|---|
| **A filtering proxy, `docker-socket-proxy`, on an internal network** (chosen) | The API gets only the API sections it uses: containers, images, networks, and write methods on them. Volumes, `exec`, swarm, secrets, plugins and system calls are refused with 403. Only the API can reach the proxy. | One more container. It narrows what a bug can do, but isn't a wall: anyone who can create containers can still ask for a privileged one. |
| Mount `/var/run/docker.sock` into the API | One line in Compose | Full control of the Docker engine, which is root on the machine that runs it. Any bug that runs a command, such as a crafted image name, gets all of it. |
| The CI runners' Docker-in-Docker engine, `runner-docker` | Already there | It's privileged and meant for CI jobs. Containers started there publish their ports inside it, not on your machine, so This machine applications would no longer answer on `localhost`. CI jobs and deployed applications would also share one engine. |
| No Docker in the container: leave This machine deployments to an API on your machine | No extra access at all | The container wouldn't be the whole API, and Tasks 8 to 12 test the container |

**Why:** it keeps every feature working while removing the parts of Docker the API never uses, `exec` above all, which is the easiest way to run anything in any container. I checked each command the deployment code runs, and they all work through the proxy.

**Would change if:** This machine deployments ran somewhere else, such as a small separate service with its own narrow rights. Then the API would need no Docker at all.

### 2.6 How the API reaches the other services

| Option | For | Against |
|---|---|---|
| **Compose service names, such as `postgres:5432` and `forgejo:3000`** (chosen) | Direct container-to-container links on Docker's network. Disconnecting a network or pausing a container really cuts them, which Task 10 depends on. | Each address has to be set again for the container, about a dozen settings |
| `host.docker.internal` for everything, through the ports published on your machine | No setting changes except the database host | Every call leaves Docker, goes through Docker Desktop's port forwarding and comes back. Cutting the API off the database's network wouldn't cut it, so Task 10's tests would pass for the wrong reason. |
| Host networking (`network_mode: host`) | `localhost` means your machine again | On Docker Desktop for Windows it's opt-in and limited, and it removes the network isolation that later tasks rely on |
| One forwarder for every `localhost` port | No setting changes at all | It hides which service is which behind one container, and a dozen forwarded ports are hard to read and debug |

**Why:** the links Task 10 breaks have to be real links. Setting the addresses once in `compose.yaml` costs a dozen lines. `start-local.ts` only fills settings that aren't set (`??=`), so these win without changing the script, except for the database URL, which was set with `=` and needed `POSTGRES_HOST`.

### 2.7 Keycloak's address

Keycloak's issuer, `http://localhost:8081/realms/dreamdevops`, is the one address that has to be the same for the browser and for the API. The browser is sent to it to sign in, and `openid-client` refuses Keycloak's answer if the issuer in it doesn't match the address it asked.

| Option | For | Against |
|---|---|---|
| **A `socat` container that shares the API's network and forwards `localhost:8081` to `keycloak:8080`** (chosen) | Nothing changes for the browser, Keycloak or the code. The repository already does the same for the CI runners (`runner-forgejo-proxy`). | One more container, which has to restart if the API container is recreated |
| The issuer as `http://keycloak:8080/...` | No extra container | The browser can't resolve `keycloak`, so sign-in breaks |
| `host.docker.internal:8081` as the issuer | No extra container | The browser can't use that address either |
| Add `127.0.0.1 keycloak` to Windows' `hosts` file, and make Keycloak's hostname `keycloak` | Clean addresses everywhere | Every developer edits a system file as administrator, and every existing sign-in link changes |
| Run `socat` inside the API's image | No extra container | Puts a dev-only tool in the image, and a third process in the container |
| Turn off the issuer check in development | No extra container | Weakens security code to suit a local setup. Code like that has a way of reaching production. |

**Why:** it's the only option that changes nothing outside the container. It works even though the forwarder starts after the API, because the API connects to Keycloak on first use, not at startup (`keycloak-identity-provider.ts`, `#configure`).

**Why only Keycloak:** Forgejo also calls itself `localhost:3000`, in its registry's sign-in challenge, but the registry client already rewrites that address to `FORGEJO_URL`'s origin (`oci-registry.ts`, `#sameOrigin`). So `FORGEJO_URL` can be `http://forgejo:3000`, while `FORGEJO_PUBLIC_URL` stays `http://localhost:3000` for links people click.

### 2.8 How others reach the API

| Option | For | Against |
|---|---|---|
| **Publish port 4000 on `127.0.0.1`, as before, so `host.docker.internal:4000` still reaches it** (chosen) | Forgejo's webhooks, the runner firewall, the CI jobs and the target gateway all keep working, unchanged. You can switch between the container and `npm run start:api` at any time. | Webhooks still take the detour through your machine |
| Point them all at `api:4000` | Direct links | The address is stored in every repository's webhook in Forgejo, in `ALLOWED_HOST_LIST`, in the runner firewall and in the gateway's config. All would change, and none would work with the API on your machine any more. |

**Why:** goal 2, nothing else changes. Task 8 moves webhooks to their own service and changes their routing on purpose, so this detour has a planned end.

### 2.9 Forgejo's SSH host key

`start-local.ts` reads it with `docker compose exec forgejo cat ...`, for the local Kubernetes target's `known_hosts`.

| Option | For | Against |
|---|---|---|
| **Mount Forgejo's volume read-only and read the file, named by `FORGEJO_SSH_HOST_KEY_FILE`** (chosen) | No extra rights. The key file is public. | The API's container sees the rest of Forgejo's volume, read-only. Acceptable for a local stack, and the variable is unset outside it. |
| `docker exec` through the proxy | No mount | Needs the proxy's `EXEC` section, the most dangerous one, for one file |
| Leave it empty | No change | Deployments to the local k3s target fail to clone over SSH |

### 2.10 Smaller choices

| Choice | Why, over the alternative |
|---|---|
| **A `platform` Compose profile**, not a second Compose file or an override file | Everything stays in one file, and `docker compose up` without the profile starts exactly what it did. In WebStorm, `COMPOSE_PROFILES=platform` turns it on. |
| **Migrations stay on your machine** (`npm run db:migrate`), not at the container's start | Migrations run as `dreamdevops_owner`, which may change every schema, and the API itself never needs that password. Migrating at start would put it in every API container, and from Task 8, in every service. It also keeps the flow the README already describes. |
| **`init: true`** | `tsc --watch` runs in the background. Without an init process, Node is process 1, nothing stops `tsc`, and `docker stop` waits 10 seconds and then kills both. |
| **Runs as `node`, not root** | A bug in the API gets an unprivileged user in the container. It also finds file permission problems now, before Task 12 makes the file system read-only. |
| **The inspector on `127.0.0.1:9229` only** | The inspector runs any code it's sent. On `0.0.0.0` anyone on your network could take over the API. Inside the container it listens on `0.0.0.0`, because otherwise Docker can't forward to it. |
| **The repository's layout under `/app`** | The code finds `blueprints/` and `pipelines/` by relative paths, and the debugger needs only one mapping, project root to `/app`. |
| **`env_file: .env` plus `environment:`** | The secrets stay in the one `.env` everyone has. Only addresses differ, and `environment:` always wins over `env_file:`. |
| **A 120-second health check start period** | A first start creates the demo company and 18 applications. A short start period would mark the API unhealthy while it's still working. |
| **The dashboard stays on your machine** | Angular's dev server has its own fast reload, and no later task needs the dashboard in a container. |

## Part 3: The code changes

Seven files. Make each change, or, once the branch is committed, check it out with `git checkout plan/01-api-in-docker -- <file>`.

### 3.1 `apps/api/scripts/start-local.ts`

Two changes, both backward compatible: on your machine nothing sets the new variables, so it behaves as before. Why a new `POSTGRES_HOST` instead of setting `API_DATABASE_URL` in Compose: the script builds three database URLs with three passwords from `.env`. Setting the full URLs in Compose would copy passwords into a second place, and the API's URL is set with `=`, so it would be overwritten anyway.

1. Add `import { readFileSync } from 'node:fs';`, and in `forgejoKnownHosts()` read the key from `FORGEJO_SSH_HOST_KEY_FILE` when it's set, otherwise run `docker compose exec` as before:

   ```ts
   const file = process.env.FORGEJO_SSH_HOST_KEY_FILE;
   const key = (
     file
       ? readFileSync(file, 'utf8')
       : execFileSync('docker', [/* unchanged */], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
   ).trim();
   ```

2. Add a database host setting, and use it in both database URLs:

   ```ts
   // In Docker, the API reaches PostgreSQL by its service name, on its own port.
   const databaseHost = process.env.POSTGRES_HOST ?? 'localhost';
   ```

   Replace `@localhost:${databasePort}` with `@${databaseHost}:${databasePort}` in `roleUrl` and in `API_DATABASE_URL`. WebStorm's **Edit > Find > Replace** (Ctrl+R) in the file does both.

### 3.2 `apps/api/scripts/dev-container.sh` (new)

Runs the build watcher in the background and the API in front, with the inspector open:

```sh
#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
npx tsc -p tsconfig.build.json --watch --preserveWatchOutput &
exec node --watch --inspect=0.0.0.0:9229 scripts/start-local.ts
```

`node --watch` restarts the API whenever `tsc` rewrites a file it imported. `0.0.0.0` is inside the container only: Compose publishes the port on `127.0.0.1`.

Why a script file instead of a `command:` in Compose: two processes with `&` and `exec` are hard to read inside YAML quoting, and the script can be run by hand in the container (`docker exec ... sh apps/api/scripts/dev-container.sh`) when you need to see why it fails. `--preserveWatchOutput` stops `tsc` clearing the screen, which would erase earlier errors from `docker compose logs`.

### 3.3 `apps/api/Dockerfile` (new)

The stages, in order:

| Stage | From | What it does |
|---|---|---|
| `base` | `node:24-alpine`, pinned by the same digest as the agent | Adds `docker-cli`, sets `WORKDIR /app` |
| `deps` | `base` | Copies only `package.json`, `package-lock.json` and each workspace's `package.json`, then `npm ci` for the API, the shared kernel and the contracts, with a BuildKit cache mount on `/root/.npm` |
| `dev` | `deps` | Copies the source as the `node` user, runs `npm run build -w @dreamdevops/api`, and starts `dev-container.sh` |
| `prod-deps` | `deps` | `npm ci --omit=dev` for the same workspaces |
| `runtime` | `base` | Production `node_modules`, the packages' and the API's `dist/`, `blueprints/` and `pipelines/`. Runs `node apps/api/dist/main.js` as `node`, with a `HEALTHCHECK` |

Details that matter, and why:

- **Manifests before source.** `deps` copies only the `package.json` files and the lockfile, so Docker reuses the slow `npm ci` layer until a dependency changes. Copying the source first would reinstall everything on every edit.
- **Only three workspaces installed.** `npm ci -w ...` skips the dashboard's Angular toolchain and the root's test tools, which the API never uses: the image's `node_modules` is 255 MB, against 417 MB for the whole repository's. The agent's and the dashboard's `package.json` are still copied, because `npm ci` checks every workspace in the lockfile and stops if one is missing.
- **A cache mount, not a cache layer.** `--mount=type=cache,target=/root/.npm` keeps downloaded packages between builds without putting them in the image. That's why a rebuild after a lockfile change takes seconds, not minutes.
- **`prod-deps` installs again with `--omit=dev`**, instead of running `npm prune --omit=dev` on the dev `node_modules`. A fresh install can't leave behind anything a dev package put there, and it runs in parallel with `dev`.
- **`runtime` starts from `base`, not from `dev`.** It copies in only what it needs, so the source, TypeScript and the npm cache can't leak into it by accident.
- **The repository's layout under `/app`**, so the code's relative paths (`../../../../blueprints`) work, and the debugger needs one mapping.
- **Ownership.** `dev` creates the `dist/` folders and gives them to `node` before switching user, so `tsc --watch` can write them and Compose watch can copy files in. Changing the owner of all of `/app` with `chown -R` would write a second copy of `node_modules` into a new layer, about 255 MB more.

### 3.4 `.dockerignore` (new, at the repository root)

Keeps `node_modules`, `dist`, `coverage`, `.git`, `.idea`, `docs`, `infra` and every `.env` out of the build context. Compose watch also ignores these paths.

Why: the build context is the whole repository, so Docker would otherwise send over 400 MB of `node_modules` and `.git` on every build. Windows `node_modules` and `dist/` must never reach the image, since they were built for another platform. And `.env` holds the local secrets, which must not end up in an image layer, where `docker history` and anyone with the image could read them. The agent's build uses `apps/agent` as its context, so this file doesn't affect it.

### 3.5 `infra/local/compose.yaml`

Three services under a new `platform` profile, so `docker compose up` without it starts exactly what it did before, and one network.

**`api`**:

- `build`: context `../..`, `dockerfile: apps/api/Dockerfile`, `target: dev`.
- `init: true`, so `docker stop` ends both processes.
- `env_file: .env`, then `environment:` overrides: `API_HOST: 0.0.0.0`, `POSTGRES_HOST: postgres`, `POSTGRES_PORT: "5432"`, `FORGEJO_URL: http://forgejo:3000`, `FORGEJO_PUBLIC_URL: http://localhost:3000`, `SMTP_HOST: mailpit`, `SMTP_PORT: "1025"`, `OPENBAO_URL`, `TELEMETRY_COLLECTOR_URL`, `PROMETHEUS_URL`, `JAEGER_URL` and `LOKI_URL` with service names, `KEYCLOAK_ISSUER_URL` unchanged, `FORGEJO_SSH_HOST_KEY_FILE`, and `DOCKER_HOST: tcp://docker-socket-proxy:2375`. Values in `environment:` win over `env_file:`, and `start-local.ts` only fills what's unset (`??=`), so these win over its defaults too.
- `volumes`: `forgejo-data:/forgejo-data:ro`.
- `networks`: `default` and `api-docker`.
- `ports`: `127.0.0.1:4000:4000` and `127.0.0.1:9229:9229`.
- A health check on `/api/v1/health/ready`, with a 120-second start period for the first build and the demo data.
- `develop.watch`: `sync` for `apps/api/src`, `apps/api/scripts`, `blueprints` and `pipelines`; `rebuild` for `packages`, `apps/api/package.json` and `package-lock.json`.

**`api-keycloak-loopback`**: `alpine/socat`, with the digest `runner-forgejo-proxy` already uses, `network_mode: service:api`, forwarding `localhost:8081` to `keycloak:8080`.

**`docker-socket-proxy`**: `tecnativa/docker-socket-proxy:v0.4.1`, pinned by digest, with `CONTAINERS=1`, `IMAGES=1`, `NETWORKS=1`, `POST=1`, the socket mounted read-only, and only on `api-docker`. To get a digest for a pinned tag:

```powershell
docker buildx imagetools inspect tecnativa/docker-socket-proxy:v0.4.1 --format '{{json .Manifest.Digest}}'
```

**`api-docker` network**: `internal: true`, so the proxy can't reach anything outside.

Why these details:

- **The two new images pinned by digest**, as the file already does for some images, such as OpenBao, the runners and nginx. Others, such as PostgreSQL, Keycloak and Forgejo, use a version tag only. A tag can be moved to different bytes, and a proxy that holds the Docker socket is the last image you want to change under you.
- **The proxy on its own network**, not on `default`. On `default`, every service in the stack, including Forgejo and the monitoring stores, could reach a Docker engine.
- **The socket mounted `:ro`.** Read-only only stops the proxy changing the socket file itself, not using it. It costs nothing, but the real limit is the proxy's sections.
- **`depends_on` the proxy with `service_started`**, not `service_healthy`. The image has no health check, and the API only uses Docker when someone deploys, long after it starts.
- **The loopback forwarder `depends_on` the API**, the reverse of what you might expect. It joins the API's network namespace, so the API's container must exist first. That's safe because of the lazy Keycloak connection described in 2.7.

Check the file after editing:

```powershell
docker compose -f infra/local/compose.yaml --profile platform config --quiet
```

### 3.6 `.run/API in Docker.run.xml` (new)

A shared WebStorm configuration of type **Attach to Node.js/Chrome**, on port 9229, reconnecting automatically, with the project root mapped to `/app`. [Part 6](#part-6-webstorm) shows how to make the same one by hand.

Why **Attach** instead of WebStorm's **Node.js** configuration with a Docker Compose remote interpreter: a remote interpreter makes WebStorm start the container with its own command, which would bypass the `dev` script, the Compose watch and the health check. Attaching debugs the container exactly as `docker compose` runs it, and keeps working after each restart with **Reconnect automatically**. Why `.run/`: `.idea/` is ignored by Git, and `.run/` is where WebStorm keeps configurations meant for the whole team.

### 3.7 A check script, and the documentation

- `apps/api/scripts/check-debugger.mjs`: checks the debugger works without WebStorm, used in [part 7](#part-7-debug-a-webhook). It's under `scripts/` because the lint rules let scripts there print to the console.
- `docs/decisions/0001-run-the-api-in-docker.md`: the decisions.
- `apps/api/README.md`: a short **In Docker** section under **Run it locally**.

## Part 4: Check the images

From the repository root:

```powershell
docker build -f apps/api/Dockerfile --target dev -t dreamdevops/api:dev .
```

```powershell
docker build -f apps/api/Dockerfile --target runtime -t dreamdevops/api:runtime .
```

```powershell
docker image ls dreamdevops/api
```

Check that the runtime image has no dev dependencies, and that the workspace packages resolve from their built output:

```powershell
docker run --rm dreamdevops/api:runtime sh -c "ls node_modules/typescript node_modules/vitest; npm ls --omit=dev --all -w @dreamdevops/api > /dev/null && echo deps-ok; node -e 'import(\"@dreamdevops/shared-kernel\").then(() => console.log(\"kernel-ok\"))'"
```

You should see `No such file or directory` for both folders, then `deps-ok` and `kernel-ok`.

In WebStorm you can see the same in the **Services** tool window (Alt+8): expand **Docker > Images**, select `dreamdevops/api:runtime`, and look at its **Layers** tab.

## Part 5: Start the API in Docker

1. Start the local stack, and wait for `Local stack is ready.`:

   ```powershell
   docker compose -f infra/local/compose.yaml run --rm start
   ```

2. Create the tables. Migrations still run from your machine:

   ```powershell
   npm run db:migrate
   ```

3. Build and start the API, the Keycloak loopback and the socket proxy:

   ```powershell
   docker compose -f infra/local/compose.yaml --profile platform up -d --build api api-keycloak-loopback
   ```

4. Wait for `healthy`. On a new database, the first start also creates Demo Company and its 18 applications:

   ```powershell
   docker compose -f infra/local/compose.yaml --profile platform ps api
   ```

5. In a second terminal, start the watch, and keep it running. It copies each file you save into the container:

   ```powershell
   docker compose -f infra/local/compose.yaml --profile platform watch --no-up api
   ```

6. Follow the API's log, in a third terminal or in WebStorm's **Services** tool window:

   ```powershell
   docker compose -f infra/local/compose.yaml --profile platform logs -f api
   ```

   Lines such as `The company's Git organization isn't ready yet` on a first start are expected. The repositories are retried until Forgejo has the organization.

7. Check what the container can and can't do:

   ```powershell
   docker exec dreamdevops-local-api-1 sh -c "id; wget -qO- http://localhost:8081/realms/dreamdevops/.well-known/openid-configuration | head -c 60; echo; docker version --format 'docker {{.Server.Version}}'; docker volume ls 2>&1 | tail -1"
   ```

   Expect `uid=1000(node)`, Keycloak's configuration starting with `{"issuer":"http://localhost:8081/realms/dreamdevops"`, the Docker version, and an HTML 403 page for `docker volume ls`, which the proxy refuses.

## Part 6: WebStorm

### 6.1 Connect WebStorm to Docker

1. **File > Settings > Build, Execution, Deployment > Docker**, click **+**, choose **Docker for Windows**, and click **OK**. The status should say **Connection successful**.
2. Open the **Services** tool window (**View > Tool Windows > Services**, or Alt+8). Under **Docker > Compose**, expand `dreamdevops-local` to see each container.
3. Select `dreamdevops-local-api-1`. Its tabs show the **Log**, **Environment variables**, **Port bindings** and **Volume bindings**. Check that `POSTGRES_HOST` is `postgres` and port 9229 is bound to `127.0.0.1`.
4. Right-click the container and choose **Create Terminal** for a shell inside it, the same as `docker exec -it ... sh`.

### 6.2 A run configuration that starts the API's containers

1. **Run > Edit Configurations**, click **+**, and choose **Docker > Docker Compose**.
2. **Name**: `Local stack: API`.
3. **Compose files**: `infra/local/compose.yaml`.
4. **Services**: `api, api-keycloak-loopback`.
5. **Environment variables**: `COMPOSE_PROFILES=platform`. That's how Compose turns the profile on, whichever way it's started.
6. **Modify options > Build > Always**, so a change to a package or the lockfile is built in.
7. Click **OK**. **Run** (Shift+F10) now starts the containers, and the **Services** tool window shows the result.

The watch from step 5 of part 5 still runs in a terminal. WebStorm's terminal (Alt+F12) is fine for that.

### 6.3 The debug configuration

The repository shares it as `.run/API in Docker.run.xml`, so it appears in the run configurations list once WebStorm has loaded the project. To make it by hand:

1. **Run > Edit Configurations**, click **+**, and choose **Attach to Node.js/Chrome**.
2. **Name**: `API in Docker`.
3. **Host**: `localhost`. **Port**: `9229`.
4. Tick **Reconnect automatically**. Every save restarts Node in the container, and this makes the debugger follow it.
5. Under **Remote URLs of local files**, find the project's root folder in the tree, and type `/app` in its **Remote URL** column.
6. Tick **Store as project file**, so it's saved in `.run/`.
7. Click **OK**, then start it with **Debug** (Shift+F9). The **Debug** tool window shows **Connected to localhost:9229**.

Check the mapping before you rely on it. Open `apps/api/src/health/health.controller.ts`, set a breakpoint on `return { status: 'up' };` in `live()`, and open <http://localhost:4000/api/v1/health/live> in the browser. WebStorm should stop there and show the `.ts` source, not the compiled `.js`. If the breakpoint has a slash through it (unverified), set the remote URL to `file:///app` instead of `/app`. Node reports the API's files as `file:///app/apps/api/dist/...`, as the check script in part 7 prints. The `.run` file in the repository wasn't tried in WebStorm while writing this guide, so check it on first use.

### 6.4 See a change reload

1. With the watch running, change `return { status: 'up' };` to `return { status: 'up-reload-test' };` in `health.controller.ts`, and save (Ctrl+S).
2. The watch terminal prints `Syncing service "api" after N changes were detected` (an editor's save can count as more than one change), and the API's log shows the restart.
3. Refresh <http://localhost:4000/api/v1/health/live>: it answers `{"status":"up-reload-test"}` within about 3 seconds. The debugger reconnects on its own.
4. Undo the change with **Git > Rollback** (Ctrl+Alt+Z) on the file.

## Part 7: Debug a webhook

### 7.1 Set the conditional breakpoint

1. Open `apps/api/src/webhooks/http/webhooks.controller.ts`.
2. Click the gutter on line 24, `const outcome = await this.#gateway.receive({`.
3. Right-click the red dot. In **Condition**, type:

   ```js
   request.headers['x-forgejo-event'] === 'push'
   ```

   and click **Done**. The dot gets a question mark. Leave **Suspend** on **All**, the default.

### 7.2 Send a push from Forgejo

Either push a commit, or ask Forgejo to send a test delivery, which is a `push` event:

1. Open <http://localhost:3000> and sign in as the Forgejo administrator, whose name and password are `FORGEJO_ADMIN_USERNAME` and `FORGEJO_ADMIN_PASSWORD` in `infra/local/.env`.
2. Open **demo-company/fastify-typescript-api** (any ready demo repository works), then **Settings > Webhooks**.
3. Open the webhook. Its address is `http://host.docker.internal:4000/api/v1/webhooks/forgejo`, unchanged from before.
4. Click **Test delivery**.

### 7.3 What you should see

- WebStorm stops on line 24 and brings the **Debug** tool window to the front.
- In **Threads & Variables**, expand `request > headers`: `x-forgejo-event` is `push`, with an `x-forgejo-delivery` ID and an `x-forgejo-signature`.
- Click **Resume** (F9). In Forgejo, refresh the webhook page: under **Recent deliveries**, the new delivery has a green tick and the response `204`.
- To see the condition at work, change it to `request.headers['x-forgejo-event'] === 'pull_request'` and send another test delivery: the delivery goes through without stopping.

If the breakpoint never stops, read [Problems you may hit](#problems-you-may-hit).

### 7.4 The same check without WebStorm

`apps/api/scripts/check-debugger.mjs` does what WebStorm does: it connects to the inspector, sets the same conditional breakpoint on the compiled file, asks Forgejo for a test delivery through its API, and prints what the paused frame sees. In Git Bash, from the repository root:

```bash
set -a; . infra/local/.env; set +a
node apps/api/scripts/check-debugger.mjs demo-company/fastify-typescript-api
```

The output I got:

```
script: file:///app/apps/api/dist/webhooks/http/webhooks.controller.js
breakpoint: 1:23:0:file:///app/apps/api/dist/webhooks/http/webhooks.controller.js at generated line 24
hook: 13 http://host.docker.internal:4000/api/v1/webhooks/forgejo
test delivery requested: 204
PAUSED in  line 24
headers seen in the paused frame: {"event":"push","delivery":"703c4baa-6b0c-471f-987e-7908a3654f8b","signed":true}
```

Detach WebStorm before you run the script. Node accepts several debuggers at once, but they share one process: when the script's breakpoint stops the API, WebStorm shows it paused too, and either one can resume it. A breakpoint of WebStorm's could also stop the API first, and the script would report the wrong line.

## Part 8: Check the rest in the browser

1. Start the dashboard on your machine, which proxies `/api` to `localhost:4000`:

   ```powershell
   npm run start:dashboard
   ```

2. Open <http://localhost:4200>. You're sent to Keycloak at `localhost:8081`, and its address bar shows `redirect_uri=http://localhost:4000/api/v1/auth/callback`.
3. Sign in as `demo-developer`, with `KEYCLOAK_DEV_USER_PASSWORD` from `infra/local/.env`. This account has no second factor. You land on **Overview**, with "Welcome, Demo Developer". This step proves the API exchanged the sign-in code with Keycloak through the loopback.
4. Open **Applications**. It lists the 18 demo applications, each with its repository.
5. Optional: check the Docker commands deployments to This machine use, through the proxy:

   ```powershell
   docker exec dreamdevops-local-api-1 sh -c "docker network create t1 && docker run -d --name t1 --network t1 --publish 127.0.0.1::80 alpine:3.22 sleep 30 && docker container inspect --format '{{.State.Status}}' t1 && docker rm --force t1 && docker network rm t1"
   ```

   It prints the network's ID, the container's ID, `running`, and the names of what it removed. A volume or `exec` command fails with a 403 page from the proxy.

## Results

The checks from the plan's **Done when** list, as they came out on this machine (Windows 11, Docker Desktop with engine 29.9.3):

| Check | Result |
|---|---|
| `docker compose ... --profile platform up -d api` starts the API, and it's `healthy` | Passed. On a new database, the API was listening 2 seconds after the container started, demo data included, and healthy at the next health check |
| Signing in at <http://localhost:4200> works against the API in the container | Passed, as `demo-developer`. Overview and Applications load |
| A push stops at the conditional breakpoint, and the headers are visible | Passed with the check script (part 7.4): stopped on line 24 with `event: push`, a delivery ID and a signature. Not yet tried in WebStorm's own debugger |
| A `.ts` change shows without a rebuild | Passed: 7.6 s for the first change after the watch started, then 2.3 s and 2.8 s |
| The `runtime` target has no dev dependencies | Passed: no `typescript` or `vitest`, `npm ls --omit=dev` succeeds. 383 MB, against 646 MB for `dev` |
| Docker through the proxy | `network create`, `run -d`, `inspect`, `logs`, `rm` and `network rm` work; `volume` and `exec` are refused with 403 |
| Image build time | `dev`: about 24 s with a warm npm cache |

## Problems you may hit

| Symptom | Cause | Fix |
|---|---|---|
| `Bind for 127.0.0.1:4000 failed: port is already allocated` | `npm run start:api` is still running | Stop it, then start the container again |
| The API keeps restarting, and its log says a relation doesn't exist | The database has no tables | `npm run db:migrate` on your machine, then `docker compose ... restart api` |
| Sign-in fails with `unexpected "issuer"` or `ECONNREFUSED 127.0.0.1:8081` | `api-keycloak-loopback` isn't running, or the API was recreated without it | `docker compose ... --profile platform up -d api-keycloak-loopback`. It shares the API's network, so start it again whenever the API container is recreated |
| WebStorm shows the breakpoint unverified, or stops in the `.js` file | The path mapping doesn't match the URLs Node reports | Map the project root to `file:///app` instead of `/app`, in the debug configuration |
| The API pauses where you set no breakpoint, or resumes on its own | Another debugger, such as the check script or a browser's DevTools, is attached to the same process | Close it. Node accepts several debuggers at once, and a pause or resume in one affects them all |
| A save doesn't reload | The watch isn't running, or you edited a file outside the synced folders | Start `docker compose ... watch --no-up api`. Changes under `packages/` rebuild the image, which takes about 25 seconds |
| `docker pull` in the container fails with `no such host` for a CloudFront address | Docker Desktop lost DNS for a moment | Run it again. It isn't the proxy, which passes the request to the engine |
| Forgejo's **Recent deliveries** shows a timeout | The debugger held the request longer than Forgejo waits | Expected while paused. Resume sooner, or send the delivery again |

## Going back to the API on your machine

```powershell
docker compose -f infra/local/compose.yaml --profile platform stop api api-keycloak-loopback docker-socket-proxy
```

```powershell
npm run start:api
```

Nothing else changes: `start-local.ts` behaves as before when `POSTGRES_HOST` and `FORGEJO_SSH_HOST_KEY_FILE` aren't set.
