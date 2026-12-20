import * as path from 'node:path';
import * as vscode from 'vscode';
import { loadBranches } from '../branches/branchOperations';
import { runGit, type GitSource } from '../git/exec';
import { gitSource, pickRepository, repositoryKey } from '../git/gitApi';
import { validateBranchName } from '../git/refNames';
import { BranchStrings, WorktreeStrings } from '../strings';
import type { API, Repository } from '../typings/git';
import { errorText } from '../util/ui';

export interface Worktree {
  /** File system path of the working tree. */
  path: string;
  /** Commit that is checked out; undefined for a bare repository. */
  head?: string;
  /** Short name of the checked out branch; undefined if HEAD is detached. */
  branch?: string;
  /** The first entry: the working tree the repository was created with. */
  main: boolean;
  bare: boolean;
  locked: boolean;
  /** Its directory is gone; `git worktree prune` would remove the entry. */
  prunable: boolean;
}

/** Parses `git worktree list --porcelain`: blocks of `key value` lines separated by empty lines. */
export function parseWorktrees(output: string): Worktree[] {
  const worktrees: Worktree[] = [];
  for (const block of output.split(/\r?\n\r?\n/)) {
    let current: Worktree | undefined;
    for (const line of block.split(/\r?\n/)) {
      const space = line.indexOf(' ');
      const key = space < 0 ? line : line.slice(0, space);
      const value = space < 0 ? '' : line.slice(space + 1);
      if (key === 'worktree') {
        current = {
          path: path.normalize(value),
          main: worktrees.length === 0,
          bare: false,
          locked: false,
          prunable: false,
        };
        worktrees.push(current);
      } else if (current && key === 'HEAD') {
        current.head = value;
      } else if (current && key === 'branch') {
        current.branch = value.replace(/^refs\/heads\//, '');
      } else if (current && (key === 'bare' || key === 'locked' || key === 'prunable')) {
        current[key] = true;
      }
    }
  }
  return worktrees;
}

export async function listWorktrees(source: GitSource): Promise<Worktree[]> {
  return parseWorktrees(await runGit(source, ['worktree', 'list', '--porcelain']));
}

/** The file systems of Windows and macOS ignore the case of names, so refs that differ only in case collide. */
const IGNORES_CASE = process.platform === 'win32' || process.platform === 'darwin';

/** Creates a working tree at `directory` for an existing branch, or for a new branch created at HEAD. */
export async function addWorktree(
  source: GitSource,
  directory: string,
  branch: { existing: string } | { create: string },
): Promise<void> {
  if ('existing' in branch) {
    await runGit(source, ['worktree', 'add', directory, branch.existing]);
    return;
  }
  // A file system that ignores case (Windows, macOS) lets `feature` hit the ref `Feature`: such a branch exists
  // already and must neither be reused nor, after a failure, be deleted.
  if (IGNORES_CASE) {
    const names = (await runGit(source, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).split(/\r?\n/);
    if (names.some((name) => name.toLowerCase() === branch.create.toLowerCase())) {
      throw new Error(BranchStrings.errorNameExists(branch.create));
    }
  }
  try {
    await runGit(source, ['worktree', 'add', '-b', branch.create, directory]);
  } catch (error) {
    // git creates the branch before it finds that the directory cannot be used; the branch must not stay.
    await runGit(source, ['branch', '-D', branch.create]).catch(() => undefined);
    throw error;
  }
}

/**
 * Removes a working tree. `force` removes one with modified or untracked files, `locked` also one that is locked
 * (git worktree remove -f -f).
 */
export async function removeWorktree(
  source: GitSource,
  directory: string,
  force: false | 'changes' | 'locked' = false,
): Promise<void> {
  const flags = force === 'locked' ? ['--force', '--force'] : force === 'changes' ? ['--force'] : [];
  await runGit(source, ['worktree', 'remove', ...flags, directory]);
}

interface Node {
  repository: Repository;
  worktree: Worktree;
}

/** The Worktrees tab (Git.Show.WorkingTrees) with New Worktree, Open and Remove. */
export class WorktreesView implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  static readonly viewId = 'git4code.worktreesView';

  private readonly changed = new vscode.EventEmitter<undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly repositoryListeners = new Map<string, vscode.Disposable>();
  private readonly disposables: vscode.Disposable[];
  private refreshTimer: NodeJS.Timeout | undefined;

  constructor(private readonly api: API) {
    // A branch checked out, a worktree added or removed on the command line: the repository state changes.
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
      vscode.window.registerTreeDataProvider(WorktreesView.viewId, this),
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

  /** Repository events come in bursts; one refresh per burst is enough. */
  private scheduleRefresh(): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refresh();
    }, 300);
  }

  refresh(): void {
    this.changed.fire(undefined);
  }

  getTreeItem(node: Node): vscode.TreeItem {
    const { worktree } = node;
    const item = new vscode.TreeItem(
      worktree.branch ?? worktree.head?.slice(0, 8) ?? path.basename(worktree.path),
      vscode.TreeItemCollapsibleState.None,
    );
    const flags = [
      worktree.main ? WorktreeStrings.main : '',
      worktree.locked ? WorktreeStrings.locked : '',
      worktree.prunable ? WorktreeStrings.missing : '',
    ].filter(Boolean);
    item.description = [worktree.path, ...flags].join('  ');
    item.tooltip = worktree.path;
    item.iconPath = new vscode.ThemeIcon(worktree.main ? 'repo' : 'folder-opened');
    item.contextValue = worktree.main ? 'mainWorktree' : 'worktree';
    return item;
  }

  async getChildren(node?: Node): Promise<Node[]> {
    if (node) {
      return [];
    }
    try {
      const perRepository = await Promise.all(
        this.api.repositories.map(async (repository) =>
          (await listWorktrees(this.source(repository))).map((worktree): Node => ({ repository, worktree })),
        ),
      );
      // Several repositories of one workspace can be working trees of the same repository.
      const seen = new Set<string>();
      return perRepository.flat().filter((entry) => !seen.has(entry.worktree.path) && seen.add(entry.worktree.path));
    } catch (error) {
      void vscode.window.showErrorMessage(errorText(error));
      return [];
    }
  }

  /**
   * Git.CreateNewWorkingTree: asks for the branch and the directory, creates the working tree and offers to open it.
   */
  async create(): Promise<void> {
    const repository = await pickRepository(this.api, WorktreeStrings.newWorktree);
    if (!repository) {
      return;
    }
    const source = this.source(repository);
    try {
      const [branches, worktrees] = await Promise.all([loadBranches(source), listWorktrees(source)]);
      const checkedOut = new Set(worktrees.flatMap((worktree) => worktree.branch ?? []));
      const local = branches.filter((branch) => branch.kind === 'local');
      const picked = await vscode.window.showQuickPick(
        [
          { label: `$(plus) ${BranchStrings.newBranch}`, branch: undefined },
          // A branch can be checked out in one working tree only.
          ...local
            .filter((branch) => !checkedOut.has(branch.name))
            .map((branch) => ({ label: `$(git-branch) ${branch.name}`, branch: branch.name })),
        ],
        { title: WorktreeStrings.newWorktreeTitle, placeHolder: WorktreeStrings.branchPlaceholder },
      );
      if (!picked) {
        return;
      }
      const existing = new Set(local.map((branch) => branch.name));
      const lowerCased = new Set(local.map((branch) => branch.name.toLowerCase()));
      const name =
        picked.branch ??
        (await vscode.window.showInputBox({
          title: BranchStrings.createNewBranch,
          prompt: WorktreeStrings.newBranchPrompt,
          validateInput: (input) =>
            validateBranchName(input, existing) ??
            (IGNORES_CASE && lowerCased.has(input.trim().toLowerCase())
              ? BranchStrings.errorNameExists(input.trim())
              : undefined),
        }));
      if (!name?.trim()) {
        return;
      }
      const branch = name.trim();
      const directory = await vscode.window.showInputBox({
        title: WorktreeStrings.newWorktreeTitle,
        prompt: WorktreeStrings.locationPrompt,
        // Next to the repository, as `git worktree add ../<name>` is commonly used.
        value: path.join(path.dirname(source.root), `${path.basename(source.root)}-${branch.replaceAll('/', '-')}`),
        validateInput: (input) => (path.isAbsolute(input.trim()) ? undefined : WorktreeStrings.locationInvalid),
      });
      if (!directory?.trim()) {
        return;
      }
      await addWorktree(source, directory.trim(), picked.branch ? { existing: branch } : { create: branch });
      this.refresh();
      const answer = await vscode.window.showInformationMessage(
        WorktreeStrings.created(directory.trim()),
        WorktreeStrings.openInNewWindow,
      );
      if (answer === WorktreeStrings.openInNewWindow) {
        await this.openDirectory(directory.trim());
      }
    } catch (error) {
      void vscode.window.showErrorMessage(`${WorktreeStrings.newWorktreeTitle}: ${errorText(error)}`);
    }
  }

  async open(node: Node | undefined): Promise<void> {
    if (node) {
      await this.openDirectory(node.worktree.path);
    }
  }

  /** Git.WorkingTrees.Remove: removes the working tree; its branch stays. */
  async remove(node: Node | undefined): Promise<void> {
    if (!node || node.worktree.main) {
      return;
    }
    const source = this.source(node.repository);
    const directory = node.worktree.path;
    const answer = await vscode.window.showWarningMessage(
      WorktreeStrings.removeConfirmation(directory),
      { modal: true },
      WorktreeStrings.remove,
    );
    if (answer !== WorktreeStrings.remove) {
      return;
    }
    try {
      await removeWorktree(source, directory);
    } catch (error) {
      // git refuses to remove a locked working tree, or one with modified or untracked files.
      const { locked } = node.worktree;
      const force = await vscode.window.showWarningMessage(
        locked ? WorktreeStrings.removeLocked : WorktreeStrings.removeFailed,
        { modal: true, detail: errorText(error) },
        WorktreeStrings.forceRemove,
      );
      if (force === WorktreeStrings.forceRemove) {
        await removeWorktree(source, directory, locked ? 'locked' : 'changes').catch((forceError: unknown) => {
          void vscode.window.showErrorMessage(`${WorktreeStrings.remove}: ${errorText(forceError)}`);
        });
      }
    }
    // The list is read again from git; the repository of the worktree may close as well.
    await node.repository.status().catch(() => undefined);
    this.refresh();
  }

  private async openDirectory(directory: string): Promise<void> {
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(directory), { forceNewWindow: true });
  }

  private source(repository: Repository): GitSource {
    return gitSource(this.api, repository);
  }
}
