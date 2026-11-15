import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { blameFile, isUncommitted } from '../annotate/blame';
import { execGit } from '../git/exec';
import { getGitApi } from '../git/gitApi';

suite('Annotate', () => {
  let gitPath: string;
  let root: string;

  const git = (...args: string[]): Promise<string> => execGit(gitPath, args, { cwd: root });
  const commit = async (file: string, lines: string[], message: string, author: string): Promise<void> => {
    await fs.writeFile(path.join(root, file), lines.join('\n') + '\n');
    await git('add', '-A');
    await git('-c', `user.name=${author}`, 'commit', '-q', '-m', message);
  };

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
    await git('config', 'core.autocrlf', 'false');
    await commit('old name.txt', ['one', 'two', 'three'], 'first commit', 'Alice A');
    await git('mv', 'old name.txt', 'f.txt');
    await commit('f.txt', ['one', 'TWO', 'three'], 'second commit', 'Bob B');
  });

  teardown(async () => {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  test('blames a file as of a revision', async () => {
    const first = (await execGit(gitPath, ['rev-list', '--max-parents=0', 'HEAD'], { cwd: root })).trim();
    const files = (await execGit(gitPath, ['ls-tree', '--name-only', first], { cwd: root })).trim().split('\n');
    const [file] = files;
    assert.ok(file);
    const blame = await blameFile({ gitPath, root, path: file, contents: '', revision: first });
    // At the first commit every line comes from that commit.
    assert.ok(blame.lines.length > 0);
    assert.deepStrictEqual([...new Set(blame.lines)], [first]);
  });

  test('detects moved lines only with the option', async () => {
    const moved = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-blame-'));
    try {
      const git = (...args: string[]): Promise<string> => execGit(gitPath, args, { cwd: moved });
      const commit = async (lines: string[], message: string): Promise<string> => {
        await fs.writeFile(path.join(moved, 'm.txt'), lines.join('\n') + '\n');
        await git('add', '-A');
        await git('commit', '-q', '-m', message);
        return (await git('rev-parse', 'HEAD')).trim();
      };
      await git('init', '-q', '-b', 'main');
      await git('config', 'user.name', 'Test');
      await git('config', 'user.email', 'test@example.com');
      await git('config', 'commit.gpgsign', 'false');
      await git('config', 'core.autocrlf', 'false');
      const block = Array.from({ length: 30 }, (_, i) => `a rather long line of the block, number ${i}`);
      const rest = Array.from({ length: 5 }, (_, i) => `other line ${i}`);
      const first = await commit([...block, ...rest], 'c1');
      const second = await commit([...rest, ...block], 'c2 moves the block');
      const contents = [...rest, ...block].join('\n') + '\n';

      const plain = await blameFile({ gitPath, root: moved, path: 'm.txt', contents });
      assert.ok(plain.lines.includes(second));
      const withMoves = await blameFile({
        gitPath,
        root: moved,
        path: 'm.txt',
        contents,
        options: { detectMovementsWithinFile: true },
      });
      assert.deepStrictEqual([...new Set(withMoves.lines)], [first]);
    } finally {
      await fs.rm(moved, { recursive: true, force: true });
    }
  });

  test('blames every line, follows the rename and marks uncommitted lines', async () => {
    const blame = await blameFile({
      gitPath,
      root,
      path: 'f.txt',
      contents: ['one', 'TWO', '  three', 'four', ''].join('\n'), // line 3: whitespace only, line 4: new
    });
    const commits = blame.lines.map((hash) => blame.commits.get(hash));
    assert.deepStrictEqual(
      commits.map((c) => (c && !isUncommitted(c.hash) ? [c.author, c.summary, c.filename] : 'uncommitted')),
      [
        ['Alice A', 'first commit', 'old name.txt'],
        ['Bob B', 'second commit', 'f.txt'],
        ['Alice A', 'first commit', 'old name.txt'], // -w ignores the whitespace change
        'uncommitted',
      ],
    );
    const second = commits[1];
    assert.ok(second);
    assert.strictEqual(second.authorMail, 'test@example.com');
    assert.strictEqual(second.previousFilename, 'old name.txt');
    assert.strictEqual(second.previousHash, commits[0]?.hash);
    assert.ok(second.authorTime > 1_600_000_000);
  });

  test('annotates the active editor and closes the annotations', async () => {
    const api = await getGitApi();
    assert.ok(api);
    await api.openRepository(vscode.Uri.file(root));
    const document = await vscode.workspace.openTextDocument(path.join(root, 'f.txt'));
    assert.ok(api.getRepository(document.uri), 'repository was not opened');
    await vscode.window.showTextDocument(document);
    // Decorations cannot be read back through the API; this checks that building them does not fail.
    await vscode.commands.executeCommand('git4code.annotate');
    await vscode.commands.executeCommand('git4code.closeAnnotations');
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  });

  test('registers the annotate commands', async () => {
    const commands = await vscode.commands.getCommands(true);
    for (const command of ['git4code.annotate', 'git4code.closeAnnotations', 'git4code.annotate.showDiff']) {
      assert.ok(commands.includes(command), `${command} is not registered`);
    }
  });
});
