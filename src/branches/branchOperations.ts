import { runGit, type GitSource } from '../git/exec';
import { parseNameStatus } from '../log/logLoader';
import { parseRefName, type CommitFile, type RefKind } from '../shared/logProtocol';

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
    for (const name of match ? [match[2], match[1]] : []) {
      // Detached checkouts appear with their hash or as HEAD.
      if (name !== undefined && name !== 'HEAD' && !/^[0-9a-f]{40}$/.test(name) && !names.includes(name)) {
        names.push(name);
      }
    }
  }
  return names.slice(0, limit);
}

export async function renameBranch(source: GitSource, oldName: string, newName: string): Promise<void> {
  await runGit(source, ['branch', '-m', oldName, newName]);
}

/**
 * Checkout of a remote branch: creates the local branch that tracks it,
 * or checks out the local branch of that name if there is one. Returns the name of the local branch.
 */
export async function checkoutRemoteBranch(source: GitSource, remoteBranch: string, force = false): Promise<string> {
  const local = remoteBranch.slice(remoteBranch.indexOf('/') + 1);
  const exists = await runGit(source, ['rev-parse', '--verify', '--quiet', `refs/heads/${local}`]).then(
    () => true,
    () => false,
  );
  const forceArgs = force ? ['-f'] : [];
  if (exists) {
    await runGit(source, ['checkout', ...forceArgs, local]);
  } else {
    await runGit(source, ['checkout', ...forceArgs, '-b', local, '--track', `refs/remotes/${remoteBranch}`]);
  }
  return local;
}

/** Force Checkout: local changes that are in the way are overwritten. */
export async function forceCheckout(source: GitSource, ref: string): Promise<void> {
  await runGit(source, ['checkout', '-f', ref]);
}

/** Smart Checkout: stashes the local changes, runs the checkout and restores the changes. */
export async function smartCheckout(source: GitSource, checkout: () => Promise<unknown>): Promise<void> {
  // With literal pathspecs, stash saves the untracked files but does not remove them.
  const stash = (...args: string[]): Promise<string> => runGit(source, ['stash', ...args], { pathspecMagic: true });
  const before = await stash('list');
  await stash('push', '--include-untracked', '-m', 'Git4Code: Smart Checkout');
  const stashed = (await stash('list')) !== before;
  try {
    await checkout();
  } finally {
    // After a failed checkout this puts the changes back where they were.
    if (stashed) {
      await stash('pop');
    }
  }
}

/** Checkout and Rebase onto Current: like `git rebase <current> <branch>`. */
export async function checkoutAndRebase(source: GitSource, branch: string, onto: string): Promise<void> {
  await runGit(source, ['rebase', onto, branch]);
}

/** Files that differ between a ref and the working tree. */
export async function changedFilesAgainst(source: GitSource, ref: string): Promise<CommitFile[]> {
  return parseNameStatus(await runGit(source, ['diff', '--name-status', '-z', '-M', ref]));
}
