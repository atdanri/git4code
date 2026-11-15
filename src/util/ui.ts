import * as vscode from 'vscode';
import { OperationStrings } from '../strings';
import type { Repository } from '../typings/git';

/**
 * The message of an error, for a notification. Errors of the Git extension only say "Failed to execute git";
 * the reason is in their stderr, which is shown instead, without git's hints. Some failures, such as the
 * conflicts of a merge, are only reported on stdout.
 */
export function errorText(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const { stderr, stdout } = error as { stderr?: unknown; stdout?: unknown };
  const reason = gitOutput(stderr) || gitOutput(stdout);
  return reason === '' ? error.message : reason;
}

/** The lines of git's output that tell what happened, without empty lines and hints. */
function gitOutput(output: unknown): string {
  return typeof output === 'string'
    ? output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== '' && !line.startsWith('hint:'))
        .join('\n')
    : '';
}

/** A separator line in a quick pick, optionally with a label. */
export function separator(label = ''): vscode.QuickPickItem {
  return { label, kind: vscode.QuickPickItemKind.Separator };
}

/** Runs a task with a progress indicator in the status bar. */
export function withProgress<T>(title: string, task: () => Promise<T>): Thenable<T> {
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `${title}…` }, task);
}

/**
 * Runs a git operation: with progress in the status bar, reporting a failure in a notification,
 * and refreshing the state of the repository afterwards, whatever happened.
 */
export async function runOperation(title: string, repository: Repository, task: () => Promise<unknown>): Promise<void> {
  const name = title.replace('…', '');
  let failure: unknown;
  try {
    await withProgress(name, task);
  } catch (error) {
    failure = error;
  } finally {
    await repository.status().catch(() => undefined);
  }
  if (failure === undefined) {
    return;
  }
  // An operation that stopped on conflicts (merge, rebase, pull, unstash) offers to resolve them, as the original.
  if (repository.state.mergeChanges.length > 0) {
    const answer = await vscode.window.showErrorMessage(
      `${name}: ${errorText(failure)}`,
      OperationStrings.resolveConflicts,
    );
    if (answer === OperationStrings.resolveConflicts) {
      await vscode.commands.executeCommand('git4code.resolveConflicts');
    }
  } else {
    void vscode.window.showErrorMessage(`${name}: ${errorText(failure)}`);
  }
}
