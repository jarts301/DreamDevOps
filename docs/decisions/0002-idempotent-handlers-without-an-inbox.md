# 0002: Make handlers idempotent by what they check, without an inbox

- **Status:** accepted
- **Date:** 2026-12-29
- **Task:** [Development plan, task 2](../development-plan.md#task-2-prove-the-outbox-delivers-at-least-once-and-that-every-handler-is-idempotent)

## Context

`ARCHITECTURE.md` said that delivery is at least once and that every handler is idempotent. The first half was believed for the wrong reason, and the second half wasn't true.

**Where repeats come from.** Killing real processes showed this:

| What happens | Does a handler run twice? |
|---|---|
| The relay is killed after it publishes and before it marks the events | No. The events are sent again, but each job's ID is its event's ID, and pg-boss refuses an ID it still has |
| A process is killed after its handlers' work and before pg-boss knows | Yes, once the job expires, 15 minutes after it started by default. Every job of the batch runs again, up to 10, those already done included |
| A stop takes longer than 10 seconds | Yes, and the first handler may still be running when the second starts |
| A handler throws after part of its work | Yes, on the next try |
| An event is published again after its job was deleted, a week after it was done | Yes |

So a repeat is often late: newer events have been handled by the time it comes. Being safe to run twice in a row isn't enough.

**What was wrong.** A test that delivers every event twice, and then all of them again in their original order, found these. Each failed before it was fixed:

| Handler | What a repeat did |
|---|---|
| Source governance, repository creation | After a creation that failed for good, tried again and announced the failure a second time |
| Source governance, archiving | An old `ApplicationArchived` made a restored application's repository read-only |
| Builds, branch clean-up | An old `BranchDeleted` deleted the images of a branch made again with the same name |
| Builds, pull request checks | Ran a failed check again, and an old `BuildFailed` turned a passed commit's status back to failed |
| Releases, merged pull request | Built a failed final image again |
| Releases, new candidate | If it stopped after tagging, the repeat took the tag as proof that all was done, so the candidate was never built |
| Releases, merge back | If it stopped after asking for the final image, and that was published before the repeat, the pull request back into develop was never opened |
| Deployments, restoring | An old `DeploymentFailed` put an older version back in Git over a newer deployment |
| Alerts, recipients | An old `MemberRemoved` took someone who had rejoined off their alerts again |

## Decisions

### 1. Each handler checks the state it changes, and there's no inbox

A handler is made safe in one of these ways, whichever fits what it changes:

- **Follow what is true now**, rather than what the event said. Archiving reads the application's status from the catalog.
- **Compare times**, when an event is about things made before it. Branch clean-up only deletes images asked for before the branch was deleted.
- **Only move forward** from the expected status, in the same transaction as the change. A build starts only from `queued`.
- **A fixed ID** for each job it sends, made from the event's ID and the recipient.

Turned down: an inbox, a table of handled events by consumer and event ID. It wouldn't have fixed what was found:

- **Work lost halfway.** Written with the handler's first step, it would mark the event as handled and make the lost work permanent. Written with its last, it lets the handler run again after a crash, which is the case that breaks.
- **Calls to other tools.** Forgejo, the registry and the mail server aren't in the transaction, so an inbox row can't be written together with them.
- **Late events.** A first delivery that is late, after retries, does the same harm as a late repeat, and an inbox lets it through.

It would also cost a write for every event and consumer, and a clean-up. What it would add, refusing an ID seen before, pg-boss's job IDs already do for a week.

### 2. Outside effects: at least once, except starting a pipeline

Emails and chat posts are sent first and recorded after, so a crash in between sends them again. A second alert email is a nuisance, and a lost one can hide an outage.

Starting a pipeline is recorded first, so it happens at most once. Two runs of one build would both report on it. A run lost to a crash is noticed instead: the build fails after 15 minutes without a word from its jobs, with a reason people can read.

Turned down: recording emails as sent before sending them. A crash in between would lose the email with nothing to show for it.

Invitation emails aren't sent by a handler. They're sent while the request runs, at most once, and the answer says whether it worked.

### 3. Tests that would catch the next one

- `apps/api/test/platform/crash-replay.integration.test.ts` kills a real process, and shows where repeats come from.
- `apps/api/test/platform/deliver-twice.integration.test.ts` runs every handler, repeats each event at once and again at the end, and compares the whole database and the other tools' fakes before and after. It also fails for a handler that got no event, so a new one can't be left out.

Turned down: a switch in the API that publishes every event twice. It would have been code in production only for tests, and job IDs would have refused every second one.

## Every handler

"Outside" is what it changes in other tools, and how often that can happen for one event. Reads are left out.

| Context | Events | What it changes | What makes a repeat safe | Outside |
|---|---|---|---|---|
| Alerts | `AlertTriggered`, `AlertResolved` | Queues an email per recipient | Job ID from event and member | None itself. The email job: at least once |
| Alerts | `MemberRemoved` | Takes them off alerts | **Fixed:** skips someone who is a member now | None |
| Audit | All | Adds an entry to the company's chain | Locks the chain, and skips an event it has | None |
| Builds | `BuildRequested` | Starts the pipeline | Only from `queued`, in one update | Pipeline run: at most once |
| Builds | `BranchDeleted` | Deletes the branch's images | **Fixed:** only images asked for before the deletion | Registry deletions: at least once |
| Builds | `PullRequestUpdated` | Asks for a check | **Fixed:** reports a check that failed since the event, rather than running it again | Commit status: at least once |
| Builds | `BuildSucceeded`, `BuildFailed` | Reports the check | **Fixed:** reports the commit's newest check, not the event's | Commit status: at least once |
| Deployments | `DeploymentQueued` | Commits the version to Git, or runs it on This machine | Only while `queued`, or while `progressing` on This machine. The commit has the same files | Git commit, or container start: at least once |
| Deployments | `DeploymentFailed`, `DeploymentAborted` | Puts the last good version back in Git | **Fixed:** skips when it was deployed there again since | Git commit: at least once |
| Environments | `TargetRevoked` | Removes the target's deploy key | Removes by the target's own key name | Key removal: at least once |
| Notifications | `CompanyCreated`, `CompanyRenamed` | Keeps the company's name | Only over a name from an earlier time | None |
| Notifications | All | Queues a post per chat rule | Job ID from event and rule | None itself. The post job: at least once |
| Releases | `ReleaseStarted` | Cuts the branch, adds a candidate, opens the pull request | Each step finds what's there. **Fixed:** a candidate without a build still gets one | Branch, tag, pull request, status: at least once |
| Releases | `CodePushed` | Adds a candidate | One per commit. **Fixed:** as above | Tag, status: at least once |
| Releases | `PullRequestMerged` | Tags the version, opens the merge back, asks for the final image | Skips a published release. **Fixed:** the image comes last, and is asked for once | Tag, pull request: at least once |
| Releases | `BuildSucceeded`, `BuildFailed` | Reports the candidate, or publishes the release | Publishes only from `merged` | Commit status: at least once |
| Source governance | `ApplicationRegistered`, `RepositoryRequested` | Creates the repository | Claims it, and skips one that is ready. **Fixed:** and one that failed for good | Repository, files, rules: at least once |
| Source governance | `ApplicationArchived`, `ApplicationRestored` | Makes the repository read-only, or not | **Fixed:** follows the application's status now | Archive setting: at least once |
| Source governance | `RoleGranted`, `MemberRemoved`, `CompanySuspended`, `CompanyReactivated`, `CompanyProvisioned`, `RepositoryCreated` | Brings Git teams in line with roles | Works out the difference from what is true now | Team members: at least once |
| Tenancy | `CompanyCreated`, `CompanyRenamed`, `CompanyProvisioningRequested` | Creates the company's Git organization | Claims it, and changes status only once | Git organization: at least once |

A repeat for a company whose Git organization couldn't be made tries once more and counts that try. It announces nothing twice, and can only put the company right, so it stays.

## Consequences

- No migration, no new table and no change to any event, so the previous version can still run beside this one.
- Someone who rejoins a company before their removal has been handled stays on their alerts. Before, they were taken off.
- Two gaps remain. Restoring checks for a newer deployment and then writes to Git, so a deployment committed between the two can still be overwritten. And the test repeats events one after the other, so two copies of a handler running at the same moment rely on their locks and claims, which it doesn't check.
- [Task 6](../development-plan.md#task-6-replace-repository_owner-with-a-copy-fed-by-events) has no inbox to reuse. Its copy keeps the time of the event it came from and only takes a later one, as `notification.companies` does, and its handler joins the deliver-twice test.
- A service that receives events across a network, from Task 8 on, has the same rules. If its transport has no job IDs, repeats become common rather than rare, and stay safe.
