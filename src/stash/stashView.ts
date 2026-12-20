import * as path from 'node:path';
import * as vscode from 'vscode';
import type { GitSource } from '../git/exec';
import { gitSource, repositoryKey } from '../git/gitApi';
import { validateBranchName } from '../git/refNames';
import { emptyRevisionUri, revisionUri } from '../git/revisionUri';
import { OperationStrings, StashStrings } from '../strings';
import type { API, Repository } from '../typings/git';
import { errorText } from '../util/ui';
import {
  applyStash,
  clearStashes,
  dropStash,
  listStashes,
  stashBranch,
  stashFiles,
  type StashEntry,
  type StashFile,
} from './stashOperations';

/** Date and time of a stash in the list: `19.12.2026 22:33`. */
const stashDate = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

interface StashNode {
  kind: 'stash';
  repository: Repository;
  entry: StashEntry;
}

interface FileNode {
  kind: 'file';
  repository: Repository;
  entry: StashEntry;
  file: StashFile;
}

type Node = StashNode | FileNode;

/** Asks for the name of the branch a stash is restored on. */
export function askStashBranchName(): Thenable<string | undefined> {
  return vscode.window
    .showInputBox({
      title: StashStrings.unstashAsBranch,
      prompt: StashStrings.branchName,
      validateInput: (input) => validateBranchName(input),
    })
    .then((input) => input?.trim() || undefined);
}

/**
 * Pop or Apply a stash (GitStashOperations.unstash). Conflicts offer to resolve them; a popped stash that left
 * conflicts is kept, as git keeps it. Failures are thrown for the caller to report.
 */
export async function unstashEntry(
  source: GitSource,
  entry: StashEntry,
  options: { pop: boolean; reinstateIndex: boolean },
): Promise<void> {
  if ((await applyStash(source, entry, options)) === 'conflicts') {
    const message = options.pop ? StashStrings.poppedWithConflicts : StashStrings.unstashedWithConflicts;
    void vscode.window.showWarningMessage(message, OperationStrings.resolveConflicts).then((answer) => {
      if (answer === OperationStrings.resolveConflicts) {
        void vscode.commands.executeCommand('git4code.resolveConflicts');
      }
    });
  }
}

/**
 * The Stash tab (Git.Show.Stash, GitStashContentProvider): all stashes with their changed files;
 * Pop, Apply and Drop per stash, Clear for all.
 */
export class StashView implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  static readonly viewId = 'git4code.stashView';

  private readonly changed = new vscode.EventEmitter<undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly repositoryListeners = new Map<string, vscode.Disposable>();
  private readonly disposables: vscode.Disposable[];
  private refreshTimer: NodeJS.Timeout | undefined;

  constructor(private readonly api: API) {
    const watch = (repository: Repository): void => {
      this.repositoryListeners.get(repositoryKey(repository))?.dispose();
      this.repositoryListeners.set(
        repositoryKey(repository),
        repository.state.onDidChange(() => {
          this.scheduleRefresh();
        }),
      );
    };
    api.repositories.forEach(watch);
    this.disposables = [
      this.changed,
      vscode.window.registerTreeDataProvider(StashView.viewId, this),
      api.onDidOpenRepository((repository) => {
        watch(repository);
        this.scheduleRefresh();
      }),
      api.onDidCloseRepository((repository) => {
        // The event hands out another object for the repository than the open event did.
        this.repositoryListeners.get(repositoryKey(repository))?.dispose();
        this.repositoryListeners.delete(repositoryKey(repository));
        this.scheduleRefresh();
      }),
    ];
  }

  dispose(): void {
    clearTimeout(this.refreshTimer);
    for (const disposable of [...this.repositoryListeners.values(), ...this.disposables]) {
      disposable.dispose();
    }
  }

  refresh(): void {
    this.changed.fire(undefined);
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === 'stash') {
      // As in the stash list of the original: the message, then date and branch.
      const item = new vscode.TreeItem(node.entry.message, vscode.TreeItemCollapsibleState.Collapsed);
      const repository = this.api.repositories.length > 1 ? path.basename(node.repository.rootUri.fsPath) : '';
      item.description = [stashDate.format(node.entry.time * 1000).replace(',', ''), node.entry.branch, repository]
        .filter(Boolean)
        .join('  ');
      item.tooltip = `stash@{${node.entry.index}}: ${node.entry.description}`;
      item.iconPath = new vscode.ThemeIcon('archive');
      item.contextValue = 'stash';
      return item;
    }
    const uri = vscode.Uri.file(path.join(node.repository.rootUri.fsPath, node.file.path));
    const item = new vscode.TreeItem(uri, vscode.TreeItemCollapsibleState.None);
    item.description = [path.posix.dirname(node.file.path).replace(/^\.$/, ''), node.file.status]
      .filter(Boolean)
      .join('  ');
    item.contextValue = 'stashFile';
    item.command = { command: 'git4code.stash.showDiff', title: StashStrings.showDiff, arguments: [node] };
    return item;
  }

  async getChildren(node?: Node): Promise<Node[]> {
    try {
      if (!node) {
        const perRepository = await Promise.all(
          this.api.repositories.map(async (repository) =>
            (await listStashes(this.source(repository))).map((entry): Node => ({ kind: 'stash', repository, entry })),
          ),
        );
        return perRepository.flat();
      }
      if (node.kind === 'stash') {
        const files = await stashFiles(this.source(node.repository), node.entry.hash);
        return files.map((file): Node => ({ kind: 'file', repository: node.repository, entry: node.entry, file }));
      }
    } catch (error) {
      void vscode.window.showErrorMessage(errorText(error));
    }
    return [];
  }

  /** The change of one file in a stash. */
  async showDiff(node: Node | undefined): Promise<void> {
    if (node?.kind !== 'file') {
      return;
    }
    const root = node.repository.rootUri.fsPath;
    const uri = (relativePath: string): vscode.Uri => vscode.Uri.file(path.join(root, relativePath));
    const { hash, index } = node.entry;
    const { file } = node;
    await vscode.commands.executeCommand(
      'vscode.diff',
      file.untracked
        ? emptyRevisionUri(uri(file.path))
        : await revisionUri(this.api, root, uri(file.originalPath ?? file.path), `${hash}^1`),
      await revisionUri(this.api, root, uri(file.path), file.untracked ? `${hash}^3` : hash),
      `${path.posix.basename(node.file.path)} (stash@{${index}})`,
    );
  }

  /** Git.Stash.Pop: as in the original, without reinstating the index. */
  async pop(node: Node | undefined): Promise<void> {
    await this.onStash(StashStrings.pop, node, (stash) =>
      unstashEntry(this.source(stash.repository), stash.entry, { pop: true, reinstateIndex: false }),
    );
  }

  /** Git.Stash.Apply: as in the original, without reinstating the index. */
  async apply(node: Node | undefined): Promise<void> {
    await this.onStash(StashStrings.apply, node, (stash) =>
      unstashEntry(this.source(stash.repository), stash.entry, { pop: false, reinstateIndex: false }),
    );
  }

  async drop(node: Node | undefined): Promise<void> {
    if (node?.kind !== 'stash') {
      return;
    }
    const answer = await vscode.window.showWarningMessage(
      StashStrings.dropConfirmation(node.entry.description),
      { modal: true },
      StashStrings.drop,
    );
    if (answer === StashStrings.drop) {
      await this.onStash(StashStrings.drop, node, (stash) => dropStash(this.source(stash.repository), stash.entry));
    }
  }

  /** Git.Stash.UnstashAs: restores the stash on a new branch that starts where the stash was made. */
  async unstashAsBranch(node: Node | undefined): Promise<void> {
    if (node?.kind !== 'stash') {
      return;
    }
    const branch = await askStashBranchName();
    if (branch) {
      await this.onStash(StashStrings.unstashAsBranch, node, (stash) =>
        stashBranch(this.source(stash.repository), stash.entry, branch),
      );
    }
  }

  /** Git.Stash.Clear: drops all stashes of all repositories. */
  async clear(): Promise<void> {
    const stashes = await Promise.all(
      this.api.repositories.map((repository) => listStashes(this.source(repository)).catch(() => [])),
    );
    if (stashes.every((list) => list.length === 0)) {
      void vscode.window.showInformationMessage(OperationStrings.noStashes);
      return;
    }
    const answer = await vscode.window.showWarningMessage(
      StashStrings.clearConfirmation,
      { modal: true },
      StashStrings.clear,
    );
    if (answer !== StashStrings.clear) {
      return;
    }
    try {
      for (const repository of this.api.repositories) {
        await clearStashes(this.source(repository));
      }
    } catch (error) {
      void vscode.window.showErrorMessage(`${StashStrings.clear}: ${errorText(error)}`);
    }
    this.refresh();
  }

  private async onStash(
    title: string,
    node: Node | undefined,
    task: (stash: StashNode) => Promise<unknown>,
  ): Promise<void> {
    if (node?.kind !== 'stash') {
      return;
    }
    try {
      await task(node);
    } catch (error) {
      void vscode.window.showErrorMessage(`${title}: ${errorText(error)}`);
    } finally {
      await node.repository.status().catch(() => undefined);
      this.refresh();
    }
  }

  private source(repository: Repository): GitSource {
    return gitSource(this.api, repository);
  }

  /** Repository events come in bursts; one refresh per burst is enough. */
  private scheduleRefresh(): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refresh();
    }, 300);
  }
}
