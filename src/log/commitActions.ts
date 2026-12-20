import * as path from 'node:path';
import * as vscode from 'vscode';
import { pickResetMode } from '../commands/repositoryOperations';
import { runGit, type GitSource } from '../git/exec';
import { gitSource } from '../git/gitApi';
import { isRebaseInProgress } from '../git/operations';
import { refNames, validateBranchName, validateTagName } from '../git/refNames';
import { isHash, shortHash } from '../shared/hash';
import { writeCommitPatch } from '../shelf/shelfStore';
import { EditStrings, newTagTitle, OperationStrings, Strings } from '../strings';
import type { API, Repository } from '../typings/git';
import { editMessageInEditor } from '../util/messageEditor';
import { errorText, runOperation, separator, withProgress } from '../util/ui';
import { cherryPickCommits } from './cherryPick';
import { revertCommits } from './revert';
import {
  CommitEditingError,
  dropCommits,
  isPushed,
  oldestCommit,
  protectedBranchContaining,
  rebaseRange,
  rewordCommit,
  runRebase,
  squashCommits,
  type RebaseAction,
  type RebaseEntry,
} from './commitEditing';
import { listTree, loadCommitDetails, resolveCommit } from './logLoader';

/** Argument of commands invoked from the context menu of a commit row (data-vscode-context). */
export interface LogCommitContext {
  /** The log the context menu was opened in (see `LogViewProvider.tabId`). */
  logTab?: string;
  /** Root of the repository of the commit. */
  root?: string;
  /** The commit under the pointer. */
  hash?: string;
  /** All selected commits in the order of the log (newest first), if the commit is one of them. */
  hashes?: string[];
}

/** The commits a command applies to, newest first. */
export function contextHashes(context: LogCommitContext | undefined): string[] {
  const hashes = context?.hashes?.length ? context.hashes : context?.hash ? [context.hash] : [];
  return hashes.filter(isHash);
}

/** What the actions need from the log they were invoked in. */
export interface CommitActionsHost {
  /** The shown repository with the given root; without a root the first one. */
  repositoryFor(root: string | undefined): Repository | undefined;
  /** Reloads the log after an action that may have changed commits or refs. */
  refresh(): Promise<void>;
}

/**
 * The actions of the context menu of a commit in the log: checkout, branches and tags, cherry-pick,
 * revert, reset, patches, and editing the history of the current branch.
 * Every action gets the root of the repository of its commit.
 */
export class LogCommitActions {
  constructor(
    private readonly api: API,
    private readonly host: CommitActionsHost,
  ) {}

  /** Git.BrowseRepoAtRevision: walks through the files of the repository as of the commit and opens one. */
  async browseRepository(hash: string | undefined, root?: string): Promise<void> {
    const source = this.source(root);
    if (!source || !hash || !isHash(hash)) {
      return;
    }
    let directory = '';
    try {
      for (;;) {
        const entries = await listTree(source, hash, directory);
        const picked = await vscode.window.showQuickPick(
          [
            ...(directory === '' ? [] : [{ label: '$(arrow-up) ..', entry: undefined }]),
            ...entries.map((entry) => ({ label: `$(${entry.directory ? 'folder' : 'file'}) ${entry.name}`, entry })),
          ],
          { title: `${shortHash(hash)}: /${directory}` },
        );
        if (!picked) {
          return;
        }
        const { entry } = picked;
        if (!entry) {
          directory = directory.includes('/') ? directory.slice(0, directory.lastIndexOf('/')) : '';
        } else if (entry.directory) {
          directory = entry.path;
        } else {
          const uri = this.api.toGitUri(vscode.Uri.file(path.join(source.root, entry.path)), hash);
          await vscode.commands.executeCommand('vscode.open', uri, {}, `${entry.name} (${shortHash(hash)})`);
          return;
        }
      }
    } catch (error) {
      void vscode.window.showErrorMessage(errorText(error));
    }
  }

  async checkoutRevision(hash: string | undefined, root?: string): Promise<void> {
    const repository = this.host.repositoryFor(root);
    if (!repository || !hash) {
      return;
    }
    try {
      await repository.checkout(hash);
    } catch (error) {
      void vscode.window.showErrorMessage(`${Strings.logCheckoutFailed}: ${errorText(error)}`);
    }
  }

  /** Git.CreateNewBranch.FromCommit: creates the branch at the commit and checks it out. */
  async newBranch(hash: string | undefined, root?: string): Promise<void> {
    const repository = this.host.repositoryFor(root);
    if (!repository || !hash) {
      return;
    }
    const source = this.source(root);
    const branches = source ? await refNames(source, 'heads').catch(() => new Set<string>()) : new Set<string>();
    const name = await vscode.window.showInputBox({
      title: Strings.logCreateBranchTitle,
      prompt: Strings.logNewBranchName,
      validateInput: (input) => validateBranchName(input, branches),
    });
    if (!name?.trim()) {
      return;
    }
    try {
      await repository.createBranch(name.trim(), true, hash);
    } catch (error) {
      void vscode.window.showErrorMessage(`${Strings.logCreateBranchFailed}: ${errorText(error)}`);
    }
  }

  async newTag(hash: string | undefined, root?: string): Promise<void> {
    const repository = this.host.repositoryFor(root);
    if (!repository || !hash) {
      return;
    }
    const source = this.source(root);
    const tags = source ? await refNames(source, 'tags').catch(() => new Set<string>()) : new Set<string>();
    const name = await vscode.window.showInputBox({
      title: newTagTitle(shortHash(hash)),
      prompt: Strings.logTagName,
      validateInput: (input) => validateTagName(input, tags),
    });
    if (!name?.trim()) {
      return;
    }
    try {
      await repository.tag(name.trim(), '', hash);
      // Tags do not change the repository state the Git extension reports.
      await this.host.refresh();
    } catch (error) {
      void vscode.window.showErrorMessage(`${Strings.logCreateTagFailed}: ${errorText(error)}`);
    }
  }

  /**
   * Vcs.CherryPick: applies the commits to the current branch, oldest first. Commits that would be empty are skipped;
   * commits published on a protected branch get the "cherry picked from" line (CherryPickProcess).
   */
  async cherryPick(hashes: readonly string[], root?: string): Promise<void> {
    const ordered = [...hashes].reverse();
    await this.runOnCommitWith(root, OperationStrings.cherryPick, ordered[0], async (source) => {
      const mainline = (await this.mainlineArgs(source, ordered)).length > 0;
      const patterns = this.protectedPatterns(source.root);
      const published = await Promise.all(ordered.map((hash) => protectedBranchContaining(source, hash, patterns)));
      await cherryPickCommits(source, ordered, {
        mainline,
        recordOrigin: published.every((branch) => branch !== undefined),
      });
    });
  }

  /** Git.Revert.In.Log: commits the reverse of the commits, newest first. Merge commits are refused (GitRevertAction). */
  async revertCommit(hashes: readonly string[], root?: string): Promise<void> {
    await this.runOnCommitWith(root, OperationStrings.revertCommit, hashes[0], async (source) => {
      if ((await this.parentCounts(source, hashes)).some((count) => count > 1)) {
        throw new Error(OperationStrings.cantRevertMergeCommit);
      }
      // Commits that are reverted already are skipped, and the notification names them (GitRevertTest).
      const skipped = await revertCommits(source, hashes);
      if (skipped > 0) {
        void vscode.window.showInformationMessage(OperationStrings.revertSkippedEmpty(skipped));
      }
    });
  }

  /** Git.PushUpToCommit: pushes the commits of the current branch up to the given one to the tracked branch. */
  async pushUpTo(hash: string | undefined, root?: string): Promise<void> {
    const repository = this.host.repositoryFor(root);
    const upstream = repository?.state.HEAD?.upstream;
    if (!repository || !hash || !isHash(hash)) {
      return;
    }
    if (!upstream) {
      void vscode.window.showWarningMessage(OperationStrings.pushUpToHereUnavailable);
      return;
    }
    const source = this.source(root);
    const onBranch =
      source !== undefined &&
      (await runGit(source, ['merge-base', '--is-ancestor', hash, 'HEAD']).then(
        () => true,
        () => false,
      ));
    if (!onBranch) {
      void vscode.window.showWarningMessage(OperationStrings.pushUpToHereNotOnBranch);
      return;
    }
    const target = `${upstream.remote}/${upstream.name}`;
    const answer = await vscode.window.showInformationMessage(
      OperationStrings.pushUpToHereConfirmation(shortHash(hash), target),
      { modal: true },
      Strings.push,
    );
    if (answer !== Strings.push) {
      return;
    }
    try {
      await withProgress(Strings.push, () => repository.push(upstream.remote, `${hash}:refs/heads/${upstream.name}`));
    } catch (error) {
      void vscode.window.showErrorMessage(`${Strings.pushFailed}: ${errorText(error)}`);
    } finally {
      await this.host.refresh();
    }
  }

  /** Vcs.Log.CreatePatch: writes the changes of a commit to a patch file. */
  async createPatch(hash: string | undefined, root?: string): Promise<void> {
    const source = this.source(root);
    if (!source || !hash || !isHash(hash)) {
      return;
    }
    const target = await vscode.window.showSaveDialog({
      title: OperationStrings.createPatchFromCommit.replace('…', ''),
      defaultUri: vscode.Uri.file(path.join(source.root, `${shortHash(hash)}.patch`)),
      filters: { Patch: ['patch', 'diff'] },
    });
    if (!target) {
      return;
    }
    try {
      await writeCommitPatch(source, target.fsPath, hash);
      await vscode.window.showTextDocument(target);
    } catch (error) {
      void vscode.window.showErrorMessage(errorText(error));
    }
  }

  /** Git.Reset.In.Log: moves the current branch to the commit. */
  async resetToCommit(hash: string | undefined, root?: string): Promise<void> {
    if (!hash) {
      return;
    }
    const mode = await pickResetMode(shortHash(hash));
    if (mode) {
      await this.runOnCommit(root, OperationStrings.resetTitle, hash, (_source, commit) => [
        'reset',
        `--${mode}`,
        commit,
      ]);
    }
  }

  /** Git.Uncommit: removes the last commit of the current branch and keeps its changes staged. */
  async undoCommit(hash: string | undefined, root?: string): Promise<void> {
    const repository = this.host.repositoryFor(root);
    if (!repository || !hash) {
      return;
    }
    if (repository.state.HEAD?.commit !== hash) {
      void vscode.window.showWarningMessage(OperationStrings.undoCommitNotHead);
      return;
    }
    const source = this.source(root);
    if (source && (await resolveCommit(source, `${hash}^`)) === undefined) {
      void vscode.window.showWarningMessage(OperationStrings.undoCommitRoot);
      return;
    }
    // GitUncommitAction is a commit editing action: no merge commits, nothing published on a protected branch.
    if (source && isHash(hash)) {
      let reason: string | undefined;
      try {
        const [parents = 0] = await this.parentCounts(source, [hash]);
        const protectedBranch = await protectedBranchContaining(source, hash, this.protectedPatterns(source.root));
        reason =
          parents > 1
            ? OperationStrings.commitParents(parents)
            : protectedBranch && EditStrings.pushedToProtected(protectedBranch);
      } catch (error) {
        reason = errorText(error);
      }
      if (reason) {
        void vscode.window.showErrorMessage(`${OperationStrings.undoCommitFailed}: ${reason}`);
        return;
      }
    }
    const answer = await vscode.window.showWarningMessage(
      OperationStrings.undoCommitConfirmation,
      { modal: true },
      OperationStrings.undo,
    );
    if (answer === OperationStrings.undo) {
      await this.runOnCommit(root, OperationStrings.undoCommit, hash, () => ['reset', '--soft', 'HEAD~1']);
    }
  }

  /** Git.Reword.Commit: changes the message of a commit of the current branch. */
  async editCommitMessage(hash: string | undefined, root?: string): Promise<void> {
    const source = this.source(root);
    if (!source || !hash || !isHash(hash)) {
      return;
    }
    await this.edit(source, [hash], async () => {
      const { message } = await loadCommitDetails(source, hash);
      const edited = await editMessageInEditor(message, EditStrings.editMessageInstructions(shortHash(hash)));
      return edited === undefined ? undefined : () => rewordCommit(source, hash, edited);
    });
  }

  /** Git.Drop.Commits: removes commits from the current branch. */
  async dropCommit(hashes: readonly string[], root?: string): Promise<void> {
    const source = this.source(root);
    const [first] = hashes;
    if (!source || first === undefined) {
      return;
    }
    await this.edit(source, hashes, async () => {
      const confirmation =
        hashes.length > 1
          ? EditStrings.dropManyConfirmation(hashes.length)
          : EditStrings.dropConfirmation((await loadCommitDetails(source, first)).message.split('\n', 1)[0] ?? '');
      const answer = await vscode.window.showWarningMessage(confirmation, { modal: true }, EditStrings.drop);
      return answer === EditStrings.drop ? () => dropCommits(source, hashes) : undefined;
    });
  }

  /** Git.Squash.Commits: folds the selected commits into the oldest of them. */
  async squashCommits(hashes: readonly string[], root?: string): Promise<void> {
    const source = this.source(root);
    if (!source || hashes.length < 2) {
      return;
    }
    await this.edit(source, hashes, async () => {
      const answer = await vscode.window.showWarningMessage(
        EditStrings.squashConfirmation(hashes.length),
        { modal: true },
        EditStrings.squash,
      );
      return answer === EditStrings.squash ? () => squashCommits(source, hashes) : undefined;
    });
  }

  /** Git.Interactive.Rebase: lets the user choose action and order of the commits from here to HEAD. */
  async interactiveRebase(hash: string | undefined, root?: string): Promise<void> {
    const source = this.source(root);
    if (!source || !hash || !isHash(hash)) {
      return;
    }
    await this.edit(source, [hash], async () => {
      const range = await rebaseRange(source, hash);
      const commits = await this.editRebaseTodo(root, range.commits);
      return commits && (() => runRebase(source, { ...range, commits }));
    });
  }

  /**
   * The commit message for a fixup or squash commit of the given commit (Git.Fixup.To.Commit, Git.Squash.Into.Commit).
   */
  async autosquashMessage(
    hash: string | undefined,
    kind: 'fixup' | 'squash',
    root?: string,
  ): Promise<string | undefined> {
    const source = this.source(root);
    if (!source || !hash || !isHash(hash)) {
      return undefined;
    }
    try {
      const { message } = await loadCommitDetails(source, hash);
      return `${kind}! ${message.split('\n', 1)[0] ?? ''}`;
    } catch (error) {
      void vscode.window.showErrorMessage(errorText(error));
      return undefined;
    }
  }

  /**
   * The todo list of an interactive rebase as a list that is shown again after every change.
   * Returns the entries in the order to apply them, or undefined if the user cancelled.
   */
  private async editRebaseTodo(
    root: string | undefined,
    initial: readonly RebaseEntry[],
  ): Promise<RebaseEntry[] | undefined> {
    const entries = [...initial];
    const source = this.source(root);
    const icons: Record<RebaseAction, string> = {
      pick: 'git-commit',
      reword: 'edit',
      squash: 'fold',
      fixup: 'fold-down',
      drop: 'trash',
    };
    for (;;) {
      const picked = await vscode.window.showQuickPick(
        [
          { label: `$(play) ${EditStrings.startRebasing}`, index: -1 },
          { ...separator(), index: -1 },
          ...entries.map((entry, index) => ({
            label: `$(${icons[entry.action]}) ${entry.subject}`,
            description: `${EditStrings.actions[entry.action]}  ${shortHash(entry.hash)}`,
            index,
          })),
        ],
        { title: EditStrings.rebaseTitle, placeHolder: EditStrings.rebaseHint },
      );
      if (!picked) {
        return undefined;
      }
      if (picked.index < 0) {
        return entries;
      }
      const { index } = picked;
      const entry = entries[index];
      if (!entry) {
        continue;
      }
      const actions: { label: string; apply: () => void | Promise<void> }[] = (
        ['pick', 'squash', 'fixup', 'drop'] as const
      ).map((action) => ({
        label: EditStrings.actions[action],
        apply: (): void => {
          entries[index] = { hash: entry.hash, subject: entry.subject, action };
        },
      }));
      if (source) {
        // Reword: the new message is entered right away, in an editor tab.
        actions.splice(1, 0, {
          label: `${EditStrings.actions.reword}…`,
          apply: async (): Promise<void> => {
            const current = entry.message ?? (await loadCommitDetails(source, entry.hash)).message;
            const message = await editMessageInEditor(
              current,
              EditStrings.editMessageInstructions(shortHash(entry.hash)),
            );
            if (message !== undefined) {
              entries[index] = {
                ...entry,
                action: 'reword',
                message,
                subject: message.split('\n', 1)[0] ?? entry.subject,
              };
            }
          },
        });
      }
      const move = (label: string, target: number): { label: string; apply: () => void | Promise<void> }[] =>
        target < 0 || target >= entries.length
          ? []
          : [
              {
                label,
                apply: (): void => {
                  const other = entries[target];
                  if (other) {
                    entries[target] = entry;
                    entries[index] = other;
                  }
                },
              },
            ];
      const change = await vscode.window.showQuickPick(
        [...actions, ...move(EditStrings.moveUp, index - 1), ...move(EditStrings.moveDown, index + 1)],
        { title: entry.subject },
      );
      await change?.apply();
    }
  }

  /**
   * Runs an edit of the history: refuses it if a commit is pushed to a protected branch, warns if one is pushed to
   * another branch, lets `prepare` ask the user (undefined: cancelled) and reports failures.
   */
  private async edit(
    source: GitSource,
    hashes: readonly string[],
    prepare: () => Promise<(() => Promise<void>) | undefined>,
  ): Promise<void> {
    const repository = this.host.repositoryFor(source.root);
    try {
      // If any of the commits is pushed, the oldest one is.
      const oldest = hashes.length === 1 ? hashes[0] : await oldestCommit(source, hashes);
      const protectedBranch =
        oldest && (await protectedBranchContaining(source, oldest, this.protectedPatterns(source.root)));
      if (protectedBranch) {
        // GitCommitEditingActionBase: rewriting what a protected branch contains is not allowed.
        void vscode.window.showErrorMessage(`${EditStrings.failed}: ${EditStrings.pushedToProtected(protectedBranch)}`);
        return;
      }
      if (oldest !== undefined && (await isPushed(source, oldest))) {
        const answer = await vscode.window.showWarningMessage(
          EditStrings.pushedConfirmation,
          { modal: true },
          EditStrings.editAnyway,
        );
        if (answer !== EditStrings.editAnyway) {
          return;
        }
      }
      const task = await prepare();
      if (task) {
        await withProgress(EditStrings.rebaseTitle, task);
      }
    } catch (error) {
      const stopped =
        !(error instanceof CommitEditingError) &&
        (repository?.state.rebaseCommit !== undefined || (await isRebaseInProgress(source)));
      void vscode.window.showErrorMessage(
        `${EditStrings.failed}: ${errorText(error)}${stopped ? `\n${EditStrings.rebaseStopped}` : ''}`,
      );
    } finally {
      await repository?.status().catch(() => undefined);
      await this.host.refresh();
    }
  }

  /** The patterns of the protected branches (git4code.push.protectedBranches), as the push dialog reads them. */
  private protectedPatterns(root: string): string[] {
    return vscode.workspace
      .getConfiguration('git4code.push', vscode.Uri.file(root))
      .get<string[]>('protectedBranches', ['main', 'master']);
  }

  /** The number of parents of each commit. */
  private async parentCounts(source: GitSource, hashes: readonly string[]): Promise<number[]> {
    if (!hashes.every(isHash)) {
      throw new Error(OperationStrings.unknownRevision(hashes.join(' ')));
    }
    const output = await runGit(source, ['rev-list', '--no-walk=unsorted', '--parents', ...hashes]);
    return output
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => line.trim().split(' ').length - 1);
  }

  /**
   * A merge commit is cherry-picked relative to its first parent. git takes that option for all commits of the
   * command, so merge commits cannot be mixed with others.
   */
  private async mainlineArgs(source: GitSource, hashes: readonly string[]): Promise<string[]> {
    const merges = (await this.parentCounts(source, hashes)).filter((count) => count > 1).length;
    if (merges === 0) {
      return [];
    }
    if (merges === hashes.length) {
      return ['-m', '1'];
    }
    throw new Error(OperationStrings.mergeCommitsMixed);
  }

  /** Runs a git command on a commit of the log and reloads the log afterwards. */
  private async runOnCommit(
    root: string | undefined,
    title: string,
    hash: string | undefined,
    args: (source: GitSource, hash: string) => string[] | Promise<string[]>,
  ): Promise<void> {
    await this.runOnCommitWith(root, title, hash, async (source, commit) => runGit(source, await args(source, commit)));
  }

  /** Runs an operation on a commit of the log and reloads the log afterwards. */
  private async runOnCommitWith(
    root: string | undefined,
    title: string,
    hash: string | undefined,
    task: (source: GitSource, hash: string) => Promise<unknown>,
  ): Promise<void> {
    const repository = this.host.repositoryFor(root);
    const source = this.source(root);
    if (!repository || !source || !hash || !isHash(hash)) {
      return;
    }
    await runOperation(title, repository, () => task(source, hash));
    await this.host.refresh();
  }

  private source(root: string | undefined): GitSource | undefined {
    const repository = this.host.repositoryFor(root);
    return repository && gitSource(this.api, repository);
  }
}
