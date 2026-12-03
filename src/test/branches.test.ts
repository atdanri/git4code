import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  changedFilesAgainst,
  checkoutAndRebase,
  checkoutNewBranch,
  checkoutRef,
  loadBranches,
  planRemoteCheckout,
  recentBranches,
  renameBranch,
  smartCheckout,
} from '../branches/branchOperations';
import { execGit, type GitSource } from '../git/exec';
import { getGitApi } from '../git/gitApi';
import { isValidRefName, validateBranchName } from '../git/refNames';
import { BranchStrings } from '../strings';

suite('Ref names', () => {
  test('accepts what git accepts as a branch name', () => {
    for (const name of ['main', 'feature/x', 'release-1.2', 'a.b', 'ok/名前', 'a@b', 'x.lockb']) {
      assert.strictEqual(isValidRefName(name), true, name);
    }
    for (const name of ['a//b', 'a/.b', '.hidden', 'foo.', 'x\u0001y', 'x\u007fy', '@', 'a.lock/b']) {
      assert.strictEqual(isValidRefName(name), false, name);
    }
    for (const name of [
      '',
      'a b',
      '-x',
      '/x',
      'x/',
      'a..b',
      'a:b',
      'a~1',
      'a^',
      'a?',
      'a*',
      'a[b',
      'a\\b',
      'x.lock',
      'a@{b',
    ]) {
      assert.strictEqual(isValidRefName(name), false, name);
    }
  });

  test('explains what is wrong with a new branch name', () => {
    const existing = new Set(['main', 'dev']);
    assert.strictEqual(validateBranchName(' feature ', existing), undefined);
    assert.strictEqual(validateBranchName('  ', existing), BranchStrings.errorNameEmpty);
    assert.strictEqual(validateBranchName('HEAD', existing), BranchStrings.errorNameHead);
    assert.strictEqual(validateBranchName('a b', existing), BranchStrings.errorNameInvalid('a b'));
    assert.strictEqual(validateBranchName('dev', existing), BranchStrings.errorNameExists('dev'));
    // Renaming a branch to its own name is no conflict.
    assert.strictEqual(validateBranchName('dev', existing, 'dev'), undefined);
  });
});

suite('Branch operations', () => {
  let gitPath: string;
  let base: string;
  let source: GitSource;

  const gitIn = (cwd: string, ...args: string[]): Promise<string> => execGit(gitPath, args, { cwd });
  const git = (...args: string[]): Promise<string> => gitIn(source.root, ...args);
  const write = (file: string, content: string): Promise<void> => fs.writeFile(path.join(source.root, file), content);
  const read = (file: string): Promise<string> => fs.readFile(path.join(source.root, file), 'utf8');
  const commit = async (file: string, content: string, message: string): Promise<void> => {
    await write(file, content);
    await git('add', '-A');
    await git('commit', '-q', '-m', message);
  };
  const currentBranch = async (): Promise<string> => (await git('rev-parse', '--abbrev-ref', 'HEAD')).trim();

  suiteSetup(async () => {
    const api = await getGitApi();
    assert.ok(api);
    gitPath = api.git.path;
  });

  // A bare "remote" with main and feature, and a clone of it on main with one local commit.
  setup(async () => {
    base = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-branches-'));
    const seed = path.join(base, 'seed');
    const remote = path.join(base, 'remote.git');
    await fs.mkdir(seed);
    source = { gitPath, root: seed };
    const configure = async (): Promise<void> => {
      await git('config', 'user.name', 'Test');
      await git('config', 'user.email', 'test@example.com');
      await git('config', 'commit.gpgsign', 'false');
      await git('config', 'core.autocrlf', 'false');
    };
    await git('init', '-q', '-b', 'main');
    await configure();
    await commit('a.txt', 'a\n', 'c1');
    await git('checkout', '-q', '-b', 'feature');
    await commit('f.txt', 'f\n', 'f1');
    await git('checkout', '-q', 'main');
    await git('tag', 'v1');
    await gitIn(base, 'clone', '-q', '--bare', seed, remote);
    const work = path.join(base, 'work');
    await gitIn(base, 'clone', '-q', remote, work);
    source = { gitPath, root: work };
    await configure();
    await commit('a.txt', 'a\nlocal\n', 'c2 local');
  });

  teardown(async () => {
    await fs.rm(base, { recursive: true, force: true });
  });

  test('lists branches with their tracking state', async () => {
    const branches = await loadBranches(source);
    assert.deepStrictEqual(
      branches.map((branch) => [branch.kind, branch.name, branch.current]),
      [
        ['local', 'main', true],
        ['remote', 'origin/feature', false],
        ['remote', 'origin/main', false],
        ['tag', 'v1', false],
      ],
    );
    assert.deepStrictEqual(branches[0]?.upstream, {
      name: 'origin/main',
      remote: 'origin',
      branch: 'main',
      ahead: 1,
      behind: 0,
      gone: false,
    });
    assert.strictEqual(branches[1]?.ref, 'refs/remotes/origin/feature');
  });

  test('checks out a remote branch as a tracking local branch', async () => {
    assert.deepStrictEqual(await planRemoteCheckout(source, 'origin/feature'), {
      kind: 'create',
      local: 'feature',
      remoteRef: 'refs/remotes/origin/feature',
    });
    await checkoutNewBranch(source, 'feature', 'refs/remotes/origin/feature');
    assert.strictEqual(await currentBranch(), 'feature');
    const feature = (await loadBranches(source)).find((branch) => branch.name === 'feature');
    assert.strictEqual(feature?.upstream?.name, 'origin/feature');
    // With the local branch in place and without own commits, it is reset to the remote branch.
    await git('checkout', '-q', 'main');
    assert.strictEqual((await planRemoteCheckout(source, 'origin/feature')).kind, 'reset');
    await checkoutNewBranch(source, 'feature', 'refs/remotes/origin/feature', { reset: true });
    assert.strictEqual(await currentBranch(), 'feature');
  });

  test('remembers the branches checked out last', async () => {
    await git('checkout', '-q', '-b', 'one');
    await git('checkout', '-q', '-b', 'two');
    await git('checkout', '-q', '--detach');
    await git('checkout', '-q', 'main');
    assert.deepStrictEqual(await recentBranches(source, 5), ['main', 'two', 'one']);
    assert.deepStrictEqual(await recentBranches(source, 2), ['main', 'two']);
  });

  test('renames a branch', async () => {
    await git('branch', 'old');
    await renameBranch(source, 'old', 'new');
    const names = (await loadBranches(source)).filter((branch) => branch.kind === 'local').map((branch) => branch.name);
    assert.deepStrictEqual(names, ['main', 'new']);
  });

  test('smart checkout keeps local changes, force checkout drops them', async () => {
    // other changes a.txt, so that a modified a.txt blocks the checkout.
    await git('checkout', '-q', '-b', 'other');
    await commit('a.txt', 'a\nlocal\nother\n', 'o1');
    await commit('b.txt', 'b\n', 'o2');
    await git('checkout', '-q', 'main');
    await write('b.txt', 'untracked\n');
    await write('c.txt', 'keep me\n');
    await assert.rejects(git('checkout', 'other'));

    await fs.rm(path.join(source.root, 'b.txt'));
    await smartCheckout(source, () => git('checkout', 'other'));
    assert.strictEqual(await currentBranch(), 'other');
    assert.strictEqual(await read('c.txt'), 'keep me\n');
    assert.strictEqual((await git('stash', 'list')).trim(), '');

    await write('a.txt', 'modified\n');
    await assert.rejects(git('checkout', 'main'));
    await checkoutRef(source, 'main', { force: true });
    assert.strictEqual(await currentBranch(), 'main');
    assert.strictEqual(await read('a.txt'), 'a\nlocal\n');
  });

  test('smart checkout restores the changes if the checkout fails', async () => {
    await write('a.txt', 'modified\n');
    await assert.rejects(smartCheckout(source, () => git('checkout', 'no-such-branch')));
    assert.strictEqual(await currentBranch(), 'main');
    assert.strictEqual(await read('a.txt'), 'modified\n');
  });

  test('checks out a branch and rebases it onto the current one', async () => {
    await checkoutNewBranch(source, 'feature', 'refs/remotes/origin/feature');
    await git('checkout', '-q', 'main');
    await checkoutAndRebase(source, 'feature', 'main');
    assert.strictEqual(await currentBranch(), 'feature');
    const subjects = (await git('log', '--format=%s')).trim().split('\n');
    assert.deepStrictEqual(subjects, ['f1', 'c2 local', 'c1']);
  });

  test('lists the files that differ from a ref', async () => {
    await write('a.txt', 'changed\n');
    const files = await changedFilesAgainst(source, 'refs/remotes/origin/feature');
    assert.deepStrictEqual(files, [
      { path: 'a.txt', status: 'modified' },
      { path: 'f.txt', status: 'deleted' },
    ]);
  });
});
