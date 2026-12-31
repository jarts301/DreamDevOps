# API and backend for frontend

The NestJS application behind the dashboard. It handles login and sessions, decides who can call each route, sets the company for each request, and applies rate limits.

## Run it locally

With the [local stack](../../infra/local/README.md) running, from the repository root:

```bash
npm run db:migrate
```

```bash
npm run start:api
```

The API listens on <http://localhost:4000>, and only accepts connections from your PC. In a container, or behind a load balancer, set `API_HOST=0.0.0.0`.

### In Docker

To run it in a container instead, with live reload and WebStorm's debugger, stop `npm run start:api`, since both use port 4000, then:

```bash
docker compose -f infra/local/compose.yaml --profile platform up -d --build api api-keycloak-loopback
```

```bash
docker compose -f infra/local/compose.yaml --profile platform watch --no-up api
```

Attach WebStorm with the shared **API in Docker** configuration, on port 9229. [Task 1's guide](../../docs/tasks/task-01-api-in-docker.md) explains each step, and [decision 0001](../../docs/decisions/0001-run-the-api-in-docker.md) why it works this way.

## Sign in

The API uses the `dreamdevops` realm in the local Keycloak. Open <http://localhost:4000/api/v1/auth/login> and sign in as a sample user, or use **Register** to create a user. You land on the [dashboard](../dashboard/README.md), so start it too. Without it, open `/api/v1/auth/me` to see who you are.

| Username | Role |
|---|---|
| `demo-platform-admin` | Platform Admin, who manages companies |
| `demo-company-admin` | Company Admin of Demo Company |
| `demo-tech-lead` | Tech Lead of Demo Company |
| `demo-developer` | Developer in Demo Company |
| `demo-operator` | Operator in Demo Company |
| `demo-viewer` | Viewer in Demo Company |
| `dev-platform-admin` | Platform Admin, used by the automated tests |

Their password is `KEYCLOAK_DEV_USER_PASSWORD` in `infra/local/.env`. Platform admins, Company Admins and Tech Leads set up an authenticator app the first time they sign in. The local API creates Demo Company and adds its members when it starts, if they're missing.

`npm run start:api` sets `DEMO_DATA=true` for this. Demo Company is made through the usual company and invitation services, so its history, Git organization and teams are made as for any company. The demo users have fixed Keycloak IDs, set in `infra/local/ops/keycloak-init.sh` and `src/demo/demo-company.ts`. The API refuses to start in production with `DEMO_DATA` on. To see how people join a company, read the [Identity and Access guide](src/identity-access/README.md).

The realm only accepts logins from port 4000, so changing `API_PORT` also needs a change in `infra/local/keycloak/dreamdevops-realm.json`.

## Routes

All routes start with `/api/v1`.

| Route | Access | Purpose |
|---|---|---|
| `GET /auth/login` | Public | Starts login |
| `GET /auth/callback` | Public | Finishes login and creates the session |
| `GET /auth/me` | Signed in | Shows the signed-in user |
| `POST /auth/logout` | Signed in | Ends the session |
| Others | | See the [Identity and Access](src/identity-access/README.md), [Tenancy](src/tenancy/README.md), [Audit](src/audit/README.md), [Notifications](src/notifications/README.md), [Editions](src/editions/README.md), [Application Catalog](src/catalog/README.md), [Source Governance](src/source-governance/README.md), [Webhook gateway](src/webhooks/README.md), [Build and Artifacts](src/builds/README.md) and [Release Management](src/releases/README.md) guides |
| `GET /health/live` | Public | The process is running |
| `GET /health/ready` | Public | The process can reach its database |

## Rules for module code

Every route must declare who can call it, with one of these decorators. A route with none is denied to everyone.

```ts
@Public()                                  // Anyone
@Authenticated()                           // Any signed-in user
@RequirePermissions('releases:start')      // Signed-in users with every listed permission
```

Each request runs in the signed-in user's company, which comes only from the server-side session. The guards find who a request is from through Identity and access's published `Authenticator`, which keeps the sessions. Company data is reached through the context's store, whose PostgreSQL adapter uses `TenantDatabase` as the context's own database role, and row-level security limits it to that company. If a user with no company calls such a route, the answer is 403.

A controller only carries the request to its context's own use case, and the answer back: the use case, in `application/`, decides, and the store, in `infrastructure/`, holds the SQL. The [architecture guide](../../ARCHITECTURE.md#inside-a-context) says what each folder may do, and the architecture test checks it.

A route answers with a type from its context's `http.ts` in the [contracts](../../packages/contracts/README.md), never a bare `object`, so the dashboard and the API agree on every answer. Type its body as `Unchecked<Request>`, with the request's type from the same file: every field may be missing or wrong until the route's service checks it, and the names stay the ones the dashboard sends.

```ts
@Post('applications')
register(@Req() request: ApiRequest, @Body() body: Unchecked<RegisterApplication> | undefined): Promise<ApplicationView> {
  return this.#catalog.register(request.principal!, body ?? {});
}
```

## Security controls

- **Sessions:** the browser holds a random ID in an `HttpOnly`, `SameSite=Lax` cookie, which is `Secure` unless `SECURE_COOKIES=false`. The database stores only its hash, in Identity and access's schema, and its role can reach sessions only through functions that need that hash.
- **Database roles:** each context works as its own database role, with rights on its own schema only, so a query that strays into another context's tables is refused. See the [architecture guide](../../ARCHITECTURE.md#database-roles).
- **Session limits:** sessions end after 30 minutes idle or 8 hours in total. Login replaces any previous session, and logout also ends the Keycloak session.
- **Login:** the flow uses `state`, a nonce and PKCE, and redirects only to the configured dashboard address. In production, the API refuses to start without https for Keycloak, secure cookies and verified emails for invitations.
- **Cross-site requests:** state-changing requests from an unknown `Origin` are refused, and no CORS access is granted.
- **Rate limits:** 300 requests a minute per address, and 20 for login and invitation routes, and for agents registering or getting an access token. What agents call every heartbeat needs an access token, so it has only the general limit: many targets behind one address would otherwise use up the stricter one. Counts are held in memory, so each API instance counts separately.
- **Errors:** every error uses the `application/problem+json` format and hides internal details. A change the database's unique rules refuse, such as when two requests race to take one name, answers 409.
- **Headers and bodies:** Helmet sets the security headers, and request bodies are limited to 1 MB.

Behind a reverse proxy, set `TRUSTED_PROXIES` to the number of proxies, or every client appears to share one address for rate limits.

## Settings for servers

The API refuses to start when a setting is missing, out of range or unsafe. `NODE_ENV` must be `development`, `test` or `production`, so a misspelled production can't skip production's checks. In production, no password, key, token or connection string may be one of the local stack's `fake-dummy-` samples.

| Setting | Default | What it does |
|---|---|---|
| `API_HOST` | `127.0.0.1` | The address the API listens on |
| `API_DATABASE_POOL_SIZE` | `10` | The most database connections the API keeps open. A request that can't get one within 10 seconds fails, rather than waiting for ever. |
| `OUTBOX_RETENTION_DAYS` | `7` | How long delivered events stay in the outbox |
| `BUILD_WORK_DIR` | A temporary folder | Where image uploads wait while a build runs. Required in production, where it must be storage every API instance shares. |

## The image

The `runtime` target of the [Dockerfile](Dockerfile) is the image for servers. It isn't published yet. Build it from the repository root:

```bash
docker build -f apps/api/Dockerfile --target runtime -t dreamdevops-api .
```

The same image brings a database up to its version. Run this before starting a new version, with `OWNER_DATABASE_URL` set to a connection as `dreamdevops_owner`. The database and its roles must exist first, as [`init-platform-database.sql`](../../infra/local/postgres/init-platform-database.sql) makes them.

```bash
docker run --rm -e OWNER_DATABASE_URL dreamdevops-api node apps/api/dist/migrate.js
```

The API itself never needs the owner's password, so don't give it `OWNER_DATABASE_URL`.

## Background processing

The API also runs the outbox relay and the job queue, which deliver saved events to the modules that react to them: company provisioning, the audit log and chat notifications. Each uses its own database role. They start and stop with the API.

Which module gets which event is kept in the job queue's tables, so every API instance's relay reaches every module, wherever it subscribed. Recurring work, such as failing builds and rollouts that stopped, marking silent targets as lost, catching up on releases and cleaning the outbox, runs on schedules every instance shares, so each run happens once, wherever. An event a module can't read, because it lacks a field, goes straight to its queue's dead letter queue.

Each queue's worker takes up to 10 jobs at a time and keeps going while a backlog remains. Each job succeeds or fails on its own, so one failure never repeats the jobs beside it. Every failed try is logged, as a warning while it will be tried again, and as an error on the last try, so a background failure is never silent.

## Tests

| Command, from this folder | What it runs |
|---|---|
| `npm run test:unit` | The real application with in-memory fakes, with no Docker |
| `npm run test:integration` | Access rules and company provisioning against a throwaway PostgreSQL, plus login through a throwaway Keycloak and organizations in a throwaway Forgejo, using Docker Desktop |
| `npm test` | Both |
| `npm run test:scaffolds` | Every blueprint version, rendered, installed, tested, built and run as a container. Needs Docker and the internet, and tries a command again when the network fails. See [Blueprints](../../blueprints/README.md#publishing-a-version). |

Each context's tests are in its own folder, `test/<context>/`, beside the context's code in `src/<context>/`. Tests of the platform, such as the architecture test, are in `test/platform/`. What they share stays at the top: the fakes of each context's ports in `test/fakes/`, helpers in `test/support/`, and the test app and database in `test-app.ts` and `test-database.ts`.

Migrations are beside their context too, in `src/<context>/migrations/`, and the platform's in `src/database/migrations/`. They run in the order of their numbers across all the folders, so a new one takes the next number after the highest anywhere.
