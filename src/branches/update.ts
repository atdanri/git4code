/**
 * Update of the current branch from a remote branch (GitUpdateProcess): check that no operation is in
 * progress, fetch the remote, skip if nothing is incoming, and merge or rebase with the local changes saved.
 * Update Project, Pull and Update in the branches popup share it.
 */
import * as vscode from 'vscode';
import { runGit, type GitSource } from '../git/exec';
import { hasUnmergedFiles, isInProgress, isRebaseInProgress } from '../git/operations';
import { preserveLocalChanges } from '../git/preserveChanges';
import { OperationStrings } from '../strings';
import type { FetchOptions } from '../typings/git';

export type UpdateMethod = 'merge' | 'rebase';

/** What an update needs of a repository. A repository of the Git API provides it (fetch with its askpass). */
export interface UpdateHost {
  fetch(options: FetchOptions): Promise<void>;
  merge(ref: string): Promise<unknown>;
  rebase(ref: string): Promise<unknown>;
}

export interface UpdateTarget {
  /** The remote to fetch; empty if the branch tracks a local branch. */
  remote: string;
  /** Full name of the branch to integrate: `refs/remotes/origin/main`. */
  ref: string;
}

/** The update method of the Git settings; "ask" shows the choice of the Update Project dialog every time. */
export async function pickUpdateMethod(): Promise<UpdateMethod | undefined> {
  const method = vscode.workspace.getConfiguration('git4code.update').get<string>('method', 'ask');
  if (method === 'merge' || method === 'rebase') {
    return method;
  }
  const picked = await vscode.window.showQuickPick(
    [
      { label: OperationStrings.updateMerge, method: 'merge' as const },
      { label: OperationStrings.updateRebase, method: 'rebase' as const },
    ],
    { title: OperationStrings.updateProject },
  );
  return picked?.method;
}

/** Why an update cannot start now (an operation in progress, unresolved conflicts), or undefined. */
export async function updateNotReadyReason(source: GitSource): Promise<string | undefined> {
  if (await isRebaseInProgress(source)) {
    return OperationStrings.updateUnfinishedRebase;
  }
  if (await isInProgress(source, 'merge')) {
    return OperationStrings.updateUnfinishedMerge;
  }
  for (const kind of ['cherryPick', 'revert'] as const) {
    if (await isInProgress(source, kind)) {
      return OperationStrings.updateUnfinished(kind === 'cherryPick' ? 'cherry-pick' : 'revert');
    }
  }
  return (await hasUnmergedFiles(source)) ? OperationStrings.updateUnmergedFiles : undefined;
}

/**
 * The current branch and the branch it tracks. `branch` is undefined for a detached HEAD, `target` for a
 * branch without tracked branch.
 */
export async function currentTrackedBranch(source: GitSource): Promise<{ branch?: string; target?: UpdateTarget }> {
  const head = await runGit(source, ['symbolic-ref', '--quiet', 'HEAD']).then(
    (output) => output.trim(),
    () => '',
  );
  if (head === '') {
    return {};
  }
  const branch = head.replace(/^refs\/heads\//, '');
  const [ref = '', remote = ''] = (
    await runGit(source, ['for-each-ref', '--format=%(upstream)%00%(upstream:remotename)', head])
  )
    .trim()
    .split('\0');
  return ref === '' ? { branch } : { branch, target: { remote: remote === '.' ? '' : remote, ref } };
}

/**
 * Updates the current branch from `target`. Returns false if there was nothing to update. A rebase first
 * tries a fast-forward merge, as the original does. `integrate` may also run its own command (Pull options).
 */
export async function updateBranch(
  host: UpdateHost,
  source: GitSource,
  target: UpdateTarget,
  integrate: UpdateMethod | ((ref: string) => Promise<unknown>),
  operation: string,
): Promise<boolean> {
  const reason = await updateNotReadyReason(source);
  if (reason) {
    throw new Error(reason);
  }
  if (target.remote !== '') {
    await host.fetch({ remote: target.remote, prune: true });
  }
  // Re-read after the fetch: the remote branch might have been deleted.
  const exists = await runGit(source, ['rev-parse', '--verify', '--quiet', `${target.ref}^{commit}`]).then(
    () => true,
    () => false,
  );
  if (!exists) {
    throw new Error(OperationStrings.trackedBranchMissing(target.ref.replace(/^refs\/(remotes|heads)\//, '')));
  }
  const incoming = Number((await runGit(source, ['rev-list', '--count', `HEAD..${target.ref}`])).trim());
  if (incoming === 0) {
    return false;
  }
  await preserveLocalChanges(source, operation, async () => {
    if (integrate === 'merge') {
      await host.merge(target.ref);
    } else if (integrate === 'rebase') {
      const fastForward = await runGit(source, ['merge-base', '--is-ancestor', 'HEAD', target.ref]).then(
        () => true,
        () => false,
      );
      await (fastForward ? runGit(source, ['merge', '--ff-only', target.ref]) : host.rebase(target.ref));
    } else {
      await integrate(target.ref);
    }
  });
  return true;
}
