import * as path from 'node:path';
import * as vscode from 'vscode';
import type { GitSource } from '../git/exec';
import { currentRepository, gitSource, pickRepository, repositoryKey } from '../git/gitApi';
import { commitsInRange } from '../git/operations';
import { refNames, validateBranchName, validateTagName } from '../git/refNames';
import { emptyRevisionUri, revisionUri } from '../git/revisionUri';
import { shortHash } from '../shared/hash';
import {
  BranchStrings,
  deleteBranchConfirmation,
  newTagTitle,
  OperationStrings,
  pushConfirmation,
  Strings,
} from '../strings';
import type { API, Repository } from '../typings/git';
import { errorText, runOperation, separator, withProgress } from '../util/ui';
import {
  changedFilesAgainst,
  checkoutAndRebase,
  checkoutRemoteBranch,
  forceCheckout,
  loadBranches,
  recentBranches,
  renameBranch,
  smartCheckout,
  type BranchInfo,
} from './branchOperations';

interface ActionItem extends vscode.QuickPickItem {
  run?: () => Promise<unknown>;
}

/** Checkout failed because local changes would be overwritten. */
function isDirtyWorkTree(error: unknown): boolean {
  const details = error as { gitErrorCode?: string; stderr?: string; message?: string };
  return (
    details.gitErrorCode === 'DirtyWorkTree' ||
    /would be overwritten|commit your changes or stash them/i.test(`${details.stderr ?? ''}${details.message ?? ''}`)
  );
}

function trackingDescription(branch: BranchInfo): string {
  const upstream = branch.upstream;
  if (!upstream) {
    return '';
  }
  const counts = [upstream.ahead > 0 ? `↑${upstream.ahead}` : '', upstream.behind > 0 ? `↓${upstream.behind}` : '']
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
  private readonly repositoryListeners = new Map<string, vscode.Disposable>();
  private readonly disposables: vscode.Disposable[];

  /** `openPushDialog` opens the Push dialog for the current branch of a repository. */
  constructor(
    private readonly api: API,
    private readonly openPushDialog: (repository: Repository) => void,
  ) {
    this.statusBarItem.name = BranchStrings.widgetName;
    this.statusBarItem.command = 'git4code.branches';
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
        const group = (label: string, kind: BranchInfo['kind']): (ActionItem & { branch?: BranchInfo })[] => {
          const ofKind = branches.filter((branch) => branch.kind === kind);
          if (ofKind.length === 0) {
            return [];
          }
          const toItem = (branch: BranchInfo): ActionItem & { branch?: BranchInfo } => ({
            label: `$(${kind === 'tag' ? 'tag' : branch.current ? 'star-full' : 'git-branch'}) ${branch.name}`,
            description: branch.current
              ? [BranchStrings.currentBranch, trackingDescription(branch)].filter(Boolean).join('  ')
              : trackingDescription(branch),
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
          const branch = branches.find((other) => other.kind === 'local' && other.name === name && !other.current);
          return branch
            ? [{ label: `$(history) ${branch.name}`, description: trackingDescription(branch), branch }]
            : [];
        });
        picker.items = [
          { label: `$(plus) ${BranchStrings.newBranch}`, run: () => this.newBranch(repository) },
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
    const existing = new Set(
      (await loadBranches(this.source(target)))
        .filter((branch) => branch.kind === 'local')
        .map((branch) => branch.name),
    );
    const name = await this.askBranchName(BranchStrings.createNewBranch, '', existing);
    if (name) {
      await runOperation(BranchStrings.newBranch, target, () => target.createBranch(name, true, from));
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
            runOperation(BranchStrings.checkoutAndRebaseOnto(onto), repository, () =>
              checkoutAndRebase(source, name, onto),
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
              runOperation(BranchStrings.rebaseOnto(onto, name), repository, () => repository.rebase(branch.ref)),
            ),
          ),
        );
      }
      items.push(
        ...onCurrent.map((into) =>
          action(BranchStrings.mergeInto(quoted, `'${into}'`), () =>
            runOperation(BranchStrings.mergeInto(name, into), repository, () => repository.merge(branch.ref)),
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
      const slash = name.indexOf('/');
      const remote = name.slice(0, slash);
      const remoteBranch = name.slice(slash + 1);
      const pull = (label: string, integrate: () => Promise<void>): ActionItem =>
        action(label, () =>
          runOperation(label, repository, async () => {
            await repository.fetch(remote, remoteBranch);
            await integrate();
          }),
        );
      items.push(
        separator(),
        ...onCurrent.flatMap((into) => [
          pull(BranchStrings.pullUsingRebase(`'${into}'`), () => repository.rebase(branch.ref)),
          pull(BranchStrings.pullUsingMerge(`'${into}'`), () => repository.merge(branch.ref)),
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

  private async checkout(repository: Repository, branch: BranchInfo, force = false): Promise<void> {
    const source = this.source(repository);
    const checkout = (): Promise<unknown> => {
      if (branch.kind === 'remote') {
        return checkoutRemoteBranch(source, branch.name, force);
      }
      // A tag is checked out as a detached HEAD.
      const target = branch.kind === 'tag' ? branch.ref : branch.name;
      return force ? forceCheckout(source, target) : repository.checkout(target);
    };
    try {
      await withProgress(BranchStrings.checkout, checkout);
    } catch (error) {
      if (force || !isDirtyWorkTree(error)) {
        void vscode.window.showErrorMessage(`${BranchStrings.checkoutFailed}: ${errorText(error)}`);
      } else {
        // GitSmartOperationDialog: local changes are in the way of the checkout.
        const answer = await vscode.window.showWarningMessage(
          BranchStrings.checkoutProblem,
          { modal: true, detail: `${BranchStrings.smartCheckoutDetail}\n\n${errorText(error)}` },
          BranchStrings.smartCheckout,
          BranchStrings.forceCheckout,
        );
        if (answer === BranchStrings.smartCheckout) {
          await runOperation(BranchStrings.smartCheckout, repository, () => smartCheckout(source, checkout));
        } else if (answer === BranchStrings.forceCheckout) {
          await this.checkout(repository, branch, true);
        }
      }
    } finally {
      await repository.status().catch(() => undefined);
    }
  }

  /** Git.CheckoutFromInput: checks out whatever the user names (tag, hash, branch). */
  private async checkoutTagOrRevision(repository: Repository): Promise<void> {
    const revision = await vscode.window.showInputBox({
      title: BranchStrings.checkoutTitle,
      prompt: BranchStrings.checkoutPrompt,
      // A leading dash would be read as an option by git, e.g. --force.
      validateInput: (input) =>
        input.trim().startsWith('-') ? OperationStrings.unknownRevision(input.trim()) : undefined,
    });
    if (revision?.trim() && !revision.trim().startsWith('-')) {
      await runOperation(BranchStrings.checkout, repository, () => repository.checkout(revision.trim()));
    }
  }

  /** Update: fast-forwards the branch to its tracked branch; the current branch is pulled. */
  private async update(repository: Repository, branch: BranchInfo): Promise<void> {
    const upstream = branch.upstream;
    if (!upstream) {
      return;
    }
    await runOperation(BranchStrings.update, repository, () =>
      branch.current ? repository.pull() : repository.fetch(upstream.remote, `${upstream.branch}:${branch.name}`),
    );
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
    const answer = await vscode.window.showInformationMessage(pushConfirmation(target), { modal: true }, Strings.push);
    if (answer === Strings.push) {
      await runOperation(Strings.push, repository, () =>
        repository.push(remote, `${branch.name}:${branch.upstream?.branch ?? branch.name}`, !branch.upstream),
      );
    }
  }

  private async rename(repository: Repository, branch: BranchInfo): Promise<void> {
    const source = this.source(repository);
    const existing = new Set(
      (await loadBranches(source)).filter((other) => other.kind === 'local').map((other) => other.name),
    );
    const name = await this.askBranchName(BranchStrings.renameBranch(branch.name), branch.name, existing);
    if (name && name !== branch.name) {
      await runOperation(BranchStrings.rename, repository, () => renameBranch(source, branch.name, name));
    }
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
        const slash = branch.name.indexOf('/');
        await runOperation(BranchStrings.delete, repository, () =>
          repository.push(branch.name.slice(0, slash), `:${branch.name.slice(slash + 1)}`),
        );
      }
      return;
    }
    try {
      await repository.deleteBranch(branch.name, false);
    } catch (error) {
      if (!/not fully merged/i.test(errorText(error) + ((error as { stderr?: string }).stderr ?? ''))) {
        void vscode.window.showErrorMessage(`${BranchStrings.delete}: ${errorText(error)}`);
        return;
      }
      const answer = await vscode.window.showWarningMessage(
        deleteBranchConfirmation(branch.name, false),
        { modal: true, detail: BranchStrings.notFullyMerged },
        BranchStrings.delete,
      );
      if (answer === BranchStrings.delete) {
        await runOperation(BranchStrings.delete, repository, () => repository.deleteBranch(branch.name, true));
      }
    }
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

  private askBranchName(title: string, value: string, existing: ReadonlySet<string>): Thenable<string | undefined> {
    return vscode.window
      .showInputBox({
        title,
        prompt: Strings.logNewBranchName,
        value,
        validateInput: (input) => validateBranchName(input, existing, value),
      })
      .then((input) => input?.trim() || undefined);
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
      return;
    }
    const name = head.name ?? head.commit?.slice(0, 8) ?? '';
    this.statusBarItem.text = `$(git-branch) ${name}`;
    this.statusBarItem.tooltip = BranchStrings.widgetTooltip(name);
    this.statusBarItem.show();
  }
}
