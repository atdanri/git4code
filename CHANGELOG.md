# Changelog

All notable changes of Git4Code. Each version is a Git tag `v<version>`; its VSIX file is attached to the GitHub release of that tag.

## 0.2.2

Look and behavior compared with IntelliJ.

**Log**

* Graph: long edges hidden behind arrows, subjects aligned, merge commits greyed out.
* Ref labels: compact, sorted as in the original, Detached HEAD shown.
* Author marked with `*` when the committer differs; e-mail in the details.
* Dates shown as Today / Yesterday.
* Branches tree: current branch first, grouped by directory, colored ↙/↗ counts, no `origin/HEAD`.
* Changes tree with root node and file counts.
* A ref to a missing commit no longer breaks the log.

**Branches**

* Favorites (star); main/master by default.
* Popup: missing actions added, Recent fixed, no tracking text for a gone upstream.
* Branch widget shows tag, detached HEAD and merge/rebase/cherry-pick state.
* Continue/Resolve and Abort buttons next to the widget.

**Merge, rebase, conflicts**

* Git menu matches the original during merge and rebase; new Commit Merge.
* Conflicts list names the branches and the changed or deleted side.
* Resolve Conflicts only shown with conflicts.
* Continue Rebase opens the commit message for editing.
* A rebase stopped at `break`/`exec` is detected.
* Revert of several commits no longer hangs on an empty revert.

**Push**

* Rejected push offers Merge or Rebase, then pushes again; setting `git4code.push.autoUpdateIfRejected`.
* Dialog: file tree, Force Push in the Push button menu, tag mode All / Current Branch.

**Other**

* Annotate: last name by default (`git4code.annotate.names`), Today / Yesterday, aligned columns.
* Reword keeps lines starting with `#`.
* Stash and shelf lists: readable subject, file count, Today.
* New Worktree no longer deletes a branch that differs only in case.
* Labels and menu order aligned with the original.

## 0.2.1

**Log and history**

* A changed file in the details of a commit opens its diff again on double click. The first click rebuilt the rows of the tree, so the double click got lost.
* Show History on the root folder of a repository, or on the empty area of the Explorer, shows the history of the whole repository. Before, a paths filter left over from the history of a subfolder stayed active.
* New command Show History of Repository, also in the Git submenu of the Explorer title bar, so the root folder of a workspace has a Git menu as well.

## 0.2.0

The git logic was reviewed against git4idea; the following changes come from that review.

**Diffs**

* Compare with Branch or Tag and the other diffs against a branch or `HEAD` showed the content from before a fetch or commit. VS Code keeps a loaded document by its URI, which contained the ref name; it now contains the commit hash.

**Branches, fetch, update and push**

* Checkout of a remote branch `origin/x` when a local `x` exists moves `x` to the remote state. If `x` has commits of its own, it offers Rebase onto Remote or Drop Local Commits; if `x` tracks another branch, it asks for a new name.
* Smart Checkout is no longer offered when untracked files are in the way; they are listed in an error instead. Smart Checkout no longer stashes untracked files and restores the staged changes (`stash pop --index`).
* Fetch prunes remote branches that were deleted on the server, from the Git menu as from the branches popup.
* Update Project, Pull and Update share one routine: they refuse while a merge, rebase, cherry-pick or revert is in progress or files are unmerged, fetch the whole remote, skip a branch with nothing incoming, keep local changes and use the update method from `git4code.update.method` for the current branch as well.
* Force Push uses a lease pinned to the remote commit the Push dialog showed, so commits fetched meanwhile are not overwritten. Tags go into the same push; upstream is set only for a new remote branch.
* Push, delete of a remote branch and checkout use full ref names and `--`, so branches named like a tag or a path work. Deleting a remote branch that is already gone prunes the stale ref.
* New Branch from a remote branch tracks it. Checkout Tag or Revision always gives a detached HEAD.
* Rename Branch offers to unset the upstream. Branch names that clash with a remote branch or a branch directory are rejected. Rebase and Merge from the popup keep local changes.
* Manage Remotes can rename a remote and fetches a remote after adding or editing it.
* Deleting a local branch offers Restore and Delete Tracked Branch.
* **Changed setting:** the patterns of `git4code.push.protectedBranches` are regular expressions, as in git4idea (`release/.*` instead of `release/*`).

**Commit**

* Committing the checked files works during a cherry-pick or revert. During a merge, staged changes of unchecked files are no longer committed. Unmerged files block the commit.
* A file removed with `git rm --cached` is listed apart from its untracked copy, and committing the removal works.
* Rollback of conflicts no longer stops halfway when a file does not exist in `HEAD`.
* Amend takes the message from the repository of the checked changes. Commit messages are stored as UTF-8 regardless of `i18n.commitEncoding`.
* Commit and Rollback refresh the status first and warn instead of committing fewer files when checked changes are gone.

**Shelf, stash and worktrees**

* Shelve no longer reads and drops an unrelated stash when git had nothing to stash (for example only a submodule change).
* Shelf patches and Create Patch no longer depend on the user's diff settings (`diff.noprefix`, external diff, textconv); a shelf patch is checked before its stash is dropped.
* Apply Patch with a three-way merge no longer leaves the changes staged.
* Unstash offers Reinstate Index and conflict resolution. Stash actions check that the entry still is the one in the list.
* Shelved binary and large files are shown correctly. The Worktrees view refreshes on repository changes.

**Log, history and annotate**

* File history follows renames like git4idea instead of `git log --follow`, so merges and history on side branches are no longer missing. Path filters use `--full-history --simplify-merges`.
* The log no longer fails when a file is named like a revision (e.g. `HEAD`), and is no longer broken by `log.showSignature` or `log.follow` in the user's configuration.
* With several repositories, paging no longer skips a commit and commits are merged by commit time.
* Annotate handles files with a BOM or in another encoding, and refreshes after a commit, pull or checkout.
* Commits on a protected remote branch cannot be edited or undone. Undo Commit refuses merge commits; Revert refuses them and is hidden for them.
* Reword skips the commit hooks. Cherry-pick skips commits that became empty and adds `-x` for commits of a protected branch.

## 0.1.1

* Log: loads faster and no longer reloads on every change of the working tree. The change detection compared repositories by object identity, but vscode.git hands out a new object on every access, so every status event, refresh and every time the view was shown again reloaded the whole log.
* Log: one git process less on the way to the first page; user.name is read alongside the refs.
* Log: git processes of a superseded load or of the details of a previously selected commit are stopped. `git branch --contains` can take seconds in repositories with many branches and no commit-graph; while the selection moved, these processes piled up.
* Commit view, Stash, branch widget: listeners of a closed repository are removed again. Add: one `git add` per repository instead of one per file.

## 0.1.0

* First version: Commit view, Log with graph and filters, file and selection history, Annotate, branches popup, Git menu with Push dialog, Update Project, Pull, Merge, Rebase, Reset, Resolve Conflicts, Stash, Shelf, Worktrees and patches.
