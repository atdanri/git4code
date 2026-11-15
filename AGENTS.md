# AGENTS.md

## Goal
This folder holds a **VS Code extension** that re-implements the Git plugin of IntelliJ ([`git4idea`](https://github.com/JetBrains/intellij-community/tree/master/plugins/git4idea) plus the VCS platform).
Look, handling and behavior should match the original as closely as possible.
The extension **complements** the built-in Git support of VS Code and does not replace it.

## Sources
* **Context material is kept apart from the extension in `./context`.** The folder is listed in `.gitignore`, is not committed and is not part of the extension package. The `AGENTS.md` in the intellij-community checkout there only applies to work on the original and is not authoritative for this project.
* **./context/img**: screenshots of the original in IntelliJ (`history`, `historyForSelection`, `annotate`, `menu`, `mainMenu`). They are the binding reference for the look.
* **Source code:** https://github.com/jetbrains/intellij-community (Apache-2.0)
  * [`plugins/git4idea`](https://github.com/JetBrains/intellij-community/tree/master/plugins/git4idea): the Git plugin itself (actions, UI, git commands, messages).
  * `platform/vcs-api`, `platform/vcs-impl`, `platform/vcs-log`: the common VCS base (commit UI, changelists, history, annotate, log).
  * The plugin descriptor XML (`plugin.xml` or `intellij.vcs.git.xml`) lists actions, extensions, tool windows and settings. It serves as the **feature map**.
  * Texts and labels are in `GitBundle.properties` and `VcsBundle.properties`. Take over the **labels and their order** from the original, so that the UI feels familiar.
* **Check out** the original code **locally**, outside of the extension code, to `./context/intellij-community`.
  A shallow, sparse checkout is enough: `git clone --depth 1 --filter=blob:none --sparse <url>`, then `git sparse-checkout set plugins/git4idea platform/vcs-api platform/vcs-impl platform/vcs-log`.
  The descriptor with actions and menus is `plugins/git4idea/backend/resources/intellij.vcs.git.backend.xml`, the texts are in `plugins/git4idea/shared/resources/messages/GitBundle.properties`.

## Procedure
1. **Feature inventory:** from the descriptor XML and the screenshots, create a list in `context/features.md`: feature, IntelliJ source, VS Code counterpart, status (`todo` / `wip` / `done` / `n/a`). This inventory is internal: it lives in `context/` and is not committed.
2. **Prioritize:** basic functions first. A small MVP that runs comes before completeness.
3. **Per feature:** read the behavior of the original in the source code, look at the screenshot, then implement it in VS Code and secure it with a short test or a manual check.
4. Record **deviations** from the original (limits of the platform) with a short reason in `context/features.md`.

### MVP order (suggestion)
1. Project scaffold (TypeScript, build, debug launch), access to git through the `vscode.git` API.
2. **Commit view:** changed files in groups, selection by checkbox, commit message, amend, diff per file.
3. **Git log / history:** commit list with graph, filters (branch, author, date, text), details and diff of a commit.
4. **History for a file** and **history for a selection** (see `history.png`, `historyForSelection.png`).
5. **Annotate** (blame) in the gutter column (see `annotate.png`).
6. **Branches:** popup to switch, create, rename, delete, merge, rebase, compare.
7. **Menus** as in the original (see `menu.png`, `mainMenu.png`): Git menu, context menus, command palette, keyboard shortcuts.
8. After that: stash, a counterpart of the shelf, cherry-pick, revert, reset, tags, conflict resolution, fetch/pull/push with dialogs.

## Scope
* **Functions specific to GitHub and GitLab** (pull requests, reviews, issues) are **not** implemented, only recorded as `TODO` in `context/features.md`.
* **Cannot be carried over**, so enter as `n/a` with a reason: functions specific to IntelliJ such as PSI/refactoring integration and changelists, as far as VS Code has no counterpart.

## Working with VS Code
* Use the **built-in `vscode.git` extension API** (`vscode.extensions.getExtension('vscode.git').exports.getAPI(1)`) first: repositories, status, branches, commit, events.
* Own git calls (for example `git log` with a format, `blame --porcelain`) only where the API is not enough. For those use `child_process`/`simple-git` with `execFile` (never a shell string), arguments as an array.
* No functionality that duplicates built-in features, unless the behavior of the original is clearly better. Own commands get a uniform prefix (`Git4Code`), so that they cannot be confused with the built-in ones.
* File status, repositories and events come from the git API. Do not poll, react to events.

### Mapping IntelliJ → VS Code
| IntelliJ | VS Code |
|---|---|
| Actions / menus | `contributes.commands`, `menus`, `keybindings` |
| Tool window (Commit, Log, Branches) | View container with TreeView or WebviewView |
| Settings | `contributes.configuration` |
| Diff viewer | `vscode.diff` with `TextDocumentContentProvider` |
| Annotate / gutter | `TextEditorDecorationType`, hover |
| Status bar (branch widget) | `StatusBarItem` |
| Complex dialogs, log graph | Webview |
| Notifications | `window.showInformationMessage` and the like |

## Technical requirements
* **TypeScript**, strict mode. Build with esbuild or tsc. Tests with `@vscode/test-electron`. Linting with ESLint.
* **Dependencies** are installed locally in the project folder (`package.json`, `node_modules`). No global installations. Pin versions (commit the lockfile).
* Set the current minimum version of VS Code in `engines.vscode` and choose the APIs accordingly.
* Load large amounts of data (log) **paginated and lazily**. Never the whole log of a repository at once.
* Webviews: set a Content Security Policy, type the messages between extension and webview, use the theme variables of VS Code (`--vscode-*`) for colors, so that Light/Dark/High Contrast work.
* Keep UI texts centrally in one file (original labels from the bundles); localization should stay possible later.
* **All comments, READMEs and similar documents in the project are written in English.**

## License and handling of the original
* intellij-community is licensed under **Apache-2.0**. Taking over concepts, behavior and structure is permitted. If code or text resources are taken over to a notable extent, the license notice and attribution have to be kept (`NOTICE` / `THIRD_PARTY.md`).
* The code is Kotlin/Java against the IntelliJ platform and cannot be taken over directly. It is **read and re-implemented in TypeScript**.
* Do not copy icons and trademarks of JetBrains 1:1. Use the codicons of VS Code instead, or draw own icons.

## Tools in this environment
* **REA** (`reverse-engineer-anything`, MCP) is installed but **normally not needed**, because the source code is open. Only use it when a behavior cannot be understood from the source code, for example with an installed build of the plugin.
* For source code analysis, reading and searching in the checked-out repository is enough.

## How agents work here
* Small, verifiable steps. Build and test after every feature.
* Before every implementation, look at the matching screenshot in `./context/img` and read the behavior of the original in the source code.
* Keep `context/features.md` up to date. Record open questions and deviations there, do not hide them in the code.
* Change nothing outside of this project folder unless explicitly asked to.
* For coordination use Fable 5.2 or Opus 5.5, for simple development Sonnet 5.5 and for very small tasks Haiku 5.5.
