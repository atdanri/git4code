import * as path from 'node:path';
import * as vscode from 'vscode';
import { runGit, type GitSource } from '../git/exec';
import { revisionUri } from '../git/revisionUri';
import { loadCommits, loadRefs } from '../log/logLoader';
import { shortHash } from '../shared/hash';
import { EMPTY_FILTERS, fullRefName, type LogCommit } from '../shared/logProtocol';
import { Strings } from '../strings';
import type { API } from '../typings/git';
import { errorText } from '../util/ui';

/** Compare with Revision offers this many revisions of the file. */
const MAX_REVISIONS = 500;

const dateTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });

interface FileTarget {
  uri: vscode.Uri;
  source: GitSource;
  /** Path relative to the repository root, with forward slashes. */
  relativePath: string;
}

/** The file an action applies to: the one given by a context menu, else the file of the active editor. */
function target(api: API, uri: vscode.Uri | undefined): FileTarget | undefined {
  const file = uri ?? vscode.window.activeTextEditor?.document.uri;
  if (file?.scheme !== 'file') {
    return undefined;
  }
  const repository = api.getRepository(file);
  if (!repository) {
    void vscode.window.showWarningMessage(Strings.noRepository);
    return undefined;
  }
  const root = repository.rootUri.fsPath;
  return {
    uri: file,
    source: { gitPath: api.git.path, root },
    relativePath: path.relative(root, file.fsPath).split(path.sep).join('/'),
  };
}

function fileRevisions(file: FileTarget, limit: number): Promise<LogCommit[]> {
  const filters = { ...EMPTY_FILTERS, branch: 'HEAD', paths: [file.relativePath], follow: true };
  return loadCommits(file.source, filters, 0, limit).then((page) => page.commits);
}

/** The path the file had in a revision of its history: before a rename it differs from the current one. */
async function pathInRevision(file: FileTarget, hash: string): Promise<string> {
  const output = await runGit(file.source, [
    'log',
    '--follow',
    '--format=%x00%H',
    '--name-only',
    'HEAD',
    '--',
    file.relativePath,
  ]);
  for (const entry of output.split('\0')) {
    const [entryHash, ...paths] = entry.split('\n').filter((line) => line !== '');
    if (entryHash === hash && paths[0] !== undefined) {
      return paths[0];
    }
  }
  return file.relativePath;
}

/** The file in a revision against the working tree; `revisionPath` is its path in that revision. */
async function diffWithLocal(
  api: API,
  file: FileTarget,
  ref: string,
  label: string,
  revisionPath = file.relativePath,
): Promise<void> {
  const title = `${path.basename(file.relativePath)} (${label} ↔ ${Strings.localRevision})`;
  const revision = vscode.Uri.file(path.join(file.source.root, revisionPath));
  await vscode.commands.executeCommand(
    'vscode.diff',
    await revisionUri(api, file.source.root, revision, ref),
    file.uri,
    title,
  );
}

/** Compare.SameVersion (Show Diff): the file against its HEAD revision. */
export async function showDiffWithHead(api: API, uri?: vscode.Uri): Promise<void> {
  const file = target(api, uri);
  if (file) {
    await diffWithLocal(api, file, 'HEAD', Strings.headRevision);
  }
}

/** Compare.Selected (Compare with Revision…): the file against one of its revisions. */
export async function compareWithRevision(api: API, uri?: vscode.Uri): Promise<void> {
  const file = target(api, uri);
  if (!file) {
    return;
  }
  // A file without history (untracked) has nothing to compare with: the list closes again.
  const cancel = new vscode.CancellationTokenSource();
  const items = fileRevisions(file, MAX_REVISIONS).then((commits) => {
    if (commits.length === 0) {
      cancel.cancel();
      void vscode.window.showInformationMessage(Strings.fileNotUnderGit);
    }
    return commits.map((commit) => ({
      label: commit.subject,
      description: `${shortHash(commit.hash)}  ${commit.author}  ${dateTimeFormat.format(commit.authorTime * 1000)}`,
      hash: commit.hash,
    }));
  });
  try {
    const picked = await vscode.window.showQuickPick(
      items,
      {
        title: Strings.compareWithRevisionTitle,
        placeHolder: path.basename(file.relativePath),
        matchOnDescription: true,
      },
      cancel.token,
    );
    if (picked) {
      const revisionPath = await pathInRevision(file, picked.hash);
      await diffWithLocal(api, file, picked.hash, shortHash(picked.hash), revisionPath);
    }
  } catch (error) {
    void vscode.window.showErrorMessage(`${Strings.cannotLoadRevisions}: ${errorText(error)}`);
  } finally {
    cancel.dispose();
  }
}

/** Git.CompareWithBranch (Compare with Branch or Tag…): the file against its version in a branch or tag. */
export async function compareWithBranch(api: API, uri?: vscode.Uri): Promise<void> {
  const file = target(api, uri);
  if (!file) {
    return;
  }
  const items = loadRefs(file.source).then(({ refs }) =>
    refs
      .filter((ref) => !ref.current)
      .map((ref) => ({
        label: `$(${ref.kind === 'tag' ? 'tag' : 'git-branch'}) ${ref.name}`,
        name: ref.name,
        ref: fullRefName(ref),
      })),
  );
  try {
    const picked = await vscode.window.showQuickPick(items, {
      title: Strings.compareWithBranchTitle,
      placeHolder: Strings.logBranchSearchPlaceholder,
    });
    if (picked) {
      await diffWithLocal(api, file, picked.ref, picked.name);
    }
  } catch (error) {
    void vscode.window.showErrorMessage(errorText(error));
  }
}

/** Show.Current.Revision: the last commit that changed the file. */
export async function showCurrentRevision(
  api: API,
  uri: vscode.Uri | undefined,
  selectInLog: (hash: string, root: string) => unknown,
): Promise<void> {
  const file = target(api, uri);
  if (!file) {
    return;
  }
  try {
    const [commit] = await fileRevisions(file, 1);
    if (!commit) {
      void vscode.window.showInformationMessage(Strings.fileNotUnderGit);
      return;
    }
    const when = dateTimeFormat.format(commit.authorTime * 1000);
    const text = `${shortHash(commit.hash)} ${commit.author}, ${when}: ${commit.subject}`;
    const answer = await vscode.window.showInformationMessage(text, Strings.logSelectInLog, Strings.copyRevisionNumber);
    if (answer === Strings.logSelectInLog) {
      selectInLog(commit.hash, file.source.root);
    } else if (answer === Strings.copyRevisionNumber) {
      await vscode.env.clipboard.writeText(commit.hash);
    }
  } catch (error) {
    void vscode.window.showErrorMessage(`${Strings.cannotLoadRevisions}: ${errorText(error)}`);
  }
}
