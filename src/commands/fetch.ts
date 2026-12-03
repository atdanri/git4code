import * as vscode from 'vscode';
import { BranchStrings, Strings } from '../strings';
import type { API } from '../typings/git';
import { errorText } from '../util/ui';

/**
 * Git.Fetch: fetches all remotes of all repositories, pruning deleted remote branches as the original does,
 * and reports the result in a notification.
 */
export async function fetchAllRemotes(api: API): Promise<void> {
  if (api.repositories.length === 0) {
    void vscode.window.showWarningMessage(Strings.noRepository);
    return;
  }
  const repositories = api.repositories.filter((repository) => repository.state.remotes.length > 0);
  if (repositories.length === 0) {
    void vscode.window.showWarningMessage(`${Strings.fetchFailed}: ${BranchStrings.noRemote}`);
    return;
  }

  const failures: string[] = [];
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: Strings.fetching }, async () => {
    const results = await Promise.allSettled(
      repositories.map((repository) => repository.fetch({ all: true, prune: true })),
    );
    for (const result of results) {
      if (result.status === 'rejected') {
        failures.push(errorText(result.reason));
      }
    }
  });

  if (failures.length > 0) {
    void vscode.window.showErrorMessage(`${Strings.fetchFailed}: ${failures.join('; ')}`);
  } else {
    void vscode.window.showInformationMessage(Strings.fetchSuccess);
  }
}
