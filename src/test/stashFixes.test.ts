import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execGit, type GitSource } from '../git/exec';
import { getGitApi } from '../git/gitApi';
import {
  applyStash,
  dropStash,
  listStashes,
  resolveStashRef,
  StashIndexConflictError,
  StashNotFoundError,
  stashBranch,
} from '../stash/stashOperations';

suite('Stash operations', () => {
  let base: string;
  let source: GitSource;
  let gitPath: string;

  const git = (...args: string[]): Promise<string> => execGit(gitPath, args, { cwd: source.root });
  const write = (name: string, content: string): Promise<void> => fs.writeFile(path.join(source.root, name), content);
  const read = (name: string): Promise<string> => fs.readFile(path.join(source.root, name), 'utf8');
  const status = async (): Promise<string[]> =>
    (await git('status', '--porcelain'))
      .split('\n')
      .filter((line) => line !== '')
      .sort();
  const newest = async (): Promise<NonNullable<Awaited<ReturnType<typeof listStashes>>[number]>> => {
    const [entry] = await listStashes(source);
    assert.ok(entry);
    return entry;
  };

  suiteSetup(async () => {
    const api = await getGitApi();
    assert.ok(api);
    gitPath = api.git.path;
  });

  setup(async () => {
    base = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-stash-'));
    source = { gitPath, root: base };
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'commit.gpgsign', 'false');
    await git('config', 'core.autocrlf', 'false');
    await write('a.txt', 'a\n');
    await write('b.txt', 'b\n');
    await git('add', '-A');
    await git('commit', '-q', '-m', 'c1');
  });

  teardown(async () => {
    await fs.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  test('pops and applies, with or without the index', async () => {
    await write('a.txt', 'staged\n');
    await git('add', 'a.txt');
    await write('b.txt', 'unstaged\n');
    await git('stash', 'push', '-q');

    assert.strictEqual(await applyStash(source, await newest(), { pop: false, reinstateIndex: true }), 'applied');
    assert.deepStrictEqual(await status(), [' M b.txt', 'M  a.txt']);
    assert.strictEqual((await listStashes(source)).length, 1);
    await git('reset', '-q', '--hard');

    assert.strictEqual(await applyStash(source, await newest(), { pop: true, reinstateIndex: false }), 'applied');
    assert.deepStrictEqual(await status(), [' M a.txt', ' M b.txt']);
    assert.deepStrictEqual(await listStashes(source), []);
  });

  test('reports conflicts and keeps the stash', async () => {
    await write('a.txt', 'stashed\n');
    await git('stash', 'push', '-q');
    await write('a.txt', 'committed\n');
    await git('commit', '-q', '-am', 'c2');
    assert.strictEqual(await applyStash(source, await newest(), { pop: true, reinstateIndex: false }), 'conflicts');
    assert.deepStrictEqual(await status(), ['UU a.txt']);
    assert.strictEqual((await listStashes(source)).length, 1);
  });

  test('says that the stash was kept when the index cannot be reinstated', async () => {
    await write('a.txt', 'stashed\n');
    await git('add', 'a.txt');
    await git('stash', 'push', '-q');
    await write('a.txt', 'committed\n');
    await git('commit', '-q', '-am', 'c2');
    await assert.rejects(
      applyStash(source, await newest(), { pop: true, reinstateIndex: true }),
      StashIndexConflictError,
    );
    assert.strictEqual((await listStashes(source)).length, 1);
    assert.deepStrictEqual(await status(), []);
  });

  test('finds a stash by its hash when the list is outdated', async () => {
    await write('a.txt', 'first\n');
    await git('stash', 'push', '-q', '-m', 'first');
    const first = await newest();
    await write('b.txt', 'second\n');
    await git('stash', 'push', '-q', '-m', 'second');
    // `first` still says stash@{0}, which is now the second stash.
    assert.strictEqual(await resolveStashRef(source, first), 'stash@{1}');

    await dropStash(source, first);
    assert.deepStrictEqual(
      (await listStashes(source)).map((entry) => entry.description),
      ['On main: second'],
    );
    await assert.rejects(resolveStashRef(source, first), StashNotFoundError);
    await assert.rejects(applyStash(source, first, { pop: true, reinstateIndex: false }), StashNotFoundError);
    await assert.rejects(stashBranch(source, first, 'from-first'), StashNotFoundError);
    assert.strictEqual(await read('a.txt'), 'a\n');
  });
});
