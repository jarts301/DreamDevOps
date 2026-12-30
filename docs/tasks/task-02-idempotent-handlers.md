# Task 2: Prove delivery is at least once, and make every handler safe to repeat

This guide records every step of [task 2 of the development plan](../development-plan.md#task-2-prove-the-outbox-delivers-at-least-once-and-that-every-handler-is-idempotent), so you can repeat it by hand from a checkout of `main` before this change. [Decision 0002](../decisions/0002-idempotent-handlers-without-an-inbox.md) is the short record, with a table of every handler.

**What came out of it:** the relay wasn't where repeats come from, nine problems in five contexts showed up when events were repeated, and an inbox would not have fixed them. No migration was needed.

## Contents

- [Why this task needs an experienced professional](#why-this-task-needs-an-experienced-professional)
- [Before you start](#before-you-start)
- [Part 1: Analyze where repeats come from](#part-1-analyze-where-repeats-come-from)
- [Part 2: The crash test](#part-2-the-crash-test)
- [Part 3: The deliver-twice test](#part-3-the-deliver-twice-test)
- [Part 4: Decide](#part-4-decide)
- [Part 5: The fixes](#part-5-the-fixes)
- [Part 6: Look at it in WebStorm, Docker and the browser](#part-6-look-at-it-in-webstorm-docker-and-the-browser)
- [Part 7: Prove the test works, and run every check](#part-7-prove-the-test-works-and-run-every-check)
- [Results](#results)
- [Problems you may hit](#problems-you-may-hit)

## Why this task needs an experienced professional

"Make the handlers idempotent" sounds like adding `ON CONFLICT DO NOTHING` in a few places, or one table of handled events. Both can be done in an hour, both pass a simple test, and both leave most of the problems below in place.

### 1. Not believing the comment

**What it takes:** the relay's comment said that a crash between publishing and marking "sends it again, so delivery is at least once". The plan repeated it. It's true that the event is sent again, and false that a handler sees it, because the job queue refuses a job ID it already has.

**Why it takes years:** you learn to distrust a plausible comment after building on a few that were wrong. You also need to know that a guarantee belongs to a whole path, from the outbox to the handler's last write, and not to one class.

**How it fails without experience:** testing the crash the plan describes, seeing no duplicates, and reporting that all handlers are safe. The test is green and proves nothing about handlers.

### 2. Seeing the late repeat

**What it takes:** asking "what else has happened by the time it comes again?". A killed process's job waits 15 minutes. In that time someone can restore an application, deploy a newer version or invite a person back.

**Why it takes years:** most explanations of idempotency stop at "twice in a row gives the same result". Setting a repository to archived twice does give the same result, and is still wrong if it was restored in between. Knowing that order is a separate problem from repetition usually comes from an incident.

**How it fails without experience:** a test that calls each handler twice in a row. Here, that finds one of the nine problems in the record's table.

### 3. Finding work lost halfway

**What it takes:** reading a handler as a list of steps and asking, at each one, "if it stops here, does the repeat finish the rest?". A release candidate was saved in one transaction and its build asked for afterwards. The guard against repeats, "this commit has a candidate already", is what made the loss permanent.

**Why it takes years:** the code looks careful. It has a lock, a check and a comment. You need to have seen a guard against duplicates turn a short outage into missing work.

**How it fails without experience:** adding more guards. Each one makes duplicates rarer and lost work more likely. The person using the platform sees a release that waits for ever, with no error.

### 4. Turning down the obvious pattern

**What it takes:** the inbox is a well-known pattern, and the plan expected one. Checking it against each problem found shows that it fixes hardly any of them.

**Why it takes years:** it takes confidence to deliver less machinery than was asked for, and evidence to defend it. That judgment comes from having maintained patterns that were added because they were expected.

**How it fails without experience:** an `inbox` table, a write per event and consumer, a clean-up job and a migration, and the archived repository is still wrong.

### 5. Choosing between twice and never

**What it takes:** no handler can send an email and record it in one step, so each outside effect is either at most once or at least once. Someone has to choose, for each, which failure is better.

**Why it takes years:** it's a question about consequences: what a second pipeline run does to a build, what a missed alert does to an outage.

**How it fails without experience:** claiming "exactly once". The gap stays, undocumented, until someone asks why they got two emails.

### 6. Writing a test that can fail

**What it takes:** comparing everything a handler could have changed, rather than what you expect it to change, and failing for a handler that got no event. Then breaking a fix on purpose to see the test fail.

**How it fails without experience:** a test with one assertion per handler, written by the person who wrote the handler, which checks what they already thought of.

### Summary

| Part | What a less experienced person sees | When it shows |
|---|---|---|
| The wrong crash | A green test | When a deployment kills a busy process |
| Late repeats | A green test | As a newer deployment undone, 15 minutes after a crash |
| Work lost halfway | Nothing | As a release that waits for a build that nobody asked for |
| An inbox by default | "Solved" | At the next incident, with a table to maintain as well |
| Twice or never | Two emails, or none | During an outage |

## Before you start

- Docker is running. The tests start containers of their own, on free ports, and remove them. They don't touch the local stack, which can be running or not.
- `npm ci` has been run at the root of the repository.
- Commands are for PowerShell on Windows. On a Mac, the same ones work in the terminal, but this was only run on Windows.
- Start each command below in `apps/api`:

  ```powershell
  cd apps/api
  ```

## Part 1: Analyze where repeats come from

### 1.1 Read the path of an event

Read these in order. For each, ask what is saved at that point, and what a sudden stop leaves behind.

| File | What to see |
|---|---|
| `packages/shared-kernel/src/postgres/outbox-relay.ts` | `publishBatch` publishes up to 100 events, then marks them, in one transaction. pg-boss saves the jobs over connections of its own, so a rollback here doesn't undo them |
| `packages/shared-kernel/src/application/event-bus.ts` | `publish` sends each event with `{ id: event.eventId }` |
| `packages/shared-kernel/src/postgres/pg-boss-job-queue.ts` | `work` takes up to 10 jobs, runs them one after another, and returns all the results at the end |
| `packages/shared-kernel/src/application/job-ids.ts` | Jobs made by handlers, such as one email per recipient, get an ID from the event and the recipient |

So there are two windows. After publishing and before marking, the ID protects the handlers. After the handlers' work and before the results are returned, nothing does.

### 1.2 List the handlers

In WebStorm, open `event-bus.ts`, put the cursor on `subscribe` and press Alt+F7 (**Find Usages**), then do the same for `subscribeToAll`. Without WebStorm:

```powershell
git grep -n -A2 "bus.subscribe" -- "src/*/messaging/*.ts"
```

Two calls are in loops (`ACCESS_TRIGGERS` and `PROVISIONING_TRIGGERS`), so count what they subscribe to as well. There are 34 queues of events. For each, write down what it changes, what a second run does, and what a second run does **after something newer happened**. The filled-in table is in [decision 0002](../decisions/0002-idempotent-handlers-without-an-inbox.md#every-handler).

Reading alone gave nine suspects. Treat them as suspects until a test fails.

## Part 2: The crash test

Three new files:

| File | What it is |
|---|---|
| `apps/api/test/support/crash-worker.ts` | A process with the real relay, job queue, audit log and mailer. It stops for good at the point `CRASH_AT` names and says so on its output |
| `apps/api/test/platform/crash-replay.integration.test.ts` | Starts it, waits for that line, kills it with `SIGKILL`, starts another and counts what each handler gets |
| `packages/shared-kernel/test/expire-jobs.ts` | Makes pg-boss look for expired jobs now, rather than once a minute |

The worker stops where it matters by never finishing a promise:

```ts
const stopForGood = async (line: string): Promise<never> => {
  say(line);
  return new Promise<never>(() => {});
};
```

**Why a child process, and not the API's container.** The plan said to stop at a breakpoint and run `docker kill`. That works once, by hand. A child process is killed the same way, with no chance to clean up, at the same line every time, and in CI. It also needs nothing from the local stack.

**Why the test moves `started_on` back.** A job expires 15 minutes after it starts. The test changes the times in the throwaway database and asks pg-boss to look. That the real time works too was measured separately, once: see [Results](#results).

Run it:

```powershell
npx vitest run --project integration test/platform/crash-replay
```

It showed:

1. **Killed after publishing, before marking:** the second process publishes all 3 events again, and no handler gets one.
2. **Killed after the work, before completion:** all 3 jobs of the batch are still `active`, and all 3 run again. The audit log has 3 entries and a valid chain. Mailpit has the same email twice.
3. **A job forgotten:** pg-boss deletes a job 7 days after it's done. Published again after that, the event reaches the handler a second time.

A fourth case was measured with a script that isn't kept. `stop()` waits 10 seconds for running handlers. A handler that needed 15 was still running when `stop()` returned after 10.1 s. It finished 3.5 s after that, and its job ran again in the next process.

## Part 3: The deliver-twice test

Two new files:

| File | What it is |
|---|---|
| `apps/api/test/support/repeated-delivery.ts` | Takes the place of `BackgroundProcessing`. It runs the real relay and every real subscriber on the in-memory queue, one job at a time, and repeats each event |
| `apps/api/test/platform/deliver-twice.integration.test.ts` | Takes one company through everything that has a handler, then checks the repeats |

How a repeat is judged:

1. Run the handler, as usual.
2. Read every row of every context's tables, and everything the fakes of Forgejo, the registry, the mail server and chat hold.
3. Run the handler again with the same event.
4. Read everything again. Any difference is a failure, named by handler, event and field.

At the end, `replayAll` delivers every event once more, in the original order. That's the late repeat.

Choices in it that matter:

| Choice | Why, and what was turned down |
|---|---|
| Compare everything | A list of expected effects only finds what you thought of |
| Real database, in-memory queue | The SQL has to be real. pg-boss would refuse the second delivery by its ID, and run handlers side by side, so a difference couldn't be tied to one of them |
| No switch in the API | A "publish twice" setting would be production code only for tests |
| Leave out `updated_at` and `published_at` | A new time on an unchanged row isn't a change |
| One commit status per context | Forgejo shows the last one, so setting the same status again changes nothing |
| Every queue must get an event | Otherwise a new handler would pass by never running |
| The company goes back on things | Archive and restore, remove and invite again, delete a branch and make it again. A late repeat only shows if something newer happened |

The last `describe`, "a handler that stopped halfway", makes a call to another module or tool fail once, between two steps, and checks that the repeat finishes the job.

Run it **before fixing anything**, and keep the output:

```powershell
npx vitest run --project integration test/platform/deliver-twice
```

With the old code, 5 of its 6 tests fail. This is what it reported, shortened to one line per problem:

```
events.source-repositories.ApplicationRegistered  kernel.outbox: gained {"reason": "The Git service refused."...
events.source-archiving.ApplicationArchived       git.repositories: archived false became true
events.builds-cleanup.BranchDeleted               builds.builds: status succeeded became deleted
events.builds-cleanup.BranchDeleted               called registry.deleteTag again
events.pull-request-checks.BuildFailed            dreamdevops/tests > state success became failure
events.pull-request-checks.PullRequestUpdated     builds.builds: gained {"kind": "check", "status": "queued"...
events.releases.PullRequestMerged                 releases.releases: final_build_id b2ce... became 2a64...
events.deployment-restores.DeploymentFailed       git.environments: apps/billing-api/workload.yaml ...
events.alerts-recipients.MemberRemoved            alerts.alerts: recipient_ids > 0 ... became (nothing)

a release candidate that was tagged before it stopped:   buildId: null
the pull request back into develop, once published:      mergeBackPullRequest: null
```

Only the first of these shows when an event comes twice in a row. The others need newer events, or a stop halfway.

## Part 4: Decide

### 4.1 How to make handlers safe

| Option | For | Against |
|---|---|---|
| **Each handler checks the state it changes** (chosen) | Fixes late repeats and late first deliveries. No table, no clean-up | Someone has to think about each handler, so a test has to catch the one they miss |
| An inbox in `kernel`, keyed by consumer and event | One rule for all | Marks half-done work as done, can't cover Forgejo or email, and lets a late first delivery through. A write per event and consumer |
| An inbox in each context's schema | Survives the split into services | The same, and a migration per context |
| Keep events in order | No late repeats | One slow handler holds up all the others, and it changes how the queue works |

The deciding argument was the evidence: the inbox was checked against each failure in part 3, and the causes were order and lost steps rather than an unknown event ID.

### 4.2 Which check for which handler

| Kind of change | Check | Used for |
|---|---|---|
| A setting that mirrors a state | Read the state now, not the event | Archiving, alert recipients, check status |
| Something about what came before the event | Compare times | Branch images, failed checks, restores |
| Several steps | Find what exists, and finish the rest | Release candidates |
| One step sets off another handler | Do that step last | The final image |

Times come from two clocks: the event's from the API, and the row's from PostgreSQL. For branch images that's safe, because an image that's ready was asked for at least a build's length before the branch was deleted. For checks, a wrong clock costs one extra run.

### 4.3 At most once, or at least once

Emails and chat posts stay at least once, and a pipeline run at most once. The [record](../decisions/0002-idempotent-handlers-without-an-inbox.md#2-outside-effects-at-least-once-except-starting-a-pipeline) says why. Nothing had to change for this.

### 4.4 What not to fix

A company whose Git organization couldn't be made gets one more try from a repeat. The test allows exactly that one difference, by name, in `isAnotherTry`: it announces nothing twice, and can only put the company right.

## Part 5: The fixes

Fix one handler, run the deliver-twice test, and see its line go. All paths are under `apps/api`. None needs a migration.

### 5.1 Repository creation: leave a failure alone

`provision` skipped a repository that was `ready`, but tried a `failed` one again. Skipping it is safe: asking for the repository again sets it to `creating` first, and tries that aren't the last leave it `creating`.

### 5.2 Archiving: follow the application, not the event

It looks again after each change. If the application changed while Forgejo was being called, the handler that wrote last always sees it.

```diff
# src/source-governance/application/repositories.ts
@@ -123,4 +123,7 @@
    * Runs in the application's company. Throws to have the job tried again later.
    *
+   * A repository that was created, or whose creation failed for good, is left as it is, so an
+   * event that comes again doesn't report the failure twice. Asking for it again starts anew.
+   *
    * Git is called with no transaction open. A short one first claims the repository, so two
    * jobs never create it at once, and chooses its blueprint version once, so every try uses
@@ -134,5 +137,5 @@
     const claimed = await this.#store.transaction(async (session) => {
       let repository = await session.lock(applicationId);
-      if (repository?.status === 'ready') {
+      if (repository?.status === 'ready' || repository?.status === 'failed') {
         return null;
       }
@@ -287,11 +290,24 @@
   }
 
-  /** Makes the repository read-only while its application is archived. */
-  async syncArchived(applicationId: string, archived: boolean): Promise<void> {
+  /**
+   * Makes the repository read-only while its application is archived. It follows what the
+   * application is now rather than what an event said, since an old event can come after a
+   * newer one. It looks again after each change, in case the application changed meanwhile.
+   */
+  async syncArchived(applicationId: string): Promise<void> {
     const repository = await this.#store.transaction((session) => session.lock(applicationId));
     if (repository?.status !== 'ready') {
       return;
     }
-    await this.#host.setArchived({ organization: repository.organization, name: repository.name, applicationId }, archived);
+    const spec = { organization: repository.organization, name: repository.name, applicationId };
+    let applied: boolean | null = null;
+    for (;;) {
+      const archived = (await this.#catalog.get(applicationId)).status === 'archived';
+      if (archived === applied) {
+        return;
+      }
+      await this.#host.setArchived(spec, archived);
+      applied = archived;
+    }
   }
 
# src/source-governance/messaging/source-governance-subscriptions.ts
@@ -35,6 +35,6 @@
     await bus.subscribe(ApplicationRegistered, 'source-repositories', ({ payload }) => this.#repositories.provision(payload.applicationId), retries);
     await bus.subscribe(RepositoryRequested, 'source-repositories', ({ payload }) => this.#repositories.provision(payload.applicationId), retries);
-    await bus.subscribe(ApplicationArchived, 'source-archiving', ({ payload }) => this.#repositories.syncArchived(payload.applicationId, true), retries);
-    await bus.subscribe(ApplicationRestored, 'source-archiving', ({ payload }) => this.#repositories.syncArchived(payload.applicationId, false), retries);
+    await bus.subscribe(ApplicationArchived, 'source-archiving', ({ payload }) => this.#repositories.syncArchived(payload.applicationId), retries);
+    await bus.subscribe(ApplicationRestored, 'source-archiving', ({ payload }) => this.#repositories.syncArchived(payload.applicationId), retries);
     for (const trigger of ACCESS_TRIGGERS) {
       await bus.subscribe(trigger, 'source-access', () => this.#access.syncCompany(), retries);
```

### 5.3 Branch images, and pull request checks

- **Images:** only those asked for before the branch was deleted.
- **Asking for a check:** a failed check is run again when someone reopens the pull request, but not when the same event comes twice. The event's time tells them apart.
- **Reporting a check:** the commit's newest check counts, whichever event asked. So `reportCheck` no longer needs to be told how it went.

```diff
# src/builds/application/builds.ts
@@ -171,12 +171,18 @@
   /**
    * Checks the newest commit of a pull request with the platform's tests and secret scan,
-   * and reports the result as the status the branch rules require. A commit already
-   * checked isn't checked again.
+   * and reports the result as the status the branch rules require. A commit that passed isn't
+   * checked again. One that failed is, when the pull request asks again after that, but not
+   * when the same event comes twice: its check was asked for since the event happened.
    */
-  async requestCheck(applicationId: string, branch: string, commit: string): Promise<void> {
+  async requestCheck(applicationId: string, branch: string, commit: string, askedAt: Date): Promise<void> {
     const spec = await this.#repositories.locate(applicationId);
     if (spec === null) {
       return;
     }
+    const newest = await this.#store.transaction((session) => session.newestBuild(applicationId, checkTag(commit)));
+    if (newest?.status === 'succeeded' || (newest?.status === 'failed' && newest.createdAt >= askedAt)) {
+      await this.reportCheck({ kind: 'check', applicationId, commit });
+      return;
+    }
     await this.#source.setCommitStatus(spec, commit, {
       context: TESTS_CHECK,
@@ -184,5 +190,5 @@
       description: 'The platform is running the tests and the secret scan.',
     });
-    const id = await this.request({
+    await this.request({
       applicationId,
       kind: 'check',
@@ -194,27 +200,26 @@
       actorId: null,
     });
-    // A commit checked before keeps its result, which is reported again.
-    const build = await this.get(id);
-    if (build.status === 'succeeded' || build.status === 'failed') {
-      await this.reportCheck({ kind: 'check', applicationId, commit, reason: build.failureReason ?? undefined }, build.status === 'succeeded');
-    }
+    // It may have been running already, and have finished before the commit was marked as waiting.
+    await this.reportCheck({ kind: 'check', applicationId, commit });
   }
 
-  /** Reports a finished check on its commit. */
-  async reportCheck(
-    build: { readonly kind: string; readonly applicationId: string; readonly commit: string; readonly reason?: string | undefined },
-    succeeded: boolean,
-  ): Promise<void> {
+  /**
+   * Reports how a commit's newest check went, if it's finished. An older check of the same
+   * commit no longer counts, even if the event of its end comes later, or again.
+   */
+  async reportCheck(build: { readonly kind: string; readonly applicationId: string; readonly commit: string }): Promise<void> {
     if (build.kind !== 'check') {
       return;
     }
     const spec = await this.#repositories.locate(build.applicationId);
-    if (spec === null) {
+    const newest = await this.#store.transaction((session) => session.newestBuild(build.applicationId, checkTag(build.commit)));
+    if (spec === null || newest === null || (newest.status !== 'succeeded' && newest.status !== 'failed')) {
       return;
     }
+    const succeeded = newest.status === 'succeeded';
     await this.#source.setCommitStatus(spec, build.commit, {
       context: TESTS_CHECK,
       state: succeeded ? 'success' : 'failure',
-      description: succeeded ? 'The tests passed and no secrets were found.' : (build.reason ?? 'The check failed.'),
+      description: succeeded ? 'The tests passed and no secrets were found.' : (newest.failureReason ?? 'The check failed.'),
     });
   }
@@ -671,8 +676,11 @@
   }
 
-  /** Deletes a deleted branch's feature images, which nothing should deploy any more. */
-  async removeFeatureImages(applicationId: string, branch: string): Promise<void> {
+  /**
+   * Deletes a deleted branch's feature images, which nothing should deploy any more. Images
+   * asked for since then are of a branch made again with the same name, so they stay.
+   */
+  async removeFeatureImages(applicationId: string, branch: string, deletedAt: Date): Promise<void> {
     const spec = await this.#repositories.locate(applicationId);
-    const builds = await this.#store.transaction((session) => session.featureImages(applicationId, branch));
+    const builds = await this.#store.transaction((session) => session.featureImages(applicationId, branch, deletedAt));
     if (spec === null || builds.length === 0) {
       return;
# src/builds/application/ports.ts
@@ -80,4 +80,6 @@
   /** The build of an image tag that's queued, running or succeeded, which a new request reuses. */
   reusableBuild(applicationId: string, tag: string): Promise<string | null>;
+  /** The newest build of an image tag, however it went, or null. */
+  newestBuild(applicationId: string, tag: string): Promise<StoredBuild | null>;
   add(build: NewBuild): Promise<void>;
   /** One build, locked until the transaction ends when asked. */
@@ -88,6 +90,6 @@
   versions(applicationId: string, limit: number): Promise<StoredBuild[]>;
   many(ids: readonly string[]): Promise<StoredBuild[]>;
-  /** An application's succeeded feature images from a branch. */
-  featureImages(applicationId: string, branch: string): Promise<StoredBuild[]>;
+  /** An application's succeeded feature images from a branch, of builds asked for before a time. */
+  featureImages(applicationId: string, branch: string, askedBefore: Date): Promise<StoredBuild[]>;
   /** Adds reports to a build's, replacing those of the same kind. */
   addReports(id: string, reports: Readonly<Partial<Record<keyof Reports, unknown>>>): Promise<void>;
# src/builds/infrastructure/postgres-builds-store.ts
@@ -46,4 +46,12 @@
   }
 
+  async newestBuild(applicationId: string, tag: string): Promise<StoredBuild | null> {
+    const { rows } = await this.tx.query<BuildRow>(
+      'SELECT * FROM builds.builds WHERE application_id = $1 AND image_tag = $2 ORDER BY created_at DESC LIMIT 1',
+      [applicationId, tag],
+    );
+    return rows[0] === undefined ? null : toBuild(rows[0]);
+  }
+
   async add(build: NewBuild): Promise<void> {
     await this.tx.query(
@@ -95,8 +103,9 @@
   }
 
-  async featureImages(applicationId: string, branch: string): Promise<StoredBuild[]> {
+  async featureImages(applicationId: string, branch: string, askedBefore: Date): Promise<StoredBuild[]> {
     const { rows } = await this.tx.query<BuildRow>(
-      "SELECT * FROM builds.builds WHERE application_id = $1 AND kind = 'feature' AND branch = $2 AND status = 'succeeded'",
-      [applicationId, branch],
+      `SELECT * FROM builds.builds
+       WHERE application_id = $1 AND kind = 'feature' AND branch = $2 AND status = 'succeeded' AND created_at < $3`,
+      [applicationId, branch, askedBefore],
     );
     return rows.map(toBuild);
# src/builds/messaging/builds-subscriptions.ts
@@ -44,7 +44,7 @@
       BranchDeleted,
       'builds-cleanup',
-      async ({ payload }) => {
+      async ({ payload, occurredAt }) => {
         if (payload.branch.startsWith('feature/')) {
-          await this.#builds.removeFeatureImages(payload.applicationId, payload.branch);
+          await this.#builds.removeFeatureImages(payload.applicationId, payload.branch, new Date(occurredAt));
         }
       },
@@ -54,23 +54,9 @@
       PullRequestUpdated,
       'pull-request-checks',
-      ({ payload }) => this.#builds.requestCheck(payload.applicationId, payload.head, payload.headCommit),
-      retries,
-    );
-    await bus.subscribe(
-      BuildSucceeded,
-      'pull-request-checks',
-      ({ payload }) => this.#builds.reportCheck({ kind: payload.kind, applicationId: payload.applicationId, commit: payload.commit }, true),
-      retries,
-    );
-    await bus.subscribe(
-      BuildFailed,
-      'pull-request-checks',
-      ({ payload }) =>
-        this.#builds.reportCheck(
-          { kind: payload.kind, applicationId: payload.applicationId, commit: payload.commit, reason: payload.reason ?? undefined },
-          false,
-        ),
+      ({ payload, occurredAt }) => this.#builds.requestCheck(payload.applicationId, payload.head, payload.headCommit, new Date(occurredAt)),
       retries,
     );
+    await bus.subscribe(BuildSucceeded, 'pull-request-checks', ({ payload }) => this.#builds.reportCheck(payload), retries);
+    await bus.subscribe(BuildFailed, 'pull-request-checks', ({ payload }) => this.#builds.reportCheck(payload), retries);
     await queue.createQueue(EXPIRE_QUEUE, { retryLimit: 0, exclusive: true, expireInSeconds: 600 });
     await queue.work(EXPIRE_QUEUE, () => this.#builds.expireStale());
# test/fakes/builds.ts
@@ -154,4 +154,8 @@
   }
 
+  async newestBuild(applicationId: string, tag: string): Promise<StoredBuild | null> {
+    return [...this.#store.builds.values()].filter((build) => build.applicationId === applicationId && build.tag === tag).at(-1) ?? null;
+  }
+
   async add(build: NewBuild): Promise<void> {
     this.#store.addQueued(build, currentCompanyId());
@@ -174,7 +178,7 @@
   }
 
-  async featureImages(applicationId: string, branch: string): Promise<StoredBuild[]> {
+  async featureImages(applicationId: string, branch: string, askedBefore: Date): Promise<StoredBuild[]> {
     return [...this.#store.builds.values()].filter(
-      (build) => build.applicationId === applicationId && build.kind === 'feature' && build.branch === branch && build.status === 'succeeded',
+      (build) => build.applicationId === applicationId && build.kind === 'feature' && build.branch === branch && build.status === 'succeeded' && build.createdAt < askedBefore,
     );
   }
```

### 5.4 Releases: finish what was started

- **Candidate:** a candidate that has no build yet goes on from there. Asking twice for a build is already safe, since `request` reuses one that's waiting, running or done.
- **Status:** "building" is reported after the build is known, and only while it runs. Otherwise a late repeat would turn a finished image back to "building" and block the pull request.
- **Merge back:** opened before the final image is asked for. The image's build publishes the release, and nothing more is done for a published release. With the image last, publishing can't overtake the pull request. The cost is that the image waits if Forgejo can't open pull requests, but Forgejo has to work for the tag and the build too.
- **Final image:** asked for once. After a failure, **Build it again** in the dashboard does that.

```diff
# src/releases/application/ports.ts
@@ -63,5 +63,6 @@
   setMergeBackPullRequest(id: string, number: number | null): Promise<void>;
   setFinalBuild(id: string, buildId: string): Promise<void>;
-  hasCandidate(releaseId: string, commit: string): Promise<boolean>;
+  /** The release's candidate of a commit, or null. */
+  candidateOf(releaseId: string, commit: string): Promise<StoredCandidate | null>;
   /** Adds the release's next candidate, which becomes its newest. */
   addCandidate(candidate: { readonly releaseId: string; readonly number: number; readonly commit: string; readonly tag: string }): Promise<void>;
# src/releases/application/releases.ts
@@ -164,5 +164,9 @@
   }
 
-  /** The merge into main tags the version, builds the final image and opens the merge back. */
+  /**
+   * The merge into main tags the version, opens the merge back and builds the final image. Safe
+   * to repeat: the image comes last, since its build publishes the release, and nothing is left
+   * to do for a published one. An image that failed isn't built again here, but when asked for.
+   */
   async onPullRequestMerged(payload: {
     applicationId: string;
@@ -201,5 +205,4 @@
     }
     await this.#source.createTag(spec, `v${release.version}`, release.mergeCommit!);
-    await this.#buildFinal(release);
     const pullRequest = await this.#source.openPullRequest(spec, {
       head: 'main',
@@ -209,4 +212,7 @@
     });
     await this.#store.transaction((session) => session.setMergeBackPullRequest(release.id, pullRequest));
+    if (release.finalBuildId === null) {
+      await this.#buildFinal(release);
+    }
   }
 
@@ -335,14 +341,18 @@
   }
 
-  /** Tags a new commit on the release branch as the next candidate, and builds it. */
+  /**
+   * Tags a new commit on the release branch as the next candidate, and builds it. Safe to
+   * repeat: a candidate that was tagged before this stopped, but has no build, still gets one.
+   */
   async #candidate(releaseId: string, commit: string, actorId: string | null): Promise<void> {
     const spec = await this.#spec((await this.#store.transaction((session) => session.find(releaseId)))!.applicationId);
-    const created = await this.#store.transaction(async (session) => {
+    const candidate = await this.#store.transaction(async (session) => {
       const release = await session.find(releaseId, { lock: true });
-      if (release === null || release.status !== 'open' || release.lastCandidateCommit === commit) {
+      if (release === null || release.status !== 'open') {
         return null;
       }
-      if (await session.hasCandidate(releaseId, commit)) {
-        return null;
+      const known = await session.candidateOf(releaseId, commit);
+      if (known !== null) {
+        return known.buildId === null ? { release, number: known.number, tag: known.tag } : null;
       }
       const number = release.candidates + 1;
@@ -360,17 +370,12 @@
       return { release, number, tag };
     });
-    if (created === null) {
+    if (candidate === null) {
       return;
     }
-    await this.#source.setCommitStatus(spec, commit, {
-      context: RC_IMAGE_CHECK,
-      state: 'pending',
-      description: `Building the ${created.tag} image.`,
-    });
-    const imageTag = `${created.release.version}-rc.${created.number}`;
+    const imageTag = `${candidate.release.version}-rc.${candidate.number}`;
     const buildId = await this.#builds.request({
-      applicationId: created.release.applicationId,
+      applicationId: candidate.release.applicationId,
       kind: 'rc',
-      branch: created.release.branch,
+      branch: candidate.release.branch,
       commit,
       tag: imageTag,
@@ -379,5 +384,14 @@
       actorId,
     });
-    await this.#store.transaction((session) => session.setCandidateBuild(releaseId, created.number, buildId));
+    await this.#store.transaction((session) => session.setCandidateBuild(releaseId, candidate.number, buildId));
+    // When this stopped after it asked for the build, that may have finished and been reported since.
+    const status = (await this.#builds.statuses([buildId])).get(buildId);
+    if (status === 'queued' || status === 'running') {
+      await this.#source.setCommitStatus(spec, commit, {
+        context: RC_IMAGE_CHECK,
+        state: 'pending',
+        description: `Building the ${candidate.tag} image.`,
+      });
+    }
   }
 
# src/releases/infrastructure/postgres-releases-store.ts
@@ -22,4 +22,12 @@
 }
 
+interface CandidateRow {
+  release_id: string;
+  number: number;
+  commit_sha: string;
+  tag: string;
+  build_id: string | null;
+}
+
 /** Each company's releases and their candidates, in the releases schema. */
 export function postgresReleasesStore(database: TenantDatabase): ReleasesStore {
@@ -36,5 +44,5 @@
 
   async candidatesOf(applicationId: string): Promise<StoredCandidate[]> {
-    const { rows } = await this.tx.query<{ release_id: string; number: number; commit_sha: string; tag: string; build_id: string | null }>(
+    const { rows } = await this.tx.query<CandidateRow>(
       `SELECT c.* FROM releases.candidates c
        JOIN releases.releases r ON r.id = c.release_id
@@ -43,5 +51,5 @@
       [applicationId],
     );
-    return rows.map((row) => ({ releaseId: row.release_id, number: row.number, commit: row.commit_sha, tag: row.tag, buildId: row.build_id }));
+    return rows.map(toCandidate);
   }
 
@@ -124,7 +132,7 @@
   }
 
-  async hasCandidate(releaseId: string, commit: string): Promise<boolean> {
-    const { rows } = await this.tx.query('SELECT 1 FROM releases.candidates WHERE release_id = $1 AND commit_sha = $2', [releaseId, commit]);
-    return rows.length > 0;
+  async candidateOf(releaseId: string, commit: string): Promise<StoredCandidate | null> {
+    const { rows } = await this.tx.query<CandidateRow>('SELECT * FROM releases.candidates WHERE release_id = $1 AND commit_sha = $2', [releaseId, commit]);
+    return rows[0] === undefined ? null : toCandidate(rows[0]);
   }
 
@@ -149,4 +157,8 @@
 }
 
+function toCandidate(row: CandidateRow): StoredCandidate {
+  return { releaseId: row.release_id, number: row.number, commit: row.commit_sha, tag: row.tag, buildId: row.build_id };
+}
+
 function toRelease(row: ReleaseRow): StoredRelease {
   return {
```

### 5.5 Restoring a deployment: not over a newer one

A deployment that waits for approval, or was refused, hasn't touched Git, so it doesn't count as newer.

The `id <> $4` isn't decoration. PostgreSQL keeps times to the microsecond, and a JavaScript `Date` to the millisecond, so a deployment can look newer than itself. Without it, two of the deployment tests fail, because nothing is restored.

```diff
# src/deployments/application/deployments.ts
@@ -449,5 +449,9 @@
   }
 
-  /** After a failed or aborted rollout, Git goes back to the last version that ran well, so Flux keeps it. */
+  /**
+   * After a failed or aborted rollout, Git goes back to the last version that ran well, so Flux
+   * keeps it. Once the application has been deployed there again, Git is that deployment's: an
+   * old event that comes again must not put an older version back over it.
+   */
   async restorePrevious(idValue: string): Promise<void> {
     const deployment = await this.#find(parseId(idValue, 'deployment'));
@@ -457,5 +461,11 @@
       return;
     }
-    const previousRow = await this.#store.transaction((session) => session.previousSuccess(deployment, { otherVersion: false }));
+    const { replaced, previousRow } = await this.#store.transaction(async (session) => ({
+      replaced: await session.hasNewer(deployment),
+      previousRow: await session.previousSuccess(deployment, { otherVersion: false }),
+    }));
+    if (replaced) {
+      return;
+    }
     const repository = await this.#gitOps.repositoryOf(deployment.environmentId);
     if (previousRow === null) {
# src/deployments/application/ports.ts
@@ -145,4 +145,6 @@
   /** What ran well before a deployment, of another version only when asked. */
   previousSuccess(deployment: StoredDeployment, options: { readonly otherVersion: boolean }): Promise<StoredDeployment | null>;
+  /** Whether the application was deployed there again since. A deployment that waits for approval, or was refused it, doesn't count. */
+  hasNewer(deployment: StoredDeployment): Promise<boolean>;
   /** The applications the deployments with these IDs are of. */
   applicationsOf(deploymentIds: readonly string[]): Promise<string[]>;
# src/deployments/infrastructure/postgres-deployments-store.ts
@@ -85,4 +85,15 @@
   }
 
+  async hasNewer(deployment: StoredDeployment): Promise<boolean> {
+    const { rows } = await this.tx.query(
+      `SELECT 1 FROM deployments.deployments
+       WHERE environment_id = $1 AND application_id = $2 AND created_at > $3 AND id <> $4
+         AND status NOT IN ('awaiting-approval', 'rejected') LIMIT 1`,
+      // PostgreSQL keeps microseconds and a Date only milliseconds, so a deployment can look newer than itself.
+      [deployment.environmentId, deployment.applicationId, deployment.createdAt, deployment.id],
+    );
+    return rows.length > 0;
+  }
+
   async applicationsOf(deploymentIds: readonly string[]): Promise<string[]> {
     const { rows } = await this.tx.query<{ application_id: string }>(
```

### 5.6 Alert recipients: not someone who is back

```diff
# src/alerts/application/alert-rules.ts
@@ -89,8 +89,12 @@
   /**
    * Takes someone who left the company off every alert, so they aren't emailed again, even
-   * if they rejoin. Emails are only ever sent to current members anyway, so this only
-   * tidies up what alerts show.
+   * if they rejoin later. Emails are only ever sent to current members anyway, so this only
+   * tidies up what alerts show. Someone who is a member again by now is left as they are: the
+   * event may be an old one that came again, after they were put back on alerts.
    */
   async forgetMember(userId: string): Promise<void> {
+    if ((await this.#members.find([userId])).length > 0) {
+      return;
+    }
     await this.#store.transaction((session) => session.forgetMember(userId));
   }
```

### 5.7 Texts that said otherwise

- The comments of `OutboxRelay` and `PgBossJobQueue.work` now say which crash repeats what.
- `packages/shared-kernel/README.md` has three rules for handlers: duplicates, late repeats and work in steps.
- `ARCHITECTURE.md` names the test, and has the right path for `architecture.test.ts`.
- A comment in `test/builds/cicd.integration.test.ts` described the old order of status and build.

## Part 6: Look at it in WebStorm, Docker and the browser

**The WebStorm steps in this guide weren't tried**, since they were written without access to it. The Docker and browser steps were.

### 6.1 Stop between a delivery and its repeat (WebStorm, not tried)

1. Open `test/support/repeated-delivery.ts` and click the gutter in `#repeat`, on `const before = await this.#snapshot();`.
2. Right-click the red dot and enter a **Condition**, so it stops for one event only:

   ```js
   job.data.eventType === 'DeploymentFailed'
   ```

3. Open `test/platform/deliver-twice.integration.test.ts`, click the green arrow beside `describe('every handler of an event'` and choose **Debug**. If WebStorm finds no tests, edit the run configuration and add `--project integration` to **Vitest options**.
4. When it stops, step over (F8) and look at `before` under **Threads & Variables**. Resume with F9. It stops a second time during `replayAll`.

The setup has 5 minutes, and the time you spend paused counts. For a longer look, raise the `300_000` in `beforeAll` while you work.

### 6.2 The database while it's stopped

1. Find the throwaway database's port. It's the container without `dreamdevops-local` in its name:

   ```powershell
   docker ps --filter ancestor=postgres:17.11-alpine --format "{{.Names}} {{.Ports}}"
   ```

2. In WebStorm (not tried): **Database** tool window > **+** > **Data Source** > **PostgreSQL**. Host `localhost`, that port, user `test`, password `test`, database `dreamdevops`.
3. In the crash test, this shows which jobs ran twice. `retry_count` is 1 for a job that was given out again:

   ```sql
   SELECT name, state, retry_count FROM pgboss.job WHERE name LIKE 'events.%' ORDER BY name;
   SELECT sequence, event_type, event_id FROM audit.entries ORDER BY sequence;
   SELECT name, expire_seconds, deletion_seconds FROM pgboss.queue WHERE name = 'events.audit.all';
   ```

   Without WebStorm, run the same with `docker exec <name> psql -U test -d dreamdevops -c "..."`. It showed six jobs with `retry_count` 1, three audit entries, and 900 and 604800 seconds.

### 6.3 The second email in the browser

1. In `crash-replay.integration.test.ts`, add this after `const subjects = await emails();`, and change that test's end from `});` to `}, 200_000);`:

   ```ts
   await new Promise((resolve) => setTimeout(resolve, 100_000));
   ```

2. Run only that test:

   ```powershell
   npx vitest run --project integration test/platform/crash-replay -t "runs the whole batch"
   ```

3. After about 20 seconds, find the port that leads to `8025` in the container without `dreamdevops-local` in its name:

   ```powershell
   docker ps --filter ancestor=axllent/mailpit:v1.33.0 --format "{{.Names}} {{.Ports}}"
   ```

4. Open `http://localhost:<port>`. There are four emails for three alerts. Two have the same subject and the same event ID in their text: one event, handled twice.
5. Undo the change with **Git > Rollback**, or `git checkout -- <file>` if you've committed the test.

## Part 7: Prove the test works, and run every check

### 7.1 Break one fix

In `src/deployments/application/deployments.ts`, delete these lines from `restorePrevious`:

```ts
if (replaced) {
  return;
}
```

Run the deliver-twice test. One of its 6 tests fails, and names the handler:

```
× does not undo what happened since when an old event comes again
  events.deployment-restores.DeploymentFailed (DeploymentFailed) git.environments: apps/billing-api/workload.yaml ...
```

Put the lines back.

### 7.2 Run everything

From the root of the repository:

```powershell
npm run lint
```

```powershell
npm run typecheck
```

```powershell
npm run test:coverage
```

```powershell
npm run test:integration
```

## Results

Measured on Windows 11, with Node 24.19.0 and Docker Engine 29.10.2.

| Check from the plan | Result |
|---|---|
| The deliver-twice test passes, and fails when a fix is reverted | Passed: 6 tests in about 35 s. 34 queues, 92 events, and 258 deliveries, each repeated at once and again at the end. Reverting the deployment fix failed it |
| After each kill, the audit chain is valid and Mailpit shows what happened to emails | Passed, with real processes killed: 3 tests in 14 s |
| The record lists every handler | [Decision 0002](../decisions/0002-idempotent-handlers-without-an-inbox.md#every-handler) |
| `npm run test:integration` passes | Passed: 299 tests in the API and 40 in the shared kernel. The API's took 109 s |
| Lint, types and unit tests | Passed. 546 unit tests, with 10 skipped |

| Measured | Result |
|---|---|
| A killed process's job is handled again, with nothing sped up | 966 s after the kill: 15 minutes to expire, up to a minute until pg-boss looks, and this queue's retry delay of 5 s |
| `stop()` with a handler that needs longer | Returns after 10.1 s, and the job runs again |

**Not run:** `docker kill` on the API's container in the local stack. The stack was in use, and the crash test does the same to a process with the same relay, queue and handlers. The WebStorm steps weren't run either.

## Problems you may hit

| Symptom | Cause | Fix |
|---|---|---|
| The crash test's second case would take 15 minutes | Jobs expire 15 minutes after they start, and pg-boss looks once a minute | Move `started_on` back and call `expireJobsNow`, as the test does. Waiting only for the once-a-minute look made it take 105 s instead of 14 |
| `console.log` from a passing test doesn't show | Vitest hides it in this setup | Write to a file while you measure |
| A handler's test fails with `401` on a pipeline report | The build has no running pipeline, often since an earlier step never asked for it | Look at the first failure. The rest follow from it |
| The scenario stops with `409` when it asks for the repository again | The old code's repeat had created it already | That's the first problem showing. The scenario now makes the Git service refuse twice, so the test can go on and report it |
| The test reports a queue that got no event | A handler was added, and the scenario doesn't reach it | Add a step to `runEverything`, and one that goes back on it if that's possible |
| A difference in a field that doesn't matter | Everything is compared | Ask first whether it does. If not, allow that one difference by name, as `isAnotherTry` does |

## What Task 3 needs from this

[Task 3](../development-plan.md#task-3-move-the-platform-helpers-into-packages) moves the platform's helpers into packages. The deliver-twice test is its safety net: it builds the whole API and runs every handler. It replaces `BACKGROUND_PROCESSING` from `src/background/`, so if that moves, only the test's imports should change. If anything else in it has to, the move changed behavior.
