import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execGit, nulSeparated, PATHSPEC_FROM_STDIN } from '../git/exec';
import type { ChangeItem } from '../shared/commitProtocol';

export interface CommitRequest {
  gitPath: string;
  root: string;
  /** Files to commit. May be empty with `amend` to change only the message. */
  items: readonly ChangeItem[];
  message: string;
  amend: boolean;
}

async function isMerging(gitPath: string, root: string): Promise<boolean> {
  try {
    await execGit(gitPath, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: root });
    return true;
  } catch {
    return false;
  }
}

/**
 * Commits exactly the given files, like the commit dialog of the original (GitCheckinEnvironment):
 * the current content of the selected files is committed, whatever is staged for other files stays staged.
 */
export async function commitFiles(request: CommitRequest): Promise<void> {
  const { gitPath, root, items } = request;
  const run = (args: string[], input?: string): Promise<string> => execGit(gitPath, args, { cwd: root, input });

  const unversioned = items.filter((item) => item.kind === 'unversioned').map((item) => item.path);
  if (unversioned.length > 0) {
    await run(['add', ...PATHSPEC_FROM_STDIN], nulSeparated(unversioned));
  }

  try {
    await commitStaged(request);
  } catch (error) {
    // A failed commit (a hook, an empty message) leaves the unversioned files as they were.
    if (unversioned.length > 0) {
      await run(['rm', '--cached', '-q', '--ignore-unmatch', ...PATHSPEC_FROM_STDIN], nulSeparated(unversioned)).catch(
        () => undefined,
      );
    }
    throw error;
  }
}

/** The commit itself, after the unversioned files of the selection were added. */
async function commitStaged(request: CommitRequest): Promise<void> {
  const { gitPath, root, items, message, amend } = request;
  const run = (args: string[], input?: string): Promise<string> => execGit(gitPath, args, { cwd: root, input });
  const paths = items.flatMap((item) => (item.originalPath ? [item.originalPath, item.path] : [item.path]));
  const messageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-'));
  try {
    const messageFile = path.join(messageDir, 'COMMIT_MSG');
    await fs.writeFile(messageFile, message, 'utf8');
    // Keep lines that start with '#': they are text here, not comments.
    const args = ['commit', '-F', messageFile, '--cleanup=whitespace', ...(amend ? ['--amend'] : [])];

    if (await isMerging(gitPath, root)) {
      // Git does not allow a partial commit during a merge: stage the selection and commit the index.
      if (paths.length > 0) {
        await run(['add', '-A', ...PATHSPEC_FROM_STDIN], nulSeparated(paths));
      }
      await run(args);
    } else if (paths.length > 0) {
      await run([...args, '--only', ...PATHSPEC_FROM_STDIN], nulSeparated(paths));
    } else {
      await run([...args, '--only']);
    }
  } finally {
    await fs.rm(messageDir, { recursive: true, force: true });
  }
}

/**
 * Rollback: restores the selected tracked files to their state in HEAD.
 * Added files leave the index but stay on disk (they become unversioned), unversioned files are left alone.
 */
export async function rollbackFiles(gitPath: string, root: string, items: readonly ChangeItem[]): Promise<void> {
  const run = (args: string[], paths: string[]): Promise<string> =>
    execGit(gitPath, [...args, ...PATHSPEC_FROM_STDIN], { cwd: root, input: nulSeparated(paths) });

  const added = items.filter((item) => item.kind === 'added').map((item) => item.path);
  if (added.length > 0) {
    await run(['rm', '--cached', '-q', '-f'], added);
  }

  const renamed = items.filter((item) => item.kind === 'renamed');
  if (renamed.length > 0) {
    await run(
      ['rm', '-q', '-f'],
      renamed.map((item) => item.path),
    );
  }

  const restore = [
    ...renamed.flatMap((item) => (item.originalPath ? [item.originalPath] : [])),
    ...items
      .filter((item) => item.kind === 'modified' || item.kind === 'deleted' || item.kind === 'conflict')
      .map((item) => item.path),
  ];
  if (restore.length > 0) {
    await run(['checkout', 'HEAD'], restore);
  }
}
