# DreamDevOps

A self-hostable platform for managing the full lifecycle of a company's software applications, from planning through deployment and maintenance, from one dashboard.

> [!WARNING]
> **DreamDevOps is in early development and isn't ready for production.** It currently runs only on a developer's machine, using the local setup below, and every password in that setup is a public dummy value.

## Contents

- [Status](#status)
- [Prerequisites](#prerequisites)
- [Getting started](#getting-started)
- [Local services](#local-services)
- [Commands](#commands)
- [Configuration](#configuration)
- [Testing](#testing)
- [Backup and restore](#backup-and-restore)
- [Security](#security)
- [Troubleshooting](#troubleshooting)
- [Documentation](#documentation)
- [Contributing](#contributing)
- [License](#license)

## Status

| Capability | What works today |
|---|---|
| Sign-in | Login, registration and logout through Keycloak |
| Companies | Creating, renaming, suspending and reactivating companies. Each gets a private Git organization, set up in the background. |
| Users and roles | Invitations, five company roles and a Platform Admin role, with changes applied on the user's next request |
| Company data separation | Enforced in the database with row-level security |
| Audit | A history of every change per company that shows any tampering, and platform admins' own activity |
| Notifications | Emailed invitation links, and company rules that post chosen events to Slack or any webhook |
| Applications | A register of each company's applications, with their type, that can be edited, archived and restored |
| Repositories | Each application gets a private Forgejo repository from its type's blueprint, with Git Flow branches, branch and tag protection, and teams that follow company roles |
| Blueprints | Versioned starting points for RESTful services and web frontends in several languages and frameworks, 18 in all, each with tests, a Dockerfile and a pipeline |
| Webhooks | Signed Forgejo events, checked per repository and handled once |
| Builds | Feature, release candidate and final images, built in a platform-owned pipeline with tests, secret and vulnerability scans and an SBOM, then signed with Cosign. Each application has a version list. |
| Releases | Git Flow releases and hotfixes: the branch, RC tags and images, the checks on the pull request into main, the version tag, the final image and the merge back |
| Environments | Test and production environments, hosted on a Kubernetes cluster, whose agent connects with a one-time token and then proves itself with its own key, or on This machine, for trying things out. Each has its own variables and secrets, the secrets kept in OpenBao, and production is protected from slips. |
| Deployment agent | Runs in each target: sets up Flux, Argo Rollouts, Kyverno and the External Secrets Operator, lets in only images signed with the environment's key, and reports rollouts. It only calls out. |
| Deployments | Recreate, rolling and blue/green deployments through each environment's Git repository, or straight to This machine, with progress shown step by step, approval for production, promote, abort, rollback, Stop and Apply now |
| Monitoring | Metrics, logs and traces of each application in each environment, sent with OpenTelemetry through a gateway that labels them, kept in Prometheus, Loki and Jaeger |
| Alerts | Emails to chosen members when a metric stays past its threshold, and again when it's back |
| Editions | Every company on the free Community Edition, with a per-company setting and an extension point for the Commercial Edition |
| Dashboard | Screens for all of the above, in light and dark themes |

Companies can't be deleted.

## Prerequisites

| Tool | Version | Used for |
|---|---|---|
| [Node.js](https://nodejs.org) | 24 or later | The API, the dashboard and the tests |
| npm | Included with Node.js | Installing dependencies and running commands |
| [Docker Desktop](https://www.docker.com/products/docker-desktop), or Docker Engine with Compose | Current | The local services and integration tests |
| Google Chrome | Current | The browser test only |

The first run downloads the service images and dependencies, so it needs an internet connection.

## Getting started

Run these commands from the repository root. They work in Bash and PowerShell.

1. Clone the repository:

   ```bash
   git clone git@github.com:jarts301/DreamDevOps.git
   ```

   ```bash
   cd DreamDevOps
   ```

2. Create your local settings:

   ```bash
   cp infra/local/.env.example infra/local/.env
   ```

3. Start the local services. The command returns once they're ready, which takes a few minutes the first time:

   ```bash
   docker compose -f infra/local/compose.yaml run --rm start
   ```

4. Install the dependencies and create the database tables:

   ```bash
   npm install
   ```

   ```bash
   npm run db:migrate
   ```

5. Start the API, and keep it running:

   ```bash
   npm run start:api
   ```

6. In a second terminal, start the dashboard, and keep it running:

   ```bash
   npm run start:dashboard
   ```

7. Open <http://localhost:4200> and sign in with a demo account. The password for all of them is the value of `KEYCLOAK_DEV_USER_PASSWORD` in `infra/local/.env`.

   | Username | Role |
   |---|---|
   | `demo-platform-admin` | Platform Admin, who manages companies |
   | `demo-company-admin` | Company Admin of Demo Company |
   | `demo-tech-lead` | Tech Lead of Demo Company |
   | `demo-developer` | Developer in Demo Company |
   | `demo-operator` | Operator in Demo Company |
   | `demo-viewer` | Viewer in Demo Company |
   | `dev-platform-admin` | Platform Admin, used by the automated tests |

   Platform admins, Company Admins and Tech Leads set up an authenticator app the first time they sign in. The local API creates Demo Company and adds its members when it starts, if they're missing.

   Demo Company also gets a demo application for each blueprint, 18 in all, such as *Axum Rust API* or *React TypeScript Frontend*, each with its repository, and a shared **Test** environment on This machine to deploy them to. `demo-tech-lead` registers them, as a person would. The API adds any that are missing each time it starts, and leaves alone what exists, such as an application you archived. To skip them, set `DEMO_APPLICATIONS=false` in `infra/local/.env`. See [Demo applications](#demo-applications).

To try the main flow, follow the walkthrough in the [dashboard guide](apps/dashboard/README.md#run-it-locally). Invitation and alert emails don't leave your machine: open them in Mailpit at <http://localhost:8025>.

### Demo applications

| Type | Applications |
|---|---|
| RESTful Service | Fastify TypeScript API, Express TypeScript API, NestJS TypeScript API, Express JavaScript API, Fastify JavaScript API, FastAPI Python API, Flask Python API, Axum Rust API, Actix Web Rust API, cpp-httplib C++ API |
| Web Frontend | Angular TypeScript Frontend, React TypeScript Frontend, Vue TypeScript Frontend, Svelte TypeScript Frontend, React JavaScript Frontend, Vue JavaScript Frontend, Svelte JavaScript Frontend, PyScript Python Frontend |

Each is named after its framework, language and type, starts from the newest version of its blueprint, and says which in its description. A new blueprint gets its own application the next time the API starts. To try one end to end, as `demo-tech-lead`:

1. Open **Applications**, choose one, and build a release candidate from its repository.
2. Deploy the candidate to **Test**, which runs it on This machine.
3. Open **Monitoring** to see its metrics, logs and traces, and **Alerts** to watch one of them.

Their repositories' first pipeline runs all start together on the first start, so builds you start then wait their turn. A run that fails on downloading can be run again. See [the CI runners](infra/local/README.md#the-ci-runners).

## Local services

All of these accept connections only from your own machine.

| Service | Address |
|---|---|
| Dashboard | <http://localhost:4200> |
| API | <http://localhost:4000/api/v1> |
| Keycloak (login) | <http://localhost:8081> |
| Forgejo (Git) | <http://localhost:3000>, with SSH on port 2222 |
| Mailpit (caught emails) | <http://localhost:8025> |
| OpenTelemetry collector | `localhost:4318` |
| Prometheus (metrics) | <http://localhost:9090> |
| Jaeger (traces) | <http://localhost:16686> |
| Loki (logs) | `localhost:3100` |
| PostgreSQL | `localhost:5433` |

The services keep running, and restart with Docker, until you stop them:

```bash
docker compose -f infra/local/compose.yaml down
```

## Commands

Run these from the repository root.

| Command | What it does |
|---|---|
| `npm run start:api` | Builds and starts the API |
| `npm run start:dashboard` | Starts the dashboard with live reload |
| `npm run db:migrate` | Applies database migrations |
| `npm run build` | Builds every package and app |
| `npm run typecheck` | Checks types everywhere |
| `npm run lint` | Checks the code for mistakes, with oxlint |
| `npm test` | Runs the unit and integration tests |
| `npm run test:unit` | Runs only the tests that need no services |
| `npm run test:integration` | Runs only the tests against throwaway containers |
| `npm run test:coverage` | Runs the API's and shared kernel's unit tests with coverage, which must not drop below its thresholds |
| `npm run test:e2e` | Runs the browser test of the main flow |
| `npm run test:scaffolds` | Checks that every blueprint produces a project that builds and runs. Slow, and needs Docker and the internet. |
| `npm run blueprints:publish` | Publishes new blueprint versions. See [Blueprints](blueprints/README.md). |

## Configuration

Local settings live in `infra/local/.env`, which Git ignores. [`.env.example`](infra/local/.env.example) lists them all with working values.

When you pull changes, compare the two files and copy any new settings into your `.env`.

The tools keep the passwords they started with, so changing one in `.env` later means changing it inside that tool too. Otherwise, reset the local services with the command below, which **deletes all local data**:

```bash
docker compose -f infra/local/compose.yaml down -v
```

The API reads further settings at startup and refuses to start if a required one is missing or unsafe. The [API guide](apps/api/README.md) describes how it runs.

## Testing

| Level | Needs | Covers |
|---|---|---|
| Unit | Nothing | Domain rules, access checks, API behavior with in-memory fakes, and dashboard components |
| Integration | Docker | Real PostgreSQL and Keycloak in throwaway containers, including company data separation and login |
| Browser | Local services running, and Chrome | The main flow from starting a company to managing its team. It starts the API and dashboard itself if needed. |

Integration tests don't touch your local data. The browser test does: each run registers new users in your local Keycloak, and adds a company to your local database and Forgejo.

## Backup and restore

Back up the local data, which covers all databases and Forgejo's files:

```bash
docker compose -f infra/local/compose.yaml run --rm backup
```

Confirm the latest backup can be restored, without touching live data:

```bash
docker compose -f infra/local/compose.yaml run --rm restore-test
```

Restoring replaces live data, so it has its own steps in the [local services guide](infra/local/README.md#backup-and-restore).

## Security

- **Reporting a vulnerability:** don't open a public issue. Contact the repository owner privately.
- **Local credentials:** every password and secret in `.env.example` starts with `fake-dummy-` and is public. Never use these values on a server.
- **Secrets:** never commit real credentials. Git ignores `.env` files, except `.env.example`.
- **Production:** don't expose the local setup to a network. It runs Keycloak in development mode, has sample accounts and open registration, and uses plain HTTP.

The [API guide](apps/api/README.md#security-controls) lists the security controls in place.

## Troubleshooting

| Problem | What to do |
|---|---|
| Compose reports a required variable is missing | Copy `.env.example` to `.env`. If you already have one, copy the new settings into it. |
| A service won't start because a port is in use | Stop whatever uses that port, or change the port in `.env`. |
| The API fails to start | Read its error. It reports any missing or unsafe setting, and the local services must be running. |
| Keycloak rejects the redirect after changing `API_PORT` | The realm accepts logins only from port 4000, so keep that port, or also change `infra/local/keycloak/dreamdevops-realm.json`. |
| After login, the browser can't open `localhost:4200` | Start the dashboard. |
| The sample accounts don't accept the password | Your Keycloak may have older passwords. Reset the local services as described in [Configuration](#configuration), which deletes local data. |
| Integration tests fail on the first run with an image error | Docker couldn't download a test image. Run them again. |
| A build's Dockerfile rules passed, but its secret scan stays *Waiting* | No pipeline job has started: the runner is busy or stopped, or jobs can't reach the API. After 15 minutes the build fails, and the API's log says what to check. See [the CI runners](infra/local/README.md#the-ci-runners). |
| A build's tests failed | The build shows the end of the tests' output. Downloads are tried three times, so if it says a download failed three times, check the network and build again. |
| The browser test can't launch a browser | Install Google Chrome. |

## Documentation

| Guide | Covers |
|---|---|
| [Local services](infra/local/README.md) | Running, resetting and backing up the local services |
| [API](apps/api/README.md) | Routes, security controls and rules for adding routes |
| [Identity and access](apps/api/src/identity-access/README.md) | Roles, permissions, invitations and their rules |
| [Tenancy](apps/api/src/tenancy/README.md) | The company lifecycle, and how each company's resources are set up |
| [Audit](apps/api/src/audit/README.md) | The tamper-evident history of changes |
| [Notifications](apps/api/src/notifications/README.md) | Invitation emails, chat rules and webhook safety |
| [Application catalog](apps/api/src/catalog/README.md) | Application types, registering and archiving applications |
| [Blueprints](blueprints/README.md) | What each blueprint sets up, and how to publish a new version |
| [Source governance](apps/api/src/source-governance/README.md) | Repositories, Git Flow rules, teams and Git accounts |
| [Webhook gateway](apps/api/src/webhooks/README.md) | How Forgejo's events are checked and turned into domain events |
| [Build and artifacts](apps/api/src/builds/README.md) | The image pipeline, its checks, signing and the version list |
| [Release management](apps/api/src/releases/README.md) | Releases and hotfixes, step by step |
| [Environments and targets](apps/api/src/environments/README.md) | Environments, connecting targets, agent identity and health, variables and secrets |
| [Deployment agent](apps/agent/README.md) | What runs in each target, and how it's published |
| [Deployment orchestration](apps/api/src/deployments/README.md) | Deploying, strategies, approval, promote, abort and rollback |
| [Editions and entitlements](apps/api/src/editions/README.md) | Editions, the feature catalog, and how commercial features plug in |
| [Dashboard](apps/dashboard/README.md) | Running, structure and testing of the dashboard |
| [Architecture](ARCHITECTURE.md) | The bounded contexts, the rules and database roles that keep them apart, and what's left before one can be split off, in a possible order |
| [Contracts](packages/contracts/README.md) | What each context publishes: its events, the queries it answers, its HTTP API and the agent protocol, and how they may change |
| [Shared kernel](packages/shared-kernel/README.md) | Company context, domain events, the outbox and background jobs |

## Contributing

Before you open a pull request, check that these all pass. The [CI workflow](.github/workflows/ci.yml) runs all but the browser test on every pull request and every merge into `main`. A pull request that only changes documentation, which is Markdown outside `blueprints/`, skips the tests. When something in an image or in the agent's chart changes, CI also builds the images, tries them together and scans them.

```bash
npm run lint
```

```bash
npm run typecheck
```

```bash
npm test
```

```bash
npm run test:e2e
```

Give the pull request exactly one of these labels, which decides the next version. The **Release label** check fails without it.

| Label | Use it when |
|---|---|
| `release: breaking` | People running the platform must act, such as when a setting is removed or an upgrade needs manual steps. Say what to do under **Upgrading**, and raise the version, as below. |
| `release: feature` | It adds something and breaks nothing |
| `release: fix` | It fixes something |
| `release: none` | Nothing changes for people running the platform: docs, CI, tests or refactoring |

For a breaking change, raise the middle number of the version, such as from 0.2.0 to 0.3.0:

```bash
npm version 0.3.0 --no-git-tag-version
```

If you add a migration, say under **Rollback** whether the previous version can run on the changed database. A migration that is already in a release can't be edited or deleted: add a new one instead.

New behavior needs tests, and new routes must declare who can call them, as the [API guide](apps/api/README.md#rules-for-module-code) explains.

By contributing, you agree that your contribution is licensed under Apache 2.0.

## License

DreamDevOps is licensed under the [Apache License 2.0](LICENSE).
