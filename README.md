# Git4Code

Git tool windows for VS Code: a commit view with checkboxes, a log with graph and filters, file and selection history, annotate, a branches popup, and a Git menu with dialogs for the common operations. The model for Git4Code is the Git plugin [git4idea](https://github.com/JetBrains/intellij-community/tree/master/plugins/git4idea).

Git4Code complements the built-in Git support of VS Code and does not replace it. It uses the built-in Git extension for repositories, status and sign-in.

> **Important to note:** The developer of this extension is not a professional Node.js/TypeScript developer. The extension was primarily built using AI. The aim was to port as much of the functionality of the [git4idea](https://github.com/JetBrains/intellij-community/tree/master/plugins/git4idea) plugin – which I have come to appreciate over the years – to VS Code. My thanks go to the developers of git4idea, who have created my favourite Git UI with this project.

## Installation

Download `git4code-<version>.vsix` from the [Releases](https://github.com/atdanri/git4code/releases) page and install it in VS Code with **Extensions: Install from VSIX…** (command palette), or run `code --install-extension git4code-<version>.vsix`. The [CHANGELOG](CHANGELOG.md) lists the changes of each version.

## Requirements

* VS Code 1.100 or newer
* Git, and the built-in Git extension enabled

## Where to find things

| Place | What it shows |
|---|---|
| Activity bar, **Commit** | Changed and unversioned files with checkboxes, commit message, Amend, Commit / Commit and Push |
| Panel, **Git** | The tabs Log, Stash, Shelf and Worktrees |
| Status bar, **Git** | The Git menu with all operations |
| Status bar, branch name | The branches popup |
| Context menu **Git** | In the editor, in the Explorer and on editor tabs |
| Command palette | All commands, prefixed with `Git4Code:` |

## Features

* **Commit view:** changed files grouped by directory or as a flat list; commit exactly the checked files, Amend, message history, Commit and Push. Per file: Show Diff, Jump to Source, Rollback, Shelve Changes, Add to .gitignore, Delete.
* **Log:** commit table with graph, refs, author and date, loaded page by page. Filters for text or hash (Regex, Match Case), branch, user, date and paths; branches tree; details pane with changed files. The context menu of a commit offers Cherry-Pick, Checkout Revision, Reset, Revert, Create Patch, Edit Commit Message, Fixup, Squash, Drop, Interactive Rebase, New Branch, New Tag and more. Further logs open as editor tabs.
* **History:** Show History for a file or folder, Show History for Selection for selected lines, Show Diff, Compare with Revision, Compare with Branch or Tag, Show Current Revision.
* **Annotate:** Annotate with Git Blame shows date and author in front of every line, shaded by age. The hover offers Show Diff, Copy Revision Number, Select in Git Log, Annotate Revision and Annotate Previous Revision.
* **Branches:** popup with Recent, Local, Remote and Tags, tracking state and Fetch. Per branch: Checkout, New Branch from, Compare, Merge, Rebase, Update, Push, Pull, Rename, Delete.
* **Operations:** Push dialog (target branch, outgoing commits, tags, Force Push), Update Project, Pull, Merge, Rebase with Abort / Continue / Skip, Resolve Conflicts, Reset HEAD, New Tag, Manage Remotes, Unshallow Repository.
* **Stash, Shelf, Worktrees:** each has its own tab. Create Patch, Apply Patch and Apply Patch from Clipboard.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `git4code.keymap.enabled` | `false` | Enables the additional keyboard shortcuts (see below) |
| `git4code.update.method` | `ask` | How Update Project integrates incoming changes: `ask`, `merge` or `rebase` |
| `git4code.push.protectedBranches` | `["main", "master"]` | Force Push to these branches is refused; each entry is a regular expression matching the whole branch name, e.g. `release/.*` |
| `git4code.log.highlightCherryPicked` | `false` | Dims commits of another branch whose change the current branch already contains |
| `git4code.branches.showRecent` | `true` | Shows the branches checked out last at the top of the branches popup |
| `git4code.branches.showTags` | `true` | Shows tags in the branches popup |
| `git4code.branches.groupByDirectory` | `false` | Lists branches with a slash in their name under their directory |
| `git4code.annotate.ignoreWhitespaces` | `true` | Whitespace-only changes do not count as a change of a line |
| `git4code.annotate.detectMovementsWithinFile` | `false` | Lines moved within the file keep the commit that wrote them |
| `git4code.annotate.detectMovementsAcrossFiles` | `false` | Lines moved or copied from other files keep the commit that wrote them |

## Keyboard shortcuts

The shortcuts are off by default, because they replace VS Code shortcuts on the same keys (for example all chords that start with `Ctrl+K`). Turn them on with `git4code.keymap.enabled`.

| Shortcut | Action |
|---|---|
| `Ctrl+K` | Commit |
| `Ctrl+Shift+K` | Push |
| `Ctrl+T` | Update Project |
| `Ctrl+Alt+A` | Add |
| `Ctrl+Alt+Z` | Rollback |
| `Ctrl+D` (in the Explorer) | Show Diff |
| ``Ctrl+Shift+` `` | Branches |
| `Ctrl+Alt+N` | New Branch |
| ``Alt+` `` | Git menu |

On macOS `Cmd` takes the place of `Ctrl`, except for Branches; the Git menu is on `Ctrl+V`.

## Known limitations

* Most dialogs are quick picks and input boxes; the Push dialog and further logs open as editor tabs.
* Annotations are shown in front of the line text and their actions are in the hover.
* There are no changelists, and single lines of a file cannot be committed.
* Functions specific to GitHub and GitLab (pull requests, reviews) are not available.

## Development

```sh
npm install
npm run build      # bundle the extension and the webviews into dist/
npm run check      # type check, lint and formatting check
npm test           # build, then run the tests in a VS Code instance
npm run package    # checks, release build and git4code-<version>.vsix
```

Press `F5` in VS Code to start an Extension Development Host with the extension loaded.

A release: move the entries under "Unreleased" in [CHANGELOG.md](CHANGELOG.md) to a section `## <version>` and commit, then run `npm version <version>` (sets the version, commits `Release v<version>` and creates the tag `v<version>`) and `git push --follow-tags`. The tag starts the workflow `.github/workflows/release.yml`, which tests, packages and attaches the VSIX to a GitHub release with the notes of that version.

## License

Apache-2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE).

Git4Code re-implements behavior of the IntelliJ Git plugin of IntelliJ IDEA Community Edition (Apache-2.0, Copyright JetBrains s.r.o. and contributors) in TypeScript; no code of the original is included. UI labels are taken from its message bundles. See [THIRD_PARTY.md](THIRD_PARTY.md).

Git4Code is not affiliated with or endorsed by JetBrains. IntelliJ IDEA is a trademark of JetBrains s.r.o.
