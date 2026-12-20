import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { loadBranches, type BranchInfo } from '../branches/branchOperations';
import { currentTrackedBranch, pickUpdateMethod, updateBranch } from '../branches/update';
import { runGit, type GitSource } from '../git/exec';
import { runNetworkGit } from '../git/networkErrors';
import { gitSource, pickRepository } from '../git/gitApi';
import {
  isInProgress,
  isRebaseInProgress,
  isShallow,
  mergeRef,
  resetHead,
  type OperationKind,
  type ResetMode,
} from '../git/operations';
import { createStash, dropStash, listStashes, stashBranch } from '../stash/stashOperations';
import { resolveCommit } from '../log/logLoader';
import { askStashBranchName, unstashEntry } from '../stash/stashView';
import { OperationStrings, StashStrings, Strings } from '../strings';
import type { API, Repository } from '../typings/git';
import { shellQuote } from '../log/commitEditing';
import { editTextInEditor } from '../util/messageEditor';
import { errorText, runOperation } from '../util/ui';
import { hasConflicts } from './conflictsContext';

export type MenuState = Record<OperationKind, boolean> & { shallow: boolean; conflicts: boolean };

export type OperationAction =
  | 'mergeAbort'
  | 'mergeCommit'
  | 'rebaseAbort'
  | 'rebaseContinue'
  | 'rebaseSkip'
  | 'cherryPickAbort'
  | 'cherryPickContinue'
  | 'revertAbort';

/** Asks for the reset type (reset.type); a hard reset has to be confirmed. */
export async function pickResetMode(commit: string): Promise<ResetMode | undefined> {
  const picked = await vscode.window.showQuickPick(
    [
      {
        label: OperationStrings.resetMixed,
        description: OperationStrings.resetMixedDescription,
        mode: 'mixed' as const,
      },
      { label: OperationStrings.resetSoft, description: OperationStrings.resetSoftDescription, mode: 'soft' as const },
      { label: OperationStrings.resetHard, description: OperationStrings.resetHardDescription, mode: 'hard' as const },
      { label: OperationStrings.resetKeep, description: OperationStrings.resetKeepDescription, mode: 'keep' as const },
    ],
    { title: `${OperationStrings.resetTitle}: ${commit}`, placeHolder: OperationStrings.resetType },
  );
  if (picked?.mode !== 'hard') {
    return picked?.mode;
  }
  // A hard reset discards uncommitted changes for good.
  const answer = await vscode.window.showWarningMessage(
    OperationStrings.resetHardConfirmation(commit),
    { modal: true },
    OperationStrings.resetHard,
  );
  return answer === OperationStrings.resetHard ? 'hard' : undefined;
}

/**
 * The repository actions of the Git menu (GitRepositoryActions): Push, Update Project, Pull, Merge, Rebase,
 * Reset HEAD, Stash. The dialogs of the original are lists and input boxes here.
 */
export class RepositoryOperations {
  constructor(
    private readonly api: API,
    /** Opens the Push dialog for a repository. */
    private readonly pushDialog: (repository: Repository) => void,
  ) {}

  /** Vcs.Push: opens the Push dialog for the current branch of a repository. */
  async push(repository?: Repository): Promise<void> {
    const target = repository ?? (await pickRepository(this.api, OperationStrings.push));
    if (target) {
      this.pushDialog(target);
    }
  }

  /**
   * Vcs.UpdateProject (GitUpdateProcess): updates the current branch of every repository from its tracked
   * branch with the configured method. Repositories without a current or a tracked branch are skipped.
   */
  async updateProject(): Promise<void> {
    if (this.api.repositories.length === 0) {
      void vscode.window.showWarningMessage(Strings.noRepository);
      return;
    }
    const method = await pickUpdateMethod();
    if (!method) {
      return;
    }
    const noTrackedBranch: string[] = [];
    const detached: string[] = [];
    // The repositories that were checked for incoming commits, and those of them that had none.
    const checked: string[] = [];
    const upToDate: string[] = [];
    for (const repository of this.api.repositories) {
      const source = this.source(repository);
      const name = path.basename(repository.rootUri.fsPath);
      await runOperation(OperationStrings.updateProject, repository, async () => {
        const { branch, target } = await currentTrackedBranch(source);
        if (!branch) {
          detached.push(name);
        } else if (!target) {
          noTrackedBranch.push(name);
        } else {
          checked.push(name);
          if (!(await updateBranch(repository, source, target, method, OperationStrings.updateProject))) {
            upToDate.push(name);
          }
        }
      });
    }
    if (detached.length > 0) {
      void vscode.window.showWarningMessage(OperationStrings.noCurrentBranch(detached.join(', ')));
    }
    if (noTrackedBranch.length > 0) {
      void vscode.window.showWarningMessage(OperationStrings.noTrackedBranch(noTrackedBranch.join(', ')));
    }
    if (checked.length > 0 && upToDate.length === checked.length) {
      void vscode.window.showInformationMessage(OperationStrings.nothingToUpdate);
    }
  }

  /** Git.Pull: fetches a remote and merges a branch of it into the current branch, or rebases onto it. */
  async pull(): Promise<void> {
    const repository = await pickRepository(this.api, OperationStrings.pull);
    if (!repository) {
      return;
    }
    const upstream = repository.state.HEAD?.upstream;
    const remote = await this.pickRemote(repository, OperationStrings.pull, upstream?.remote);
    if (!remote) {
      return;
    }
    const branches = (await loadBranches(this.source(repository)))
      .filter((branch) => branch.kind === 'remote' && branch.name.startsWith(`${remote}/`))
      .map((branch) => branch.name.slice(remote.length + 1));
    // The tracked branch first, as it is preselected in the original.
    const tracked = upstream?.remote === remote ? upstream.name : undefined;
    const ordered =
      tracked && branches.includes(tracked) ? [tracked, ...branches.filter((b) => b !== tracked)] : branches;
    const branch = await vscode.window.showQuickPick(ordered, {
      title: OperationStrings.pull,
      placeHolder: OperationStrings.pullBranchPlaceholder(remote),
    });
    if (!branch) {
      return;
    }
    const source = this.source(repository);
    const mode = await vscode.window.showQuickPick(
      [
        { label: OperationStrings.pullMerge, integrate: 'merge' as const },
        { label: '--rebase', description: OperationStrings.pullRebase, integrate: 'rebase' as const },
        {
          label: '--ff-only',
          description: OperationStrings.mergeFfOnly,
          integrate: (ref: string) => mergeRef(source, ref, ['--ff-only']),
        },
        {
          label: '--no-ff',
          description: OperationStrings.mergeNoFf,
          integrate: (ref: string) => mergeRef(source, ref, ['--no-ff']),
        },
        {
          label: '--squash',
          description: OperationStrings.mergeSquash,
          integrate: (ref: string) => mergeRef(source, ref, ['--squash']),
        },
      ],
      { title: `${OperationStrings.pull}: ${remote}/${branch}` },
    );
    if (mode) {
      // The full ref name, so that a tag or local branch of the same name cannot be taken instead.
      const target = { remote, ref: `refs/remotes/${remote}/${branch}` };
      await runOperation(OperationStrings.pull, repository, async () => {
        if (!(await updateBranch(repository, source, target, mode.integrate, OperationStrings.pull))) {
          void vscode.window.showInformationMessage(OperationStrings.nothingToUpdate);
        }
      });
    }
  }

  /** Git.Merge: merges a branch into the current branch. */
  async merge(): Promise<void> {
    const repository = await pickRepository(this.api, OperationStrings.merge);
    if (!repository) {
      return;
    }
    const source = this.source(repository);
    const branch = await this.pickBranch(
      repository,
      OperationStrings.mergeTitle(repository.state.HEAD?.name ?? 'HEAD'),
    );
    if (!branch) {
      return;
    }
    const option = await vscode.window.showQuickPick(
      [
        { label: OperationStrings.merge.replace('…', ''), options: [] as string[] },
        { label: '--no-ff', description: OperationStrings.mergeNoFf, options: ['--no-ff'] },
        { label: '--ff-only', description: OperationStrings.mergeFfOnly, options: ['--ff-only'] },
        { label: '--squash', description: OperationStrings.mergeSquash, options: ['--squash'] },
        { label: '--no-commit', description: OperationStrings.mergeNoCommit, options: ['--no-commit'] },
      ],
      { title: `${OperationStrings.merge.replace('…', '')}: ${branch.name}` },
    );
    if (option) {
      await runOperation(OperationStrings.merge, repository, () => mergeRef(source, branch.ref, option.options));
    }
  }

  /** Git.Rebase: rebases the current branch onto another branch. */
  async rebase(): Promise<void> {
    const repository = await pickRepository(this.api, OperationStrings.rebase);
    if (!repository) {
      return;
    }
    const branch = await this.pickBranch(
      repository,
      OperationStrings.rebaseTitle(repository.state.HEAD?.name ?? 'HEAD'),
    );
    if (!branch) {
      return;
    }
    const option = await vscode.window.showQuickPick(
      [
        { label: OperationStrings.rebasePlain, rebaseMerges: false },
        { label: '--rebase-merges', description: OperationStrings.rebaseMerges, rebaseMerges: true },
      ],
      { title: `${OperationStrings.rebasePlain}: ${branch.name}` },
    );
    if (option) {
      await runOperation(OperationStrings.rebase, repository, () =>
        repository.rebase(branch.ref, { rebaseMerges: option.rebaseMerges }),
      );
    }
  }

  /** Git.Unshallow: fetches the rest of the history of a shallow clone. */
  async unshallow(): Promise<void> {
    const repository = await this.shallowRepository();
    if (!repository) {
      void vscode.window.showInformationMessage(OperationStrings.notShallow);
      return;
    }
    const source = this.source(repository);
    // The Git API has no option for it; see runNetworkGit about credentials.
    await runOperation(OperationStrings.unshallow, repository, () => runNetworkGit(source, ['fetch', '--unshallow']));
  }

  private async shallowRepository(): Promise<Repository | undefined> {
    for (const repository of this.api.repositories) {
      if (await isShallow(this.source(repository))) {
        return repository;
      }
    }
    return undefined;
  }

  /** Git.Merge.Abort, Git.Merge.Commit, Git.Rebase.*, Git.CherryPick.*, Git.Revert.Abort */
  async operationInProgress(action: OperationAction): Promise<void> {
    const kind = (['merge', 'rebase', 'cherryPick', 'revert'] as const).find((candidate) =>
      action.startsWith(candidate),
    );
    const repository = kind && (await this.repositoryInProgress(kind));
    if (!repository) {
      void vscode.window.showInformationMessage(OperationStrings.nothingInProgress);
      return;
    }
    const source = this.source(repository);
    // --continue would open an editor for the commit message; the message of the commit is kept instead.
    const git = (...args: string[]): Promise<string> => runGit(source, args, { editor: { message: 'true' } });
    const tasks: Record<OperationAction, () => Promise<unknown>> = {
      mergeAbort: () => repository.mergeAbort(),
      // GitMerger.mergeCommit: commits with the prepared MERGE_MSG.
      mergeCommit: () => git('commit', '--no-edit'),
      rebaseAbort: () => repository.rebaseAbort(),
      rebaseContinue: () => continueRebase(source),
      rebaseSkip: () => git('rebase', '--skip'),
      cherryPickAbort: () => git('cherry-pick', '--abort'),
      cherryPickContinue: () => git('cherry-pick', '--continue'),
      revertAbort: () => git('revert', '--abort'),
    };
    await runOperation(OperationStrings[action], repository, tasks[action]);
  }

  /** State of the repositories that decides which entries the Git menu shows. */
  async inProgress(): Promise<MenuState> {
    const active = async (kind: OperationKind): Promise<boolean> =>
      (await this.repositoryInProgress(kind)) !== undefined;
    return {
      shallow: (await this.shallowRepository()) !== undefined,
      conflicts: hasConflicts(this.api),
      merge: await active('merge'),
      rebase: await active('rebase'),
      cherryPick: await active('cherryPick'),
      revert: await active('revert'),
    };
  }

  /** Git.Reset: moves HEAD (and optionally index and working tree) to a commit. */
  async resetHead(): Promise<void> {
    const repository = await pickRepository(this.api, OperationStrings.resetTitle);
    if (!repository) {
      return;
    }
    const commit = await vscode.window.showInputBox({
      title: OperationStrings.resetTitle,
      prompt: OperationStrings.resetCommit,
      value: 'HEAD',
    });
    const revision = commit?.trim();
    if (!revision) {
      return;
    }
    // The input is resolved to a commit first, so that it cannot be taken as an option such as --hard.
    const hash = revision.startsWith('-') ? undefined : await resolveCommit(this.source(repository), revision);
    if (!hash) {
      void vscode.window.showErrorMessage(
        `${OperationStrings.resetTitle}: ${OperationStrings.unknownRevision(revision)}`,
      );
      return;
    }
    const mode = await pickResetMode(revision);
    if (mode) {
      await runOperation(OperationStrings.resetTitle, repository, () => resetHead(this.source(repository), mode, hash));
    }
  }

  /** Git.Stash: stashes all local changes. */
  async stash(): Promise<void> {
    const repository = await pickRepository(this.api, OperationStrings.stashTitle);
    if (!repository) {
      return;
    }
    const message = await vscode.window.showInputBox({
      title: OperationStrings.stashTitle,
      prompt: OperationStrings.stashMessage,
    });
    if (message === undefined) {
      return;
    }
    const options = await vscode.window.showQuickPick(
      [
        {
          label: OperationStrings.stashKeepIndex,
          description: OperationStrings.stashKeepIndexDescription,
          flag: '--keep-index',
        },
        {
          label: OperationStrings.stashIncludeUntracked,
          description: OperationStrings.stashIncludeUntrackedDescription,
          flag: '--include-untracked',
        },
      ],
      { title: OperationStrings.stashTitle, placeHolder: OperationStrings.stashOptions, canPickMany: true },
    );
    if (options) {
      await runOperation(OperationStrings.stashTitle, repository, async () => {
        const flags = options.map((option) => option.flag);
        if (!(await createStash(this.source(repository), message, flags))) {
          void vscode.window.showInformationMessage(OperationStrings.nothingToStash);
        }
      });
    }
  }

  /** Git.Unstash: applies, pops or drops one of the stashes. */
  async unstash(): Promise<void> {
    const repository = await pickRepository(this.api, OperationStrings.unstashTitle);
    if (!repository) {
      return;
    }
    const stashes = await listStashes(this.source(repository)).catch((error: unknown) => {
      void vscode.window.showErrorMessage(`${OperationStrings.unstashTitle}: ${errorText(error)}`);
      return undefined;
    });
    if (!stashes) {
      return;
    }
    if (stashes.length === 0) {
      void vscode.window.showInformationMessage(OperationStrings.noStashes);
      return;
    }
    const stash = await vscode.window.showQuickPick(
      stashes.map((entry) => ({ label: `stash@{${entry.index}}`, description: entry.description, entry })),
      { title: OperationStrings.unstashTitle, matchOnDescription: true },
    );
    if (!stash) {
      return;
    }
    const source = this.source(repository);
    // GitUnstashDialog: Pop or Apply, each with the "Reinstate index" option.
    const unstash = (pop: boolean, reinstateIndex: boolean) => () =>
      unstashEntry(source, stash.entry, { pop, reinstateIndex });
    const reinstateIndex = {
      description: OperationStrings.reinstateIndex,
      detail: OperationStrings.reinstateIndexDescription,
    };
    const action = await vscode.window.showQuickPick(
      [
        { label: OperationStrings.popStash, run: unstash(true, false) },
        { label: OperationStrings.popStash, ...reinstateIndex, run: unstash(true, true) },
        { label: OperationStrings.applyStash, run: unstash(false, false) },
        { label: OperationStrings.applyStash, ...reinstateIndex, run: unstash(false, true) },
        {
          label: StashStrings.unstashAs,
          run: async () => {
            const branch = await askStashBranchName();
            if (branch) {
              await stashBranch(source, stash.entry, branch);
            }
          },
        },
        {
          label: OperationStrings.dropStash,
          run: async () => {
            const answer = await vscode.window.showWarningMessage(
              OperationStrings.dropStashConfirmation(stash.description),
              { modal: true },
              OperationStrings.dropStash,
            );
            if (answer === OperationStrings.dropStash) {
              await dropStash(source, stash.entry);
            }
          },
        },
      ],
      { title: `${stash.label}: ${stash.description}` },
    );
    if (action) {
      await runOperation(action.label, repository, action.run);
    }
  }

  private async repositoryInProgress(kind: OperationKind): Promise<Repository | undefined> {
    for (const repository of this.api.repositories) {
      const active =
        kind === 'rebase'
          ? // A rebase that stopped at `break` or a failed `exec` has no REBASE_HEAD, which `rebaseCommit` is read from.
            repository.state.rebaseCommit !== undefined || (await isRebaseInProgress(this.source(repository)))
          : await isInProgress(this.source(repository), kind);
      if (active) {
        return repository;
      }
    }
    return undefined;
  }

  /** A branch or tag other than the current branch. */
  private async pickBranch(repository: Repository, title: string): Promise<BranchInfo | undefined> {
    const items = loadBranches(this.source(repository)).then((branches) =>
      branches
        .filter((branch) => !branch.current)
        .map((branch) => ({ label: `$(${branch.kind === 'tag' ? 'tag' : 'git-branch'}) ${branch.name}`, branch })),
    );
    const picked = await vscode.window.showQuickPick(items, { title, placeHolder: Strings.logBranchSearchPlaceholder });
    return picked?.branch;
  }

  /** The only remote, or the one the user picks (`preferred` first). */
  private async pickRemote(repository: Repository, title: string, preferred?: string): Promise<string | undefined> {
    const names = repository.state.remotes.map((remote) => remote.name);
    if (names.length === 0) {
      void vscode.window.showWarningMessage(OperationStrings.noRemotes);
      return undefined;
    }
    if (names.length === 1) {
      return names[0];
    }
    const first = preferred ?? (names.includes('origin') ? 'origin' : undefined);
    const ordered = first ? [first, ...names.filter((name) => name !== first)] : names;
    return vscode.window.showQuickPick(ordered, { title, placeHolder: OperationStrings.remotePlaceholder });
  }

  private source(repository: Repository): GitSource {
    return gitSource(this.api, repository);
  }
}

/**
 * Git.Rebase.Continue. When the stopped commit gets committed, git asks for its message: as in
 * GitInteractiveRebaseEditorHandler the user edits it first, and an empty message cancels. The message is kept
 * as written, lines with '#' included, like the original does.
 */
async function continueRebase(source: GitSource): Promise<void> {
  const staged = await runGit(source, ['diff', '--cached', '--quiet']).then(
    () => false,
    () => true,
  );
  if (!staged) {
    await runGit(source, ['rebase', '--continue'], { editor: { message: 'true' } });
    return;
  }
  const read = async (name: string): Promise<string | undefined> => {
    const file = (await runGit(source, ['rev-parse', '--git-path', name])).trim();
    return fs.readFile(path.resolve(source.root, file), 'utf8').catch(() => undefined);
  };
  const proposed = (await read('MERGE_MSG')) ?? (await read('rebase-merge/message')) ?? '';
  const message = await editTextInEditor(proposed, OperationStrings.rebaseMessageInstructions(source.root));
  if (message === '') {
    return;
  }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-continue-'));
  try {
    const file = path.join(directory, 'message');
    await fs.writeFile(file, `${message}\n`);
    // Only the first message request gets the edited text; later ones (a squash further down) keep git's proposal.
    // git cleans the message up as after its own editor: the '#' lines (`# Conflicts:`) are dropped, as in the original.
    const editor = `sh -c 'test -f "$0" && mv "$0" "$1" || :' ${shellQuote(file)}`;
    await runGit(source, ['rebase', '--continue'], { editor: { message: editor } });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}
