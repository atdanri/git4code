import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { runGit, type GitSource } from '../git/exec';
import { pickRepository } from '../git/gitApi';
import { isRebaseInProgress, operationInProgress } from '../git/operations';
import { OperationStrings } from '../strings';
import type { API, Repository } from '../typings/git';
import { errorText } from '../util/ui';

export type ConflictSide = 'yours' | 'theirs';

/**
 * Accept Yours / Accept Theirs: takes one side of a conflicted file and marks it resolved. As in the original,
 * Yours is the user's change: during a rebase that is git's "theirs", the commit being replayed. If the side
 * deleted the file, accepting it deletes the file.
 */
export async function acceptSide(source: GitSource, relativePath: string, side: ConflictSide): Promise<void> {
  const gitSide = (side === 'yours') !== (await isRebaseInProgress(source)) ? 'ours' : 'theirs';
  // The index holds the version of ours as stage 2 and of theirs as stage 3; a deleting side has none.
  const stage = gitSide === 'ours' ? '2' : '3';
  const entries = await runGit(source, ['ls-files', '-u', '-z', '--', relativePath]);
  const hasVersion = entries.split('\0').some((entry) => entry.split(/\s/)[2] === stage);
  if (hasVersion) {
    await runGit(source, ['checkout', `--${gitSide}`, '--', relativePath]);
    await runGit(source, ['add', '--', relativePath]);
  } else {
    await runGit(source, ['rm', '-q', '-f', '--', relativePath]);
  }
}

export async function setRemoteUrl(source: GitSource, name: string, url: string): Promise<void> {
  if (url.startsWith('-')) {
    throw new Error(OperationStrings.remoteUrlInvalid);
  }
  await runGit(source, ['remote', 'set-url', name, url]);
}

export async function renameRemote(source: GitSource, oldName: string, newName: string): Promise<void> {
  if (oldName.startsWith('-') || newName.startsWith('-')) {
    throw new Error(OperationStrings.remoteNameInvalid);
  }
  await runGit(source, ['remote', 'rename', oldName, newName]);
}

async function report(title: string, repository: Repository, task: () => Promise<unknown>): Promise<void> {
  try {
    await task();
  } catch (error) {
    void vscode.window.showErrorMessage(`${title}: ${errorText(error)}`);
  } finally {
    await repository.status().catch(() => undefined);
  }
}

/**
 * Git.ResolveConflicts: the files with conflicts; for the chosen file Merge (the merge editor of VS Code),
 * Accept Yours or Accept Theirs.
 */
export async function resolveConflicts(api: API): Promise<void> {
  const repository =
    api.repositories.find((candidate) => candidate.state.mergeChanges.length > 0) ??
    (await pickRepository(api, OperationStrings.resolveConflicts));
  if (!repository) {
    return;
  }
  const root = repository.rootUri.fsPath;
  const source: GitSource = { gitPath: api.git.path, root };
  for (let first = true; ; first = false) {
    const conflicts = repository.state.mergeChanges;
    if (conflicts.length === 0) {
      // After the last file was resolved the list just closes.
      if (first) {
        void vscode.window.showInformationMessage(OperationStrings.noConflicts);
      }
      return;
    }
    const rebase = await isRebaseInProgress(source);
    const context = await conflictContext(source, rebase);
    const file = await vscode.window.showQuickPick(
      conflicts.map((change) => {
        const relativePath = path.relative(root, change.uri.fsPath).split(path.sep).join('/');
        return {
          label: path.posix.basename(relativePath),
          description: path.posix.dirname(relativePath).replace(/^\.$/, ''),
          detail: conflictDetail(change.status, rebase, context),
          uri: change.uri,
          relativePath,
        };
      }),
      { title: OperationStrings.conflictsTitle, placeHolder: context.description, matchOnDescription: true },
    );
    if (!file) {
      return;
    }
    const action = await vscode.window.showQuickPick(
      [
        { label: OperationStrings.acceptYours, side: 'yours' as const },
        { label: OperationStrings.acceptTheirs, side: 'theirs' as const },
        { label: OperationStrings.mergeConflict, side: undefined },
      ],
      { title: file.relativePath },
    );
    if (!action) {
      return;
    }
    const { side } = action;
    if (!side) {
      // The built-in merge editor; it marks the file as resolved itself.
      await vscode.commands
        .executeCommand('git.openMergeEditor', file.uri)
        .then(undefined, () => vscode.commands.executeCommand('vscode.open', file.uri));
      return;
    }
    await report(action.label, repository, () => acceptSide(source, file.relativePath, side));
  }
}

/** The conflict values of `Status` in git.d.ts, an ambient const enum that isolatedModules cannot read. */
const Status = {
  ADDED_BY_US: 12,
  ADDED_BY_THEM: 13,
  DELETED_BY_US: 14,
  DELETED_BY_THEM: 15,
  BOTH_DELETED: 17,
} as const;

/**
 * The Yours and Theirs columns of the conflicts dialog (GitMergeProvider.StatusColumn): whether each side
 * changed or deleted the file. During a rebase the sides are swapped, as in acceptSide.
 */
export function conflictSides(status: number, rebase: boolean): { yours: boolean; theirs: boolean } {
  // true: the side has a version of the file (added or modified); false: it deleted the file.
  const ours = status !== Status.DELETED_BY_US && status !== Status.ADDED_BY_THEM && status !== Status.BOTH_DELETED;
  const theirs = status !== Status.DELETED_BY_THEM && status !== Status.ADDED_BY_US && status !== Status.BOTH_DELETED;
  return rebase ? { yours: theirs, theirs: ours } : { yours: ours, theirs };
}

function conflictDetail(status: number, rebase: boolean, context: ConflictContext): string {
  const sides = conflictSides(status, rebase);
  const text = (present: boolean): string =>
    present ? OperationStrings.conflictModified : OperationStrings.conflictDeleted;
  const yours =
    context.yours === undefined ? OperationStrings.conflictYours : OperationStrings.conflictYoursOf(context.yours);
  const theirs =
    context.theirs === undefined ? OperationStrings.conflictTheirs : OperationStrings.conflictTheirsOf(context.theirs);
  return `${yours}: ${text(sides.yours)}    ${theirs}: ${text(sides.theirs)}`;
}

/** The branches of both sides and the line above the list (GitDefaultMergeDialogCustomizer). */
interface ConflictContext {
  yours?: string;
  theirs?: string;
  description?: string;
}

/**
 * The branch that points at `revision` (GitDefaultMergeDialogCustomizer.resolveBranchName): the only local branch,
 * else the only remote branch; undefined if there is none or the choice is not clear.
 */
async function branchAt(source: GitSource, revision: string, preferred?: string): Promise<string | undefined> {
  const list = async (prefix: string): Promise<string[]> =>
    (
      await runGit(source, ['for-each-ref', '--format=%(refname:short)', `--points-at=${revision}`, prefix]).catch(
        () => '',
      )
    )
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.endsWith('/HEAD'));
  let branches = await list('refs/heads');
  if (branches.length === 0) {
    branches = await list('refs/remotes');
  }
  return branches.length === 1 ? branches[0] : branches.find((branch) => branch === preferred);
}

/** Short hash, author and subject of a commit; undefined if the ref does not exist. */
async function commitSummary(
  source: GitSource,
  ref: string,
): Promise<{ hash: string; author: string; subject: string } | undefined> {
  const output = await runGit(source, ['log', '-1', '--format=%H%x00%an%x00%s', ref, '--']).catch(() => '');
  const [hash, author, subject] = output.trim().split('\0');
  return hash && author !== undefined ? { hash: hash.slice(0, 8), author, subject: subject ?? '' } : undefined;
}

async function gitFile(source: GitSource, name: string): Promise<string | undefined> {
  const file = (await runGit(source, ['rev-parse', '--git-path', name]).catch(() => '')).trim();
  return file === '' ? undefined : fs.readFile(path.resolve(source.root, file), 'utf8').catch(() => undefined);
}

export async function conflictContext(source: GitSource, rebase: boolean): Promise<ConflictContext> {
  const current = (await runGit(source, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '')).trim();
  if (rebase) {
    // During a rebase Yours is the branch being rebased and Theirs the branch it goes onto.
    const operation = await operationInProgress(source);
    const ontoHash = (
      (await gitFile(source, 'rebase-merge/onto')) ?? (await gitFile(source, 'rebase-apply/onto'))
    )?.trim();
    const onto = ontoHash ? await branchAt(source, ontoHash) : undefined;
    const branch = operation?.branch;
    const description = OperationStrings.conflictsRebasing(branch, onto, ontoHash?.slice(0, 8));
    // appendCommitMessageToRebaseConflictDescription: the commit that stopped the rebase.
    const stopped = await commitSummary(source, 'REBASE_HEAD');
    return {
      yours: branch,
      theirs: onto,
      description:
        stopped === undefined
          ? description
          : `${description}. ${OperationStrings.conflictsCurrentCommit(stopped.hash, stopped.author)} ${stopped.subject}`,
    };
  }
  const ours = current === '' ? undefined : current;
  const merged = await commitSummary(source, 'MERGE_HEAD');
  if (merged !== undefined) {
    // MERGE_MSG names the merged branch when several branches point at MERGE_HEAD (readMergedRefName).
    const preferred = /^Merge (?:remote-tracking )?branch '([^']+)'/.exec(
      (await gitFile(source, 'MERGE_MSG')) ?? '',
    )?.[1];
    const theirs = await branchAt(source, 'MERGE_HEAD', preferred);
    return {
      yours: ours,
      theirs,
      description: OperationStrings.conflictsMerging(theirs ?? merged.hash, ours ?? 'HEAD'),
    };
  }
  const picked = await commitSummary(source, 'CHERRY_PICK_HEAD');
  return {
    yours: ours,
    // resolveMergeBranchOrCherryPick: the side of a cherry-pick is named "cherry-pick".
    ...(picked === undefined ? {} : { theirs: 'cherry-pick' }),
    description:
      picked === undefined
        ? undefined
        : `${OperationStrings.conflictsCherryPicking(picked.hash, picked.author)}: ${picked.subject}`,
  };
}

/**
 * Git.Configure.Remotes: add, edit (name and URL) or remove a remote. A remote that was added or edited is
 * fetched, as in GitConfigureRemotesDialog.
 */
export async function manageRemotes(api: API): Promise<void> {
  const repository = await pickRepository(api, OperationStrings.manageRemotes);
  if (!repository) {
    return;
  }
  const source: GitSource = { gitPath: api.git.path, root: repository.rootUri.fsPath };
  const askUrl = (value?: string): Thenable<string | undefined> =>
    vscode.window.showInputBox({ title: OperationStrings.remotesTitle, prompt: OperationStrings.remoteUrl, value });
  const askName = (title: string, value: string, unchanged?: string): Thenable<string | undefined> =>
    vscode.window.showInputBox({
      title,
      prompt: OperationStrings.remoteName,
      value,
      validateInput: (input) =>
        !/^\w[\w.-]*$/.test(input)
          ? OperationStrings.remoteNameInvalid
          : input !== unchanged && repository.state.remotes.some((existing) => existing.name === input)
            ? OperationStrings.remoteNameExists(input)
            : undefined,
    });
  const fetch = (name: string): Promise<void> => repository.fetch({ remote: name, prune: true });

  const picked = await vscode.window.showQuickPick(
    [
      { label: `$(add) ${OperationStrings.addRemote}`, remote: undefined },
      ...repository.state.remotes.map((remote) => ({
        label: remote.name,
        description: remote.fetchUrl ?? remote.pushUrl ?? '',
        remote,
      })),
    ],
    { title: OperationStrings.remotesTitle, matchOnDescription: true },
  );
  if (!picked) {
    return;
  }
  const { remote } = picked;
  if (!remote) {
    const name = await askName(OperationStrings.addRemote, repository.state.remotes.length === 0 ? 'origin' : '');
    const url = name ? await askUrl() : undefined;
    // The input box rejects these already; git would read a leading dash as an option.
    if (name && /^\w/.test(name) && url?.trim() && !url.trim().startsWith('-')) {
      await report(OperationStrings.addRemote, repository, async () => {
        await repository.addRemote(name, url.trim());
        await fetch(name);
      });
    }
    return;
  }
  const action = await vscode.window.showQuickPick(
    [
      { label: OperationStrings.editRemote, remove: false },
      { label: OperationStrings.removeRemote, remove: true },
    ],
    { title: `${remote.name}: ${picked.description}` },
  );
  if (!action) {
    return;
  }
  if (action.remove) {
    const answer = await vscode.window.showWarningMessage(
      OperationStrings.removeRemoteConfirmation(remote.name),
      { modal: true },
      OperationStrings.removeRemote,
    );
    if (answer === OperationStrings.removeRemote) {
      await report(OperationStrings.removeRemote, repository, () => repository.removeRemote(remote.name));
    }
  } else {
    const name = await askName(OperationStrings.editRemote, remote.name, remote.name);
    const url = name ? await askUrl(picked.description) : undefined;
    if (!name || !/^\w/.test(name) || !url?.trim()) {
      return;
    }
    if (name === remote.name && url.trim() === picked.description) {
      return;
    }
    await report(OperationStrings.editRemote, repository, async () => {
      if (name !== remote.name) {
        await renameRemote(source, remote.name, name);
      }
      if (url.trim() !== picked.description) {
        await setRemoteUrl(source, name, url.trim());
      }
      await fetch(name);
    });
  }
}
