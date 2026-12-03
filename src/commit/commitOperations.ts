import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { type GitSource, nulSeparated, PATHSPEC_FROM_STDIN, runGit } from '../git/exec';
import type { ChangeItem } from '../shared/commitProtocol';
import { Strings } from '../strings';

export interface CommitRequest {
  gitPath: string;
  root: string;
  /** Files to commit. May be empty with `amend` to change only the message. */
  items: readonly ChangeItem[];
  message: string;
  amend: boolean;
}

/** The paths a commit of the selection stages (added or modified) and removes from the index. */
async function stagingPaths(
  root: string,
  items: readonly ChangeItem[],
): Promise<{ toAdd: string[]; toRemove: string[] }> {
  const toAdd = new Set<string>();
  const toRemove = new Set<string>();
  for (const item of items) {
    if (item.kind === 'deleted') {
      toRemove.add(item.path);
    } else {
      toAdd.add(item.path);
    }
    if (item.originalPath) {
      toRemove.add(item.originalPath);
    }
  }
  // A selected file that is gone from the disk by now is committed as a deletion.
  for (const file of toAdd) {
    const exists = await fs.lstat(path.join(root, file)).then(
      () => true,
      () => false,
    );
    if (!exists) {
      toAdd.delete(file);
      toRemove.add(file);
    }
  }
  for (const file of toAdd) {
    toRemove.delete(file);
  }
  return { toAdd: [...toAdd], toRemove: [...toRemove] };
}

async function hasHead(source: GitSource): Promise<boolean> {
  try {
    await runGit(source, ['rev-parse', '-q', '--verify', 'HEAD']);
    return true;
  } catch {
    return false;
  }
}

/**
 * Commits exactly the given files, like the commit dialog of the original (GitCheckinEnvironment.stageAndCommit with
 * GitResetAddStagingAreaStateManager): the current content of the selected files is committed, whatever is staged
 * for other files is not committed and stays staged.
 *
 * Instead of resetting the excluded staged changes and adding them back afterwards, the commit is built in a copy of
 * the index (GIT_INDEX_FILE): the copy is set to HEAD, the selection is staged in it, and a plain `git commit` runs on
 * it. That works the same during a merge, cherry-pick, revert or rebase, where git refuses `commit --only`. Afterwards
 * only the committed paths of the real index are set to the new HEAD, so the staged state of all other files is
 * exactly as it was. A failed commit leaves the real index untouched.
 */
export async function commitFiles(request: CommitRequest): Promise<void> {
  const { gitPath, root, items, message, amend } = request;
  const source: GitSource = { gitPath, root };

  // validateNoUnmerged of the original.
  if ((await runGit(source, ['ls-files', '--unmerged', '-z'])) !== '') {
    throw new Error(Strings.commitWithUnmergedPaths);
  }
  const { toAdd, toRemove } = await stagingPaths(root, items);

  const index = path.resolve(root, (await runGit(source, ['rev-parse', '--git-path', 'index'])).trim());
  // Next to the real index, so that a split index finds its shared index file.
  const commitIndex = `${index}.git4code-${process.pid}-${Date.now()}`;
  const onCommitIndex = { env: { GIT_INDEX_FILE: commitIndex } };
  const messageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-'));
  try {
    // The copy keeps the file stat data, so git does not have to hash every file again.
    // Without an index file (nothing staged yet in a new repository) git starts with an empty index.
    await fs.copyFile(index, commitIndex).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    });
    // 1. Nothing but the selection is committed. Unlike `git reset`, read-tree keeps MERGE_HEAD and the like.
    await runGit(
      source,
      (await hasHead(source)) ? ['read-tree', '-m', 'HEAD'] : ['read-tree', '--empty'],
      onCommitIndex,
    );
    // 2. Stage the selection (GitFileUtils.stageForCommit).
    if (toRemove.length > 0) {
      await runGit(source, ['rm', '--cached', '-r', '-q', '--ignore-unmatch', ...PATHSPEC_FROM_STDIN], {
        ...onCommitIndex,
        input: nulSeparated(toRemove),
      });
    }
    if (toAdd.length > 0) {
      await runGit(source, ['add', '-A', '-f', ...PATHSPEC_FROM_STDIN], {
        ...onCommitIndex,
        input: nulSeparated(toAdd),
      });
    }
    // 3. A plain commit of that index.
    const messageFile = path.join(messageDir, 'COMMIT_MSG');
    await fs.writeFile(messageFile, message, 'utf8');
    await runGit(
      source,
      [
        // The message file is UTF-8 (the original writes it in the commit encoding; Node has no encoders for others).
        '-c',
        'i18n.commitEncoding=UTF-8',
        'commit',
        '-F',
        messageFile,
        // Keep lines that start with '#': they are text here, not comments.
        '--cleanup=whitespace',
        ...(amend ? ['--amend'] : []),
      ],
      onCommitIndex,
    );
  } finally {
    await fs.rm(commitIndex, { force: true });
    await fs.rm(messageDir, { recursive: true, force: true });
  }
  // 4. The committed paths of the real index now match the new HEAD; the rest stays as it was.
  const committed = [...toAdd, ...toRemove];
  if (committed.length > 0) {
    await runGit(source, ['reset', '-q', ...PATHSPEC_FROM_STDIN], { input: nulSeparated(committed) });
  }
}

/** Which of the paths exist in HEAD. */
async function pathsInHead(source: GitSource, paths: readonly string[]): Promise<Set<string>> {
  if (paths.length === 0) {
    return new Set();
  }
  const output = await runGit(source, ['cat-file', '--batch-check'], {
    input: paths.map((file) => `HEAD:${file}\n`).join(''),
  });
  const lines = output.split('\n');
  return new Set(paths.filter((_, index) => !(lines[index] ?? '').endsWith(' missing')));
}

/**
 * Rollback: restores the selected tracked files to their state in HEAD.
 * Added files leave the index but stay on disk (they become unversioned), unversioned files are left alone.
 */
export async function rollbackFiles(gitPath: string, root: string, items: readonly ChangeItem[]): Promise<void> {
  const source: GitSource = { gitPath, root };
  const errors: string[] = [];
  // Like GitRollbackEnvironment: every group runs, the errors are collected.
  const run = async (args: string[], paths: readonly string[]): Promise<void> => {
    if (paths.length === 0) {
      return;
    }
    try {
      await runGit(source, [...args, ...PATHSPEC_FROM_STDIN], { input: nulSeparated(paths) });
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  };

  const conflicts = items.filter((item) => item.kind === 'conflict').map((item) => item.path);
  const conflictsInHead = await pathsInHead(source, conflicts);
  const renamed = items.filter((item) => item.kind === 'renamed');

  // NEW in the original: leaves the index, stays on disk. A conflict without a HEAD revision counts as new.
  await run(
    ['rm', '--cached', '-q', '-f'],
    [
      ...items.filter((item) => item.kind === 'added').map((item) => item.path),
      ...conflicts.filter((file) => !conflictsInHead.has(file)),
    ],
  );
  // MOVED: the new path is removed, the old one is restored below.
  await run(
    ['rm', '-q', '-f'],
    renamed.map((item) => item.path),
  );
  await run(
    ['checkout', 'HEAD'],
    [
      ...renamed.flatMap((item) => (item.originalPath ? [item.originalPath] : [])),
      ...items.filter((item) => item.kind === 'modified' || item.kind === 'deleted').map((item) => item.path),
      ...conflicts.filter((file) => conflictsInHead.has(file)),
    ],
  );
  if (errors.length > 0) {
    throw new Error(errors.join('\n'));
  }
}
