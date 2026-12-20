/**
 * Central place for all runtime UI texts. Used by the extension host and by the webviews,
 * so this file must not import 'vscode', Node or DOM APIs.
 *
 * Labels follow the original IntelliJ bundles (GitBundle.properties, VcsBundle.properties,
 * Apache-2.0, see THIRD_PARTY.md). The comment behind each entry names the original key;
 * entries without a key are our own.
 * Static texts of package.json contributions live in package.nls.json.
 */
export const Strings = {
  extensionName: 'Git4Code',

  gitExtensionMissing: 'Git4Code requires the built-in Git extension (vscode.git), which is disabled or missing.',
  noRepository: 'No Git repository found in the workspace.',
  showRepositoryHistoryTitle: 'Show History',

  fetching: 'Fetching…', // fetching
  fetchSuccess: 'Fetch successful', // notification.title.fetch.success
  fetchFailed: 'Fetch failed', // notification.title.fetch.failure

  // Commit view
  changes: 'Changes', // changes.default.changelist.name
  unversionedFiles: 'Unversioned Files', // changes.nodetitle.unversioned.files
  noChangesDetected: 'No changes detected', // commit.dialog.no.changes.detected.text
  refresh: 'Refresh', // action.name.refresh
  rollback: 'Rollback', // changes.action.rollback.text
  rollbackEllipsis: 'Rollback…',
  showDiff: 'Show Diff', // outdated.version.show.diff.action
  jumpToSource: 'Jump to Source',
  groupByDirectory: 'Group by Directory',
  expandAll: 'Expand All',
  collapseAll: 'Collapse All',
  amend: 'Amend', // checkbox.amend
  commitMessagePlaceholder: 'Commit Message', // commit.message.placeholder
  commit: 'Commit', // commit.dialog.default.commit.operation.name
  commitAndPush: 'Commit and Push…', // action.Git.Commit.And.Push.Executor.text
  errorNoChanges: 'Select files to commit', // error.no.changes.to.commit
  errorNoMessage: 'Specify commit message', // error.no.commit.message
  errorNoChangesNoMessage: 'Select files to commit and specify commit message', // error.no.changes.no.commit.message
  amendMessageNotLoaded: 'Could not load commit message of the commit to amend.', // amend.commit.load.message.error.text
  commitFailed: 'Commit failed',
  commitWithUnmergedPaths: 'Committing is not possible because you have unmerged files.', // error.commit.cant.commit.with.unmerged.paths
  changesOutdated: 'Some of the selected changes no longer exist. Check the selection and commit again.',
  amendChooseRepository: 'Select the repository whose last commit to amend',
  messageHistory: 'Commit Message History', // commit.message.history.action.name
  noMessageHistory: 'There are no recent commit messages.',
  ignoreTitle: 'Add to .gitignore', // git.add.to.exclude.file.action.text / changes.action.ignore
  ignoreShared: 'in the repository root, shared with the team',
  ignoreLocal: 'local to this clone, not shared',
  ignoreOnlyUnversioned: 'Only unversioned files can be ignored.',
  deleteTitle: 'Delete', // action.ChangesView.DeleteUnversioned.text
  deleteOnlyUnversioned: 'Only unversioned files can be deleted here. Use Rollback for changes of tracked files.',
  moveToTrash: 'Move to Trash',
  rollbackFailed: 'Rollback failed',
  nothingToRollback: 'Nothing to rollback', // changes.action.rollback.nothing
  addFailed: 'Cannot add file',
  rollbackChangesTitle: 'Rollback Changes', // changes.action.rollback.title
  pushFailed: 'Push failed',
  push: 'Push',
  headRevision: 'HEAD',
  localRevision: 'Working Tree',

  // Annotate
  annotating: 'Annotating…',
  annotateFailed: 'Cannot annotate file',
  tooltipCommit: 'commit', // commit.description.tooltip.commit
  tooltipAuthor: 'Author:', // commit.description.tooltip.author
  tooltipDate: 'Date:', // commit.description.tooltip.date
  copyRevisionNumber: 'Copy Revision Number', // copy.revision.number.action
  annotateRevision: 'Annotate Revision', // annotate.action.annotate.revision (action.Vcs.AnnotateRevision)
  annotatePreviousRevision: 'Annotate Previous Revision', // action.annotate.previous.revision
  noPreviousRevision: 'There is no previous revision of this line.',

  // History for Selection
  historyForSelection: 'History for Selection',
  loadingRevisions: 'Loading affected revisions…', // history.loading.revisions
  cannotLoadRevisions: 'Cannot load revision contents', // selection.history.can.not.load.message
  localChanges: 'Local Changes', // selection.history.local.revision.text
  changesOnly: 'Changes only', // checkbox.show.changed.revisions.only
  columnVersion: 'Version', // column.name.revision.version
  columnDate: 'Date', // column.name.revision.date
  columnAuthor: 'Author', // column.name.revision.list.author
  columnCommitMessage: 'Commit Message', // label.selected.revision.commit.message
  commitMessageLabel: 'Commit Message:', // selection.history.commit.message.label
  previousDifference: 'Previous Difference',
  nextDifference: 'Next Difference',
  sideBySideViewer: 'Side-by-side viewer',
  unifiedViewer: 'Unified viewer',

  // Log (VcsLogBundle.properties unless noted)
  logLoading: 'Loading…',
  logNoCommits: 'No changes committed.', // vcs.log.no.commits.status
  logNoCommitsMatching: 'No commits matching filters', // vcs.log.no.commits.matching.status
  logLoadFailed: 'Cannot load commits',
  logTextFilterPlaceholder: 'Text or hash', // vcs.log.filter.text.hash.empty.text
  logTextFilterTooltip: 'Filter by Commit Message or Hashes', // vcs.log.filter.text.hash.tooltip
  logRegex: 'Regex', // action.Vcs.Log.EnableFilterByRegexAction.text
  logMatchCase: 'Match Case', // action.Vcs.Log.MatchCaseAction.text
  logBranchFilter: 'Branch', // vcs.log.branch.filter.label
  logUserFilter: 'User', // vcs.log.user.filter.label
  logDateFilter: 'Date', // vcs.log.date.filter.label
  logPathsFilter: 'Paths', // vcs.log.filter.popup.paths
  logRootFilter: 'Roots', // vcs.log.filter.roots
  logColumnSubject: 'Subject', // vcs.log.column.subject
  logColumnHash: 'Hash', // vcs.log.column.hash
  logShowColumns: 'Columns', // group.Vcs.Log.ToggleColumns.text
  logAllRoots: 'All', // vcs.log.filter.all
  logFilterClear: 'Clear', // vcs.log.filter.clear
  logFilterSelect: 'Select…', // vcs.log.filter.action.select
  logUserMe: 'me', // vcs.log.user.filter.me
  logUserPlaceholder: 'User name',
  logDateLastDay: 'Last 24 hours', // vcs.log.date.filter.action.last.day
  logDateLastWeek: 'Last 7 days', // vcs.log.date.filter.action.last.week
  logDateSince: 'Since', // vcs.log.date.filter.since
  logDateUntil: 'Until', // vcs.log.date.filter.until
  logSelectFolders: 'Select in Tree…', // vcs.log.filter.select.folders
  logBranchSearchPlaceholder: 'Branch or tag', // GitBundle: git.log.branches.search.placeholder
  logHeadCurrentBranch: 'HEAD (Current Branch)', // GitBundle: group.Git.HEAD.Branch.Filter.title
  logLocal: 'Local', // GitBundle: group.Git.Local.Branch.title
  logRemote: 'Remote', // GitBundle: group.Git.Remote.Branch.title
  logTags: 'Tags', // GitBundle: group.Git.Tags.title
  logNoCommitsSelected: 'No commits selected', // vcs.log.changes.details.no.commits.selected.status
  logCommitDetails: 'Commit details', // vcs.log.commit.details.status
  logInBranchesLoading: 'In branches: loading…', // vcs.log.details.in.branches.loading
  logNotInAnyBranch: 'Not in any branch', // vcs.log.details.in.branches.empty
  logShowAll: 'Show all', // vcs.log.details.in.branches.show.all
  logCheckoutFailed: 'Checkout failed',
  logCreateBranchTitle: 'Create New Branch', // GitBundle: branches.create.new.branch.dialog.title
  logNewBranchName: 'Branch Name:', // GitBundle: new.branch.dialog.branch.name
  logCreateBranchFailed: 'Cannot create branch',
  logTagName: 'Tag Name:', // GitBundle: tag.name.label
  logCreateTagFailed: 'Cannot create tag',
  logSelectInLog: 'Select in Git Log', // GitBundle: action.Git.SelectInGitLog.text
  logGoToRef: 'Go To Hash/Branch/Tag', // action.Vcs.Log.GoToRef.text
  logTabTitle: 'Git Log',
  logBranchActions: 'Branch Actions…',
  logCherryPicked: 'already applied to the current branch', // GitBundle: action.Git.Log.HighlightCherryPickedCommits
  logDetachedHead: 'Detached HEAD', // VcsLogBundle: vcs.log.references.detached.head
  logDetachedHeadTooltip:
    'New commits may be lost because the current commit is not on any branch. Check out a branch to avoid that.', // VcsLogBundle: vcs.log.references.detached.head.tooltip
  logBrowseRepository: 'Show Repository at Revision', // GitBundle: action.Git.BrowseRepoAtRevision.text
  logExternalLogTitle: 'Open External Git Repository Log', // GitBundle: action.Git.Log.text
  logNotARepository: 'The selected folder is not a Git repository.',
  logSmartSort: 'SmartSort: show the commits of a merged branch directly below the merge commit', // vcs.log.intellisort.standard / action.Vcs.Log.IntelliSortChooser.text
  logGoToRefPrompt: 'Enter hash or branch/tag name:', // vcs.log.go.to.dialog.message

  // File actions
  compareWithRevisionTitle: 'Compare with Revision',
  compareWithBranchTitle: 'Compare with Branch or Tag', // GitBundle: action.Git.CompareWithBranch.text
  fileNotUnderGit: 'File is not under Git version control.',
  noChangesToCommit: 'Nothing to commit', // git.commit.nothing.to.commit.error.message
} as const;

/** GitBundle: git.new.tag.dialog.title */
export function newTagTitle(hash: string): string {
  return `Create New Tag On ${hash}`;
}

/** vcs.log.commit.not.found with vcs.log.commit.prefix */
export function commitNotFound(hash: string): string {
  return `Commit '${hash}' not found`;
}

/** vcs.log.details.showing.selected.commits */
export function showingSelectedCommits(shown: number, selected: number): string {
  return `(showing ${shown} of ${selected} selected commits)`;
}

/** vcs.log.details.in.branches */
export function inBranches(count: number): string {
  return count === 1 ? 'In 1 branch:' : `In ${count} branches:`;
}

/** vcs.log.details.author.on.date.at.time */
export function authorOnDate(author: string, date: string, time: string): string {
  return `${author} on ${date} at ${time}`;
}

/** vcs.log.details.committer.info.user.date.time */
export function committedBy(committer: string, date: string, time: string): string {
  return `committed by ${committer} on ${date} at ${time}`;
}

/** vcs.log.filter.date.display.name.* */
export function dateRange(since: string | undefined, until: string | undefined): string {
  return since && until ? `between ${since} and ${until}` : since ? `since ${since}` : `until ${until ?? ''}`;
}

/** diff.content.title.revision.number */
export function revisionTitle(revision: string): string {
  return `Revision ${revision}`;
}

export function differenceCount(count: number): string {
  return count === 0 ? 'No differences' : count === 1 ? '1 difference' : `${count} differences`;
}

/** changes.nodetitle.changecount */
export function fileCount(count: number): string {
  return count === 0 ? 'No files' : count === 1 ? '1 file' : `${count} files`;
}

/** vcs.commit.files.committed, followed by the subject of the commit as in the original notification. */
export function filesCommitted(count: number, subject: string): string {
  return `${fileCount(count)} committed: ${subject}`;
}

export function moreFiles(count: number): string {
  return `… and ${fileCount(count)} more`;
}

export function deleteConfirmation(count: number): string {
  return `Delete ${fileCount(count)}? The files are moved to the trash.`;
}

export function rollbackConfirmation(count: number): string {
  return `Rollback changes in ${fileCount(count)}?`;
}

export function pushConfirmation(target: string): string {
  return `Push commits to ${target}?`;
}

/** Branches popup and branch actions (GitBundle.properties). */
export const BranchStrings = {
  widgetName: 'Git4Code Branches',
  popupTitle: 'Git Branches',
  searchPlaceholder: 'Search for branches and actions', // git.branches.popup.search.field.empty.text
  toggleFavorite: 'Mark/Unmark As Favorite', // action.Git.Toggle.Favorite.title
  fetch: 'Fetch', // action.Git.Fetch.text
  newBranch: 'New Branch…', // action.Git.CreateNewBranch.text
  createNewBranch: 'Create New Branch', // branches.create.new.branch.dialog.title
  checkoutTagOrRevision: 'Checkout Tag or Revision…', // branches.checkout.tag.or.revision
  checkoutTitle: 'Checkout',
  checkoutPrompt: 'Enter reference (branch, tag) name or commit hash:', // branches.enter.reference.branch.tag.name.or.commit.hash
  local: 'Local', // group.Git.Local.Branch.title
  remote: 'Remote', // group.Git.Remote.Branch.title
  tags: 'Tags', // group.Git.Tags.title
  currentBranch: 'current branch', // branches.current.branch
  recent: 'Recent', // group.Git.Recent.Branch.title
  /** group.Git.Tracked.Branch.title */
  trackedBranch: (branch: string): string => `Tracked Branch ${branch}…`,
  checkout: 'Checkout', // branches.checkout
  checkoutFailed: 'Checkout failed',
  checkoutProblem: 'Git Checkout Problem',
  smartCheckoutDetail:
    'Your local changes would be overwritten by checkout. Smart Checkout stashes them, checks out and restores them; Force Checkout discards them.',
  smartCheckout: 'Smart Checkout', // smart.operation.dialog.smart.operation.checkout
  forceCheckout: 'Force Checkout', // smart.operation.dialog.force.operation.checkout
  /** notification.title.untracked.files.prevent.operation */
  untrackedFilesPreventCheckout: 'Untracked Files Prevent Checkout',
  /** notification.content.untracked.files.prevent.operation.move.or.commit */
  untrackedFilesMoveOrCommit: (files: string): string => `Move or commit them before checkout:\n${files}`,
  /** branches.checkout.s */
  checkoutRef: (ref: string): string => `Checkout ${ref}`,
  /** branches.checkout.with.reset.local.has.more.commits */
  localHasMoreCommits: (local: string, remote: string): string =>
    `Local branch '${local}' has commits that do not exist in '${remote}'. Rebase '${local}' onto '${remote}', or drop local commits?`,
  rebaseOntoRemote: 'Rebase onto Remote', // checkout.and.rebase
  dropLocalCommits: 'Drop Local Commits', // branches.drop.local.commits
  showDiffWithWorkingTree: 'Show Diff with Working Tree', // branches.show.diff.with.working.tree
  /** branches.compare.with.branch */
  compareWith: (current: string): string => `Compare with ${current}`,
  commitsOnlyIn: (branch: string, count: number): string =>
    `${count} ${count === 1 ? 'commit' : 'commits'} only in ${branch}`,
  noDifferentCommits: 'The branches contain the same commits.',
  /** action.Git.Tag.Push.text */
  pushTagTo: (remote: string): string => `Push to ${remote}`,
  update: 'Update', // branches.update
  push: 'Push…',
  rename: 'Rename…',
  delete: 'Delete', // branches.action.delete
  notFullyMerged: 'The branch is not fully merged. Its commits may become unreachable.',
  deletedBranch: (branch: string): string => `Deleted branch ${branch}`, // delete.branch.operation.deleted.branch
  restore: 'Restore', // action.NotificationAction.GitDeleteBranchOperation.text.restore
  deleteTrackedBranch: 'Delete Tracked Branch', // action.NotificationAction.GitDeleteBranchOperation.text.delete.tracked.branch
  couldNotRestore: (branch: string): string => `Could not Restore ${branch}`, // delete.branch.operation.could.not.restore.branch.error
  unsetUpstream: 'Unset upstream branch', // new.branch.dialog.unset.upstream.branch.checkbox
  noRemote: 'no remote configured',
  newTag: 'New Tag…', // action.Git.Tag.text
  errorTagInvalid: 'Tag name is not valid',
  noCommitsYet: 'The repository has no commits yet.',
  errorTagExists: (name: string): string => `Tag ${name} already exists`,
  errorNameEmpty: 'Specify name for the new branch', // new.branch.dialog.error.branch.name.empty
  errorNameHead: 'HEAD is a reserved keyword', // new.branch.dialog.error.branch.name.head
  /** new.branch.dialog.error.branch.name.invalid */
  errorNameInvalid: (name: string): string => `Branch name ${name} is not valid`,
  /** new.branch.dialog.error.branch.already.exists */
  errorNameExists: (name: string): string => `Branch name ${name} already exists`,
  /** new.branch.dialog.error.branch.clashes.with.remote */
  errorNameClashesWithRemote: (name: string): string =>
    `Branch name ${name} conflicts with remote branch with the same name`,
  /** new.branch.dialog.error.branch.clashes.with.directory */
  errorNameClashesWithDirectory: (name: string): string =>
    `Branch name ${name} conflicts with local branch directory with the same name`,
  /** branches.new.branch.from.branch */
  newBranchFrom: (branch: string): string => `New Branch from ${branch}…`,
  /** branches.checkout.and.rebase.onto.branch */
  checkoutAndRebaseOnto: (branch: string): string => `Checkout and Rebase onto ${branch}`,
  /** branches.rebase.onto */
  rebaseOnto: (current: string, branch: string): string => `Rebase ${current} onto ${branch}`,
  /** branches.merge.into */
  mergeInto: (branch: string, current: string): string => `Merge ${branch} into ${current}`,
  /** branches.action.pull.into.branch.using.rebase */
  pullUsingRebase: (current: string): string => `Pull into ${current} Using Rebase`,
  /** branches.action.pull.into.branch.using.merge */
  pullUsingMerge: (current: string): string => `Pull into ${current} Using Merge`,
  /** branches.rename.branch */
  renameBranch: (branch: string): string => `Rename Branch ${branch}`,
  /** branches.compare.the.current.working.tree.with */
  diffWithWorkingTreeTitle: (branch: string): string => `Compare the current working tree with the tree in ${branch}`,
  widgetTooltip: (branch: string): string => `Git Branch: ${branch}`,
  widgetTooltipDetached: "Git: Detached HEAD doesn't point to any branch", // git.status.bar.widget.tooltip.detached
  widgetTooltipRebasing: 'Git: Rebase in progress', // git.status.bar.widget.tooltip.rebasing
  widgetMerging: (branch: string): string => `Merging ${branch}`, // git.status.bar.widget.text.merge
  widgetRebasing: (branch: string): string => `Rebasing ${branch}`, // git.status.bar.widget.text.rebase
  widgetCherryPicking: (branch: string): string => `Cherry-picking in ${branch}`, // git.status.bar.widget.text.cherry.pick
  widgetReverting: (branch: string): string => `Reverting in ${branch}`, // git.status.bar.widget.text.revert
} as const;

export function deleteBranchConfirmation(branch: string, remote: boolean): string {
  return remote ? `Delete remote branch ${branch}?` : `Delete branch ${branch}?`;
}

/** Entries of the Git menu (GitBundle.properties, VcsBundle.properties, ActionsBundle.properties). */
export const MenuStrings = {
  git: 'Git', // group.Git.MainMenu.text
  statusBarName: 'Git4Code Menu',
  gitMenu: 'Git Menu…',
  commit: 'Commit…', // action.CheckinProject.text
  fetch: 'Fetch', // action.Git.Fetch.text
  branches: 'Branches…', // action.Git.Branches.text
  newBranch: 'New Branch…', // action.Git.CreateNewBranch.text
  newTag: 'New Tag…', // action.Git.Tag.text
  showGitLog: 'Show Git Log', // action.Vcs.Show.Log.text.template
  currentFile: 'Current File', // group.Git.MainMenu.FileActions.text
  noFile: 'No file is open',
  add: 'Add', // action.Git.Add.text
  annotate: 'Annotate with Git Blame', // action.Annotate.with.Blame.text
  showDiff: 'Show Diff', // action.Compare.SameVersion.text
  compareWithRevision: 'Compare with Revision…', // action.Compare.Selected.text
  compareWithBranch: 'Compare with Branch or Tag…', // action.Git.CompareWithBranch.text
  showHistory: 'Show History', // action.Vcs.ShowTabbedFileHistory.text
  showHistoryForSelection: 'Show History for Selection…', // action.Vcs.ShowHistoryForBlock.text
  showCurrentRevision: 'Show Current Revision', // action.Show.Current.Revision.text
  rollback: 'Rollback…', // action.ChangesView.Revert.text
  uncommittedChanges: 'Uncommitted Changes', // group.Git.MainMenu.LocalChanges.text
  showStash: 'Show Git Stash', // action.Git.Show.Stash.text
  commitFile: 'Commit File…', // action.CheckinFiles.text
} as const;

/** Repository operations: Push, Update Project, Pull, Merge, Rebase, Reset, Stash (GitBundle.properties). */
export const OperationStrings = {
  push: 'Push…', // action.Vcs.Push.text
  pushDetached: 'Cannot push: HEAD is detached', // push.dialog.target.panel.can.t.push
  pushTitle: (repository: string): string => `Push Commits to ${repository}`, // push.dialog.title
  newBranchMarker: 'New', // push.dialog.target.panel.new
  forcePush: 'Force Push', // action.force.push
  forcePushDescription: '--force-with-lease',
  forcePushProtected: (branch: string): string =>
    `Force push to the protected branch ${branch} is not allowed (setting git4code.push.protectedBranches).`, // push.force.is.prohibited
  forcePushConfirmation: (branch: string, target: string): string =>
    `Force push ${branch} to ${target}? Commits on the remote branch that are not in the local branch are lost.`,
  pushTags: 'Push Tags', // push.dialog.push.tags
  authenticationHint:
    'Git4Code runs this command without a credential prompt. Configure a credential helper (git config credential.helper) or an SSH key for the remote.',
  commitsToPush: (count: number, more: boolean): string =>
    count === 0 ? 'No commits to push' : `${count}${more ? '+' : ''} ${count === 1 ? 'commit' : 'commits'}`,
  updateProject: 'Update Project', // action.Vcs.UpdateProject.text
  updateMerge: 'Merge incoming changes into the current branch', // update.options.type.merge
  updateRebase: 'Rebase the current branch on top of incoming changes', // update.options.type.rebase
  noTrackedBranch: (repositories: string): string =>
    `No tracked branch configured for the current branch in ${repositories}`,
  nothingToUpdate: 'Nothing to update', // update.process.nothing.to.update
  noCurrentBranch: (repositories: string): string => `Cannot update: no current branch in ${repositories}`, // notification.title.can.t.update.no.current.branch
  updateUnfinishedMerge: 'You have unfinished merge. These conflicts must be resolved before update.', // update.process.error.message.unfinished.merge
  updateUnfinishedRebase: 'You have unfinished rebase process. These conflicts must be resolved before update.', // update.process.error.description.unfinished.rebase
  updateUnfinished: (operation: string): string =>
    `You have unfinished ${operation} process. It must be finished before update.`,
  updateUnmergedFiles: 'Unmerged files detected. These conflicts must be resolved before update.', // update.process.error.message.unmerged.files
  trackedBranchMissing: (branch: string): string => `The tracked branch ${branch} does not exist`,
  /** restore.notification.failed.title, restore.notification.failed.stash.message */
  localChangesNotRestored: (operation: string): string =>
    `Local changes were not restored. Before ${operation} your uncommitted changes were saved to stash.`,
  /** stash.unstash.unresolved.conflict.warning.notification.title, ...message */
  localChangesRestoredWithConflicts:
    'Local changes were restored with conflicts. Your uncommitted changes were saved to stash. Unstash is not complete, you have unresolved merges in your working tree. Resolve conflicts and drop the stash.',
  pull: 'Pull…', // action.Git.Pull.text
  pullBranchPlaceholder: (remote: string): string => `Branch of ${remote} to pull`,
  pullMerge: 'Merge',
  pullRebase: 'Rebase the current branch on top of incoming changes', // pull.option.rebase
  merge: 'Merge…', // action.Git.Merge.text
  mergeTitle: (branch: string): string => `Merge into ${branch}`, // merge.branch.into.current.title
  mergeNoFf: 'Create a merge commit even if it can be fast-forwarded', // merge.option.no.ff
  mergeFfOnly: 'Merge only if it can be fast-forwarded', // merge.option.ff.only
  mergeSquash: 'Create a single commit for all merged changes', // merge.option.squash
  mergeNoCommit: 'Do not commit the merge result', // merge.option.no.commit
  rebase: 'Rebase…', // action.Git.Rebase.text
  rebaseGroup: 'Rebase', // group.Git.MainMenu.RebaseActions.text
  rebaseTitle: (branch: string): string => `Rebase ${branch} onto`,
  rebasePlain: 'Rebase',
  rebaseMerges: 'Recreate commits topology', // rebase.option.rebase.merges
  unshallow: 'Unshallow Repository', // action.Git.Unshallow.text
  notShallow: 'The repository is not shallow.',
  pushUpToHere: 'Push All up to Here…', // action.Git.PushUpToCommit.text
  pushUpToHereConfirmation: (commit: string, target: string): string =>
    `Push all commits up to ${commit} to ${target}?`,
  pushUpToHereUnavailable: 'The current branch has no tracked branch to push to.',
  pushUpToHereNotOnBranch: 'The commit is not on the current branch.',
  createPatchFromCommit: 'Create Patch…', // action.Vcs.Log.CreatePatch.text
  mergeAbort: 'Abort Merge', // action.Git.Merge.Abort.text
  mergeCommit: 'Commit Merge', // action.Git.Merge.Commit.text
  rebaseAbort: 'Abort Rebase', // action.Git.Rebase.Abort.text
  rebaseContinue: 'Continue Rebase', // action.Git.Rebase.Continue.text
  rebaseSkip: 'Skip Commit', // action.Git.Rebase.Skip.text
  rebaseMessageInstructions: (root: string): string[] => [
    'Git Commit Message', // rebase.interactive.edit.commit.message.dialog.title
    `Git Root: ${root}`,
    'Save and close this tab to continue rebasing.', // rebase.interactive.edit.commit.message.ok.action.title
    'Close it with an empty message to cancel.',
    'Everything below the line is ignored.',
  ],
  cherryPickAbort: 'Abort Cherry-Pick', // action.Git.CherryPick.Abort.text
  cherryPickContinue: 'Continue Cherry-Pick', // action.Git.CherryPick.Continue.text
  revertAbort: 'Abort Revert', // action.Git.Revert.Abort.text
  nothingInProgress: 'No such operation is in progress.',
  cherryPick: 'Cherry-Pick', // action.Vcs.CherryPick.text
  revertCommit: 'Revert Commit', // action.Git.Revert.In.Log.text
  resetBranchToHere: 'Reset Current Branch to Here…', // action.Git.Reset.In.Log.text
  undoCommit: 'Undo Commit…', // action.Git.Uncommit.text
  undoCommitNotHead: 'Undo Commit is only available for the last commit of the current branch.',
  undoCommitRoot: 'The first commit of a repository cannot be undone.',
  undoCommitFailed: 'Cannot Undo Commit', // git.undo.action.cant.undo.commit.failure
  commitParents: (count: number): string => `Selected commit has ${count} parents`, // rebase.log.commit.editing.action.disabled.parents.description
  revertSkippedEmpty: (count: number): string =>
    `${count} ${count === 1 ? 'commit was' : 'commits were'} skipped because there was nothing to revert: the changes are already undone.`,
  cantRevertMergeCommit: 'Reverting merge commits is not allowed', // action.description.cant.revert.merge.commit
  mergeCommitsMixed: 'Merge commits can only be selected together with other merge commits.',
  undoCommitConfirmation: 'Undo the last commit? Its changes stay staged in the working tree.',
  undo: 'Undo',
  resolveConflicts: 'Resolve Conflicts…', // action.Git.ResolveConflicts.text
  operationResolveName: 'Git4Code Resolve or Continue',
  operationAbortName: 'Git4Code Abort Operation',
  conflictsTitle: 'Conflicts', // merge.dialog.title
  noConflicts: 'No conflicts to resolve.',
  acceptYours: 'Accept Yours', // conflicts.accept.yours.action.text
  acceptTheirs: 'Accept Theirs', // conflicts.accept.theirs.action.text
  mergeConflict: 'Merge…',
  conflictYours: 'Yours', // merge.tool.column.yours.status
  conflictTheirs: 'Theirs', // merge.tool.column.theirs.status
  conflictYoursOf: (branch: string): string => `Yours (${branch})`, // merge.tool.column.yours.with.branch.status
  conflictTheirsOf: (branch: string): string => `Theirs (${branch})`, // merge.tool.column.theirs.with.branch.status
  conflictsMerging: (theirs: string, ours: string): string => `Merging branch ${theirs} into branch ${ours}`, // merge.dialog.description.merge.label.text
  // merge.dialog.description.rebase.with.onto.branch / .with.hash / .without.onto.info
  conflictsRebasing: (branch: string | undefined, onto: string | undefined, hash: string | undefined): string =>
    `Rebasing${branch === undefined ? '' : ` branch ${branch}`} onto ${
      onto !== undefined
        ? `branch ${onto}${hash === undefined ? '' : `, revision ${hash}`}`
        : (hash ?? 'diverging branches')
    }`,
  conflictsCurrentCommit: (hash: string, author: string): string => `Current commit ${hash} made by ${author}:`, // merge.dialog.description.rebase.conflict.current.commit
  conflictsCherryPicking: (hash: string, author: string): string =>
    `Conflicts during cherry-picking commit ${hash} made by ${author}`, // merge.dialog.description.cherry.pick.label.text
  conflictModified: 'Modified', // merge.tool.column.status.modified
  conflictDeleted: 'Deleted', // merge.tool.column.status.deleted
  manageRemotes: 'Manage Remotes…', // action.Git.Configure.Remotes.text
  remotesTitle: 'Git Remotes', // remotes.dialog.title
  addRemote: 'Define Remote', // remotes.define.remote
  remoteName: 'Name:', // remotes.define.remote.name
  remoteUrl: 'URL:', // remotes.define.remote.url
  remoteNameInvalid: 'Remote name contains illegal characters', // remotes.define.invalid.remote.name.validation.message
  remoteNameExists: (name: string): string => `Remote name '${name}' is already used`, // remotes.define.duplicate.remote.name.validation.message
  remoteUrlInvalid: 'Invalid remote URL',
  editRemote: 'Edit',
  removeRemote: 'Remove',
  removeRemoteConfirmation: (remote: string): string => `Remove remote ${remote}?`,
  clone: 'Clone…', // action.Git.Clone.text
  resetHead: 'Reset HEAD…', // action.Git.Reset.text
  resetTitle: 'Reset Head', // reset.title
  resetCommit: 'To Commit:', // reset.commit.label
  unknownRevision: (revision: string): string => `Unknown revision: ${revision}`,
  resetType: 'Reset Type:', // reset.type
  resetSoft: 'Soft', // git.reset.mode.soft
  resetSoftDescription: "Files won't change, differences will be staged for commit.", // git.reset.mode.soft.description
  resetMixed: 'Mixed', // git.reset.mode.mixed
  resetMixedDescription: "Files won't change, differences won't be staged.", // git.reset.mode.mixed.description
  resetHard: 'Hard', // git.reset.mode.hard
  resetHardDescription: 'Files will be reverted to the state of the selected commit. Any local changes will be lost.', // git.reset.mode.hard.description
  resetKeep: 'Keep', // git.reset.mode.keep
  resetKeepDescription:
    'Files will be reverted to the state of the selected commit, but local changes will be kept intact.', // git.reset.mode.keep.description
  resetHardConfirmation: (commit: string): string => `Hard reset to ${commit}? All uncommitted changes will be lost.`,
  stash: 'Stash Changes…', // action.Git.Stash.text
  stashTitle: 'Stash', // stash.title
  stashMessage: 'Message:', // stash.message
  stashOptions: 'Options',
  stashKeepIndex: 'Keep index', // stash.keep.index
  stashKeepIndexDescription: 'Changes already added to the index are left intact', // stash.keep.index.tooltip
  stashIncludeUntracked: 'Include untracked', // stash.include.untracked
  stashIncludeUntrackedDescription: 'All untracked files are also stashed', // stash.include.untracked.tooltip
  unstash: 'Unstash Changes…', // action.Git.Unstash.text
  unstashTitle: 'Unstash Changes', // unstash.title
  noStashes: 'No stashes found.',
  nothingToStash: 'No local changes to save.',
  popStash: 'Pop Stash', // unstash.button.pop
  applyStash: 'Apply Stash', // unstash.button.apply
  reinstateIndex: 'Reinstate index', // unstash.reinstate.index
  reinstateIndexDescription: 'Attempt to reinstate index as well as working tree changes', // unstash.reinstate.index.tooltip
  dropStash: 'Drop',
  dropStashConfirmation: (stash: string): string => `Drop stash "${stash}"?`,
  noRemotes: 'No remotes are configured for the repository.',
  remotePlaceholder: 'Remote',
} as const;

/** Stash tab (GitBundle.properties). */
export const StashStrings = {
  showDiff: 'Show Diff',
  pop: 'Pop', // action.Git.Stash.Pop.text
  apply: 'Apply', // action.Git.Stash.Apply.text
  drop: 'Drop', // action.Git.Stash.Drop.text
  clear: 'Clear', // action.Git.Stash.Clear.text
  unstashAs: 'Unstash…', // action.Git.Stash.UnstashAs.text
  unstashAsBranch: 'Unstash as Branch', // action.Git.Stash.UnstashAs.text, unstash.button.branch
  branchName: 'As new branch:', // unstash.branch.label
  dropConfirmation: (stash: string): string => `Drop stash "${stash}"?`,
  notFound: 'The stash no longer exists: it was dropped or popped in the meantime.',
  // notification.title.unstash.failed.index.conflict
  indexConflict:
    'Unstash failed due to an index conflict. The stash was kept; unstash it without reinstating the index.',
  unstashedWithConflicts: 'Unstashed with conflicts', // unstash.unstashed.with.conflicts.error.title
  // stash.unstash.unresolved.conflict.warning.notification.message
  poppedWithConflicts: 'Unstashed with conflicts. The stash was kept: resolve the conflicts and drop the stash.',
  clearConfirmation: 'Clear all stashes? This cannot be undone.',
} as const;

/** Shelf and patches (VcsBundle.properties). */
export const ShelfStrings = {
  shelveChanges: 'Shelve Changes…', // action.ChangesView.Shelve.text
  shelveTitle: 'Shelve Changes', // shelve.changes.dialog.title
  shelveName: 'Shelf name:',
  defaultName: 'Changes', // changes.default.changelist.name
  nothingToShelve: 'There are no local changes in tracked files.',
  shelveFailed: 'Shelving failed', // shelve.changes.action
  showShelf: 'Show Shelf', // action.Vcs.Show.Shelf.text
  unshelve: 'Unshelve', // action.ShelvedChanges.Unshelve.text
  unshelveFailed: 'Unshelving failed',
  unshelvedWithConflicts: 'The shelf was applied with conflicts. It is kept until you remove it.',
  appliedWithConflicts: 'The patch was applied with conflicts.',
  delete: 'Delete', // action.ShelvedChanges.Delete.text
  deleteConfirmation: (shelf: string): string => `Delete shelf "${shelf}"? Its changes are lost.`,
  showPatch: 'Show Patch',
  showDiff: 'Show Diff',
  binaryContent: 'Binary file: the content cannot be shown as text.',
  repositoryNotOpen: (root: string): string => `The repository of the shelf is not open: ${root}`,
  patch: 'Patch', // group.Patch.MainMenu.text
  createPatch: 'Create Patch from Local Changes…', // action.ChangesView.CreatePatch.text
  createPatchTitle: 'Create Patch', // create.patch.commit.action.title
  applyPatch: 'Apply Patch…', // action.ChangesView.ApplyPatch.text
  applyPatchTitle: 'Apply Patch', // apply.patch.action.title
  applyPatchFromClipboard: 'Apply Patch from Clipboard…', // action.ChangesView.ApplyPatchFromClipboard.text
  clipboardNoPatch: 'The clipboard does not contain a patch.',
  patchFiles: 'Patch files',
} as const;

/** Editing commits in the log (GitBundle.properties). */
export const EditStrings = {
  editCommitMessage: 'Edit Commit Message…', // action.Git.Reword.Commit.text
  editCommitMessageTitle: 'Edit Commit Message', // rebase.log.reword.dialog.title
  editMessageInstructions: (commit: string): string[] => [
    `Edit the message of commit ${commit}.`,
    'Save and close this tab to apply the new message.',
    'Close it without changes, or with an empty message, to cancel.',
    'Everything below the line is ignored.',
  ],
  dropCommit: 'Drop Commits', // action.Git.Drop.Commits.text
  dropConfirmation: (subject: string): string => `Drop commit "${subject}"? Its changes are removed from the branch.`,
  dropManyConfirmation: (count: number): string => `Drop ${count} commits? Their changes are removed from the branch.`,
  squashCommits: 'Squash Commits…', // action.Git.Squash.Commits.text
  squashConfirmation: (count: number): string =>
    `Squash ${count} commits into one? The new commit gets their combined messages.`,
  squash: 'Squash',
  drop: 'Drop',
  pushedConfirmation:
    'The commit is already pushed. Editing it rewrites the history of the branch, which then has to be force pushed.',
  editAnyway: 'Edit Anyway',
  pushedToProtected: (branch: string): string => `The commit is already pushed to protected branch '${branch}'`, // rebase.log.commit.editing.action.commit.pushed.to.protected.branch.error.text
  interactiveRebase: 'Interactively Rebase from Here…', // action.Git.Interactive.Rebase.text
  rebaseTitle: 'Rebasing Commits', // rebase.interactive.dialog.title
  startRebasing: 'Start Rebasing', // rebase.interactive.dialog.start.rebase
  rebaseHint: 'Select a commit to change its action or position. Commits are applied from top to bottom.',
  actions: {
    pick: 'Pick', // rebase.entry.action.name.pick
    reword: 'Reword', // rebase.entry.action.name.reword
    squash: 'Squash', // rebase.entry.action.name.squash
    fixup: 'Fixup', // rebase.entry.action.name.fixup
    drop: 'Drop', // rebase.entry.action.name.drop
  },
  moveUp: 'Move Up',
  moveDown: 'Move Down',
  failed: 'Cannot edit commit',
  rebaseStopped: 'The rebase stopped. Resolve the conflicts and use Continue Rebase, or Abort Rebase.',
} as const;

/** Worktrees (GitBundle.properties). */
export const WorktreeStrings = {
  newWorktree: 'New Worktree…', // action.Git.CreateNewWorkingTree.text
  newWorktreeTitle: 'New Worktree', // working.tree.dialog.title
  worktrees: 'Worktrees…', // action.Git.Show.WorkingTrees.text
  branchPlaceholder: 'Branch to check out in the new worktree',
  newBranchPrompt: 'Name of the new branch, created from the current commit:',
  locationPrompt: 'Location of the new worktree:',
  locationInvalid: 'Enter an absolute path.',
  created: (directory: string): string => `Worktree created at ${directory}`,
  openInNewWindow: 'Open in New Window',
  main: 'main worktree',
  locked: 'locked',
  missing: 'directory missing',
  remove: 'Delete', // action.Git.WorkingTrees.Remove.text
  removeConfirmation: (directory: string): string =>
    `Remove the worktree at ${directory}? Its directory is deleted; the branch stays.`,
  removeFailed: 'The worktree contains modified or untracked files.',
  removeLocked: 'The worktree is locked.',
  forceRemove: 'Remove Anyway',
} as const;

/** Push dialog (GitBundle.properties, DvcsBundle.properties). */
export const PushStrings = {
  rejectedTitle: 'Push Rejected', // push.rejected.dialog.title
  rejectedMessage: (branch: string): string =>
    `Push of the current branch "${branch}" was rejected. Remote changes need to be merged before pushing.`, // push.rejected.only.one.git.repo, push.rejected.merge.needed
  rejectedMerge: 'Merge', // push.rejected.merge
  rejectedRebase: 'Rebase', // push.rejected.rebase
  rejected: (target: string): string => `Push to ${target} was rejected`, // push.notification.description.rejected
  rejectedAndConflicts:
    'Push was canceled, because there were conflicts during the update. Check that conflicts were resolved correctly, and invoke push again.', // push.notification.description.rejected.and.conflicts
  rejectedAndFailed: 'Push was rejected, and update failed with an error', // push.notification.description.rejected.and.failed
  remote: 'Remote',
  targetBranch: 'Target branch',
  pushTags: 'Push tags', // push.dialog.push.tags
  tagsAll: 'All', // push.dialog.push.tags.combo.all
  tagsCurrentBranch: 'Current Branch', // push.dialog.push.tags.combo.current.branch
  cancel: 'Cancel',
  loading: 'Loading…',
  nothingToPush: 'No commits to push', // push.dialog.nothing.to.push
  noDifferences: 'No differences', // push.no.differences
  commitTooltip: (hash: string, date: string, author: string, message: string): string =>
    `${hash}  ${date}  by ${author}\n\n${message}`, // push.commit.node.tooltip.0.hash.1.date.2.author.3.message
  moreActions: 'More Actions',
  commitCount: (count: number, more: boolean): string =>
    count === 0 ? '' : `${count}${more ? '+' : ''} ${count === 1 ? 'commit' : 'commits'}`,
  pushing: (target: string): string => `Pushing to ${target}…`, // push.progress.title
  pushed: (target: string): string => `Pushed to ${target}`, // push.notification.single.repo.success.title
} as const;
