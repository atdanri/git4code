import * as path from 'node:path';
import * as vscode from 'vscode';
import type { GitSource } from '../git/exec';
import { gitSource, sameRepository } from '../git/gitApi';
import { revisionUri } from '../git/revisionUri';
import { isHash, shortHash } from '../shared/hash';
import { favoriteBranches } from '../branches/favorites';
import {
  fullRefName,
  LOG_PAGE_SIZE,
  parseRefName,
  type CommitFile,
  type LogCursor,
  type LogFilters,
  type LogFromWebview,
  type LogToWebview,
} from '../shared/logProtocol';
import { commitNotFound, Strings } from '../strings';
import type { API, Repository } from '../typings/git';
import { errorText } from '../util/ui';
import { webviewHtml, webviewOptions } from '../util/webviewHtml';
import { LogCommitActions } from './commitActions';
import {
  cherryPickedCommits,
  loadCombinedFiles,
  loadCommitDetails,
  loadCommits,
  loadContainingBranches,
  loadRefs,
  mergeRefs,
  mergeRepositoryPages,
  repositoryPaths,
  resolveCommit,
  type RepositoryPage,
} from './logLoader';
import { logViewBody } from './logViewHtml';

/** What shows the log: the view in the Git panel or an editor tab. */
interface LogHost {
  readonly webview: vscode.Webview;
  readonly visible: boolean;
}

/** The changed files of a selection are combined from at most this many commits. */
const MAX_COMBINED_COMMITS = 100;

/**
 * The Log tab of the Git tool window (VcsLogUi): branches tree, filters, commit table with graph,
 * changed files and details of the selected commit, for all repositories of the workspace or a chosen one.
 */
export class LogViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'git4code.logView';

  private view: LogHost | undefined;
  /** The repositories the log shows. */
  private repositories: Repository[] = [];
  /** Shows all repositories of the workspace and follows those that open and close; false: a fixed selection. */
  private allRepositories = true;
  private repositoryListeners: vscode.Disposable[] = [];
  /** State of the refs the webview has been told about. */
  private signature: string | undefined;
  private ready = false;
  /** user.name of the first repository, for the user filter "me". */
  private me: Promise<string> | undefined;
  private initQueue: Promise<void> = Promise.resolve();
  /** The git processes of the newest load and of the details of the selected commit; superseded ones are stopped. */
  private loadAbort: AbortController | undefined;
  private loadRequest: number | undefined;
  private detailsAbort: AbortController | undefined;
  /** Message for the webview as soon as it is ready. */
  private pending: LogToWebview | undefined;
  private changeTimer: NodeJS.Timeout | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  /** The actions of the context menu of a commit; they work on the repositories of this log. */
  readonly actions: LogCommitActions;

  constructor(
    private readonly api: API,
    private readonly extensionUri: vscode.Uri,
    /** Identifies this log in the context of its rows, so that commands reach the log they were invoked in. */
    readonly tabId = 'main',
  ) {
    this.actions = new LogCommitActions(api, {
      repositoryFor: (root) => this.repositoryFor(root),
      refresh: () => this.checkForChanges(),
    });
    this.disposables.push(
      api.onDidOpenRepository(() => {
        if (this.allRepositories) {
          // vscode.git opens the repositories of a workspace one after the other: one reload for all of them.
          this.setRepositories(api.repositories);
          this.scheduleCheck();
        }
      }),
      // A star changed: the tree shows it, the commits stay.
      favoriteBranches.onDidChange(() => void this.postInit()),
      api.onDidCloseRepository((repository) => {
        if (this.repositories.some((shown) => sameRepository(shown, repository))) {
          this.setRepositories(this.repositories.filter((other) => !sameRepository(other, repository)));
          this.scheduleCheck();
        }
      }),
    );
  }

  /** Checks for changes once a burst of events is over. */
  private scheduleCheck(): void {
    clearTimeout(this.changeTimer);
    this.changeTimer = setTimeout(() => void this.checkForChanges(), 300);
  }

  /** The repositories this log is limited to; undefined: all repositories of the workspace. */
  get shownRepositories(): readonly Repository[] | undefined {
    return this.allRepositories ? undefined : this.repositories;
  }

  /** The repository that has the ref (full name); asks if several of the shown repositories have it. */
  async repositoryWithRef(ref: string | undefined): Promise<Repository | undefined> {
    if (!ref) {
      return undefined;
    }
    const candidates: Repository[] = [];
    for (const repository of this.repositories) {
      if (await resolveCommit(this.sourceOf(repository), ref)) {
        candidates.push(repository);
      }
    }
    if (candidates.length < 2) {
      return candidates[0];
    }
    const picked = await vscode.window.showQuickPick(
      candidates.map((repository) => ({ label: path.basename(repository.rootUri.fsPath), repository })),
      { title: parseRefName(ref)?.name ?? ref },
    );
    return picked?.repository;
  }

  dispose(): void {
    clearTimeout(this.changeTimer);
    for (const disposable of [...this.repositoryListeners, ...this.disposables]) {
      disposable.dispose();
    }
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.attach(view);
    view.onDidChangeVisibility(
      () => {
        if (view.visible) {
          void this.checkForChanges();
        }
      },
      undefined,
      this.disposables,
    );
    view.onDidDispose(
      () => {
        this.view = undefined;
        this.ready = false;
      },
      undefined,
      this.disposables,
    );
  }

  /** Vcs.Log.OpenAnotherTab: shows this log in an editor tab. */
  attachPanel(panel: vscode.WebviewPanel): void {
    this.attach(panel);
    panel.onDidChangeViewState(
      () => {
        if (panel.visible) {
          void this.checkForChanges();
        }
      },
      undefined,
      this.disposables,
    );
  }

  /** Limits the log to these repositories; undefined: all repositories of the workspace. */
  useRepositories(repositories: readonly Repository[] | undefined): void {
    this.allRepositories = repositories === undefined;
    this.setRepositories(repositories ?? this.api.repositories);
  }

  private attach(host: LogHost): void {
    this.view = host;
    this.ready = false;
    host.webview.options = webviewOptions(this.extensionUri);
    host.webview.html = webviewHtml(host.webview, this.extensionUri, 'log', logViewBody(this.tabId));
    host.webview.onDidReceiveMessage(
      (message: LogFromWebview) => void this.onMessage(message),
      undefined,
      this.disposables,
    );
  }

  /** Vcs.Show.Log: shows the log of all repositories of the workspace. */
  async show(): Promise<void> {
    if (!this.allRepositories) {
      this.useRepositories(undefined);
      if (this.ready) {
        await this.postInit();
      }
    }
    await vscode.commands.executeCommand(`${LogViewProvider.viewId}.focus`);
  }

  /** Git.Log: shows the log of the given repository only, e.g. one outside of the workspace. */
  async showRepository(repository: Repository): Promise<void> {
    this.useRepositories([repository]);
    if (this.ready) {
      await this.postInit();
    }
    await vscode.commands.executeCommand(`${LogViewProvider.viewId}.focus`);
  }

  /** Select in Git Log: shows the log without filters and selects the commit. */
  async selectCommit(hash: string, root?: string): Promise<void> {
    await this.reveal(root === undefined ? undefined : vscode.Uri.file(root), { type: 'select', hash });
  }

  /** Vcs.ShowTabbedFileHistory (Show History): the commits of the current branch that changed the file or folder. */
  async showHistory(uri: vscode.Uri | undefined): Promise<void> {
    const file = uri ?? vscode.window.activeTextEditor?.document.uri;
    const repository = file?.scheme === 'file' ? this.api.getRepository(file) : undefined;
    if (!file || !repository) {
      void vscode.window.showWarningMessage(Strings.noRepository);
      return;
    }
    if (path.relative(repository.rootUri.fsPath, file.fsPath) === '') {
      await this.showRepositoryHistory(repository);
      return;
    }
    // Renames can only be followed for a single file. A file that no longer exists counts as a file.
    const isDirectory = await vscode.workspace.fs.stat(file).then(
      (stat) => (stat.type & vscode.FileType.Directory) !== 0,
      () => false,
    );
    await this.reveal(file, { type: 'history', path: file.fsPath.split(path.sep).join('/'), follow: !isDirectory });
  }

  /**
   * Show History on the root of a repository: the history of the whole repository on the current branch. Clears a
   * paths filter left over from the history of a file or folder.
   */
  async showRepositoryHistory(repository: Repository): Promise<void> {
    await this.reveal(repository.rootUri, { type: 'history', root: repository.rootUri.fsPath, follow: false });
  }

  /**
   * Shows the view, makes sure it includes the repository of the file, and sends the message once the webview can take
   * it.
   */
  private async reveal(file: vscode.Uri | undefined, message: LogToWebview): Promise<void> {
    const repository = file && this.api.getRepository(file);
    if (repository && !this.repositories.some((shown) => sameRepository(shown, repository))) {
      this.useRepositories(undefined);
      if (this.ready) {
        await this.postInit();
      }
    }
    if (this.ready) {
      this.post(message);
    } else {
      this.pending = message;
    }
    await vscode.commands.executeCommand(`${LogViewProvider.viewId}.focus`);
  }

  private setRepositories(repositories: readonly Repository[]): void {
    if (
      repositories.length === this.repositories.length &&
      repositories.every((r, index) => sameRepository(r, this.repositories[index]))
    ) {
      return;
    }
    for (const listener of this.repositoryListeners) {
      listener.dispose();
    }
    this.repositories = [...repositories];
    this.signature = undefined;
    this.me = undefined;
    this.repositoryListeners = repositories.map((repository) =>
      // State events also fire for every changed file; one check per burst is enough.
      repository.state.onDidChange(() => {
        this.scheduleCheck();
      }),
    );
  }

  /** The shown repository with the given root; without a root the first one. */
  private repositoryFor(root: string | undefined): Repository | undefined {
    return root === undefined
      ? this.repositories[0]
      : this.repositories.find((repository) => repository.rootUri.fsPath === root);
  }

  private sourceOf(repository: Repository): GitSource {
    return gitSource(this.api, repository);
  }

  private source(root: string | undefined): GitSource | undefined {
    const repository = this.repositoryFor(root);
    return repository && this.sourceOf(repository);
  }

  private post(message: LogToWebview): void {
    void this.view?.webview.postMessage(message);
  }

  /** Reloads the webview if commits or refs changed since it was told last. */
  private async checkForChanges(): Promise<void> {
    if (this.ready && this.view?.visible) {
      await this.postInit(true);
    }
  }

  /**
   * Tells the webview the repositories and refs, upon which it reloads its commits. Calls run one after the other,
   * so that a check that overlaps a full init sees its result and does not reload a second time.
   */
  private postInit(onlyIfChanged = false): Promise<void> {
    const run = this.initQueue.then(() => this.sendInit(onlyIfChanged));
    this.initQueue = run.catch(() => undefined);
    return run;
  }

  private async sendInit(onlyIfChanged: boolean): Promise<void> {
    if (this.allRepositories) {
      this.setRepositories(this.api.repositories);
    }
    const repositories = this.repositories;
    if (!onlyIfChanged) {
      // An explicit refresh also picks up a changed user.name.
      this.me = undefined;
    }
    // Fails if user.name is not set. Runs alongside the refs instead of after them.
    const me = (this.me ??=
      repositories[0]?.getConfig('user.name').then(
        (name) => name.trim(),
        () => '',
      ) ?? Promise.resolve(''));
    try {
      const loaded = await Promise.all(
        repositories.map(async (repository) => ({ repository, ...(await loadRefs(this.sourceOf(repository))) })),
      );
      const state = loaded
        .map(({ repository, signature }) => {
          // The refs show where a checked out branch points; only a detached HEAD needs its commit on top.
          // vscode.git fills in HEAD only after a while: with a branch, that must not count as a change.
          const head = repository.state.HEAD;
          const detached = head && head.name === undefined ? (head.commit ?? '') : '';
          return `${repository.rootUri.fsPath}\n${detached}\n${signature}`;
        })
        .join('\n\n');
      if (onlyIfChanged && state === this.signature) {
        return;
      }
      this.signature = state;
      this.post({
        type: 'init',
        init: {
          repositories: repositories.map((repository) => ({
            root: repository.rootUri.fsPath,
            name: path.basename(repository.rootUri.fsPath),
          })),
          me: await me,
          refs: mergeRefs(loaded.map(({ refs }) => refs)).map((ref) =>
            ref.kind !== 'tag' && favoriteBranches.isFavorite(fullRefName(ref)) ? { ...ref, favorite: true } : ref,
          ),
        },
      });
    } catch (error) {
      this.post({ type: 'error', message: `${Strings.logLoadFailed}: ${errorText(error)}` });
    }
  }

  private async onMessage(message: LogFromWebview): Promise<void> {
    switch (message.type) {
      case 'ready':
        this.ready = true;
        await this.postInit();
        if (this.pending) {
          this.post(this.pending);
          this.pending = undefined;
        }
        break;
      case 'refresh':
        await this.postInit();
        break;
      case 'goToRef':
        await this.goToRef();
        break;
      case 'load':
        await this.load(message.request, message.filters, message.cursor);
        break;
      case 'details':
        await this.details(message.hash, message.root);
        break;
      case 'showDiff':
        await this.showDiff(message.root, message.hash, message.file, message.base);
        break;
      case 'combinedFiles':
        await this.combinedFiles(message.hashes, message.root);
        break;
      case 'pickPaths':
        await this.pickPaths();
        break;
      case 'branchAction':
        // The toolbar of the branches tree.
        if (message.action === 'fetch') {
          await vscode.commands.executeCommand('git4code.fetch');
        } else if (message.action === 'newBranch') {
          await vscode.commands.executeCommand('git4code.newBranch');
        } else if (message.action === 'favorite') {
          if (message.ref?.startsWith('refs/heads/') || message.ref?.startsWith('refs/remotes/')) {
            await favoriteBranches.toggle(message.ref);
          }
        } else if (message.ref) {
          await vscode.commands.executeCommand('git4code.log.branchActions', { ref: message.ref, logTab: this.tabId });
        }
        break;
    }
  }

  /** Vcs.Log.GoToRef: asks for a hash, branch or tag and selects its commit. */
  private async goToRef(): Promise<void> {
    const reference = await vscode.window.showInputBox({ title: Strings.logGoToRef, prompt: Strings.logGoToRefPrompt });
    if (!reference?.trim()) {
      return;
    }
    let hash: string | undefined;
    // A leading dash would be read as an option by git.
    if (!reference.trim().startsWith('-')) {
      for (const repository of this.repositories) {
        hash ??= await resolveCommit(this.sourceOf(repository), reference.trim());
      }
    }
    if (hash) {
      this.post({ type: 'goTo', hash });
    } else {
      void vscode.window.showWarningMessage(commitNotFound(reference.trim()));
    }
  }

  /** One page of the log over the shown repositories, merged by date. */
  private async load(request: number, filters: LogFilters, cursor: LogCursor | undefined): Promise<void> {
    // The webview drops the answers to older loads; their git processes need not run to the end either.
    if (request !== this.loadRequest || !this.loadAbort) {
      this.loadAbort?.abort();
      this.loadAbort = new AbortController();
      this.loadRequest = request;
    }
    const signal = this.loadAbort.signal;
    try {
      if (filters.branch !== '' && filters.branch !== 'HEAD' && !filters.branch.startsWith('refs/')) {
        throw new Error(`Invalid branch filter: ${filters.branch}`);
      }
      const roots = filters.roots ?? [];
      const sources = this.repositories
        .map((repository) => this.sourceOf(repository))
        .filter((source) => roots.length === 0 || roots.includes(source.root));
      const pages = await Promise.all(
        sources
          // A repository that is missing in the cursor has been shown completely.
          .filter((source) => !cursor || source.root in cursor)
          .map((source) => this.loadPage(source, filters, cursor?.[source.root], signal)),
      );
      this.post({ type: 'commits', request, first: cursor === undefined, ...mergeRepositoryPages(pages) });
      // Git.Log.HighlightCherryPickedCommits: only meaningful for the log of another branch.
      const highlight = vscode.workspace.getConfiguration('git4code.log').get<boolean>('highlightCherryPicked', false);
      if (highlight && !cursor && filters.branch.startsWith('refs/')) {
        const picked = await Promise.all(
          sources.map((source) => cherryPickedCommits(source, filters.branch, signal).catch(() => [] as string[])),
        );
        if (!signal.aborted) {
          this.post({ type: 'cherryPicked', request, hashes: picked.flat() });
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        this.post({ type: 'error', request, message: `${Strings.logLoadFailed}: ${errorText(error)}` });
      }
    }
  }

  /** The page of one repository; empty if the filters leave nothing of it. `cursor` undefined: the first page. */
  private async loadPage(
    source: GitSource,
    filters: LogFilters,
    cursor: number | undefined,
    signal: AbortSignal,
  ): Promise<RepositoryPage> {
    const skip = Math.max(0, cursor ?? 0);
    const paths = repositoryPaths(source.root, filters.paths);
    if (!paths) {
      return { root: source.root, skip, commits: [] };
    }
    const page = await loadCommits(source, { ...filters, paths }, skip, LOG_PAGE_SIZE, signal, cursor === undefined);
    return { root: source.root, skip, ...page };
  }

  private async details(hash: string, root: string): Promise<void> {
    const source = this.source(root);
    if (!source || !isHash(hash)) {
      return;
    }
    // Only the details of the commit selected last are shown. `branch --contains` can take seconds in a repository
    // with many branches and no commit-graph; while the selection moves on, such processes would pile up.
    this.detailsAbort?.abort();
    const controller = new AbortController();
    this.detailsAbort = controller;
    const { signal } = controller;
    try {
      this.post({ type: 'details', details: await loadCommitDetails(source, hash, signal) });
      const branches = await loadContainingBranches(source, hash, signal);
      this.post({ type: 'containingBranches', hash, branches });
    } catch (error) {
      if (!signal.aborted) {
        this.post({ type: 'error', message: errorText(error) });
      }
    }
  }

  /** Vcs.Log.ShowDiff: the change of one file in a commit, against the first parent. */
  private async showDiff(root: string, hash: string, file: CommitFile, base = hash): Promise<void> {
    const source = this.source(root);
    if (!source || !isHash(hash) || !isHash(base)) {
      return;
    }
    const uri = (relativePath: string): vscode.Uri => vscode.Uri.file(path.join(source.root, relativePath));
    const before = await revisionUri(this.api, source.root, uri(file.originalPath ?? file.path), `${base}^`);
    const after = await revisionUri(this.api, source.root, uri(file.path), hash);
    const title = `${path.basename(file.path)} (${shortHash(base)}^ ↔ ${shortHash(hash)})`;
    await vscode.commands.executeCommand('vscode.diff', before, after, title);
  }

  /** The changed files of several selected commits. */
  private async combinedFiles(hashes: readonly string[], root?: string): Promise<void> {
    const source = this.source(root);
    if (!source || hashes.length === 0 || !hashes.every(isHash)) {
      return;
    }
    try {
      // More commits than this would start too many git processes at once.
      const files = await loadCombinedFiles(source, hashes.slice(0, MAX_COMBINED_COMMITS));
      this.post({ type: 'combinedFiles', key: hashes.join(','), files });
    } catch (error) {
      this.post({ type: 'error', message: errorText(error) });
    }
  }

  private async pickPaths(): Promise<void> {
    const first = this.repositories[0];
    if (!first) {
      return;
    }
    const picked = await vscode.window.showOpenDialog({
      title: Strings.logSelectFolders,
      defaultUri: first.rootUri,
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: true,
    });
    if (picked) {
      // Absolute paths: every repository takes the ones that lie in it.
      this.post({ type: 'paths', paths: picked.map((uri) => uri.fsPath.split(path.sep).join('/')) });
    }
  }
}
