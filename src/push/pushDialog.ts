import * as path from 'node:path';
import * as vscode from 'vscode';
import { runGit, type GitSource } from '../git/exec';
import { commitsInRange, isProtectedBranch } from '../git/operations';
import { isValidRefName } from '../git/refNames';
import { revisionUri } from '../git/revisionUri';
import { loadCommitDetails, resolveCommit } from '../log/logLoader';
import { isHash, shortHash } from '../shared/hash';
import type { CommitFile } from '../shared/logProtocol';
import type { PushFromWebview, PushState, PushToWebview } from '../shared/pushProtocol';
import { OperationStrings, PushStrings, Strings } from '../strings';
import type { API, ForcePushMode, Repository } from '../typings/git';
import { errorText } from '../util/ui';
import { escapeHtml, webviewHtml, webviewOptions } from '../util/webviewHtml';

/** ForcePushMode.ForceWithLease; the const enum of the API typings cannot be imported as a value. */
const FORCE_WITH_LEASE = 1 as unknown as ForcePushMode;
/** The dialog lists at most this many commits. */
const MAX_COMMITS = 500;

/**
 * What a push of HEAD to `<remote>/<target>` would send: the commits the remote branch does not have,
 * or for a branch that is new on the remote the commits no branch of the remote has.
 */
export async function pushPreview(
  source: GitSource,
  remote: string,
  target: string,
  limit: number,
): Promise<Pick<PushState, 'commits' | 'isNew' | 'more'>> {
  const remoteRef = `refs/remotes/${remote}/${target}`;
  const isNew = (await resolveCommit(source, remoteRef)) === undefined;
  const range = isNew ? ['HEAD', '--not', `--remotes=${remote}`] : [`${remoteRef}..HEAD`];
  const commits = await commitsInRange(source, range, limit + 1);
  return { commits: commits.slice(0, limit), isNew, more: commits.length > limit };
}

function body(): string {
  const text = (value: string): string => escapeHtml(value);
  return `
  <div class="header">
    <span id="branch" class="branch"></span>
    <span class="codicon codicon-arrow-right"></span>
    <select id="remote" aria-label="${text(PushStrings.remote)}"></select>
    <span>:</span>
    <input id="target" type="text" spellcheck="false" aria-label="${text(PushStrings.targetBranch)}">
    <span id="new" class="marker" hidden>${text(OperationStrings.newBranchMarker)}</span>
    <span id="count" class="count"></span>
  </div>
  <div class="content">
    <div id="commits" class="list" tabindex="0" role="listbox"></div>
    <div id="files" class="list files" tabindex="0" role="listbox"></div>
  </div>
  <div class="footer">
    <label class="option"><input type="checkbox" id="tags"> ${text(PushStrings.pushTags)}</label>
    <span class="spacer"></span>
    <button id="push" class="primary">${text(Strings.push)}</button>
    <button id="force">${text(OperationStrings.forcePush)}</button>
    <button id="cancel">${text(PushStrings.cancel)}</button>
  </div>`;
}

/**
 * Vcs.Push (VcsPushDialog): the commits of the current branch that a push would send, the target on
 * the remote, the files of a commit, Push tags and Force Push. Opens as an editor tab.
 */
export function showPushDialog(api: API, extensionUri: vscode.Uri, repository: Repository): void {
  const head = repository.state.HEAD;
  const branch = head?.name;
  if (!branch) {
    void vscode.window.showWarningMessage(OperationStrings.pushDetached);
    return;
  }
  const remotes = repository.state.remotes.map((remote) => remote.name);
  if (remotes.length === 0) {
    void vscode.window.showWarningMessage(OperationStrings.noRemotes);
    return;
  }
  const upstream = head.upstream;
  const source: GitSource = { gitPath: api.git.path, root: repository.rootUri.fsPath };
  const name = path.basename(source.root);
  let remote = upstream?.remote ?? (remotes.includes('origin') ? 'origin' : (remotes[0] ?? ''));
  let target = upstream?.name ?? branch;

  const panel = vscode.window.createWebviewPanel(
    'git4code.push',
    OperationStrings.pushTitle(name),
    vscode.ViewColumn.Active,
    webviewOptions(extensionUri),
  );
  const post = (message: PushToWebview): void => {
    void panel.webview.postMessage(message);
  };

  const postState = async (): Promise<void> => {
    try {
      const preview = isValidRefName(target)
        ? await pushPreview(source, remote, target, MAX_COMMITS)
        : { commits: [], isNew: false, more: false };
      post({ type: 'state', state: { repository: name, branch, remotes, remote, target, ...preview } });
    } catch (error) {
      void vscode.window.showErrorMessage(`${Strings.pushFailed}: ${errorText(error)}`);
    }
  };

  const push = async (force: boolean, tags: boolean): Promise<void> => {
    if (!isValidRefName(target) || !remotes.includes(remote)) {
      return;
    }
    const targetName = `${remote}/${target}`;
    if (force) {
      const patterns = vscode.workspace
        .getConfiguration('git4code.push', repository.rootUri)
        .get<string[]>('protectedBranches', ['main', 'master']);
      if (isProtectedBranch(target, patterns)) {
        void vscode.window.showWarningMessage(OperationStrings.forcePushProtected(target));
        return;
      }
      const answer = await vscode.window.showWarningMessage(
        OperationStrings.forcePushConfirmation(branch, targetName),
        { modal: true },
        OperationStrings.forcePush,
      );
      if (answer !== OperationStrings.forcePush) {
        return;
      }
    }
    post({ type: 'busy', busy: true });
    try {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: PushStrings.pushing(targetName) },
        async () => {
          // A branch without tracked branch starts tracking the target, as the dialog of the original offers.
          await repository.push(remote, `${branch}:${target}`, !upstream, force ? FORCE_WITH_LEASE : undefined);
          if (tags) {
            // The Git API has no option for tags.
            await runGit(source, ['push', remote, '--tags']);
          }
        },
      );
      panel.dispose();
      void vscode.window.showInformationMessage(PushStrings.pushed(targetName));
    } catch (error) {
      post({ type: 'busy', busy: false });
      void vscode.window.showErrorMessage(`${Strings.pushFailed}: ${errorText(error)}`);
    } finally {
      await repository.status().catch(() => undefined);
    }
  };

  const showDiff = async (hash: string, file: CommitFile): Promise<void> => {
    const uri = (relativePath: string): vscode.Uri => vscode.Uri.file(path.join(source.root, relativePath));
    await vscode.commands.executeCommand(
      'vscode.diff',
      await revisionUri(api, source.root, uri(file.originalPath ?? file.path), `${hash}^`),
      await revisionUri(api, source.root, uri(file.path), hash),
      `${path.basename(file.path)} (${shortHash(hash)}^ ↔ ${shortHash(hash)})`,
    );
  };

  panel.webview.onDidReceiveMessage(async (message: PushFromWebview) => {
    switch (message.type) {
      case 'ready':
        await postState();
        break;
      case 'target':
        if (remotes.includes(message.remote)) {
          remote = message.remote;
        }
        target = message.target.trim();
        await postState();
        break;
      case 'files':
        if (isHash(message.hash)) {
          const details = await loadCommitDetails(source, message.hash).catch(() => undefined);
          post({ type: 'files', hash: message.hash, files: details?.files ?? [] });
        }
        break;
      case 'showDiff':
        if (isHash(message.hash)) {
          await showDiff(message.hash, message.file);
        }
        break;
      case 'push':
        if (remotes.includes(message.remote)) {
          remote = message.remote;
        }
        target = message.target.trim();
        await push(message.force, message.tags);
        break;
      case 'cancel':
        panel.dispose();
        break;
    }
  });
  panel.webview.html = webviewHtml(panel.webview, extensionUri, 'push', body());
}
