import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { mergeChanges, resolveChanges } from '../commit/commitModel';
import { commitFiles, rollbackFiles } from '../commit/commitOperations';
import { execGit } from '../git/exec';
import { getGitApi } from '../git/gitApi';
import { changeId, type ChangeItem, type ChangeKind } from '../shared/commitProtocol';
import { Strings } from '../strings';

const item = (repo: string, filePath: string, kind: ChangeKind, originalPath?: string): ChangeItem => ({
  id: changeId(repo, filePath),
  repo,
  path: filePath,
  originalPath,
  kind,
});

suite('Commit fixes: model', () => {
  test('lists an index deletion and the untracked file of the same path as two items', () => {
    // `git rm --cached a.txt`: deleted in the index, the file stays on disk as an unversioned file.
    const { changes, unversioned } = mergeChanges('/r', [
      { path: 'a.txt', status: 2 }, // INDEX_DELETED
      { path: 'a.txt', status: 7 }, // UNTRACKED
      { path: 'b.txt', status: 7 },
    ]);
    assert.deepStrictEqual(
      changes.map((c) => [c.path, c.kind]),
      [['a.txt', 'deleted']],
    );
    assert.deepStrictEqual(
      unversioned.map((c) => [c.path, c.kind]),
      [
        ['a.txt', 'unversioned'],
        ['b.txt', 'unversioned'],
      ],
    );
    const ids = new Set([...changes, ...unversioned].map((c) => c.id));
    assert.strictEqual(ids.size, 3, 'every item needs its own id');
    // A file that is only unversioned keeps its usual id.
    assert.strictEqual(unversioned[1]?.id, changeId('/r', 'b.txt'));
  });

  test('reports ids that no longer resolve', () => {
    const a = item('/r', 'a.txt', 'modified');
    const known = new Map([[a.id, a]]);
    assert.deepStrictEqual(resolveChanges(known, [a.id, changeId('/r', 'gone.txt')]), { items: [a], missing: 1 });
    assert.deepStrictEqual(resolveChanges(known, [a.id]), { items: [a], missing: 0 });
  });
});

suite('Commit fixes: operations', () => {
  let gitPath: string;
  let root: string;

  const git = (...args: string[]): Promise<string> => execGit(gitPath, args, { cwd: root });
  const write = async (file: string, content: string): Promise<void> => {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), content);
  };
  const read = (file: string): Promise<string> => fs.readFile(path.join(root, file), 'utf8');
  const status = async (): Promise<string[]> =>
    (await git('status', '--porcelain', '--no-renames'))
      .split('\n')
      .filter((line) => line !== '')
      .sort();
  const committed = async (range = 'HEAD^1'): Promise<string[]> =>
    (await git('diff', '--name-status', '--no-renames', range, 'HEAD')).trim().split('\n').filter(Boolean).sort();
  const commit = (items: ChangeItem[], message: string, amend = false): Promise<void> =>
    commitFiles({ gitPath, root, items, message, amend });
  const exists = async (ref: string): Promise<boolean> =>
    git('rev-parse', '-q', '--verify', ref).then(
      () => true,
      () => false,
    );

  /** A branch `other` that changes a.txt (conflicting with main) and adds theirs.txt. */
  const conflictingBranch = async (): Promise<void> => {
    await git('checkout', '-q', '-b', 'other');
    await write('a.txt', 'other\n');
    await write('theirs.txt', 't\n');
    await git('add', '-A');
    await git('commit', '-q', '-m', 'other');
    await git('checkout', '-q', 'main');
    await write('a.txt', 'main\n');
    await git('commit', '-q', '-am', 'main');
  };

  suiteSetup(async () => {
    const api = await getGitApi();
    assert.ok(api);
    gitPath = api.git.path;
  });

  setup(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-commitfix-'));
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'commit.gpgsign', 'false');
    await git('config', 'core.autocrlf', 'false');
    await write('a.txt', 'a\n');
    await write('b.txt', 'b\n');
    await write('dir/c.txt', 'c\n');
    await git('add', '-A');
    await git('commit', '-q', '-m', 'initial');
  });

  teardown(async () => {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  test('C1: commits a selection during a cherry-pick and keeps the rest as it was', async () => {
    await conflictingBranch();
    await git('cherry-pick', 'other').catch(() => undefined); // conflict in a.txt
    assert.ok(await exists('CHERRY_PICK_HEAD'));
    await write('a.txt', 'resolved\n');
    await git('add', 'a.txt');
    await write('b.txt', 'b2\n'); // unstaged, not selected
    await write('dir/c.txt', 'c2\n');
    await git('add', 'dir/c.txt'); // staged, not selected

    await commit([item(root, 'a.txt', 'modified'), item(root, 'theirs.txt', 'added')], 'picked');

    assert.deepStrictEqual(await committed(), ['A\ttheirs.txt', 'M\ta.txt']);
    assert.strictEqual(await exists('CHERRY_PICK_HEAD'), false);
    assert.deepStrictEqual(await status(), [' M b.txt', 'M  dir/c.txt']);
  });

  test('C1: commits a selection during a revert', async () => {
    await write('a.txt', 'a2\n');
    await write('b.txt', 'b2\n');
    await git('commit', '-q', '-am', 'change');
    await write('a.txt', 'a3\n');
    await git('commit', '-q', '-am', 'conflicting');
    await git('revert', '--no-edit', 'HEAD~1').catch(() => undefined); // conflict in a.txt
    assert.ok(await exists('REVERT_HEAD'));
    await write('a.txt', 'a\n');
    await git('add', 'a.txt');

    await commit([item(root, 'a.txt', 'modified')], 'revert a only');

    assert.deepStrictEqual(await committed(), ['M\ta.txt']);
    assert.strictEqual(await exists('REVERT_HEAD'), false);
    // The reverted b.txt was staged by git but not selected: it stays staged.
    assert.deepStrictEqual(await status(), ['M  b.txt']);
  });

  test('C1: refuses to commit while unmerged paths remain', async () => {
    await conflictingBranch();
    await git('merge', 'other').catch(() => undefined);
    await assert.rejects(commit([item(root, 'theirs.txt', 'added')], 'x'), (error: Error) => {
      assert.strictEqual(error.message, Strings.commitWithUnmergedPaths);
      return true;
    });
    assert.ok(await exists('MERGE_HEAD'));
    assert.deepStrictEqual(await status(), ['A  theirs.txt', 'UU a.txt']);
  });

  test('C2: a merge commit contains only the selected files, staged unselected files stay staged', async () => {
    await conflictingBranch();
    await git('merge', 'other').catch(() => undefined);
    await write('a.txt', 'resolved\n');
    await git('add', 'a.txt');
    await write('b.txt', 'b2\n');
    await git('add', 'b.txt'); // staged by the user, not selected

    await commit([item(root, 'a.txt', 'modified')], 'merge');

    assert.strictEqual((await git('rev-list', '--parents', '-n', '1', 'HEAD')).trim().split(' ').length, 3);
    assert.deepStrictEqual(await committed(), ['M\ta.txt']);
    assert.strictEqual(await exists('MERGE_HEAD'), false);
    // theirs.txt was staged by the merge and not selected: it is not committed and stays staged.
    assert.deepStrictEqual(await status(), ['A  theirs.txt', 'M  b.txt']);
  });

  test('C1: commits renames, deletions and new files and keeps unselected staged changes exactly', async () => {
    // Selected: a rename, a deletion, a new file.
    await git('mv', 'a.txt', 'moved.txt');
    await fs.rm(path.join(root, 'b.txt'));
    await write('new.txt', 'n\n');
    // Not selected: a staged rename, a staged new file deleted on disk (AD), a partly staged file.
    await git('mv', 'dir/c.txt', 'dir/d.txt');
    await write('ad.txt', 'x\n');
    await git('add', 'ad.txt');
    await fs.rm(path.join(root, 'ad.txt'));
    const before = await status();

    await commit(
      [
        item(root, 'moved.txt', 'renamed', 'a.txt'),
        item(root, 'b.txt', 'deleted'),
        item(root, 'new.txt', 'unversioned'),
      ],
      'mixed',
    );

    assert.deepStrictEqual(await committed(), ['A\tmoved.txt', 'A\tnew.txt', 'D\ta.txt', 'D\tb.txt']);
    assert.deepStrictEqual(
      before.filter((line) => /dir\/|ad\.txt/.test(line)),
      ['A  dir/d.txt', 'AD ad.txt', 'D  dir/c.txt'],
    );
    assert.deepStrictEqual(await status(), ['A  dir/d.txt', 'AD ad.txt', 'D  dir/c.txt']);
  });

  test('C1: a failing commit leaves the index untouched', async () => {
    await write('a.txt', 'a2\n');
    await write('new.txt', 'n\n');
    await git('add', 'a.txt');
    await fs.mkdir(path.join(root, '.git', 'hooks'), { recursive: true });
    await fs.writeFile(path.join(root, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    await assert.rejects(commit([item(root, 'new.txt', 'unversioned'), item(root, 'b.txt', 'deleted')], 'x'));
    assert.deepStrictEqual(await status(), ['?? new.txt', 'M  a.txt']);
  });

  test('C3: commits an index deletion whose file is still on disk', async () => {
    await git('rm', '--cached', '-q', 'a.txt');
    await commit([item(root, 'a.txt', 'deleted')], 'untrack a');
    assert.deepStrictEqual(await committed(), ['D\ta.txt']);
    assert.deepStrictEqual(await status(), ['?? a.txt']);
    assert.strictEqual(await read('a.txt'), 'a\n');
  });

  test('C4: rolls back conflicts with and without a HEAD revision and keeps going', async () => {
    await git('checkout', '-q', '-b', 'other');
    await write('a.txt', 'other\n');
    await write('b.txt', 'other\n');
    await git('commit', '-q', '-am', 'other');
    await git('checkout', '-q', 'main');
    await write('a.txt', 'main\n');
    await git('rm', '-q', 'b.txt');
    await git('commit', '-q', '-am', 'main');
    await git('merge', 'other').catch(() => undefined);
    // a.txt is in HEAD, b.txt was deleted by us and is not.
    assert.deepStrictEqual(await status(), ['DU b.txt', 'UU a.txt']);
    await write('dir/c.txt', 'c2\n');

    await rollbackFiles(gitPath, root, [
      item(root, 'b.txt', 'conflict'),
      item(root, 'a.txt', 'conflict'),
      item(root, 'dir/c.txt', 'modified'),
    ]);

    assert.strictEqual((await git('ls-files', '-u')).trim(), '');
    assert.strictEqual(await read('a.txt'), 'main\n');
    assert.strictEqual(await read('dir/c.txt'), 'c\n');
    // b.txt leaves the index and stays on disk as an unversioned file.
    assert.deepStrictEqual(await status(), ['?? b.txt']);
  });

  test('C4: rolls back both-added and both-modified conflicts that exist in HEAD', async () => {
    await conflictingBranch();
    await git('checkout', '-q', '-b', 'side', 'HEAD~1');
    await write('theirs.txt', 'side\n');
    await git('add', 'theirs.txt');
    await write('a.txt', 'side\n');
    await git('commit', '-q', '-am', 'side');
    await git('merge', 'other').catch(() => undefined);
    assert.deepStrictEqual(await status(), ['AA theirs.txt', 'UU a.txt']);
    await rollbackFiles(gitPath, root, [item(root, 'a.txt', 'conflict'), item(root, 'theirs.txt', 'conflict')]);
    assert.deepStrictEqual(await status(), []);
    assert.strictEqual(await read('a.txt'), 'side\n');
  });

  test('C6: writes the commit message as UTF-8 whatever i18n.commitEncoding says', async () => {
    await git('config', 'i18n.commitEncoding', 'ISO-8859-1');
    await write('a.txt', 'ä\n');
    await commit([item(root, 'a.txt', 'modified')], 'Änderung äöü');
    // The commit object holds UTF-8 and says so (no encoding header).
    const object = await git('cat-file', 'commit', 'HEAD');
    assert.match(object, /^Änderung äöü$/m);
    assert.doesNotMatch(object, /^encoding /m);
  });

  test('makes the first commit of a repository without HEAD and without an index', async () => {
    await fs.rm(path.join(root, '.git'), { recursive: true, force: true });
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'commit.gpgsign', 'false');
    await commit([item(root, 'a.txt', 'unversioned')], 'first');
    assert.strictEqual((await git('ls-tree', '--name-only', 'HEAD')).trim(), 'a.txt');

    // A second repository state with something staged that is not selected.
    await git('update-ref', '-d', 'HEAD');
    await git('rm', '--cached', '-q', '-r', '.');
    await git('add', 'b.txt');
    await commit([item(root, 'a.txt', 'unversioned')], 'first again');
    assert.strictEqual((await git('ls-tree', '--name-only', 'HEAD')).trim(), 'a.txt');
    assert.ok((await status()).includes('A  b.txt'));
  });

  test('a message-only amend keeps the index', async () => {
    await write('a.txt', 'a2\n');
    await git('add', 'a.txt');
    await commit([], 'reworded', true);
    assert.strictEqual((await git('log', '--format=%s')).trim(), 'reworded');
    assert.deepStrictEqual(await status(), ['M  a.txt']);
  });
});
