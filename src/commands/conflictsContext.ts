import * as vscode from 'vscode';
import type { API, Repository } from '../typings/git';

/** Context key that is set while a repository has files with conflicts; it shows "Resolve Conflicts…" in menus. */
export const CONFLICTS_CONTEXT_KEY = 'git4code.hasConflicts';

/** Whether a repository has files with conflicts (GitResolveConflictsAction.update). */
export const hasConflicts = (api: API): boolean =>
  api.repositories.some((repository) => repository.state.mergeChanges.length > 0);

/** Keeps the context key `git4code.hasConflicts` up to date from the repository events of the Git extension. */
export function trackConflicts(api: API): vscode.Disposable {
  const listeners = new Map<Repository, vscode.Disposable>();
  const update = (): void => {
    void vscode.commands.executeCommand('setContext', CONFLICTS_CONTEXT_KEY, hasConflicts(api));
  };
  const watch = (repository: Repository): void => {
    listeners.get(repository)?.dispose();
    listeners.set(repository, repository.state.onDidChange(update));
  };
  api.repositories.forEach(watch);
  update();
  const subscriptions = [
    api.onDidOpenRepository((repository) => {
      watch(repository);
      update();
    }),
    api.onDidCloseRepository((repository) => {
      listeners.get(repository)?.dispose();
      listeners.delete(repository);
      update();
    }),
  ];
  return new vscode.Disposable(() => {
    vscode.Disposable.from(...subscriptions, ...listeners.values()).dispose();
    listeners.clear();
  });
}
