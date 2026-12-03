/**
 * Saving local changes around an operation that needs a clean working tree (GitPreservingProcess with
 * GitStashChangesSaver): stash, run the operation, unstash.
 */
import { OperationStrings } from '../strings';
import { errorText } from '../util/ui';
import { runGit, type GitSource } from './exec';
import { hasUnmergedFiles, isRebaseInProgress } from './operations';

/** The hash of the newest stash, or undefined if there is none. */
async function newestStash(source: GitSource): Promise<string | undefined> {
  const output = await runGit(source, ['rev-parse', '--verify', '--quiet', 'refs/stash']).catch(() => '');
  return output.trim() || undefined;
}

/** Whether tracked files have staged or unstaged changes. Untracked files are left alone, as in the original. */
async function hasTrackedChanges(source: GitSource): Promise<boolean> {
  return (await runGit(source, ['status', '--porcelain', '--untracked-files=no'])).trim() !== '';
}

/** An error that adds a note about the saved changes to the reason the operation failed (if it failed). */
function withNote(failure: { error: unknown } | undefined, note: string): Error {
  return new Error(failure ? `${errorText(failure.error)}\n${note}` : note);
}

/**
 * Restores the stashed changes: `stash pop --index` keeps what was staged; if git cannot restore the index,
 * a plain pop follows. When the pop stops on conflicts, git keeps the stash and leaves the conflicts to resolve.
 */
async function restore(source: GitSource, operation: string): Promise<void> {
  for (const args of [
    ['stash', 'pop', '--index'],
    ['stash', 'pop'],
  ]) {
    try {
      await runGit(source, args);
      return;
    } catch (error) {
      if (await hasUnmergedFiles(source)) {
        throw withNote(undefined, OperationStrings.localChangesRestoredWithConflicts);
      }
      if (args.length === 2) {
        throw withNote({ error }, OperationStrings.localChangesNotRestored(operation));
      }
    }
  }
}

/**
 * Runs `task` with the local changes of tracked files stashed (`stash push -m`, without untracked files) and
 * restores them afterwards, also when the task failed. If the task stopped on conflicts, the changes stay in
 * the stash and the error says so. `operation` names the task in the stash message and in the error.
 */
export async function preserveLocalChanges<T>(
  source: GitSource,
  operation: string,
  task: () => Promise<T>,
): Promise<T> {
  let saved = false;
  if (await hasTrackedChanges(source)) {
    const before = await newestStash(source);
    await runGit(source, ['stash', 'push', '-m', `Git4Code: ${operation}`]);
    saved = (await newestStash(source)) !== before;
  }
  let failure: { error: unknown } | undefined;
  let result: T | undefined;
  try {
    result = await task();
  } catch (error) {
    failure = { error };
  }
  if (saved) {
    // As in GitUpdateProcess: if the operation left unmerged files, the local changes are not restored.
    if ((await hasUnmergedFiles(source)) || (await isRebaseInProgress(source))) {
      throw withNote(failure, OperationStrings.localChangesNotRestored(operation));
    }
    try {
      await restore(source, operation);
    } catch (error) {
      throw failure ? withNote(failure, errorText(error)) : error;
    }
  }
  if (failure) {
    throw failure.error;
  }
  return result as T;
}
