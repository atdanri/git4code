import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { AnnotateController } from '../annotate/annotateController';
import { blameFile } from '../annotate/blame';
import { execGit, type GitSource } from '../git/exec';
import { getGitApi } from '../git/gitApi';
import { loadSelectionHistory } from '../history/selectionHistoryLoader';
import { cherryPickCommits } from '../log/cherryPick';
import { LogCommitActions } from '../log/commitActions';
import { protectedBranchContaining, rewordCommit } from '../log/commitEditing';
import { loadCommitDetails, loadCommits, mergeRepositoryPages, type RepositoryPage } from '../log/logLoader';
import { EMPTY_FILTERS, type LogCommit, type LogFilters } from '../shared/logProtocol';
import type { API } from '../typings/git';

/** A temporary repository with helpers to commit; `remove` also works for repositories vscode.git has opened. */
async function createRepository(gitPath: string): Promise<{
  source: GitSource;
  git: (...args: string[]) => Promise<string>;
  commit: (file: string, content: string | Buffer, message: string) => Promise<string>;
  remove: () => Promise<void>;
}> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-fixes-'));
  const source = { gitPath, root };
  const git = (...args: string[]): Promise<string> => execGit(gitPath, args, { cwd: root });
  await git('init', '-q', '-b', 'main');
  await git('config', 'user.name', 'Test');
  await git('config', 'user.email', 'test@example.com');
  await git('config', 'commit.gpgsign', 'false');
  await git('config', 'core.autocrlf', 'false');
  const commit = async (file: string, content: string | Buffer, message: string): Promise<string> => {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), content);
    await git('add', '-A');
    await git('commit', '-q', '-m', message);
    return (await git('rev-parse', 'HEAD')).trim();
  };
  const remove = (): Promise<void> => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  return { source, git, commit, remove };
}

async function waitFor(condition: () => boolean | Promise<boolean>, timeout = 10_000): Promise<void> {
  const end = Date.now() + timeout;
  while (!(await condition())) {
    if (Date.now() > end) {
      throw new Error('timed out');
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

suite('Log fixes: loader', () => {
  let api: API;
  let repository: Awaited<ReturnType<typeof createRepository>>;
  const subjects = async (filters: Partial<LogFilters>, skip = 0, limit = 100): Promise<string[]> =>
    (await loadCommits(repository.source, { ...EMPTY_FILTERS, ...filters }, skip, limit)).commits.map((c) => c.subject);

  suiteSetup(async () => {
    const gitApi = await getGitApi();
    assert.ok(gitApi);
    api = gitApi;
  });

  setup(async () => {
    repository = await createRepository(api.git.path);
  });

  teardown(async () => {
    await repository.remove();
  });

  test('ignores log.showSignature and log.follow of the user (L4)', async () => {
    await repository.git('config', 'log.showSignature', 'true');
    await repository.git('config', 'log.follow', 'true');
    assert.strictEqual((await repository.git('config', '--get', 'log.showSignature')).trim(), 'false');
    assert.strictEqual((await repository.git('config', '--get', 'log.follow')).trim(), 'false');
  });

  test('loads the log of a repository with a file named HEAD (L5)', async () => {
    await repository.commit('HEAD', 'not a revision\n', 'c1 adds HEAD');
    await repository.commit('main', 'nor this\n', 'c2 adds main');
    assert.deepStrictEqual(await subjects({}), ['c2 adds main', 'c1 adds HEAD']);
    assert.deepStrictEqual(await subjects({ branch: 'HEAD' }), ['c2 adds main', 'c1 adds HEAD']);
  });

  test('shows the full history of a path, including the side of a merge with the same change (L6)', async () => {
    const { git, commit } = repository;
    await commit('f.txt', 'a\n', 'base');
    await git('checkout', '-q', '-b', 'feature');
    await commit('f.txt', 'b\n', 'feature change');
    await git('checkout', '-q', 'main');
    await commit('f.txt', 'b\n', 'main change');
    await git('merge', '-q', '--no-ff', '-m', 'merge', 'feature');
    const history = await subjects({ branch: 'HEAD', paths: ['f.txt'] });
    assert.ok(history.includes('feature change'), history.join(', '));
    assert.ok(history.includes('main change'));
    assert.ok(history.includes('base'));
  });

  test('follows renames like GitFileHistory and keeps the path per commit, also over pages (L7)', async () => {
    const { git, commit } = repository;
    await commit('a.txt', 'one\ntwo\nthree\nfour\nfive\n', 'c1 adds a');
    await git('checkout', '-q', '-b', 'feature');
    await commit('a.txt', 'one\ntwo\nthree\nfour\nfive\nsix\n', 'f1 edits a');
    await git('checkout', '-q', 'main');
    await commit('other.txt', 'x\n', 'c2 other file');
    await git('merge', '-q', '--no-ff', '-m', 'merge feature', 'feature');
    await git('mv', 'a.txt', 'b.txt');
    await git('commit', '-q', '-m', 'c3 renames a to b');
    await commit('b.txt', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n', 'c4 edits b');

    const filters: LogFilters = { ...EMPTY_FILTERS, branch: 'HEAD', paths: ['b.txt'], follow: true };
    const { commits, next } = await loadCommits(repository.source, filters, 0, 100);
    assert.strictEqual(next, undefined);
    assert.deepStrictEqual(
      commits.map((c) => [c.subject, c.path]),
      [
        ['c4 edits b', 'b.txt'],
        ['c3 renames a to b', 'b.txt'],
        ['f1 edits a', 'a.txt'],
        ['c1 adds a', 'a.txt'],
      ],
    );

    // Page by page the same commits, without gaps or repetitions.
    const paged: string[] = [];
    for (let skip: number | undefined = 0; skip !== undefined;) {
      const page = await loadCommits(repository.source, filters, skip, 1);
      paged.push(...page.commits.map((c) => c.subject));
      skip = page.next;
    }
    assert.deepStrictEqual(
      paged,
      commits.map((c) => c.subject),
    );
    // Text filters apply to every part of the history.
    assert.deepStrictEqual(await subjects({ ...filters, text: 'edits' }), ['c4 edits b', 'f1 edits a']);
  });

  test('lists the revisions of a renamed file in the history for selection (L7)', async () => {
    const { git, commit } = repository;
    await commit('a.txt', 'l1\nl2\nl3\n', 'c1 adds a');
    await git('mv', 'a.txt', 'b.txt');
    await git('commit', '-q', '-m', 'c2 renames');
    await commit('b.txt', 'l1\nL2\nl3\n', 'c3 edits b');
    const revisions = await loadSelectionHistory({
      gitPath: api.git.path,
      root: repository.source.root,
      path: 'b.txt',
      local: { start: 2, lines: ['L2'] },
    });
    assert.deepStrictEqual(
      revisions.map((r) => r.subject),
      ['c3 edits b', 'c2 renames', 'c1 adds a'],
    );
  });

  test('reads commit messages in UTF-8 whatever their encoding (L3)', async () => {
    const { git } = repository;
    await git('config', 'i18n.commitEncoding', 'ISO-8859-1');
    await fs.writeFile(path.join(repository.source.root, 'f.txt'), 'x\n');
    await fs.writeFile(path.join(repository.source.root, '.message'), Buffer.from('Änderung\n', 'latin1'));
    await git('add', 'f.txt');
    await git('commit', '-q', '-F', '.message');
    const [commit] = (await loadCommits(repository.source, EMPTY_FILTERS, 0, 10)).commits;
    assert.strictEqual(commit?.subject, 'Änderung');
    assert.strictEqual((await loadCommitDetails(repository.source, commit.hash)).message, 'Änderung');
    const blame = await blameFile({ gitPath: api.git.path, root: repository.source.root, path: 'f.txt' });
    assert.strictEqual(blame.commits.get(commit.hash)?.summary, 'Änderung');
  });

  test('loads the commit time of every commit (L9)', async () => {
    await repository.git('commit', '-q', '--allow-empty', '-m', 'c1');
    const [commit] = (await loadCommits(repository.source, EMPTY_FILTERS, 0, 10)).commits;
    assert.ok((commit?.commitTime ?? 0) > 1_600_000_000);
  });
});

suite('Log fixes: merging pages', () => {
  const commit = (root: string, hash: string, commitTime: number, authorTime = commitTime): LogCommit => ({
    root,
    hash,
    parents: [],
    author: 'Test',
    authorEmail: 'test@example.com',
    authorTime,
    commitTime,
    subject: hash,
    refs: [],
  });

  test('keeps a commit found by its hash out of the paging (L8)', () => {
    const a: RepositoryPage = {
      root: 'a',
      skip: 0,
      commits: [commit('a', 'x', 50), commit('a', 'a3', 40), commit('a', 'a2', 30)],
      next: 2,
      pinned: 1,
    };
    const b: RepositoryPage = { root: 'b', skip: 0, commits: [commit('b', 'b1', 45)], next: 1 };
    const merged = mergeRepositoryPages([a, b]);
    assert.deepStrictEqual(
      merged.commits.map((c) => c.hash),
      ['x', 'b1'],
    );
    // a3 was not shown yet: the next page of a starts with it.
    assert.deepStrictEqual(merged.next, { a: 0, b: 1 });
  });

  test('merges by commit time, the order of the pages (L9)', () => {
    const merged = mergeRepositoryPages([
      { root: 'a', skip: 0, commits: [commit('a', 'a1', 10, 100)] },
      { root: 'b', skip: 0, commits: [commit('b', 'b1', 20, 5)] },
    ]);
    assert.deepStrictEqual(
      merged.commits.map((c) => c.hash),
      ['b1', 'a1'],
    );
  });

  test('pins a hash match only to the first page of a load (L8)', async () => {
    const api = await getGitApi();
    assert.ok(api);
    const repository = await createRepository(api.git.path);
    try {
      const first = await repository.commit('a.txt', 'a\n', 'c1');
      await repository.commit('b.txt', 'b\n', 'c2');
      const filters = { ...EMPTY_FILTERS, text: first.slice(0, 10) };
      assert.deepStrictEqual(
        (await loadCommits(repository.source, filters, 0, 10)).commits.map((c) => c.hash),
        [first],
      );
      assert.deepStrictEqual((await loadCommits(repository.source, filters, 0, 10, undefined, false)).commits, []);
    } finally {
      await repository.remove();
    }
  });
});

suite('Log fixes: commit actions', () => {
  let api: API;
  let repository: Awaited<ReturnType<typeof createRepository>>;
  let actions: LogCommitActions;
  const head = async (): Promise<string> => (await repository.git('rev-parse', 'HEAD')).trim();

  suiteSetup(async () => {
    const gitApi = await getGitApi();
    assert.ok(gitApi);
    api = gitApi;
  });

  setup(async () => {
    repository = await createRepository(api.git.path);
    await repository.commit('a.txt', 'a\n', 'c1');
    const opened = await api.openRepository(vscode.Uri.file(repository.source.root));
    assert.ok(opened);
    actions = new LogCommitActions(api, { repositoryFor: () => opened, refresh: () => Promise.resolve() });
  });

  teardown(async () => {
    await repository.remove();
  });

  const mergeFeature = async (): Promise<void> => {
    const { git, commit } = repository;
    await git('checkout', '-q', '-b', 'feature');
    await commit('f.txt', 'f\n', 'f1');
    await git('checkout', '-q', 'main');
    await commit('m.txt', 'm\n', 'm1');
    await git('merge', '-q', '--no-ff', '-m', 'merge feature', 'feature');
  };

  test('finds a protected remote branch that contains a commit (L10)', async () => {
    const second = await repository.commit('b.txt', 'b\n', 'c2');
    const third = await repository.commit('c.txt', 'c\n', 'c3');
    await repository.git('update-ref', 'refs/remotes/origin/main', second);
    await repository.git('update-ref', 'refs/remotes/origin/feature', third);
    assert.strictEqual(await protectedBranchContaining(repository.source, second, ['main']), 'origin/main');
    assert.strictEqual(await protectedBranchContaining(repository.source, third, ['main']), undefined);
    assert.strictEqual(await protectedBranchContaining(repository.source, third, ['feature']), 'origin/feature');
    assert.strictEqual(await protectedBranchContaining(repository.source, second, []), undefined);
  });

  test('refuses to edit a commit pushed to a protected branch (L10)', async () => {
    const second = await repository.commit('b.txt', 'b\n', 'c2');
    await repository.git('update-ref', 'refs/remotes/origin/main', second);
    // Refused before any dialog; the commit stays as it is.
    await actions.dropCommit([second]);
    assert.strictEqual(await head(), second);
  });

  test('refuses to undo a merge commit or a commit on a protected branch (L11)', async () => {
    const opened = api.getRepository(vscode.Uri.file(repository.source.root));
    await mergeFeature();
    const merge = await head();
    // Undo Commit only works for the commit vscode.git knows as HEAD.
    await opened?.status();
    await actions.undoCommit(merge, repository.source.root);
    assert.strictEqual(await head(), merge);

    const last = await repository.commit('z.txt', 'z\n', 'last');
    await repository.git('update-ref', 'refs/remotes/origin/master', last);
    await opened?.status();
    await actions.undoCommit(last, repository.source.root);
    assert.strictEqual(await head(), last);
  });

  test('refuses to revert a merge commit (L14)', async () => {
    await mergeFeature();
    const merge = await head();
    await actions.revertCommit([merge], repository.source.root);
    assert.strictEqual(await head(), merge);
  });

  test('rewords the last commit without running the hooks (L12)', async () => {
    const hooks = path.join(repository.source.root, '.git', 'hooks');
    await fs.mkdir(hooks, { recursive: true });
    for (const hook of ['pre-commit', 'commit-msg']) {
      await fs.writeFile(path.join(hooks, hook), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    }
    await rewordCommit(repository.source, await head(), 'new message\n\n# not a comment');
    assert.strictEqual((await repository.git('log', '-1', '--format=%B')).trim(), 'new message\n\n# not a comment');
  });

  test('skips commits that would be empty and marks picks of protected commits (L13)', async () => {
    const { git, commit } = repository;
    await git('checkout', '-q', '-b', 'feature');
    const same = await commit('s.txt', 's\n', 'same change');
    const other = await commit('o.txt', 'o\n', 'other change');
    await git('checkout', '-q', 'main');
    await commit('s.txt', 's\n', 'same change on main');

    const skipped = await cherryPickCommits(repository.source, [same, other], { recordOrigin: true });
    assert.deepStrictEqual(skipped, [same]);
    assert.strictEqual((await git('log', '-1', '--format=%s')).trim(), 'other change');
    assert.match(await git('log', '-1', '--format=%B'), /cherry picked from commit/);
    await assert.rejects(git('rev-parse', '--verify', '--quiet', 'CHERRY_PICK_HEAD'));
  });

  test('adds the cherry-pick line only for commits on a protected branch (L13)', async () => {
    const { git, commit } = repository;
    await git('checkout', '-q', '-b', 'feature');
    const picked = await commit('p.txt', 'p\n', 'published');
    const local = await commit('q.txt', 'q\n', 'local');
    await git('update-ref', 'refs/remotes/origin/master', picked);
    await git('checkout', '-q', 'main');

    await actions.cherryPick([picked], repository.source.root);
    assert.match(await git('log', '-1', '--format=%B'), /cherry picked from commit/);
    await actions.cherryPick([local], repository.source.root);
    assert.strictEqual((await git('log', '-1', '--format=%B')).trim(), 'local');
  });
});

suite('Log fixes: annotate', () => {
  let api: API;
  let repository: Awaited<ReturnType<typeof createRepository>>;
  let controller: AnnotateController;

  suiteSetup(async () => {
    const gitApi = await getGitApi();
    assert.ok(gitApi);
    api = gitApi;
  });

  setup(async () => {
    repository = await createRepository(api.git.path);
    controller = new AnnotateController(api);
  });

  teardown(async () => {
    controller.dispose();
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    await repository.remove();
  });

  const open = async (file: string): Promise<vscode.TextEditor> => {
    await api.openRepository(vscode.Uri.file(repository.source.root));
    const document = await vscode.workspace.openTextDocument(path.join(repository.source.root, file));
    return vscode.window.showTextDocument(document);
  };

  test('attributes line 1 of a file with BOM to its commit, saved or not (L1)', async () => {
    await repository.commit('bom.txt', '\ufeffone\ntwo\nthree\n', 'adds bom.txt');
    const editor = await open('bom.txt');
    await controller.annotate();
    const saved = controller.annotationTexts(editor.document.uri);
    assert.ok(
      saved?.slice(0, 3).every((text) => text !== ''),
      JSON.stringify(saved),
    );

    await editor.edit((edit) => {
      edit.insert(new vscode.Position(1, 3), ' changed');
    });
    assert.ok(editor.document.isDirty);
    await controller.annotate();
    const unsaved = controller.annotationTexts(editor.document.uri);
    assert.deepStrictEqual(
      unsaved?.slice(0, 3).map((text) => text !== ''),
      [true, false, true],
      JSON.stringify(unsaved),
    );
  });

  test('annotates again after a commit (L2)', async () => {
    await repository.commit('f.txt', 'one\ntwo\n', 'c1');
    await fs.writeFile(path.join(repository.source.root, 'f.txt'), 'one\nTWO\n');
    const editor = await open('f.txt');
    await waitFor(() => editor.document.getText() === 'one\nTWO\n');
    await controller.annotate();
    assert.strictEqual(controller.annotationTexts(editor.document.uri)?.[1], '');

    await repository.git('commit', '-q', '-am', 'c2');
    const opened = api.getRepository(editor.document.uri);
    await opened?.status();
    await waitFor(() => controller.annotationTexts(editor.document.uri)?.[1] !== '');
  });
});
