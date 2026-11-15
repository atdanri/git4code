import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execGit, type GitSource } from '../git/exec';
import { getGitApi } from '../git/gitApi';
import {
  CommitEditingError,
  dropCommit,
  dropCommits,
  isPushed,
  oldestCommit,
  rebaseRange,
  rewordCommit,
  runRebase,
  squashCommits,
} from '../log/commitEditing';

suite('Commit editing', () => {
  let source: GitSource;
  let gitPath: string;
  const hashes: Record<string, string> = {};

  const git = (...args: string[]): Promise<string> => execGit(gitPath, args, { cwd: source.root });
  const commit = async (file: string, content: string, message: string): Promise<void> => {
    await fs.writeFile(path.join(source.root, file), content);
    await git('add', '-A');
    await git('commit', '-q', '-m', message);
    hashes[message.split('\n', 1)[0] ?? message] = (await git('rev-parse', 'HEAD')).trim();
  };
  const messages = async (): Promise<string[]> =>
    (await git('log', '--format=%B%x00'))
      .split('\0')
      .map((m) => m.trim())
      .filter((m) => m !== '');
  const hash = (subject: string): string => hashes[subject] ?? '';

  suiteSetup(async () => {
    const api = await getGitApi();
    assert.ok(api);
    gitPath = api.git.path;
  });

  // Four commits, each in its own file so that they can be reordered and dropped without conflicts.
  setup(async () => {
    source = { gitPath, root: await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-editing-')) };
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'commit.gpgsign', 'false');
    await git('config', 'core.autocrlf', 'false');
    await commit('a.txt', 'a\n', 'c1');
    await commit('b.txt', 'b\n', 'c2\n\nbody of c2');
    await commit('c.txt', 'c\n', 'c3');
    await commit('d.txt', 'd\n', 'c4');
  });

  teardown(async () => {
    await fs.rm(source.root, { recursive: true, force: true });
  });

  test('rewords the last commit and an older one', async () => {
    // Staged changes must not end up in the amended commit.
    await fs.writeFile(path.join(source.root, 'e.txt'), 'e\n');
    await git('add', 'e.txt');
    await rewordCommit(source, hash('c4'), 'c4 reworded');
    assert.strictEqual((await git('status', '--porcelain')).trim(), 'A  e.txt');

    // A line starting with '#' is text, not a comment.
    await rewordCommit(source, hash('c2'), 'c2 new subject\n\n# not a comment\nnew body');
    assert.deepStrictEqual(await messages(), [
      'c4 reworded',
      'c3',
      'c2 new subject\n\n# not a comment\nnew body',
      'c1',
    ]);
    // The local change survived the rebase.
    assert.strictEqual(await fs.readFile(path.join(source.root, 'e.txt'), 'utf8'), 'e\n');
  });

  test('rewords the root commit', async () => {
    await rewordCommit(source, hash('c1'), 'first');
    assert.deepStrictEqual(await messages(), ['c4', 'c3', 'c2\n\nbody of c2', 'first']);
  });

  test('drops a commit in the middle and the last commit', async () => {
    await dropCommit(source, hash('c2'));
    assert.deepStrictEqual(await messages(), ['c4', 'c3', 'c1']);
    await assert.rejects(fs.stat(path.join(source.root, 'b.txt')));
    await dropCommit(source, (await git('rev-parse', 'HEAD')).trim());
    assert.deepStrictEqual(await messages(), ['c3', 'c1']);
  });

  test('squashes, fixes up and reorders commits', async () => {
    const range = await rebaseRange(source, hash('c2'));
    assert.deepStrictEqual(
      range.commits.map((entry) => entry.subject),
      ['c2', 'c3', 'c4'],
    );
    const [c2, c3, c4] = range.commits;
    assert.ok(c2 && c3 && c4);
    // c4 first, then c2 with c3 folded into it.
    await runRebase(source, { ...range, commits: [c4, c2, { ...c3, action: 'fixup' }] });
    assert.deepStrictEqual(await messages(), ['c2\n\nbody of c2', 'c4', 'c1']);
    assert.strictEqual(await fs.readFile(path.join(source.root, 'c.txt'), 'utf8'), 'c\n');

    const again = await rebaseRange(source, (await git('rev-parse', 'HEAD~1')).trim());
    const [first, second] = again.commits;
    assert.ok(first && second);
    await runRebase(source, { ...again, commits: [first, { ...second, action: 'squash' }] });
    assert.deepStrictEqual(await messages(), ['c4\n\nc2\n\nbody of c2', 'c1']);
  });

  test('squashes and drops several selected commits', async () => {
    // Selection in log order (newest first); c3 in between is not selected and moves behind.
    assert.strictEqual(await oldestCommit(source, [hash('c4'), hash('c2')]), hash('c2'));
    await squashCommits(source, [hash('c4'), hash('c2')]);
    assert.deepStrictEqual(await messages(), ['c3', 'c2\n\nbody of c2\n\nc4', 'c1']);
    assert.strictEqual(await fs.readFile(path.join(source.root, 'd.txt'), 'utf8'), 'd\n');
    await assert.rejects(squashCommits(source, [hash('c1')]), CommitEditingError);

    const [head, squashed] = (await git('log', '--format=%H', '-n', '2')).trim().split('\n');
    assert.ok(head && squashed);
    await dropCommits(source, [head, squashed]);
    assert.deepStrictEqual(await messages(), ['c1']);
  });

  test('rewords several commits and squashes in one rebase', async () => {
    const range = await rebaseRange(source, hash('c1'));
    const [c1, c2, c3, c4] = range.commits;
    assert.ok(c1 && c2 && c3 && c4);
    await runRebase(source, {
      ...range,
      commits: [
        { ...c1, action: 'reword', message: "first, with 'quotes'\n\nand a body" },
        c2,
        // The squash runs the message editor too; the reworded messages must not get mixed up with it.
        { ...c3, action: 'squash' },
        { ...c4, action: 'reword', message: 'fourth' },
      ],
    });
    assert.deepStrictEqual(await messages(), [
      'fourth',
      'c2\n\nbody of c2\n\nc3',
      "first, with 'quotes'\n\nand a body",
    ]);
    assert.strictEqual(await fs.readFile(path.join(source.root, 'c.txt'), 'utf8'), 'c\n');
  });

  test('refuses what a rebase cannot do', async () => {
    const range = await rebaseRange(source, hash('c3'));
    const [c3, c4] = range.commits;
    assert.ok(c3 && c4);
    await assert.rejects(
      runRebase(source, { ...range, commits: [{ ...c3, action: 'squash' }, c4] }),
      CommitEditingError,
    );

    // A commit of another branch, and a merge commit on the way to HEAD.
    await git('checkout', '-q', '-b', 'feature', hash('c1'));
    await commit('f.txt', 'f\n', 'f1');
    await git('checkout', '-q', 'main');
    await assert.rejects(rebaseRange(source, hash('f1')), CommitEditingError);
    await assert.rejects(squashCommits(source, [hash('c4'), hash('f1')]), CommitEditingError);
    await git('merge', '-q', '--no-ff', '-m', 'merge', 'feature');
    await assert.rejects(rebaseRange(source, hash('c2')), CommitEditingError);
    assert.strictEqual((await messages())[0], 'merge');
  });

  test('knows whether a commit is pushed', async () => {
    await git('update-ref', 'refs/remotes/origin/main', hash('c2'));
    assert.strictEqual(await isPushed(source, hash('c1')), true);
    assert.strictEqual(await isPushed(source, hash('c2')), true);
    assert.strictEqual(await isPushed(source, hash('c3')), false);
  });
});
