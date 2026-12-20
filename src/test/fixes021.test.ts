import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { shortName } from '../annotate/shortName';
import { recentBranches } from '../branches/branchOperations';
import { conflictContext, conflictSides } from '../commands/conflictsAndRemotes';
import { execGit, GitExecError, type GitSource } from '../git/exec';
import { getGitApi } from '../git/gitApi';
import { operationInProgress } from '../git/operations';
import { loadCommits } from '../log/logLoader';
import { revertCommits } from '../log/revert';
import { isRejectedPush } from '../push/pushDialog';
import { EMPTY_FILTERS } from '../shared/logProtocol';
import { addWorktree } from '../worktrees/worktrees';

async function createRepository(gitPath: string): Promise<{
  source: GitSource;
  git: (...args: string[]) => Promise<string>;
  commit: (file: string, message: string) => Promise<void>;
  remove: () => Promise<void>;
}> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-fixes021-'));
  const git = (...args: string[]): Promise<string> => execGit(gitPath, args, { cwd: root });
  await git('init', '-q', '-b', 'main');
  await git('config', 'user.name', 'Test');
  await git('config', 'user.email', 'test@example.com');
  await git('config', 'commit.gpgsign', 'false');
  await git('config', 'core.autocrlf', 'false');
  const commit = async (file: string, message: string): Promise<void> => {
    await fs.writeFile(path.join(root, file), `${message}\n`);
    await git('add', '-A');
    await git('commit', '-q', '-m', message);
  };
  return {
    source: { gitPath, root },
    git,
    commit,
    remove: () => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }),
  };
}

suite('Fixes 0.2.1', () => {
  let gitPath: string;
  let repository: Awaited<ReturnType<typeof createRepository>>;

  suiteSetup(async () => {
    const api = await getGitApi();
    assert.ok(api);
    gitPath = api.git.path;
  });
  setup(async () => {
    repository = await createRepository(gitPath);
    await repository.commit('a', 'A');
  });
  teardown(async () => {
    await repository.remove();
  });

  test('loads the log although a branch points to a missing object (staleBranchBreaksLog)', async () => {
    await repository.commit('b', 'B');
    await fs.writeFile(path.join(repository.source.root, '.git', 'refs', 'heads', 'stale'), `${'1'.repeat(40)}\n`);
    const page = await loadCommits(repository.source, EMPTY_FILTERS, 0, 50);
    assert.deepStrictEqual(
      page.commits.map((commit) => commit.subject),
      ['B', 'A'],
    );
  });

  test('skips empty reverts instead of stopping (revertEmptyCommitStuck)', async () => {
    await repository.commit('b', 'B');
    await repository.commit('c', 'C');
    const log = (await repository.git('log', '--format=%H')).trim().split('\n');
    const [c, b] = log;
    assert.ok(c && b);
    await repository.git('revert', '--no-edit', b);
    // B is reverted already: its revert is empty, C is reverted for real.
    const skipped = await revertCommits(repository.source, [c, b]);
    assert.strictEqual(skipped, 1);
    const state = await repository.git('status', '--porcelain=v1', '--untracked-files=no');
    assert.strictEqual(state.trim(), '');
    await assert.rejects(fs.stat(path.join(repository.source.root, '.git', 'sequencer')));
    const single = await revertCommits(repository.source, [b]);
    assert.strictEqual(single, 1);
  });

  test('counts only the branches switched to as recent (recentBranchesIncludesFromBranch)', async () => {
    await repository.git('checkout', '-q', '-b', 'feature1');
    await repository.git('checkout', '-q', '-b', 'feature2');
    await repository.git('checkout', '-q', '-b', 'test/feature3');
    assert.deepStrictEqual(await recentBranches(repository.source, 10), ['test/feature3', 'feature2', 'feature1']);
  });

  test('does not delete a branch that differs in case only (worktreeCaseBranchDeleted)', async () => {
    await repository.git('branch', 'Feature');
    const directory = path.join(os.tmpdir(), `git4code-worktree-${Date.now()}`);
    await assert.rejects(addWorktree(repository.source, directory, { create: 'feature' }));
    const branches = (await repository.git('branch', '--format=%(refname:short)')).trim().split('\n').sort();
    assert.deepStrictEqual(branches, ['Feature', 'main']);
  });
});

suite('Conflict sides (0.2.1)', () => {
  test('Yours and Theirs show which side deleted the file, swapped during a rebase', () => {
    const deletedByThem = 15;
    const bothModified = 18;
    assert.deepStrictEqual(conflictSides(bothModified, false), { yours: true, theirs: true });
    assert.deepStrictEqual(conflictSides(deletedByThem, false), { yours: true, theirs: false });
    assert.deepStrictEqual(conflictSides(deletedByThem, true), { yours: false, theirs: true });
  });
});

suite('Annotate names (0.2.1)', () => {
  test('shortens names as ShortNameType does, the last name by default in the original', () => {
    assert.strictEqual(shortName('Alice Example', 'lastname'), 'Example');
    assert.strictEqual(shortName('Alice Example', 'firstname'), 'Alice');
    assert.strictEqual(shortName('Alice  Example', 'initials'), 'AE');
    assert.strictEqual(shortName('Alice Example', 'full'), 'Alice Example');
    assert.strictEqual(shortName('Alice Example', 'email', 'alice@example.com'), 'alice@example.com');
    assert.strictEqual(shortName('alice.example@example.com', 'lastname'), 'Example');
    assert.strictEqual(shortName('Vasya <vasya.pupkin@example.com> Pupkin', 'full'), 'Vasya Pupkin');
  });
});

suite('Operations in progress (0.2.1)', () => {
  let gitPath: string;
  let repository: Awaited<ReturnType<typeof createRepository>>;

  suiteSetup(async () => {
    const api = await getGitApi();
    assert.ok(api);
    gitPath = api.git.path;
  });
  setup(async () => {
    // main and other change the same file: merging, rebasing or cherry-picking stops with a conflict.
    repository = await createRepository(gitPath);
    await repository.commit('f', 'Base');
    await repository.git('checkout', '-q', '-b', 'other');
    await repository.commit('f', 'Other');
    await repository.git('checkout', '-q', 'main');
    await repository.commit('f', 'Main');
  });
  teardown(async () => {
    await repository.remove();
  });

  const fails = (promise: Promise<unknown>): Promise<void> =>
    promise.then(
      () => assert.fail('expected a conflict'),
      () => undefined,
    );

  test('names a merge in progress and its branches (widgetIgnoresOperation)', async () => {
    assert.strictEqual(await operationInProgress(repository.source), undefined);
    await fails(repository.git('merge', 'other'));
    assert.deepStrictEqual(await operationInProgress(repository.source), { kind: 'merge' });
    const context = await conflictContext(repository.source, false);
    assert.deepStrictEqual(context, {
      yours: 'main',
      theirs: 'other',
      description: 'Merging branch other into branch main',
    });
  });

  test('names the rebased branch, the onto branch and the stopped commit', async () => {
    await fails(repository.git('rebase', 'other'));
    assert.deepStrictEqual(await operationInProgress(repository.source), { kind: 'rebase', branch: 'main' });
    const onto = (await repository.git('rev-parse', '--short=8', 'other')).trim();
    const stopped = (await repository.git('rev-parse', '--short=8', 'main')).trim();
    const context = await conflictContext(repository.source, true);
    assert.strictEqual(context.yours, 'main');
    assert.strictEqual(context.theirs, 'other');
    assert.strictEqual(
      context.description,
      `Rebasing branch main onto branch other, revision ${onto}. Current commit ${stopped} made by Test: Main`,
    );
  });

  test('names a cherry-pick side "cherry-pick"', async () => {
    await fails(repository.git('cherry-pick', 'other'));
    assert.deepStrictEqual(await operationInProgress(repository.source), { kind: 'cherryPick' });
    const picked = (await repository.git('rev-parse', '--short=8', 'other')).trim();
    const context = await conflictContext(repository.source, false);
    assert.deepStrictEqual(context, {
      yours: 'main',
      theirs: 'cherry-pick',
      description: `Conflicts during cherry-picking commit ${picked} made by Test: Other`,
    });
  });
});

suite('Rejected push (0.2.1)', () => {
  test('tells a push that needs an update from one a hook refused', () => {
    const failure = (stderr: string): GitExecError => new GitExecError(['push'], 1, stderr);
    assert.ok(isRejectedPush(failure(' ! [rejected]        main -> main (fetch first)\nerror: failed to push')));
    assert.ok(isRejectedPush(failure(' ! [rejected]        main -> main (non-fast-forward)')));
    assert.ok(!isRejectedPush(failure(' ! [remote rejected] main -> main (pre-receive hook declined)')));
    assert.ok(!isRejectedPush(new Error('fatal: unable to access')));
  });
});
