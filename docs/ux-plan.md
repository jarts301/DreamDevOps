# Plan: make the dashboard easier to follow

- **Status:** proposed. Nothing here is built yet.
- **Date:** 2026-12-29
- **Based on:** `main` at `711f27a`, walked through in a browser on a fresh local stack

**Goal:** someone who has never used DreamDevOps can take a new application to production without asking anyone what to do next.

**How "application flow" is read here:** the path an application takes through the product. Register it, get its repository, build, release, deploy, approve, roll back, then monitor it and set alerts. You confirmed this reading on 2026-12-29.

**In short:**

- **What's wrong:** two kinds of problem add up. Some steps are **broken** or say something untrue. Others work, but **nothing connects them**: each screen shows its own part and none says what comes next.
- **What to change:** make the application's page the center of the flow, with a strip that shows where the application stands and one suggested next step. Make the first page a list of what waits for you.
- **Where to start:** steps 1 to 4 fix the breaks. Each is a day's work or less, and no redesign helps while a first release can get stuck for good.

## Contents

1. [How this was checked](#1-how-this-was-checked)
2. [The flow today](#2-the-flow-today)
3. [The problems, worst first](#3-the-problems-worst-first)
4. [The flow to aim for](#4-the-flow-to-aim-for)
5. [Decisions](#5-decisions)
6. [Rollout](#6-rollout)
7. [Measuring it](#7-measuring-it)
8. [Questions for you](#8-questions-for-you)

## 1. How this was checked

This is an expert walkthrough, not research with users. One evaluator who had also read the code used the real dashboard. It finds what's broken and unclear, but it can't say how often people hit it, or how much it bothers them. [Section 7](#7-measuring-it) has a light way to test with real people.

| Account | Walked in the browser | Read from code only |
|---|---|---|
| Developer | Git access, branch, test image, deploy to Test | |
| Tech Lead | Register, review, release, merge, approve and reject | Hotfixes |
| Operator | Create and connect a production environment, ask for a production deployment, monitoring, alerts | Kubernetes targets, blue/green, abort |
| Viewer | Every page in its menu | |
| Company Admin, Platform Admin | | Everything. Both need an authenticator app, which was set up only for the Tech Lead. |

A 375 px wide screen, keyboard use, and the light and dark themes were checked on the main screens only, and no screen reader was used.

In the tables below, **Seen** means it happened in the browser, and **Code** means it was only read. Paths without a folder are under `apps/dashboard/src/app`.

## 2. The flow today

```
            Dashboard                                Forgejo
            ─────────                                ───────
Tech Lead   Applications: register ───────────────►  repository made
Developer   Applications: Git access ─────────────►  sign in
            Applications: "Check again" ◄──────────  come back
                                                     push a feature/* branch
Developer   Application page: build test image ◄───  come back
            Application page: deploy to Test
                                                     pull request into develop, review, merge
Tech Lead   Application page: start release ◄──────  come back
                                            ──────►  find the release's pull request, approve, merge
Operator    Application page: deploy to production ◄ come back
Tech Lead   Application or environment page: approve
Anyone      Monitoring, then Alerts
```

The path crosses between two sites at least six times. The dashboard never says when to cross or what to do on the other side.

| Step | Who | Where, and what it takes | What they must already know | What tells them it worked, and what's next |
|---|---|---|---|---|
| Register an application | Tech Lead, Company Admin | **Applications**, one form | What a blueprint is | "… is registered", with no link. With 19 applications, its row was 2,710 px down the page. |
| Get Git access | Everyone who codes | **Applications**, then Forgejo, then **Check again** | That they must come back and press the button | The card says they're in the team, sometimes wrongly (problem 2) |
| Build a test image | Developer, Tech Lead | Application page, after pushing a branch | That the branch must be called `feature/…`, and how to push one | "Building …" at the top. Progress is in **Builds**, the last of six cards, 1,272 px down. |
| Deploy to Test | Developer, Tech Lead, Operator | **Deploy** card on the application page | That the empty **Version** list must be opened | Steps, and an address in plain text |
| Release | Tech Lead | **Releases** card, then Forgejo | Git Flow, and where the pull request is | "Running · Open", with no link |
| Create production | Operator, or a Company Admin for test environments only | **Environments**: 8 interactions, then the name and a reason to turn on approval | What a target is | Clear messages. This part works well. |
| Deploy to production | Operator, Tech Lead | **Deploy** card, 7 interactions from the first page | That **Version** must be chosen by hand. The card does say which images production takes. | "waits for someone to approve it" |
| Approve | A second Operator or Tech Lead | The application's or the environment's page | **That something is waiting**, and for which application | Nothing announces it |
| Monitor, set an alert | Everyone sees, Operator and Tech Lead set | **Monitoring**, then **Set up an alert**: 7 interactions | | Works well: the alert form opens with the right application chosen |

Interactions are clicks and filled fields. The production and alert numbers were counted by a script, and the rest by hand.

### What each role sees first

Developers, Operators, Tech Leads and Viewers get the **same seven menu items** and the same first page: a list of permissions. For a Viewer that list has one line, "View dashboards and logs", and no link.

## 3. The problems, worst first

### A. It stops people

| # | Problem | Evidence |
|---|---|---|
| 1 | **The first release of a new application can never finish.** If `develop` has nothing that `main` doesn't, no pull request is opened, and nobody is told. The page still says the platform "opens its pull request into main". The release stays open, can't be cancelled, and blocks the next one: "Another release is still open. Finish it first." | **Seen** on Express JavaScript API. A second application, with one merged change, got its pull request. Cause: `apps/api/src/source-governance/infrastructure/forgejo-source-host.ts:282` returns `null`, and `prepare` in `apps/api/src/releases/application/releases.ts` ignores it. The releases guide lists cancelling as not done yet. |
| 2 | **The dashboard says you're in a Git team when you aren't.** Signing in to Forgejo creates an account but doesn't add you to a team. **Check again** does, but it disappears as soon as the account exists. Someone who reloads instead reads "You're in the Tech Leads team" and gets a 404 on every repository, with no button left to fix it. | **Seen** as the Tech Lead. The team list in Forgejo's database didn't have them. Cause: `mine()` in `apps/api/src/source-governance/application/source-access.ts` reports the team the role should have; `features/catalog/applications.ts:104` hides the button. Later company events, such as a new repository, also fix it, which hides the problem. |
| 3 | **Deploy looks broken.** With a version ready, **Version** is blank and **Deploy** is disabled, even after a reload. You must open the list and choose the only entry. Nothing says so. | **Seen** as Developer and Operator. `features/delivery/deployments-panel.ts:353` picks a version only when the environment changes, before the versions have loaded. |
| 4 | **Production is the preselected environment** for anyone who may deploy there, because the list is alphabetical and the first is taken. The typed confirmation still protects it. | **Seen** as Tech Lead and Operator. `features/delivery/deployments-panel.ts:363` |

### B. It leaves people not knowing what to do

| # | Problem | Evidence |
|---|---|---|
| 5 | **A new application's page is a dead end.** Every card says "No … yet". The only instruction is "There are no feature/* branches yet. Push one, then build it here", with no commands or link to the branch page. | **Seen**. `features/delivery/application-detail.ts:62` |
| 6 | **Nobody is told that an approval is waiting.** The approver's first page, menu and environments list say nothing, and no email was sent. The requester isn't told who can approve, and can't cancel. | **Seen**. Company Admins can post it to a chat tool, but they can't approve. |
| 7 | **The release's pull request has no link**, though a person must approve and merge it. Only the later merge back into `develop` has one. | **Seen**. `ReleaseView` in `packages/contracts/src/releases/http.ts` has only `mergeBackPullRequest`. |
| 8 | **After deploying, there's no way to open the application.** The address is plain text in a note under the steps. | **Seen**. The API already sends `address` with each running version, and the dashboard never uses it. |
| 9 | **Links and hints lead to the wrong place.** Monitoring's empty page says to deploy on **Environments**, which has no deploy form. Alerts' empty page gives the right place. Each application's **Environments** link opens the full list and ignores the application. | **Seen**. `features/monitoring/monitoring.ts:103`, `features/alerts/alerts.ts:71`, `features/catalog/applications.ts:165` |
| 10 | **A build that waits doesn't say why.** The badge says "Running" while every later step is queued. This one waited more than 7 minutes behind other repositories' jobs, with no hint. | **Seen**. The queue was unusually long, as 18 demo repositories started at once. |

### C. It says the wrong thing

| # | Problem | Evidence |
|---|---|---|
| 11 | **Successful deployments show a red failed step.** On This machine nothing is saved to Git, so a deployment that passed shows "✗ Saved to Git: Failed". | **Seen** on every successful deployment. `features/delivery/deployments-panel.ts:57` |
| 12 | **A live version says "Passed".** Nothing in the history says which one is live; that's in another card. *(Raised in pull request 8: still applies.)* | **Seen**. `shared/status.ts:77` |
| 13 | **Blue/green that's ready to switch says "Waiting for approval".** A smaller "Waiting to switch traffic" follows it, but the main words mean a different thing, done by different people, with a different button. *(Raised in pull request 8: still applies.)* | **Code**, as This machine refuses blue/green. `shared/status.ts:76` |
| 14 | **A rejected deployment contradicts itself.** The badge is gray and says "Rejected", the step under it is red and says "Approved: Failed", and three more steps stay "Queued" for good. No reason is asked for. *(The gray was raised in pull request 8: still applies.)* | **Seen**. `shared/status.ts:72`, `features/delivery/deployments-panel.ts:53` |
| 15 | **Buttons are offered that can only fail.** Blue/green on This machine, **Roll back** on a first deployment, and **Start** while a release is open all end in an error. | **Seen** |
| 16 | **An open release says "Running"**, though it's waiting for a person to review and merge it. | **Seen**. `shared/status.ts:84` |

### D. It's hard to use

| # | Problem | Evidence |
|---|---|---|
| 17 | **"Skip to content" leaves the page.** It opens the first page instead of moving to the content, on every page but the first. | **Seen**. `shell/shell.ts:38` links to `#main`, which `<base href="/">` turns into `/#main`. |
| 18 | **Long pages.** An application with 2 builds was 2,817 px tall at 1280 px wide, mostly finished steps. **Applications** was 3,829 px for 18 rows, with no search. **Blueprints** was 10,890 px. | **Seen** |
| 19 | **Tables on a phone hide what matters.** Every table is at least 720 px wide, so a build's status starts off screen. On a desktop, the **Versions** table's last column is also cut off at 1280 px. | **Seen**. `apps/dashboard/src/styles.css:473` |
| 20 | **You can't tell which filter is on.** **Active** and **Archived** look the same. | **Seen**. No style uses `aria-pressed`. |
| 21 | **A disabled button is silent for keyboard users.** Tab skips **Deploy** while it's disabled, so they never learn why. Focus also stays on the button when the production confirmation opens elsewhere on the page. | **Seen** |
| 22 | **Browser tabs all say "Application" or "Environment"**, without the name. | **Seen**. `app.routes.ts:32` |

### Was the guess right?

The guess was that screens follow the backend's contexts rather than what people do. **It's partly right.** It explains group B: Git, builds, releases, deployments and monitoring each have their own card or page, and the steps between them belong to nobody. It doesn't explain groups A and C, which are bugs and wording. Rearranging the screens first would have moved them around, not fixed them.

### What already works

Keep these: the plain messages after each action, the typed confirmation for production, showing each deployment step live, going from Monitoring to a filled-in alert, and both themes. The text that was measured in the light theme has enough contrast, at 6:1 or more.

## 4. The flow to aim for

### The ideal path

1. **Register** an application and land on its page.
2. The page says **"Next: push your first change"**, with the commands to copy and a link to the repository. Git access is offered here, when it's first needed.
3. When a branch appears, the next step becomes **Build a test image**, and then **Deploy to Test**, with everything filled in.
4. **Open application** goes to the running version.
5. When a change is merged into `develop`, the next step becomes **Start release 0.1.0**, and then **Review the pull request**, with its link.
6. When the final image is ready: **Deploy 0.1.0 to Production**.
7. The approver finds the request on their first page, with who asked and what it replaces.
8. Once it's live, the page offers its metrics and an alert.

### Navigation

| Today | Proposed |
|---|---|
| Overview | **Home**: what waits for you, and what's happening |
| Applications | **Applications** |
| Environments | **Environments** |
| Monitoring, Alerts | **Monitoring**, **Alerts** |
| Blueprints | Out of the menu. Linked from registering an application. |
| Team, Audit log, Notifications, Edition | The same pages, under a **Company** heading |
| Companies, Editions, My activity | The same pages, under a **Platform** heading |

Addresses stay the same, so bookmarks keep working.

### What each role sees first

| Role | At the top of Home |
|---|---|
| Developer | Their failed or finished builds, and what's on Test |
| Tech Lead | Approvals waiting for them, open releases |
| Operator | Approvals waiting for them, failed deployments, targets not reporting, firing alerts |
| Viewer | What's live in each environment |
| Company Admin | Setup still to do: production environment, team. Then as a Viewer. |
| Platform Admin | Companies, as today |

### Wireframes

**Application page**

```
← Applications
Greeting service                    [Open repository]
RESTful Service · TypeScript, Fastify

┌ Where it stands ──────────────────────────────────────────┐
│  Code ✓ ───► Test ● 0.1.0-rc.1 ───► Release ✓ 0.1.0 ───► Production ○ │
│              Open application       Published           Nothing yet  │
├───────────────────────────────────────────────────────────┤
│  Next: deploy 0.1.0 to Production                          │
│  Someone else approves it: a Tech Lead or an Operator.     │
│  [Deploy 0.1.0…]                      Other actions ▾      │
└───────────────────────────────────────────────────────────┘

 Overview │ Builds │ Releases │ Deployments
 ───────────────────────────────────────────
 Running now
 Test   0.1.0-rc.1   ● Live   Open application · Metrics
```

**Home, for a Tech Lead**

```
Waiting for you (1)
┌───────────────────────────────────────────────────────────┐
│ Greeting service 0.1.0 → Production                        │
│ Asked by Demo Operator, 5 minutes ago. Replaces nothing.   │
│ [Review]                                                   │
└───────────────────────────────────────────────────────────┘
Happening now
  Express JavaScript API   Building 0.2.0-rc.1, step 4 of 8
What's live
  Production   Greeting service 0.1.0
  Test         Express JavaScript API feature-greeting-0b90eed
```

**A new application**

```
Next: push your first change
  git clone http://…/greeting-service.git        [Copy]
  git switch -c feature/my-change                [Copy]
  git push -u origin feature/my-change           [Copy]
You aren't in Forgejo yet. [Get Git access]
This page updates when your branch arrives.
```

## 5. Decisions

### 5.1 How to organize the screens

| Option | For | Against |
|---|---|---|
| Keep the pages, only fix the bugs | Cheapest | Leaves group B: nobody owns the steps between cards |
| **An application page that guides, plus Home** | Most of the path already happens on this page. Keeps addresses and code folders. | The page needs a careful order |
| A wizard from start to production | Clear the first time | Work takes days and several people, and a wizard can't be left half done. Useless the second time. |
| One page per stage: Build, Release, Deploy | Matches the pipeline | Makes people choose the application again on each page |

**Choice: the application page and Home.** Work on one application stays in one place, and work across applications is on Home. The code folders can keep following the contexts: only what's on screen changes.

### 5.2 One long page or tabs

**Choice: an overview with tabs for Builds, Releases and Deployments, each with its own address.** Collapsing the cards would be less work, but links from messages and emails couldn't open the right part. Separate pages would hide the strip that shows where the application stands. The cost is one more click to old builds, which is why running work also shows in the overview.

### 5.3 Where the next step is worked out

| Option | For | Against |
|---|---|---|
| **In the dashboard, in one tested function** | The page already loads builds, versions, releases, deployments and environments. No API change. | Another client would have to repeat it |
| In a new API route | One place for every client | A new context, or one that reads from five others, which `ARCHITECTURE.md` works to avoid |

**Choice: the dashboard.** There's only one client today. The API still checks every action, so a wrong suggestion can't do harm.

### 5.4 The release with nothing in it

| Option | For | Against |
|---|---|---|
| **Refuse it when it's started, and say why** | Small and honest: "`develop` has no changes that `main` doesn't. Merge one first." | An untouched blueprint can't go to production |
| Skip the pull request and build the final image | An untouched blueprint can go to production | Skips the Tech Lead's approval, a rule the platform promises |
| Add an empty commit to the release branch | Keeps every rule | Puts commits in people's repositories that they didn't make. Forgejo may still not see a change worth reviewing, which wasn't tested. |

**Choice: refuse it, and add cancelling a release.** Refusing prevents new ones, and cancelling frees those already stuck.

### 5.5 Reviewing a release's pull request

**Choice: link to it in Forgejo.** A copy of the review in the dashboard would need the changed code, comments and Forgejo's own rules, and would drift from them. The link alone removes the search for it.

### 5.6 What people may not do

**Choice: on the main path, show the step and who can do it, such as "A Tech Lead starts releases".** Today it's hidden, so a Developer sees "No releases yet" with no idea how one begins. Elsewhere, keep hiding: a Viewer doesn't need a list of disabled buttons.

### 5.7 The three words from pull request 8

| Situation | Now | Proposed | Why |
|---|---|---|---|
| It succeeded, and it runs now | ✓ Passed | **● Live** | "Passed" is right for a check. People ask what's live. Use the running versions to decide, not the status alone. |
| Blue/green, ready to switch | ‖ Waiting for approval · Waiting to switch traffic | **‖ Ready to switch** | It keeps the look of "waits for a person", but names what to do. "Waiting for approval" then always means one thing. |
| Rejected | – Rejected, gray, with a red step | **– Rejected**, still gray, with the step "Not approved" and the later steps "Skipped" | Red means something broke and needs fixing. Rejecting is a person's decision, and it worked. The contradiction was the confusing part, not the gray. |

An open release changes too, from "Running · Open" to **"Waiting for review"** once its candidate passed.

## 6. Rollout

Each step is one pull request and can be undone by reverting it, as none changes existing data. The sizes are estimates: **S** is a few hours, **M** about a day, **L** two days or more. Steps that change API answers only add fields, which the contracts' rules allow.

```
1 Deploy form ─┐
2 Git access ──┤
3 Empty release┼─► 7 Next step ─► 8 Tabs ─► 11 Phone
4 Cancel ──────┤        ▲
5 Words ───────┤        │
6 Signposts ───┘   (first test with people)      9 Home ─► 10 Approval email ─► 12 Menu
```

### First: fix what's broken

**1. The deploy form chooses for you (S).** Choose the newest accepted version when versions load, and a test environment first. Offer blue/green only where the target runs it.
- **Fixes:** 3, 4, and part of 15. **Changes:** `features/delivery/deployments-panel.ts` and its tests. No API change.
- **Check:** as the Developer, open an application with one version. **Deploy** can be pressed at once. As the Tech Lead, **Test** is chosen. Leave the page open while a build finishes: its version gets chosen.

**2. Git access tells the truth (S).** The API reports whether you're really in the team, and the button stays until you are. Better still, the page joins you by itself once your account exists.
- **Fixes:** 2. **Changes:** `apps/api/src/source-governance/application/source-access.ts` and `packages/contracts/src/source-governance/http.ts` (a new field, such as `inTeam`), `features/catalog/applications.ts`.
- **Check:** sign in to Forgejo as someone new, then reload **Applications**. You're in the team, and a repository opens.

**3. No release without changes (S).** Compare the branches before starting, and refuse with the reason.
- **Fixes:** 1, for new releases. **Changes:** `apps/api/src/releases`, and the port to source governance. No contract change.
- **Check:** start a release on an application nobody changed. It's refused, nothing is left open, and it works after merging a change.

**4. Cancel a release (M).** A Tech Lead cancels an open release: its pull request closes and its version is free again. Decide first whether the branch and candidate tags stay. Hide **Start** while one is open.
- **Fixes:** 1, for stuck releases, and part of 15. **Changes:** `apps/api/src/releases`, `packages/contracts/src/releases` (`http.ts` and `events.ts`) for a new state and event, a migration, as `0013_create-releases.sql` lists the allowed states, `shared/status.ts`.
- **Check:** cancel a stuck release, then start the same version again. The audit log shows who cancelled.
- **Undo:** with care. Older code doesn't know a cancelled release, so revert only if none was cancelled. The wider list of states in the database can stay.

**5. Statuses say what's true (S).** The words in [5.7](#57-the-three-words-from-pull-request-8). Leave out the Git step on This machine. Offer **Roll back** only when an earlier version ran well.
- **Fixes:** 11 to 14, 16, and the rest of 15. **Changes:** `shared/status.ts`, `features/delivery/deployments-panel.ts` and their tests. Knowing whether a target uses Git needs the environment's provider, which the environments' answer has, or a new field on deployments.
- **Check:** deploy to Test: no red step, and it says **Live**. Deploy again: only the new one does.

**6. Signposts lead somewhere (S).** Add **Open application**, and links to the application after registering, to the repository's pull requests from an open release, and from Monitoring's empty page to **Applications**. Fix **Skip to content**, the look of the chosen filter, and page titles.
- **Fixes:** 8, 9, 17, 20, 22, and part of 7. **Changes:** `shell/shell.ts`, `styles.css`, `app.routes.ts` and the pages named above. No API change.
- **Check:** follow each link once. Press Tab, then Enter, on **Applications**: you stay on the page, and the next Tab is in the content.

**Then test it with people**, as in [section 7](#7-measuring-it), before building the larger steps. What they get stuck on may change the order below.

### Then: connect the steps

**7. Where it stands, and what's next (L).** The strip and the next step from the wireframes, with instructions for a new application, and why a build waits. Show finished builds as one line.
- **Fixes:** 5, 10, most of 18. **Changes:** a new function and component in `features/delivery`, with a test for each state. Add the release's pull request number to `ReleaseView`, which completes 7.
- **Check:** follow only the suggested steps from a new application to production. If you must look elsewhere, it isn't done.

**8. Tabs on the application page (M).** Overview, Builds, Releases and Deployments, each with its own address.
- **Fixes:** the rest of 18 for this page. **Changes:** `app.routes.ts`, `features/delivery`. `?build=test` must keep working.
- **Check:** reload on each tab, use Back, and open an old link.

**9. Home (M).** What waits for you, what's happening, what's live.
- **Fixes:** 6, inside the dashboard. **Changes:** `features/overview`. A first version needs no API change: any member can read the company's newest 50 deployments. A busy company could have an older request that isn't among them, so add a filter by status soon after.
- **Check:** ask for a production deployment as the Operator. The Tech Lead sees it on Home and approves in 3 clicks or fewer, plus typing the name. The Operator doesn't see it as theirs to approve.

**10. Email the approvers (M).** Email the people who can approve, except the one who asked. Let the requester cancel.
- **Fixes:** the rest of 6. **Changes:** `apps/api/src/notifications`, `apps/api/src/deployments`, and a contract to find members by permission.
- **Check:** in Mailpit, the Tech Lead got one email with a link, and the Operator who asked got none.

**11. Phones and keyboards (M).** Rows become cards under 720 px. Move focus to the confirmation when it opens, and give the reason beside a button that can't be used.
- **Fixes:** 19, 21. **Changes:** `styles.css`, `shared/production-confirmation.ts`, the tables.
- **Check:** at 375 px, a build's status shows without scrolling sideways. Deploy to production using only the keyboard.

**12. Menu and lists (S).** Group the menu, move Blueprints, and add search to **Applications**. Put registering behind a button, and what's deployed above the variables on an environment's page.
- **Fixes:** the rest of 18. **Changes:** `shell/shell.ts`, `features/catalog`, `features/environments`.
- **Check:** every page can still be reached, by every role. The browser test passes.

Run `npm run test:e2e` on every step that touches the menu or sign-in. It covers companies and teams, not this flow, so step 7 should add a test from a new application to a deployment on Test.

## 7. Measuring it

| Measure | Today | Aim |
|---|---|---|
| First release of an untouched application | Never finishes | Refused with the reason, in seconds |
| Registering to live in production | 10 min 56 s, by someone who knew the way, with an operator and a lead ready | Set after the first test with people |
| Starting a release to live in production | 6 min 58 s, of which the final image took about 3 min | The build sets the limit, not the search for what's next |
| Asking for a deployment to running on Test | 11 s | Keep it |
| Places that tell an approver something waits | 0 | 2: Home and email |
| Clicks to find and open a waiting approval | 2, if you know which environment | 1, without knowing |
| Links from the application page to the running application | 0 | 1 |
| Red marks on a successful deployment to This machine | 1 | 0 |
| Height of an application's page with 2 builds, at 1280 px | 2,817 px | Under 1,200 px |

The times are one run each, on one machine, and include the evaluator's own pauses. Compare them only roughly.

### A light test with people

Ask **three to five** developers who haven't used DreamDevOps, for 45 minutes each, once after step 6 and again after step 9.

1. Give one task: *"Get this new application running on Test, change its greeting, and get that to production."* Play the approver yourself.
2. Ask them to think aloud, and don't help until they've been stuck for 3 minutes.
3. Write down where they stopped, what they looked for, and each time they asked for help.
4. Ask at the end: *"What was live, and how did you know?"*

It's working when most of them finish without help. This number of people finds the big obstacles but doesn't prove percentages.

## 8. Questions for you

1. **May a new application go to production untouched?** The plan says no, and explains why ([5.4](#54-the-release-with-nothing-in-it)). If you want it for demos, a different rule is needed for the first release.
2. **Who is the first user to design for?** The plan assumes a developer in a small team who knows Git, but not Git Flow or Kubernetes.
3. **Should approvers get an email by default?** The plan says yes, only for production, and never for their own request.
4. **Who could try it?** Three to five people outside the project, about 45 minutes each.

### Found on the way, not part of this plan

- **Two people on one browser can end up sharing a Git account.** Signing in to Forgejo as the Tech Lead while the Developer was still signed in there linked the Tech Lead's login to the Developer's account. Signing out of DreamDevOps doesn't sign you out of Forgejo. That affected who can approve what. Fixed since, in pull request 11.
- **The FastAPI and Flask demo applications' first pipelines failed at once.** A line in their workflow file is invalid YAML. A fix is being prepared separately. Nothing in the dashboard shows such a failure, and this plan doesn't add it yet.
