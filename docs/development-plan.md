# Development plan: splitting the Webhooks gateway into its own service

This plan is a chain of 12 tasks. Each one takes 15 to 50 minutes for an experienced developer, and each one produces what the next task needs. Together they carry out the first service split that [ARCHITECTURE.md](../ARCHITECTURE.md#splitting-a-context-into-a-service) recommends. The plan gets the platform ready, takes the Webhooks context out of the API, and then makes the new service observable, resilient, fast and hardened.

The architecture guide names Webhooks as a good first service. It calls no other context, it only publishes Git events, and its one coupling is the `webhooks.repository_owner` database function, which reads `source.repositories`. That makes it big enough to need real decisions and small enough to finish.

## Contents

- [How to use this plan](#how-to-use-this-plan)
- [The chain](#the-chain)
- [Task 1: Run the API in Docker and debug it from WebStorm](#task-1-run-the-api-in-docker-and-debug-it-from-webstorm)
- [Task 2: Prove the outbox delivers at least once, and that every handler is idempotent](#task-2-prove-the-outbox-delivers-at-least-once-and-that-every-handler-is-idempotent)
- [Task 3: Move the platform helpers into packages](#task-3-move-the-platform-helpers-into-packages)
- [Task 4: Split the settings into a section per context](#task-4-split-the-settings-into-a-section-per-context)
- [Task 5: Make Webhooks a workspace package](#task-5-make-webhooks-a-workspace-package)
- [Task 6: Replace `repository_owner` with a copy fed by events](#task-6-replace-repository_owner-with-a-copy-fed-by-events)
- [Task 7: Give Webhooks a database and an outbox of its own](#task-7-give-webhooks-a-database-and-an-outbox-of-its-own)
- [Task 8: Run Webhooks as its own service](#task-8-run-webhooks-as-its-own-service)
- [Task 9: Trace one push across both services](#task-9-trace-one-push-across-both-services)
- [Task 10: Break the network on purpose and fix what fails](#task-10-break-the-network-on-purpose-and-fix-what-fails)
- [Task 11: Load test and profile the webhook service](#task-11-load-test-and-profile-the-webhook-service)
- [Task 12: Harden the service's image and sign it](#task-12-harden-the-services-image-and-sign-it)
- [Final check of the whole chain](#final-check-of-the-whole-chain)

## How to use this plan

- Do the tasks in order. Each one starts from the **Input** that the earlier tasks leave, and finishes with an **Output** that a later task needs.
- Each task has four phases: **Analyze**, **Decide**, **Build**, and **Diagnose and prove**. Write each decision as a short record in `docs/decisions/NNNN-title.md`, with the choice, the options you turned down, and why. The later tasks rely on those records.
- A task is done only when every check under **Done when** passes. Each check is a command, a test, or something you can see in the browser, so another person can judge the result the same way.
- Commit each task on its own branch, `plan/NN-short-name`, and merge it before you start the next one. Then you can always go back to a known good point.
- The estimates assume the local stack is already running, as the [README](../README.md#getting-started) describes.

## The chain

| # | Task | Minutes | Needs | Leaves for later |
|---|---|---|---|---|
| 1 | Run the API in Docker and debug it from WebStorm | 40–50 | The local stack | An API image, a `platform` Compose profile, a remote debug configuration |
| 2 | Prove the outbox delivers at least once, and that every handler is idempotent | 40–50 | 1 | A crash-and-replay harness, a test that delivers every event twice, and handlers that pass it |
| 3 | Move the platform helpers into packages | 35–50 | 2's tests as a safety net | `@dreamdevops/nest-platform`, `@dreamdevops/forgejo-client` |
| 4 | Split the settings into a section per context | 30–40 | 3 | A settings loader per context in `nest-platform` |
| 5 | Make Webhooks a workspace package | 40–50 | 3, 4 | `contexts/webhooks`, with boundaries the package manager keeps |
| 6 | Replace `repository_owner` with a copy fed by events | 40–50 | 2's deliver-twice test, 5 | `webhooks.repositories`, filled by events, with a backfill |
| 7 | Give Webhooks a database and an outbox of its own | 40–50 | 6 | A `webhooks` database with no foreign keys to other contexts |
| 8 | Run Webhooks as its own service | 45–50 | 1, 7 | A `webhooks` container, with Forgejo's webhooks routed to it |
| 9 | Trace one push across both services | 40–50 | 8 | Trace context carried through the outbox, one trace in Jaeger |
| 10 | Break the network on purpose and fix what fails | 40–50 | 8, 9 | A chaos script, timeouts, readiness checks, and proof that no delivery is lost |
| 11 | Load test and profile the webhook service | 40–50 | 10 | A load test, before and after profiles, and resource limits |
| 12 | Harden the service's image and sign it | 35–45 | 1, 11 | A small non-root, read-only, scanned and signed image |

```
1 Docker + debug ──► 2 Delivery proof ──► 3 Packages ──► 4 Settings ──► 5 Webhooks package
                                │                                              │
                                └───── deliver-twice test ─────► 6 Event-fed copy ◄┘
                                                                     │
                     12 Hardened image ◄── 11 Load + profile ◄── 10 Chaos ◄── 9 Tracing ◄── 8 Own service ◄── 7 Own database
```

---

## Task 1: Run the API in Docker and debug it from WebStorm

**Minutes:** 40–50 · **Input:** the local stack in `infra/local/compose.yaml`, which runs every service except the API and the dashboard · **Output:** `apps/api/Dockerfile`, a `platform` profile in Compose, and a WebStorm configuration that debugs the API inside its container

The API runs on the host today, so nothing can kill it, pause it or cut its network the way later tasks need. Only the agent has a Dockerfile. This task puts the API in a container, without losing the quick edit-and-debug loop.

### Analyze

- Read `apps/api/scripts/start-local.ts`, `apps/api/package.json` and `apps/agent/Dockerfile`. List how the API starts: TypeScript run directly or built first, which files it reads at runtime (`blueprints/`, migrations, the shared kernel's migrations), and which ports it uses.
- Read `infra/local/.env.example` and `compose.yaml`. List every address the API uses that says `localhost`. Inside a container each one has to become a Compose service name, such as `postgres` or `keycloak`.
- Look for things that only work on the host: the Docker socket that `local-docker-runtime.ts` uses to deploy to This machine, the Forgejo webhook address that Forgejo calls back, and the Keycloak redirect addresses that the browser follows.

### Decide

1. **One image or two.** One multi-stage `Dockerfile` with a `dev` target (source mounted, watch mode, inspector open) and a `runtime` target (built, no dev dependencies), or two files. Weigh how much they share, and how much drift is likely between them.
2. **`node_modules` on Windows.** A bind mount of the repository with `node_modules` inside a named volume, or `docker compose watch` with sync rules. Measure the start time and the time a change takes to show for both, then choose.
3. **The Docker socket.** Mounting `/var/run/docker.sock` gives the container root on the host. Decide whether to mount it, use a socket proxy that allows only the calls `local-docker-runtime.ts` makes, or leave This machine deployments to the API on the host. Write down what each one exposes.
4. **Addresses the browser sees and addresses services see.** Keycloak's issuer has to be the same for the browser and for the API. Choose between `host.docker.internal`, an extra host entry, or a Keycloak hostname setting.

### Build

- Write `apps/api/Dockerfile` with BuildKit cache mounts for npm (`--mount=type=cache,target=/root/.npm`), and a `.dockerignore` that keeps out `node_modules`, `coverage` and `.git`.
- Add an `api` service to `compose.yaml` under a new `platform` profile, with `depends_on: condition: service_healthy` on PostgreSQL and Keycloak, a health check on `/api/v1/health`, and the inspector port published only on `127.0.0.1`.
- In WebStorm, open **Services**, add the Docker connection, and make an **Attach to Node.js/Chrome** configuration for the container's inspector port. Map the container's source folder to the project folder, so breakpoints bind.
- Share the configuration through `.run/` so that others get it.

### Diagnose and prove

- Set a conditional breakpoint in `webhooks/http/webhooks.controller.ts` that stops only when the event is `push`. Push a commit to a demo application's repository in Forgejo, and check that WebStorm stops there.
- If the breakpoint shows as unverified, find out why: source maps, path mapping, or a file loader that rewrites paths. Fix the cause, not the symptom.

### Done when

- [ ] `docker compose -f infra/local/compose.yaml --profile platform up -d api` starts the API, and `docker compose ps` shows it `healthy`.
- [ ] Signing in at <http://localhost:4200> works against the API in the container.
- [ ] A push in Forgejo stops at the conditional breakpoint in WebStorm, and the variables panel shows the delivery's headers.
- [ ] A change to a `.ts` file shows in the running container without a rebuild, in the time recorded in the decision.
- [ ] `docker image ls` shows the `runtime` target, and it has no dev dependencies (`docker run --rm <image> npm ls --omit=dev` passes).

---

## Task 2: Prove the outbox delivers at least once, and that every handler is idempotent

**Minutes:** 40–50 · **Input:** the API container from Task 1 · **Output:** a crash-and-replay harness and a deliver-twice test in `apps/api/test/platform/`, a report of the handlers that weren't idempotent, and a fix for each

**Done:** see the [guide](tasks/task-02-idempotent-handlers.md) and [decision 0002](decisions/0002-idempotent-handlers-without-an-inbox.md). This section was corrected afterwards, where the work showed it was wrong.

`ARCHITECTURE.md` says delivery is at least once, so every handler is idempotent. Nothing proves the second half. Once Webhooks is a separate service, in Task 8, events will cross a process boundary, and duplicates will be more common. This task finds the handlers that break when an event arrives twice, before the split makes them break in production.

### Analyze

- Read `packages/shared-kernel/src/postgres/outbox-relay.ts` and `pg-boss-job-queue.ts`. A crash after `publish` and before the `UPDATE ... SET published_at` sends the event again. Find out whether that reaches a handler, given what `job-ids.ts` and the event bus use as a job's ID, and find the window that does: after a handler's work, and before the job queue records it.
- Find every subscriber: each context's `messaging/*-subscriptions.ts`. For each, write down what it changes, and whether running it twice changes anything a second time. Look hardest at the ones that send something out: alert emails, chat posts, commits to Git, pipeline runs. Then ask the same for a repeat that comes late, after newer events. Invitation emails have no handler: they're sent while the request runs.

### Decide

1. **How to stop duplicates.** Make each handler naturally idempotent (keys and `ON CONFLICT DO NOTHING`), or add an inbox table in the shared kernel, keyed by consumer and event ID, written in the same transaction as the handler's change. The inbox refuses an event it has seen, but costs a write per event and needs a clean-up, and it can't cover calls to other tools, work lost halfway, or an event that is late the first time. Choose per handler, or one rule for all.
2. **Side effects outside the database.** An email can't be undone. Decide whether to record "sent" before sending (at most once), or after (at least once), and say which handlers get which.
3. **Where an inbox would live**, if you need one. In `kernel`, shared by all, or in each context's schema. Task 7 moves Webhooks to its own database, so think about which choice survives that move.

### Build

- Write the harness: a child process runs the real relay, job queue and handlers against throwaway containers, stops at a chosen point, and is killed with `SIGKILL`, as `docker kill` does. Kill it between `publish` and the mark, and again between a handler's work and its completion. Start another, and see what each handler gets.
- Add a test that delivers every event twice to every handler, at once and again after newer events, and compares the database and the other tools before and after. Make it fail for a handler that got no event.
- Fix each handler on the list, as decided.

### Diagnose and prove

- Before the fixes, record what the double delivery broke, with the failing test's own output. That list is the evidence for the decision.
- In WebStorm, stop in the deliver-twice test between the first delivery and its repeat, and compare the test's database in the **Database** tool window before and after.

### Done when

- [ ] The test that delivers every event twice passes, and fails again if any one fix is reverted (try one).
- [ ] After each kill and restart, the audit log's own check (`AuditLog.verify`, behind `GET /api/v1/company/audit/verify`) reports a valid chain with one entry per event, and Mailpit shows what happened to emails: none again after a crash of the relay, and a second one after a crash between sending and recording.
- [ ] The decision record lists every handler, how it's made idempotent, and which side effects are at most once and which at least once.
- [ ] `npm run test:integration` passes.

---

## Task 3: Move the platform helpers into packages

**Minutes:** 35–50 · **Input:** the duplicate-delivery test from Task 2, which catches any change in behavior during the move · **Output:** `packages/nest-platform` and `packages/forgejo-client`, and contexts that import them by package name

A context can't leave `apps/api` while it imports `platform/module-settings.ts` and `shared/forgejo/forgejo-api.ts` by relative path. This is the first step in the guide's suggested order.

### Analyze

- List every import from a context into `platform/`, `shared/` and `http/`. Use WebStorm's **Find Usages** on each exported symbol, or **Edit > Find > Search Structurally** with a template for `import $x$ from '$path$'` where the path matches `\.\./(platform|shared|http)/`.
- Sort each helper: platform wiring that every context needs (module settings, access decorators, the background work contract), clients of outside tools (Forgejo), and helpers with no business meaning (slugs, names, sealed boxes).

### Decide

1. **How many packages.** One `nest-platform` with everything, or several small ones. More packages keep the boundaries clearer, but each one costs a `package.json`, a build step and a version to bump.
2. **What each package exports.** Only what contexts use today. Decide what stays private to the API's composition root, such as the guards, and make sure it can't be imported, through the `exports` field.
3. **How packages are built.** Read as source through the `@dreamdevops/source` export condition, as the contracts are, or built with TypeScript project references. Check what `vitest.config.ts`, `angular.json` and the Windows CI job need.

### Build

- Create the packages. Move the files with WebStorm's **Refactor > Move**, so that it rewrites the imports, and check the preview before you accept it.
- Add the packages to the API's dependencies, and update `architecture.test.ts`, so contexts may import the new packages but no longer the old paths.
- Update `ARCHITECTURE.md` and the CODEOWNERS file.

### Diagnose and prove

- Run `npm run typecheck` and the architecture test. If the architecture test passes before you update it, it isn't checking the old paths: find out why.
- Use WebStorm's **Local History** to compare a moved file with the original, to be sure nothing changed except imports.

### Done when

- [ ] A search for `from '../../platform/` or `from '../../shared/forgejo` in any context finds nothing.
- [ ] Importing a private file of `nest-platform` from a context fails to compile, because the package's `exports` doesn't list it.
- [ ] `npm run lint`, `npm run typecheck`, `npm test` and Task 2's duplicate-delivery test all pass, on Windows as well as in the Linux container.

---

## Task 4: Split the settings into a section per context

**Minutes:** 30–40 · **Input:** `nest-platform` from Task 3 · **Output:** a settings loader in `nest-platform` that each context calls with its own schema, and an `app-config.ts` that holds only what the platform needs

`config/app-config.ts` reads every context's settings in one 373-line object. A context that runs alone needs to start with its own settings only, and fail fast when they're wrong.

### Analyze

- List every setting in `app-config.ts` and every context that reads it. Mark the ones more than one context reads, such as the database address, the Forgejo address and `WEBHOOK_SECRET_KEY`, which Source governance uses to make each repository's webhook secret and Webhooks uses to check it.
- Read `test/platform/config.test.ts` to see what's checked today, such as refusing unsafe settings in production.

### Decide

1. **Settings more than one context needs.** Copy them into each context's section, or keep a shared platform section. A shared secret such as `WEBHOOK_SECRET_KEY` is a contract between two contexts: decide whether it stays a shared environment variable, moves to OpenBao, or whether Webhooks should get each repository's secret through an event instead.
2. **Validation.** Zod schemas per context, checked at startup, with every error listed at once instead of the first one. Decide how production-only rules, like refusing `WEBHOOK_ALLOW_INSECURE`, are kept.
3. **Naming.** Keep today's environment variable names, so no one's `.env` breaks, or prefix them per context. If you rename, decide how long both names work.

### Build

- Add `defineSettings(schema)` to `nest-platform`, and give each context a `settings.ts` with its schema.
- Move each context's part of `app-config.ts` to it, and provide it from the context's own module.

### Diagnose and prove

- Start the API with WebStorm's run configuration and an `.env` that lacks one Webhooks setting and has one wrong Builds setting. Check that the error names both, and says which context needs them.

### Done when

- [ ] A test starts only `WebhooksModule` with only the Webhooks section set, and it starts.
- [ ] Missing or wrong settings fail at startup with one message listing all of them.
- [ ] `config.test.ts` passes, including the production checks, and an unchanged `infra/local/.env` still works.

---

## Task 5: Make Webhooks a workspace package

**Minutes:** 40–50 · **Input:** the packages from Task 3 and the per-context settings from Task 4 · **Output:** `contexts/webhooks`, a package whose `package.json` lists what it may use

The architecture test keeps contexts apart with rules it reads from the code. A package keeps them apart with the package manager, which is what a separate service needs.

### Analyze

- List everything Webhooks imports: its contracts, the shared kernel, `nest-platform`, and the outside libraries. Find what it uses only through the API by accident, such as a type from another context reached through a re-export.
- Read how `migrate.ts` and `scripts/migrate.ts` find each context's migrations, and how the tests find `test-app.ts` and `test-database.ts`.

### Decide

1. **Where the tests live.** In the package, with their own Vitest setup, or still in `apps/api/test`. Tests in the package move with it. Shared test helpers then need a package of their own.
2. **Where the migrations live, and their numbering.** Migrations are numbered once across all contexts. Decide whether the package keeps that numbering until Task 7, or starts its own numbering now.
3. **What the API imports.** The package's Nest module only, through its `exports` field, so nothing else of it can be used.

### Build

- Create `contexts/webhooks` with `package.json`, `tsconfig.json` and a `vitest.config.ts`, and add `contexts/*` to the root workspaces.
- Move the folder with WebStorm's **Refactor > Move**, then fix the imports the move can't, which are the ones that used relative paths to the platform.
- Update the architecture test, so it reads contexts from both `apps/api/src` and `contexts/`.

### Diagnose and prove

- Remove `@dreamdevops/forgejo-client` from the package's `dependencies`, even though Webhooks doesn't need it, and add an import of it. Check that `npm run typecheck` fails. If it doesn't, find out how it's resolved (probably hoisting into the root `node_modules`), and decide how to stop it, for example with an `install-strategy` setting or a lint rule.

### Done when

- [ ] `npm test -w @dreamdevops/webhooks` runs the context's tests on their own and they pass.
- [ ] An import the package doesn't list in its `package.json` fails, as the previous check shows.
- [ ] The API still starts, and a push still starts a build.

---

## Task 6: Replace `repository_owner` with a copy fed by events

**Minutes:** 40–50 · **Input:** the Webhooks package from Task 5, and the deliver-twice test from Task 2. There's no inbox to reuse: [decision 0002](decisions/0002-idempotent-handlers-without-an-inbox.md) says why · **Output:** a `webhooks.repositories` table filled from Source governance's events, a one-off backfill, and the function and its policy removed

`webhooks.repository_owner` is a `SECURITY DEFINER` function that reads `source.repositories`. As long as it exists, Webhooks can't have its own database. The guide says to replace such functions with a copy fed by the owner's events.

### Analyze

- Read migration `0011` and `postgres-deliveries-store.ts`. Note what the function returns, and that it only finds repositories whose status is `ready`.
- Read the repository events in `packages/contracts/src/source-governance/` (or wherever Source governance publishes them). Check whether they carry everything the copy needs: organization, name, application, company and status. If one is missing, it's a contract change.
- Open the plan for the function's query in WebStorm's **Database** tool window, with **Explain Plan**, and check that the new table has the index the lookup needs.

### Decide

1. **A webhook that arrives before the copy knows the repository.** A new repository's first push can arrive before its event does. Refuse it with a status that makes Forgejo try again, accept it and look it up later, or have Source governance publish the event before it adds the webhook. Each changes what a person sees on the first push.
2. **Changing a contract.** If an event needs a new field, add a new version of the event, as `packages/contracts/README.md` says, or add an optional field to the current version. Decide which, and check what the event bus does with each.
3. **The backfill.** Repositories made before this change have no events to replay. Fill the copy once, as the platform did for company names in `background/company-names-fill.ts`, and decide how to make sure it runs once and only after the migration.

### Build

- Add the table, with its grants to the Webhooks role only, the subscriber and the backfill. An event can come twice, or after a newer one, so keep the time of the event each row came from and only take a later one, as `postgres-company-names-store.ts` does. Give the backfill the oldest time there is, so any event wins over it.
- Change the deliveries store to read the copy, then remove the function and the `repositories_owner_lookup` policy in a new migration.

### Diagnose and prove

- In the **Database** tool window, as the `dreamdevops_webhooks` role, run `SELECT * FROM source.repositories LIMIT 1` and check that it's refused.
- Create a new application in the dashboard and push to its repository at once. Watch the order of events in the API's log, and check the first push is handled as decided.

### Done when

- [ ] No migration after this one, nor any code, uses `source.` from Webhooks, and `context-roles.integration.test.ts` proves the Webhooks role can't read it.
- [ ] The deliver-twice test covers the new handler, and the copy is the same after a repeat, and after an old event comes again.
- [ ] After the backfill, every repository with status `ready` is in the copy (a query that compares counts returns zero difference, run while both schemas are still in one database).
- [ ] A push to a demo application still starts a build.

---

## Task 7: Give Webhooks a database and an outbox of its own

**Minutes:** 40–50 · **Input:** Webhooks with no reads of other schemas, from Task 6 · **Output:** a `dreamdevops_webhooks` database, its migrations starting from what Webhooks owns, its own outbox and relay, and a decision on how its events reach the API

`webhooks.deliveries` still has foreign keys to `tenancy.companies` and `catalog.applications`, and Webhooks writes its events to the shared `kernel.outbox`. Both tie it to the API's database.

### Analyze

- List every table, function, policy and grant that Webhooks owns, and every reference out of them, with `\d+ webhooks.*` in a `docker exec` session on the PostgreSQL container, or the **Database** tool window's diagram of the schema.
- Read how the event bus and pg-boss deliver events, and find out whether a relay in one database can reach subscribers that read from another.

### Decide

1. **One PostgreSQL server or two.** A second database in the same container is cheap, and still proves the separation. A second container shows real network failure in Task 10. Decide, and say what each costs.
2. **How events cross.** The guide says a relay in one service can reach consumers in another through the job queue's tables. That means the Webhooks service writes to the API's `pgboss` schema, a coupling on purpose. The other choice is a broker, such as NATS or RabbitMQ, behind `JobQueue`'s `publish` and `subscribe`. Decide for now, and say what would make you change.
3. **Row-level security.** Deliveries keep `company_id`, but there are no companies in the new database. Decide whether the policies stay, keyed by the ID only, or whether isolation is now done in code.
4. **Moving the data.** Copy the deliveries once and switch, or run both for a while. Deliveries are the record that stops a webhook being handled twice, so losing them would let an old delivery be replayed.

### Build

- Add the database to `init-databases.sh` and its role to the platform's setup, with a first migration that creates what Webhooks owns, without foreign keys.
- Give the Webhooks package its own outbox and relay, using the shared kernel, and a pool that connects to its database.
- Write and run the one-off copy of `webhooks.deliveries`.

### Diagnose and prove

- Check `infra/local/ops/backup.sh` and `restore-test.sh`. They were written for one database. Make them cover the new one, or Task 10's restore will lose deliveries.

### Done when

- [ ] `SELECT conname FROM pg_constraint WHERE contype = 'f'` in the new database returns no reference to another context.
- [ ] Sending the same Forgejo delivery again, from Forgejo's **Recent deliveries** page in the browser, is refused as a duplicate, both for a delivery from before the move and one from after.
- [ ] A push still starts a build, through Webhooks' own outbox.
- [ ] `restore-test.sh` passes and restores both databases.

---

## Task 8: Run Webhooks as its own service

**Minutes:** 45–50 · **Input:** the API image and Compose setup from Task 1, and Webhooks with its own data from Task 7 · **Output:** a `webhooks` service in Compose, started from its own entry point, with Forgejo's webhooks routed to it

### Analyze

- Find where the webhook address that Forgejo calls is set: Source governance's Forgejo adapter adds it to each repository. List the repositories that have the old address.
- Decide what the new process needs from the platform: settings (Task 4), the database (Task 7), logging, health checks and the problem details filter. Nothing else.

### Decide

1. **Routing.** Change the webhook address on every repository to the new service, or keep one public address and route `/api/v1/webhooks` to the new service through a reverse proxy in Compose. The proxy keeps Forgejo's settings unchanged and allows going back in one step. Changing addresses removes a moving part.
2. **Going back.** Decide how you'd return to the API handling webhooks if the new service fails, and how long that takes.
3. **Sessions and guards.** Webhook routes check signatures, not sessions. Make sure the new service doesn't pull in Identity and access to satisfy a global guard.

### Build

- Add `contexts/webhooks/src/main.ts`, which starts a Nest app with only the Webhooks module and the platform module, and a `webhooks` target in the Dockerfile from Task 1.
- Add the service to Compose under the `platform` profile, with its own health check, and the routing as decided.
- Remove the Webhooks module from the API's `app.module.ts`, and update the architecture guide's table of contexts.
- Add a WebStorm **Compound** run configuration that starts and debugs both containers at once.

### Diagnose and prove

- Debug both at once: a breakpoint in the webhook controller (Webhooks service) and one in the Builds subscriber that hears `CodePushed` (API). Push once, and check both stop, in order.

### Done when

- [ ] `docker compose stop api`, then a push in Forgejo: the delivery is accepted (Forgejo's **Recent deliveries** shows 2xx) and stored in the Webhooks database.
- [ ] `docker compose start api`: within a minute the build for that push starts, with no action from anyone. This is the proof the split works.
- [ ] `docker compose stop webhooks`: Forgejo shows the delivery failing, and the API keeps working for everything else.
- [ ] `npm run test:integration` passes.

---

## Task 9: Trace one push across both services

**Minutes:** 40–50 · **Input:** the two services from Task 8, and the OpenTelemetry Collector and Jaeger already in Compose · **Output:** both services traced with OpenTelemetry, trace context carried in each event, and one trace in Jaeger from push to build

The platform traces the applications it deploys, but not itself. With two services, a push that doesn't start a build is hard to follow from logs alone.

### Analyze

- Read `infra/local/otel-collector/config.yaml` and the Monitoring context's guide, and decide whether the platform's own telemetry goes through the same collector as the applications', and how it's kept apart.
- Find where an event is made and where it's handled: `DomainEvent` in the shared kernel, the outbox insert, the relay, pg-boss, the subscriber.

### Decide

1. **Where trace context travels.** In the outbox row as a column, in the event's metadata, or in its payload. The payload is part of a versioned contract, and the audit hash chain hashes it, so putting it there would change audit hashes. Decide where it goes and why.
2. **Span links or parent and child.** A build that starts from an event, perhaps minutes later, may be a child of the webhook's span or a separate trace with a link. Decide which reads better in Jaeger.
3. **Sampling.** Every request, a share of them, or every one with an error. Write down what happens to the trace in Task 10 when a share is dropped.

### Build

- Add the OpenTelemetry Node SDK to both services, loaded before Nest starts, with HTTP, `pg` and Nest instrumentation.
- Write the trace context when an event is recorded, and restore it in the relay and the subscriber.
- Add a `traceparent` column to the outbox if that's the decision, in a kernel migration.

### Diagnose and prove

- Push once, open Jaeger at the address in the README, and find the trace. If it's split in two, find where the context is lost: set a breakpoint in the relay and look at the active context.

### Done when

- [ ] One push shows in Jaeger as one trace, or two linked traces as decided, with spans from `webhooks` and `api`: the HTTP request, the delivery insert, the outbox insert, the relay, and the Builds handler.
- [ ] Task 2's test, the audit hash check and the contracts' tests all pass, which shows the event payloads didn't change.
- [ ] Turning tracing off with a setting stops the services from sending spans, and both still start.

---

## Task 10: Break the network on purpose and fix what fails

**Minutes:** 40–50 · **Input:** the two services from Task 8, and the traces from Task 9 to see what happens · **Output:** `infra/local/ops/chaos-webhooks.sh`, timeouts and retry settings that were chosen and measured, separate liveness and readiness checks, and proof that no delivery is lost

### Analyze

- List what the Webhooks service waits on: its database, the API's job queue (Task 7's decision), the collector. For each one, find the timeout that applies today: the `pg` pool, the HTTP server, and Forgejo's webhook timeout and retries.
- Find what the health check reports today, and what Docker and Compose do when it fails.

### Decide

1. **Liveness and readiness.** A service whose database is down shouldn't be restarted, since a restart won't fix it, but it shouldn't take requests either. Decide what each check reports.
2. **What to answer Forgejo when the database is down.** Answering quickly with an error, so Forgejo tries again later, is usually better than waiting until Forgejo's own timeout cuts the request. Check how often and for how long Forgejo tries again, so no delivery is lost before the database is back.
3. **Pool size and timeouts.** Set connection, query and acquire timeouts, and say why each value.

### Build

The script uses only Docker:

- `docker network disconnect` the Webhooks service from the database's network for 30 seconds, then connect it again.
- `docker pause` the database for 20 seconds, then unpause it.
- Add latency with a `NET_ADMIN` sidecar on the service's network namespace (`docker run --rm --net container:<id> --cap-add NET_ADMIN nicolaka/netshoot tc qdisc add dev eth0 root netem delay 800ms`).
- Push to a demo repository every two seconds throughout.

At the end, count the pushes made, the deliveries Forgejo reports, the rows in `deliveries` and the builds started, and print any difference. Fix what the runs show.

### Diagnose and prove

- Use the traces from Task 9 and `docker events` to explain each failure you saw in the first run, before you fix it: a request that hung, a pool that never recovered, a container that kept restarting.

### Done when

- [ ] The chaos script exits with 0: every push has exactly one stored delivery and one build, after the stack recovers.
- [ ] During the database outage, the readiness check fails and liveness doesn't. `docker compose ps` shows no restarts of the Webhooks service.
- [ ] No request to the Webhooks service waits longer than the timeout you chose, which Jaeger shows by the longest span during the run.
- [ ] The decision record lists each timeout with its value and the reason.

---

## Task 11: Load test and profile the webhook service

**Minutes:** 40–50 · **Input:** the hardened service and timeouts from Task 10 · **Output:** a repeatable load test in Docker, before and after CPU profiles, a fix for the biggest cost, and resource limits in Compose

### Analyze

- Read the path of one delivery: the signature check, the JSON parse, the repository lookup from Task 6, the insert, and the outbox insert.
- Decide what load is realistic: many repositories pushing at once after a large merge, or Forgejo retrying a backlog after an outage like Task 10's.

### Decide

1. **The target.** For example, the 95th percentile under 100 ms at 200 deliveries a second, with the CPU and memory limits you set. Write the number down before you measure.
2. **How to make signed requests.** The load tool has to sign each payload with each repository's secret, derived from `WEBHOOK_SECRET_KEY`. Decide whether the tool derives secrets itself, using the same code, or reads them from a fixture.

### Build

- A k6 script, run with `docker run --rm --network <compose network> grafana/k6 run -`, that sends signed deliveries to many repositories, each with a unique delivery ID.
- In WebStorm, profile the service with its run configuration's **V8 profiling** settings, or start it with `--cpu-prof` in the container and open the `.cpuprofile` in WebStorm. Take a heap snapshot before and after a run to look for growth.
- Fix the biggest cost you found, then set `cpus` and `mem_limit` in Compose from what you measured.

### Diagnose and prove

- Use `docker stats` during the run, and the **Database** tool window's view of `pg_stat_statements` (enable the extension if it's off) to see whether the time is in Node or in PostgreSQL.

### Done when

- [ ] The k6 run meets the target written in the decision, with the limits in Compose, and its summary is saved in `docs/decisions/`.
- [ ] Before and after profiles are saved, and the biggest cost in the first is smaller in the second.
- [ ] The heap after the run is within 10% of the heap before it, after a garbage collection.
- [ ] Every request in the load test produced exactly one stored delivery: the count of rows equals the count of requests.

---

## Task 12: Harden the service's image and sign it

**Minutes:** 35–45 · **Input:** the Dockerfile from Task 1 and the resource limits from Task 11 · **Output:** a small, non-root, read-only image for the Webhooks service, its SBOM, and a signature that the platform's own rules accept

DreamDevOps checks its users' Dockerfiles and signs their images. Its own new service should pass the same rules.

### Analyze

- Read `builds/domain/dockerfile-policy.ts` and `image-rules.ts`, and `builds/domain/cosign.ts`. List the rules the Webhooks image breaks today.
- Look at the image's layers with `docker history --no-trunc`, and find what's large and what's not needed at runtime.

### Decide

1. **The base image.** A distroless Node image, a slim Debian one, or Alpine. Weigh the size, the scan results, and whether anything needs a shell or `glibc`.
2. **Read-only root file system.** Find what the service writes at runtime (temporary files, the profile from Task 11) and decide which `tmpfs` mounts it needs.
3. **Which key signs it.** A key of its own, or the platform's signing keys from `signing-keys.ts`. Say how the key is kept and rotated.

### Build

- Change the `runtime` target: a non-root user with a fixed UID, only production dependencies, no package manager in the final stage, and `HEALTHCHECK` and `LABEL org.opencontainers.image.*` set.
- In Compose, set `read_only: true`, `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]` and the `tmpfs` mounts you need.
- Produce an SBOM (`docker buildx build --sbom=true`, or Syft in a container), scan the image with Trivy in a container, and sign it with Cosign.
- Add a test that runs the platform's Dockerfile policy against this Dockerfile.

### Diagnose and prove

- Start the hardened container and run Task 10's chaos script and Task 11's load test again. Anything that fails is something the service writes or needs that the analysis missed.

### Done when

- [ ] `docker image inspect` shows a non-root user, and the image is at least 40% smaller than in Task 1 (record both sizes).
- [ ] The Trivy scan reports no critical or high findings that have a fix.
- [ ] `cosign verify` with the public key passes, and the platform's Dockerfile policy test passes for this Dockerfile.
- [ ] Task 10's chaos script and Task 11's load test both still pass on the hardened image.

---

## Final check of the whole chain

When Task 12 is done, these show that the plan worked as a whole:

1. `npm run lint`, `npm run typecheck`, `npm test` and `npm run test:integration` pass, and CI passes on Linux and Windows.
2. With the `platform` profile, the dashboard works as before: follow the walkthrough in the [dashboard guide](../apps/dashboard/README.md#run-it-locally) from sign-in to a deployment.
3. With the API stopped, pushes are still accepted, and they turn into builds when it starts again (Task 8).
4. One push is one trace in Jaeger across both services (Task 9).
5. The chaos script and the load test pass on the hardened, signed image (Tasks 10–12).
6. `ARCHITECTURE.md` lists Webhooks as its own service, and its "Still to do" table no longer lists `webhooks.repository_owner`.
7. `docs/decisions/` holds a record for each decision in the plan, so the next split, Monitoring, can follow the same path.
