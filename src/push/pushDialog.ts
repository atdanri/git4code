import * as path from 'node:path';
import * as vscode from 'vscode';
import { updateBranch, type UpdateMethod } from '../branches/update';
import type { GitSource } from '../git/exec';
import { runNetworkGit } from '../git/networkErrors';
import { commitsInRange, hasUnmergedFiles, isProtectedBranch } from '../git/operations';
import { isValidRefName } from '../git/refNames';
import { revisionUri } from '../git/revisionUri';
import { loadCommitDetails, resolveCommit } from '../log/logLoader';
import { isHash, shortHash } from '../shared/hash';
import type { CommitFile } from '../shared/logProtocol';
import type { PushFromWebview, PushState, PushTags, PushToWebview } from '../shared/pushProtocol';
import { OperationStrings, PushStrings, Strings } from '../strings';
import type { API, Repository } from '../typings/git';
import { errorText } from '../util/ui';
import { escapeHtml, webviewHtml, webviewOptions } from '../util/webviewHtml';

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

export interface PushOptions {
  remote: string;
  /** The local branch. */
  branch: string;
  /** The branch on the remote. */
  target: string;
  setUpstream: boolean;
  /**
   * For a force push: the hash the remote branch had when the dialog showed it, '' if it did not exist.
   * The push is refused if the remote branch moved since (`--force-with-lease=<target>:<hash>`).
   */
  lease?: string;
  /** Tags pushed with the branch: all (`--tags`) or those of the pushed commits (`--follow-tags`). */
  tags: PushTags;
}

/**
 * Pushes a branch with full ref names (GitPushOperation). The Git API is used where it has the options,
 * because it brings its own credential prompt; tags and a lease together with upstream need an own git call.
 */
export async function pushBranch(
  repository: Pick<Repository, 'push' | 'pushRefWithLease'>,
  source: GitSource,
  options: PushOptions,
): Promise<void> {
  const { remote, branch, target, setUpstream, lease, tags } = options;
  const refspec = `refs/heads/${branch}:refs/heads/${target}`;
  if (!tags && lease === undefined) {
    await repository.push(remote, refspec, setUpstream);
    return;
  }
  const head = await resolveCommit(source, `refs/heads/${branch}`);
  // pushRefWithLease is missing in older versions of the Git extension and cannot expect a missing branch.
  if (!tags && !setUpstream && head && lease && typeof repository.pushRefWithLease === 'function') {
    await repository.pushRefWithLease(remote, target, head, lease);
    return;
  }
  await runNetworkGit(source, [
    'push',
    ...(lease === undefined ? [] : [`--force-with-lease=refs/heads/${target}:${lease}`]),
    ...(setUpstream ? ['--set-upstream'] : []),
    ...(tags === 'all' ? ['--tags'] : tags === 'follow' ? ['--follow-tags'] : []),
    remote,
    refspec,
  ]);
}

/**
 * Whether the remote refused the push because it has commits the branch lacks (GitPushRepoResult REJECTED_NO_FF,
 * "fetch first"). A refusal by a hook of the remote ("remote rejected") does not count.
 */
export function isRejectedPush(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const details = error as Error & { stderr?: unknown; stdout?: unknown };
  const text = [error.message, details.stderr, details.stdout].filter((part) => typeof part === 'string').join('\n');
  return /^\s*! \[rejected\]/m.test(text);
}

/** A failure whose text is complete as it is, shown without the "Push failed" prefix. */
class PushMessage extends Error {}

/**
 * GitRejectedPushUpdateDialog: asks whether to merge or rebase after a rejected push. With the setting
 * "Auto-update if push of the current branch was rejected" the update method of the settings is used silently.
 */
async function rejectedPushUpdateMethod(branch: string, scope: vscode.Uri): Promise<UpdateMethod | undefined> {
  const config = vscode.workspace.getConfiguration('git4code', scope);
  const method = config.get<string>('update.method', 'ask');
  if (config.get<boolean>('push.autoUpdateIfRejected', false) && (method === 'merge' || method === 'rebase')) {
    return method;
  }
  const answer = await vscode.window.showWarningMessage(
    PushStrings.rejectedTitle,
    { modal: true, detail: PushStrings.rejectedMessage(branch) },
    PushStrings.rejectedMerge,
    PushStrings.rejectedRebase,
  );
  return answer === PushStrings.rejectedMerge ? 'merge' : answer === PushStrings.rejectedRebase ? 'rebase' : undefined;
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
    <div id="files" class="list files tree" tabindex="0" role="tree"></div>
  </div>
  <div class="footer">
    <label class="option"><input type="checkbox" id="tags"> ${text(PushStrings.pushTags)}</label>
    <select id="tagMode" aria-label="${text(PushStrings.pushTags)}" disabled>
      <option value="all">${text(PushStrings.tagsAll)}</option>
      <option value="follow">${text(PushStrings.tagsCurrentBranch)}</option>
    </select>
    <span class="spacer"></span>
    <span class="split">
      <button id="push" class="primary">${text(Strings.push)}</button>
      <button id="pushMenu" class="primary arrow" aria-label="${text(PushStrings.moreActions)}" aria-haspopup="menu"
        aria-expanded="false"><span class="codicon codicon-chevron-down"></span></button>
      <div id="pushOptions" class="menu" role="menu" hidden>
        <button id="force" class="menu-item" role="menuitem">${text(OperationStrings.forcePush)}</button>
      </div>
    </span>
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
  /** The remote branch as the dialog showed it: its hash is the lease of a force push. */
  let shown = { remote: '', target: '', hash: '' };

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
      shown = { remote, target, hash: (await resolveCommit(source, `refs/remotes/${remote}/${target}`)) ?? '' };
      post({ type: 'state', state: { repository: name, branch, remotes, remote, target, ...preview } });
    } catch (error) {
      void vscode.window.showErrorMessage(`${Strings.pushFailed}: ${errorText(error)}`);
    }
  };

  const push = async (force: boolean, tags: PushTags): Promise<void> => {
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
    const current = (await resolveCommit(source, `refs/remotes/${remote}/${target}`)) ?? '';
    const lease = shown.remote === remote && shown.target === target ? shown.hash : current;
    post({ type: 'busy', busy: true });
    try {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: PushStrings.pushing(targetName) },
        async () => {
          // Upstream is set only for a target that is new and a branch without tracked branch (GitPushTarget).
          const attempt = (): Promise<void> =>
            pushBranch(repository, source, {
              remote,
              branch,
              target,
              setUpstream: !upstream && current === '',
              lease: force ? lease : undefined,
              tags,
            });
          try {
            await attempt();
          } catch (error) {
            if (!isRejectedPush(error)) {
              throw error;
            }
            // GitPushOperation offers the update only for a normal push of the current branch to its tracked branch.
            if (force || upstream?.remote !== remote || upstream.name !== target) {
              throw new PushMessage(PushStrings.rejected(targetName));
            }
            const method = await rejectedPushUpdateMethod(branch, repository.rootUri);
            if (!method) {
              throw new PushMessage(PushStrings.rejected(targetName));
            }
            try {
              await updateBranch(
                repository,
                source,
                { remote, ref: `refs/remotes/${remote}/${target}` },
                method,
                OperationStrings.updateProject,
              );
            } catch (updateError) {
              throw new PushMessage(
                (await hasUnmergedFiles(source).catch(() => false))
                  ? PushStrings.rejectedAndConflicts
                  : `${PushStrings.rejectedAndFailed}: ${errorText(updateError)}`,
              );
            }
            await attempt();
          }
        },
      );
      panel.dispose();
      void vscode.window.showInformationMessage(PushStrings.pushed(targetName));
    } catch (error) {
      post({ type: 'busy', busy: false });
      void vscode.window.showErrorMessage(
        error instanceof PushMessage ? error.message : `${Strings.pushFailed}: ${errorText(error)}`,
      );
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
