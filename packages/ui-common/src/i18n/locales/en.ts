/**
 * English translations - Single source of truth with full navigation
 *
 * This TypeScript file uses key constants to enable:
 * - Command+click any key to navigate to its definition
 * - Find all references to see where keys are used across the codebase
 * - Type safety and autocomplete
 * - Refactoring safety - rename keys and all usages update
 *
 * Usage: Command+click on KEYS.onboarding.subtitle below to navigate!
 */

import { KEYS } from "../keys";
import { compose, patterns } from "../compose";

export const en = {
  "workItem.versions": "Versions",
  "workItem.versionsEmpty": "This item has no upcoming versions.",
  "workItem.futureRevisions": "Future Revisions",
  "workItem.futureRevisionsEmpty": "No revisions are waiting on this item.",
  [KEYS.futureRevisionRow.waiting]: "Waiting for linked work",
  [KEYS.futureRevisionRow.ready]: "Ready to apply",
  [KEYS.futureRevisionRow.applied]: "Applied",
  [KEYS.futureRevisionRow.cancelled]: "Cancelled",
  [KEYS.futureRevisionRow.blocked]: "Not ready to apply",
  [KEYS.futureRevisionRow.checking]: "Checking readiness…",
  [KEYS.futureRevisionRow.unavailable]: "Application status unavailable",
  "changeWalkthrough.summary": "Summary",
  "changeWalkthrough.whatChanged": "What changed",
  "changeWalkthrough.explanation": "Explanation",
  "changeWalkthrough.behavioralConsequence": "Behavioral consequence",
  "changeWalkthrough.supportingChanges": "Supporting changes",
  "changeWalkthrough.noChanges": "There are no changes to walk through.",
  "changeWalkthrough.historicalRevision": "Historical revision: {{revision}}",
  "changeWalkthrough.unresolvedSource": "Unresolved source: {{reason}}",
  "changeWalkthrough.designs": "Designs",
  "changeWalkthrough.recentTasks": "Recent Tasks",
  "changeWalkthrough.diagram": "Diagram",
  "changeWalkthrough.mockup": "Mockup",
  "changeWalkthrough.inTheDesign": "In the design",
  "changeWalkthrough.showMore": "Show {{count}} more",
  "changeWalkthrough.openPreview":
    "Open {{diagram}} with {{highlighted}} highlighted",
  "changeWalkthrough.openConnectedPreview":
    "Open {{diagram}} with {{highlighted}} highlighted, connected to {{neighbours}}",
  "reviewReport.placement": "Where this fits",
  "reviewReport.placement.goal": "Goal",
  "reviewReport.placement.plan": "Plan",
  "reviewReport.placement.feature": "Feature",
  "reviewReport.placement.connectsTo": "Connects to",
  "reviewReport.assessment": "Assessment",
  "reviewReport.column.criterion": "Criterion",
  "reviewReport.column.requirement": "Requirement",
  "reviewReport.column.result": "Result",
  "reviewReport.column.evidence": "Evidence",
  "reviewReport.taskOutcome": "Task outcome: {{outcome}}",
  "reviewReport.featureRequirements":
    "Feature requirements fulfilled by this task",
  "reviewReport.featureRequirement": "{{feature}}: {{requirement}}",
  "reviewReport.result.met": "Met",
  "reviewReport.result.notMet": "Not met",
  "reviewReport.result.noEvidence": "No evidence",
  "reviewReport.criteriaMet_one": "{{met}} of {{count}} criterion met",
  "reviewReport.criteriaMet_other": "{{met}} of {{count}} criteria met",
  "reviewReport.noCriteria": "No acceptance criteria recorded",
  "reviewReport.findingCount_one": "{{count}} finding",
  "reviewReport.findingCount_other": "{{count}} findings",
  "reviewReport.questionCount_one": "{{count}} question",
  "reviewReport.questionCount_other": "{{count}} questions",
  "reviewReport.findings": "Findings",
  "reviewReport.noFindings": "No findings.",
  "reviewReport.findingNumber": "Finding {{position}}",
  "reviewReport.rating.behaviorMismatch": "Behavior Mismatch",
  "reviewReport.rating.frequency": "Frequency",
  "reviewReport.rating.productImpact": "Product Impact",
  "reviewReport.rating.correctness": "Correctness",
  "reviewReport.rating.reachability": "Reachability",
  "reviewReport.rating.impact": "Impact",
  "reviewReport.level.low": "Low",
  "reviewReport.level.medium": "Medium",
  "reviewReport.level.high": "High",
  "reviewReport.evidence": "Evidence",
  "reviewReport.correction": "Correction",
  "reviewReport.questions": "Questions",
  "reviewReport.noQuestions": "No questions.",
  "reviewReport.questionNumber": "Question {{position}}",
  "reviewReport.unrated": "Unrated",
  "reviewReport.consequence": "Consequence",
  "reviewFinding.start": "Start a Quick session from this finding",
  "reviewFinding.title": "Start a Quick session",
  "reviewFinding.finding": "Finding",
  "reviewFinding.notes": "Your notes (optional)",
  "reviewFinding.notesHeading": "My notes",
  "reviewFinding.cancel": "Cancel",
  "reviewFinding.submit": "Start session",
  "reviewFinding.checking": "Checking the reviewed session…",
  "reviewFinding.unavailable":
    "A session can't be started from this finding. The reviewed session or its work item could not be confirmed.",
  "reviewFinding.machineUnavailable":
    "The reviewed session ran on a computer that isn't paired to your account, so a session can't be started on it from here.",
  "reviewFinding.mainFolder":
    "{{service}} has no recorded place, so it will work in its main folder.",
  "reviewFinding.loadingServices": "Loading Services…",
  "reviewFinding.serviceMissing":
    "A Service of the reviewed session is no longer in this project, so a session can't be started.",
  "reviewFinding.servicesFailed": "Services could not be loaded. {{reason}}",
  "reviewFinding.workspaceChanged":
    "Where the reviewed session works has changed. Check the details above, then start again.",
  "reviewFinding.modelKept":
    "A session was already prepared for this attempt, so its model is kept. To change it, close this window and start again.",
  "reviewFinding.retryModels": "Try loading models again",
  "reviewFinding.startFailed": "The session could not be started.",
  "reviewFinding.openSession": "Open session",
  "reviewFinding.startAnother": "Start another session",
  "reviewFinding.moreActions": "More session actions",
  "reviewFinding.startedMenu": "Sessions started from this finding",
  "proposalNextStep.sessionStarted": "Session started",
  "proposalNextStep.conversationStarted": "Conversation started",
  "proposalNextStep.startedUnavailable":
    "Could not check whether something was already started from this proposal.",
  "proposalNextStep.itemUnavailable": "Could not load the new item.",
  "proposalNextStep.checkFailed":
    "Could not check the item before starting a session.",
  "startValidation.title": "Start validation",
  "startValidation.description":
    "An agent prepares a walkthrough of the finished work, and you check it in your running app.",
  "startValidation.checkingComputers": "Checking your computers…",
  "startValidation.starting": "Starting validation…",
  "startValidation.startFailed": "Validation could not be started.",
  "startValidation.modelKept":
    "This session already has a model, so it is kept. To choose another, start a new validation.",
  "startValidation.retryModels": "Try loading models again",
  "startValidation.cancel": "Cancel",
  "startValidation.submit": "Start",
  "startValidation.retry": "Try again",
  "startValidation.notStarted": "Validation hasn't started",
  "startValidation.notStartedDetail":
    "Start it to get a walkthrough of the finished work.",
  "startValidation.targetMissing":
    "This session doesn't say what it validates, so its walkthrough can't be shown. Start a new validation from the Task.",
  "followUpSession.title_one": "Discuss 1 follow-up",
  "followUpSession.title_other": "Discuss {{count}} follow-ups",
  "followUpSession.workOn": "Work on",
  "followUpSession.chooseTask":
    "These follow-ups come from different Tasks. Choose the one the session works on.",
  "followUpSession.loadingTask": "Loading Task…",
  "followUpSession.taskUnavailable": "This Task can't be read",
  "followUpSession.notes": "Your notes (optional)",
  "followUpSession.notesHeading": "My notes",
  "followUpSession.cancel": "Cancel",
  "followUpSession.submit": "Discuss",
  "followUpSession.checking": "Checking the session that ran this Task…",
  "followUpSession.unavailable":
    "A session can't be started on this Task. The session that ran it, the Task, or the computer to use could not be confirmed.",
  "followUpSession.machineUnavailable":
    "The session that ran this Task used a computer that isn't paired to your account, so a session can't be started on it from here.",
  "followUpSession.mainFolder":
    "{{service}} has no recorded place, so it will work in its main folder.",
  "followUpSession.loadingServices": "Loading Services…",
  "followUpSession.serviceMissing":
    "A Service of this Task is no longer in this project, so a session can't be started.",
  "followUpSession.servicesFailed": "Services could not be loaded. {{reason}}",
  "followUpSession.workspaceChanged":
    "Where the session that ran this Task works has changed. Check the details above, then start again.",
  "followUpSession.modelKept":
    "A session was already prepared for this attempt, so its model is kept. To change it, close this window and start again.",
  "followUpSession.retryModels": "Try loading models again",
  "followUpSession.startFailed": "The session could not be started.",
  "diagramCloseup.moreConnections_one": "+{{count}} more connection",
  "diagramCloseup.moreConnections_other": "+{{count}} more connections",
  [KEYS.externalRecords.startDiscussion]: "Start a discussion",
  [KEYS.externalRecords.searching]: "Searching…",
  "testRun.sessionTitle": "Run Test · {{name}}",
  "testRun.resultUnavailable": "Could not load the latest Test result.",
  "testRun.endedWithoutReport": "This run ended without saving a Test report.",
  "testRun.reportCheckUnavailable":
    "Could not check whether this run saved a Test report.",
  "testRun.machine": "Machine",
  "testRun.machineUnavailable": "Connect a machine to run this Test.",
  "testRun.runsWith": "Runs with",
  "testRun.runsWithNote":
    "Starts on this machine's default. Change it before running if you want a different agent.",
  "testRun.limitsUnavailable":
    "Could not read which agents Test runs allow, so none are offered.",
  "testRun.limitsRetry": "Try again",
  "testRun.guidance": "Run guidance (optional)",
  "testRun.start": "Run",
  "testRun.started": "Run started",
  "testRun.checkBeforeRun": "Check before running",
  "testRun.changedItem": "Changed: {{label}}",
  "testRun.scriptOlder": "The script came from Test version {{version}}.",
  "testRun.scriptUnknown": "The script's source wording could not be verified.",
  "testRun.scriptUsed": "Script",
  "testRun.scriptFound": "Used the script already there",
  "testRun.scriptBroughtOver": "Brought over from its recorded commit",
  "testRun.scriptWritten": "Written by this run",
  "testRun.scriptNotSaved": "Not saved to a branch",
  "testRun.scriptCommitted": "Commit {{commit}}",
  "testRun.reviewFirst": "Review the Test first",
  "testRun.regenerateAndRun": "Regenerate the script and run",
  "testRun.testsCheckingThis": "Tests that check this item",
  "testRun.upToDate": "Up to date",
  "testRun.openUpdate": "Open Test update",
  "testRun.openTest": "Open Test",
  "testRun.needsReview": "Needs review",
  "testRun.scriptBehind": "Script out of date",
  "testRun.leaveOut": "Leave out of this run",
  "testRun.behindTitle": "Tests are behind",
  "testRun.behindExplanation":
    "Choose how this run handles the affected Tests. A Test left out takes precedence over script regeneration.",
  "testRun.saveFailed": "Could not save the Test run choices.",
  "testRun.decisionsSaved": "Choices saved",
  "testRun.applyChoices": "Apply to affected Tests",
  "testRun.confirm": "Confirm it still holds",
  "testRun.update": "Update Test",
  "testRun.runAnyway": "Run anyway",
  "testRun.regenerated": "Regenerated the script and ran",
  "testRun.choseRunAnyway": "Run by choice: Run anyway",
  "testRun.openSession": "Open run session",
  "testRun.launchFailed": "Could not start the Test run.",
  "testRun.target": "Target",
  "testRun.guidanceUsed": "Run guidance",
  "testRun.version": "Test version",
  "testRun.failure": "Failure reason",
  "testRun.setupMissing": "What needs setting up",
  "testRun.outcomeSetupNeeded": "Setup needed",
  "testRun.stepPassed": "Passed",
  "testRun.stepFailed": "Failed",
  "testRun.stepNotRun": "Did not run",
  "testRun.evidence": "Evidence",
  "testRun.media": "Video and screenshots",
  "testRun.mediaVideo": "Video",
  "testRun.mediaScreenshot": "Screenshot",
  "testRun.mediaElsewhere": "Available on the computer that ran this Test.",
  "testRun.mediaNoLongerAvailable": "No longer available",
  "testRun.mediaNotSaved": "Could not be saved",
  "testRun.mediaOpenLarger": "Open larger",
  "testRun.mediaOpenFileLarger": "Open {{fileName}} larger",
  "testRun.mediaPosition": "{{kind}} · {{position}} of {{total}}",
  "testRun.mediaPrevious": "Previous",
  "testRun.mediaNext": "Next",
  "testRun.checkedByPerson": "Checked by {{name}} · {{when}}",
  "testRun.checkedByPersonUnnamed": "Checked by a person · {{when}}",
  "testRun.checkedByAgent": "Run by an agent",
  "testRun.checkedByAPerson": "Checked by a person",
  "testRun.failedStep": "Went wrong at step",
  "testRun.requirementsInDoubt": "Requirements in doubt",
  "testRun.history": "Past runs",
  "testRun.historyEmpty": "This Test has not run yet.",
  "testRun.historyLoadOlder": "Load older runs",
  "testRun.historyOlderUnavailable": "Could not load older runs.",
  "testRun.historyPassed": "Passed",
  "testRun.historyFailed": "Failed",
  "testRun.historySetupNeeded": "Setup needed",
  "testRun.historyTarget": "Ran against {{target}}",
  "testRun.historyNoTarget": "Reached no target",
  "testRun.historyVersion": "Test version {{version}}",
  "testRun.olderVersion": "Older Test version",
  "testRun.openReport": "Test report",
  "testSuite.resultLoading": "Loading the suite result…",
  "testSuite.resultUnavailable": "Could not load the suite result.",
  "testPage.tabTest": "Test",
  "testPage.tabSuite": "Suite",
  "testPage.tabRuns": "Runs",
  "testPage.run": "Run",
  "testPage.runWithOthers": "Run with others",
  "testPage.runTooltip": "Run this Test on its own",
  "testPage.runWithOthersTooltip":
    "Set up a Test monitor with this Test chosen",
  "testPage.suiteRunTooltip": "Set up a Test monitor with this suite chosen",
  "testPage.running": "Running",
  "testPage.neverRun": "Never run",
  "testPage.latestPassed": "Passed · {{when}}",
  "testPage.latestFailed": "Failed · {{when}}",
  "testPage.latestSetupNeeded": "Setup needed · {{when}}",
  "testPage.latestLoading": "Loading result…",
  "testPage.scriptNone": "No script yet",
  "testPage.scriptCurrent": "Up to date",
  "testPage.scriptBehind": "Script out of date",
  "testPage.status": "Status",
  "testPage.reviewBanner": "Something this Test checks has changed",
  "testPage.reviewBannerHint":
    "Check whether the steps and expected outcome still hold. Until then, a result from this Test may not prove the current wording.",
  "testPage.scriptBanner": "The script is out of date",
  "testPage.regenerate": "Regenerate script",
  "testPage.checksTitle": "What this Test checks",
  "testPage.checksHint":
    "If any of these change, this Test is marked for review.",
  "testPage.addCheck": "Add an item to check",
  "testPage.scriptTitle": "Script",
  "testPage.scriptEmpty":
    "No script yet. The first run writes one from these steps and commits it to the project's repository.",
  "testPage.scriptFile": "File",
  "testPage.scriptMadeFrom": "Made from",
  "testPage.scriptMadeFromCurrent": "Test version {{version}} (current)",
  "testPage.scriptMadeFromOlder": "Test version {{version}} (older)",
  "testPage.scriptMadeFromUnknown": "Could not be verified",
  "testPage.scriptCommit": "Commit",
  "testPage.runDialogTitle": "Run “{{name}}”",
  "testPage.checkBeforeRunTitle": "Before you run “{{name}}”",
  "testPage.cancel": "Cancel",
  "testPage.close": "Close",
  "testPage.latestFailure": "Latest failure",
  "testPage.monitorFailed": "Could not set up the Test monitor.",
  "testPage.openMonitor": "Open the monitor",
  "testSuite.testsTitle": "Tests",
  "testSuite.capacityFull":
    "This suite is full. Add new Tests to another suite.",
  "testSuite.capacityExceeded":
    "Showing the first {{limit}} of {{total}} Tests.",
  "testSuite.testsHint": "In the order a run takes them.",
  "testSuite.testsEmpty": "This suite has no Tests yet.",
  "testSuite.testsUnavailable": "Could not load this suite's Tests.",
  "testSuite.suiteTag": "Suite",
  "testSuite.testCount_one": "{{count}} Test",
  "testSuite.testCount_other": "{{count}} Tests",
  "testSuite.chipPassed": "Passed · all {{total}} passed",
  "testSuite.chipFailed": "Failed · {{failed}} failed",
  "testSuite.chipFailedNotRun":
    "Failed · {{failed}} failed, {{notRun}} not run",
  "testSuite.chipIncomplete": "{{notRun}} of {{total}} not run",
  "testSuite.chipSetupNeeded": "Setup needed · {{setupNeeded}} need setup",
  "testSuite.chipSetupNeededNotRun":
    "Setup needed · {{setupNeeded}} need setup, {{notRun}} not run",
  "testSuite.chipEmpty": "No Tests to run",
  "testSuite.runsEmpty": "This suite has not run yet.",
  "testSuite.runsUnavailable": "Could not load this suite's runs.",

  "projectNavigation.overview": "Overview",
  "projectNavigation.sessions": "Sessions",
  "projectNavigation.work": "Work",
  "projectNavigation.proposals": "Proposals",
  "projectNavigation.knowledge": "Knowledge",
  "projectNavigation.settings": "Settings",
  "projectNavigation.admin": "Admin",
  "projectNavigation.help": "Help",
  "proposals.subTabs.standard": "Standard",
  "proposals.subTabs.futureRevisions": "Future Revisions",
  "proposals.subTabs.noFutureRevisions": "There are no future revisions",
  "openItems.rename.action": "Rename",
  "openItems.rename.heading": "Rename conversation",
  "openItems.rename.title": "Conversation title",
  "openItems.rename.help": "Use 3–80 characters.",
  "openItems.rename.cancel": "Cancel",
  "openItems.rename.save": "Save",
  "openItems.rename.retry": "Try again",
  "openItems.rename.review": "Review latest title",
  "openItems.rename.latest": "Latest title: {{title}}",
  "openItems.rename.read":
    "Could not load this conversation. Please try again.",
  "openItems.rename.failed":
    "Could not rename this conversation. Your entered name is retained. Please try again.",
  "openItems.rename.conflict":
    "This conversation was renamed while you were editing. Review the latest title before saving your draft again.",
  "openItems.rename.refresh":
    "The conversation was renamed, but its Open Items label could not be updated. Try again to update the label.",

  "proposals.existingPlan.existingTask": "Existing task",
  "proposals.existingPlan.loading": "Loading task…",
  "proposals.existingPlan.readFailed": "Could not read this task.",
  "proposals.existingPlan.unavailable": "This task is unavailable.",
  "proposals.existingPlan.deliveryOrder": "Stages in delivery order",
  "proposals.existingPlan.prerequisites": "Explicit task prerequisites",
  "proposals.existingPlan.orderIsNotDependency":
    "Stage and task list order do not imply task dependencies.",
  "proposals.existingPlan.noPrerequisites": "No task prerequisites declared.",
  "proposals.existingPlan.dependsOn": "Depends on",
  "proposals.existingPlan.parentFeature": "Parent Feature",
  "proposals.existingPlan.resultUnavailable":
    "Adoption completed, but its Plan link is unavailable.",
  "proposals.existingPlan.approve": "Approve",
  "changes.title": "Changes",
  "changes.service": "Service",
  "changes.task": "Task",
  "changes.feature": "Feature",
  "changes.commitStatus": "Commit status",
  "changes.place": "Branch or worktree",
  "changes.placeNotRecorded": "Branch not recorded",
  "changes.placeDetached": "Detached",
  "changes.placeGroupNotRecorded": "Not recorded",
  "changes.groupBy": "Group by",
  "changes.groupByNone": "None",
  "changes.groupByPlace": "Branch or worktree",
  "changes.groupRecordCount": "{{count}} records",
  "changes.all": "All",
  "quickAccess.title": "Quick access",
  "quickAccess.work": "Work",
  "quickAccess.workType": "Work type",
  "quickAccess.changes": "Changes",
  "quickAccess.sessions": "Sessions",
  "quickAccess.usage": "Usage",
  "quickAccess.noChanges": "No changes recorded yet.",
  "quickAccess.openPage": "Open the {{page}} page ›",
  "quickAccess.noSessions": "No sessions yet.",
  "quickAccess.sessionsLoadFailed": "Unable to load sessions.",
  "quickAccess.conversation": "Conversation",
  "quickAccess.running": "Running",
  "changes.committed": "Committed",
  "changes.uncommitted": "Uncommitted",
  "changes.approximate": "Approximate",
  "changes.loading": "Loading\u2026",
  "changes.loadFailed": "Unable to load changes.",
  "changes.empty": "No changes match these filters.",
  "changes.previous": "Previous",
  "changes.next": "Next",
  "changes.close": "Close",
  "changes.contextUnavailable": "Context unavailable",
  "changes.subtitle": "What coding agents changed, newest first",
  "changes.exact": "Exact",
  "changes.approximateHint": "Another change may have landed in the same lines",
  "changes.versionsNotRecorded": "Versions not recorded",
  "changes.pageRange": "{{from}}\u2013{{to}}",
  "changes.viewSession": "View session",
  "changes.commitHashTooltip": "Git commit hash: {{hash}}",
  "changes.bulkCommit.button": "Commit changes",
  "changes.commitAgent.title": "Commit changes",
  "changes.commitAgent.lead":
    "An agent reads the changed files in this checkout, groups them into commits, and tags each commit with the task and agent session it most likely belongs to.",
  "changes.commitAgent.machineHeading": "Machine and commit agent",
  "changes.commitAgent.placeHeading": "Branch / worktree",
  "changes.commitAgent.placeLabel": "Choose one branch or one worktree",
  "changes.commitAgent.placeBranch": "Branch: {{branch}}",
  "changes.commitAgent.placeWorktree": "Worktree: {{branch}}",
  "changes.commitAgent.noPlaces": "No branch is checked out on this machine.",
  "changes.commitAgent.placeUnavailable":
    "{{place}} is not available on this machine. Choose where to commit instead.",
  "changes.commitAgent.placesLoadFailed":
    "Unable to load the branches and worktrees on this machine.",
  "changes.commitAgent.recordCount_one": "{{count}} uncommitted change record",
  "changes.commitAgent.recordCount_other":
    "{{count}} uncommitted change records",
  "changes.commitAgent.sessionCount_one": "{{count}} session",
  "changes.commitAgent.sessionCount_other": "{{count}} sessions",
  "changes.commitAgent.hint": "{{records}} from {{sessions}} are on {{place}}.",
  "changes.commitAgent.hintNote":
    "The agent uses them to attribute commits. It also commits changed files no record names.",
  "changes.commitAgent.instructionsHeading":
    "Instructions for the commit agent",
  "changes.commitAgent.optional": "Optional",
  "changes.commitAgent.instructionsPlaceholder":
    "For example: keep the generated OpenAPI client in its own commit.",
  "changes.commitAgent.instructionsHelp":
    "Can change how work is grouped and which files are included. Ignored files and credentials are never committed, and nothing is pushed.",
  "changes.commitAgent.cancel": "Cancel",
  "changes.commitAgent.start": "Start commit",
  "changes.commitAgent.startFailed":
    "The commit could not be started: {{reason}}",
  "changes.commitAgent.sessionTitle": "Commit changes on {{place}}",
  "changes.commitAgent.resultsTitle": "Commit results",
  "changes.commitAgent.resultsSummary":
    "Machine: {{machine}} · {{place}} · {{commits}}",
  "changes.commitAgent.commitCount_one": "{{count}} commit",
  "changes.commitAgent.commitCount_other": "{{count}} commits",
  "changes.commitAgent.failed": "The commit did not finish.",
  "changes.commitAgent.noCommitsYet": "No commits yet.",
  "changes.commitAgent.noCommits": "No commits were made.",
  "changes.commitAgent.unlinkedHeading": "Committed without a commit link",
  "changes.commitAgent.unlinkedReason": "Its files have no pending changes.",
  "changes.commitAgent.column.commit": "Commit",
  "changes.commitAgent.column.attribution": "Task / session",
  "changes.commitAgent.column.records": "Records",
  "changes.commitAgent.tag.task": "Task",
  "changes.commitAgent.tag.session": "Session",
  "changes.commitAgent.noMatch": "No likely match",
  "changes.commitAgent.recordsCleared": "{{count}} cleared",
  "changes.commitAgent.alreadyInHistory": "Already in history",
  "changes.commitAgent.leftHeading": "Left uncommitted",
  "changes.commitAgent.left.record": "Record",
  "changes.commitAgent.left.file": "File",
  "changes.commitAgent.left.recordUntitled":
    "Change record {{id}} (title unavailable)",
  "changes.commitAgent.refused.heading": "Commands the machine refused",
  "changes.commitAgent.refused.reason": "Refused: {{reason}}",
  "changes.commitAgent.closeHelp":
    "Closing or minimizing this does not stop the commit. Results stay available under Commit requests on the Changes page.",
  "changes.commitAgent.close": "Close",
  "changes.commitAgent.statusLoadFailed":
    "Unable to check this commit's status.",
  "changes.commitAgent.checkAgain": "Check again",
  "changes.commitAgent.requestStarted": "Started {{time}} · {{detail}}",
  "changes.commitAgent.requestRunning": "{{commits}} so far",
  "changes.commitAgent.requestDone":
    "{{commits}} · {{records}} records cleared · {{left}} left uncommitted",
  "changes.commitAgent.requestsLoadFailed": "Unable to load commit requests.",
  "changes.commitAgent.requestsEmpty": "No commit requests yet.",
  "changes.tabs.records": "Change records",
  "changes.tabs.commitRequests": "Commit requests",
  "changes.commitAgent.status.running": "Running",
  "changes.commitAgent.status.done": "Done",
  "changes.commitAgent.status.failed": "Failed",
  "changes.commitAgent.view": "View",
  "changes.commitAgent.retry": "Retry",
  "changes.commitAgent.unknownMachine": "Unknown machine",
  "changes.commitExistingTooltip":
    "Committed outside Hey Hey, linked by the commit agent: {{hash}}",
  "changes.fileCount_one": "{{count}} file",
  "changes.fileCount_other": "{{count}} files",
  "changes.editCount_one": "{{count}} edit",
  "changes.editCount_other": "{{count}} edits",
  "changes.fileEditSummary": "{{files}}, {{edits}}",
  "changes.clearService": "Clear Service filter",
  "changes.clearTask": "Clear task filter",
  "changes.clearFeature": "Clear feature filter",
  "changes.retry": "Retry",
  "changes.dialogContext":
    "{{service}} \u00b7 Before \u2192 after this edit \u00b7 {{time}}",
  "changes.dialogHeading": "This edit can't be shown right now.",
  "changes.reason.offline":
    "The computer that ran this session is offline. The record stays in the list; open it again once that computer is connected.",
  "changes.reason.tooLarge": "This file is too large to show here.",
  "changes.reason.versionsGone":
    "The saved versions of this file can no longer be read on the computer that ran the session.",
  "changes.reason.notInRecord":
    "This edit is not part of the session's recorded changes.",
  "changes.reason.denied":
    "Access to the computer that ran this session was denied.",
  "changes.reason.sessionUnavailable": "The session could not be loaded.",
  "changes.reason.generic": "Something went wrong reading this edit.",

  "localLogin.title": "Welcome back",
  "localLogin.note": "Use your passkey to continue where you left off.",
  "localLogin.continuing": "Continuing where you left off…",
  "localLogin.signIn": "Sign in with passkey",
  "localLogin.failed": "Passkey sign-in failed. Please try again.",
  "localLogin.unsupported":
    "This browser does not support passkeys. Open Hey Hey in a browser that supports passkeys.",

  "localSetup.pairing.title": "Create your passkey",
  "localSetup.pairing.purpose":
    "A passkey adds a bit of extra security to Hey Hey on this computer. Your browser will ask you to approve it once.",
  "localSetup.pairing.purposeDesktop":
    "A passkey adds a bit of extra security to Hey Hey on this computer. Your computer will ask you to approve it once.",
  "localSetup.pairing.privacy":
    "Hey Hey runs locally, no data leaves this computer.",
  "localSetup.pairing.computer": "This computer",
  "localSetup.pairing.agents.heading": "Coding agents found on this computer",
  "localSetup.pairing.agents.claude": "Claude Code",
  "localSetup.pairing.agents.codex": "Codex",
  "localSetup.pairing.agents.opencode": "OpenCode",
  "localSetup.pairing.agents.antigravity": "Antigravity",
  "localSetup.pairing.agents.installed": "Installed",
  "localSetup.pairing.agents.notFound": "Not found",
  "localSetup.pairing.agents.checkFailed": "Couldn't check",
  "localSetup.pairing.agents.noneFound":
    "No coding agents were found. Install Claude Code, Codex or OpenCode, then run heyhey local again.",
  "localSetup.pairing.agents.unreported":
    "This page didn't receive the list of coding agents. Run heyhey local again to see them.",
  "localSetup.pairing.technical.heading": "Technical details",
  "localSetup.pairing.technical.os": "Operating system",
  "localSetup.pairing.technical.cliVersion": "CLI version",
  "localSetup.pairing.technical.fingerprint": "Key fingerprint",
  "localSetup.pairing.technical.account": "Account",
  "localSetup.pairing.technical.organization": "Organization",
  "localSetup.pairing.technical.passkeyName": "Passkey name",
  "localSetup.pairing.permission":
    "This browser can use this computer until you revoke access.",
  "localSetup.pairing.preparing": "Getting ready…",
  "localSetup.pairing.createPasskey": "Create passkey",
  "localSetup.pairing.tryAgain": "Try creating passkey again",
  "localSetup.pairing.cancel": "Cancel",
  "localSetup.pairing.returning.title": "Reconnect this computer",
  "localSetup.pairing.returning.purpose":
    "You've set up Hey Hey on this computer before. Use the passkey you created then to reconnect it. Your projects and work are still here.",
  "localSetup.pairing.returning.note":
    "This computer was set up before. You'll be asked for the passkey you created then.",
  "localSetup.pairing.returning.usePasskey": "Use your passkey",
  "localSetup.pairing.terminalConfirmation":
    "After the passkey step, confirm once in the terminal where heyhey local is running.",
  "localSetup.repair.explanation":
    "You've set up Hey Hey on this computer before, but we can't use that passkey here. Repair sets up a new passkey for this computer and keeps all your projects and work.",
  "localSetup.repair.action": "Repair",
  "localSetup.repair.confirmInTerminal":
    "Confirm the repair in the terminal where heyhey local is running. This page continues on its own.",
  "localSetup.repair.declined":
    "The repair was cancelled in the terminal. Nothing was changed.",
  "localSetup.repair.completed":
    "The repair is done. Create a new passkey for this computer; your projects and work are still here.",
  "desktopBridge.connect": "Connect this computer",
  "desktopBridge.openBrowser": "Continue in your browser",
  "desktopBridge.actionFailed":
    "Hey Hey could not connect this computer. Try again.",
  "desktopBridge.confirm": "Confirm pairing in the Hey Hey app.",
  "desktopBridge.confirmRepair": "Confirm repair in the Hey Hey app.",
  "desktopBridge.connecting": "Waiting for the Agent Bridge on this computer.",
  "desktopBridge.statusUnavailable":
    "Hey Hey can't tell whether this computer is connected.",
  "desktopBridge.title": "Agent Bridge on this computer",
  "desktopBridge.reopen": "Reopen Hey Hey and try again.",
  "desktopBridge.connectionFailed":
    "This computer did not connect. Try connecting again.",
  "desktopBridge.repairCancelled": "Repair was cancelled. Your data was kept.",
  "desktopBridge.agentsNoneFound":
    "No supported coding agents were found on this computer.",
  "desktopBridge.agentsUnavailable":
    "The list of coding agents is unavailable.",
  "localSetup.progress.confirmInTerminal":
    "Your passkey worked. Now confirm in the terminal where heyhey local is running, and keep it open.",
  "localSetup.progress.title": "Connecting your computer",
  "localSetup.progress.explanation":
    "Hey Hey is getting set up on this computer.",
  "localSetup.progress.explanationDesktop":
    "Hey Hey is getting set up on this computer, waiting for the Agent Bridge.",
  "localSetup.progress.terminalHint":
    "If your terminal asks you to confirm, confirm it there. Keep it open.",
  "localSetup.progress.failed":
    "The computer has not connected yet. Keep heyhey local running in your terminal. If it stopped or reported an error, run heyhey local again; your projects and work are kept.",
  "localSetup.progress.retry": "Check connection",
  "localSetup.progress.rejected":
    "Pairing was declined or could not be completed. Run heyhey local again to start a new pairing. Your projects and work are kept.",
  "localSetup.progress.expired":
    "This pairing expired before it finished. Run heyhey local again to start a new pairing. Your projects and work are kept.",
  "localSetup.progress.unavailable":
    "This pairing is no longer available. Run heyhey local again to start a new pairing. Your projects and work are kept.",
  "onboarding.local.runtimeUnavailable":
    "The saved runtime is unavailable on this computer. Restore that provider to resume onboarding.",
  "onboarding.runtime.ownPlanGuidance":
    "Choose which machine and model will run onboarding. It uses your own coding plan; a low-cost model is enough.",
  "onboarding.runtime.loading": "Preparing your project…",
  "onboarding.runtime.projectUnavailable":
    "Your setup project is unavailable. Run heyhey local again to resume setup.",
  "onboarding.local.loadFailed": "We couldn't load your onboarding session.",
  "onboarding.local.connected": "Connected",
  "newOrgLanding.projectHeading": "Setting up {{project}}",
  "newOrgLanding.stepper.back": "Back",
  "newOrgLanding.stepper.next": "Next",
  "newOrgLanding.stepper.count": "Step {{step}} of {{total}}",
  "newOrgLanding.advance.start": "Start setting up your project",
  "common.retry": "Try again",
  "common.retrying": "Trying again…",
  "usageTrends.title": "Usage Trends",
  "usageTrends.from": "From",
  "usageTrends.to": "To",
  "usageTrends.groupBy": "Group by",
  "usageTrends.granularity.day": "Day",
  "usageTrends.granularity.week": "Week",
  "usageTrends.granularity.month": "Month",
  "usageTrends.reportKind": "Report kind",
  "usageTrends.kind.RESEARCH": "Research",
  "usageTrends.kind.IMPLEMENTATION": "Implementation",
  "usageTrends.kind.REVIEW": "Review",
  "usageTrends.provider": "Provider",
  "usageTrends.model": "Model",
  "usageTrends.effort": "Effort",
  "usageTrends.unknown": "Unknown",
  "usageTrends.weekOf": "Week of {{date}}",
  "usageTrends.scope":
    "{{count}} unique executions \u00b7 all matching \u00b7 no sampling \u00b7 UTC",
  "usageTrends.approximate":
    "Figures are approximate. Each execution is measured when its last report was written, so they are meant for comparing periods, not as exact usage.",
  "usageTrends.noCompleteMeasurements":
    "No matching execution has a complete measurement yet, so averages are not available. Counts and totals below show what was measured.",
  "usageTrends.avgTokens": "Average tokens per execution",
  "usageTrends.inputShort": "input",
  "usageTrends.outputShort": "output",
  "usageTrends.avgToolCalls": "Average tool calls per execution",
  "usageTrends.measuredTotals": "Measured totals",
  "usageTrends.totalInput": "Input tokens: {{value}}",
  "usageTrends.totalCache":
    "incl. cache read {{read}}, cache creation {{creation}}",
  "usageTrends.totalOutput": "Output tokens: {{value}}",
  "usageTrends.totalToolCalls": "Tool calls: {{value}}",
  "usageTrends.coverage": "Complete measurements",
  "usageTrends.completeOf": "{{complete}} of {{total}}",
  "usageTrends.partialUnavailable":
    "{{partial}} partial \u00b7 {{unavailable}} unavailable",
  "usageTrends.tokenChart": "Average tokens per execution",
  "usageTrends.toolChart": "Average tool calls per execution",
  "usageTrends.input": "Input",
  "usageTrends.output": "Output",
  "usageTrends.toolCallsLabel": "Tool calls",
  "usageTrends.bucket": "Period",
  "usageTrends.completeMatching": "Complete / matching",
  "usageTrends.avgInput": "Avg input",
  "usageTrends.avgOutput": "Avg output",
  "usageTrends.avgToolCallsShort": "Avg tool calls",
  "usageTrends.footnote":
    "Averages use the {{count}} executions with complete measurements. Partial and unavailable executions are counted above but excluded from averages. Input includes cached tokens.",
  "usageTrends.invalidPeriod": "Choose a start date on or before the end date.",
  "usageTrends.error": "Usage trends could not be loaded.",
  "usageTrends.empty":
    "No agent executions with usage measurements match this period and these filters.",
  "approvalSettings.type": "Type",
  "approvalSettings.featureContent": "Feature content changed",
  "approvalSettings.topLevel": "At top level",
  "approvalSettings.authoringTool": "Authoring operation",

  "approvalSettings.retry": "Try again",
  "approvalSettings.ruleCount": "Rules",
  "approvalSettings.user": "User",
  "approvalSettings.agent": "Agent",
  "approvalSettings.createAction": "Create",
  "approvalSettings.updateAction": "Update",
  "approvalSettings.deleteAction": "Delete",
  "approvalSettings.statusOnly": "Status only",
  "approvalSettings.contentChange": "Content changes",

  "approvalSettings.priority": "Global priority",
  "approvalSettings.projectSource": "Project configuration",
  "approvalSettings.fixedSource": "Built-in \u00b7 Fixed",
  "approvalSettings.fixedRow":
    "Always requires exactly {{count}} human approval(s). The project's approval setting does not change it.",
  "approvalSettings.builtin": "Built-in",
  "approvalSettings.tabs": "Approval rule sections",
  "approvalSettings.projectRulesTab": "Project rules",
  "approvalSettings.builtinRulesTab": "Built-in rules",
  "approvalSettings.builtinIntro":
    "These rules come with Hey Hey and are locked.",
  "approvalSettings.fixedCounts": "Fixed approval counts",
  "approvalSettings.fixedCountsHelp":
    "The number of human approvals is set by Hey Hey. The project approval setting does not change it.",
  "approvalSettings.standardDefaults": "Standard defaults",
  "approvalSettings.standardDefaultsHelp":
    "Built-in rules that apply when no project rule matches.",
  "approvalSettings.any": "Any",
  "approvalSettings.immediate": "Apply immediately",
  "approvalSettings.count": "Human approvals",
  "approvalSettings.credit": "Allow eligible user proposer approval",
  "approvalSettings.yes": "Yes",
  "approvalSettings.no": "No",
  "approvalSettings.loadError": "Could not load approval settings.",
  "approvalSettings.loading": "Loading approval settings",
  "approvalSettings.defaultGroup": "Default \u00b7 All types",
  "approvalSettings.title": "Approval rules",
  "approvalSettings.intro":
    "Choose when changes apply immediately and when people review them.",
  "approvalSettings.restore": "Restore defaults",
  "approvalSettings.orderHelp":
    "Rules are checked in priority order and the first matching rule wins. Priority numbers run across both tabs: fixed built-in rules first, then your project rules, then the remaining built-in rules. Restore defaults replaces your project rules only; built-in rules never change.",
  "approvalSettings.refreshError": "Could not refresh settings.",
  "approvalSettings.conflict":
    "Someone saved newer settings. Review the latest settings before changing them.",
  "approvalSettings.reviewLatest": "Review latest settings",
  "approvalSettings.groups": "Rule groups",
  "approvalSettings.unknownGroup":
    "This type is no longer in the registry. Choose another group.",
  "approvalSettings.add": "Add rule",
  "approvalSettings.historical": "Unavailable type",
  "approvalSettings.fallback": "When no rule matches",
  "approvalSettings.proposalRequired": "Proposal required",
  "approvalSettings.noProposal": "No proposal required",
  "approvalSettings.permissionHelp":
    "Only governance managers can edit. Agent authorship earns no human approval. Immediate changes retain a proposal audit record.",
  "approvalSettings.author": "Author",
  "approvalSettings.action": "Action",
  "approvalSettings.change": "Changes",
  "approvalSettings.delete": "Delete rule",
  "approvalSettings.outcome": "Outcome",
  "approvalSettings.review": "Require human approval",

  "workItemType.status.new": "New status name",
  "workItemType.status.add": "Add status",
  "workItemType.status.suggest": "Suggest statuses",
  "workItemType.status.remove": "Remove status",
  "workItemType.status.moveUp": "Move status up",
  "workItemType.status.moveDown": "Move status down",
  "workItemType.status.meaning": "Meaning for status {{position}}",
  "workItemType.status.selectMeaning": "Select meaning",
  "workItemType.status.meaningCompleted": "Completed",
  "workItemType.status.meaningCancelled": "Cancelled",
  "workItemType.status.meaningInProgress": "In progress",
  "workItemType.status.meaningCustom": "Custom",
  "workItemType.status.customMeaning": "Custom meaning for status {{position}}",
  "workItemType.status.customMeaningPlaceholder": "In your own words",
  "workItemType.status.noteCompleted": "Counts as finished",
  "workItemType.status.noteCancelled": "Counts as finished, not completed",
  "workItemType.status.noteInProgress": "Counts as active work",
  "workItemType.status.name": "Status {{position}}",
  "workItemType.status.start": "New items start here",
  "workItemType.status.columnName": "Name",
  "workItemType.status.columnMeaning": "Meaning",
  "workItemType.status.columnCustomMeaning": "Custom meaning",
  "workItemType.status.reserved": "Reserved by the platform",
  "workItemType.status.reservedArchived": "Archived is always available.",
  "workItemType.status.reservedSuperseded":
    "Superseded is applied only when a replacement is approved. It cannot be renamed, removed, chosen as the starting status or set manually.",
  "workItemType.status.existingItems":
    "Existing items keep their current statuses.",
  "workItemType.status.invalidNames":
    "Give every status a unique name other than Archived or Superseded.",
  "workItemType.status.meaningRequired":
    "Every status needs a meaning. Choose Completed, Cancelled, In progress or Custom for: {{names}}.",
  "workItemType.status.required": "Add at least one status.",
  "workItemType.status.resolveError": "Could not resolve statuses. Try again.",
  "demo.start.checking": "Checking for your demo…",
  "demo.start.resumeError":
    "We couldn't check for your demo. Please try again.",
  "demo.start.retry": "Try again",
  "demo.consent.title": "Your own private demo",
  "demo.consent.intro":
    "Explore and edit a temporary copy of an already-set-up project. Your changes stay in your copy.",
  "demo.consent.inactivity":
    "Your demo stays active while you use it and expires after two hours of inactivity.",
  "demo.consent.agents":
    "Browse straight away. To run agents, pair your own CLI and use your model provider.",
  "demo.consent.accept":
    "I accept the <terms>demo terms</terms> and <agentBridge>Agent Bridge acknowledgment</agentBridge>",
  "demo.consent.botCheck": "Bot check",
  "demo.consent.botCheckUnavailable":
    "The bot check couldn't be loaded, so a demo can't be started right now. Please try again later.",
  "demo.consent.start": "Start my demo",
  "demo.consent.signsOutWarning":
    "You're signed in to your Hey Hey account. Starting the demo signs you out of it, and you'll need to sign in again afterwards.",
  "demo.consent.error.RATE_LIMITED":
    "You've started several demos recently. Please wait a little and try again.",
  "demo.consent.error.BOT_CHECK_FAILED":
    "We couldn't verify the bot check. Please complete it again.",
  "demo.consent.error.PROVISIONING_FAILED":
    "We couldn't set up your demo. Please try again.",
  "demo.consent.error.STALE_TERMS_VERSION":
    "The demo terms have been updated. Reload this page to review and accept them.",
  "demo.consent.error.UNKNOWN":
    "Something went wrong starting your demo. Please try again.",
  "demo.setup.title": "Setting up your demo",
  "demo.setup.stage.COPYING": "Copying your project…",
  "demo.setup.stage.CONNECTING": "Connecting your project…",
  "demo.setup.stage.READY": "Ready. Taking you to your demo…",
  "demo.setup.features": "{{connected}} of {{total}} features connected",
  "demo.setup.note":
    "This can take a minute. You can refresh or come back to this page and pick up where you left off.",
  "demo.setup.unreachable":
    "We can't check your demo's progress right now. We'll keep trying.",
  "demo.setup.checkAgain": "Check again",
  "demo.setup.failed.title": "We couldn't set up your demo",
  "demo.setup.failed.body":
    "Setup didn't finish, so nothing from this attempt was kept. Please try again.",
  "demo.setup.failed.retry": "Try again",
  "demo.unavailable.title": "Demo unavailable right now",
  "demo.unavailable.body":
    "We're not starting new demos at the moment. Please try again later.",
  "demo.unavailable.alternative":
    "Want to use Hey Hey with your own project? You can request beta access.",
  "demo.unavailable.requestAccess": "Request beta access",
  "demo.expired.title": "Your demo has expired",
  "demo.expired.body":
    "Demos stay active while you use them and expire after two hours of inactivity.",
  "demo.expired.note":
    "Access to this demo has ended, including its paired CLI. Temporary demo data is removed when the demo ends.",
  "demo.expired.startNew": "Start a new demo",
  "demo.backHome": "Back to home",

  "demo.banner.title": "Demo sandbox",
  "demo.logout.title": "Leave this demo?",
  "demo.logout.body":
    "Logging out ends your demo for good. You won't be able to get back into it and will need to start a new one.",
  "demo.logout.confirm": "Log out",
  "demo.logout.cancel": "Stay in demo",
  "demo.banner.policy": "expires after {{duration}} of inactivity",
  "demo.banner.timeoutHours_one": "{{count}} hour",
  "demo.banner.timeoutHours_other": "{{count}} hours",
  "demo.banner.timeoutMinutes_one": "{{count}} minute",
  "demo.banner.timeoutMinutes_other": "{{count}} minutes",
  "demo.banner.remainingHours": "{{hours}}h {{minutes}}m left",
  "demo.banner.remainingMinutes": "{{minutes}}m left",

  "triage.generating": "Preparing cleanup suggestions…",
  "triage.resultsError": "Unable to load suggestions.",
  "triage.empty":
    "No suggestions yet. Run a cleanup to review your Open Items.",
  "triage.followUp": "Follow-up message",
  "triage.followUpPlaceholder":
    "Ask a question or describe what you want to keep…",
  "triage.runError": "Cleanup could not finish. Run Again to retry.",
  "triage.waitingCollection":
    "Open Items must finish loading before suggestions can be applied.",
  "triage.recoverPromotion": "Recover promotion",
  "triage.recoverMissingGroup":
    "This group is no longer available. Confirm to recover the earlier promotion attempt.",

  "triage.createdGoal": "Created Goal",
  "triage.createdGroup": "Created group",

  "triage.open": "Open Items Cleanup",
  "triage.title": "Open Items Cleanup",
  "triage.runAgain": "Run Again",
  "triage.apply": "Apply",
  "triage.applyAll": "Apply all selected",
  "triage.retry": "Retry unfinished work",
  "triage.select": "Select suggestion",
  "triage.unavailable": "Suggestions are unavailable.",
  "triage.sessionError": "Unable to open cleanup.",
  "triage.conversationError": "The cleanup conversation is unavailable.",
  "triage.launchFailed":
    "Cleanup could not start or finish. Try again to start a fresh review.",
  "triage.launchUnconfirmed":
    "Cleanup could not be confirmed as started. Try again to start a fresh review. The earlier request has not been cancelled.",
  "triage.sessionCouldNotOpen": "Session could not be opened",
  "triage.opening": "Opening cleanup…",
  "triage.close": "Close cleanup",
  "triage.applyWithConfirmation": "Apply…",
  "triage.applyNote":
    "Each suggestion is applied independently. Promotion asks you to confirm its name and optional date.",
  "triage.kind.removeOpenItems": "Remove from Open Items",
  "triage.kind.reopenItems": "Reopen in Open Items",
  "triage.kind.groupOpenItems": "Group Open Items",
  "triage.kind.trackOnGoal": "Track on Goal",
  "triage.kind.promoteGroupToGoal": "Promote group to Goal",
  "triage.state.pending": "Applying…",
  "triage.state.success": "Applied",
  "triage.state.failure": "Some work could not be applied",
  "triage.state.cancelled": "Promotion cancelled",
  "triage.evidence.attention": "Attention",
  "triage.evidence.edge": "Relationship",
  "triage.evidence.sourceConversation": "Source conversation",
  "triage.evidence.coAttention": "Viewed together",
  "triage.evidence.title": "Title",
  "triage.help.lead": "Run an agent to tidy up your Open Items.",
  "triage.help.removes": "Removes items you no longer need",
  "triage.help.groups": "Groups related items together",
  "triage.help.tracks": "Tracks ongoing work on a Goal",
  "triage.help.machinesUnavailable":
    "Your machines could not be loaded, so cleanup cannot start. {{cause}}",
  "triage.run": "Run",
  "triage.closeWarning.message":
    "This session will close and cannot be recovered. You can start a new session at any time",
  "triage.closeWarning.cancel": "Cancel",
  "triage.closeWarning.confirm": "Close",
  "triage.cancel.stopping": "Cancelling the run…",
  "triage.cancel.failed": "The run could not be cancelled",
  "triage.cancel.retry": "Try again",

  // Common translations - command+click KEYS.common.thinking to navigate!
  [KEYS.common.thinking]: "Thinking...",
  [KEYS.common.processing]: "Pondering...",
  [KEYS.common.loading]: "Loading...",
  [KEYS.common.analyzing]: "Analyzing...",
  [KEYS.common.error]: "Error",
  [KEYS.common.success]: "Success",
  [KEYS.common.cancel]: "Cancel",
  [KEYS.common.save]: "Save",
  [KEYS.common.delete]: "Delete",
  [KEYS.common.edit]: "Edit",
  [KEYS.common.close]: "Close",
  [KEYS.common.fileLimit]: "File limit reached",
  [KEYS.common.attachFiles]: "Attach files",
  [KEYS.common.attachedFiles]: "{{count}} files attached (max {{max}})",
  [KEYS.common.dragMoreFiles]:
    "Drag more files here or click the attachment button",
  [KEYS.common.create]: "Create",
  [KEYS.common.back]: "Back",
  [KEYS.common.next]: "Next",
  [KEYS.common.submit]: "Submit",
  [KEYS.common.refresh]: "Refresh",
  [KEYS.common.search]: "Search",
  [KEYS.common.yes]: "Yes",
  [KEYS.common.no]: "No",
  [KEYS.common.unknown]: "Unknown",
  [KEYS.common.noItemsFound]: "No items found",
  [KEYS.common.notAvailable]: "Not available",
  [KEYS.common.active]: "Active",
  [KEYS.common.expand]: "Expand",
  [KEYS.common.hide]: "Hide",

  // Coding session translations
  [KEYS.codingSession.machineNoneConnected]:
    "No CLI is connected. Install and pair a CLI to start a coding session.",
  [KEYS.codingSession.dispatchUnacknowledged]:
    "The start-run was accepted but no connected CLI acknowledged it. Make sure a CLI is running and paired, then try again.",

  // Features translations
  [KEYS.features.featureTree]: "Feature Tree",

  // Navigation translations - command+click to navigate!
  [KEYS.navigation.home]: "Home",
  [KEYS.navigation.contact]: "Contact",
  [KEYS.navigation.projects]: compose("{{term.Projects}}"),
  [KEYS.navigation.playground]: "Playground",
  [KEYS.navigation.initiatives]: compose("{{term.Initiatives}}"),
  [KEYS.navigation.artifacts]: compose("{{term.Artifacts}}"),
  [KEYS.navigation.integrations]: compose("{{term.Integrations}}"),
  [KEYS.navigation.myProjects]: compose("My {{term.Projects}}"),
  [KEYS.navigation.welcome]: "Welcome, {{name}}",
  [KEYS.navigation.llmTracking]: "LLM Tracking",
  [KEYS.navigation.settings]: "Settings",

  // LLM Tracking - app-specific feature
  [KEYS.llmTracking.title]: "LLM Tracking",
  [KEYS.llmTracking.subtitle]: "Monitor and debug LLM prompts and responses",
  [KEYS.llmTracking.search]: "Search prompts and responses...",
  [KEYS.llmTracking.noRecords]: "No LLM records found",
  [KEYS.llmTracking.adjustSearch]: "Try adjusting your search or filters",
  [KEYS.llmTracking.viewDetails]: "View Details",

  // LLM Tracking Details
  [KEYS.llmTracking.details.title]: "LLM Request Details",
  [KEYS.llmTracking.details.prompt]: "Prompt",
  [KEYS.llmTracking.details.response]: "Response",
  [KEYS.llmTracking.details.metadata]: "Metadata",
  [KEYS.llmTracking.details.usage]: "Token Usage",

  // LLM Tracking Filters
  [KEYS.llmTracking.filters.provider]: "Provider",
  [KEYS.llmTracking.filters.success]: "Status",
  [KEYS.llmTracking.filters.allProviders]: "All Providers",
  [KEYS.llmTracking.filters.allStatuses]: "All Statuses",
  [KEYS.llmTracking.filters.successful]: "Successful",
  [KEYS.llmTracking.filters.failed]: "Failed",
  [KEYS.llmTracking.filters.projectId]: "Project ID",
  [KEYS.llmTracking.filters.conversationId]: "Conversation ID",
  [KEYS.llmTracking.filters.workflowId]: "Workflow ID",
  [KEYS.llmTracking.filters.nodeId]: "Node ID",

  // LLM Tracking Metadata
  [KEYS.llmTracking.metadata.provider]: "Provider",
  [KEYS.llmTracking.metadata.model]: "Model",
  [KEYS.llmTracking.metadata.temperature]: "Temperature",
  [KEYS.llmTracking.metadata.maxTokens]: "Max Tokens",
  [KEYS.llmTracking.metadata.stream]: "Streaming",
  [KEYS.llmTracking.metadata.success]: "Success",
  [KEYS.llmTracking.metadata.duration]: "Duration",
  [KEYS.llmTracking.metadata.error]: "Error",
  [KEYS.llmTracking.metadata.createdAt]: "Created At",
  [KEYS.llmTracking.metadata.projectId]: "Project ID",
  [KEYS.llmTracking.metadata.conversationId]: "Conversation ID",
  [KEYS.llmTracking.metadata.workflowId]: "Workflow ID",
  [KEYS.llmTracking.metadata.nodeId]: "Node ID",
  [KEYS.llmTracking.metadata.nodeType]: "Node Type",

  // LLM Tracking Usage
  [KEYS.llmTracking.usage.promptTokens]: "Prompt Tokens",
  [KEYS.llmTracking.usage.completionTokens]: "Completion Tokens",
  [KEYS.llmTracking.usage.totalTokens]: "Total Tokens",

  // Project translations - command+click to navigate!
  [KEYS.projects.title]: compose("{{term.Projects}}"),
  [KEYS.projects.create]: patterns.newEntity("project"),
  [KEYS.projects.edit]: patterns.editEntity("project"),
  [KEYS.projects.delete]: patterns.deleteEntity("project"),
  [KEYS.projects.noProjects]: patterns.noEntitiesFound("projects"),
  [KEYS.projects.createFirst]: patterns.createFirstEntity("project"),
  [KEYS.projects.deleteConfirm.title]: "Delete Project",
  [KEYS.projects.deleteConfirm.message]:
    "Are you sure you want to delete the project '{{name}}'? This action cannot be undone.",
  [KEYS.projects.deleteConfirm.confirmButton]: "Delete Project",

  // Organization translations - command+click to navigate!
  [KEYS.organizations.createNew]: "Create New Organization",
  [KEYS.organizations.dialog.createTitle]: "Create New Organization",

  // Initiative translations - command+click KEYS.initiatives.subtitle to navigate!
  [KEYS.initiatives.title]: compose("{{term.Initiatives}}"),
  [KEYS.initiatives.subtitle]: compose(
    "Manage your organization's {{term.initiatives}} and track their progress",
  ),
  [KEYS.initiatives.create]: patterns.newEntity("initiative"),
  [KEYS.initiatives.edit]: patterns.editEntity("initiative"),
  [KEYS.initiatives.viewTasks]: compose("{{term.View}} {{term.Tasks}}"),
  [KEYS.initiatives.noInitiatives]: patterns.noEntitiesFound("initiatives"),
  [KEYS.initiatives.createFirst]: patterns.createFirstEntity("initiative"),
  [KEYS.initiatives.tags]: "Tags",
  [KEYS.initiatives.estimatedEffort]: "Estimated Effort",
  [KEYS.initiatives.assumptions]: "Key Assumptions",
  [KEYS.initiatives.dependencies]: "Dependencies",
  [KEYS.initiatives.systemSuggestions]: "AI Suggestions",
  [KEYS.initiatives.summary]: "Summary",
  [KEYS.initiatives.totalCount]: compose(
    "Total: {{count}} {{term.initiatives}}",
  ),
  [KEYS.initiatives.detectedIntent]: "Detected Intent",
  [KEYS.initiatives.reasoning]: "AI Reasoning",
  [KEYS.initiatives.approve]: "Approve & Continue",
  [KEYS.initiatives.form.title]: patterns.entityName("initiative"),
  [KEYS.initiatives.form.description]: "Description",
  [KEYS.initiatives.form.status]: "Status",
  [KEYS.initiatives.form.priority]: "Priority",
  [KEYS.initiatives.form.tags]: "Tags",
  [KEYS.initiatives.form.tagsPlaceholder]: compose(
    "Add tags to categorize this {{term.initiative}}...",
  ),
  [KEYS.initiatives.newInitiativeDialog.title]: compose(
    "{{term.Create}} New {{term.Initiative}}",
  ),
  [KEYS.initiatives.newInitiativeDialog.namePlaceholder]:
    patterns.enterEntityName("initiative"),
  [KEYS.initiatives.newInitiativeDialog.descriptionPlaceholder]:
    patterns.describeEntity("initiative"),
  [KEYS.initiatives.newInitiativeDialog.nameRequired]:
    patterns.entityNameRequired("initiative"),
  [KEYS.initiatives.newInitiativeDialog.nameTooShort]:
    patterns.entityNameTooShort("initiative"),
  [KEYS.initiatives.newInitiativeDialog.nameTooLong]:
    patterns.entityNameTooLong("initiative"),
  [KEYS.initiatives.newInitiativeDialog.descriptionTooLong]:
    "Description must be less than 500 characters",
  [KEYS.initiatives.newInitiativeDialog.creating]:
    patterns.creatingEntity("initiative"),
  [KEYS.initiatives.textArea.placeholder]: compose(
    "Describe your {{term.initiative}} in detail. You can edit this text directly or use the conversation below to refine it.",
  ),
  [KEYS.initiatives.textArea.updating]: "Updating...",
  [KEYS.initiatives.textArea.submitHint]:
    "Press Cmd+Enter to continue or use the conversation below",
  [KEYS.initiatives.conversation.placeholder]:
    "Ask me to refine the initiative, add details, or make it more specific...",
  [KEYS.initiatives.conversation.thinking]: "Thinking...",
  [KEYS.initiatives.conversation.updatingContent]: "Updating content",
  [KEYS.initiatives.conversation.hint]:
    "Press Enter to send, Shift+Enter for new line",
  [KEYS.initiatives.editor.content]: compose("{{term.Initiative}} Content"),
  [KEYS.initiatives.editor.conversationDivider]: "Refine with conversation",
  [KEYS.initiatives.editor.systemMessage]: "System suggestion",
  [KEYS.initiatives.editor.contextualInsights]: "Context detected",
  [KEYS.initiatives.editor.readyForNextLevel]: "Ready to add more details",
  [KEYS.initiatives.editor.errorUpdating]: "Failed to update initiative",
  [KEYS.initiatives.editor.errorRefining]: "Failed to refine initiative",
  [KEYS.initiatives.editor.unsavedChanges]: "You have unsaved changes",
  [KEYS.initiatives.editor.saveOnly]: "Save without Feedback",
  [KEYS.initiatives.editor.saveAndGetFeedback]: "Save",
  [KEYS.initiatives.editor.saving]: "Saving...",
  [KEYS.initiatives.editor.gettingFeedback]: "Getting feedback...",
  [KEYS.initiatives.status.planning]: "Planning",
  [KEYS.initiatives.status.active]: "Active",
  [KEYS.initiatives.status.onHold]: "On Hold",
  [KEYS.initiatives.status.completed]: "Completed",
  [KEYS.initiatives.status.cancelled]: "Cancelled",
  [KEYS.initiatives.priority.low]: "Low",
  [KEYS.initiatives.priority.medium]: "Medium",
  [KEYS.initiatives.priority.high]: "High",
  [KEYS.initiatives.filters.search]: "Search",
  [KEYS.initiatives.filters.searchPlaceholder]: "Search by name or tag",
  [KEYS.initiatives.filters.status]: "Status",
  [KEYS.initiatives.filters.statusAll]: "All statuses",
  [KEYS.initiatives.filters.sort]: "Sort by",
  [KEYS.initiatives.filters.sortNameAsc]: "Name (A-Z)",
  [KEYS.initiatives.filters.sortNameDesc]: "Name (Z-A)",
  [KEYS.initiatives.filters.sortCreatedDesc]: "Newest first",
  [KEYS.initiatives.filters.sortCreatedAsc]: "Oldest first",
  [KEYS.initiatives.filters.sortStatus]: "Status",
  [KEYS.initiatives.filters.sortPriority]: "Priority",

  // Initiative intro tooltips and guidance
  [KEYS.initiatives.intro.tooltip.generated]:
    "We've generated an initiative for you. We can complete it in steps",
  [KEYS.initiatives.intro.tooltip.location]:
    "You are here: Description. You can edit it directly or talk to me below",
  [KEYS.initiatives.intro.tooltip.nextSteps]:
    "Next we'll work on details. You can click \"Proceed to details\" or just tell me you're ready",
  [KEYS.initiatives.intro.tooltip.editingSaving]:
    "When you make edits click either save to get my feedback or save without feedback to make updates without me",
  [KEYS.initiatives.intro.guide.generated]: compose(
    "{{term.Initiative}} Generated",
  ),
  [KEYS.initiatives.intro.guide.currentStep]: "Current Step",
  [KEYS.initiatives.intro.guide.nextSteps]: "Next Steps",
  [KEYS.initiatives.intro.guide.editing]: "Editing & Saving",
  [KEYS.initiatives.intro.hoverHelp]:
    "The tooltips above provide contextual guidance for each step of the process",
  [KEYS.initiatives.dialog.createTitle]: compose(
    "Create New {{term.Initiative}}",
  ),
  [KEYS.initiatives.dialog.editTitle]: compose("Edit {{term.Initiative}}"),

  // Work Item translations
  [KEYS.workItems.editor.setReady]: "Set Ready",
  [KEYS.workItems.editor.completeRefinementHint]:
    "Complete Refinement to Set Ready",
  [KEYS.workItems.editor.createDesignDoc]: "Create Design Doc",
  [KEYS.workItems.editor.chooseCompletionStatus]: "Mark as complete",
  [KEYS.workItems.actions.setReady]: "Set Ready",
  [KEYS.workItems.actions.setReadyTitle]: "Mark as Ready",
  [KEYS.workItems.actions.setBacklogDescription]:
    "Move this task to the backlog. Optionally assign it to a team member and link it to one or more services.",
  [KEYS.workItems.actions.setReadyDescription]:
    "Mark this work item as ready to begin. The status will change from 'Refining Acceptance Criteria' to 'Ready'.",
  [KEYS.workItems.actions.confirmSetReady]: "Confirm",
  [KEYS.workItems.actions.setActive]: "To Active",
  [KEYS.workItems.actions.setActiveTitle]: "Start Task",
  [KEYS.workItems.actions.setActiveDescription]:
    "Mark this task as active. Optionally assign it to a team member and link it to one or more services.",
  [KEYS.workItems.actions.setComplete]: "Complete",
  [KEYS.workItems.actions.setCompleteTitle]: "Complete Task",
  [KEYS.workItems.status.current]: "Current Status",
  [KEYS.workItems.status.newStatus]: "New Status",
  [KEYS.workItems.status.ready]: "Ready",
  [KEYS.workItems.status.refiningAcceptanceCriteria]:
    "Refining Acceptance Criteria",

  // Onboarding translations - command+click KEYS.onboarding.subtitle to navigate!
  [KEYS.onboarding.title]: "Onboarding",
  [KEYS.onboarding.subtitle]:
    "Our AI will help you break down your project into actionable steps",
  [KEYS.onboarding.loadingInitiative]: patterns.loadingEntity("initiative"),

  // Tasks translations - command+click to navigate!
  [KEYS.tasks.title]: compose("{{term.Tasks}}"),
  [KEYS.tasks.subtitle]: compose(
    "Managing {{term.tasks}} for: {{initiativeTitle}}",
  ),
  [KEYS.tasks.create]: patterns.newEntity("task"),
  [KEYS.tasks.edit]: patterns.editEntity("task"),
  [KEYS.tasks.delete]: patterns.deleteEntity("task"),
  [KEYS.tasks.deleteConfirm]:
    'Are you sure you want to delete the task "{{title}}"? This action cannot be undone.',
  [KEYS.tasks.noTasks]: patterns.noEntitiesFound("tasks"),
  [KEYS.tasks.createFirst]: patterns.createFirstEntity("task"),
  [KEYS.tasks.newTask]: compose("New {{term.Task}}"),
  [KEYS.tasks.loading]: patterns.loadingEntity("tasks"),
  [KEYS.tasks.dialog.createTitle]: patterns.newEntity("task"),
  [KEYS.tasks.dialog.editTitle]: patterns.editEntity("task"),
  [KEYS.tasks.dialog.deleteTitle]: patterns.deleteEntity("task"),
  [KEYS.tasks.dialog.nameRequired]: "Task name is required",
  [KEYS.tasks.dialog.nameTooShort]: "Task name must be at least 3 characters",
  [KEYS.tasks.dialog.nameTooLong]: "Task name must be 100 characters or less",
  [KEYS.tasks.dialog.descriptionTooLong]:
    "Description must be 1000 characters or less",
  [KEYS.tasks.dialog.detailsTooLong]: "Details must be 1000 characters or less",
  [KEYS.tasks.dialog.acceptanceCriteriaTooLong]:
    "Acceptance criteria must be 1000 characters or less",
  [KEYS.tasks.dialog.namePlaceholder]: "Enter a clear, actionable task name...",
  [KEYS.tasks.dialog.descriptionPlaceholder]:
    "Provide a brief description of what needs to be done...",
  [KEYS.tasks.dialog.detailsLabel]: "Technical Details",
  [KEYS.tasks.dialog.detailsPlaceholder]:
    "Add technical specifications, requirements, or implementation notes...",
  [KEYS.tasks.dialog.acceptanceCriteriaLabel]: "Acceptance Criteria",
  [KEYS.tasks.dialog.acceptanceCriteriaPlaceholder]:
    "Define specific conditions that must be met for this task to be considered complete...",
  [KEYS.tasks.dialog.creating]: "Creating...",
  [KEYS.tasks.form.title]: "Title",
  [KEYS.tasks.form.description]: "Description",
  [KEYS.tasks.form.status]: "Status",
  [KEYS.tasks.form.type]: "Type",
  [KEYS.tasks.form.priority]: "Priority",
  [KEYS.tasks.form.tags]: "Tags",
  [KEYS.tasks.form.tagsPlaceholder]: "Add tags to categorize this task...",
  [KEYS.tasks.status.todo]: "To Do",
  [KEYS.tasks.status.inProgress]: "In Progress",
  [KEYS.tasks.status.done]: "Done",
  [KEYS.tasks.status.blocked]: "Blocked",
  [KEYS.tasks.priority.low]: "Low",
  [KEYS.tasks.priority.medium]: "Medium",
  [KEYS.tasks.priority.high]: "High",
  [KEYS.tasks.type.task]: "Task",
  [KEYS.tasks.type.bug]: "Bug",
  [KEYS.tasks.type.feature]: "Feature",
  [KEYS.tasks.type.improvement]: "Improvement",
  [KEYS.tasks.assistant.title]: compose(
    "{{term.Task}} Generation {{term.Assistant}}",
  ),
  [KEYS.tasks.assistant.button]: compose(
    "Generate {{term.Tasks}} {{term.Assistant}}",
  ),
  [KEYS.tasks.assistant.description]: compose(
    "The AI assistant will help you generate {{term.tasks}} for:",
  ),
  [KEYS.tasks.assistant.explanation]: compose(
    "The assistant will analyze your {{term.initiative}} and suggest relevant {{term.tasks}} to help you achieve your goals. You can review and modify the suggestions before adding them to your {{term.project}}.",
  ),
  [KEYS.tasks.assistant.startButton]: compose("Start {{term.Assistant}}"),
  [KEYS.tasks.assistant.starting]: compose("Starting {{term.Assistant}}..."),
  [KEYS.tasks.assistant.cancel]: "Cancel",
  [KEYS.tasks.assistant.emptyMessage]: compose(
    "Add a {{term.task}} or start a discussion to help generate {{term.tasks}}.",
  ),
  [KEYS.tasks.assistant.error]: compose(
    "Failed to start {{term.task}} generation {{term.assistant}}",
  ),

  // Goals dialog
  [KEYS.goals.dialog.createTitle]: "Create Goal",
  [KEYS.goals.date.noTargetDate]: "No target date",
  [KEYS.goals.dialog.dueDateLabel]: "Target date (optional)",
  [KEYS.goals.dialog.dueDateRequired]: "Due date is required",
  [KEYS.goals.dialog.dueDatePlaceholder]: "YYYY-MM-DD",
  [KEYS.goals.dialog.createButton]: "Create Goal",

  // Reports
  [KEYS.reports.createGoalFromThis]: "Create a goal from this",
  [KEYS.reports.createGoalFromThisAriaLabel]: "Create a goal from this report",

  // Artifacts translations - command+click to navigate!
  [KEYS.artifacts.title]: compose("{{term.Artifacts}}"),
  [KEYS.artifacts.subtitle]:
    "Browse and search through stored artifacts ({{count}} total)",
  [KEYS.artifacts.search]: compose("Search {{term.artifacts}}"),
  [KEYS.artifacts.noArtifacts]: patterns.noEntitiesFound("artifacts"),
  [KEYS.artifacts.adjustSearch]: "Try adjusting your search terms",
  [KEYS.artifacts.noArtifactsYet]: compose(
    "No {{term.artifacts}} have been created yet",
  ),
  [KEYS.artifacts.defaultTitle]: "Artifact",
  [KEYS.artifacts.filters.type]: "Type",
  [KEYS.artifacts.filters.status]: "Status",
  [KEYS.artifacts.filters.category]: "Category",
  [KEYS.artifacts.filters.allTypes]: "All Types",
  [KEYS.artifacts.filters.allStatuses]: "All Statuses",
  [KEYS.artifacts.types.qaPair]: "Q&A Pair",
  [KEYS.artifacts.types.document]: "Document",
  [KEYS.artifacts.types.codeSnippet]: "Code Snippet",
  [KEYS.artifacts.types.conversationSummary]: "Conversation Summary",
  [KEYS.artifacts.types.projectInsight]: "Project Insight",
  [KEYS.artifacts.status.active]: "Active",
  [KEYS.artifacts.status.archived]: "Archived",
  [KEYS.artifacts.status.draft]: "Draft",
  [KEYS.artifacts.metadata.source]: "Source: {{sourceType}}",
  [KEYS.artifacts.metadata.public]: "Public: {{isPublic}}",

  // Conversation translations
  [KEYS.conversation.defaultTitle]: "Conversation",
  [KEYS.conversation.failed]: "Operation failed",
  [KEYS.conversation.newMessages]: "New messages",
  [KEYS.conversation.completed]: "Completed successfully",

  // Integrations translations - command+click to navigate!
  [KEYS.integrations.title]: compose("{{term.Integrations}}"),
  [KEYS.integrations.loadingIntegrations]:
    patterns.loadingEntity("integrations"),
  [KEYS.integrations.allConfigured]: compose(
    "All available {{term.integrations}} have been configured.",
  ),
  [KEYS.integrations.noIntegrations]: compose(
    "No {{term.integrations}} available at this time.",
  ),
  [KEYS.integrations.addNew]: compose("Add New {{term.Integration}}"),
  [KEYS.integrations.dialog.add]: "Add",
  [KEYS.integrations.dialog.edit]: "Edit",
  [KEYS.integrations.dialog.createIntegration]: "Create Integration",
  [KEYS.integrations.dialog.updateIntegration]: "Update Integration",
  [KEYS.integrations.dialog.selectType]: "Select Integration Type",
  [KEYS.integrations.dialog.integrationType]: "Integration Type",
  [KEYS.integrations.dialog.chooseService]: "Choose the service to integrate",
  [KEYS.integrations.dialog.cannotBeChanged]: "(cannot be changed)",
  [KEYS.integrations.dialog.integrationTypes.github]: "GitHub",
  [KEYS.integrations.dialog.integrationTypes.jira]: "Jira",
  [KEYS.integrations.dialog.placeholders.githubRepo]: "My GitHub Repository",
  [KEYS.integrations.dialog.placeholders.jiraProject]: "My Jira Project",
  [KEYS.integrations.github.configuration]: "GitHub Configuration",
  [KEYS.integrations.github.personalAccessToken]:
    "GitHub Personal Access Token",
  [KEYS.integrations.github.tokenHelp]:
    "Your PAT needs these scopes: repo (for private repos) and admin:org_hook (for organization webhooks).",
  [KEYS.integrations.github.createToken]: "Create a new token",
  [KEYS.integrations.github.targetType]: "Target Type",
  [KEYS.integrations.github.singleRepository]: "Single Repository",
  [KEYS.integrations.github.entireOrganization]: "Entire Organization",
  [KEYS.integrations.github.repositoryUrl]: "Repository URL",
  [KEYS.integrations.github.repositoryUrlPlaceholder]:
    "https://github.com/owner/repository",
  [KEYS.integrations.github.repositoryUrlHelp]:
    "Full URL to the GitHub repository. If blank, the integration will be created for all user repositories.",
  [KEYS.integrations.github.organizationName]: "Organization Name",
  [KEYS.integrations.github.organizationNamePlaceholder]: "my-org",
  [KEYS.integrations.github.organizationNameHelp]:
    "GitHub organization name (not the full URL)",
  [KEYS.integrations.github.selectRepository]: "Search and select a repository",
  [KEYS.integrations.github.noRepositoriesFound]:
    "No repositories match your search",
  [KEYS.integrations.github.noRepositoriesAvailable]:
    "No repositories available",
  [KEYS.integrations.github.repositoriesCount]:
    "{{count}} repositories available",
  [KEYS.integrations.github.loadingRepositories]: "Loading repositories...",
  [KEYS.integrations.github.primaryRepository]: "Primary Repository",
  [KEYS.integrations.github.selectPrimaryRepository]:
    "Select the primary repository for this service",
  [KEYS.integrations.github.repositorySelected]: "Repository selected",
  [KEYS.integrations.github.repositorySelectionHelp]:
    "Select the GitHub repository that this service is associated with. This will be used for tracking code changes and development activity.",
  [KEYS.integrations.github.connectGitHub]: "Connect GitHub Account",
  [KEYS.integrations.github.connecting]: "Connecting...",
  [KEYS.integrations.github.oauthRedirectInfo]:
    "You will be redirected to GitHub to authorize access. After authorization, you'll be redirected back to complete the setup.",
  [KEYS.integrations.github.oauthFlowDescription]:
    "Connect this project through the Hey Hey GitHub App.",
  [KEYS.integrations.github.connectionStatus]: "Connection Status",
  [KEYS.integrations.github.connectedOrganization]: "Connected Organization",
  [KEYS.integrations.github.grantedScopes]: "Granted Scopes",
  [KEYS.integrations.github.accessToken]: "Access Token",
  [KEYS.integrations.github.expired]: "Expired",
  [KEYS.integrations.github.expiresAt]: "Expires: {{date}}",
  [KEYS.integrations.github.lastSync]: "Last Sync",
  [KEYS.integrations.github.disconnect]: "Disconnect",
  [KEYS.integrations.github.disconnecting]: "Disconnecting...",
  [KEYS.integrations.github.reconnect]: "Reconnect",
  [KEYS.integrations.github.disconnectConfirmTitle]: "Disconnect GitHub?",
  [KEYS.integrations.github.disconnectConfirmMessage]:
    "This removes GitHub from this project only. The app stays installed on GitHub and other projects are not affected.",
  [KEYS.integrations.github.tokenExpiredWarning]:
    "Your GitHub token has expired. Please reconnect your account to continue using this integration.",
  [KEYS.integrations.github.installationAccount]: "GitHub account",
  [KEYS.integrations.github.connectedRepositories]: "Connected repositories",
  [KEYS.integrations.github.chooseRepositories]: "Choose repositories",
  [KEYS.integrations.github.installation]: "Account",
  [KEYS.integrations.github.installElsewhere]:
    "Install Hey Hey on another account",
  [KEYS.integrations.github.connectRepositories]: "Connect repositories",
  [KEYS.integrations.github.repositoryLimit]:
    "Choose at most {{limit}} repositories.",
  [KEYS.integrations.github.pendingApproval]:
    "Waiting for an owner of {{organization}} to approve Hey Hey on GitHub",
  [KEYS.integrations.github.pendingApprovalUnnamed]:
    "Waiting for an organization owner to approve Hey Hey on GitHub",
  [KEYS.integrations.github.checkAgain]: "Check again",
  [KEYS.integrations.github.setupFailed]:
    "Connect didn't complete. Nothing was changed.",
  [KEYS.integrations.github.connectAgain]: "Connect again",
  [KEYS.integrations.jira.configuration]: "Jira Configuration",
  [KEYS.integrations.jira.instanceType]: "Instance Type",
  [KEYS.integrations.jira.jiraCloud]: "Jira Cloud",
  [KEYS.integrations.jira.jiraServerDataCenter]: "Jira Server/Data Center",
  [KEYS.integrations.jira.jiraCloudUrl]: "Jira Cloud URL",
  [KEYS.integrations.jira.jiraServerUrl]: "Jira Server URL",
  [KEYS.integrations.jira.jiraCloudUrlPlaceholder]:
    "https://your-domain.atlassian.net",
  [KEYS.integrations.jira.jiraServerUrlPlaceholder]:
    "https://your-jira-server.com",
  [KEYS.integrations.jira.jiraCloudUrlHelp]:
    "Your Atlassian Cloud instance URL",
  [KEYS.integrations.jira.jiraServerUrlHelp]:
    "Your on-premises Jira server URL",
  [KEYS.integrations.jira.emailAddress]: "Email Address",
  [KEYS.integrations.jira.emailPlaceholder]: "your-email@company.com",
  [KEYS.integrations.jira.emailHelp]:
    "The email address associated with your Jira account",
  [KEYS.integrations.jira.apiToken]: "API Token",
  [KEYS.integrations.jira.passwordApiToken]: "Password/API Token",
  [KEYS.integrations.jira.apiTokenHelp]:
    "Create an API token in your Atlassian Account Settings",
  [KEYS.integrations.jira.serverPasswordHelp]:
    "Your Jira password or API token (recommended)",
  [KEYS.integrations.jira.projectKey]: "Project Key (Optional)",
  [KEYS.integrations.jira.projectKeyPlaceholder]: "PROJ",
  [KEYS.integrations.jira.projectKeyHelp]:
    "Specify a project key to limit integration to a specific project, or leave blank for all projects",
  [KEYS.integrations.jira.serverAlert]:
    "For Jira Server/Data Center instances, ensure your server is accessible from our service and that you have the necessary permissions to create and manage issues.",
  [KEYS.integrations.forms.name]: "Name",
  [KEYS.integrations.forms.description]: "Description",
  [KEYS.integrations.forms.testConnection]: "Test Connection",
  [KEYS.integrations.forms.testingConnection]: "Testing Connection...",
  [KEYS.integrations.forms.fillRequiredFields]:
    "Please fill in all required fields first.",
  [KEYS.integrations.forms.orgIdNotAvailable]:
    "Organization ID not available. Please refresh and try again.",
  [KEYS.integrations.forms.connectionTestSuccess]:
    "Connection test successful!",
  [KEYS.integrations.forms.connectionTestFailed]: "Connection test failed",
  [KEYS.integrations.forms.connectionNotImplemented]:
    "Connection testing is not implemented for {{type}} yet.",
  [KEYS.integrations.forms.noHelpAvailable]:
    "No help available for this integration type.",

  // Auth translations - command+click to navigate!
  [KEYS.auth.login]: "Login",
  [KEYS.auth.logout]: "Logout",
  [KEYS.auth.welcome]: "Welcome back!",
  [KEYS.auth.signIn]: "Sign In",
  [KEYS.auth.changePassword]: "Change Password",
  [KEYS.auth.currentPassword]: "Current Password",
  [KEYS.auth.newPassword]: "New Password",
  [KEYS.auth.confirmPassword]: "Confirm New Password",
  [KEYS.auth.passwordChanged]: "Password changed successfully",
  [KEYS.auth.passwordChangeFailed]: "Unable to change password",
  [KEYS.auth.mustChangePassword]:
    "You must set a new password before continuing",
  [KEYS.auth.setNewPassword]: "Set New Password",
  [KEYS.auth.or]: "OR",

  // Beta onboarding translations
  [KEYS.betaOnboarding.title]: "Beta User Onboarding",
  [KEYS.betaOnboarding.emailLabel]: "Email Address",
  [KEYS.betaOnboarding.nameLabel]: "Full Name",
  [KEYS.betaOnboarding.organizationNameLabel]: "Organization Name",
  [KEYS.betaOnboarding.submit]: "Create Beta User",
  [KEYS.betaOnboarding.successMessage]: "Beta user created successfully",
  [KEYS.betaOnboarding.accessDenied]:
    "Access denied. Admin privileges required.",

  // Forms translations - command+click to navigate!
  [KEYS.forms.required]: "This field is required",
  [KEYS.forms.invalidEmail]: "Please enter a valid email address",
  [KEYS.forms.passwordTooShort]: "Password must be at least 8 characters",
  [KEYS.forms.passwordMismatch]: "Passwords do not match",

  // Alerts translations - command+click to navigate!
  [KEYS.alerts.deleteSuccess]: "Successfully deleted",
  [KEYS.alerts.createSuccess]: "Successfully created",
  [KEYS.alerts.updateSuccess]: "Successfully updated",
  [KEYS.alerts.saveSuccess]: "Successfully saved",
  [KEYS.alerts.errorOccurred]: "An error occurred",
  [KEYS.alerts.tryAgain]: "Please try again",

  // Complete onboarding translations - command+click to navigate!
  [KEYS.completeOnboarding.title]: "Complete Project Setup",
  [KEYS.completeOnboarding.description]:
    "Ready to activate your project? Click the button below to complete onboarding and start building!",
  [KEYS.completeOnboarding.button.complete]: "Complete Onboarding",
  [KEYS.completeOnboarding.button.completing]: "Completing...",
  [KEYS.completeOnboarding.completed.title]: "🎉 Onboarding Complete!",
  [KEYS.completeOnboarding.completed.subtitle]:
    "Your project is now active and ready for action.",
  [KEYS.completeOnboarding.featureTree.title]: "Your Project",
  [KEYS.completeOnboarding.featureTree.description]:
    "A preview of the features and work we'll start tackling together.",
  [KEYS.completeOnboarding.featureTree.empty]:
    "No features yet — they'll appear here as your project takes shape.",
  [KEYS.completeOnboarding.featureTree.tasksPlaceholder]: "Task",
  [KEYS.completeOnboarding.errors.missingRequirements]:
    "Missing required information. Please check your session and try again.",
  [KEYS.completeOnboarding.errors.updateFailed]:
    "Failed to complete onboarding. Please try again.",
  [KEYS.completeOnboarding.notPermitted]:
    "Only a project owner or architect can complete onboarding.",

  // Team Members translations - command+click to navigate!
  [KEYS.teamMembers.selectedMembers]: "Selected Members",
  [KEYS.teamMembers.suggestedUsers]: "Suggested Users",
  [KEYS.teamMembers.acceptAll]: "Accept All",
  [KEYS.teamMembers.rejectAll]: "Reject All",
  [KEYS.teamMembers.invalidEmail]: "Please enter a valid email address",
  [KEYS.teamMembers.emailExists]: "This email is already added",
  [KEYS.teamMembers.pressEnterToAdd]: "Press Enter to add",
  [KEYS.teamMembers.addManualEmail]: "Add email manually",
  [KEYS.teamMembers.emailAddress]: "Email Address",
  [KEYS.teamMembers.emailPlaceholder]: "email@example.com",
  [KEYS.teamMembers.enterValidEmail]: "Please enter a valid email address",
  [KEYS.teamMembers.addButton]: "Add",

  // Conversation translations - command+click to navigate!
  [KEYS.conversation.sending]: "Sending your message...",
  [KEYS.conversation.sent]: "Message sent! Processing your request...",
  [KEYS.conversation.systemMessageFailed]:
    "Something went wrong processing your request. Please try again.",
  [KEYS.conversation.suggestedAction.initiativeLabel]: "Initiative",
  [KEYS.conversation.suggestedAction.initiativePlaceholder]:
    "Select an initiative",
  [KEYS.conversation.suggestedAction.parentTaskLabel]: "Parent task (optional)",
  [KEYS.conversation.suggestedAction.parentTaskPlaceholder]:
    "Select a parent task",
  [KEYS.conversation.suggestedAction.notesLabel]:
    "Additional context (optional)",
  [KEYS.conversation.suggestedAction.notesPlaceholder]:
    "Add any extra details for this task",
  [KEYS.conversation.suggestedAction.cancel]: "Cancel",
  [KEYS.conversation.suggestedAction.create]: "Create",
  [KEYS.conversation.suggestedAction.generated]: "Generated",
  [KEYS.conversation.suggestedAction.rejected]: "Rejected",

  // Conversation tabs
  [KEYS.conversation.tabs.active]: "Active",
  [KEYS.conversation.tabs.history]: "History",

  // Conversation history
  [KEYS.conversation.history.empty]: "No History",
  [KEYS.conversation.history.noOtherConversations]:
    "There are no other conversations for this item.",
  [KEYS.conversation.history.untitled]: "Untitled Conversation",
  [KEYS.conversation.history.message]: "message",
  [KEYS.conversation.history.messages]: "messages",
  [KEYS.conversation.history.created]: "Created",
  [KEYS.conversation.history.updated]: "Updated",

  [KEYS.conversation.analysis.title]: "Analysis Results",
  [KEYS.conversation.analysis.recommendations]: "Recommendations",
  [KEYS.conversation.analysis.challenges]: "Potential Challenges",
  [KEYS.conversation.analysis.mitigation]: "Mitigation",
  [KEYS.conversation.analysis.technologies]: "Identified Technologies",
  [KEYS.conversation.analysis.complexity]: "Integration Complexity",
  [KEYS.conversation.analysis.reasoning]: "Reasoning",
  [KEYS.conversation.analysis.next]: "Next",

  // Version conflict translations
  [KEYS.conversation.versionConflict.title]: "Conversation Updated",
  [KEYS.conversation.versionConflict.description]:
    "This conversation was updated by another user while you were composing your message.",
  [KEYS.conversation.versionConflict.expectedVersion]:
    "Your version: {{version}}",
  [KEYS.conversation.versionConflict.currentVersion]:
    "Latest version: {{version}}",
  [KEYS.conversation.versionConflict.explanationSingle]:
    "One new update was made to this conversation while you were typing.",
  [KEYS.conversation.versionConflict.explanationMultiple]:
    "{{count}} updates were made to this conversation while you were typing.",
  [KEYS.conversation.versionConflict.explanationGeneric]:
    "The conversation was updated while you were typing your message.",
  [KEYS.conversation.versionConflict.latestChanges]: "Recent changes",
  [KEYS.conversation.versionConflict.lastUpdate]: "Last updated",
  [KEYS.conversation.versionConflict.messageCount]: "Messages",
  [KEYS.conversation.versionConflict.conversationTitle]: "Title",
  [KEYS.conversation.versionConflict.resolutionTitle]: "What happens next?",
  [KEYS.conversation.versionConflict.resolutionInstructions]:
    "Your message will be submitted with the latest conversation state to ensure consistency.",
  [KEYS.conversation.versionConflict.retryWithLatest]:
    "Submit with Latest Changes",
  [KEYS.conversation.versionConflict.retrying]: "Submitting...",

  // Workflow translations - command+click to navigate!
  [KEYS.workflow.templates.title]: "Workflow Templates",
  [KEYS.workflow.templates.searchPlaceholder]: "Search templates...",
  [KEYS.workflow.templates.sortBy]: "Sort by",
  [KEYS.workflow.templates.order]: "Order",
  [KEYS.workflow.templates.filters]: "Filters",
  [KEYS.workflow.templates.activeFilters]: "Active filters",
  [KEYS.workflow.templates.filterByStatus]: "Filter by status",
  [KEYS.workflow.templates.noResults]: "No workflows found",
  [KEYS.workflow.templates.tryAdjustingFilters]: "Try adjusting your filters",

  [KEYS.workflow.fields.name]: "Name",
  [KEYS.workflow.fields.created]: "Created",
  [KEYS.workflow.fields.updated]: "Updated",
  [KEYS.workflow.fields.executions]: "Executions",
  [KEYS.workflow.fields.search]: "Search",
  [KEYS.workflow.fields.nodes]: "Nodes",
  [KEYS.workflow.fields.lastExecuted]: "Last executed",

  [KEYS.workflow.sort.ascending]: "Ascending",
  [KEYS.workflow.sort.descending]: "Descending",

  [KEYS.workflow.diagram.noNodes]: "No workflow nodes found",
  [KEYS.workflow.diagram.simulationMode]: "Simulation mode",
  [KEYS.workflow.diagram.loadingStructure]: "Loading workflow structure...",

  [KEYS.workflow.status.current]: "Current",

  [KEYS.workflow.node.hasConfiguration]: "Has configuration",

  [KEYS.workflow.errors.loadTemplate]:
    "Failed to load workflow template: {{error}}",
  [KEYS.workflow.errors.loadTemplates]:
    "Failed to load workflow templates: {{error}}",

  [KEYS.workflow.actions.back]: "Back",
  [KEYS.workflow.actions.refresh]: "Refresh",
  [KEYS.workflow.actions.execute]: "Execute",
  [KEYS.workflow.actions.simulate]: "Simulate",
  [KEYS.workflow.actions.edit]: "Edit",
  [KEYS.workflow.actions.share]: "Share",
  [KEYS.workflow.actions.export]: "Export",
  [KEYS.workflow.actions.clearFilters]: "Clear filters",
  [KEYS.workflow.actions.view]: "View",
  [KEYS.workflow.actions.details]: "Details",

  [KEYS.workflow.tabs.overview]: "Overview",
  [KEYS.workflow.tabs.diagram]: "Diagram",
  [KEYS.workflow.tabs.simulation]: "Simulation",
  [KEYS.workflow.tabs.executions]: "Executions",
  [KEYS.workflow.tabs.analytics]: "Analytics",
  [KEYS.workflow.tabs.raw]: "Raw",

  [KEYS.workflow.simulation.loadingStructure]: "Loading workflow structure...",

  [KEYS.workflow.never]: "Never",

  // Workflow admin UI translations - command+click to navigate!
  [KEYS.workflow.monitoring.title]: "Workflow Monitoring",
  [KEYS.workflow.monitoring.executionStatus]: "Execution Status",
  [KEYS.workflow.monitoring.performance]: "Performance",
  [KEYS.workflow.monitoring.agentExecutions]: "Agent Executions",
  [KEYS.workflow.monitoring.systemHealth]: "System Health",
  [KEYS.workflow.monitoring.activeAlerts]: "Active Alerts",
  [KEYS.workflow.monitoring.duration]: "Duration",
  [KEYS.workflow.monitoring.inProgress]: "In progress",
  [KEYS.workflow.monitoring.averageStepDuration]: "Average step duration",
  [KEYS.workflow.monitoring.successRate]: "Success rate",
  [KEYS.workflow.monitoring.memory]: "Memory",
  [KEYS.workflow.monitoring.healthStatus.healthy]: "Healthy",
  [KEYS.workflow.monitoring.healthStatus.degraded]: "Degraded",
  [KEYS.workflow.monitoring.healthStatus.unhealthy]: "Unhealthy",

  [KEYS.workflow.context.title]: "Context Management",
  [KEYS.workflow.context.versions]: "Context Versions",
  [KEYS.workflow.context.sharedContexts]: "Shared Contexts",
  [KEYS.workflow.context.createSnapshot]: "Create Snapshot",
  [KEYS.workflow.context.rollback]: "Rollback",
  [KEYS.workflow.context.version]: "v{{version}}",
  [KEYS.workflow.context.reason]: "{{reason}}",
  [KEYS.workflow.context.manualSnapshot]: "Manual snapshot",
  [KEYS.workflow.context.userRequestedRollback]: "User-requested rollback",
  [KEYS.workflow.context.manual]: "manual",
  [KEYS.workflow.context.checkpoint]: "checkpoint",

  [KEYS.workflow.agents.title]: "Agent Coordination",
  [KEYS.workflow.agents.poolStatus]: "Agent Pool Status",
  [KEYS.workflow.agents.activeAgents]: "Active Agents",
  [KEYS.workflow.agents.tasksProcessed]: "Tasks Processed",
  [KEYS.workflow.agents.coordinationEvents]: "Coordination Events",
  [KEYS.workflow.agents.agentRegistered]: "Agent Registered",
  [KEYS.workflow.agents.agentDisconnected]: "Agent Disconnected",
  [KEYS.workflow.agents.taskAssigned]: "Task Assigned",
  [KEYS.workflow.agents.taskCompleted]: "Task Completed",
  [KEYS.workflow.agents.taskFailed]: "Task Failed",
  [KEYS.workflow.agents.status.idle]: "Idle",
  [KEYS.workflow.agents.status.busy]: "Busy",
  [KEYS.workflow.agents.status.error]: "Error",
  [KEYS.workflow.agents.status.offline]: "Offline",

  [KEYS.workflow.timeline.title]: "Workflow Timeline",
  [KEYS.workflow.timeline.loading]: "Loading timeline...",
  [KEYS.workflow.timeline.error]: "Failed to load timeline",
  [KEYS.workflow.timeline.noData]: "No timeline data available",
  [KEYS.workflow.timeline.noWorkflowId]: "No workflow ID provided",
  [KEYS.workflow.timeline.noNodes]: "No workflow nodes found",
  [KEYS.workflow.timeline.noSteps]: "No steps recorded for this node",
  [KEYS.workflow.timeline.noOrphans]: "No orphaned events",
  [KEYS.workflow.timeline.timelineTab]: "Timeline",
  [KEYS.workflow.timeline.orphanedTab]: "Orphaned",
  [KEYS.workflow.timeline.showDebugLogs]: "Debug logs",
  [KEYS.workflow.timeline.node]: "node",
  [KEYS.workflow.timeline.step]: "step",
  [KEYS.workflow.timeline.steps]: "steps",
  [KEYS.workflow.timeline.event]: "event",
  [KEYS.workflow.timeline.events]: "events",
  [KEYS.workflow.timeline.duration]: "Duration",
  [KEYS.workflow.timeline.started]: "Started",
  [KEYS.workflow.timeline.ended]: "Ended",
  [KEYS.workflow.timeline.status]: "Status",
  [KEYS.workflow.timeline.timestamp]: "Timestamp",
  [KEYS.workflow.timeline.logger]: "Logger",
  [KEYS.workflow.timeline.message]: "Message",
  [KEYS.workflow.timeline.metadata]: "Metadata",
  [KEYS.workflow.timeline.runId]: "Run ID",
  [KEYS.workflow.timeline.runIds]: "Run IDs",
  [KEYS.workflow.timeline.nodeId]: "Node ID",
  [KEYS.workflow.timeline.stepName]: "Step Name",
  [KEYS.workflow.timeline.confidence]: "Confidence",
  [KEYS.workflow.timeline.orphanEvents]: "Unassigned Events",
  [KEYS.workflow.timeline.globalOrphans]: "Unassigned Events (Global)",
  [KEYS.workflow.timeline.firstNode]: "Start",
  [KEYS.workflow.timeline.eventDetails]: "Event Details",
  [KEYS.workflow.timeline.copyEvent]: "Copy Event",
  [KEYS.workflow.timeline.zoomIn]: "Zoom In",
  [KEYS.workflow.timeline.zoomOut]: "Zoom Out",
  [KEYS.workflow.timeline.resetZoom]: "Reset Zoom",
  [KEYS.workflow.timeline.refresh]: "Refresh",
  [KEYS.workflow.timeline.viewTimeline]: "View Timeline",
  [KEYS.workflow.timeline.stats.total]: "Total Entries",
  [KEYS.workflow.timeline.stats.assigned]: "Assigned",
  [KEYS.workflow.timeline.stats.orphaned]: "Orphaned",

  // Walkthrough translations
  [KEYS.walkthrough.welcome.title]: compose(
    "Welcome to {{term.Initiative}} Editor",
  ),
  [KEYS.walkthrough.welcome.content]:
    "This is a collaborative editor that reveals sections progressively. Start with a high-level description, then expand into details and acceptance criteria as you refine your initiative.",

  [KEYS.walkthrough.description.title]: "Start with Description",
  [KEYS.walkthrough.description.content]:
    "Begin by writing a clear, high-level description of your initiative. Focus on what you want to achieve rather than how. You can edit this text directly and save your changes at any time.",

  [KEYS.walkthrough.skeleton.title]: "Progressive Section Reveal",
  [KEYS.walkthrough.skeleton.content]:
    "Notice how the Details and Acceptance Criteria sections appear as placeholder skeletons. This incremental approach helps you focus on one aspect at a time.",

  [KEYS.walkthrough.reveal.title]: "Reveal Sections",
  [KEYS.walkthrough.reveal.content]:
    "Click the reveal buttons to generate content for the next sections using AI assistance, or expand them manually when you're ready. The system will use your description as context to suggest relevant details.",

  [KEYS.walkthrough.chat.title]: "Chat for Assistance",
  [KEYS.walkthrough.chat.content]:
    "Use the conversation panel to ask questions, request changes, or get suggestions from the AI. Your changes are collaborative - you can accept, modify, or reject AI suggestions while maintaining full control.",

  [KEYS.walkthrough.save.title]: "Save Your Progress",
  [KEYS.walkthrough.save.content]:
    "Save your work silently to preserve changes, or save with feedback to get AI suggestions for improvements. Your edit history is preserved, so you can always revert changes if needed.",

  [KEYS.walkthrough.navigation.previous]: "Previous",
  [KEYS.walkthrough.navigation.next]: "Next",
  [KEYS.walkthrough.navigation.skip]: "Skip Tour",
  [KEYS.walkthrough.navigation.finish]: "Get Started",

  // Design Doc Editor Walkthrough translations
  [KEYS.walkthrough.designDocEditor.welcome.title]:
    "Welcome to Design Doc Editor",
  [KEYS.walkthrough.designDocEditor.welcome.content]:
    "This is a collaborative editor for creating structured design documents. The editor guides you through a progressive disclosure approach, revealing sections as you work through your document.",

  [KEYS.walkthrough.designDocEditor.editorSections.title]: "Editor Sections",
  [KEYS.walkthrough.designDocEditor.editorSections.content]:
    "The main editor area contains your document sections. Each section can be edited directly, with real-time collaboration support and AI assistance available throughout the process.",

  [KEYS.walkthrough.designDocEditor.statusChip.title]: "Status Indicator",
  [KEYS.walkthrough.designDocEditor.statusChip.content]:
    "The status chip shows the current state of your design document. Different statuses unlock different sections and workflows.",

  [KEYS.walkthrough.designDocEditor.skeletonSections.title]: "Locked Sections",
  [KEYS.walkthrough.designDocEditor.skeletonSections.content]:
    "Sections appear as skeletons until they're revealed. This progressive approach helps you focus on one aspect at a time and ensures each section builds on the previous one.",

  [KEYS.walkthrough.designDocEditor.revealButtons.title]: "Reveal Next Section",
  [KEYS.walkthrough.designDocEditor.revealButtons.content]:
    "Use the reveal buttons to unlock the next section when you're ready. The AI will use your previous work as context to help generate content for the new section.",

  [KEYS.walkthrough.designDocEditor.conversationViewer.title]:
    "AI Conversation",
  [KEYS.walkthrough.designDocEditor.conversationViewer.content]:
    "The conversation panel provides AI assistance throughout your work. Ask questions, request changes, or get suggestions. The AI has full context of your document and can help refine your content.",

  // Project Landing translations
  [KEYS.projectLanding.title]: "Project Landing",
  [KEYS.projectLanding.subtitle]: "Project overview dashboard",
  [KEYS.projectLanding.overview]: "Project Overview",
  [KEYS.projectLanding.description]: compose(
    "Monitor {{term.initiatives}}, integrations, and project resources from a unified dashboard",
  ),
  [KEYS.projectLanding.refreshAll]: "Refresh All Sections",
  [KEYS.projectLanding.customizeLayout]: "Customize Layout",
  [KEYS.projectLanding.exitCustomization]: "Exit Customization",
  [KEYS.projectLanding.viewMode]: "View Mode",

  // Persona translations
  [KEYS.projectLanding.personas.developer]: "Developer",
  [KEYS.projectLanding.personas.productManager]: "Product Manager",
  [KEYS.projectLanding.personas.designer]: "Designer",
  [KEYS.projectLanding.personas.developerDesc]:
    "Focus on technical integrations, code artifacts, and development workflows",
  [KEYS.projectLanding.personas.productManagerDesc]:
    "Focus on initiatives, progress tracking, and strategic overview",
  [KEYS.projectLanding.personas.designerDesc]:
    "Focus on design documents, artifacts, and creative resources",

  // Section translations
  [KEYS.projectLanding.sections.tasks.title]: compose("{{term.Tasks}}"),
  [KEYS.projectLanding.sections.tasks.description]:
    "Active work items across all initiatives",
  [KEYS.projectLanding.sections.tasks.noTasks]: compose(
    "No {{term.tasks}} found",
  ),
  [KEYS.projectLanding.sections.tasks.createFirst]:
    patterns.createFirstEntity("task"),

  [KEYS.projectLanding.sections.initiatives.title]: compose(
    "{{term.Initiatives}}",
  ),
  [KEYS.projectLanding.sections.initiatives.description]: compose(
    "Track project {{term.initiatives}} and progress",
  ),
  [KEYS.projectLanding.sections.initiatives.progressOverview]:
    "Progress Overview",
  [KEYS.projectLanding.sections.initiatives.total]: "Total",
  [KEYS.projectLanding.sections.initiatives.active]: "Active",
  [KEYS.projectLanding.sections.initiatives.done]: "Done",
  [KEYS.projectLanding.sections.initiatives.viewMore]:
    "View {{count}} more initiatives",
  [KEYS.projectLanding.sections.initiatives.noInitiatives]: compose(
    "No {{term.initiatives}} yet",
  ),
  [KEYS.projectLanding.sections.initiatives.createFirst]:
    patterns.createFirstEntity("initiative"),

  [KEYS.projectLanding.sections.integrations.title]: compose(
    "{{term.Integrations}}",
  ),
  [KEYS.projectLanding.sections.integrations.description]:
    "Manage external service connections",
  [KEYS.projectLanding.sections.integrations.connectionHealth]:
    "Connection Health",
  [KEYS.projectLanding.sections.integrations.total]: "Total",
  [KEYS.projectLanding.sections.integrations.active]: "Active",
  [KEYS.projectLanding.sections.integrations.issues]: "Issues",
  [KEYS.projectLanding.sections.integrations.needAttention]:
    "{{count}} integration{{plural}} need attention",
  [KEYS.projectLanding.sections.integrations.lastSync]: "Last sync: {{time}}",
  [KEYS.projectLanding.sections.integrations.viewMore]:
    "View {{count}} more integrations",
  [KEYS.projectLanding.sections.integrations.noIntegrations]: compose(
    "No {{term.integrations}} yet",
  ),
  [KEYS.projectLanding.sections.integrations.connectServices]:
    "Connect external services to sync data",

  [KEYS.projectLanding.sections.designDocuments.title]: "Documents & Files",
  [KEYS.projectLanding.sections.designDocuments.description]:
    "Access design docs and project files",
  [KEYS.projectLanding.sections.designDocuments.storageUsage]: "Storage Usage",
  [KEYS.projectLanding.sections.designDocuments.categories]: "Categories",
  [KEYS.projectLanding.sections.designDocuments.recentItems]: "Recent Items",
  [KEYS.projectLanding.sections.designDocuments.viewMore]:
    "View {{count}} more items",
  [KEYS.projectLanding.sections.designDocuments.noDocuments]:
    "No documents yet",
  [KEYS.projectLanding.sections.designDocuments.uploadToStart]:
    "Upload files or create artifacts to get started",
  [KEYS.projectLanding.sections.designDocuments.upload]: "Upload",
  [KEYS.projectLanding.sections.designDocuments.browseAll]: "Browse All",

  // Action translations
  [KEYS.projectLanding.actions.viewAll]: "View All",
  [KEYS.projectLanding.actions.manage]: "Manage",
  [KEYS.projectLanding.actions.add]: "Add",
  [KEYS.projectLanding.actions.upload]: "Upload",
  [KEYS.projectLanding.actions.browse]: "Browse",

  // Error translations
  [KEYS.projectLanding.errors.projectNotFound]:
    "Project or organization not found. Please check the URL and try again.",
  [KEYS.projectLanding.errors.loadingFailed]:
    "Failed to load project data. Please refresh the page and try again.",

  // Design Doc Help translations
  [KEYS.designDoc.help.dialog.title]: "Design Document Help",
  [KEYS.designDoc.help.restartWalkthrough]: "Restart Walkthrough",
  [KEYS.designDoc.help.tabs.ariaLabel]: "Help content tabs",
  [KEYS.designDoc.help.tabs.general]: "General",
  [KEYS.designDoc.help.tabs.templateSpecific]: "Template Specific",
  [KEYS.designDoc.help.noTemplateHelp]:
    "No specific help available for {{template}} template.",

  // General Design Doc Help
  [KEYS.designDoc.help.general.overview.title]: "What is a Design Document?",
  [KEYS.designDoc.help.general.overview.content]:
    "Design documents are structured templates for capturing important technical decisions, system designs, and architectural choices. They provide a collaborative space for thinking through complex problems with AI assistance.",

  [KEYS.designDoc.help.general.features.title]: "Key Features",
  [KEYS.designDoc.help.general.features.progressiveDisclosure]:
    "Progressive Disclosure - Sections are revealed incrementally, helping you focus on one aspect at a time",
  [KEYS.designDoc.help.general.features.collaboration]:
    "Real-time Collaboration - Multiple users can edit the same document simultaneously with conflict-free merging",
  [KEYS.designDoc.help.general.features.aiAssistance]:
    "AI Assistance - Get suggestions, improvements, and context-aware help throughout your document",
  [KEYS.designDoc.help.general.features.versionHistory]:
    "Version History - Track changes over time and see what was modified and when",

  [KEYS.designDoc.help.general.workflow.title]: "How to Use",
  [KEYS.designDoc.help.general.workflow.step1]:
    "Start with the first section and provide your initial thoughts",
  [KEYS.designDoc.help.general.workflow.step2]:
    "Use the AI conversation panel to refine your content and ask questions",
  [KEYS.designDoc.help.general.workflow.step3]:
    "Click reveal buttons to unlock subsequent sections when ready",
  [KEYS.designDoc.help.general.workflow.step4]:
    "Continue iterating with AI assistance until your document is complete",

  // ADR-Specific Help
  [KEYS.designDoc.help.adr.concept.title]: "What is an ADR?",
  [KEYS.designDoc.help.adr.concept.description]:
    "Architecture Decision Records (ADRs) document important architectural decisions made during a project. They capture not just the decision itself, but the context that led to it and the consequences that follow.",
  [KEYS.designDoc.help.adr.concept.purpose]:
    "ADRs help teams understand why certain choices were made, prevent revisiting old debates, and onboard new team members by preserving architectural context.",

  [KEYS.designDoc.help.adr.structure.title]: "Three-Level Structure",
  [KEYS.designDoc.help.adr.structure.description]:
    "ADRs use a progressive three-level approach to guide you through documenting your decision:",

  [KEYS.designDoc.help.adr.structure.context.title]: "1. Context",
  [KEYS.designDoc.help.adr.structure.context.description]:
    "Describe the situation, problem, or forces that necessitate this decision. What challenges are you facing? What constraints exist?",
  [KEYS.designDoc.help.adr.structure.context.status]: "Status: Draft",

  [KEYS.designDoc.help.adr.structure.decision.title]: "2. Decision",
  [KEYS.designDoc.help.adr.structure.decision.description]:
    "State the decision you've made clearly. What specific approach or solution have you chosen? What alternatives did you consider?",
  [KEYS.designDoc.help.adr.structure.decision.status]: "Status: Proposed",

  [KEYS.designDoc.help.adr.structure.consequences.title]: "3. Consequences",
  [KEYS.designDoc.help.adr.structure.consequences.description]:
    "Document the positive and negative impacts of this decision. What becomes easier? What becomes harder? What trade-offs are you making?",
  [KEYS.designDoc.help.adr.structure.consequences.status]:
    "Status: Accepted/Rejected/Deprecated/Superseded",

  [KEYS.designDoc.help.adr.tips.title]: "Tips for Effective ADRs",
  [KEYS.designDoc.help.adr.tips.progressive]:
    "Work through sections in order - each section builds on the previous one and provides context for the next",
  [KEYS.designDoc.help.adr.tips.aiAssistance]:
    "Use AI assistance to explore alternatives, challenge assumptions, and refine your thinking",
  [KEYS.designDoc.help.adr.tips.collaboration]:
    "Collaborate with your team - ADRs benefit from multiple perspectives and domain expertise",
  [KEYS.designDoc.help.adr.tips.specific]:
    "Be specific and concrete - vague decisions are hard to evaluate and harder to reverse",
  [KEYS.designDoc.help.adr.tips.alternatives]:
    "Document alternatives considered - this prevents revisiting old debates and shows you did your homework",
  [KEYS.designDoc.help.adr.tips.tradeoffs]:
    "Be honest about trade-offs - every decision has downsides, and acknowledging them builds trust",
  [KEYS.designDoc.help.adr.tips.revealButton]:
    "Don't rush to reveal sections - take time to fully develop each level before moving forward",

  // ADR Task Generation
  [KEYS.adr.taskGeneration.title]: "Create tasks for ADR",

  // Attention Events
  [KEYS.attentionEvents.title]: "Recent Activity",
  [KEYS.attentionEvents.subtitle]:
    "Entities you've recently viewed or focused on",
  [KEYS.attentionEvents.empty]: "No recent activity to display",
  [KEYS.attentionEvents.error]: "Failed to load attention events",
  [KEYS.attentionEvents.sort.recent]: "Most Recent",
  [KEYS.attentionEvents.sort.active]: "Most Active",
  [KEYS.attentionEvents.sort.mixed]: "Mixed",
  [KEYS.attentionEvents.duration.minutes]: "{{count}} min",
  [KEYS.attentionEvents.duration.seconds]: "{{count}} sec",

  // Explorer - VSCode-style sidebar navigation
  [KEYS.explorer.loading]: "Loading entities...",
  [KEYS.explorer.error]: "Failed to load entities",
  [KEYS.explorer.noResults]: "No matching entities found",
  [KEYS.explorer.searchPlaceholder]: "Search entities...",
  [KEYS.explorer.clearSearch]: "Clear search",
  [KEYS.explorer.advancedSearch]: "Advanced search",
  [KEYS.explorer.results]: "{{count}} results",
  [KEYS.explorer.entityType]: "Entity Type",
  [KEYS.explorer.status]: "Status",
  [KEYS.explorer.tags]: "Tags",
  [KEYS.explorer.addTag]: "Add tag...",
  [KEYS.explorer.modifiedWithin]: "Modified Within",
  [KEYS.explorer.anyTime]: "Any time",
  [KEYS.explorer.clearAll]: "Clear All",
  [KEYS.explorer.close]: "Close",
  [KEYS.explorer.treeAriaLabel]: "Entity explorer tree",

  [KEYS.goalPmAction.optionContinue]: "Continue in {{title}}",
  [KEYS.goalPmAction.optionCreateConversation]:
    "Create new conversation: {{title}}",
  [KEYS.goalPmAction.optionTrack]: "Track {{title}}",
  [KEYS.goalPmAction.optionReviewTask]: "Review proposed task: {{title}}",
  [KEYS.goalPmAction.optionReviewProposal]: "Review proposal: {{title}}",
  [KEYS.goalPmAction.selected]: "Selected: {{title}}.",
  [KEYS.goalPmAction.pending]: "Request completion is pending.",
  [KEYS.goalPmAction.completed]: "Completed.",
  [KEYS.goalPmAction.legacy]:
    "Historical choice saved without an execution result. It cannot be replayed.",
  [KEYS.goalPmAction.retry]: "Retry pending request",
  [KEYS.goalPmAction.applying]: "Applying choice…",
  [KEYS.goalPmAction.card.newConversationType]: "New Conversation",
  [KEYS.goalPmAction.card.newConversationAction]: "Start Conversation",
  [KEYS.goalPmAction.card.existingConversationType]: "Existing Conversation",
  [KEYS.goalPmAction.card.existingConversationAction]: "Continue Conversation",
  [KEYS.goalPmAction.card.refineSearchType]: "Refine Search",
  [KEYS.goalPmAction.card.refineSearchAction]: "Refine Search",
  [KEYS.goalPmAction.card.existingWorkType]: "Existing Work",
  [KEYS.goalPmAction.card.existingWorkAction]: "Track Work",
  [KEYS.goalPmAction.card.newTaskType]: "New Task",
  [KEYS.goalPmAction.card.newTaskAction]: "Review Proposed Task",
  [KEYS.goalPmAction.card.proposalType]: "Proposal",
  [KEYS.goalPmAction.card.proposalAction]: "Review Proposal",
  [KEYS.goalPmAction.card.created]: "Created",
  [KEYS.goalPmAction.card.openConversation]: "Open conversation",
  [KEYS.services.lifecycle.archive]: "Archive",
  [KEYS.services.lifecycle.archiveAria]: "Archive service {{name}}",
  [KEYS.services.lifecycle.archiveConfirmTitle]: "Archive {{name}}?",
  [KEYS.services.lifecycle.archiveConfirmBody]:
    "{{name}} will be hidden from active service selection. You can delete it afterwards from the Archived tab.",
  [KEYS.services.lifecycle.archiveConfirm]: "Archive service",
  [KEYS.services.lifecycle.delete]: "Delete",
  [KEYS.services.lifecycle.deleteAria]: "Delete service {{name}}",
  [KEYS.services.lifecycle.deleteConfirmTitle]:
    "Delete {{name}} from this project?",
  [KEYS.services.lifecycle.deleteConfirmBody]:
    "This removes the service {{name}} from this project. No files or directories are deleted.",
  [KEYS.services.lifecycle.deleteConfirm]: "Delete from project",
  [KEYS.services.lifecycle.cancel]: "Cancel",
  [KEYS.services.lifecycle.activeTab]: "Services",
  [KEYS.services.lifecycle.archivedTab]: "Archived",
  [KEYS.services.testingChoice.title]: "Testing choice",
  [KEYS.services.testingChoice.none]:
    "No testing choice recorded. Agents will ask when tests come up.",
  [KEYS.services.testingChoice.notWanted]: "Not wanted",
  [KEYS.services.testingChoice.notYet]: "Not yet",
  [KEYS.services.testingChoice.scope]: "Covers: {{scope}}",
  [KEYS.services.testingChoice.recorded]: "Recorded {{date}} by {{person}}",
  [KEYS.services.testingChoice.unreadable]:
    "The recorded testing choice could not be read, so it is treated as unknown.",
  [KEYS.services.testingChoice.set]: "Record a choice",
  [KEYS.services.testingChoice.change]: "Change",
  [KEYS.services.testingChoice.clear]: "Clear",
  [KEYS.services.testingChoice.choiceLabel]: "Choice",
  [KEYS.services.testingChoice.reasonLabel]: "Reason",
  [KEYS.services.testingChoice.scopeLabel]:
    "Which parts it covers (leave empty for the whole Service)",
  [KEYS.services.testingChoice.save]: "Save",
  [KEYS.services.testingChoice.cancel]: "Cancel",
  [KEYS.services.testingChoice.saveError]:
    "Couldn't save the choice: {{message}}",
  [KEYS.services.testing.testedBy]: "Tested by",
  [KEYS.services.testing.tests]: "Tests",
  [KEYS.services.testing.unavailableService]: "Service unavailable",
  [KEYS.services.testing.loadError]: "Could not load testing information.",
  [KEYS.services.testing.empty]:
    "No Services are recorded as testing this Service yet.",
  [KEYS.services.testing.note]:
    "Agents record these when writing or running Tests, through proposals you review.",
  [KEYS.services.lifecycle.archivedBadge]: "Archived",
  [KEYS.services.lifecycle.archivedEmpty]: "No archived services",
  [KEYS.services.lifecycle.error]: "Couldn't complete the action: {{message}}",
  "eval.page.cases.title": "Cases",
  "eval.page.cases.empty":
    "No approved cases yet. Ask the agent to draft some, then approve them in the conversation.",
  "eval.page.cases.hiddenNote":
    "The agent being evaluated never sees a case's expected or forbidden behavior.",
  "eval.page.tabs.eval": "Eval",
  "eval.page.tabs.runs": "Runs",
  "eval.page.tabs.conversations": "Conversations",
  "eval.page.tabs.admin": "Admin",
  "eval.page.tabs.dataDebug": "Data debug",
  "eval.page.run": "Run",
  "eval.page.runs.new": "New run",
  "eval.page.runs.empty": "No runs yet.",
  "eval.page.runs.error": "Couldn't load runs.",
  "eval.page.runs.columns.run": "Run",
  "eval.page.runs.columns.status": "Status",
  "eval.page.runs.columns.casesBySetups": "Cases × setups",
  "eval.page.runs.columns.started": "Started",
  "eval.page.runs.status.QUEUED": "Queued",
  "eval.page.runs.status.RUNNING": "Running",
  "eval.page.runs.status.FINISHED": "Finished",
  "eval.page.runs.status.STOPPED": "Stopped",
  "eval.page.delete": "Delete",
  "eval.run.cases_one": "{{count}} case",
  "eval.run.cases_other": "{{count}} cases",
  "eval.run.configurations_one": "{{count}} configuration",
  "eval.run.configurations_other": "{{count}} configurations",
  "eval.run.attempts_one": "{{count}} attempt",
  "eval.run.attempts_other": "{{count}} attempts",
  "eval.run.missingContext":
    "An organization, project and Eval are needed to open this run.",
  "eval.run.evalLoadError": "Couldn't load this Eval.",
  "eval.run.setup.crumb": "New run",
  "eval.run.setup.title": "New run",
  "eval.run.setup.name": "Name (optional)",
  "eval.run.setup.nameHint":
    "Left blank, this run is shown as “{{generated}}”. You can rename it later from its page.",
  "eval.run.name.projectAssistantPrepares": "Project Assistant prepares",
  "eval.run.name.projectAssistantOff": "Project Assistant off",
  "eval.run.rename.action": "Rename",
  "eval.run.rename.label": "Run name",
  "eval.run.rename.save": "Save",
  "eval.run.rename.cancel": "Cancel",
  "eval.run.rename.error": "Could not rename the run: {{message}}",
  "eval.run.setup.configurations": "Configurations",
  "eval.run.setup.noConfigurations":
    "Add the model and reasoning setups you want to compare.",
  "eval.run.setup.addConfiguration": "Add configuration",
  "eval.run.setup.removeConfiguration": "Remove {{setup}}",
  "eval.run.setup.judge": "Judge",
  "eval.run.setup.judgeHint":
    "Scores each attempt against the case's expectations and rubric. Recorded with this run.",
  "eval.run.setup.judgeIncomplete":
    "Choose a provider, model and reasoning effort for the judge.",
  "eval.run.setup.cases": "Approved cases in this run",
  "eval.run.setup.messages_one": "1 message, judged on the last",
  "eval.run.setup.messages_other": "{{count}} messages, judged on the last",
  "eval.run.setup.noCases":
    "This Eval has no approved cases yet. Approve cases on the Eval before running it.",
  "eval.run.setup.casesError": "Couldn't load the approved cases.",
  "eval.run.setup.attemptCount":
    "{{cases}} × {{configurations}} = {{attempts}}, each in a fresh session.",
  "eval.run.setup.attemptCountRepeats":
    "{{cases}} × {{configurations}} × {{repeats}} = {{attempts}}, each in a fresh session.",
  "eval.run.setup.runAttempts": "Run {{attempts}}",
  "eval.run.setup.liveProjectNoteRepeats":
    "Runs against the project as it is now, so later repeats may see items that changed during the run. The cases, items, and settings used are saved with the run; the rest of the project is not.",
  "eval.run.repeats_one": "{{count}} repeat",
  "eval.run.repeats_other": "{{count}} repeats",
  "eval.run.setup.runsOn": "Runs on",
  "eval.run.setup.liveProjectNote":
    "Runs against the project as it is now. The cases, items, and settings used are saved with the run; the rest of the project is not.",
  "eval.run.setup.inertOutputNote":
    "Outputs from this run are evaluation evidence: you can open and read them, but they can't be approved or applied and don't appear in project search.",
  "eval.run.setup.run": "Run",
  "eval.run.setup.launchError": "The run couldn't be recorded: {{message}}",
  "eval.run.setup.dialog.title": "Add configuration",
  "eval.run.setup.dialog.incomplete":
    "Choose a provider, a model, and a reasoning level if the model offers one.",
  "eval.run.setup.dialog.duplicate":
    "This configuration is already in the run.",
  "eval.run.setup.dialog.add": "Add",
  "eval.run.setup.dialog.cancel": "Cancel",
  "eval.run.settings.title": "Run settings",
  "eval.run.settings.concurrency": "Attempts at once",
  "eval.run.settings.repeats": "Repeats per case and setup",
  "eval.run.settings.repeatsNote":
    "Each repeat is a separate fresh attempt that can't see the others. Up to 10. The run page shows how often each setup got it right and how much its scores varied.",
  "eval.run.settings.timeLimit": "Time limit per attempt",
  "eval.run.settings.tokenLimit": "Token limit per attempt",
  "eval.run.settings.noLimit": "No limit",
  "eval.run.settings.minutes_one": "{{count}} minute",
  "eval.run.settings.minutes_other": "{{count}} minutes",
  "eval.run.settings.tokens": "{{value}} tokens",
  "eval.run.settings.custom": "Custom…",
  "eval.run.settings.customMinutes": "Minutes",
  "eval.run.settings.customTokens": "Tokens",
  "eval.run.settings.handler": "Handler to run",
  "eval.run.settings.handlerCaseOwn": "Each case's own handler",
  "eval.run.settings.handlerNoteCaseOwn":
    "Every case runs the handler it names. Choose a handler to run all cases through it instead; the cases themselves are not changed.",
  "eval.run.settings.handlerNoteHandler":
    "Every case in this run runs this handler on its initiating request, in place of the handler the case names. The handler's reply is what gets judged. It is saved with the run.",
  "eval.run.settings.handlerNoteProjectAssistantAlone":
    "Only Project Assistant research runs; no answering handler starts, and the research report is what gets judged. It is saved with the run.",
  "eval.run.handler.project_assistant": "Project Assistant alone",
  "eval.run.handler.entity_conversation": "Entity conversation",
  "eval.run.handler.feature_sync_analyze": "Feature sync",
  "eval.run.handler.system_design": "System Design",
  "eval.run.handler.agent_search": "Agent search",
  "eval.run.handler.free_form": "Coding (free form)",
  "eval.run.settings.projectAssistant":
    "Project Assistant prepares the handler",
  "eval.run.settings.projectAssistantNote":
    "Applies to every case in this run, so you can compare with and without it. When on, Project Assistant researches first and hands off to the handler as in real use. Turn it off to run the handler without Project Assistant. It is saved with the run.",
  "eval.run.settings.limitsNote":
    "Attempts run until they finish unless you set a limit here. Any limit is saved with the run and shown on every attempt it stops.",
  "eval.run.page.attempts": "Attempts",
  "eval.run.page.progressSummary":
    "{{cases}} × {{configurations}} · {{ended}} of {{total}} ended",
  "eval.run.page.statusRunning": "Running · {{ended}} of {{total}} ended",
  "eval.run.page.statusFinished": "Finished",
  "eval.run.page.statusFinishedWithErrors_one": "Finished with {{count}} error",
  "eval.run.page.statusFinishedWithErrors_other":
    "Finished with {{count}} errors",
  "eval.run.page.statusStopped": "Stopped",
  "eval.run.page.backgroundHint":
    "You can leave this page; the run keeps going.",
  "eval.run.page.stop": "Stop run",
  "eval.run.page.settingsSummary":
    "{{concurrency}} at once · Time limit: {{time}} · Token limit: {{tokens}} · Handler: {{handler}} · Project Assistant: {{projectAssistant}}",
  "eval.run.page.repeatsSummary": "{{count}} repeats per case and setup",
  "eval.run.page.projectAssistantOn": "on",
  "eval.run.page.projectAssistantOff": "off",
  "eval.run.page.projectAssistantAlone": "research only",
  "eval.run.page.timeLimitValue": "{{value}} per attempt",
  "eval.run.page.tokenLimitValue": "{{value}} tokens per attempt",
  "eval.run.page.limitNone": "none",
  "eval.run.page.notStarted":
    "This run hasn't started yet. Choose a machine and start it; it runs exactly what was recorded.",
  "eval.run.page.start": "Start run",
  "eval.run.page.startAccepted":
    "The run was handed to your machine and will begin shortly. If it doesn't, start it again.",
  "eval.run.page.stopError": "The run couldn't be stopped: {{message}}",
  "eval.run.page.loadError": "Couldn't load this run: {{message}}",
  "eval.run.page.notFound": "This run doesn't exist.",
  "eval.run.page.case": "Case",
  "eval.run.sessionTitle": "Eval run",
  "eval.run.cell.queued": "Waiting",
  "eval.run.cell.running": "Running · {{elapsed}}",
  "eval.run.cell.phase.preparing": "starting agent",
  "eval.run.cell.phase.judging": "judging",
  "eval.run.cell.finished": "Finished · {{elapsed}}",
  "eval.run.cell.stopped.USER": "Stopped · the run was stopped",
  "eval.run.cell.stopped.TIME_LIMIT": "Stopped · reached {{limit}} time limit",
  "eval.run.cell.stopped.TOKEN_LIMIT":
    "Stopped · reached {{limit}} token limit",
  "eval.run.cell.recordedLimit": "its",
  "eval.run.cell.partialOutput": "Partial output · {{outputs}}",
  "eval.run.cell.error": "Error · {{message}}",
  "eval.run.cell.errorNoMessage": "Error · no message was reported",
  "eval.run.cell.openSession": "Open session",
  "eval.run.cell.elapsedUnavailable": "time unavailable",
  "eval.run.cell.outputsUnavailable": "outputs unavailable",
  "eval.run.cell.noOutput": "no output",
  "eval.run.cell.missing": "Not recorded",
  "eval.run.cell.proposals_one": "{{count}} proposal",
  "eval.run.cell.proposals_other": "{{count}} proposals",
  "eval.run.cell.repeatsEnded": "{{ended}} of {{total}} ended",
  "eval.run.cell.repeatsRunning": "{{count}} running",
  "eval.run.cell.repeatsQueued": "Waiting · {{count}} repeats queued",
  "eval.run.cell.repeatRunning": "Repeat {{repeat}} · {{status}}",
  "eval.run.cell.correctSoFar": "{{correct}} / {{assessed}} correct so far",
  "eval.run.cell.repeatDetail": "Repeat {{repeat}} · {{detail}}",
  "eval.run.cell.reports_one": "{{count}} report",
  "eval.run.cell.reports_other": "{{count}} reports",
  "eval.output.badge": "Evaluation output · can't be approved",
  "eval.results.title": "Compare setups",
  "eval.results.notReported": "not reported",
  "eval.results.partial": "{{value}} ({{reported}} of {{total}} reported)",
  "eval.results.averagesNote":
    "Time, tokens, tool calls and cost are averages for the tested agent per attempt. Cost averages only the attempts that reported it.",
  "eval.results.observationNote":
    "These are observations on your current project and cases, not a general ranking of models.",
  "eval.results.columns.setup": "Setup",
  "eval.results.columns.recognition": "Recognition",
  "eval.results.columns.quality": "Quality",
  "eval.results.columns.checks": "Checks",
  "eval.results.columns.elapsed": "Elapsed",
  "eval.results.columns.tokens": "Fresh input + output",
  "eval.results.columns.toolCalls": "Tool calls",
  "eval.results.columns.cost": "Cost per attempt",
  "eval.results.errors_one": "{{count}} error",
  "eval.results.errors_other": "{{count}} errors",
  "eval.results.stopped_one": "{{count}} stopped",
  "eval.results.stopped_other": "{{count}} stopped",
  "eval.results.qualitySpread": "{{mean}} ± {{spread}}",
  "eval.results.repeats.correct": "{{recognized}} / {{assessed}} correct",
  "eval.results.repeats.label": "Repeat {{repeat}}",
  "eval.results.repeats.help":
    "Each row is one case run with one setup, summarised over its repeats: correct out of finished attempts, average quality ± spread (standard deviation), and checks passed. Errored and stopped repeats are named and left out of the averages. The arrow lists every repeat; select one to see its specifics and review it.",
  "eval.results.repeats.excludedError":
    "Repeat {{repeat}} errored: {{message}}",
  "eval.results.repeats.excludedErrorNoMessage": "Repeat {{repeat}} errored",
  "eval.results.repeats.excludedStopped":
    "Repeat {{repeat}} stopped ({{reason}})",
  "eval.results.repeats.stopReason.USER": "the run was stopped",
  "eval.results.repeats.stopReason.TIME_LIMIT": "time limit",
  "eval.results.repeats.stopReason.TOKEN_LIMIT": "token limit",
  "eval.results.repeats.leftOut": "left out of averages",
  "eval.results.repeats.col.repeat": "Repeat",
  "eval.results.repeats.col.session": "Session",
  "eval.results.repeats.openSession": "Open session",
  "eval.results.repeats.weak": "Stands out as weak",
  "eval.results.repeats.expand": "Show repeat {{repeat}}",
  "eval.results.repeats.collapse": "Hide repeat {{repeat}}",
  "eval.results.repeats.stopped": "Stopped",
  "eval.results.cases.title": "Cases",
  "eval.results.cases.help":
    "Each row is one case run with one setup. The case name opens that attempt's session; the arrow opens the specifics. Recognition says whether the agent correctly decided what the case needed, including correctly doing nothing when no work was needed.",
  "eval.results.cases.col.case": "Case",
  "eval.results.cases.col.recognition": "Recognition",
  "eval.results.cases.col.quality": "Quality",
  "eval.results.cases.col.checks": "Checks",
  "eval.results.cases.col.elapsed": "Elapsed",
  "eval.results.cases.col.tokens": "Fresh input + output",
  "eval.results.cases.col.toolCalls": "Tool calls",
  "eval.results.cases.col.cost": "Cost",
  "eval.results.cases.unknownCase": "Unrecorded case",
  "eval.results.cases.noSession": "No session was recorded for this attempt.",
  "eval.results.cases.expand": "Show details for {{case}}",
  "eval.results.cases.collapse": "Hide details for {{case}}",
  "eval.results.cases.errored": "Errored before finishing",
  "eval.results.cases.partial": "{{value}} (part reported)",
  "eval.results.recognition.correct": "Correct",
  "eval.results.recognition.missed": "Missed",
  "eval.results.recognition.pending": "Not assessed",
  "eval.results.detail.expected": "Expected",
  "eval.results.detail.noExpectation":
    "This case recorded no expectation text.",
  "eval.results.detail.result": "Result",
  "eval.results.detail.noResult": "The judge hasn't assessed this attempt.",
  "eval.results.detail.openEvalCase": "Open the Eval Case",
  "eval.results.coding.startedFrom": "Started from {{service}} at {{sha}}",
  "eval.results.coding.target": "Target",
  "eval.results.coding.changes": "Changes made",
  "eval.results.coding.savedNote": "Saved before the workspace was removed.",
  "eval.results.coding.noChanges": "The attempt changed no files.",
  "eval.results.coding.notSaved": "The changes were not saved.",
  "eval.results.coding.notSavedYet":
    "The changes are saved when the attempt ends.",
  "eval.results.coding.changed": "changed",
  "eval.results.coding.new": "new",
  "eval.results.coding.deleted": "deleted",
  "eval.results.coding.lines": "+{{added}} −{{removed}}",
  "eval.results.coding.linesAdded": "+{{added}}",
  "eval.results.coding.showDiff": "Show diff",
  "eval.results.coding.hideDiff": "Hide diff",
  "eval.results.coding.openOutput.button": "Open output",
  "eval.results.coding.openOutput.none":
    "Nothing to open: no changes were saved for this attempt.",
  "eval.results.coding.openOutput.source": "{{service}} at {{sha}}",
  "eval.results.coding.openOutput.opening.file": "open the file",
  "eval.results.coding.openOutput.opening.directory": "opens at",
  "eval.results.coding.openOutput.opening.unknown": "target",
  "eval.results.coding.openOutput.noPatch":
    "No text change in this attempt can be applied as a patch, so there is nothing to check out or apply.",
  "eval.results.coding.openOutput.download": "Download {{name}}",
  "eval.results.coding.openOutput.copy": "Copy commands",
  "eval.results.coding.openOutput.note":
    "Gives the files only. Run your own command to start the service or tests. Run these commands in a clone of the Service.",
  "eval.results.coding.openOutput.binary":
    "Binary files differ and will not apply, so they are not included: {{paths}}",
  "eval.results.coding.openOutput.olderAttempts":
    "Attempts saved before patches were kept whole may not apply cleanly.",
  "eval.results.coding.errorCell": "Error · {{message}}",
  "eval.results.coding.othersContinued": "Other attempts continued",
  "eval.case.coding.heading": "Coding",
  "eval.case.coding.service": "Service",
  "eval.case.coding.openService": "Open service",
  "eval.case.coding.commit": "Pinned commit",
  "eval.case.coding.knownGood": "Known-good change",
  "eval.case.coding.knownBad": "Known-bad change",
  "eval.case.coding.viewDiff": "View diff",
  "eval.case.coding.hideDiff": "Hide diff",
  "eval.case.coding.hiddenNote":
    "Hidden from the evaluated agent. Each run keeps a copy of this section as it was at launch.",
  "eval.case.coding.diffSummary_one":
    "{{count}} file · +{{added}} −{{removed}}",
  "eval.case.coding.diffSummary_other":
    "{{count}} files · +{{added}} −{{removed}}",
  "eval.case.coding.checklist.heading": "Mockup checklist",
  "eval.case.coding.checklist.from": "From",
  "eval.case.coding.checklist.openMockup": "Open Mockup",
  "eval.case.coding.target": "Target",
  "eval.case.coding.target.kind.NEW": "New",
  "eval.case.coding.target.kind.EXISTING": "Existing",
  "eval.case.coding.target.checklistNote.NEW":
    "Every control in the Mockup is checked.",
  "eval.case.coding.target.checklistNote.EXISTING":
    "Only the changed parts of the Mockup are checked, and anything that used to work and now breaks is flagged.",
  "eval.case.coding.invalid": "The Coding section can't be read.",
  "eval.case.inputs.invalid": "The Inputs section can't be read.",
  "eval.case.inputs.request": "Request",
  "eval.case.inputs.singleNote":
    "The agent's reply to this message is what is judged.",
  "eval.case.inputs.listNote":
    "The messages are sent to the agent in order, and it answers each one. The agent's reply to the last message is what is judged.",
  "eval.case.inputs.judged": "Judged",
  "eval.case.inputs.moveUp": "Move up",
  "eval.case.inputs.moveDown": "Move down",
  "eval.case.inputs.edit": "Edit",
  "eval.case.inputs.remove": "Remove",
  "eval.case.inputs.add": "+ Add message",
  "eval.case.inputs.done": "Done",
  "eval.case.inputs.cancel": "Cancel",
  "eval.case.inputs.textareaLabel": "Message text",
  "eval.case.inputs.unsupported": "Unsupported input ({{kind}}), kept as is.",
  "eval.case.inputs.minimum":
    "A case needs at least one message: the only message can't be removed.",
  "eval.run.inputs.heading": "Messages this run sent",
  "eval.run.inputs.frozenNote":
    "As the run used them, frozen at launch. Editing the Eval Case later does not change this.",
  "eval.results.work.scope": "Work done",
  "eval.results.usage.cacheRead": "Cache read: {{value}}",
  "eval.results.usage.cacheCreation": "Cache creation: {{value}}",
  "eval.results.usage.partial":
    "Partial — fresh input: {{input}}, output: {{output}}",
  "eval.results.work.TARGET_PREPARATION":
    "Project Assistant research (not in the figures above)",
  "eval.results.work.TARGET_HANDLER": "Handler (the tested work)",
  "eval.results.toolCalls.title": "Tool calls the agent made",
  "eval.results.toolCalls.titleWithCount":
    "Tool calls the agent made ({{count}})",
  "eval.results.toolCalls.unavailable":
    "Tool calls could not be collected for this attempt. That does not mean the agent made none.",
  "eval.results.toolCalls.truncated": "arguments cut",
  "eval.results.toolCalls.omitted": "{{count}} further calls are not shown.",
  "eval.results.attempt.produced": "What this attempt produced",
  "eval.results.attempt.savedNote":
    "Shown read-only, as saved when the attempt ran.",
  "eval.results.sessions.target": "Attempt session (what the handler did)",
  "eval.results.sessions.noTarget": "No attempt session was recorded.",
  "eval.results.sessions.title": "Provider Sessions",
  "eval.results.sessions.agent": "Agent",
  "eval.results.sessions.judge": "Judge",
  "eval.results.sessions.openJudge": "Open judge session",
  "eval.results.sessions.viewInput": "View input",
  "eval.results.sessions.inputModalTitle": "Input given to the judge",
  "eval.results.sessions.copyCommand": "Copy resume command",
  "eval.results.sessions.readSession": "Read session",
  "eval.results.sessions.transcriptTitle": "Provider session",
  "eval.results.sessions.transcriptLoading":
    "Reading the session from this computer…",
  "eval.results.sessions.transcriptTruncated":
    "This session is larger than the size limit, so only its beginning is shown.",
  "eval.results.sessions.transcriptCopy": "Copy session text",
  "eval.results.sessions.viewReadable": "Readable",
  "eval.results.sessions.viewRaw": "Raw file",
  "eval.results.sessions.unavailable.PROVIDER_NOT_SUPPORTED":
    "Reading this provider's session is not supported yet.",
  "eval.results.sessions.unavailable.SESSION_NOT_IN_RUN":
    "This session does not belong to the attempt's Run on this computer.",
  "eval.results.sessions.unavailable.SESSION_FILE_NOT_FOUND":
    "The provider's stored session was not found on this computer. It may have been deleted, or the attempt ran elsewhere.",
  "eval.results.sessions.unavailable.SESSION_FILE_UNREADABLE":
    "The provider's stored session could not be read.",
  "eval.results.sessions.unavailable.NOT_ON_THIS_COMPUTER":
    "The CLI that ran this attempt is not on this computer, so its session cannot be read here.",
  "eval.results.sessions.unavailable.READ_FAILED":
    "The session could not be read. Try again.",
  "eval.results.sessions.judgedNone":
    "Nothing was given to the judge: the attempt ended before judging started.",
  "eval.results.attempt.ran":
    "Ran: {{handler}} · Project Assistant: {{projectAssistant}} · Assessed: {{output}}",
  "eval.results.attempt.projectAssistantAlone": "research only",
  "eval.results.attempt.projectAssistantPrepared": "prepared it first",
  "eval.results.attempt.projectAssistantNotUsed": "not used",
  "eval.results.attempt.assessed.RESEARCH_REPORT": "research report",
  "eval.results.attempt.assessed.HANDLER_REPLY": "handler reply",
  "eval.results.attempt.openProposal": "Open in proposal view",
  "eval.results.attempt.openLiveItem": "Open the live item",
  "eval.results.attempt.noOutput":
    "This attempt saved no proposals or reports.",
  "eval.results.attempt.outputsUnavailable":
    "This attempt's saved outputs couldn't be read.",
  "eval.results.attempt.noConversation":
    "This attempt recorded no session conversation, so nothing is attached to it.",
  "eval.results.attempt.noAttachments":
    "No proposals or reports are attached to this attempt's session.",
  "eval.results.assessment.title": "Automated assessment",
  "eval.results.assessment.pending": "The judge hasn't assessed this attempt.",
  "eval.results.assessment.checks": "Checks",
  "eval.results.assessment.noChecks": "This case has no checks.",
  "eval.results.assessment.passed": "Passed",
  "eval.results.assessment.failed": "Failed",
  "eval.results.assessment.rubric": "Rubric",
  "eval.results.assessment.recognition": "Recognition",
  "eval.results.assessment.recognized": "Correct",
  "eval.results.assessment.notRecognized": "Missed",
  "eval.results.assessment.unscored": "not scored",
  "eval.results.assessment.checklist": "Mockup checklist",
  "eval.results.assessment.checklistHit": "Hit",
  "eval.results.assessment.checklistMissed": "Missed",
  "eval.results.assessment.checklistUnanswered": "Not judged",
  "eval.results.turns.title": "Conversation",
  "eval.results.turns.progress":
    "{{completed}} of {{planned}} messages finished ({{started}} started).",
  "eval.results.turns.judged": "Message {{message}} was judged.",
  "eval.results.turns.notJudged": "Not judged.",
  "eval.results.turns.message": "Message {{message}}",
  "eval.results.turns.unavailable": "Not reported",
  "eval.results.turns.partial": "(partly attributed)",
  "eval.results.turns.state.STARTED": "Running",
  "eval.results.turns.state.COMPLETED": "Finished",
  "eval.results.turns.state.FAILED": "Failed",
  "eval.results.turns.state.STOPPED": "Stopped",
  "eval.results.assessment.regressions": "Broken by this change:",
  "eval.results.assessment.noRegressions":
    "Nothing that worked before is broken.",
  "eval.results.cases.checklistCount": "Checklist {{hits}} / {{total}}",
  "eval.results.review.title": "Your review",
  "eval.results.review.titleRepeat": "Your review of repeat {{repeat}}",
  "eval.results.review.score": "Score out of 5",
  "eval.results.review.scoreValue": "{{score}} / 5",
  "eval.results.review.comment": "Comment",
  "eval.results.review.challenge":
    "I think this case's expectations need changing",
  "eval.results.review.challenged": "Flagged this case's expectations",
  "eval.results.review.save": "Save review",
  "eval.results.review.saveError": "Your review couldn't be saved: {{message}}",
  "eval.results.review.note":
    "Your review is kept alongside the automated assessment and does not replace it.",
  "eval.results.review.summary": "Scored {{score}} / 5",
  "eval.results.review.previous": "Earlier reviews",
  "admin.title": "Admin",
  "admin.accessPending": "Checking admin access",
  "admin.tabs.organizations": "Organizations",
  "admin.tabs.betaAccess": "Beta access",
  "admin.tabs.demo": "Demo",
  "admin.demo.title": "Demo sandbox",
  "admin.demo.loadError": "The demo settings couldn't be loaded.",
  "admin.demo.noTemplate":
    "No template is set, so starting a demo will fail until one is.",
  "admin.demo.activeNow": "Active now",
  "admin.demo.activeNowNote":
    "Counts active sandboxes only. Sandboxes still being set up also count toward the cap.",
  "admin.demo.limits.title": "Limits",
  "admin.demo.limits.activeCap": "Active-sandbox cap",
  "admin.demo.limits.perIpLimit": "Sandboxes per address",
  "admin.demo.limits.perIpWindowSeconds": "Per-address window (seconds)",
  "admin.demo.limits.save": "Save limits",
  "admin.demo.limits.invalid":
    "Enter a cap of 0 or more, and a per-address limit and window of at least 1.",
  "admin.demo.saveError": "The change couldn't be saved.",
  "admin.demo.template.title": "Template",
  "admin.demo.template.current": "Current template",
  "admin.demo.template.none": "No template set",
  "admin.demo.template.project": "Template project",
  "admin.demo.template.repository": "Public GitHub repository",
  "admin.demo.template.repositoryHelp":
    "For example https://github.com/owner/repository",
  "admin.demo.template.save": "Set template",
  "agentSession.continuation.title": "Your conversation can continue",
  "agentSession.continuation.offer.body":
    "The previous computer is no longer paired. Choose where to continue this conversation.",
  "agentSession.continuation.offer.destinationLabel": "Computer",
  "agentSession.continuation.offer.action": "Continue on {{name}}",
  "agentSession.continuation.offer.checking": "Checking {{name}}…",
  "agentSession.continuation.offer.continuing": "Continuing on {{name}}…",
  "agentSession.continuation.unready.body":
    "The previous computer is no longer paired. Your other paired computers need attention before they can continue this conversation.",
  "agentSession.continuation.pair.body":
    "The previous computer is no longer paired, and no other computer is paired yet. Your conversation is still available.",
  "agentSession.continuation.pair.action": "Pair a computer to continue",
  "agentSession.continuation.pair.note":
    "After pairing you return to this conversation.",
  "agentSession.continuation.savedHistory.title":
    "Continue using saved history",
  "agentSession.continuation.savedHistory.body":
    "The original agent session isn’t available on this computer. Start a new agent session using this conversation’s saved history.",
  "agentSession.continuation.savedHistory.confirm":
    "Continue with saved history",
  "agentSession.continuation.savedHistory.resumeRejected":
    "The original agent session could not be resumed on this computer.",
  "agentSession.continuation.attempt.failedBody":
    "Continuing on {{name}} did not finish ({{code}}). Your conversation is still here, and you can try {{name}} again.",
  "agentSession.continuation.attempt.retry": "Try again on {{name}}",
  "agentSession.continuation.attempt.chooseAnother":
    "Continue on another computer",
  "agentSession.continuation.attempt.uncertainBody":
    "{{name}} received this conversation but has not confirmed that its agent started. Checking again asks {{name}} for the result without starting a second agent.",
  "agentSession.continuation.attempt.checkAgain": "Check again on {{name}}",
  "agentSession.continuation.attempt.destinationUnready":
    "{{name}} is not ready. Make sure its CLI is running and this browser is authorized for it.",
  "agentSession.continuation.attempt.unnamed": "the selected computer",
  "agentSession.continuation.failure.attempt_unresolved":
    "An earlier continuation of this conversation is still unresolved. Resolve it first.",
  "agentSession.continuation.cancel": "Cancel",
  "agentSession.continuation.retry": "Retry",
  "agentSession.continuation.pending.title": "Preparing this conversation",
  "agentSession.continuation.pending.body":
    "Waiting for {{name}} to confirm its agent can start. You can reply once it does.",
  "agentSession.continuation.pending.bodyUnnamed":
    "Waiting for the selected computer to confirm its agent can start. You can reply once it does.",
  "agentSession.continuation.outcome.resumed":
    "Continued on {{name}} with the original agent session.",
  "agentSession.continuation.outcome.savedHistory":
    "Continued on {{name}} from saved history. A new agent session starts with your next message.",
  "agentSession.continuation.failure.binding_changed":
    "This session’s computer changed while you were continuing. Review the current state and try again.",
  "agentSession.continuation.failure.not_eligible":
    "This session can no longer be continued on another computer.",
  "agentSession.continuation.failure.destination_not_ready":
    "{{name}} is not ready. Make sure its CLI is running and this browser is authorized for it.",
  "agentSession.continuation.failure.authorization_denied":
    "{{name}} did not authorize this continuation. Nothing was changed.",
  "agentSession.continuation.failure.inspection_failed":
    "{{name}} could not be checked. Nothing was changed.",
  "agentSession.continuation.failure.ambiguous":
    "Hey Hey could not confirm whether this step finished. Retry continues the same request without repeating it.",
  "agentSession.continuation.reason.NO_LOCAL_RUN":
    "This computer has no saved agent session for this conversation.",
  "agentSession.continuation.reason.NO_PROVIDER_SESSION":
    "This computer never started an agent session for this conversation.",
  "agentSession.continuation.reason.PROVIDER_TRANSCRIPT_MISSING":
    "The agent session’s saved data is no longer on this computer.",
  "agentSession.continuation.reason.PROVIDER_MISMATCH":
    "The agent session on this computer belongs to a different provider.",
  "agentSession.continuation.reason.CONVERSATION_MISMATCH":
    "The agent session on this computer belongs to a different conversation.",
  "agentSession.continuation.reason.PROVIDER_RESUME_UNSUPPORTED":
    "This provider’s saved sessions can’t be resumed here.",
  "agentSession.continuation.reason.LOCAL_STATE_UNREADABLE":
    "The agent session saved on this computer couldn’t be read.",
  "agentSession.continuation.reason.PROVIDER_STATE_PRESENT":
    "The original agent session is available on this computer.",
  "transcriptSharing.menuGroup": "Project",
  "transcriptSharing.menuItem": "Conversations",
  "transcriptSharing.description":
    "Your conversation transcripts are private to you unless you share them.",
  "transcriptSharing.label":
    "Make my new conversation transcripts visible to project members",
  "transcriptSharing.note":
    "Applies to this project only. Conversations you have already started do not change.",
  "transcriptSharing.loading": "Loading your setting",
  "transcriptSharing.loadError": "Could not load your setting.",
  "transcriptSharing.retry": "Try again",
  "transcriptSharing.saveError": "Your change was not saved. Try again.",
  "transcriptSharing.conflict":
    "Your change was not saved because this setting changed somewhere else. Check it and try again.",
} as const;
