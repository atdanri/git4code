import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execGit, type GitSource } from '../git/exec';
import { getGitApi } from '../git/gitApi';
import {
  cherryPickedCommits,
  listTree,
  combineChanges,
  loadCombinedFiles,
  loadCommitDetails,
  loadCommits,
  loadContainingBranches,
  loadRefs,
  mergeRefs,
  mergeRepositoryPages,
  repositoryPaths,
  type RepositoryPage,
} from '../log/logLoader';
import { GraphLayout, LONG_EDGE_SIZE, visibleGraphRow, type GraphEdge, type GraphPass } from '../shared/logGraph';
import {
  EMPTY_FILTERS,
  fullRefName,
  isFiltered,
  parseRefName,
  type LogCommit,
  type LogFilters,
} from '../shared/logProtocol';
import { refLabels } from '../shared/refLabels';

suite('Log: several repositories', () => {
  const commit = (root: string, hash: string, authorTime: number): LogCommit => ({
    root,
    hash,
    parents: [],
    author: 'Test',
    authorEmail: 'test@example.com',
    authorTime,
    commitTime: authorTime,
    subject: hash,
    refs: [],
  });
  const page = (root: string, skip: number, times: Record<string, number>, next?: number): RepositoryPage => ({
    root,
    skip,
    commits: Object.entries(times).map(([hash, time]) => commit(root, hash, time)),
    next,
  });

  test('merges the pages of the repositories by date and keeps the order within each', () => {
    const merged = mergeRepositoryPages([
      page('a', 0, { a3: 30, a2: 20, a1: 10 }),
      // b2 is older than its child b3 claims: the order of the log of b wins over the dates.
      page('b', 0, { b3: 25, b2: 5, b1: 15 }),
    ]);
    assert.deepStrictEqual(
      merged.commits.map((c) => c.hash),
      ['a3', 'b3', 'a2', 'a1', 'b2', 'b1'],
    );
    assert.strictEqual(merged.next, undefined);
  });

  test('stops where a repository with further commits runs out of loaded ones', () => {
    const first = mergeRepositoryPages([page('a', 0, { a4: 40, a3: 30 }, 2), page('b', 0, { b3: 35, b2: 20, b1: 10 })]);
    // After a3 the next commit of a is unknown; it could be newer than b2.
    assert.deepStrictEqual(
      first.commits.map((c) => c.hash),
      ['a4', 'b3', 'a3'],
    );
    assert.deepStrictEqual(first.next, { a: 2, b: 1 });

    const second = mergeRepositoryPages([page('a', 2, { a2: 25, a1: 5 }), page('b', 1, { b2: 20, b1: 10 })]);
    assert.deepStrictEqual(
      second.commits.map((c) => c.hash),
      ['a2', 'b2', 'b1', 'a1'],
    );
    assert.strictEqual(second.next, undefined);
  });

  test('lists a commit of two working trees of one repository once', () => {
    const merged = mergeRepositoryPages([page('a', 0, { x: 20, y: 10 }), page('b', 0, { x: 20, z: 5 })]);
    assert.deepStrictEqual(
      merged.commits.map((c) => [c.hash, c.root]),
      [
        ['x', 'a'],
        ['y', 'a'],
        ['z', 'b'],
      ],
    );
  });

  test('maps the paths of a filter to each repository', () => {
    const root = path.join(os.tmpdir(), 'ws', 'a');
    const other = path.join(os.tmpdir(), 'ws', 'b');
    const file = path.join(root, 'src', 'x.ts');
    assert.deepStrictEqual(repositoryPaths(root, []), []);
    assert.deepStrictEqual(repositoryPaths(root, [file, path.join(other, 'y.ts')]), ['src/x.ts']);
    // None of the paths is in the repository: it has nothing to show.
    assert.strictEqual(repositoryPaths(other, [file]), undefined);
    // The root itself is no restriction, also not next to a path below it.
    assert.deepStrictEqual(repositoryPaths(root, [root, file]), []);
    // A folder above the repository does not select it.
    assert.strictEqual(repositoryPaths(root, [path.join(os.tmpdir(), 'ws', 'ab')]), undefined);
  });

  test('merges the refs of the repositories', () => {
    const merged = mergeRefs([
      [
        { kind: 'local', name: 'main' },
        { kind: 'tag', name: 'v1' },
      ],
      [
        { kind: 'local', name: 'main', current: true },
        { kind: 'remote', name: 'origin/main' },
        { kind: 'local', name: 'dev' },
      ],
    ]);
    assert.deepStrictEqual(merged, [
      { kind: 'local', name: 'dev' },
      { kind: 'local', name: 'main', current: true },
      { kind: 'remote', name: 'origin/main' },
      { kind: 'tag', name: 'v1' },
    ]);
  });
});

suite('Log: ref labels', () => {
  test('merges a local branch with the remote branch it tracks and orders the labels', () => {
    const labels = refLabels([
      { kind: 'tag', name: 'v1' },
      { kind: 'remote', name: 'origin/feature/x' },
      { kind: 'remote', name: 'origin/main' },
      { kind: 'local', name: 'main', current: true },
      { kind: 'remote', name: 'upstream/main' },
    ]);
    assert.deepStrictEqual(labels, [
      { text: 'origin & main', kind: 'current' },
      { text: 'origin/feature/x', kind: 'remote', short: '../feature/x' },
      { text: 'upstream/main', kind: 'remote', short: '../main' },
      { text: 'v1', kind: 'tag' },
    ]);
    // With tracking information the tracked remote is the one that is merged (GitRefManager.createTrackedGroup).
    const tracked = refLabels(
      [
        { kind: 'remote', name: 'origin/main' },
        { kind: 'local', name: 'main', current: true },
        { kind: 'remote', name: 'upstream/main' },
      ],
      (branch) => (branch === 'main' ? 'upstream/main' : undefined),
    ).map((label) => label.text);
    assert.deepStrictEqual(tracked, ['upstream & main', 'origin/main']);
    assert.deepStrictEqual(refLabels([{ kind: 'head', name: 'HEAD' }]), [{ text: 'Detached HEAD', kind: 'detached' }]);
  });

  test('sorts the labels like GitLabelComparator', () => {
    const texts = refLabels([
      { kind: 'tag', name: 'v1' },
      { kind: 'local', name: 'release' },
      { kind: 'remote', name: 'origin/master' },
      { kind: 'local', name: 'zzz', current: true },
      { kind: 'remote', name: 'origin/great_feature' },
      { kind: 'local', name: 'alpha' },
      { kind: 'tag', name: 'a0' },
      { kind: 'local', name: 'master' },
    ]).map((label) => label.text);
    assert.deepStrictEqual(texts, ['zzz', 'origin & master', 'alpha', 'release', 'origin/great_feature', 'a0', 'v1']);
  });
});

suite('Log: graph layout', () => {
  // Lanes and colors only, without the ids of the lines.
  const edges = (list: readonly GraphEdge[]): object[] => list.map(({ lane, color }) => ({ lane, color }));
  const passes = (list: readonly GraphPass[]): object[] => list.map(({ from, to, color }) => ({ from, to, color }));

  test('keeps a linear history in one lane', () => {
    const rows = new GraphLayout().append([
      { hash: 'c', parents: ['b'] },
      { hash: 'b', parents: ['a'] },
      { hash: 'a', parents: [] },
    ]);
    assert.deepStrictEqual(
      rows.map((row) => [row.lane, row.color, row.width]),
      [
        [0, 0, 1],
        [0, 0, 1],
        [0, 0, 1],
      ],
    );
    assert.deepStrictEqual(
      rows.map((row) => [row.up.length, row.down.length]),
      [
        [0, 1],
        [1, 1],
        [1, 0],
      ],
    );
  });

  test('opens a lane for a merged branch and closes it at the fork point', () => {
    // m merges f into the main line: m -> (b, f), f -> a, b -> a
    const rows = new GraphLayout().append([
      { hash: 'm', parents: ['b', 'f'] },
      { hash: 'f', parents: ['a'] },
      { hash: 'b', parents: ['a'] },
      { hash: 'a', parents: [] },
    ]);
    const [m, f, b, a] = rows;
    assert.ok(m && f && b && a);
    assert.deepStrictEqual(edges(m.down), [
      { lane: 0, color: 0 },
      { lane: 1, color: 1 },
    ]);
    // f sits in the second lane while the main line passes.
    assert.strictEqual(f.lane, 1);
    assert.deepStrictEqual(passes(f.pass), [{ from: 0, to: 0, color: 0 }]);
    assert.deepStrictEqual(edges(f.down), [{ lane: 1, color: 1 }]);
    // b leads to a, which the lane of f already leads to: its line joins that lane.
    assert.strictEqual(b.lane, 0);
    assert.deepStrictEqual(edges(b.down), [{ lane: 0, color: 0 }]);
    assert.deepStrictEqual(passes(b.pass), [{ from: 1, to: 0, color: 1 }]);
    // Only one lane is left at a.
    assert.deepStrictEqual(edges(a.up), [{ lane: 0, color: 1 }]);
    assert.strictEqual(a.width, 1);
  });

  test('continues over pages and starts new lanes for unrelated heads', () => {
    const layout = new GraphLayout();
    const [first] = layout.append([{ hash: 'x2', parents: ['x1'] }]);
    const [second, third] = layout.append([
      { hash: 'y2', parents: ['y1'] },
      { hash: 'x1', parents: [] },
    ]);
    assert.ok(first && second && third);
    assert.deepStrictEqual([second.lane, second.color], [1, 1]);
    assert.deepStrictEqual(edges(third.up), [{ lane: 0, color: 0 }]);
    assert.deepStrictEqual(passes(third.pass), [{ from: 1, to: 0, color: 1 }]);
  });
});

suite('Log: long lines of the graph', () => {
  test('hides a long line between its commits and marks its ends with arrows (PrintElementGeneratorImpl)', () => {
    // m merges x; the first parent of m is a chain of 40 commits that ends in x.
    const chain = Array.from({ length: 40 }, (_, index) => `c${index}`);
    const commits = [
      { hash: 'm', parents: ['c0', 'x'] },
      ...chain.map((hash, index) => ({ hash, parents: [chain[index + 1] ?? 'x'] })),
      { hash: 'x', parents: [] },
    ];
    const layout = new GraphLayout();
    const rows = layout.append(commits).map((row, index) => visibleGraphRow(row, index, layout.spans));
    assert.ok(commits.length - 1 > LONG_EDGE_SIZE);
    // Next to m and next to x the line is drawn, ending in an arrow.
    const [, second] = rows;
    const beforeX = rows[40];
    assert.ok(second && beforeX);
    assert.strictEqual(second.width, 2);
    assert.deepStrictEqual(
      second.pass.map((line) => line.arrow),
      ['down'],
    );
    assert.deepStrictEqual(
      beforeX.pass.map((line) => line.arrow),
      ['up'],
    );
    // In between it takes no lane.
    for (let index = 3; index < 39; index++) {
      assert.strictEqual(rows[index]?.width, 1, `row ${index}`);
      assert.deepStrictEqual(rows[index]?.pass, [], `row ${index}`);
    }
  });

  test('keeps short lines', () => {
    const layout = new GraphLayout();
    const commits = [
      { hash: 'm', parents: ['a', 'b'] },
      { hash: 'a', parents: ['b'] },
      { hash: 'b', parents: [] },
    ];
    const raw = layout.append(commits);
    const rows = raw.map((row, index) => visibleGraphRow(row, index, layout.spans));
    assert.deepStrictEqual(
      rows.map((row) => row.width),
      raw.map((row) => row.width),
    );
    assert.ok(rows.every((row) => row.pass.every((line) => line.arrow === undefined)));
  });
});

suite('Log: protocol helpers', () => {
  test('converts ref names', () => {
    assert.deepStrictEqual(parseRefName('refs/remotes/origin/feature/x'), { kind: 'remote', name: 'origin/feature/x' });
    assert.deepStrictEqual(parseRefName('HEAD'), { kind: 'head', name: 'HEAD' });
    assert.strictEqual(parseRefName('refs/stash'), undefined);
    assert.strictEqual(fullRefName({ kind: 'tag', name: 'v1' }), 'refs/tags/v1');
  });

  test('knows which filters hide parts of the history', () => {
    assert.strictEqual(isFiltered(EMPTY_FILTERS), false);
    assert.strictEqual(isFiltered({ ...EMPTY_FILTERS, branch: 'refs/heads/main' }), false);
    assert.strictEqual(isFiltered({ ...EMPTY_FILTERS, user: 'a' }), true);
    assert.strictEqual(isFiltered({ ...EMPTY_FILTERS, paths: ['src'] }), true);
  });
});

suite('Log: loader', () => {
  let source: GitSource;
  let root: string;

  const git = (...args: string[]): Promise<string> => execGit(source.gitPath, args, { cwd: root });
  const commit = async (file: string, content: string, message: string, author = 'Test'): Promise<string> => {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), content);
    await git('add', '-A');
    await git('-c', `user.name=${author}`, 'commit', '-q', '-m', message);
    return (await git('rev-parse', 'HEAD')).trim();
  };
  const subjects = async (filters: Partial<LogFilters>, skip = 0, limit = 100): Promise<string[]> =>
    (await loadCommits(source, { ...EMPTY_FILTERS, ...filters }, skip, limit)).commits.map((c) => c.subject);

  let first: string;
  let merge: string;

  suiteSetup(async () => {
    const api = await getGitApi();
    assert.ok(api);
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-log-'));
    source = { gitPath: api.git.path, root };
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'commit.gpgsign', 'false');
    await git('config', 'core.autocrlf', 'false');

    // main: c1 - c2 ------- merge - c5
    //             \- f1 (feature) -/
    first = await commit('a.txt', 'a\n', 'c1 first');
    await commit('src/b.txt', 'b\n', 'c2 adds b', 'Other Author');
    await git('checkout', '-q', '-b', 'feature');
    await commit('src/f.txt', 'f\n', 'f1 Feature work');
    await git('checkout', '-q', 'main');
    await git('merge', '-q', '--no-ff', '-m', 'merge feature', 'feature');
    merge = (await git('rev-parse', 'HEAD')).trim();
    await git('mv', 'a.txt', 'renamed.txt');
    await fs.rm(path.join(root, 'src/b.txt'));
    await commit('src/new.txt', 'n\n', 'c5 rename, delete, add\n\nBody line');
    await git('tag', 'v1', first);
    await git('update-ref', 'refs/remotes/origin/main', merge);
  });

  suiteTeardown(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  test('loads commits with parents and refs', async () => {
    const { commits, next } = await loadCommits(source, EMPTY_FILTERS, 0, 100);
    assert.strictEqual(next, undefined);
    assert.strictEqual(commits.length, 5);
    const [head, merged] = commits;
    assert.ok(head && merged);
    assert.strictEqual(head.subject, 'c5 rename, delete, add');
    assert.deepStrictEqual(head.refs, [{ kind: 'local', name: 'main', current: true }]);
    assert.deepStrictEqual(head.parents, [merge]);
    assert.strictEqual(merged.parents.length, 2);
    assert.deepStrictEqual(merged.refs, [{ kind: 'remote', name: 'origin/main' }]);
    const last = commits[4];
    assert.ok(last);
    assert.deepStrictEqual([last.hash, last.parents, last.refs], [first, [], [{ kind: 'tag', name: 'v1' }]]);
    assert.strictEqual(commits.find((c) => c.subject === 'c2 adds b')?.author, 'Other Author');
    assert.ok(head.authorTime > 1_000_000_000);
  });

  test('returns nothing for a branch filter on a branch the repository does not have', async () => {
    assert.deepStrictEqual(await loadCommits(source, { ...EMPTY_FILTERS, branch: 'refs/heads/missing' }, 0, 10), {
      commits: [],
    });
  });

  test('stops loading when the signal aborts', async () => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(loadCommits(source, EMPTY_FILTERS, 0, 10, controller.signal));
    await assert.rejects(loadContainingBranches(source, first, controller.signal));
  });

  test('loads the log in pages', async () => {
    const page1 = await loadCommits(source, EMPTY_FILTERS, 0, 2);
    assert.strictEqual(page1.commits.length, 2);
    assert.strictEqual(page1.next, 2);
    const page2 = await loadCommits(source, EMPTY_FILTERS, 2, 2);
    assert.strictEqual(page2.next, 4);
    const page3 = await loadCommits(source, EMPTY_FILTERS, 4, 2);
    assert.strictEqual(page3.commits.length, 1);
    assert.strictEqual(page3.next, undefined);
    const hashes = [...page1.commits, ...page2.commits, ...page3.commits].map((c) => c.hash);
    assert.strictEqual(new Set(hashes).size, 5);
  });

  test('filters by text, hash, user, branch, date and paths', async () => {
    assert.deepStrictEqual(await subjects({ text: 'feature work' }), ['f1 Feature work']);
    assert.deepStrictEqual(await subjects({ text: 'feature work', matchCase: true }), []);
    assert.deepStrictEqual(await subjects({ text: '^c[12] ', regex: true }), ['c2 adds b', 'c1 first']);
    // Without regex the same text is searched literally.
    assert.deepStrictEqual(await subjects({ text: '^c[12] ' }), []);
    assert.deepStrictEqual(await subjects({ text: first.slice(0, 8) }), ['c1 first']);
    assert.deepStrictEqual(await subjects({ user: 'Other Author' }), ['c2 adds b']);
    assert.deepStrictEqual(await subjects({ user: 'Other Author', text: 'c.', regex: true }), ['c2 adds b']);
    assert.deepStrictEqual(await subjects({ branch: 'refs/heads/feature' }), [
      'f1 Feature work',
      'c2 adds b',
      'c1 first',
    ]);
    assert.deepStrictEqual(await subjects({ branch: 'refs/tags/v1' }), ['c1 first']);
    assert.deepStrictEqual(await subjects({ paths: ['src/f.txt'] }), ['f1 Feature work']);
    assert.strictEqual((await subjects({ paths: ['src'] })).includes('c1 first'), false);
    assert.strictEqual((await subjects({ since: Date.now() - 3_600_000 })).length, 5);
    assert.deepStrictEqual(await subjects({ until: Date.now() - 3_600_000 }), []);
  });

  test('sorts by date or keeps the commits of a merged branch together', async () => {
    // A commit on main that is older than f1 by its date but not part of the merged branch.
    const byDate = await subjects({});
    const topo = await subjects({ topoOrder: true });
    assert.deepStrictEqual([...byDate].sort(), [...topo].sort());
    assert.strictEqual(topo[0], 'c5 rename, delete, add');
    assert.strictEqual(topo.indexOf('f1 Feature work'), topo.indexOf('merge feature') + 1);
  });

  test('follows the renames of a file', async () => {
    // a.txt was renamed to renamed.txt in c5.
    assert.deepStrictEqual(await subjects({ branch: 'HEAD', paths: ['renamed.txt'] }), ['c5 rename, delete, add']);
    assert.deepStrictEqual(await subjects({ branch: 'HEAD', paths: ['renamed.txt'], follow: true }), [
      'c5 rename, delete, add',
      'c1 first',
    ]);
  });

  test('lists branches and tags', async () => {
    const { refs, signature } = await loadRefs(source);
    assert.deepStrictEqual(refs, [
      { kind: 'local', name: 'feature' },
      { kind: 'local', name: 'main', current: true },
      { kind: 'remote', name: 'origin/main' },
      { kind: 'tag', name: 'v1' },
    ]);
    await git('branch', 'other', first);
    assert.notStrictEqual((await loadRefs(source)).signature, signature);
    await git('branch', '-D', 'other');
  });

  test('loads the details of a commit', async () => {
    const head = (await git('rev-parse', 'HEAD')).trim();
    const details = await loadCommitDetails(source, head);
    assert.strictEqual(details.message, 'c5 rename, delete, add\n\nBody line');
    assert.deepStrictEqual(
      [details.author, details.authorEmail, details.committer],
      ['Test', 'test@example.com', 'Test'],
    );
    assert.deepStrictEqual(
      details.files.map((file) => [file.path, file.status, file.originalPath]),
      [
        ['renamed.txt', 'renamed', 'a.txt'],
        ['src/b.txt', 'deleted', undefined],
        ['src/new.txt', 'added', undefined],
      ],
    );
    // A merge shows its changes against the first parent, the root commit all its files.
    assert.deepStrictEqual((await loadCommitDetails(source, merge)).files, [{ path: 'src/f.txt', status: 'added' }]);
    assert.deepStrictEqual((await loadCommitDetails(source, first)).files, [{ path: 'a.txt', status: 'added' }]);
  });

  test('lists the files of the repository at a revision', async () => {
    // As of the merge commit: a.txt and the folder src with b.txt and f.txt.
    assert.deepStrictEqual(await listTree(source, merge, ''), [
      { name: 'src', path: 'src', directory: true },
      { name: 'a.txt', path: 'a.txt', directory: false },
    ]);
    assert.deepStrictEqual(
      (await listTree(source, merge, 'src')).map((entry) => entry.path),
      ['src/b.txt', 'src/f.txt'],
    );
    assert.deepStrictEqual(
      (await listTree(source, first, '')).map((entry) => entry.name),
      ['a.txt'],
    );
  });

  test('finds the commits of a branch that are already cherry-picked', async () => {
    await git('checkout', '-q', '-b', 'picks', first);
    await commit('p1.txt', 'p1\n', 'p1 picked');
    const picked = (await git('rev-parse', 'HEAD')).trim();
    await commit('p2.txt', 'p2\n', 'p2 not picked');
    await git('checkout', '-q', 'main');
    await git('cherry-pick', picked);
    assert.deepStrictEqual(await cherryPickedCommits(source, 'refs/heads/picks'), [picked]);
    // Leave the repository as the other tests expect it.
    await git('reset', '-q', '--hard', 'HEAD~1');
    await git('branch', '-q', '-D', 'picks');
  });

  test('combines the files of several commits', async () => {
    const hashes = (await git('log', '--format=%H', '--first-parent')).trim().split('\n');
    // All commits of main, newest first: c5 renames a.txt, deletes src/b.txt and adds src/new.txt.
    assert.deepStrictEqual(
      (await loadCombinedFiles(source, hashes)).map((file) => [file.path, file.status]),
      [
        ['renamed.txt', 'added'],
        ['src/f.txt', 'added'],
        ['src/new.txt', 'added'],
      ],
    );
    // Only the two newest: the rename and the deletion stay visible.
    assert.deepStrictEqual(
      (await loadCombinedFiles(source, hashes.slice(0, 2))).map((file) => [file.path, file.status, file.originalPath]),
      [
        ['renamed.txt', 'renamed', 'a.txt'],
        ['src/b.txt', 'deleted', undefined],
        ['src/f.txt', 'added', undefined],
        ['src/new.txt', 'added', undefined],
      ],
    );
  });

  test('sums up two changes of a file', () => {
    const renamed = { path: 'b.txt', originalPath: 'a.txt', status: 'renamed' } as const;
    assert.deepStrictEqual(combineChanges(renamed, { path: 'b.txt', status: 'modified' }), renamed);
    assert.deepStrictEqual(combineChanges(renamed, { path: 'b.txt', status: 'deleted' }), {
      path: 'a.txt',
      status: 'deleted',
    });
    assert.deepStrictEqual(combineChanges(renamed, { path: 'a.txt', originalPath: 'b.txt', status: 'renamed' }), {
      path: 'a.txt',
      status: 'modified',
    });
    assert.deepStrictEqual(combineChanges({ path: 'a.txt', status: 'deleted' }, { path: 'a.txt', status: 'added' }), {
      path: 'a.txt',
      status: 'modified',
    });
    assert.strictEqual(
      combineChanges({ path: 'a.txt', status: 'added' }, { path: 'a.txt', status: 'deleted' }),
      undefined,
    );
  });

  test('finds the branches that contain a commit', async () => {
    assert.deepStrictEqual(await loadContainingBranches(source, first), ['feature', 'main', 'origin/main']);
    assert.deepStrictEqual(await loadContainingBranches(source, merge), ['main', 'origin/main']);
  });

  test('returns nothing for a repository without commits', async () => {
    const empty = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-log-empty-'));
    try {
      await execGit(source.gitPath, ['init', '-q'], { cwd: empty });
      const emptySource = { gitPath: source.gitPath, root: empty };
      assert.deepStrictEqual(await loadCommits(emptySource, EMPTY_FILTERS, 0, 10), { commits: [] });
      assert.deepStrictEqual((await loadRefs(emptySource)).refs, []);
    } finally {
      await fs.rm(empty, { recursive: true, force: true });
    }
  });
});
