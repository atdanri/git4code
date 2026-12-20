import { runGit, type GitSource } from '../git/exec';
import { runNetworkGit } from '../git/networkErrors';
import { preserveLocalChanges } from '../git/preserveChanges';
import { parseNameStatus } from '../log/logLoader';
import { parseRefName, type CommitFile, type RefKind } from '../shared/logProtocol';
import { BranchStrings } from '../strings';
import type { Repository } from '../typings/git';

export interface BranchInfo {
  kind: Exclude<RefKind, 'head'>;
  /** Short name: `main`, `origin/main`, `v1.0`. */
  name: string;
  /** Full ref name: `refs/heads/main`. */
  ref: string;
  current: boolean;
  /** Tracked branch of a local branch. */
  upstream?: {
    /** Short name: `origin/main`. */
    name: string;
    remote: string;
    /** Name of the branch on the remote: `main`. */
    branch: string;
    ahead: number;
    behind: number;
    /** The tracked branch does not exist any more. */
    gone: boolean;
  };
}

const FORMAT = [
  '%(refname)',
  '%(HEAD)',
  '%(upstream:short)',
  '%(upstream:remotename)',
  '%(upstream:remoteref)',
  '%(upstream:track,nobracket)',
].join('%00');

/** Local branches, remote branches and tags with the tracking state of the local branches. */
export async function loadBranches(source: GitSource): Promise<BranchInfo[]> {
  const output = await runGit(source, [
    'for-each-ref',
    `--format=${FORMAT}`,
    'refs/heads',
    'refs/remotes',
    'refs/tags',
  ]);
  const branches: BranchInfo[] = [];
  for (const line of output.split('\n')) {
    const [ref = '', head, upstream = '', remote = '', remoteRef = '', track = ''] = line.split('\0');
    const parsed = parseRefName(ref);
    // origin/HEAD only repeats the default branch of the remote.
    if (!parsed || parsed.kind === 'head' || (parsed.kind === 'remote' && parsed.name.endsWith('/HEAD'))) {
      continue;
    }
    branches.push({
      kind: parsed.kind,
      name: parsed.name,
      ref,
      current: head === '*',
      upstream:
        upstream === ''
          ? undefined
          : {
              name: upstream,
              remote,
              branch: remoteRef.replace(/^refs\/heads\//, ''),
              ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
              behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
              gone: track === 'gone',
            },
    });
  }
  return branches;
}

/** Names of the branches that were checked out last, newest first (from the reflog of HEAD). */
export async function recentBranches(source: GitSource, limit: number): Promise<string[]> {
  const output = await runGit(source, ['reflog', '-n', '500', '--format=%gs']).catch(
    // A repository without commits has no reflog.
    () => '',
  );
  const names: string[] = [];
  for (const line of output.split('\n')) {
    const match = /^checkout: moving from (\S+) to (\S+)$/.exec(line);
    // Only the branch that was switched to counts, not the one that was left (GitRecentCheckoutBranches).
    const name = match?.[2];
    // Detached checkouts appear with their hash or as HEAD.
    if (name !== undefined && name !== 'HEAD' && !/^[0-9a-f]{40}$/.test(name) && !names.includes(name)) {
      names.push(name);
    }
  }
  return names.slice(0, limit);
}

/** Renames a branch; with `unsetUpstream` the renamed branch stops tracking its remote branch. */
export async function renameBranch(
  source: GitSource,
  oldName: string,
  newName: string,
  unsetUpstream = false,
): Promise<void> {
  await runGit(source, ['branch', '-m', oldName, newName]);
  if (unsetUpstream) {
    await runGit(source, ['branch', '--unset-upstream', newName]).catch((error: unknown) => {
      // A branch without upstream is no failure (NO_UPSTREAM_PATTERN in GitRenameBranchOperation).
      if (!/has no upstream information/.test((error as { stderr?: string }).stderr ?? '')) {
        throw error;
      }
    });
  }
}

/** The output of a failed git command: stderr (also of errors of the Git API) and the message. */
function errorOutput(error: unknown): string {
  const { stderr } = error as { stderr?: unknown };
  return `${typeof stderr === 'string' ? stderr : ''}\n${error instanceof Error ? error.message : String(error)}`;
}

/** What stopped a checkout: local changes, or untracked files that it would overwrite, with the files. */
export interface CheckoutProblem {
  kind: 'localChanges' | 'untracked';
  files: string[];
}

/** Reads from a failed checkout whether files in the working tree are in the way (GitCheckoutOperation). */
export function checkoutProblem(error: unknown): CheckoutProblem | undefined {
  const lines = errorOutput(error).split(/\r?\n/);
  const header = lines.findIndex((line) =>
    /untracked working tree files would be (overwritten|removed)|local changes to the following files would be overwritten/.test(
      line,
    ),
  );
  if (header < 0) {
    return undefined;
  }
  const files: string[] = [];
  for (const line of lines.slice(header + 1)) {
    if (!line.startsWith('\t')) {
      break;
    }
    files.push(line.trim());
  }
  return { kind: /untracked/.test(lines[header] ?? '') ? 'untracked' : 'localChanges', files };
}

/** Checks out a local branch, or a tag or commit as a detached HEAD. `--` keeps a same-named path out of it. */
export async function checkoutRef(
  source: GitSource,
  ref: string,
  options: { force?: boolean; detach?: boolean } = {},
): Promise<void> {
  await runGit(source, [
    'checkout',
    ...(options.force ? ['-f'] : []),
    ...(options.detach ? ['--detach'] : []),
    ref,
    '--',
  ]);
}

/**
 * Creates a branch at `startPoint` and checks it out (`checkout -b`); `reset` moves an existing branch there
 * (`checkout -B`). A branch started from a remote branch tracks it.
 */
export async function checkoutNewBranch(
  source: GitSource,
  name: string,
  startPoint: string,
  options: { reset?: boolean; force?: boolean } = {},
): Promise<void> {
  await runGit(source, [
    'checkout',
    ...(options.force ? ['-f'] : []),
    options.reset ? '-B' : '-b',
    name,
    ...(startPoint.startsWith('refs/remotes/') ? ['--track'] : []),
    startPoint,
    '--',
  ]);
}

/**
 * How a remote branch is checked out (GitRemoteBranchCheckoutUtil, GitBranchCheckoutOperation):
 * `create` a new local branch; `reset` the local branch of the same name to it (it has no own commits);
 * `localHasCommits` if that branch has commits the remote branch lacks; `trackingConflict` if it tracks
 * another branch, so that the user has to choose another name.
 */
export interface RemoteCheckoutPlan {
  kind: 'create' | 'reset' | 'localHasCommits' | 'trackingConflict';
  /** Name of the local branch: the remote branch without the remote. */
  local: string;
  /** Full name of the remote branch: `refs/remotes/origin/feature`. */
  remoteRef: string;
}

export async function planRemoteCheckout(source: GitSource, remoteBranch: string): Promise<RemoteCheckoutPlan> {
  const local = remoteBranch.slice(remoteBranch.indexOf('/') + 1);
  const remoteRef = `refs/remotes/${remoteBranch}`;
  const localRef = `refs/heads/${local}`;
  const exists = await runGit(source, ['rev-parse', '--verify', '--quiet', localRef]).then(
    () => true,
    () => false,
  );
  if (!exists) {
    return { kind: 'create', local, remoteRef };
  }
  const upstream = (await runGit(source, ['for-each-ref', '--format=%(upstream)', localRef])).trim();
  if (upstream !== '' && upstream !== remoteRef) {
    return { kind: 'trackingConflict', local, remoteRef };
  }
  const localOnly = Number((await runGit(source, ['rev-list', '--count', `${remoteRef}..${localRef}`])).trim());
  return { kind: localOnly > 0 ? 'localHasCommits' : 'reset', local, remoteRef };
}

/** Smart Checkout: stashes the local changes, runs the checkout and restores the changes. */
export function smartCheckout(source: GitSource, checkout: () => Promise<unknown>): Promise<unknown> {
  return preserveLocalChanges(source, BranchStrings.smartCheckout, checkout);
}

/**
 * Checkout and Rebase onto Current: like `git rebase <onto> <branch>`. `onto` is `HEAD` from the popup;
 * the local changes are saved meanwhile.
 */
export async function checkoutAndRebase(source: GitSource, branch: string, onto: string): Promise<void> {
  await preserveLocalChanges(source, BranchStrings.checkoutAndRebaseOnto(onto), () =>
    runGit(source, ['rebase', onto, branch]),
  );
}

/** The commit a branch points to and the remote branch it tracks (`origin/main`), before it is deleted. */
export async function branchTip(source: GitSource, branch: string): Promise<{ hash: string; upstream: string }> {
  const [hash = '', upstream = ''] = (
    await runGit(source, ['for-each-ref', '--format=%(objectname)%00%(upstream:short)', `refs/heads/${branch}`])
  )
    .trim()
    .split('\0');
  return { hash, upstream };
}

/** Restores a deleted branch at the commit it pointed to. */
export async function restoreBranch(source: GitSource, branch: string, hash: string): Promise<void> {
  await runGit(source, ['branch', branch, hash]);
}

/**
 * Deletes a branch on its remote (GitDeleteRemoteBranchOperation): pushes the deletion of the full ref
 * through the Git API; if the branch is gone on the remote already, `git remote prune` removes the stale
 * remote-tracking branch. `remoteBranch` is the short name: `origin/feature`.
 */
export async function deleteRemoteBranch(
  repository: Pick<Repository, 'push'>,
  source: GitSource,
  remoteBranch: string,
): Promise<void> {
  const slash = remoteBranch.indexOf('/');
  const remote = remoteBranch.slice(0, slash);
  try {
    await repository.push(remote, `:refs/heads/${remoteBranch.slice(slash + 1)}`);
  } catch (error) {
    if (!/remote ref does not exist/.test(errorOutput(error))) {
      throw error;
    }
    await runNetworkGit(source, ['remote', 'prune', remote]);
  }
}

/** Files that differ between a ref and the working tree. */
export async function changedFilesAgainst(source: GitSource, ref: string): Promise<CommitFile[]> {
  return parseNameStatus(await runGit(source, ['diff', '--name-status', '-z', '-M', ref]));
}
