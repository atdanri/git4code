import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execGit } from '../git/exec';
import { getGitApi } from '../git/gitApi';
import { loadSelectionHistory } from '../history/selectionHistoryLoader';
import { blockAt, diffRows, inlineChange, mapLineToOld, parseHunks } from '../shared/selectionHistory';

suite('History for Selection: helpers', () => {
  test('maps working tree lines to HEAD lines', () => {
    // 2 lines inserted after line 1, old line 5 replaced by one line, old lines 8-9 deleted
    const hunks = parseHunks(['@@ -1,0 +2,2 @@', '@@ -5 +7 @@', '@@ -8,2 +9,0 @@'].join('\n'));
    assert.strictEqual(mapLineToOld(1, hunks), 1);
    assert.strictEqual(mapLineToOld(2, hunks), 1); // inside the insertion
    assert.strictEqual(mapLineToOld(4, hunks), 2);
    assert.strictEqual(mapLineToOld(7, hunks), 5); // the replaced line
    assert.strictEqual(mapLineToOld(9, hunks), 7);
    assert.strictEqual(mapLineToOld(10, hunks), 10); // after the deletion
  });

  test('diffs two blocks into side-by-side rows', () => {
    const rows = diffRows(['a', 'b', 'c', 'd'], ['a', 'B', 'c', 'x', 'y', 'd']);
    assert.deepStrictEqual(
      rows.map((row) => [row.kind, row.left, row.right]),
      [
        ['equal', 0, 0],
        ['changed', 1, 1],
        ['equal', 2, 2],
        ['added', undefined, 3],
        ['added', undefined, 4],
        ['equal', 3, 5],
      ],
    );
    assert.deepStrictEqual(
      diffRows(['a', 'b'], []).map((row) => row.kind),
      ['removed', 'removed'],
    );
  });

  test('marks the changed words of a line', () => {
    const left = '## more theoretical topics';
    const right = '## theory and use topics';
    const change = inlineChange(left, right);
    assert.strictEqual(left.slice(...change.left), 'more theoretical');
    assert.strictEqual(right.slice(...change.right), 'theory and use');
    // The common prefix "theor" must not split the word.
    const words = inlineChange('a theory b', 'a theoretical b');
    assert.strictEqual('a theory b'.slice(...words.left), 'theory');
    assert.strictEqual('a theoretical b'.slice(...words.right), 'theoretical');
  });
});

suite('History for Selection: loader', () => {
  let gitPath: string;
  let root: string;

  const git = (...args: string[]): Promise<string> => execGit(gitPath, args, { cwd: root });
  const commit = async (lines: string[], message: string): Promise<void> => {
    await fs.writeFile(path.join(root, 'f.txt'), lines.join('\n') + '\n');
    await git('add', '-A');
    await git('commit', '-q', '-m', message);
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
    await commit(['l1', 'l2', 'l3', 'l4', 'l5', 'l6'], 'c1');
    await commit(['l1', 'l2', 'L3 changed', 'l4', 'l5', 'l6'], 'c2\n\nbody');
    await commit(['l0', 'l1', 'l2', 'L3 changed', 'l4', 'l5', 'l6'], 'c3 shifts the lines');
    await commit(['l0', 'l1', 'l2', 'L3 changed', 'l4', 'l5', 'l6 end'], 'c4 outside the selection');
  });

  teardown(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  test('finds the revisions that changed the selected lines', async () => {
    // Lines 4-5 of HEAD: "L3 changed", "l4"
    const revisions = await loadSelectionHistory({
      gitPath,
      root,
      path: 'f.txt',
      local: { start: 4, lines: ['L3 changed', 'l4'] },
    });
    assert.deepStrictEqual(
      revisions.map((r) => [r.subject, r.block?.lines]),
      [
        ['c4 outside the selection', undefined],
        ['c3 shifts the lines', undefined],
        ['c2', ['L3 changed', 'l4']],
        ['c1', ['l3', 'l4']],
      ],
    );
    assert.strictEqual(revisions[2]?.message, 'c2\n\nbody');
    assert.strictEqual(revisions[2].block?.start, 3);
    assert.deepStrictEqual(blockAt(revisions, 0).lines, ['L3 changed', 'l4']);
    assert.deepStrictEqual(blockAt(revisions, revisions.length).lines, []);
  });

  test('adds Local Changes and maps the selection of a modified file to HEAD', async () => {
    // Uncommitted: a new first line and a changed selection.
    await fs.writeFile(
      path.join(root, 'f.txt'),
      ['new', 'l0', 'l1', 'l2', 'L3 local', 'l4', 'l5', 'l6 end'].join('\n') + '\n',
    );
    const revisions = await loadSelectionHistory({
      gitPath,
      root,
      path: 'f.txt',
      local: { start: 5, lines: ['L3 local', 'l4'] },
    });
    assert.deepStrictEqual(
      revisions.map((r) => [r.version === 'Local Changes' ? r.version : r.subject, r.block?.lines]),
      [
        ['Local Changes', ['L3 local', 'l4']],
        ['c4 outside the selection', undefined],
        ['c3 shifts the lines', undefined],
        ['c2', ['L3 changed', 'l4']],
        ['c1', ['l3', 'l4']],
      ],
    );
  });
});
