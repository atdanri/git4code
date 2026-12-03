import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execGit, type GitSource } from '../git/exec';
import { getGitApi } from '../git/gitApi';
import {
  applyPatch,
  applyPatchText,
  deleteShelf,
  listShelves,
  looksLikePatch,
  NothingToShelveError,
  shelveChanges,
  shelvedFileContent,
  unshelve,
  writePatch,
} from '../shelf/shelfStore';

suite('Shelf', () => {
  let base: string;
  let shelfDirectory: string;
  let source: GitSource;
  let gitPath: string;

  const git = (...args: string[]): Promise<string> => execGit(gitPath, args, { cwd: source.root });
  const file = (name: string): string => path.join(source.root, name);
  const status = async (): Promise<string[]> =>
    (await git('status', '--porcelain'))
      .split('\n')
      .filter((line) => line !== '')
      .sort();

  suiteSetup(async () => {
    const api = await getGitApi();
    assert.ok(api);
    gitPath = api.git.path;
  });

  setup(async () => {
    base = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-shelf-'));
    shelfDirectory = path.join(base, 'shelf');
    source = { gitPath, root: path.join(base, 'repo') };
    await fs.mkdir(source.root);
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'commit.gpgsign', 'false');
    await git('config', 'core.autocrlf', 'false');
    await fs.writeFile(file('a.txt'), 'a\n');
    await fs.writeFile(file('b.txt'), 'b\n');
    await fs.writeFile(file('bin.dat'), Buffer.from([0, 1, 2, 255, 254]));
    await git('add', '-A');
    await git('commit', '-q', '-m', 'c1');
  });

  teardown(async () => {
    await fs.rm(base, { recursive: true, force: true });
  });

  // Modified, deleted, added (staged) and binary changes, plus an untracked file that stays out.
  const change = async (): Promise<void> => {
    await fs.writeFile(file('a.txt'), 'a\nchanged\n');
    await fs.rm(file('b.txt'));
    await fs.writeFile(file('new.txt'), 'new\n');
    await git('add', 'new.txt');
    await fs.writeFile(file('bin.dat'), Buffer.from([9, 8, 0, 255]));
    await fs.writeFile(file('untracked.txt'), 'untracked\n');
  };

  test('shelves the changes and unshelves them again', async () => {
    await assert.rejects(shelveChanges(source, shelfDirectory, 'empty'), NothingToShelveError);
    await change();
    const shelf = await shelveChanges(source, shelfDirectory, 'My changes');
    assert.deepStrictEqual(await status(), ['?? untracked.txt']);
    assert.strictEqual((await git('stash', 'list')).trim(), '');
    assert.deepStrictEqual(
      shelf.files.map((f) => [f.path, f.status]),
      [
        ['a.txt', 'modified'],
        ['b.txt', 'deleted'],
        ['bin.dat', 'modified'],
        ['new.txt', 'added'],
      ],
    );

    const [listed] = await listShelves(shelfDirectory);
    assert.ok(listed);
    assert.deepStrictEqual([listed.id, listed.name, listed.root], [shelf.id, 'My changes', source.root]);

    await unshelve(source, shelfDirectory, listed);
    assert.strictEqual(await fs.readFile(file('a.txt'), 'utf8'), 'a\nchanged\n');
    assert.deepStrictEqual([...(await fs.readFile(file('bin.dat')))], [9, 8, 0, 255]);
    assert.strictEqual(await fs.readFile(file('new.txt'), 'utf8'), 'new\n');
    await assert.rejects(fs.stat(file('b.txt')));
    assert.deepStrictEqual(await listShelves(shelfDirectory), []);
  });

  test('shelves only the selected files', async () => {
    // A name with pattern characters, and a rename: both of its paths belong to the shelf.
    await fs.writeFile(file('odd [1].txt'), 'odd\n');
    await git('add', '-A');
    await git('commit', '-q', '-m', 'c2');
    await change();
    await git('mv', 'odd [1].txt', 'moved [2].txt');
    const shelf = await shelveChanges(source, shelfDirectory, 'part', ['moved [2].txt', 'new.txt', 'not-changed.txt']);
    assert.deepStrictEqual(
      shelf.files.map((f) => [f.path, f.status, f.originalPath]),
      [
        ['moved [2].txt', 'renamed', 'odd [1].txt'],
        ['new.txt', 'added', undefined],
      ],
    );
    // The other changes stay in the working tree, the shelved ones are gone.
    assert.deepStrictEqual(await status(), [' D b.txt', ' M a.txt', ' M bin.dat', '?? untracked.txt']);
    assert.strictEqual(await fs.readFile(file('odd [1].txt'), 'utf8'), 'odd\n');
    await unshelve(source, shelfDirectory, shelf);
    assert.strictEqual(await fs.readFile(file('moved [2].txt'), 'utf8'), 'odd\n');
    assert.strictEqual(await fs.readFile(file('new.txt'), 'utf8'), 'new\n');
    await assert.rejects(fs.stat(file('odd [1].txt')));
  });

  test('shows the content of a shelved file without touching the working tree', async () => {
    await change();
    const shelf = await shelveChanges(source, shelfDirectory, 'preview');
    const head = (await git('rev-parse', 'HEAD')).trim();
    assert.strictEqual(shelf.base, head);
    // Later work must not show up: the shelf applies to the commit it was made on.
    await fs.writeFile(file('a.txt'), 'later work\n');
    await git('add', '-A');
    await git('commit', '-q', '-m', 'later');
    await fs.writeFile(file('a.txt'), 'uncommitted\n');
    const before = await status();

    assert.strictEqual(await shelvedFileContent(source, shelf, 'a.txt'), 'a\nchanged\n');
    assert.strictEqual(await shelvedFileContent(source, shelf, 'new.txt'), 'new\n');
    assert.strictEqual(await shelvedFileContent(source, shelf, 'b.txt'), '');
    assert.deepStrictEqual(await status(), before);
    assert.strictEqual(await fs.readFile(file('a.txt'), 'utf8'), 'uncommitted\n');
    await assert.rejects(shelvedFileContent(source, { ...shelf, base: undefined }, 'a.txt'));
  });

  test('keeps the shelf if it cannot be applied, and deletes it on request', async () => {
    await fs.writeFile(file('a.txt'), 'shelved\n');
    await shelveChanges(source, shelfDirectory, 'conflicting');
    await fs.writeFile(file('a.txt'), 'something else\n');
    const [shelf] = await listShelves(shelfDirectory);
    assert.ok(shelf);
    await assert.rejects(unshelve(source, shelfDirectory, shelf));
    assert.strictEqual((await listShelves(shelfDirectory)).length, 1);
    await deleteShelf(shelfDirectory, shelf);
    assert.deepStrictEqual(await listShelves(shelfDirectory), []);
    await assert.rejects(fs.stat(shelf.patch));
  });

  test('applies a patch given as text', async () => {
    await fs.writeFile(file('a.txt'), 'a\nfrom the clipboard\n');
    const patch = await git('diff');
    await git('checkout', '--', 'a.txt');
    assert.strictEqual(looksLikePatch(patch), true);
    assert.strictEqual(looksLikePatch('just some text\n--- not a patch'), false);
    assert.strictEqual(looksLikePatch(''), false);
    // Copied without the final newline.
    await applyPatchText(source, patch.trimEnd());
    assert.strictEqual(await fs.readFile(file('a.txt'), 'utf8'), 'a\nfrom the clipboard\n');
    await assert.rejects(applyPatchText(source, patch));

    // Copied from an editor that uses CRLF line endings.
    await git('checkout', '--', 'a.txt');
    assert.strictEqual(await applyPatchText(source, patch.replace(/\n/g, '\r\n')), 'applied');
    assert.strictEqual(await fs.readFile(file('a.txt'), 'utf8'), 'a\nfrom the clipboard\n');
  });

  test('keeps a shelf that applied with conflicts', async () => {
    await fs.writeFile(file('a.txt'), 'shelved\n');
    await shelveChanges(source, shelfDirectory, 'conflicting');
    await fs.writeFile(file('a.txt'), 'committed\n');
    await git('commit', '-q', '-am', 'c2');
    const [shelf] = await listShelves(shelfDirectory);
    assert.ok(shelf);
    assert.strictEqual(await unshelve(source, shelfDirectory, shelf), 'conflicts');
    assert.deepStrictEqual(await status(), ['UU a.txt']);
    assert.strictEqual((await listShelves(shelfDirectory)).length, 1);
  });

  test('never takes a stash it did not create', async () => {
    // A submodule whose pointer changed: git stash has nothing to save for it.
    const sub = file('sub');
    await fs.mkdir(sub);
    const subGit = (...args: string[]): Promise<string> => execGit(gitPath, args, { cwd: sub });
    await subGit('init', '-q', '-b', 'main');
    await subGit('config', 'user.name', 'Test');
    await subGit('config', 'user.email', 'test@example.com');
    await subGit('config', 'commit.gpgsign', 'false');
    await fs.writeFile(path.join(sub, 's.txt'), 's\n');
    await subGit('add', '-A');
    await subGit('commit', '-q', '-m', 's1');
    await git('add', 'sub');
    await git('commit', '-q', '-m', 'add sub');
    await fs.writeFile(path.join(sub, 's.txt'), 's2\n');
    await subGit('commit', '-q', '-am', 's2');
    // An unrelated stash of the user.
    await fs.writeFile(file('b.txt'), 'users stash\n');
    await git('stash', 'push', '-q', '-m', 'mine');
    const userStash = (await git('rev-parse', 'refs/stash')).trim();

    await assert.rejects(shelveChanges(source, shelfDirectory, 'only the submodule'), NothingToShelveError);
    assert.strictEqual((await git('rev-parse', 'refs/stash')).trim(), userStash);
    assert.deepStrictEqual(await listShelves(shelfDirectory), []);

    // Together with a file change, only the file goes into the shelf; the submodule change and the stash stay.
    await fs.writeFile(file('a.txt'), 'a\nchanged\n');
    const shelf = await shelveChanges(source, shelfDirectory, 'file and submodule');
    assert.deepStrictEqual(
      shelf.files.map((f) => f.path),
      ['a.txt'],
    );
    assert.deepStrictEqual(await status(), [' M sub']);
    assert.strictEqual((await git('rev-parse', 'refs/stash')).trim(), userStash);
    assert.doesNotMatch(await fs.readFile(shelf.patch, 'utf8'), /sub/);
  });

  test('writes patches that apply whatever the diff settings are', async () => {
    await git('config', 'diff.noprefix', 'true');
    await git('config', 'diff.mnemonicPrefix', 'true');
    await git('config', 'diff.upper.textconv', 'sed s/a/A/');
    await fs.writeFile(file('.gitattributes'), '*.txt diff=upper\n');
    await git('add', '.gitattributes');
    await git('commit', '-q', '-m', 'attributes');
    await change();
    const shelf = await shelveChanges(source, shelfDirectory, 'settings');
    const patch = await fs.readFile(shelf.patch, 'utf8');
    assert.match(patch, /^diff --git a\/a\.txt b\/a\.txt$/m);
    assert.match(patch, /^\+changed$/m);
    await unshelve(source, shelfDirectory, shelf);
    assert.strictEqual(await fs.readFile(file('a.txt'), 'utf8'), 'a\nchanged\n');
    assert.deepStrictEqual([...(await fs.readFile(file('bin.dat')))], [9, 8, 0, 255]);
  });

  test('a three-way apply leaves the index as a plain apply does', async () => {
    const lines = (changed: Record<number, string>): string =>
      Array.from({ length: 10 }, (_, i) => `${changed[i] ?? `line ${i}`}\n`).join('');
    await fs.writeFile(file('a.txt'), lines({}));
    await fs.writeFile(file('staged.txt'), 'staged\n');
    await git('add', '-A');
    await git('commit', '-q', '-m', 'lines');
    await fs.writeFile(file('a.txt'), lines({ 2: 'shelved' }));
    await fs.writeFile(file('new.txt'), 'new\n');
    await git('add', 'new.txt');
    const shelf = await shelveChanges(source, shelfDirectory, 'three-way');
    // A change next to the shelved line: the plain apply fails, the three-way merge succeeds.
    await fs.writeFile(file('a.txt'), lines({ 4: 'committed' }));
    await git('commit', '-q', '-am', 'nearby');
    await fs.writeFile(file('staged.txt'), 'staged change\n');
    await git('add', 'staged.txt');

    assert.strictEqual(await unshelve(source, shelfDirectory, shelf), 'applied');
    assert.strictEqual(await fs.readFile(file('a.txt'), 'utf8'), lines({ 2: 'shelved', 4: 'committed' }));
    assert.deepStrictEqual(await status(), [' M a.txt', '?? new.txt', 'M  staged.txt']);
  });

  test('shows binary and missing files of a shelf', async () => {
    await change();
    const shelf = await shelveChanges(source, shelfDirectory, 'binary');
    assert.strictEqual(await shelvedFileContent(source, shelf, 'bin.dat'), undefined);
    assert.strictEqual(await shelvedFileContent(source, shelf, 'not-there.txt'), '');
    await assert.rejects(shelvedFileContent(source, { ...shelf, base: '0'.repeat(40) }, 'a.txt'));
  });

  test('creates and applies a patch', async () => {
    await change();
    const patch = path.join(base, 'changes.patch');
    await writePatch(source, patch, ['HEAD']);
    await git('reset', '-q', '--hard', 'HEAD');
    assert.deepStrictEqual(await status(), ['?? untracked.txt']);
    await applyPatch(source, patch);
    assert.strictEqual(await fs.readFile(file('a.txt'), 'utf8'), 'a\nchanged\n');
    assert.strictEqual(await fs.readFile(file('new.txt'), 'utf8'), 'new\n');
    await assert.rejects(fs.stat(file('b.txt')));
  });
});
