import * as assert from 'node:assert';
import * as os from 'node:os';
import * as vscode from 'vscode';
import { targetUris } from '../commands/fileCommands';
import { execGit, GitExecError } from '../git/exec';
import { getGitApi } from '../git/gitApi';
import { editMessageInEditor, SCISSORS, stripComments } from '../util/messageEditor';

suite('Git4Code', () => {
  test('activates and registers its commands', async () => {
    const extension = vscode.extensions.getExtension('git4code.git4code');
    assert.ok(extension, 'extension not found');
    await extension.activate();
    const commands = await vscode.commands.getCommands(true);
    for (const command of ['git4code.fetch', 'git4code.commit', 'git4code.commitView.showDiff']) {
      assert.ok(commands.includes(command), `${command} is not registered`);
    }
  });

  test('opens the Commit view', async () => {
    await vscode.commands.executeCommand('git4code.commit');
  });

  test('opens the Log view and registers its commands', async () => {
    await vscode.commands.executeCommand('git4code.showLog');
    const commands = await vscode.commands.getCommands(true);
    for (const command of [
      'git4code.log.selectCommit',
      'git4code.log.newBranch',
      'git4code.showHistory',
      'git4code.showRepositoryHistory',
      'git4code.compareWithRevision',
      'git4code.branches',
      'git4code.gitMenu',
      'git4code.rollback',
      'git4code.push',
      'git4code.unstash',
      'git4code.log.cherryPick',
      'git4code.resolveConflicts',
      'git4code.stash.pop',
      'git4code.commitFile',
      'git4code.shelve',
      'git4code.applyPatch',
      'git4code.log.editMessage',
      'git4code.log.interactiveRebase',
      'git4code.newWorktree',
      'git4code.unshallow',
      'git4code.showExternalLog',
      'git4code.annotate.previousRevision',
      'git4code.openLogTab',
      'git4code.stash.branch',
      'git4code.applyPatchFromClipboard',
      'git4code.commitView.delete',
    ]) {
      assert.ok(commands.includes(command), `${command} is not registered`);
    }
  });

  test('opens a second log in an editor tab', async () => {
    await vscode.commands.executeCommand('git4code.openLogTab');
    // The tab shows up in the tab groups a moment after the panel is created.
    const findTab = (): vscode.Tab | undefined =>
      vscode.window.tabGroups.all.flatMap((group) => group.tabs).find((candidate) => candidate.label === 'Git Log');
    for (let attempt = 0; attempt < 40 && !findTab(); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const tab = findTab();
    assert.ok(tab, 'log tab not found');
    await vscode.window.tabGroups.close(tab);
  });

  test('edits a message in an editor tab', async () => {
    assert.strictEqual(stripComments(`subject\n\n#123 body\n\n${SCISSORS}\n# instructions\n`), 'subject\n\n#123 body');
    // Without the scissors line only the instruction lines that were written go; other '#' lines stay.
    assert.strictEqual(
      stripComments('subject\n\n#123 body\n\n# Edit the message.\n#\n', ['Edit the message.', '']),
      'subject\n\n#123 body',
    );
    const closeTab = async (): Promise<void> => {
      const tab = vscode.window.tabGroups.all
        .flatMap((group) => group.tabs)
        .find((candidate) => candidate.label === 'COMMIT_EDITMSG');
      assert.ok(tab, 'message tab not found');
      await vscode.window.tabGroups.close(tab);
    };
    const untilOpen = async (): Promise<vscode.TextEditor> => {
      for (let attempt = 0; attempt < 60; attempt++) {
        const editor = vscode.window.activeTextEditor;
        if (editor?.document.fileName.endsWith('COMMIT_EDITMSG')) {
          return editor;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error('message editor did not open');
    };

    // Changed, saved and closed: the new message without the instructions.
    const edited = editMessageInEditor('old subject\n\nold body', ['instructions']);
    const editor = await untilOpen();
    assert.ok(editor.document.getText().includes('# instructions'));
    await editor.edit((builder) => {
      builder.replace(new vscode.Range(0, 0, 0, 'old subject'.length), 'new subject');
    });
    await editor.document.save();
    await closeTab();
    assert.strictEqual(await edited, 'new subject\n\nold body');

    // Closed without a change: cancelled.
    const unchanged = editMessageInEditor('keep', ['instructions']);
    await untilOpen();
    await closeTab();
    assert.strictEqual(await unchanged, undefined);
  });

  test('takes all selected Explorer resources as the targets of a command', () => {
    const a = vscode.Uri.file(os.tmpdir() + '/a.txt');
    const b = vscode.Uri.file(os.tmpdir() + '/b.txt');
    assert.deepStrictEqual(targetUris(a, [a, b]), [a, b]);
    assert.deepStrictEqual(targetUris(a), [a]);
    assert.deepStrictEqual(targetUris(a, []), [a]);
    // The empty area of the Explorer in a workspace with several folders passes an empty object.
    assert.deepStrictEqual(
      targetUris({}, undefined).filter((uri) => uri.scheme !== 'file'),
      [],
    );
  });

  test('reaches the vscode.git API and runs git through execGit', async () => {
    const api = await getGitApi();
    assert.ok(api, 'vscode.git API not available');
    const version = await execGit(api.git.path, ['--version'], { cwd: os.tmpdir() });
    assert.match(version, /^git version \d+\./);
  });

  test('execGit rejects with stderr on failure', async () => {
    const api = await getGitApi();
    assert.ok(api);
    await assert.rejects(
      execGit(api.git.path, ['no-such-command'], { cwd: os.tmpdir() }),
      (error: unknown) => error instanceof GitExecError && error.stderr.includes('no-such-command'),
    );
  });
});
