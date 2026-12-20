import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { acceptSide, setRemoteUrl } from '../commands/conflictsAndRemotes';
import { execGit, type GitSource } from '../git/exec';
import { getGitApi } from '../git/gitApi';
import {
  commitsInRange,
  isInProgress,
  isProtectedBranch,
  isShallow,
  mergeRef,
  outgoingCommits,
  resetHead,
} from '../git/operations';
import { isValidRefName } from '../git/refNames';
import { pushPreview } from '../push/pushDialog';
import { applyPatch, writeCommitPatch } from '../shelf/shelfStore';
import { createStash, listStashes } from '../stash/stashOperations';
import { clearStashes, stashBranch, stashFiles } from '../stash/stashOperations';
import { addWorktree, listWorktrees, removeWorktree } from '../worktrees/worktrees';

suite('Repository operations', () => {
  let gitPath: string;
  let base: string;
  let source: GitSource;

  const gitIn = (cwd: string, ...args: string[]): Promise<string> => execGit(gitPath, args, { cwd });
  const git = (...args: string[]): Promise<string> => gitIn(source.root, ...args);
  const write = (file: string, content: string): Promise<void> => fs.writeFile(path.join(source.root, file), content);
  const commit = async (file: string, content: string, message: string): Promise<void> => {
    await write(file, content);
    await git('add', '-A');
    await git('commit', '-q', '-m', message);
  };
  const subjects = async (): Promise<string[]> => (await git('log', '--format=%s')).trim().split('\n');

  suiteSetup(async () => {
    const api = await getGitApi();
    assert.ok(api);
    gitPath = api.git.path;
  });

  // A bare "remote" with one commit on main and a clone of it.
  setup(async () => {
    base = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-operations-'));
    const seed = path.join(base, 'seed');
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
    await gitIn(base, 'clone', '-q', '--bare', seed, path.join(base, 'remote.git'));
    await gitIn(base, 'clone', '-q', path.join(base, 'remote.git'), path.join(base, 'work'));
    source = { gitPath, root: path.join(base, 'work') };
    await configure();
  });

  teardown(async () => {
    await fs.rm(base, { recursive: true, force: true });
  });

  test('lists the commits a push would send', async () => {
    assert.deepStrictEqual(await outgoingCommits(source, { upstream: 'origin/main' }, 10), []);
    await commit('a.txt', 'a\nb\n', 'c2');
    await commit('a.txt', 'a\nb\nc\n', 'c3');
    const outgoing = await outgoingCommits(source, { upstream: 'origin/main' }, 10);
    assert.deepStrictEqual(
      outgoing.map((c) => [c.subject, c.author]),
      [
        ['c3', 'Test'],
        ['c2', 'Test'],
      ],
    );
    assert.match(outgoing[0]?.hash ?? '', /^[0-9a-f]{40}$/);
    assert.strictEqual((await outgoingCommits(source, { upstream: 'origin/main' }, 1)).length, 1);
    // A new branch without tracked branch: everything that is on no branch of the remote.
    await git('checkout', '-q', '-b', 'feature');
    await commit('f.txt', 'f\n', 'f1');
    const fresh = await outgoingCommits(source, { remote: 'origin' }, 10);
    assert.deepStrictEqual(
      fresh.map((c) => c.subject),
      ['f1', 'c3', 'c2'],
    );
    // Compare with Current: what one branch has and the other has not.
    const onlyInFeature = await commitsInRange(source, ['refs/heads/main..refs/heads/feature'], 10);
    assert.deepStrictEqual(
      onlyInFeature.map((c) => c.subject),
      ['f1'],
    );
    assert.deepStrictEqual(await commitsInRange(source, ['refs/heads/feature..refs/heads/main'], 10), []);
  });

  test('previews a push to the tracked branch, another branch and a new branch', async () => {
    await commit('a.txt', 'a\nb\n', 'c2');
    await commit('a.txt', 'a\nb\nc\n', 'c3');
    const tracked = await pushPreview(source, 'origin', 'main', 10);
    assert.deepStrictEqual(
      [tracked.commits.map((c) => c.subject), tracked.isNew, tracked.more],
      [['c3', 'c2'], false, false],
    );
    assert.ok((tracked.commits[0]?.time ?? 0) > 1_000_000_000);
    // More commits than the dialog lists.
    const limited = await pushPreview(source, 'origin', 'main', 1);
    assert.deepStrictEqual([limited.commits.map((c) => c.subject), limited.more], [['c3'], true]);
    // A branch the remote does not have: everything no branch of the remote contains.
    const fresh = await pushPreview(source, 'origin', 'feature/new', 10);
    assert.deepStrictEqual([fresh.commits.map((c) => c.subject), fresh.isNew], [['c3', 'c2'], true]);

    assert.strictEqual(isValidRefName('feature/new'), true);
    for (const name of ['', '-x', 'a b', 'a:b', 'a..b', 'x.lock', 'a/']) {
      assert.strictEqual(isValidRefName(name), false, name);
    }
  });

  test('lists stashes', async () => {
    assert.deepStrictEqual(await listStashes(source), []);
    await write('a.txt', 'changed\n');
    await git('stash', 'push', '-m', 'first');
    await write('a.txt', 'changed again\n');
    await git('stash', 'push', '-m', 'second');
    const stashes = await listStashes(source);
    assert.deepStrictEqual(
      stashes.map(({ index, description }) => ({ index, description })),
      [
        { index: 0, description: 'On main: second' },
        { index: 1, description: 'On main: first' },
      ],
    );
    assert.match(stashes[0]?.hash ?? '', /^[0-9a-f]{40}$/);
    assert.deepStrictEqual(await stashFiles(source, stashes[0]?.hash ?? ''), [{ path: 'a.txt', status: 'modified' }]);
    // Branch and message apart, as the stash list of the original shows them.
    const [newest] = stashes;
    assert.ok(newest);
    assert.deepStrictEqual([newest.message, newest.branch, newest.time > 0], ['second', 'main', true]);
    await clearStashes(source);
    assert.deepStrictEqual(await listStashes(source), []);
  });

  test('restores a stash on a new branch', async () => {
    await write('a.txt', 'stashed\n');
    await git('stash', 'push', '-m', 'work');
    await commit('b.txt', 'b\n', 'c2');
    await stashBranch(source, 0, 'from-stash');
    assert.strictEqual((await git('rev-parse', '--abbrev-ref', 'HEAD')).trim(), 'from-stash');
    // The branch starts at the commit of the stash, not at the later commit, and has the change.
    assert.deepStrictEqual(await subjects(), ['c1']);
    assert.strictEqual(await fs.readFile(path.join(source.root, 'a.txt'), 'utf8'), 'stashed\n');
    assert.deepStrictEqual(await listStashes(source), []);
  });

  test('stashes with keep index and include untracked', async () => {
    await write('a.txt', 'staged\n');
    await git('add', 'a.txt');
    await write('new.txt', 'untracked\n');
    await createStash(source, 'with options', ['--keep-index', '--include-untracked']);
    // The staged change stays, the untracked file is gone into the stash.
    assert.strictEqual((await git('status', '--porcelain')).trim(), 'M  a.txt');
    const [stash] = await listStashes(source);
    assert.strictEqual(stash?.description, 'On main: with options');
    await git('reset', '-q', '--hard');
    await createStash(source, '', []);
    assert.strictEqual((await listStashes(source)).length, 1);
  });

  test('manages worktrees', async () => {
    const directory = path.join(base, 'work-feature');
    await addWorktree(source, directory, { create: 'feature' });
    const worktrees = await listWorktrees(source);
    assert.deepStrictEqual(
      worktrees.map((worktree) => [path.basename(worktree.path), worktree.branch, worktree.main]),
      [
        ['work', 'main', true],
        ['work-feature', 'feature', false],
      ],
    );
    assert.match(worktrees[1]?.head ?? '', /^[0-9a-f]{40}$/);
    // A file in the way makes the removal fail until it is forced.
    await fs.writeFile(path.join(directory, 'untracked.txt'), 'x\n');
    await assert.rejects(removeWorktree(source, directory));
    await removeWorktree(source, directory, 'changes');
    assert.strictEqual((await listWorktrees(source)).length, 1);
    await git('branch', 'other');
    await addWorktree(source, directory, { existing: 'other' });
    assert.strictEqual((await listWorktrees(source))[1]?.branch, 'other');
  });

  test('detects a shallow clone and writes the patch of a commit', async () => {
    assert.strictEqual(await isShallow(source), false);
    await commit('b.txt', 'b\n', 'c2 adds b');
    const head = (await git('rev-parse', 'HEAD')).trim();
    const root = (await git('rev-list', '--max-parents=0', 'HEAD')).trim();
    const patch = path.join(base, 'commit.patch');
    await writeCommitPatch(source, patch, head);
    await git('reset', '-q', '--hard', 'HEAD~1');
    await applyPatch(source, patch);
    assert.strictEqual(await fs.readFile(path.join(source.root, 'b.txt'), 'utf8'), 'b\n');
    // The first commit has no parent to diff against.
    await writeCommitPatch(source, patch, root);
    assert.match(await fs.readFile(patch, 'utf8'), /\+\+\+ b\/a\.txt/);
  });

  test('matches protected branch patterns', () => {
    assert.strictEqual(isProtectedBranch('main', ['main', 'master']), true);
    assert.strictEqual(isProtectedBranch('maintenance', ['main']), false);
    assert.strictEqual(isProtectedBranch('release/1.2', ['release/.*']), true);
    assert.strictEqual(isProtectedBranch('feature/x', ['release/.*', 'main']), false);
    assert.strictEqual(isProtectedBranch('a.b', ['a?b']), false);
    assert.strictEqual(isProtectedBranch('anything', []), false);
  });

  test('resets HEAD soft and hard', async () => {
    await commit('a.txt', 'a\nb\n', 'c2');
    await resetHead(source, 'soft', 'HEAD~1');
    assert.deepStrictEqual(await subjects(), ['c1']);
    assert.strictEqual((await git('diff', '--cached', '--name-only')).trim(), 'a.txt');
    await resetHead(source, 'hard', 'HEAD');
    assert.strictEqual(await fs.readFile(path.join(source.root, 'a.txt'), 'utf8'), 'a\n');
    assert.strictEqual((await git('status', '--porcelain')).trim(), '');
  });

  test('resolves a conflict by taking one side', async () => {
    await git('checkout', '-q', '-b', 'feature');
    await commit('a.txt', 'theirs\n', 'f1');
    await git('checkout', '-q', 'main');
    await commit('a.txt', 'ours\n', 'c2');
    await assert.rejects(mergeRef(source, 'refs/heads/feature', []));
    assert.strictEqual(await isInProgress(source, 'merge'), true);
    await acceptSide(source, 'a.txt', 'theirs');
    assert.strictEqual(await fs.readFile(path.join(source.root, 'a.txt'), 'utf8'), 'theirs\n');
    assert.strictEqual((await git('diff', '--name-only', '--diff-filter=U')).trim(), '');
    await git('merge', '--abort');

    // A cherry-pick with a conflict is a different operation in progress.
    await assert.rejects(git('cherry-pick', 'feature'));
    assert.strictEqual(await isInProgress(source, 'cherryPick'), true);
    assert.strictEqual(await isInProgress(source, 'merge'), false);
    await acceptSide(source, 'a.txt', 'yours');
    assert.strictEqual(await fs.readFile(path.join(source.root, 'a.txt'), 'utf8'), 'ours\n');
    await git('cherry-pick', '--abort');

    // In a rebase Yours is the commit being replayed, git's "theirs".
    await git('checkout', '-q', 'feature');
    await assert.rejects(git('rebase', 'main'));
    await acceptSide(source, 'a.txt', 'yours');
    assert.strictEqual(await fs.readFile(path.join(source.root, 'a.txt'), 'utf8'), 'theirs\n');
    await git('rebase', '--abort');
    await git('checkout', '-q', 'main');
  });

  test('accepts the side that deleted a conflicted file', async () => {
    await git('checkout', '-q', '-b', 'feature');
    await git('rm', '-q', '-f', 'a.txt');
    await git('commit', '-q', '-m', 'delete');
    await git('checkout', '-q', 'main');
    await commit('a.txt', 'changed\n', 'c2');
    await assert.rejects(mergeRef(source, 'refs/heads/feature', []));
    await acceptSide(source, 'a.txt', 'theirs');
    await assert.rejects(fs.stat(path.join(source.root, 'a.txt')));
    assert.strictEqual((await git('diff', '--name-only', '--diff-filter=U')).trim(), '');
  });

  test('changes the URL of a remote', async () => {
    await setRemoteUrl(source, 'origin', 'https://example.com/repo.git');
    assert.strictEqual((await git('remote', 'get-url', 'origin')).trim(), 'https://example.com/repo.git');
  });

  test('merges with options and detects a merge in progress', async () => {
    await git('checkout', '-q', '-b', 'feature');
    await commit('f.txt', 'f\n', 'f1');
    await git('checkout', '-q', 'main');
    assert.strictEqual(await isInProgress(source, 'merge'), false);
    await mergeRef(source, 'refs/heads/feature', ['--no-ff', '--no-commit']);
    assert.strictEqual(await isInProgress(source, 'merge'), true);
    await git('merge', '--abort');
    assert.strictEqual(await isInProgress(source, 'merge'), false);
    await mergeRef(source, 'refs/heads/feature', ['--ff-only']);
    assert.deepStrictEqual(await subjects(), ['f1', 'c1']);
  });
});
