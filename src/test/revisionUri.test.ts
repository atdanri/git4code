import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { execGit } from '../git/exec';
import { getGitApi } from '../git/gitApi';
import { revisionUri } from '../git/revisionUri';
import type { API } from '../typings/git';

suite('Revision documents', () => {
  let api: API;
  let base: string;

  const gitIn = (cwd: string, ...args: string[]): Promise<string> => execGit(api.git.path, args, { cwd });
  const configure = async (cwd: string): Promise<void> => {
    await gitIn(cwd, 'config', 'user.name', 'Test');
    await gitIn(cwd, 'config', 'user.email', 'test@example.com');
    await gitIn(cwd, 'config', 'commit.gpgsign', 'false');
    await gitIn(cwd, 'config', 'core.autocrlf', 'false');
  };
  const commit = async (cwd: string, content: string, message: string): Promise<void> => {
    await fs.writeFile(path.join(cwd, 'a.txt'), content);
    await gitIn(cwd, 'add', '-A');
    await gitIn(cwd, 'commit', '-q', '-m', message);
  };

  suiteSetup(async () => {
    const gitApi = await getGitApi();
    assert.ok(gitApi);
    api = gitApi;
  });

  setup(async () => {
    base = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-revisions-'));
  });

  teardown(async () => {
    await fs.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  // Compare with Branch on a remote branch: after a fetch the diff has to show what the branch points to now,
  // not the content of an earlier diff of the same branch.
  test('shows the content a branch points to after a fetch', async () => {
    const remote = path.join(base, 'remote.git');
    const work = path.join(base, 'work');
    const other = path.join(base, 'other');
    await gitIn(base, 'init', '-q', '--bare', '-b', 'main', remote);
    await gitIn(base, 'clone', '-q', remote, other);
    await configure(other);
    await commit(other, 'v1\n', 'c1');
    await gitIn(other, 'push', '-q', 'origin', 'main');
    await gitIn(base, 'clone', '-q', remote, work);
    await configure(work);

    const repository = await api.openRepository(vscode.Uri.file(work));
    assert.ok(repository);
    const file = vscode.Uri.file(path.join(work, 'a.txt'));
    const ref = 'refs/remotes/origin/main';
    const before = await vscode.workspace.openTextDocument(await revisionUri(api, work, file, ref));
    assert.strictEqual(before.getText(), 'v1\n');

    await commit(other, 'v2\n', 'c2');
    await gitIn(other, 'push', '-q', 'origin', 'main');
    await repository.fetch({ all: true });

    const after = await vscode.workspace.openTextDocument(await revisionUri(api, work, file, ref));
    assert.strictEqual(after.getText(), 'v2\n');
  });
});
