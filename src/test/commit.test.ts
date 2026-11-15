import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { changesBelow, mergeChanges } from '../commit/commitModel';
import { commitFiles, rollbackFiles } from '../commit/commitOperations';
import { addRecentMessage, ignorePaths, ignorePattern } from '../commit/ignore';
import { execGit } from '../git/exec';
import { getGitApi } from '../git/gitApi';
import { buildTree, leaves } from '../shared/changeTree';
import { changeId, type ChangeItem, type ChangeKind } from '../shared/commitProtocol';

const item = (repo: string, filePath: string, kind: ChangeKind, originalPath?: string): ChangeItem => ({
  id: changeId(repo, filePath),
  repo,
  path: filePath,
  originalPath,
  kind,
});

suite('Commit model', () => {
  test('merges staged and unstaged entries of one file', () => {
    const { changes, unversioned } = mergeChanges('/r', [
      { path: 'a.txt', status: 1 }, // INDEX_ADDED
      { path: 'a.txt', status: 5 }, // MODIFIED
      { path: 'b.txt', status: 0 }, // INDEX_MODIFIED
      { path: 'b.txt', status: 6 }, // DELETED
      { path: 'new/c.txt', originalPath: 'c.txt', status: 3 }, // INDEX_RENAMED
      { path: 'new/c.txt', status: 5 }, // MODIFIED
      { path: 'd.txt', status: 18 }, // BOTH_MODIFIED
      { path: 'e.txt', status: 7 }, // UNTRACKED
      { path: 'f.txt', status: 8 }, // IGNORED
    ]);
    assert.deepStrictEqual(
      changes.map((c) => [c.path, c.kind, c.originalPath]),
      [
        ['a.txt', 'added', undefined],
        ['b.txt', 'deleted', undefined],
        ['new/c.txt', 'renamed', 'c.txt'],
        ['d.txt', 'conflict', undefined],
      ],
    );
    assert.deepStrictEqual(
      unversioned.map((c) => c.path),
      ['e.txt'],
    );
  });

  test('builds a directory tree and merges single-child directories', () => {
    const items = ['src/a/b/x.ts', 'src/a/b/y.ts', 'src/z.ts', 'README.md'].map((p) => item('/r', p, 'modified'));
    const tree = buildTree(items, { groupByDirectory: true, keyPrefix: 'c' });
    assert.deepStrictEqual(
      tree.map((n) => n.label),
      ['src', 'README.md'],
    );
    const src = tree[0];
    assert.ok(src);
    assert.deepStrictEqual(
      src.children.map((n) => n.label),
      ['a/b', 'z.ts'],
    );
    assert.deepStrictEqual(
      leaves(src).map((i) => i.path),
      ['src/a/b/x.ts', 'src/a/b/y.ts', 'src/z.ts'],
    );
  });

  test('finds the changes below files and folders', () => {
    const repoA = path.join(os.tmpdir(), 'ws', 'a');
    const repoB = path.join(os.tmpdir(), 'ws', 'b');
    const items = [
      item(repoA, 'src/x.ts', 'modified'),
      item(repoA, 'src/sub/y.ts', 'deleted'),
      item(repoA, 'srcfoo/z.ts', 'modified'),
      item(repoA, 'README.md', 'modified'),
      item(repoB, 'src/x.ts', 'added'),
    ];
    const paths = (targets: string[]): string[] =>
      changesBelow(items, targets).map((change) => `${path.basename(change.repo)}:${change.path}`);

    // A folder covers everything below it, but not a sibling whose name starts the same.
    assert.deepStrictEqual(paths([path.join(repoA, 'src')]), ['a:src/x.ts', 'a:src/sub/y.ts']);
    // Several selected files and folders, across repositories.
    assert.deepStrictEqual(
      paths([path.join(repoA, 'README.md'), path.join(repoA, 'src', 'sub'), path.join(repoB, 'src')]),
      ['a:src/sub/y.ts', 'a:README.md', 'b:src/x.ts'],
    );
    // The repository root and a base folder above both repositories.
    assert.strictEqual(paths([repoA]).length, 4);
    assert.strictEqual(paths([path.join(os.tmpdir(), 'ws')]).length, 5);
    assert.deepStrictEqual(paths([path.join(repoA, 'other')]), []);
  });

  test('builds a flat list with the directory as description', () => {
    const items = ['src/b.ts', 'a.ts'].map((p) => item('/r', p, 'modified'));
    const tree = buildTree(items, { groupByDirectory: false, keyPrefix: 'c' });
    assert.deepStrictEqual(
      tree.map((n) => [n.label, n.description]),
      [
        ['a.ts', undefined],
        ['b.ts', 'src'],
      ],
    );
  });
});

suite('Commit operations', () => {
  let gitPath: string;
  let root: string;

  const git = (...args: string[]): Promise<string> => execGit(gitPath, args, { cwd: root });
  const write = async (file: string, content: string): Promise<void> => {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), content);
  };
  const status = async (): Promise<string[]> =>
    (await git('status', '--porcelain')).split('\n').filter((line) => line !== '');
  const commit = (items: ChangeItem[], message: string, amend = false): Promise<void> =>
    commitFiles({ gitPath, root, items, message, amend });

  suiteSetup(async () => {
    const api = await getGitApi();
    assert.ok(api);
    gitPath = api.git.path;
  });

  setup(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-test-'));
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'commit.gpgsign', 'false');
    await git('config', 'core.autocrlf', 'false'); // file contents must not depend on the machine's setting
    await write('a.txt', 'a\n');
    await write('b.txt', 'b\n');
    await write('dir/c.txt', 'c\n');
    await git('add', '-A');
    await git('commit', '-q', '-m', 'initial');
  });

  teardown(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  test('commits only the selected files, including unversioned and deleted ones', async () => {
    await write('a.txt', 'a2\n');
    await write('b.txt', 'b2\n');
    await git('add', 'b.txt'); // staged, but not selected
    await fs.rm(path.join(root, 'dir/c.txt'));
    await write('new [1].txt', 'n\n'); // glob characters must be taken literally
    await write('other.txt', 'o\n');

    await commit(
      [item(root, 'a.txt', 'modified'), item(root, 'dir/c.txt', 'deleted'), item(root, 'new [1].txt', 'unversioned')],
      '#42 second\n\nbody',
    );

    assert.strictEqual(await git('log', '-1', '--format=%B'), '#42 second\n\nbody\n\n');
    assert.deepStrictEqual((await git('show', '--name-status', '--format=', 'HEAD')).trim().split('\n').sort(), [
      'A\tnew [1].txt',
      'D\tdir/c.txt',
      'M\ta.txt',
    ]);
    assert.deepStrictEqual(await status(), ['M  b.txt', '?? other.txt']);
  });

  test('commits a rename', async () => {
    await git('mv', 'a.txt', 'renamed.txt');
    await commit([item(root, 'renamed.txt', 'renamed', 'a.txt')], 'rename');
    assert.strictEqual(
      (await git('show', '--name-status', '-M', '--format=', 'HEAD')).trim(),
      'R100\ta.txt\trenamed.txt',
    );
    assert.deepStrictEqual(await status(), []);
  });

  test('amends the message without files and keeps other changes out', async () => {
    await write('a.txt', 'a2\n');
    await git('add', 'a.txt');
    await commit([], 'reworded', true);
    assert.strictEqual((await git('log', '--format=%s')).trim(), 'reworded');
    assert.deepStrictEqual(await status(), ['M  a.txt']);
  });

  test('amends with a selected file', async () => {
    await write('a.txt', 'a2\n');
    await commit([item(root, 'a.txt', 'modified')], 'initial, amended', true);
    assert.strictEqual((await git('log', '--format=%s')).trim(), 'initial, amended');
    assert.deepStrictEqual(await status(), []);
  });

  test('rolls back modified, deleted, added and renamed files', async () => {
    await write('a.txt', 'a2\n');
    await fs.rm(path.join(root, 'b.txt'));
    await write('added.txt', 'x\n');
    await git('add', 'added.txt');
    await git('mv', 'dir/c.txt', 'dir/moved.txt');
    await write('untouched.txt', 'u\n');

    await rollbackFiles(gitPath, root, [
      item(root, 'a.txt', 'modified'),
      item(root, 'b.txt', 'deleted'),
      item(root, 'added.txt', 'added'),
      item(root, 'dir/moved.txt', 'renamed', 'dir/c.txt'),
    ]);

    assert.deepStrictEqual(await status(), ['?? added.txt', '?? untouched.txt']);
    assert.strictEqual(await fs.readFile(path.join(root, 'a.txt'), 'utf8'), 'a\n');
    assert.strictEqual(await fs.readFile(path.join(root, 'dir/c.txt'), 'utf8'), 'c\n');
  });

  test('rolls back everything below a folder and several selected files, and nothing else', async () => {
    await write('dir/sub/d.txt', 'd\n');
    await git('add', '-A');
    await git('commit', '-q', '-m', 'second');
    const change = async (): Promise<ChangeItem[]> => {
      await write('a.txt', 'a2\n');
      await write('b.txt', 'b2\n');
      await write('dir/c.txt', 'c2\n');
      await fs.rm(path.join(root, 'dir/sub/d.txt'), { force: true });
      return [
        item(root, 'a.txt', 'modified'),
        item(root, 'b.txt', 'modified'),
        item(root, 'dir/c.txt', 'modified'),
        item(root, 'dir/sub/d.txt', 'deleted'),
      ];
    };

    // The folder: both changes below it, in the folder and in its subfolder.
    await rollbackFiles(gitPath, root, changesBelow(await change(), [path.join(root, 'dir')]));
    assert.deepStrictEqual(await status(), [' M a.txt', ' M b.txt']);
    assert.strictEqual(await fs.readFile(path.join(root, 'dir/sub/d.txt'), 'utf8'), 'd\n');

    // Two selected files out of four changes.
    const selection = [path.join(root, 'a.txt'), path.join(root, 'dir', 'c.txt')];
    await rollbackFiles(gitPath, root, changesBelow(await change(), selection));
    assert.deepStrictEqual(await status(), [' M b.txt', ' D dir/sub/d.txt']);

    // The repository root: everything.
    await rollbackFiles(gitPath, root, changesBelow(await change(), [root]));
    assert.deepStrictEqual(await status(), []);
  });
});

suite('Commit view: ignore and message history', () => {
  test('keeps the recent commit messages, newest first and without duplicates', () => {
    let recent: string[] = [];
    for (const message of ['a', 'b\n\nbody', 'a ', '', 'c']) {
      recent = addRecentMessage(recent, message, 3);
    }
    assert.deepStrictEqual(recent, ['c', 'a', 'b\n\nbody']);
    assert.deepStrictEqual(addRecentMessage(recent, 'd', 3), ['d', 'c', 'a']);
  });

  test('writes ignore rules to .gitignore and .git/info/exclude', async () => {
    const api = await getGitApi();
    assert.ok(api);
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-ignore-'));
    try {
      const git = (...args: string[]): Promise<string> => execGit(api.git.path, args, { cwd: root });
      await git('init', '-q', '-b', 'main');
      await fs.mkdir(path.join(root, 'out'));
      for (const file of ['out/a.log', 'weird [1].txt', 'local.txt', 'keep.txt']) {
        await fs.writeFile(path.join(root, file), 'x\n');
      }
      await fs.writeFile(path.join(root, '.gitignore'), '*.tmp');

      assert.strictEqual(ignorePattern('weird [1].txt'), '/weird \\[1\\].txt');
      await ignorePaths(api.git.path, root, 'gitignore', ['out/a.log', 'weird [1].txt']);
      await ignorePaths(api.git.path, root, 'gitignore', ['out/a.log']);
      assert.strictEqual(
        await fs.readFile(path.join(root, '.gitignore'), 'utf8'),
        '*.tmp\n/out/a.log\n/weird \\[1\\].txt\n',
      );
      const exclude = await ignorePaths(api.git.path, root, 'exclude', ['local.txt']);
      assert.strictEqual(path.relative(root, exclude).split(path.sep).join('/'), '.git/info/exclude');

      const untracked = (await git('status', '--porcelain', '--untracked-files=all'))
        .split('\n')
        .filter(Boolean)
        .sort();
      assert.deepStrictEqual(untracked, ['?? .gitignore', '?? keep.txt']);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
