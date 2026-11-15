import * as path from 'node:path';
import * as vscode from 'vscode';
import { Strings } from '../strings';
import type { API, Repository } from '../typings/git';
import { errorText } from '../util/ui';

export interface RepositoryFile {
  repository: Repository;
  uri: vscode.Uri;
  /** Path relative to the repository root, with forward slashes. */
  relativePath: string;
}

/** The file an action applies to (context menu argument, else the active editor) with its repository. */
export function repositoryFile(api: API, uri: vscode.Uri | undefined): RepositoryFile | undefined {
  const file = uri ?? vscode.window.activeTextEditor?.document.uri;
  if (file?.scheme !== 'file') {
    return undefined;
  }
  const repository = api.getRepository(file);
  if (!repository) {
    void vscode.window.showWarningMessage(Strings.noRepository);
    return undefined;
  }
  return {
    repository,
    uri: file,
    relativePath: path.relative(repository.rootUri.fsPath, file.fsPath).split(path.sep).join('/'),
  };
}

/**
 * The files and folders a command from a context menu applies to. The Explorer passes the clicked
 * resource and, as second argument, all selected resources; on the empty area of a workspace with
 * several folders it passes an empty object. Without arguments the file of the active editor counts.
 */
export function targetUris(clicked: unknown, selected?: unknown): vscode.Uri[] {
  const all = Array.isArray(selected)
    ? selected.filter((entry): entry is vscode.Uri => entry instanceof vscode.Uri)
    : [];
  if (all.length > 0) {
    return all;
  }
  if (clicked instanceof vscode.Uri) {
    return [clicked];
  }
  const active = vscode.window.activeTextEditor?.document.uri;
  return active?.scheme === 'file' ? [active] : [];
}

/** Git.Add: schedules the files and folders for addition (stages them). */
export async function addFiles(api: API, uris: readonly vscode.Uri[]): Promise<void> {
  const byRepository = new Map<Repository, string[]>();
  for (const uri of uris) {
    const repository = uri.scheme === 'file' ? api.getRepository(uri) : null;
    if (repository) {
      byRepository.set(repository, [...(byRepository.get(repository) ?? []), uri.fsPath]);
    }
  }
  if (byRepository.size === 0) {
    void vscode.window.showWarningMessage(Strings.noRepository);
    return;
  }
  try {
    for (const [repository, paths] of byRepository) {
      await repository.add(paths);
    }
  } catch (error) {
    const detail = errorText(error);
    void vscode.window.showErrorMessage(`${Strings.addFailed}: ${detail}`);
  }
}

/** CopyPathFromRepositoryRootProvider: copies the paths of the files relative to their repository root. */
export async function copyPathFromRepositoryRoot(api: API, uris: readonly vscode.Uri[]): Promise<void> {
  const paths = uris.flatMap((uri) => repositoryFile(api, uri)?.relativePath ?? []);
  if (paths.length > 0) {
    await vscode.env.clipboard.writeText(paths.join('\n'));
  }
}
