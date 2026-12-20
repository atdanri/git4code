import * as path from 'node:path';
import * as vscode from 'vscode';
import type { GitSource } from '../git/exec';
import { currentRepository, gitSource, pickRepository, repositoryKey } from '../git/gitApi';
import { commitsInRange, isProtectedBranch, operationInProgress, type OperationState } from '../git/operations';
import { preserveLocalChanges } from '../git/preserveChanges';
import {
  branchDirectories,
  refNames,
  validateBranchName,
  validateTagName,
  type BranchNameConflicts,
} from '../git/refNames';
import { emptyRevisionUri, revisionUri } from '../git/revisionUri';
import { resolveCommit } from '../log/logLoader';
import { shortHash } from '../shared/hash';
import {
  BranchStrings,
  deleteBranchConfirmation,
  MenuStrings,
  newTagTitle,
  OperationStrings,
  pushConfirmation,
  Strings,
  WorktreeStrings,
} from '../strings';
import type { API, Repository } from '../typings/git';
import { errorText, runOperation, separator, withProgress } from '../util/ui';
import {
  branchTip,
  changedFilesAgainst,
  checkoutAndRebase,
  deleteRemoteBranch,
  checkoutNewBranch,
  checkoutProblem,
  checkoutRef,
  loadBranches,
  planRemoteCheckout,
  recentBranches,
  renameBranch,
  restoreBranch,
  smartCheckout,
  type BranchInfo,
} from './branchOperations';
import { favoriteBranches } from './favorites';
import { currentTrackedBranch, pickUpdateMethod, updateBranch, type UpdateMethod } from './update';

interface ActionItem extends vscode.QuickPickItem {
  run?: () => Promise<unknown>;
}

/** The names a new branch name must not take (GitBranchValidator). */
interface BranchNames {
  /** The local branches. */
  existing: ReadonlySet<string>;
  conflicts: BranchNameConflicts;
}

/** The text of the branch widget during an operation (git.status.bar.widget.text.*). */
function operationText(operation: OperationState, branch: string): string {
  switch (operation.kind) {
    case 'merge':
      return BranchStrings.widgetMerging(branch);
    case 'rebase':
      return BranchStrings.widgetRebasing(branch);
    case 'cherryPick':
      return BranchStrings.widgetCherryPicking(branch);
    case 'revert':
      return BranchStrings.widgetReverting(branch);
  }
}

function trackingDescription(branch: BranchInfo): string {
  const upstream = branch.upstream;
  // A tracked branch that was deleted on the remote shows nothing, as in the popup of the original.
  if (!upstream || upstream.gone) {
    return '';
  }
  // Incoming and outgoing as the original shows them: ↙ incoming, ↗ outgoing.
  const counts = [upstream.behind > 0 ? `↙${upstream.behind}` : '', upstream.ahead > 0 ? `↗${upstream.ahead}` : '']
    .filter(Boolean)
    .join(' ');
  return [upstream.name, counts].filter(Boolean).join('  ');
}

/**
 * Git.Branches (GitBranchesTreePopup) and the branch widget: a list of the branches,
 * and for the chosen branch the actions of its submenu in the original.
 */
export class BranchesController implements vscode.Disposable {
  private readonly statusBarItem = vscode.window.createStatusBarItem(
    'git4code.branches',
    vscode.StatusBarAlignment.Left,
    0,
  );
  /** GitMergeRebaseWidget: next to the widget, the action that resolves or continues and the one that aborts. */
  private readonly resolveItem = vscode.window.createStatusBarItem(
    'git4code.operation.resolve',
    vscode.StatusBarAlignment.Left,
    -0.001,
  );
  private readonly abortItem = vscode.window.createStatusBarItem(
    'git4code.operation.abort',
    vscode.StatusBarAlignment.Left,
    -0.002,
  );
  private readonly repositoryListeners = new Map<string, vscode.Disposable>();
  private readonly disposables: vscode.Disposable[];

  /** `openPushDialog` opens the Push dialog for the current branch of a repository. */
  constructor(
    private readonly api: API,
    private readonly openPushDialog: (repository: Repository) => void,
  ) {
    this.statusBarItem.name = BranchStrings.widgetName;
    this.statusBarItem.command = 'git4code.branches';
    this.resolveItem.name = OperationStrings.operationResolveName;
    this.resolveItem.color = new vscode.ThemeColor('charts.green');
    this.abortItem.name = OperationStrings.operationAbortName;
    this.abortItem.color = new vscode.ThemeColor('charts.red');
    const watch = (repository: Repository): void => {
      this.repositoryListeners.get(repositoryKey(repository))?.dispose();
      this.repositoryListeners.set(
        repositoryKey(repository),
        repository.state.onDidChange(() => {
          this.updateWidget();
        }),
      );
    };
    api.repositories.forEach(watch);
    this.disposables = [
      this.statusBarItem,
      this.resolveItem,
      this.abortItem,
      api.onDidOpenRepository((repository) => {
        watch(repository);
        this.updateWidget();
      }),
      api.onDidCloseRepository((repository) => {
        // The event hands out another object for the repository than the open event did.
        this.repositoryListeners.get(repositoryKey(repository))?.dispose();
        this.repositoryListeners.delete(repositoryKey(repository));
        this.updateWidget();
      }),
      vscode.window.onDidChangeActiveTextEditor(() => {
        this.updateWidget();
      }),
    ];
    this.updateWidget();
  }

  dispose(): void {
    for (const disposable of [...this.repositoryListeners.values(), ...this.disposables]) {
      disposable.dispose();
    }
  }

  /** Git.Branches: the popup with actions and all branches. */
  async showPopup(): Promise<void> {
    const repository = await this.pickRepository();
    if (!repository) {
      return;
    }
    const source = this.source(repository);
    const fetchButton: vscode.QuickInputButton = {
      iconPath: new vscode.ThemeIcon('repo-fetch'),
      tooltip: BranchStrings.fetch,
    };
    const picker = vscode.window.createQuickPick<ActionItem & { branch?: BranchInfo }>();
    picker.title = `${BranchStrings.popupTitle}: ${path.basename(source.root)}`;
    picker.placeholder = BranchStrings.searchPlaceholder;
    picker.matchOnDescription = true;
    picker.buttons = [fetchButton];

    const load = async (): Promise<void> => {
      picker.busy = true;
      try {
        const branches = await loadBranches(source);
        const groupByDirectory = vscode.workspace
          .getConfiguration('git4code.branches', repository.rootUri)
          .get<boolean>('groupByDirectory', false);
        // The part of the name in front of the last slash; for remote branches behind the remote.
        const directoryOf = (branch: BranchInfo): string => {
          const slash = branch.name.lastIndexOf('/');
          return slash < 0 ? '' : branch.name.slice(0, slash);
        };
        const favorite = (branch: BranchInfo): boolean =>
          branch.kind !== 'tag' && favoriteBranches.isFavorite(branch.ref);
        // The icons of GitBranchesTreeRenderer: the current branch, favorites (a star), the other branches.
        const iconOf = (branch: BranchInfo, other = 'git-branch'): string =>
          branch.kind === 'tag' ? 'tag' : branch.current ? 'check' : favorite(branch) ? 'star-full' : other;
        // Toggles the star, as clicking the star in the popup of the original.
        const favoriteButton = (branch: BranchInfo): vscode.QuickInputButton[] =>
          branch.kind === 'tag'
            ? []
            : [
                {
                  iconPath: new vscode.ThemeIcon(favorite(branch) ? 'star-full' : 'star-empty'),
                  tooltip: BranchStrings.toggleFavorite,
                },
              ];
        const group = (label: string, kind: BranchInfo['kind']): (ActionItem & { branch?: BranchInfo })[] => {
          // The current branch first, then the favorites, as BranchTreeNodeComparator orders the tree.
          const rank = (branch: BranchInfo): number => (branch.current ? 0 : favorite(branch) ? 1 : 2);
          const ofKind = branches.filter((branch) => branch.kind === kind).sort((a, b) => rank(a) - rank(b));
          if (ofKind.length === 0) {
            return [];
          }
          const toItem = (branch: BranchInfo): ActionItem & { branch?: BranchInfo } => ({
            label: `$(${iconOf(branch)}) ${branch.name}`,
            description: branch.current
              ? [BranchStrings.currentBranch, trackingDescription(branch)].filter(Boolean).join('  ')
              : trackingDescription(branch),
            buttons: favoriteButton(branch),
            branch,
          });
          if (!groupByDirectory) {
            return [separator(label), ...ofKind.map(toItem)];
          }
          // Group by Directory: a list has no tree, so every directory gets its own separator.
          const directories = [...new Set(ofKind.map(directoryOf))].sort((a, b) => a.localeCompare(b));
          return directories.flatMap((directory) => [
            separator(directory === '' ? label : `${label} / ${directory}`),
            ...ofKind.filter((branch) => directoryOf(branch) === directory).map(toItem),
          ]);
        };
        // Git.Branches.Popup.Settings: Show Recent Branches, Show Tags
        const config = vscode.workspace.getConfiguration('git4code.branches', repository.rootUri);
        const recentNames = config.get<boolean>('showRecent', true) ? await recentBranches(source, 5) : [];
        const recent = recentNames.flatMap((name) => {
          // The current branch is part of Recent in the original as well.
          const branch = branches.find((other) => other.kind === 'local' && other.name === name);
          return branch
            ? [
                {
                  label: `$(${iconOf(branch, 'history')}) ${branch.name}`,
                  description: trackingDescription(branch),
                  buttons: favoriteButton(branch),
                  branch,
                },
              ]
            : [];
        });
        const command = (id: string) => async (): Promise<unknown> => vscode.commands.executeCommand(id);
        picker.items = [
          // Git.Experimental.Branch.Popup.Actions, then the actions of GitBranchesTreePopup.
          { label: `$(arrow-down) ${OperationStrings.updateProject}…`, run: command('git4code.updateProject') },
          { label: `$(git-commit) ${MenuStrings.commit}`, run: command('git4code.commit') },
          { label: `$(arrow-up) ${OperationStrings.push}`, run: command('git4code.push') },
          separator(),
          { label: `$(plus) ${BranchStrings.newBranch}`, run: () => this.newBranch(repository) },
          { label: `$(list-tree) ${WorktreeStrings.newWorktree}`, run: command('git4code.newWorktree') },
          { label: `$(tag) ${BranchStrings.checkoutTagOrRevision}`, run: () => this.checkoutTagOrRevision(repository) },
          ...(recent.length > 0 ? [separator(BranchStrings.recent), ...recent] : []),
          ...group(BranchStrings.local, 'local'),
          ...group(BranchStrings.remote, 'remote'),
          ...(config.get<boolean>('showTags', true) ? group(BranchStrings.tags, 'tag') : []),
        ];
      } catch (error) {
        void vscode.window.showErrorMessage(errorText(error));
      } finally {
        picker.busy = false;
      }
    };

    picker.onDidTriggerButton(async () => {
      picker.busy = true;
      try {
        await repository.fetch({ all: true, prune: true });
      } catch (error) {
        void vscode.window.showErrorMessage(`${Strings.fetchFailed}: ${errorText(error)}`);
      }
      await load();
    });
    picker.onDidTriggerItemButton(async ({ item }) => {
      if (item.branch) {
        await favoriteBranches.toggle(item.branch.ref);
        const active = item.branch.ref;
        await load();
        // Keep the place in the list.
        picker.activeItems = picker.items.filter((other) => other.branch?.ref === active).slice(0, 1);
      }
    });
    picker.onDidAccept(() => {
      const [item] = picker.selectedItems;
      picker.hide();
      if (item?.branch) {
        void this.showActions(repository, item.branch);
      } else {
        void item?.run?.();
      }
    });
    picker.onDidHide(() => {
      picker.dispose();
    });
    picker.show();
    await load();
  }

  /** The actions of one branch; `ref` is a full ref name (from the branches tree of the log). */
  async showActionsForRef(repository: Repository | undefined, ref: string | undefined): Promise<void> {
    if (!repository || !ref) {
      return;
    }
    const branches = await loadBranches(this.source(repository));
    const branch = branches.find((candidate) => candidate.ref === ref);
    if (branch) {
      await this.showActions(repository, branch);
    }
  }

  /** Git.CreateNewBranch: creates a branch at `from` (default: HEAD) and checks it out. */
  async newBranch(repository?: Repository, from?: string): Promise<void> {
    const target = repository ?? (await this.pickRepository());
    if (!target) {
      return;
    }
    const source = this.source(target);
    const name = await this.askBranchName(BranchStrings.createNewBranch, '', await this.branchNames(source));
    if (name) {
      // GitCheckoutOperation with a new branch: `checkout -b <name> <from> --`, tracking a remote branch.
      await this.runCheckout(target, BranchStrings.newBranch, (force) =>
        checkoutNewBranch(source, name, from ?? 'HEAD', { force }),
      );
    }
  }

  /** Git.Tag: creates a tag on HEAD. */
  async newTag(): Promise<void> {
    const repository = await this.pickRepository();
    const head = repository?.state.HEAD;
    if (!repository) {
      return;
    }
    if (!head?.commit) {
      void vscode.window.showWarningMessage(BranchStrings.noCommitsYet);
      return;
    }
    const tags = await refNames(this.source(repository), 'tags').catch(() => new Set<string>());
    const name = await vscode.window.showInputBox({
      title: newTagTitle(head.name ?? shortHash(head.commit)),
      prompt: Strings.logTagName,
      validateInput: (input) => validateTagName(input, tags),
    });
    if (name?.trim()) {
      await runOperation(BranchStrings.newTag, repository, () => repository.tag(name.trim(), '', 'HEAD'));
    }
  }

  private async showActions(repository: Repository, branch: BranchInfo): Promise<void> {
    const picked = await vscode.window.showQuickPick(this.actions(repository, branch), { title: branch.name });
    await picked?.run?.();
  }

  private actions(repository: Repository, branch: BranchInfo): ActionItem[] {
    const source = this.source(repository);
    const current = repository.state.HEAD?.name;
    const name = branch.name;
    const quoted = `'${name}'`;
    const onCurrent = current === undefined ? [] : [current];
    const action = (label: string, run: () => Promise<unknown>): ActionItem => ({ label, run });
    const items: ActionItem[] = [];

    if (!branch.current) {
      items.push(action(BranchStrings.checkout, () => this.checkout(repository, branch)));
    }
    items.push(action(BranchStrings.newBranchFrom(quoted), () => this.newBranch(repository, branch.ref)));
    if (branch.kind === 'local' && !branch.current) {
      items.push(
        ...onCurrent.map((onto) =>
          action(BranchStrings.checkoutAndRebaseOnto(`'${onto}'`), () =>
            // HEAD instead of the name, which the Git extension may not have updated yet.
            runOperation(BranchStrings.checkoutAndRebaseOnto(onto), repository, () =>
              checkoutAndRebase(source, name, 'HEAD'),
            ),
          ),
        ),
      );
    }

    items.push(
      separator(),
      ...(branch.current
        ? []
        : onCurrent.map((other) =>
            action(BranchStrings.compareWith(`'${other}'`), () => this.compareWithCurrent(repository, branch, other)),
          )),
      action(BranchStrings.showDiffWithWorkingTree, () => this.showDiffWithWorkingTree(repository, branch)),
    );
    if (branch.kind === 'tag') {
      const remotes = repository.state.remotes.map((remote) => remote.name);
      items.push(
        separator(),
        ...remotes.map((remote) =>
          action(BranchStrings.pushTagTo(remote), () =>
            runOperation(BranchStrings.pushTagTo(remote), repository, () => repository.push(remote, branch.ref)),
          ),
        ),
      );
    }

    if (!branch.current) {
      items.push(separator());
      if (branch.kind !== 'tag') {
        items.push(
          ...onCurrent.map((onto) =>
            action(BranchStrings.rebaseOnto(`'${onto}'`, quoted), () =>
              runOperation(BranchStrings.rebaseOnto(onto, name), repository, () =>
                preserveLocalChanges(source, BranchStrings.rebaseOnto(onto, name), () => repository.rebase(branch.ref)),
              ),
            ),
          ),
        );
      }
      items.push(
        ...onCurrent.map((into) =>
          action(BranchStrings.mergeInto(quoted, `'${into}'`), () =>
            runOperation(BranchStrings.mergeInto(name, into), repository, () =>
              preserveLocalChanges(source, BranchStrings.mergeInto(name, into), () => repository.merge(branch.ref)),
            ),
          ),
        ),
      );
    }

    if (branch.kind === 'local') {
      items.push(separator());
      const upstream = branch.upstream;
      if (upstream && !upstream.gone) {
        items.push(
          action(BranchStrings.update, () => this.update(repository, branch)),
          // The Tracked Branch submenu of the original: the actions of the remote branch.
          action(BranchStrings.trackedBranch(`'${upstream.name}'`), async () => {
            const tracked = (await loadBranches(source)).find(
              (other) => other.kind === 'remote' && other.name === upstream.name,
            );
            if (tracked) {
              await this.showActions(repository, tracked);
            }
          }),
        );
      }
      items.push(
        action(BranchStrings.push, () => this.push(repository, branch)),
        separator(),
        action(BranchStrings.rename, () => this.rename(repository, branch)),
      );
    }
    if (branch.kind === 'remote') {
      const remote = name.slice(0, name.indexOf('/'));
      // GitPullBranchAction: the update process with the remote branch as the source.
      const pull = (label: string, method: UpdateMethod): ActionItem =>
        action(label, () =>
          runOperation(label, repository, async () => {
            if (!(await updateBranch(repository, source, { remote, ref: branch.ref }, method, label))) {
              void vscode.window.showInformationMessage(OperationStrings.nothingToUpdate);
            }
          }),
        );
      items.push(
        separator(),
        ...onCurrent.flatMap((into) => [
          pull(BranchStrings.pullUsingRebase(`'${into}'`), 'rebase'),
          pull(BranchStrings.pullUsingMerge(`'${into}'`), 'merge'),
        ]),
      );
    }
    if (!branch.current) {
      items.push(
        separator(),
        action(BranchStrings.delete, () => this.delete(repository, branch)),
      );
    }
    return items;
  }

  /**
   * Runs a checkout as GitCheckoutOperation does: untracked files in the way are an error that lists them;
   * local changes in the way offer Smart Checkout and Force Checkout. `run(force)` does the checkout.
   */
  private async runCheckout(
    repository: Repository,
    title: string,
    run: (force: boolean) => Promise<unknown>,
  ): Promise<void> {
    const source = this.source(repository);
    const name = title.replace('…', '');
    let failure: unknown;
    try {
      await withProgress(name, () => run(false));
    } catch (error) {
      failure = error;
    } finally {
      await repository.status().catch(() => undefined);
    }
    if (failure === undefined) {
      return;
    }
    const problem = checkoutProblem(failure);
    if (problem?.kind === 'untracked') {
      void vscode.window.showErrorMessage(BranchStrings.untrackedFilesPreventCheckout, {
        modal: true,
        detail: BranchStrings.untrackedFilesMoveOrCommit(problem.files.join('\n')),
      });
    } else if (problem?.kind === 'localChanges') {
      // GitSmartOperationDialog: local changes are in the way of the checkout.
      const answer = await vscode.window.showWarningMessage(
        BranchStrings.checkoutProblem,
        { modal: true, detail: `${BranchStrings.smartCheckoutDetail}\n\n${problem.files.join('\n')}` },
        BranchStrings.smartCheckout,
        BranchStrings.forceCheckout,
      );
      if (answer === BranchStrings.smartCheckout) {
        await runOperation(BranchStrings.smartCheckout, repository, () => smartCheckout(source, () => run(false)));
      } else if (answer === BranchStrings.forceCheckout) {
        await runOperation(BranchStrings.forceCheckout, repository, () => run(true));
      }
    } else {
      void vscode.window.showErrorMessage(`${BranchStrings.checkoutFailed}: ${errorText(failure)}`);
    }
  }

  private async checkout(repository: Repository, branch: BranchInfo): Promise<void> {
    const source = this.source(repository);
    if (branch.kind !== 'remote') {
      // A tag is checked out as a detached HEAD.
      const detach = branch.kind === 'tag';
      await this.runCheckout(repository, BranchStrings.checkout, (force) =>
        checkoutRef(source, detach ? branch.ref : branch.name, { force, detach }),
      );
      return;
    }
    let plan;
    try {
      plan = await planRemoteCheckout(source, branch.name);
    } catch (error) {
      void vscode.window.showErrorMessage(`${BranchStrings.checkoutFailed}: ${errorText(error)}`);
      return;
    }
    const { local, remoteRef } = plan;
    const checkoutAs = (name: string, reset: boolean): Promise<void> =>
      this.runCheckout(repository, BranchStrings.checkout, (force) =>
        checkoutNewBranch(source, name, remoteRef, { reset, force }),
      );
    switch (plan.kind) {
      case 'create':
        await checkoutAs(local, false);
        break;
      case 'reset':
        await checkoutAs(local, true);
        break;
      case 'trackingConflict': {
        // The local branch of that name tracks another branch: the user chooses another name.
        const name = await this.askBranchName(
          BranchStrings.checkoutRef(branch.name),
          local,
          await this.branchNames(source),
        );
        if (name) {
          await checkoutAs(name, false);
        }
        break;
      }
      case 'localHasCommits': {
        const answer = await vscode.window.showWarningMessage(
          BranchStrings.localHasMoreCommits(local, branch.name),
          { modal: true },
          BranchStrings.rebaseOntoRemote,
          BranchStrings.dropLocalCommits,
        );
        if (answer === BranchStrings.rebaseOntoRemote) {
          await runOperation(BranchStrings.rebaseOntoRemote, repository, () =>
            checkoutAndRebase(source, local, remoteRef),
          );
        } else if (answer === BranchStrings.dropLocalCommits) {
          await checkoutAs(local, true);
        }
        break;
      }
    }
  }

  /** Git.CheckoutFromInput: checks out whatever the user names (tag, hash, branch) as a detached HEAD. */
  private async checkoutTagOrRevision(repository: Repository): Promise<void> {
    const source = this.source(repository);
    const input = await vscode.window.showInputBox({
      title: BranchStrings.checkoutTitle,
      prompt: BranchStrings.checkoutPrompt,
      // A leading dash would be read as an option by git, e.g. --force.
      validateInput: (value) =>
        value.trim().startsWith('-') ? OperationStrings.unknownRevision(value.trim()) : undefined,
    });
    const revision = input?.trim();
    if (!revision) {
      return;
    }
    if (revision.startsWith('-') || !(await resolveCommit(source, revision))) {
      void vscode.window.showErrorMessage(
        `${BranchStrings.checkoutFailed}: ${OperationStrings.unknownRevision(revision)}`,
      );
      return;
    }
    await this.runCheckout(repository, BranchStrings.checkout, (force) =>
      checkoutRef(source, revision, { force, detach: true }),
    );
  }

  /**
   * Update: the current branch goes through the update process with the configured method; another branch
   * is fast-forwarded to its tracked branch by a fetch.
   */
  private async update(repository: Repository, branch: BranchInfo): Promise<void> {
    const upstream = branch.upstream;
    if (!upstream) {
      return;
    }
    const source = this.source(repository);
    if (!branch.current) {
      await runOperation(BranchStrings.update, repository, () =>
        repository.fetch(upstream.remote, `refs/heads/${upstream.branch}:refs/heads/${branch.name}`),
      );
      return;
    }
    const method = await pickUpdateMethod();
    if (!method) {
      return;
    }
    await runOperation(BranchStrings.update, repository, async () => {
      const { target } = await currentTrackedBranch(source);
      if (!target) {
        throw new Error(OperationStrings.noTrackedBranch(path.basename(source.root)));
      }
      if (!(await updateBranch(repository, source, target, method, BranchStrings.update))) {
        void vscode.window.showInformationMessage(OperationStrings.nothingToUpdate);
      }
    });
  }

  /** Push: the Push dialog for the current branch; another branch is pushed to its tracked branch after asking. */
  private async push(repository: Repository, branch: BranchInfo): Promise<void> {
    if (branch.current) {
      this.openPushDialog(repository);
      return;
    }
    const remotes = repository.state.remotes;
    const remote = branch.upstream?.remote ?? (remotes.find((r) => r.name === 'origin') ?? remotes[0])?.name;
    if (!remote) {
      void vscode.window.showWarningMessage(`${Strings.pushFailed}: ${BranchStrings.noRemote}`);
      return;
    }
    const target = branch.upstream?.name ?? `${remote}/${branch.name}`;
    const targetBranch = branch.upstream?.branch ?? branch.name;
    const answer = await vscode.window.showInformationMessage(pushConfirmation(target), { modal: true }, Strings.push);
    if (answer === Strings.push) {
      // Upstream is set only for a branch without one that is new on the remote (GitPushTarget).
      const isNew =
        (await resolveCommit(this.source(repository), `refs/remotes/${remote}/${targetBranch}`)) === undefined;
      await runOperation(Strings.push, repository, () =>
        repository.push(remote, `refs/heads/${branch.name}:refs/heads/${targetBranch}`, !branch.upstream && isNew),
      );
    }
  }

  private async rename(repository: Repository, branch: BranchInfo): Promise<void> {
    const source = this.source(repository);
    const names = await this.branchNames(source);
    const title = BranchStrings.renameBranch(branch.name);
    const name = await this.askBranchName(title, branch.name, names, branch.name);
    if (!name || name === branch.name) {
      return;
    }
    // The Unset upstream branch checkbox of the dialog, offered for a branch that has one.
    let unsetUpstream = false;
    if (branch.upstream) {
      const picked = await vscode.window.showQuickPick(
        [{ label: BranchStrings.unsetUpstream, description: branch.upstream.name }],
        { title, canPickMany: true },
      );
      if (!picked) {
        return;
      }
      unsetUpstream = picked.length > 0;
    }
    await runOperation(BranchStrings.rename, repository, () => renameBranch(source, branch.name, name, unsetUpstream));
  }

  private async delete(repository: Repository, branch: BranchInfo): Promise<void> {
    if (branch.kind === 'tag') {
      await runOperation(BranchStrings.delete, repository, () => repository.deleteTag(branch.name));
      return;
    }
    if (branch.kind === 'remote') {
      // Deleting on the remote cannot be undone from here.
      const answer = await vscode.window.showWarningMessage(
        deleteBranchConfirmation(branch.name, true),
        { modal: true },
        BranchStrings.delete,
      );
      if (answer === BranchStrings.delete) {
        await this.deleteRemoteBranch(repository, branch.name);
      }
      return;
    }
    const source = this.source(repository);
    const tip = await branchTip(source, branch.name).catch(() => undefined);
    if (await this.deleteLocalBranch(repository, branch.name)) {
      await repository.status().catch(() => undefined);
      if (tip?.hash) {
        void this.notifyDeleted(repository, branch.name, tip);
      }
    }
  }

  /** Deletes a local branch; one that is not fully merged only after asking. Returns whether it was deleted. */
  private async deleteLocalBranch(repository: Repository, name: string): Promise<boolean> {
    try {
      await repository.deleteBranch(name, false);
      return true;
    } catch (error) {
      if (!/not fully merged/i.test(errorText(error) + ((error as { stderr?: string }).stderr ?? ''))) {
        void vscode.window.showErrorMessage(`${BranchStrings.delete}: ${errorText(error)}`);
        return false;
      }
    }
    const answer = await vscode.window.showWarningMessage(
      deleteBranchConfirmation(name, false),
      { modal: true, detail: BranchStrings.notFullyMerged },
      BranchStrings.delete,
    );
    if (answer !== BranchStrings.delete) {
      return false;
    }
    try {
      await repository.deleteBranch(name, true);
      return true;
    } catch (error) {
      void vscode.window.showErrorMessage(`${BranchStrings.delete}: ${errorText(error)}`);
      return false;
    }
  }

  /**
   * GitDeleteBranchOperation: the notification about a deleted branch offers Restore and, if no other local
   * branch tracks its remote branch and that one is not protected, Delete Tracked Branch.
   */
  private async notifyDeleted(
    repository: Repository,
    name: string,
    tip: { hash: string; upstream: string },
  ): Promise<void> {
    const source = this.source(repository);
    const branches = await loadBranches(source).catch(() => []);
    const tracked = branches.find((other) => other.kind === 'remote' && other.name === tip.upstream);
    const protectedPatterns = vscode.workspace
      .getConfiguration('git4code.push', repository.rootUri)
      .get<string[]>('protectedBranches', ['main', 'master']);
    const canDeleteTracked =
      tracked !== undefined &&
      !branches.some((other) => other.kind === 'local' && other.upstream?.name === tip.upstream) &&
      !isProtectedBranch(tip.upstream.slice(tip.upstream.indexOf('/') + 1), protectedPatterns);
    const answer = await vscode.window.showInformationMessage(
      BranchStrings.deletedBranch(name),
      BranchStrings.restore,
      ...(canDeleteTracked ? [BranchStrings.deleteTrackedBranch] : []),
    );
    if (answer === BranchStrings.restore) {
      await runOperation(BranchStrings.couldNotRestore(name), repository, () => restoreBranch(source, name, tip.hash));
    } else if (answer === BranchStrings.deleteTrackedBranch) {
      await this.deleteRemoteBranch(repository, tip.upstream);
    }
  }

  private async deleteRemoteBranch(repository: Repository, remoteBranch: string): Promise<void> {
    await runOperation(BranchStrings.delete, repository, () =>
      deleteRemoteBranch(repository, this.source(repository), remoteBranch),
    );
  }

  /** Compare with Current: the commits that only one of the two branches contains; a commit opens in the log. */
  private async compareWithCurrent(repository: Repository, branch: BranchInfo, current: string): Promise<void> {
    const source = this.source(repository);
    const currentRef = `refs/heads/${current}`;
    const section = async (name: string, range: string): Promise<ActionItem[]> => {
      const commits = await commitsInRange(source, [range], 200);
      return [
        separator(BranchStrings.commitsOnlyIn(name, commits.length)),
        ...commits.map((commit) => ({
          label: `$(git-commit) ${commit.subject}`,
          description: `${shortHash(commit.hash)}  ${commit.author}`,
          run: () =>
            Promise.resolve(
              vscode.commands.executeCommand('git4code.log.selectCommit', { hash: commit.hash, root: source.root }),
            ),
        })),
      ];
    };
    try {
      const items = [
        ...(await section(branch.name, `${currentRef}..${branch.ref}`)),
        ...(await section(current, `${branch.ref}..${currentRef}`)),
      ];
      if (items.length === 2) {
        void vscode.window.showInformationMessage(BranchStrings.noDifferentCommits);
        return;
      }
      const picked = await vscode.window.showQuickPick(items, {
        title: `${branch.name} ↔ ${current}`,
        matchOnDescription: true,
      });
      await picked?.run?.();
    } catch (error) {
      void vscode.window.showErrorMessage(errorText(error));
    }
  }

  /** Show Diff with Working Tree: the files that differ, then the diff of the chosen file. */
  private async showDiffWithWorkingTree(repository: Repository, branch: BranchInfo): Promise<void> {
    const source = this.source(repository);
    const items = changedFilesAgainst(source, branch.ref).then((files) =>
      files.map((file) => ({
        label: path.posix.basename(file.path),
        description: [path.posix.dirname(file.path).replace(/^\.$/, ''), file.status].filter(Boolean).join('  '),
        file,
      })),
    );
    try {
      const picked = await vscode.window.showQuickPick(items, {
        title: BranchStrings.diffWithWorkingTreeTitle(branch.name),
        matchOnDescription: true,
      });
      if (!picked) {
        return;
      }
      const uri = (relativePath: string): vscode.Uri => vscode.Uri.file(path.join(source.root, relativePath));
      const { file } = picked;
      const title = `${picked.label} (${branch.name} ↔ ${Strings.localRevision})`;
      await vscode.commands.executeCommand(
        'vscode.diff',
        await revisionUri(this.api, source.root, uri(file.originalPath ?? file.path), branch.ref),
        // A file deleted in the working tree has no content there.
        file.status === 'deleted' ? emptyRevisionUri(uri(file.path)) : uri(file.path),
        title,
      );
    } catch (error) {
      void vscode.window.showErrorMessage(errorText(error));
    }
  }

  /** Asks for a branch name; `unchanged` is the current name when a branch is renamed. */
  private askBranchName(
    title: string,
    value: string,
    names: BranchNames,
    unchanged?: string,
  ): Thenable<string | undefined> {
    return vscode.window
      .showInputBox({
        title,
        prompt: Strings.logNewBranchName,
        value,
        validateInput: (input) => validateBranchName(input, names.existing, unchanged, names.conflicts),
      })
      .then((input) => input?.trim() || undefined);
  }

  private async branchNames(source: GitSource): Promise<BranchNames> {
    const branches = await loadBranches(source);
    const names = (kind: BranchInfo['kind']): string[] =>
      branches.filter((branch) => branch.kind === kind).map((branch) => branch.name);
    return {
      existing: new Set(names('local')),
      conflicts: { remoteBranches: new Set(names('remote')), directories: branchDirectories(names('local')) },
    };
  }

  private source(repository: Repository): GitSource {
    return gitSource(this.api, repository);
  }

  private pickRepository(): Promise<Repository | undefined> {
    return pickRepository(this.api, BranchStrings.popupTitle);
  }

  private updateWidget(): void {
    const repository = currentRepository(this.api) ?? this.api.repositories[0];
    const head = repository?.state.HEAD;
    if (!repository || !head) {
      this.statusBarItem.hide();
      this.resolveItem.hide();
      this.abortItem.hide();
      return;
    }
    const name = head.name ?? head.commit?.slice(0, 8) ?? '';
    // As GitCurrentBranchPresenter: a tag icon on a checked out tag, a warning on another detached HEAD.
    // RefType.Tag is 2; the enum of git.d.ts is ambient and cannot be read with isolatedModules.
    const refType: number = head.type;
    const onTag = refType === 2;
    const detached = onTag || head.name === undefined;
    this.statusBarItem.text = `$(${onTag ? 'tag' : detached ? 'warning' : 'git-branch'}) ${name}`;
    this.statusBarItem.tooltip = detached ? BranchStrings.widgetTooltipDetached : BranchStrings.widgetTooltip(name);
    this.statusBarItem.show();
    // A merge, rebase, cherry-pick or revert in progress: "Merging main" with a warning (GitRepositoriesHolder).
    const request = ++this.widgetRequest;
    void operationInProgress(this.source(repository)).then(
      (operation) => {
        if (request !== this.widgetRequest) {
          return;
        }
        this.showOperationActions(operation, repository.state.mergeChanges.length > 0);
        if (operation) {
          const branch = operation.branch ?? head.name ?? name;
          this.statusBarItem.text = `$(warning) ${operationText(operation, branch)}`;
          if (operation.kind === 'rebase') {
            this.statusBarItem.tooltip = BranchStrings.widgetTooltipRebasing;
          }
        }
      },
      () => undefined,
    );
  }

  /**
   * GitMergeRebaseWidgetGroup: Resolve Conflicts… while conflicts are left, else the action that goes on
   * (Continue Rebase, Commit Merge, Continue Cherry-Pick; a revert has none), and the abort of the operation.
   */
  private showOperationActions(operation: OperationState | undefined, conflicts: boolean): void {
    if (!operation) {
      this.resolveItem.hide();
      this.abortItem.hide();
      return;
    }
    const resolve: Record<OperationState['kind'], [string, string] | undefined> = {
      merge: ['git4code.mergeCommit', OperationStrings.mergeCommit],
      rebase: ['git4code.rebaseContinue', OperationStrings.rebaseContinue],
      cherryPick: ['git4code.cherryPickContinue', OperationStrings.cherryPickContinue],
      revert: undefined,
    };
    const abort: Record<OperationState['kind'], [string, string]> = {
      merge: ['git4code.mergeAbort', OperationStrings.mergeAbort],
      rebase: ['git4code.rebaseAbort', OperationStrings.rebaseAbort],
      cherryPick: ['git4code.cherryPickAbort', OperationStrings.cherryPickAbort],
      revert: ['git4code.revertAbort', OperationStrings.revertAbort],
    };
    const next = conflicts
      ? (['git4code.resolveConflicts', OperationStrings.resolveConflicts] as const)
      : resolve[operation.kind];
    if (next) {
      this.resolveItem.text = '$(debug-continue)';
      this.resolveItem.command = next[0];
      this.resolveItem.tooltip = next[1];
      this.resolveItem.show();
    } else {
      this.resolveItem.hide();
    }
    const [command, title] = abort[operation.kind];
    this.abortItem.text = '$(close)';
    this.abortItem.command = command;
    this.abortItem.tooltip = title;
    this.abortItem.show();
  }

  /** Counts the updates of the widget, so that a late answer about an operation does not win over a newer one. */
  private widgetRequest = 0;
}
