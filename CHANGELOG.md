# Changelog

## v1.9.1

### Tests (beta)

- Updated the Tests card to group requirements and mockups by Feature when coding finishes. Review the agent's plan for each missing Test, then choose **Add a Test**, **Not now** or **Don't offer again**. Only the Tests you request are drafted.
- Added Test proposals you can review in the conversation. See what each Test checks, approve it and select **Run** from the same card.
- Added a choice of branch or worktree for Test runs. Runs use the selected workspace without creating or switching branches.
- Added video playback and screenshots to Test reports on the computer that recorded them.
- Added a review step when an agent proposes changing whether a requirement, mockup or Service needs Tests. A person must approve the change.
- Fixed Test results that reported missing setup when a Test had simply not run.
- Added a guided walkthrough for checking work yourself. Send a failed Test back for a fix or file a Bug.
- Fixed missing explanations when Test drafting fails.

### Conversations and proposals

- Added shortcuts on approved proposals to start work on a new item or discuss it. Return to the proposal to reopen the session you started.
- Added automatic saving of your reading position in conversations. Reopening a conversation shows loaded messages immediately.
- Fixed proposal approval errors so you can see why a change failed.

### Project permissions and statuses

- Updated the app and API to enforce read-only access for Viewers. Owners, Architects and Members can propose changes and start agent sessions.
- Removed Refining and Generating statuses from Tasks and Bugs. On upgrade, affected items move to Backlog or, if the type has no Backlog, its first remaining status.

### Images

- Added image sections to custom work item types. You can now include screenshots, mockups or other images alongside the text in your work items.
- Fixed large image handling on local and self-hosted installs.

### Diagrams

- Added validation for branch labels in diagrams.
- Removed Workflow and Workflow Step from the built-in choices for new work. Use Diagram and Diagram Element instead. Existing items, links and history remain accessible.

### Coding sessions

- Added automatic resumption of monitored sessions after usage limits reset.
- Updated Claude permission requests to show full commands and remember session approvals across restarts.
- Fixed reopening sessions started from cards and saving Task Monitor runtime choices.

### Getting Hey Hey

- Removed ARM64 Docker images from new releases. `heyhey local` now supports AMD64 (x86-64) Docker hosts. On Apple Silicon, use the native Mac app. This change does not affect the CLI for hosted workspaces.
- Updated the Docker images used by `heyhey local`. Once published, install the matching CLI with `npm install -g @hey-hey/cli` and run `heyhey local` to pull its pinned images. Hosted availability follows a separate deployment.

## v1.9.0

### Tests from requirements (beta)

Tests are in beta. Their authoring, runs and results may still change.

- Added Tests that check delivered work against a Feature's requirements. An authoring mode writes Tests from those requirements, and each Test records what it checks, along with a snapshot of the checked items.
- Added test runs. Run a single Test with the test runner your Service is configured to use, including Playwright, or run whole suites with the new Test monitor. Suite pages show results rolled up from their Tests, each Test's run history, and which Tests have not run yet.
- Added freshness tracking. A Test or its script is flagged when the requirements or items it checks change after it last ran.
- Added a limit of 500 Tests per suite. The suite page shows how close a suite is to the limit.

### Test setup for Services

- Added guided test setup in one card that ends with a real run. The setup is recorded only after that run succeeds. You can retry the run, and answers to the runner's questions carry across agent turns.
- Added a way to record which Service tests another Service, and to mark a Service's tests as not wanted or not set up yet. Test runs and authoring respect these choices and the project's scope.

### Goal automation

- Added **Automate** to a goal's Action Capsule. It starts a new Task Monitor from the goal's tracked tasks and bugs. Finished items are skipped, and the work is ordered by its dependencies, then by the goal's own order. The monitor takes a snapshot, so later changes to the goal do not change a running monitor.
- Added an Automation card to the goal page that lists every monitor started from the goal, with its state and progress and a link to open it.
- Updated the Goal page with pane controls and a single page scroll. Agents can now add and remove a goal's work from any conversation.

### Task Monitor

- Updated monitors to record a failed item and carry on with work that does not depend on it, and to keep their progress when you add work.
- Added monitor setup by kind. Task monitors offer only executable work items and skip completed and superseded tasks, and you can deselect tasks during setup.
- Updated Follow-ups. Actions now appear directly on each card, with Select all. You can review proposals from task sessions, update follow-ups across tasks, and return to a discussion you started from a follow-up.

### Proposals and review

- Added compare and merge for proposal versions. Compare sections side by side, choose per item, or ask an agent to merge them.
- Added Standard and Future Revisions subtabs to the project's Proposals page, and a future-revision filter for proposal lists.
- Updated Reviews to show where the reviewed work fits, and to let you return to a session you started from a finding.
- Updated change walkthroughs to include design context and recent implementation tasks.
- Fixed acceptance criteria rendering in proposals, and inline conversation proposals going stale.

### Quick access

- Updated the Search modal into Quick access, with Work (Tasks | Bugs), Changes, Sessions and Usage tabs beside Search and the feature tree.
- Added a speed-dial Quick access button. Minimized dialogs now show a preview on hover or focus.

### Diagrams and mockups

- Updated UX flows into user flows, adding decision steps and steps without a screen. User flows and Process Diagrams can now be read as numbered steps.
- Updated linked views to refresh live when a link between items is created, changed or removed.
- Updated Mockups and Diagrams to use only the Active and Archived statuses.
- Removed the Sketch style toggle from Mockups.
- Fixed mouse-wheel zoom in expanded diagrams and links on sequence diagram participants.

### Settings

- Added section navigation to Settings and a personal default for sharing new conversation transcripts.
- Updated the desktop account menu to open at full height with a close button.

### Coding sessions

- Added committing from the Changes page with an agent that groups your working-tree changes and attributes them to tasks.
- Updated Open Items Cleanup, formerly Triage, so it closes without a separate discard step.
- Fixed context and cost reporting to follow the session's provider.
- Fixed the readiness review in CLI Plan Mode, which had stopped appearing.
- Fixed queued messages so they appear below the agent's current activity.

### Performance and fixes

- Updated task and feature pages to load faster and to refresh less after ordinary edits.
- Fixed hover previews so they stay inside the window and appear beside the row they belong to.
- Fixed the Future Revisions tab order, which now holds steady and moves to the next revision after you apply one.
- Fixed a resolved proposal conflict step so it shows as complete.
- Fixed graph proposal headers so they show the work item type.
- Fixed search so statuses keep their original capitalization.
- Fixed the contrast of the Quick access button.

### Help and blog

- Added Hey Hey Help as a public site at `/help/`, reorganized into reference sections with a single Getting started guide.
- Added a public blog at `/blog/`.

### Getting Hey Hey

- Updated the CLI to 4.10.0. After publication, install it with `npm install -g @hey-hey/cli@4.10.0`. For local use, `heyhey local` uses the matching application images. Hosted availability follows a separate deployment.

## v1.8.0

### Hey Hey for Windows

- Added a standalone desktop app for Windows 11 on x64 PCs. The installer includes everything Hey Hey needs to run a local workspace without Docker, WSL, Node, or Java.

### Task Monitor follow-ups

- Added a Follow-ups pane where you can review unavailable checks, decisions, and deferred work after the monitor moves on. Select follow-ups in bulk to dismiss them, propose work items, or start a Quick session.
- Removed **Require full verification**. Task Monitors now record unavailable checks as follow-ups and continue. Failed checks and skipped checks that could have run still require changes, and required Review still applies.

### Sequence diagrams

- Added sequence diagrams for showing who does what and in what order. Edit participants and numbered messages, distinguish replies from calls, and reuse the same participants across diagrams.

### Design and discussions

- Added Design mode to project and work-item discussions and made related design coverage visible when starting a system design session.
- Added inline visuals to agent replies and math notation to Markdown.

### GitHub External Records (alpha)

- Added an alpha preview for projects with a connected GitHub repository. Newly opened issues and merged pull requests can appear in Explorer and search. Open a record to view its current GitHub details and discuss it with an agent. The workflow is still awaiting end-to-end validation.

### Coding sessions and reviews

- Fixed Antigravity session resumption and clarified when Claude Code needs you to sign in.
- Fixed Coding Plan workflows so refused approvals can be recovered and approved workspace access is applied.
- Updated Reviews so minor findings can be recorded without blocking acceptance.

### Setup and onboarding

- Improved onboarding contrast in light mode and clarified the computer pairing flow.

### Getting Hey Hey

- Updated the CLI to 4.9.0. After publication, install it with `npm install -g @hey-hey/cli@4.9.0`. For local use, `heyhey local` uses the matching application images. Hosted availability follows a separate deployment.

## v1.7.1

### Task Monitors

- Updated Task Monitor agents to act on the choices available in the current state and recover when a choice has gone stale.
- Fixed Task Monitors so accepted decisions survive a CLI restart. Pending guidance is delivered once, and a permission decision that can no longer be delivered stays in the record.
- Updated the Task Monitor workspace with consistent spacing and backgrounds across the Tasks, Task Monitor, and Active Session panes.

### Coding sessions and reviews

- Fixed the running CLI so it detects when its saved login is lost and shows how to sign in again. Session startup errors now explain what to do when a login or local setup problem prevents a session from starting.
- Updated conversations to identify Claude usage-limit failures and suggest a recovery step.
- Updated Review's **Not met** rows to lead with what failed or what is missing and name the relevant finding when one exists.
- Fixed Open Items triage so its results remain visible when the agent narrates its progress.

### Getting Hey Hey

- Updated release packaging so new Mac builds use a dedicated update channel, independent of product releases.
- Updated the CLI to 4.8.1. After publication, install it with `npm install -g @hey-hey/cli@4.8.1`. For local use, `heyhey local` uses the matching application images. Hosted availability follows a separate deployment.

## v1.7.0

### Hey Hey for Mac

- Added **Hey Hey for Mac**, a signed and notarized app for Apple Silicon Macs running macOS 14 or later.
- Intel Macs, Windows and Linux are not supported yet. The `@hey-hey/cli` package and `heyhey local` keep working as before.

### Agent Modes in Discuss

- Added the ability to run your project's Agent Modes as normal conversations from Discuss, not only in coding sessions. Each mode has an **Available in** setting for coding sessions, Discuss or both. You can change it on the mode's edit screen or through a reviewed proposal.
- Added project modes to the Discuss menu, with each mode's name and summary, search and a shared custom-mode icon. The menu offers only modes that fit the Feature, task or work-item type you start from.
- Updated mode conversations to follow the mode's instructions and read its supporting files. The mode's own setting decides whether Project Assistant runs. A resumed conversation keeps the version of the mode it started with.
- Existing modes are unchanged: a mode without the new setting stays available in coding sessions only.

### Antigravity is back

- Added Antigravity back as an agent provider for every sign-in, including personal Google accounts. Version 1.6.0 removed it while Google's terms were unclear about third-party use. Google's current terms permit apps to drive the unmodified Antigravity CLI. Hey Hey runs `agy` as shipped, never handles your Antigravity credentials, and identifies itself to `agy` when it connects.
- Updated Antigravity quota reads to report quota as unavailable when `agy` is not signed in.

### Improvements and fixes

- Updated onboarding questions to use one consistent card style with radio options.
- Fixed onboarding so a retry keeps the replies you already gave, and an interrupted local onboarding resumes where it stopped.
- Updated first-run setup with clearer wording and more consistent layout.
- Updated OpenCode to be an optional provider in the model selector. If Hey Hey cannot read OpenCode's model list, you can still choose OpenCode with its default model, and the notice appears only when OpenCode is selected.
- Fixed history links so they open the conversation they belong to.
- Fixed Feature, task and document pages so they show only that item's own upcoming versions.
- Updated proposal reconciliation to give its agent a smaller, more focused context.
- Fixed approved graph proposals so the items they create open correctly without a page refresh.
- Fixed Quick sessions started from Review findings so they stay focused on those findings.
- Fixed coding agents not being told when you approved access to another Service's folder during a session.
- Improved responsiveness when pasting long text that contains item references.

### Getting Hey Hey

- Download Hey Hey for Mac from the Hey Hey landing page.
- Install or update the CLI with `npm install -g @hey-hey/cli@4.8.0`.

## v1.6.0

### Design mode

- Added **Design**, an agent mode for working out a feature, task or bug's system design before writing code. It follows your request, uses relevant project context, and helps you understand the Diagrams and Mockups involved.
- Added reviewable proposals for the agreed Diagram and Mockup changes, so you can shape the design before accepting it. Design does not change code.
- Added Design to the Discuss menu as well as the coding-session picker, so you can start a design conversation directly from a Feature, task or bug.

### Clearer reviews

- Updated Review's change walkthrough to follow the flow of the system. It explains each affected part, shows relevant code excerpts and Diagram close-ups, and describes what the changes do.
- Updated Review to start with the task's acceptance criteria, ground findings in evidence, and put unresolved questions in their own section.
- Added a structured Review report with acceptance-criteria results and separate correctness, reachability and impact ratings for each finding.
- Added a choice to skip the walkthrough when you only want the review. Hey Hey remembers your preference for the next review.

### Task Monitors and coding sessions

- Updated the Task Monitor workspace to show live progress, the work underway and decisions that need your attention.
- Updated Task Monitor judgments to accept longer responses when a decision needs more explanation.
- Added the ability to commit selected changes from the Changes page and see the result of each commit.
- Added requests to attach an existing worktree to a Service during a coding session. You review the request before the session moves its work there.
- Added inline naming and suggested names when creating a worktree, and clarified the branch and worktree selection for each Service.

### Diagrams and project knowledge

- Updated architecture Diagrams with styling for their C4 level, clearer boundaries and connectors, and previews that show element roles and groups.
- Added close-up Diagram previews in change walkthroughs and visual previews when opening Diagram and Mockup mentions.
- Added clearer start and end markers to process Diagrams.
- Added future revision application status to Versions and improved how linked revisions are presented.
- Updated agent search to find work-item types through one search and match status filters more precisely.
- Updated Open Items triage to include more work-item types and let you choose the runtime it uses.

### Changes and fixes

- Removed Antigravity access because of ambiguity about which third-party access and sign-in types are permitted. Hey Hey cannot currently distinguish personal sign-ins from other account types reliably enough to apply that distinction.
- Removed Research from the coding-session mode picker.
- Fixed proposal application progress so it loads more reliably across lists of proposals.
- Fixed Eval run links from Open Items and improved how evaluation attempts display tool calls.
- Fixed Changes so its commit dialog stays open while commit results are pending.

### Getting the release

- CLI 4.7.0 is distributed through `npm install -g @hey-hey/cli@4.7.0`. For local use, `heyhey local` offers the matching set of application images. Hosted availability follows a separate deployment.

## v1.5.1

### Local setup and repository import

- Added repository import in local Hey Hey using a provider connected through the CLI. Review and revise the proposed feature outline before approving it.
- Fixed local repository import so you can still approve the saved outline if a revision fails.
- Fixed local upgrades that encountered a migration older than one already installed.
- Removed the unavailable Plan option from local coding session setup.

### Coding sessions and Changes

- Fixed the branch and worktree picker layout in the Discuss dialog.
- Updated session details to show each service alongside the branch it used.
- Fixed grouping on the Changes page so filtered records appear only under matching branches or worktrees.

### Reviews and onboarding

- Fixed Task Monitors losing track of readiness reviews while they were still in progress.
- Fixed proposal review so an unreadable item no longer prevents other proposal cards from loading.
- Fixed newly started hosted onboarding conversations so the person who started them can open and resume them. Previously locked conversations remain affected.

### Getting the release

- CLI 4.6.1 is distributed through `npm install -g @hey-hey/cli@4.6.1`. For local use, `heyhey local` offers the matching set of application images. Hosted availability follows a separate deployment.

## v1.5.0

### Google Antigravity and Gemini

- Added Google Antigravity as a provider for chat and coding sessions. Choose Gemini models and thinking levels and run with your own Google sign-in and Gemini subscription through the Antigravity CLI (`agy`).
- Added multi-turn sessions with resume, cancel, plan mode, questions, and tool approvals. The session shows context, token usage and quota where Antigravity reports them.
- Added precise tool and file-change tracking for supported Antigravity tools when enabled. Antigravity sessions use the same workspace write restrictions as other coding providers.

### Agent sessions and Service workspaces

- Added a **Work in** picker for each Service. Use its current folder, pick an existing worktree or branch, or create a new worktree. A single session can use different locations for different Services.
- Added the workspace choice to Discuss and to requests for additional Service access. Session details show the location actually used for each Service.
- Added branch and worktree information to the Changes page for each recorded edit, based on where the edit happened.
- Added **Compact** to the Context modal for the current Run on supported providers. Follow-up messages wait while compaction completes.

### Private conversations

- Updated how private conversations and coding sessions appear to teammates. Conversations are private by default, so only the creator can read the transcript or find its messages in search. Teammates can still see session details and reports they have access to. Message previews follow the same privacy rules.

### Additional changes

- Added automatic permission decisions for monitored coding sessions on Claude, Codex, and OpenCode. The monitor can also decide Service access and Review file-scope requests. Requests that need a person can be answered from the Task Monitor workspace or the coding session.
- Updated plan-stage automation to open directly in the Task Monitor workspace. Apply launch settings in bulk to tasks that have yet to start, and choose separate providers and models for coordination and review.
- Added live Task Monitor status to Open Items, with monitors grouped under their plans.
- Fixed launching automation again on the same plan and retrying when an agent misses a plan-stage submission.
- Updated web work item and conversation reads to use GraphQL. Open views share live updates and conversation history loads in pages. Existing REST integrations and writes remain supported.
- Updated plan shaping so the visual design agent proposes Mockups and Diagrams, revises or drops them as the conversation changes, and asks you to confirm the complete set before tasks are drafted.
- Added a **Parts of the system** section to change walkthroughs. Reviewers can see what each part does, how it connects to the others, and jump to linked Diagram elements.
- Added cancellation for approved future revisions that have yet to be applied. Non-overlapping edits can be merged and reviewed on the same proposal before Apply.
- Fixed Plan completion so you can review applicable future revisions before leaving for the project review. Fixed commit reports appearing separately from their completion messages.
- Updated Feature Sync to propose required updates to project knowledge for review, including Contract edits. Agents now raise discrepancies in project knowledge as uncertainties you can act on.
- Added Explorer tabs to Search. Browse the feature tree, filter within a work item type, and return to the tab you last used.
- Updated Open Items triage to show a before-and-after preview with available suggestions selected. Change the selection to see the impact, then apply the selected suggestions in one step.
- Updated work item statuses to show the exact saved name. Each status carries one meaning chosen from Completed, Cancelled, In progress, or your own description. New items start in the first status configured for their type.
- Fixed diagram fitting and saved positions, improved light-mode input contrast, and stabilized artifact previews.
- Updated the API database schema for Service work locations and status meanings. Apply the release's Flyway migrations before starting the updated API.
- Updated the CLI to 4.6.0. After publication, install it with `npm install -g @hey-hey/cli@4.6.0`. The package's release manifest pins the images used by `heyhey local`.

Hosted availability follows a separate deployment schedule.

## v1.4.0

### Work item types and statuses

- Added custom statuses owned by each work item type, with a status editor in type settings.
- Added Bugs as allowed items inside plan stages and Task Monitor task kinds.
- Updated work item lists, filters and status controls to show each type's own statuses, including retained statuses that have since been removed.
- Updated goal progress to follow what each status means instead of its name.
- Updated status filters to match exactly and to keep the All tab selection.
- Fixed one malformed work item type breaking the others.

### Task Monitor

- Added monitor kinds, each with its own declared policy, and a choice of launch method per kind.
- Updated the Task Monitor workspace to adapt to live execution state, with lifecycle controls moved into an action capsule.
- Updated Task Monitor runs to use each provider's auto mode.
- Updated monitor completion to separate finishing an operation from finishing an item, and recovery now honors a finished operation.
- Fixed Task Monitor judgments being reported as failures.

### Open Items and uncertainties

- Added a preview of the changes an Open Items triage would make before you apply it, and suggestions that stay pending.
- Added a Discuss action on uncertainty cards, which carries the uncertainty's context into the discussion.

### Agent sessions and reviews

- Added a Feature Sync session role.
- Added change walkthroughs that orient reviewers, with Markdown rendered in their reports.
- Added previews for pending attachment chips.
- Updated Claude permission prompts with clearer context and options.
- Fixed a successful submission being reported as failed when the conversation refresh afterwards fails.
- Fixed file changes not being tracked in repositories with no commits.
- Fixed entity conversations being unable to look up Service IDs.
- Fixed context reads not resuming when a Claude session ends.
- Fixed replies after continuing a session going to the wrong computer.
- Fixed review guidance for planned changes and for Feature Sync analysis.
- Fixed hints appearing in graph search traversal.
- Fixed top-level item edits not allowing self-approval.

### Interface

- Updated card title contrast.
- Updated the sign-up, request-access, password and sign-in screens to use the branded frame.
- Fixed a removed-status warning to appear beneath the status control.
- Removed the session picker.

### API behavior

- Updated API errors for missing records, inconsistent server state, idempotency-key reuse and rate limiting to return accurate HTTP statuses (404, 500, 429) instead of 409.

### Upgrade and release artifacts

- Updated the API database schema for per-type statuses, monitor kinds and session role guidance. Apply the release's Flyway migrations before starting the updated API.
- Updated the CLI source to version 4.5.0. After publication, install it with `npm install -g @hey-hey/cli@4.5.0`; its release manifest pins the selected container images.
- Source and artifact publication do not establish that the hosted application has been upgraded.

## v1.3.3

### Agent sessions and change history

- Added a Changes view under Agents to browse recorded file edits across sessions, filter them, and inspect recorded before-and-after versions.
- Added links between commits and the agent change records they include, making committed and uncommitted work easier to distinguish.
- Added optional precise file change tracking for coding sessions, with bounded capture to prevent shell commands from stalling.
- Added support for continuing eligible agent sessions on another paired computer, including checking the destination before continuing.
- Added live Task Monitor execution state with an indication when the displayed state may be out of date.
- Added a Commit action to entity conversations when they have reported file changes.
- Updated the Changes page to load session filters on demand and stay responsive in larger projects.
- Fixed a committed file reappearing as another session's uncommitted change when a different session edits it.
- Fixed coding plan sessions resuming across replies and file links opening in the session's worktree.

### Coding evaluations

- Added optional targets to coding Eval Cases to identify a path and whether the output is new or changes existing work.
- Added downloadable patches and checkout instructions to reproduce a coding attempt's saved output locally; binary changes are not included in the patch.
- Fixed coding evaluation diff cards overlapping in results.

### Local setup

- Added download progress during local setup and troubleshooting guidance when startup fails.
- Added persistent startup diagnostics and bounded container evidence to help diagnose local setup failures.
- Added diagnosis and recovery for inaccessible Docker model mounts.
- Added a way for developers to run and repeat first-time local setup from source without a prior installation.
- Fixed first-time local setup so it opens separately from the main application.
- Fixed local credential checks when the D-Bus client is unavailable.

### Interface and agent improvements

- Updated the home, sign-in, onboarding, and review surfaces with a more consistent layout.
- Updated project navigation and clarified proposal conflict resolution choices.
- Fixed research uncertainties appearing in the wrong place, future-revision proposal links, and navigation after archiving work items.
- Fixed agent sessions without a bound computer being rejected during start authorization.
- Fixed prompt templates using outdated stored revisions and improved Project Assistant uncertainty reporting.

### Upgrade and release artifacts

- Updated the API database schema for change-record indexing, work-item execution state, agent session continuation, and coding Eval Case targets. Apply the release's Flyway migrations before starting the updated API; the Eval migration preserves existing checklist kinds as targets.
- Updated the CLI source to version 4.4.2. After publication, install it with `npm install -g @hey-hey/cli@4.4.2`; its release manifest pins the selected container images.
- Source and artifact publication do not establish that the hosted application has been upgraded.

## v1.3.2

### Open Items and evaluations

- Added renaming agent sessions from their Open Items row, with the updated title shown on session pages.
- Added nesting started evaluation sessions beneath their Eval, with their current run status.
- Updated Open Items to keep the 100 most recently activated entries while preserving pinned, noted, and grouped entries.
- Fixed the Eval collection tab to use its plural name.
- Fixed Eval Cases referencing custom work-item types being recorded with the wrong entity type.

### Agent sessions and local setup

- Fixed local pairing, credentials, and CLI state interfering with hosted installations.
- Fixed sessions returning to a worktree after its checked-out branch was changed.
- Fixed monitored Claude permission requests without an expiry being rejected.
- Fixed agent commits leaving out staged deletions and improved diagnostics for Git failures.

### Plans and previews

- Fixed Plans created from existing tasks starting in the wrong state.
- Fixed feature authoring accepting three or more requirements without named groups.
- Fixed UX-flow layouts and walkthroughs to begin at the designated starting screen.
- Fixed closing triage results to keep the discard warning in the same dialog.
- Fixed diagram links and spacing in contextual cards.

### Upgrade and release artifacts

- Updated Open Items storage to track activation time. Apply the release's Flyway migrations before starting the updated API. The migration removes the oldest unprotected entries from collections above 100; it preserves pinned, noted, and grouped entries, including protected collections above the limit.
- Fixed release branches using hyphens to build the complete Linux AMD64 and ARM64 image bundle and pass CLI publication validation.
- Updated the CLI source for version 4.4.1. Install the published package with `npm install -g @hey-hey/cli@4.4.1`; its release manifest pins the selected container images.
- Source and artifact publication do not establish that the hosted application has been upgraded.

## v1.3.0

### Reviews and approvals

- Added project approval rules with reviewable conditions, approval counts, and explanations of the rule applied to each proposal.
- Added separate settings for project rules and built-in rules, with changes saved together after confirmation.
- Fixed approval settings failing to refresh and rules becoming unusable after a work-item type was retired.
- Fixed grouped proposals bypassing reserved-entity validation.

### Evaluations

- Added ordered, fixed user messages to Eval Cases so evaluations can exercise a conversation and judge its final turn.
- Added editing and reviewing individual Eval Case inputs and viewing the messages saved with an evaluation run.
- Updated existing Eval Case requests to migrate to the new input format.

### Previews and navigation

- Added larger previews of recent reports on the project overview.
- Added before-and-after mockup comparisons and highlighted changed screens and transitions in UX-flow reviews.
- Updated UX-flow layouts to start from the designated starting screen.
- Added a Sessions navigation link and nested child sessions beneath their parent session.
- Fixed expanded task previews to close with Escape and allow page scrolling.
- Fixed mention-preview card text becoming unreadable in dark mode.

### Local setup

- Added automatic download and checksum verification of the local search model during setup, removing the need to configure a model directory.

### Agent conversations

- Added question rounds with a separate answer for each question.
- Updated automated notices to appear distinctly from agent replies.
- Fixed session-start loading flashes and isolated failures when rendering a session's latest message.
- Updated CLI startup failures to report their cause.

### Upgrade and availability

- Updated database migrations for approval policies, Eval Case inputs, and UX-flow starting screens. Apply the release's Flyway migrations before starting the updated API.
- Updated the CLI source. Install a published CLI with `npm install -g @hey-hey/cli`; its release manifest identifies the selected container images.
- Source and artifact publication do not establish that the hosted application has been upgraded.

## v1.2.1

### Fixes

- Fixed running the CLI from a worktree rejecting sessions whose Service uses another checkout.
- Fixed CLI version bumps rejecting an already verified image manifest during packaging and release.
- Fixed local workspace sessions failing to recover through passkey sign-in.
- Fixed local web setup competing for port 3000 by using port 3850 for the web app.
- Fixed machine live-update subscriptions being rejected when only some requested projects were accessible.
- Fixed interrupted event delivery leaving outbox work claimed indefinitely by adding expiring claims.
- Fixed verification views losing the started session state when returning to the page.
- Fixed invalid Plans becoming difficult to manage, missing plan configuration, and database types used when adopting tasks.
- Fixed reviewed plan approval errors hiding the rule that failed.
- Fixed workflow descriptions selecting the wrong section.
- Fixed feature verification overlooking unresolved planning findings.
- Updated CLI startup and runtime diagnostics to include failure causes and development attempt logs to identify the agent session.

### Plans and previews

- Added creating a reviewed Plan from existing tasks, with task adoption applied together on approval.
- Updated implementation plans to explain intended behavior changes and group stages and design documents more clearly.
- Added UX flow previews as screen journeys and direct navigation to flows containing a single screen.

### Local setup

- Removed the project limit for local installations.
- Added a lower-cost model preselection to local welcome setup.

### Release artifacts

- Fixed release-branch builds to publish Linux AMD64 and ARM64 images and a complete CLI image manifest.
- Updated local setup documentation. Install the published CLI with `npm install -g @hey-hey/cli`; its release manifest pins the matching images.

## v1.2.0

### Local setup and graph search

- Added the graph search service, a local graph and vector-embedding store that runs memory-efficiently on your machine. Local installs need it to run.
- Added single-passkey local pairing. Setup works by name only and opens the browser with access already granted.
- Added a choice of pairing duration, including until revoked.
- Implemented local onboarding through the coding agent you already use.
- Added a local passkey login for the local app.
- Added a local source development mode.
- Added account passkey enrollment and enforcement at sign-in.
- Updated project access checks to run once per request and before every search.

### Search and context

- Added exact-match search mode.
- Added matching paragraphs to search results. This is hosted-only and relies on multivector search.
- Added a lightweight lookup of an item's title, status and type, to reduce token cost for title lookups.
- Added a cap and grouping by relationship to related items in context.
- Removed Jev context gathering and conflict judgments.
- Updated work-item creation to require a prior search.
- Fixed archived items appearing in agent context.
- Fixed graph search accepting searches without current project access.
- Fixed graph search allowing deletion of platform-owned edges.

### Evaluations

- Added naming and renaming of evaluation runs.
- Added repeated runs of a case, with results for each repeat.
- Implemented isolated workspaces for coding evals, and saved the diff the judge reviewed.
- Added each attempt's tool calls, provider sessions and full session transcripts.
- Fixed eval attempts reading items connected to their own case through search or context.

### Reports and uncertainties

- Added structured uncertainties that agents can raise. Reports show them separately from open questions.
- Added a project report history page and API.
- Added usage to feature sync reports.
- Improved report text readability.

### Proposals and diagrams

- Implemented carrying relationships over when one item replaces another.
- Added explicit transition roles to diagrams, and laid out journeys by those roles.
- Added opening a UX flow from a Mockup screen, and showing a Mockup's flow under it.
- Updated Mockup proposals to lead with the screen.
- Fixed validation and approval of Mockup work items.

### Plans

- Fixed plan stages not completing when their tasks are superseded.
- Fixed plan views showing the wrong task statuses.
- Fixed tasks created from a plan leaving that plan.

### Agents and sessions

- Added grouped permission requests on one card.
- Fixed a monitored run waiting forever on an unanswered permission prompt.
- Added review and correction of session hints, and retrieval of hints by the session that wrote them.
- Added changed files to entity conversations.
- Added filters, and the names of connected items, to the hints admin page.
- Added the terminal title being set while a run is in progress.

### Releases and infrastructure

- Implemented CLI releases that publish with a pinned image manifest.
- Updated the shared database to PostgreSQL 17.
- Updated image builds to run from any branch.
- Added a comparison of work-item type overrides with their canonical definitions.

### Fixes

- Fixed retries of an applied change set so they skip checkpoints that already completed.
- Fixed grouped feature updates conflicting with themselves.
- Fixed reply composers not clearing after a reply is sent.
- Added an empty state for empty feature requirements.
- Fixed chart labels being clipped.
- Fixed local handoff tokens being exchanged more than once.

## v1.1.0

### Future revisions and proposal review

- Added reviewing changes ahead of implementation, with completion conditions and applying the reviewed result when ready.
- Added full Diagram graphs, elements, references and layout to future revisions.
- Added ready-to-apply revisions on Project Overview, and completion and verification offers that show the full change.
- Added an Updates tab on Plans, clearer readiness stages and linked-work navigation.
- Added three-way conflict review with manual or agent-assisted resolution. Saving a resolution updates the same proposal or future.
- Updated authoring to use futures for knowledge changes delivered by a Plan. Task execution proposes ordinary updates, and conversations ask whether a change goes live now or when the work ships.
- Fixed false overlap conflicts, inconsistent readiness decisions, grouped approval errors and Diagram publication failures.
- Fixed comparisons that treated equivalent stored values as changes.
- Fixed retries re-running completed change-set operations, which could overwrite newer user edits.
- Fixed unreadable requirements comparisons, missing specialized previews, hidden proposal identity and broken conversation navigation.
- Fixed premature graph-loading errors. Updated proposals now resurface when a turn completes.

### UX flows

- Added linking multiple Mockups into one flow that documents each screen transition and the action that triggers it.
- Added reviewing a flow together with newly proposed screens, with per-screen annotations and approval or rejection.
- Added rendering of proposed and saved flows as screen journeys, using each screen's declared size, with a full-size view.
- Fixed same-group screen references, missing previews, incorrect screen sizing and misleading approval controls.
- Fixed fulfillment warnings that treated screens as implementation steps.

### Implementation planning

- Updated planning to iterate conversationally over complete Markdown plan versions, with explicit approval of the exact version to implement.
- Added saving a plan with its complete discrepancy list, shown beneath the plan, with remediations deferred until you choose.
- Fixed approvals and replies lost after a refresh, forgotten model selections and stalls after a provider switch.
- Fixed deferred planning tools being unavailable, and turns that finished without a saved plan.

### Hints

- Replaced Service-scoped implementation hints with project-scoped graph hints that connect to several items with weighted connections.
- Added agents retrieving hints for their focused work and retiring obsolete ones.
- Added a Project Admin hints list with full text, connected items and strengths.

### Agent evaluations

- Updated evaluations to run named real handlers with the same preparation as ordinary sessions, with an independent Project Assistant on/off choice.
- Updated attempts to run as inert sessions, with grading material kept out of evaluated agents' search and graph reads.
- Added per-case results, attempt conversations, retained outputs, execution details, target and judge provider-session IDs, and per-attempt costs.
- Added settled token usage by cache category.
- Fixed missing Eval navigation, rejected valid model configurations, invalid attempt conversations, stalled execution and opening evidence starting a run.

### Demo workspace

- Added setup progress and recovery after a refresh, retry on failure, and readiness checks covering all copied Feature connections.
- Updated the demo notice to a smaller bottom banner and sent ready visitors to the project's Welcome page.
- Fixed clone failures from operational identifiers and orphan session conversations, and wrong clone event identity.
- Fixed demo logout and real sign-in state interfering with normal browser use and CLI pairing.

### Dialogs

- Added a shared dialog shell with minimizing. Supported dialogs keep drafts, selections, attachments and review context across in-app navigation.

### Navigation and interface

- Fixed Open Items selection when removing other items, sessions jumping out of their parent branch, and hover previews opening late or sticking.
- Updated session labels to use conversation titles and parent names.
- Fixed iPhone Safari layout and touch targets, desktop type-navigation overflow, wasted width in expanded previews and compact Discuss selectors.
- Fixed previous-turn tool calls flashing at follow-up startup, and restored file links from changed-file diffs to the configured editor.
- Fixed attachment chips sitting away from message authors.
- Added annotation comments shown beside their targets by default, and moved the annotation toolbar.
- Updated activity chart colors and Welcome step actions for clarity.
- Updated Usage and Costs views to load only the routing session.

### Agent behavior and work-item tools

- Added default session roles to Agent Modes, and type-owned guidance for implementation, research, planning and review, replacing standalone semantic guidance.
- Fixed Agent Mode and refiner conversations switching to a generic coding agent after the first turn.
- Fixed missing changed-file reporting in Agent Mode sessions.
- Updated review to be read-only and judge delivery against governing Feature requirements and Contracts.
- Updated agents to honor explicit edit instructions within admitted scope without repeated permission requests.
- Added registered and custom work-item type keys to context and full-entity reads, and Message and Conversation context seeds.
- Updated agents to set any status the type allows, and removed the batch `edit_tasks` tool.
- Fixed clearing assignees, archive mutation results and endlessly retried workspace input without a Service.
- Added terminal and startup failure reasons in conversations, and distinguished cancellation from provider errors.

### Authorization and pairing

- Updated direct commands and protected reads to bind to the exact inputs you approved.
- Added scoped credentials on Embeddings diagnostics, and a current-project-access check before private retrieval.
- Updated search to apply project scope before ranking and pagination.
- Fixed Agent fix startup by binding the selected machine before launch.
- Fixed adding a controller removing the browser's eligibility on previously paired machines.
- Added clearer authorization-mismatch diagnostics.

### Repository import

- Added a post-import conversation that enriches reviewed Features with confirmed intent.
- Fixed reviewed candidates being rejected by CLI validation, and handoffs being treated as unanswered prompts.
- Updated repository analysis so Feature descriptions explain the capability and its boundaries.

### Project Assistant and context

- Added a Jev setting that controls every CLI use of Jev.
- Added paragraph-level relevance excerpts that keep canonical identities and full-entity access.
- Added narrowing of a loaded neighborhood to the request, falling back to the original context if judgment fails.
- Added saved provider input, gathering requests, answers and traces for diagnosis.

### Reports

- Updated report evidence to be read as shards outside the prompt, with every page required before submission.
- Added saved creation-time usage and a usage bar on terminal reports.
- Updated change-walkthrough hierarchy and source links.

### Search

- Added matching passage spans and source text to search and unified search.
- Updated Feature requirements to index as readable text instead of raw JSON.
