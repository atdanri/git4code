import * as path from 'node:path';
import * as vscode from 'vscode';
import { repositoryKey } from '../git/gitApi';
import { revisionUri } from '../git/revisionUri';
import type { ChangeItem, CommitViewState, FromWebview, ToWebview } from '../shared/commitProtocol';
import { deleteConfirmation, filesCommitted, moreFiles, rollbackConfirmation, Strings } from '../strings';
import type { API, Repository } from '../typings/git';
import { errorText } from '../util/ui';
import { iconButton, webviewHtml, webviewOptions } from '../util/webviewHtml';
import { changesBelow, collectState, resolveChanges } from './commitModel';
import { commitFiles, rollbackFiles } from './commitOperations';
import { addRecentMessage, ignorePaths, type IgnoreTarget } from './ignore';

/** Key of the recent commit messages in the workspace state. */
const RECENT_MESSAGES = 'git4code.recentCommitMessages';

/**
 * The Commit tool window of the original (ChangesViewManager + ChangesViewCommitPanel):
 * changed files with checkboxes, commit message, Amend, Commit / Commit and Push.
 */
export class CommitViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'git4code.commitView';

  private view: vscode.WebviewView | undefined;
  private items = new Map<string, ChangeItem>();
  private readonly repositoryListeners = new Map<string, vscode.Disposable>();
  private readonly disposables: vscode.Disposable[] = [];
  private updateTimer: NodeJS.Timeout | undefined;
  /** Changes to include once the view shows its state: all of them, or the ones with these ids. */
  private pendingCheck: 'all' | string[] | undefined;
  /** Commit message to show once the view shows its state. */
  private pendingMessage: string | undefined;

  constructor(
    private readonly api: API,
    private readonly extensionUri: vscode.Uri,
    /** Vcs.Push for one repository. */
    private readonly pushDialog: (repository: Repository) => Promise<void>,
    /** Keeps the recent commit messages of the workspace. */
    private readonly storage: vscode.Memento,
  ) {
    for (const repository of api.repositories) {
      this.watch(repository);
    }
    this.disposables.push(
      api.onDidOpenRepository((repository) => {
        this.watch(repository);
        this.scheduleUpdate();
      }),
      api.onDidCloseRepository((repository) => {
        // The event hands out another object for the repository than the open event did.
        this.repositoryListeners.get(repositoryKey(repository))?.dispose();
        this.repositoryListeners.delete(repositoryKey(repository));
        this.scheduleUpdate();
      }),
    );
  }

  dispose(): void {
    clearTimeout(this.updateTimer);
    for (const disposable of [...this.repositoryListeners.values(), ...this.disposables]) {
      disposable.dispose();
    }
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = webviewOptions(this.extensionUri);
    view.webview.html = webviewHtml(view.webview, this.extensionUri, 'commit', this.body());
    view.webview.onDidReceiveMessage(
      (message: FromWebview) => void this.onMessage(message),
      undefined,
      this.disposables,
    );
    view.onDidChangeVisibility(
      () => {
        if (view.visible) {
          this.postState();
        }
      },
      undefined,
      this.disposables,
    );
    view.onDidDispose(
      () => {
        this.view = undefined;
      },
      undefined,
      this.disposables,
    );
  }

  /** CheckinProject (Commit…): shows the view and includes all changes. */
  async showAndIncludeAll(): Promise<void> {
    await this.showAndInclude('all');
  }

  /** CheckinFiles (Commit File…): shows the view and includes the files, or the changes below the folders. */
  async commitFile(uris: readonly vscode.Uri[]): Promise<void> {
    if (uris.length === 0) {
      void vscode.window.showWarningMessage(Strings.noRepository);
      return;
    }
    await this.updateStatus();
    const state = collectState(this.api);
    const targets = uris.map((uri) => uri.fsPath);
    const included = changesBelow([...state.changes, ...state.unversioned], targets);
    if (included.length === 0) {
      void vscode.window.showInformationMessage(Strings.noChangesToCommit);
      return;
    }
    await this.showAndInclude(included.map((item) => item.id));
  }

  /** Shows the view with the given commit message, e.g. `fixup! <subject>` (Git.Fixup.To.Commit). */
  async showWithMessage(message: string): Promise<void> {
    this.pendingMessage = message;
    await vscode.commands.executeCommand(`${CommitViewProvider.viewId}.focus`);
    if (this.view?.visible) {
      this.postState();
    }
  }

  private async showAndInclude(check: 'all' | string[]): Promise<void> {
    this.pendingCheck = check;
    await vscode.commands.executeCommand(`${CommitViewProvider.viewId}.focus`);
    if (this.view?.visible) {
      this.postState();
    }
  }

  async showDiff(ids: readonly string[]): Promise<void> {
    const items = this.resolve(ids);
    for (const item of items) {
      const uri = vscode.Uri.file(path.join(item.repo, item.path));
      const name = path.basename(item.path);
      const options: vscode.TextDocumentShowOptions = { preview: items.length === 1 };
      if (item.kind === 'unversioned') {
        await vscode.commands.executeCommand('vscode.open', uri, options);
      } else if (item.kind === 'deleted') {
        await vscode.commands.executeCommand(
          'vscode.open',
          await revisionUri(this.api, item.repo, uri, 'HEAD'),
          options,
          `${name} (${Strings.headRevision})`,
        );
      } else {
        const original = item.originalPath ? vscode.Uri.file(path.join(item.repo, item.originalPath)) : uri;
        await vscode.commands.executeCommand(
          'vscode.diff',
          // A new file has no HEAD revision.
          await revisionUri(this.api, item.repo, original, 'HEAD'),
          uri,
          `${name} (${Strings.headRevision} ↔ ${Strings.localRevision})`,
          options,
        );
      }
    }
  }

  async jumpToSource(ids: readonly string[]): Promise<void> {
    const items = this.resolve(ids).filter((item) => item.kind !== 'deleted');
    for (const item of items) {
      await vscode.window.showTextDocument(vscode.Uri.file(path.join(item.repo, item.path)), {
        preview: items.length === 1,
      });
    }
  }

  async rollback(ids: readonly string[]): Promise<void> {
    const items = this.resolve(ids).filter((item) => item.kind !== 'unversioned');
    if (items.length === 0) {
      return;
    }
    const shown = items.slice(0, 10).map((item) => item.path);
    const answer = await vscode.window.showWarningMessage(
      rollbackConfirmation(items.length),
      {
        modal: true,
        detail: [...shown, ...(items.length > shown.length ? [moreFiles(items.length - shown.length)] : [])].join('\n'),
      },
      Strings.rollback,
    );
    if (answer !== Strings.rollback) {
      return;
    }
    try {
      for (const [root, repositoryItems] of this.byRepository(items)) {
        await rollbackFiles(this.api.git.path, root, repositoryItems);
      }
    } catch (error) {
      void vscode.window.showErrorMessage(`${Strings.rollbackFailed}: ${errorText(error)}`);
    } finally {
      await this.refresh();
    }
  }

  /** ChangesView.DeleteUnversioned: moves the unversioned files to the trash. */
  async deleteUnversioned(ids: readonly string[]): Promise<void> {
    const items = this.resolve(ids).filter((item) => item.kind === 'unversioned');
    if (items.length === 0) {
      void vscode.window.showInformationMessage(Strings.deleteOnlyUnversioned);
      return;
    }
    const shown = items.slice(0, 10).map((item) => item.path);
    const answer = await vscode.window.showWarningMessage(
      deleteConfirmation(items.length),
      {
        modal: true,
        detail: [...shown, ...(items.length > shown.length ? [moreFiles(items.length - shown.length)] : [])].join('\n'),
      },
      Strings.moveToTrash,
    );
    if (answer !== Strings.moveToTrash) {
      return;
    }
    try {
      for (const item of items) {
        await vscode.workspace.fs.delete(vscode.Uri.file(path.join(item.repo, item.path)), { useTrash: true });
      }
    } catch (error) {
      void vscode.window.showErrorMessage(`${Strings.deleteTitle}: ${errorText(error)}`);
    } finally {
      await this.refresh();
    }
  }

  /** Git.Ignore.File: adds the unversioned files to .gitignore or .git/info/exclude. */
  async ignore(ids: readonly string[]): Promise<void> {
    const items = this.resolve(ids).filter((item) => item.kind === 'unversioned');
    if (items.length === 0) {
      void vscode.window.showInformationMessage(Strings.ignoreOnlyUnversioned);
      return;
    }
    const picked = await vscode.window.showQuickPick<{ label: string; description: string; target: IgnoreTarget }>(
      [
        { label: '.gitignore', description: Strings.ignoreShared, target: 'gitignore' },
        { label: '.git/info/exclude', description: Strings.ignoreLocal, target: 'exclude' },
      ],
      { title: Strings.ignoreTitle },
    );
    if (!picked) {
      return;
    }
    try {
      for (const [root, repositoryItems] of this.byRepository(items)) {
        await ignorePaths(
          this.api.git.path,
          root,
          picked.target,
          repositoryItems.map((item) => item.path),
        );
      }
    } catch (error) {
      void vscode.window.showErrorMessage(`${Strings.ignoreTitle}: ${errorText(error)}`);
    } finally {
      await this.refresh();
    }
  }

  private recentMessages(): string[] {
    return this.storage.get<string[]>(RECENT_MESSAGES, []);
  }

  /** Commit Message History: replaces the commit message with one of the recent ones. */
  private async showMessageHistory(): Promise<void> {
    const recent = this.recentMessages();
    if (recent.length === 0) {
      void vscode.window.showInformationMessage(Strings.noMessageHistory);
      return;
    }
    const picked = await vscode.window.showQuickPick(
      recent.map((message) => {
        const [subject = '', ...body] = message.split('\n');
        return { label: subject, detail: body.join(' ').trim() || undefined, message };
      }),
      { title: Strings.messageHistory, matchOnDetail: true },
    );
    if (picked) {
      this.post({ type: 'message', text: picked.message });
    }
  }

  /**
   * ChangesView.Revert from files or folders: rolls back the changes of those files and below those folders,
   * in all repositories they touch.
   */
  async rollbackPath(uris: readonly vscode.Uri[]): Promise<void> {
    if (uris.length === 0) {
      void vscode.window.showWarningMessage(Strings.noRepository);
      return;
    }
    await this.updateStatus();
    const state = this.updateItems();
    const ids = changesBelow(
      state.changes,
      uris.map((uri) => uri.fsPath),
    ).map((item) => item.id);
    if (ids.length === 0) {
      void vscode.window.showInformationMessage(Strings.nothingToRollback);
      return;
    }
    await this.rollback(ids);
  }

  private watch(repository: Repository): void {
    this.repositoryListeners.get(repositoryKey(repository))?.dispose();
    this.repositoryListeners.set(
      repositoryKey(repository),
      repository.state.onDidChange(() => {
        this.scheduleUpdate();
      }),
    );
  }

  /** Repository events come in bursts; one update per burst is enough. */
  private scheduleUpdate(): void {
    clearTimeout(this.updateTimer);
    this.updateTimer = setTimeout(() => {
      this.postState();
    }, 100);
  }

  private post(message: ToWebview): void {
    void this.view?.webview.postMessage(message);
  }

  private postState(): void {
    if (!this.view?.visible) {
      return;
    }
    const state = this.updateItems();
    this.post({ type: 'state', state });
    if (this.pendingMessage !== undefined) {
      this.post({ type: 'message', text: this.pendingMessage });
      this.pendingMessage = undefined;
    }
    if (this.pendingCheck) {
      this.post(this.pendingCheck === 'all' ? { type: 'checkAll' } : { type: 'check', ids: this.pendingCheck });
      this.pendingCheck = undefined;
    }
  }

  /** Reads the changes of all repositories again; the view shows them with the next postState. */
  private updateItems(): CommitViewState {
    const state = collectState(this.api);
    this.items = new Map([...state.changes, ...state.unversioned].map((item) => [item.id, item]));
    return state;
  }

  /**
   * The state of vscode.git may lag behind the disk. Like ChangeListManager.invokeAfterUpdate in the original,
   * actions that work on the current changes wait for a fresh status first.
   */
  private async updateStatus(): Promise<void> {
    await Promise.allSettled(this.api.repositories.map((repository) => repository.status()));
  }

  /** The changes with the given ids, as the view last showed them. */
  changes(ids: readonly string[]): ChangeItem[] {
    return this.resolve(ids);
  }

  private resolve(ids: readonly string[]): ChangeItem[] {
    return ids.flatMap((id) => {
      const item = this.items.get(id);
      return item ? [item] : [];
    });
  }

  private byRepository(items: readonly ChangeItem[]): Map<string, ChangeItem[]> {
    const result = new Map<string, ChangeItem[]>();
    for (const item of items) {
      const list = result.get(item.repo);
      if (list) {
        list.push(item);
      } else {
        result.set(item.repo, [item]);
      }
    }
    return result;
  }

  private repository(root: string): Repository | undefined {
    return this.api.repositories.find((repository) => repository.rootUri.fsPath === root);
  }

  private async refresh(roots?: Iterable<string>): Promise<void> {
    const repositories = roots ? [...roots].flatMap((root) => this.repository(root) ?? []) : this.api.repositories;
    await Promise.allSettled(repositories.map((repository) => repository.status()));
    this.postState();
  }

  private async onMessage(message: FromWebview): Promise<void> {
    switch (message.type) {
      case 'ready':
        this.postState();
        break;
      case 'refresh':
        await this.refresh();
        break;
      case 'messageHistory':
        await this.showMessageHistory();
        break;
      case 'showDiff':
        await this.showDiff(message.ids);
        break;
      case 'jumpToSource':
        await this.jumpToSource(message.ids);
        break;
      case 'rollback':
        await this.rollback(message.ids);
        break;
      case 'amend':
        if (message.enabled) {
          await this.loadAmendMessage(message.ids);
        }
        break;
      case 'commit':
        await this.commit(message.ids, message.message, message.amend, message.push);
        break;
    }
  }

  /**
   * The message of the commit to amend (AmendCommitHandlerImpl.setAmendMessage): of the only repository, else of the
   * repositories of the included changes. Nothing is loaded when that is unknown.
   */
  private async loadAmendMessage(ids: readonly string[]): Promise<void> {
    const only = this.api.repositories.length === 1 ? this.api.repositories[0] : undefined;
    const roots = only ? [only.rootUri.fsPath] : [...this.byRepository(this.resolve(ids)).keys()];
    try {
      const messages: string[] = [];
      for (const root of roots) {
        const repository = this.repository(root);
        if (!repository) {
          throw new Error(Strings.noRepository);
        }
        messages.push((await repository.getCommit('HEAD')).message.trimEnd());
      }
      const message = [...new Set(messages)].join('\n');
      if (message.trim() !== '') {
        this.post({ type: 'message', text: message });
      }
    } catch {
      void vscode.window.showWarningMessage(Strings.amendMessageNotLoaded);
    }
  }

  /** The repository whose last commit a message-only amend changes: the only one, or the one the user picks. */
  private async amendRepository(): Promise<Repository | undefined> {
    const repositories = this.api.repositories;
    if (repositories.length <= 1) {
      return repositories[0];
    }
    const picked = await vscode.window.showQuickPick(
      repositories.map((repository) => ({
        label: path.basename(repository.rootUri.fsPath),
        description: repository.state.HEAD?.name,
        repository,
      })),
      { title: Strings.amendChooseRepository },
    );
    return picked?.repository;
  }

  private async commit(ids: readonly string[], message: string, amend: boolean, push: boolean): Promise<void> {
    await this.updateStatus();
    this.updateItems();
    const { items, missing } = resolveChanges(this.items, ids);
    if (missing > 0) {
      // Committing fewer files than the user checked (or, with Amend, only the message) would be a surprise.
      void vscode.window.showWarningMessage(Strings.changesOutdated);
      this.postState();
      return;
    }
    const byRepository = this.byRepository(items);
    if (byRepository.size === 0 && amend) {
      // Amend without files changes only the message of the last commit.
      const repository = await this.amendRepository();
      if (!repository) {
        return;
      }
      byRepository.set(repository.rootUri.fsPath, []);
    }
    if (byRepository.size === 0) {
      void vscode.window.showWarningMessage(Strings.errorNoChanges);
      return;
    }

    this.post({ type: 'busy', busy: true });
    try {
      for (const [root, repositoryItems] of byRepository) {
        await commitFiles({ gitPath: this.api.git.path, root, items: repositoryItems, message, amend });
      }
      this.post({ type: 'committed' });
      await this.storage.update(RECENT_MESSAGES, addRecentMessage(this.recentMessages(), message));
      void vscode.window.showInformationMessage(filesCommitted(items.length, message.split('\n', 1)[0] ?? ''));
    } catch (error) {
      void vscode.window.showErrorMessage(`${Strings.commitFailed}: ${errorText(error)}`);
      return;
    } finally {
      this.post({ type: 'busy', busy: false });
      await this.refresh(byRepository.keys());
    }

    if (push) {
      for (const root of byRepository.keys()) {
        await this.push(root);
      }
    }
  }

  /** Commit and Push: the Push dialog for the repository that was committed to. */
  private async push(root: string): Promise<void> {
    const repository = this.repository(root);
    if (repository) {
      await this.pushDialog(repository);
    }
  }

  private body(): string {
    return `
  <div class="toolbar" role="toolbar">
    ${iconButton('refresh', 'refresh', Strings.refresh)}
    ${iconButton('rollback', 'discard', Strings.rollbackEllipsis)}
    ${iconButton('showDiff', 'diff', Strings.showDiff)}
    <span class="separator"></span>
    ${iconButton('groupBy', 'list-tree', Strings.groupByDirectory)}
    ${iconButton('expandAll', 'expand-all', Strings.expandAll)}
    ${iconButton('collapseAll', 'collapse-all', Strings.collapseAll)}
  </div>
  <div id="tree" class="tree" tabindex="0" role="tree" aria-label="${Strings.changes}"></div>
  <div class="commit-area">
    <div class="commit-options">
      <label class="amend"><input type="checkbox" id="amend"> ${Strings.amend}</label>
      ${iconButton('messageHistory', 'history', Strings.messageHistory)}
    </div>
    <textarea id="message" placeholder="${Strings.commitMessagePlaceholder}" aria-label="${Strings.commitMessagePlaceholder}" spellcheck="false"></textarea>
    <div id="error" class="error" hidden></div>
    <div class="buttons">
      <button id="commit" class="primary">${Strings.commit}</button>
      <button id="commitAndPush">${Strings.commitAndPush}</button>
    </div>
  </div>`;
  }
}
