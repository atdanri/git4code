import * as vscode from 'vscode';
import type { API, GitExtension, Repository } from '../typings/git';
import type { GitSource } from './exec';

/**
 * Access to the built-in Git extension. Repositories, status and events come from here;
 * own git calls (see exec.ts) are only for what this API does not offer.
 */
export async function getGitApi(): Promise<API | undefined> {
  const extension = vscode.extensions.getExtension<GitExtension>('vscode.git');
  if (!extension) {
    return undefined;
  }
  const exports = extension.isActive ? extension.exports : await extension.activate();
  return exports.enabled ? exports.getAPI(1) : undefined;
}

/**
 * The repository an action applies to: the one that contains the active editor's file,
 * else the only open repository. Returns undefined if that is ambiguous or there is none.
 */
export function currentRepository(api: API): Repository | undefined {
  const activeUri = vscode.window.activeTextEditor?.document.uri;
  if (activeUri) {
    const repository = api.getRepository(activeUri);
    if (repository) {
      return repository;
    }
  }
  return api.repositories.length === 1 ? api.repositories[0] : undefined;
}

/** The repository of the active file, the only one, or the one the user picks from a list. */
export async function pickRepository(api: API, title: string): Promise<Repository | undefined> {
  const repository = currentRepository(api);
  if (repository) {
    return repository;
  }
  if (api.repositories.length === 0) {
    void vscode.window.showWarningMessage('No Git repository found in the workspace.');
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    api.repositories.map((candidate) => ({
      label: candidate.rootUri.fsPath.split(/[\\/]/).pop() ?? candidate.rootUri.fsPath,
      description: candidate.state.HEAD?.name,
      repository: candidate,
    })),
    { title: title.replace('…', '') },
  );
  return picked?.repository;
}

/**
 * Identifies a repository. vscode.git hands out a new wrapper object on every access (`repositories`,
 * `getRepository`, the open and close events), so repositories must never be compared or keyed by object identity.
 */
export function repositoryKey(repository: Repository): string {
  return repository.rootUri.toString();
}

export function sameRepository(a: Repository | null | undefined, b: Repository | null | undefined): boolean {
  return !!a && !!b && repositoryKey(a) === repositoryKey(b);
}

/** Where own git calls for the repository run. */
export function gitSource(api: API, repository: Repository): GitSource {
  return { gitPath: api.git.path, root: repository.rootUri.fsPath };
}
