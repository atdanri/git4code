# Changelog

All notable changes of Git4Code. Each version is a Git tag `v<version>`; its VSIX file is attached to the GitHub release of that tag.

## 0.1.1

* Log: loads faster and no longer reloads on every change of the working tree. The change detection compared repositories by object identity, but vscode.git hands out a new object on every access, so every status event, refresh and every time the view was shown again reloaded the whole log.
* Log: one git process less on the way to the first page; user.name is read alongside the refs.
* Log: git processes of a superseded load or of the details of a previously selected commit are stopped. `git branch --contains` can take seconds in repositories with many branches and no commit-graph; while the selection moved, these processes piled up.
* Commit view, Stash, branch widget: listeners of a closed repository are removed again. Add: one `git add` per repository instead of one per file.

## 0.1.0

* First version: Commit view, Log with graph and filters, file and selection history, Annotate, branches popup, Git menu with Push dialog, Update Project, Pull, Merge, Rebase, Reset, Resolve Conflicts, Stash, Shelf, Worktrees and patches.
