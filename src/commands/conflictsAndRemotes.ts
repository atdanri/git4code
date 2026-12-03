import * as path from 'node:path';
import * as vscode from 'vscode';
import { runGit, type GitSource } from '../git/exec';
import { pickRepository } from '../git/gitApi';
import { isRebaseInProgress } from '../git/operations';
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
    const file = await vscode.window.showQuickPick(
      conflicts.map((change) => {
        const relativePath = path.relative(root, change.uri.fsPath).split(path.sep).join('/');
        return {
          label: path.posix.basename(relativePath),
          description: path.posix.dirname(relativePath).replace(/^\.$/, ''),
          uri: change.uri,
          relativePath,
        };
      }),
      { title: OperationStrings.conflictsTitle, matchOnDescription: true },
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
