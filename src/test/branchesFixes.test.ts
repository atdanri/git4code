import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  branchTip,
  checkoutAndRebase,
  checkoutNewBranch,
  checkoutProblem,
  checkoutRef,
  deleteRemoteBranch,
  planRemoteCheckout,
  renameBranch,
  restoreBranch,
} from '../branches/branchOperations';
import { currentTrackedBranch, updateBranch, type UpdateHost } from '../branches/update';
import { renameRemote } from '../commands/conflictsAndRemotes';
import { execGit, type GitSource } from '../git/exec';
import { getGitApi } from '../git/gitApi';
import { isAuthenticationFailure } from '../git/networkErrors';
import { isProtectedBranch } from '../git/operations';
import { preserveLocalChanges } from '../git/preserveChanges';
import { branchDirectories, validateBranchName } from '../git/refNames';
import { pushBranch } from '../push/pushDialog';
import { BranchStrings, OperationStrings } from '../strings';
import type { FetchOptions, Repository } from '../typings/git';

suite('Branch fixes: names and patterns', () => {
  test('rejects HEAD in any case and names that clash with remote branches or directories', () => {
    const existing = new Set(['main', 'feature/x']);
    const conflicts = {
      remoteBranches: new Set(['origin/main']),
      directories: branchDirectories(existing),
    };
    assert.deepStrictEqual([...branchDirectories(['a/b/c', 'd'])], ['a', 'a/b']);
    assert.strictEqual(validateBranchName('head', existing, undefined, conflicts), BranchStrings.errorNameHead);
    assert.strictEqual(
      validateBranchName('origin/main', existing, undefined, conflicts),
      BranchStrings.errorNameClashesWithRemote('origin/main'),
    );
    assert.strictEqual(
      validateBranchName('feature', existing, undefined, conflicts),
      BranchStrings.errorNameClashesWithDirectory('feature'),
    );
    assert.strictEqual(validateBranchName('feature2', existing, undefined, conflicts), undefined);
  });

  test('protected branch patterns are regular expressions on the whole name', () => {
    assert.strictEqual(isProtectedBranch('main', ['main', 'master']), true);
    assert.strictEqual(isProtectedBranch('release/1.2', ['release/.*']), true);
    assert.strictEqual(isProtectedBranch('release-1', ['release']), false);
    assert.strictEqual(isProtectedBranch('main', ['ma(']), false);
    assert.strictEqual(isProtectedBranch('dev', ['main|dev']), true);
  });

  test('recognizes authentication failures', () => {
    const failure = (stderr: string): Error => Object.assign(new Error('Failed to execute git'), { stderr });
    assert.strictEqual(
      isAuthenticationFailure(
        failure("fatal: could not read Username for 'https://example.com': terminal prompts disabled"),
      ),
      true,
    );
    assert.strictEqual(isAuthenticationFailure(failure("fatal: Authentication failed for 'https://x/'")), true);
    assert.strictEqual(isAuthenticationFailure(failure('fatal: not a git repository')), false);
  });
});

suite('Branch fixes: operations', () => {
  let gitPath: string;
  let base: string;
  let source: GitSource;
  let other: string;

  const gitIn = (cwd: string, ...args: string[]): Promise<string> => execGit(gitPath, args, { cwd });
  const git = (...args: string[]): Promise<string> => gitIn(source.root, ...args);
  const write = (file: string, content: string): Promise<void> => fs.writeFile(path.join(source.root, file), content);
  const read = (file: string): Promise<string> => fs.readFile(path.join(source.root, file), 'utf8');
  const commit = async (file: string, content: string, message: string): Promise<void> => {
    await write(file, content);
    await git('add', '-A');
    await git('commit', '-q', '-m', message);
  };
  const hash = async (ref: string): Promise<string> => (await git('rev-parse', ref)).trim();
  const currentBranch = async (): Promise<string> => (await git('rev-parse', '--abbrev-ref', 'HEAD')).trim();
  const configure = async (cwd: string): Promise<void> => {
    await gitIn(cwd, 'config', 'user.name', 'Test');
    await gitIn(cwd, 'config', 'user.email', 'test@example.com');
    await gitIn(cwd, 'config', 'commit.gpgsign', 'false');
    await gitIn(cwd, 'config', 'core.autocrlf', 'false');
  };
  /** A commit that somebody else pushes to a branch of the remote. */
  const pushFromOther = async (branch: string, file: string, content: string, message: string): Promise<string> => {
    await gitIn(other, 'fetch', '-q', 'origin');
    await gitIn(other, 'checkout', '-q', '-B', branch, `origin/${branch}`);
    await fs.writeFile(path.join(other, file), content);
    await gitIn(other, 'add', '-A');
    await gitIn(other, 'commit', '-q', '-m', message);
    await gitIn(other, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
    return (await gitIn(other, 'rev-parse', 'HEAD')).trim();
  };
  /** A repository of the Git API as far as the update needs it, with plain git commands. */
  const host = (fetches: FetchOptions[] = []): UpdateHost => ({
    fetch: async (options) => {
      fetches.push(options);
      await git('fetch', '-q', ...(options.prune ? ['--prune'] : []), options.remote ?? 'origin');
    },
    merge: (ref) => git('merge', ref),
    rebase: (ref) => git('rebase', ref),
  });
  /** Push of the Git API with plain git (the API has no fake). */
  const apiPush = (calls: unknown[][] = []): Pick<Repository, 'push' | 'pushRefWithLease'> =>
    ({
      push: async (remote?: string, refspec?: string, setUpstream?: boolean) => {
        calls.push([remote, refspec, setUpstream]);
        await git('push', ...(setUpstream ? ['-u'] : []), remote ?? '', refspec ?? '');
      },
    }) as unknown as Pick<Repository, 'push' | 'pushRefWithLease'>;

  suiteSetup(async () => {
    const api = await getGitApi();
    assert.ok(api);
    gitPath = api.git.path;
  });

  // A bare remote with main and feature, a clone "work" on main and a clone "other" that pushes.
  setup(async () => {
    base = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-branch-fixes-'));
    const seed = path.join(base, 'seed');
    const remote = path.join(base, 'remote.git');
    await fs.mkdir(seed);
    source = { gitPath, root: seed };
    await git('init', '-q', '-b', 'main');
    await configure(seed);
    await commit('a.txt', 'a\n', 'c1');
    await git('checkout', '-q', '-b', 'feature');
    await commit('f.txt', 'f\n', 'f1');
    await git('checkout', '-q', 'main');
    await gitIn(base, 'clone', '-q', '--bare', seed, remote);
    other = path.join(base, 'other');
    // Without autocrlf from the start, or the files of the clone look modified after configure().
    await gitIn(base, 'clone', '-q', '-c', 'core.autocrlf=false', remote, other);
    await configure(other);
    const work = path.join(base, 'work');
    await gitIn(base, 'clone', '-q', '-c', 'core.autocrlf=false', remote, work);
    source = { gitPath, root: work };
    await configure(work);
  });

  teardown(async () => {
    await fs.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  test('a local branch that tracks another branch is a tracking conflict', async () => {
    await git('branch', '--track', 'feature', 'refs/remotes/origin/main');
    assert.strictEqual((await planRemoteCheckout(source, 'origin/feature')).kind, 'trackingConflict');
  });

  test('a stale local branch is reset to the remote branch', async () => {
    await checkoutNewBranch(source, 'feature', 'refs/remotes/origin/feature');
    await git('checkout', '-q', 'main');
    const remoteTip = await pushFromOther('feature', 'f.txt', 'f2\n', 'f2');
    await git('fetch', '-q', 'origin');
    assert.strictEqual((await planRemoteCheckout(source, 'origin/feature')).kind, 'reset');
    await checkoutNewBranch(source, 'feature', 'refs/remotes/origin/feature', { reset: true });
    assert.strictEqual(await currentBranch(), 'feature');
    assert.strictEqual(await hash('HEAD'), remoteTip);
  });

  test('local commits on the branch are reported; they can be rebased or dropped', async () => {
    await git('branch', '--no-track', 'feature', 'refs/remotes/origin/feature');
    await git('checkout', '-q', 'feature');
    await commit('l.txt', 'l\n', 'local');
    await git('checkout', '-q', 'main');
    await pushFromOther('feature', 'f.txt', 'f2\n', 'f2');
    await git('fetch', '-q', 'origin');
    assert.strictEqual((await planRemoteCheckout(source, 'origin/feature')).kind, 'localHasCommits');

    await checkoutAndRebase(source, 'feature', 'refs/remotes/origin/feature');
    assert.strictEqual(await currentBranch(), 'feature');
    assert.deepStrictEqual((await git('log', '--format=%s')).trim().split('\n'), ['local', 'f2', 'f1', 'c1']);

    await git('checkout', '-q', 'main');
    await checkoutNewBranch(source, 'feature', 'refs/remotes/origin/feature', { reset: true });
    assert.strictEqual(await hash('HEAD'), await hash('refs/remotes/origin/feature'));
    assert.strictEqual(
      (await git('for-each-ref', '--format=%(upstream:short)', 'refs/heads/feature')).trim(),
      'origin/feature',
    );
  });

  test('tells untracked files in the way from local changes in the way', async () => {
    await git('checkout', '-q', '-b', 'other');
    await commit('a.txt', 'a\nother\n', 'o1');
    await commit('b.txt', 'b\n', 'o2');
    await git('checkout', '-q', 'main');
    await write('b.txt', 'untracked\n');
    const untracked = await git('checkout', 'other').then(
      () => undefined,
      (error: unknown) => error,
    );
    assert.deepStrictEqual(checkoutProblem(untracked), { kind: 'untracked', files: ['b.txt'] });

    await fs.rm(path.join(source.root, 'b.txt'));
    await write('a.txt', 'modified\n');
    const local = await git('checkout', 'other').then(
      () => undefined,
      (error: unknown) => error,
    );
    assert.deepStrictEqual(checkoutProblem(local), { kind: 'localChanges', files: ['a.txt'] });
    assert.strictEqual(checkoutProblem(new Error('fatal: something else')), undefined);
  });

  test('preserving local changes leaves untracked files alone and restores the index', async () => {
    await write('a.txt', 'staged\n');
    await git('add', 'a.txt');
    await write('u.txt', 'untracked\n');
    await preserveLocalChanges(source, 'Test', async () => {
      assert.strictEqual((await git('status', '--porcelain')).trim(), '?? u.txt');
      assert.match(await git('stash', 'list'), /Git4Code: Test/);
    });
    assert.strictEqual((await git('diff', '--cached', '--name-only')).trim(), 'a.txt');
    assert.strictEqual(await read('a.txt'), 'staged\n');
    assert.strictEqual(await read('u.txt'), 'untracked\n');
    assert.strictEqual((await git('stash', 'list')).trim(), '');
  });

  test('preserving local changes keeps the stash when restoring them conflicts', async () => {
    await write('a.txt', 'mine\n');
    await assert.rejects(
      preserveLocalChanges(source, 'Test', () => commit('a.txt', 'theirs\n', 'theirs')),
      (error: Error) => error.message.includes(OperationStrings.localChangesRestoredWithConflicts),
    );
    assert.notStrictEqual((await git('stash', 'list')).trim(), '');
    assert.notStrictEqual((await git('ls-files', '--unmerged')).trim(), '');
  });

  test('checkout and rebase onto HEAD keeps the local changes', async () => {
    await checkoutNewBranch(source, 'feature', 'refs/remotes/origin/feature');
    await git('checkout', '-q', 'main');
    await commit('m.txt', 'm\n', 'm1');
    await write('a.txt', 'modified\n');
    await checkoutAndRebase(source, 'feature', 'HEAD');
    assert.strictEqual(await currentBranch(), 'feature');
    assert.deepStrictEqual((await git('log', '--format=%s')).trim().split('\n'), ['f1', 'm1', 'c1']);
    assert.strictEqual(await read('a.txt'), 'modified\n');
  });

  test('update fetches with prune, skips when nothing is incoming and integrates the full ref', async () => {
    const { branch, target } = await currentTrackedBranch(source);
    assert.strictEqual(branch, 'main');
    assert.deepStrictEqual(target, { remote: 'origin', ref: 'refs/remotes/origin/main' });
    assert.ok(target);
    const fetches: FetchOptions[] = [];
    assert.strictEqual(await updateBranch(host(fetches), source, target, 'merge', 'Update'), false);
    assert.deepStrictEqual(fetches, [{ remote: 'origin', prune: true }]);

    // A tag named like the branch must not be taken instead of the remote branch.
    await git('tag', 'main', 'HEAD');
    const remoteTip = await pushFromOther('main', 'r.txt', 'r\n', 'remote');
    await commit('l.txt', 'l\n', 'local');
    await write('a.txt', 'modified\n');
    assert.strictEqual(await updateBranch(host(), source, target, 'rebase', 'Update'), true);
    assert.deepStrictEqual((await git('log', '--format=%s')).trim().split('\n'), ['local', 'remote', 'c1']);
    assert.strictEqual(await hash('HEAD~1'), remoteTip);
    assert.strictEqual(await read('a.txt'), 'modified\n');
    assert.strictEqual((await git('stash', 'list')).trim(), '');
  });

  test('a rebase update fast-forwards when there are no local commits', async () => {
    const remoteTip = await pushFromOther('main', 'r.txt', 'r\n', 'remote');
    const { target } = await currentTrackedBranch(source);
    assert.ok(target);
    assert.strictEqual(await updateBranch(host(), source, target, 'rebase', 'Update'), true);
    assert.strictEqual(await hash('HEAD'), remoteTip);
  });

  test('update refuses to start while a merge is in progress', async () => {
    const { target } = await currentTrackedBranch(source);
    assert.ok(target);
    const mergeHead = (await git('rev-parse', '--git-path', 'MERGE_HEAD')).trim();
    await fs.writeFile(path.resolve(source.root, mergeHead), `${await hash('HEAD')}\n`);
    await assert.rejects(updateBranch(host(), source, target, 'merge', 'Update'), {
      message: OperationStrings.updateUnfinishedMerge,
    });
  });

  test('update reports a tracked branch that was deleted on the remote', async () => {
    await checkoutNewBranch(source, 'feature', 'refs/remotes/origin/feature');
    await gitIn(other, 'push', '-q', 'origin', ':refs/heads/feature');
    const { target } = await currentTrackedBranch(source);
    assert.ok(target);
    await assert.rejects(updateBranch(host(), source, target, 'merge', 'Update'), {
      message: OperationStrings.trackedBranchMissing('origin/feature'),
    });
  });

  test('push uses full ref names through the API', async () => {
    const calls: unknown[][] = [];
    await commit('l.txt', 'l\n', 'local');
    await pushBranch(apiPush(calls), source, {
      remote: 'origin',
      branch: 'main',
      target: 'main',
      setUpstream: false,
      tags: false,
    });
    assert.deepStrictEqual(calls, [['origin', 'refs/heads/main:refs/heads/main', false]]);
  });

  test('force push pins the lease and pushes tags in the same command', async () => {
    const shown = await hash('refs/remotes/origin/main');
    await commit('l.txt', 'l\n', 'local');
    await git('tag', '-a', 'v2', '-m', 'v2');
    const remoteTip = await pushFromOther('main', 'r.txt', 'r\n', 'remote');
    const options = { remote: 'origin', branch: 'main', target: 'main', setUpstream: false, tags: 'all' as const };
    // The remote branch moved since the dialog showed it: the push is refused.
    await assert.rejects(pushBranch(apiPush(), source, { ...options, lease: shown }), /stale info|rejected/);
    await pushBranch(apiPush(), source, { ...options, lease: remoteTip });
    const remote = path.join(base, 'remote.git');
    assert.strictEqual((await gitIn(remote, 'rev-parse', 'main')).trim(), await hash('HEAD'));
    assert.match(await gitIn(remote, 'tag', '--list'), /v2/);
  });

  test('push sets the upstream of a new branch', async () => {
    await git('checkout', '-q', '-b', 'topic');
    await commit('t.txt', 't\n', 't1');
    await pushBranch(apiPush(), source, {
      remote: 'origin',
      branch: 'topic',
      target: 'topic',
      setUpstream: true,
      tags: 'all',
    });
    assert.strictEqual(
      (await git('for-each-ref', '--format=%(upstream:short)', 'refs/heads/topic')).trim(),
      'origin/topic',
    );
  });

  test('deleting a remote branch that is gone already prunes the stale ref', async () => {
    await gitIn(other, 'push', '-q', 'origin', ':refs/heads/feature');
    await deleteRemoteBranch(apiPush(), source, 'origin/feature');
    assert.strictEqual((await git('for-each-ref', 'refs/remotes/origin/feature')).trim(), '');
  });

  test('checkout separates the ref from paths and checks out a revision detached', async () => {
    await commit('topic', 'a file named like the branch\n', 'file');
    await git('branch', 'topic');
    await checkoutRef(source, 'topic');
    assert.strictEqual(await currentBranch(), 'topic');
    await checkoutRef(source, 'main', { detach: true });
    await assert.rejects(git('symbolic-ref', '-q', 'HEAD'));
  });

  test('rename can unset the upstream', async () => {
    await git('branch', '--track', 'x', 'refs/remotes/origin/main');
    await renameBranch(source, 'x', 'y', true);
    assert.strictEqual((await git('for-each-ref', '--format=%(upstream)', 'refs/heads/y')).trim(), '');
    await git('branch', '--no-track', 'z', 'HEAD');
    await renameBranch(source, 'z', 'w', true);
  });

  test('a deleted branch can be restored at its tip', async () => {
    await git('branch', '--track', 'x', 'refs/remotes/origin/feature');
    const tip = await branchTip(source, 'x');
    assert.deepStrictEqual(tip, { hash: await hash('refs/remotes/origin/feature'), upstream: 'origin/feature' });
    await git('branch', '-D', 'x');
    await restoreBranch(source, 'x', tip.hash);
    assert.strictEqual(await hash('refs/heads/x'), tip.hash);
  });

  test('renames a remote', async () => {
    await renameRemote(source, 'origin', 'upstream');
    assert.strictEqual((await git('remote')).trim(), 'upstream');
  });
});
