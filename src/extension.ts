import * as path from 'node:path';
import * as vscode from 'vscode';
import { AnnotateController, type AnnotationCommitArgs } from './annotate/annotateController';
import { BranchesController } from './branches/branchesController';
import { favoriteBranches } from './branches/favorites';
import { manageRemotes, resolveConflicts } from './commands/conflictsAndRemotes';
import { fetchAllRemotes } from './commands/fetch';
import { addFiles, copyPathFromRepositoryRoot, targetUris } from './commands/fileCommands';
import { trackConflicts } from './commands/conflictsContext';
import { GitMenu } from './commands/gitMenu';
import { RepositoryOperations } from './commands/repositoryOperations';
import { CommitViewProvider } from './commit/commitViewProvider';
import { getGitApi, pickRepository } from './git/gitApi';
import { registerEmptyRevisions } from './git/revisionUri';
import { compareWithBranch, compareWithRevision, showCurrentRevision, showDiffWithHead } from './history/fileActions';
import { showHistoryForSelection } from './history/selectionHistoryPanel';
import { contextHashes, type LogCommitContext } from './log/commitActions';
import { LogViewProvider } from './log/logViewProvider';
import { showPushDialog } from './push/pushDialog';
import { ShelfView } from './shelf/shelfView';
import { StashView } from './stash/stashView';
import { ShelfStrings, Strings } from './strings';
import { webviewOptions } from './util/webviewHtml';
import { WorktreesView } from './worktrees/worktrees';

/** Argument of commands invoked from the context menu of the Commit webview (data-vscode-context). */
interface ChangeContext {
  changeIds?: string[];
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const api = await getGitApi();
  if (!api) {
    void vscode.window.showErrorMessage(Strings.gitExtensionMissing);
    return;
  }

  favoriteBranches.attach(context.workspaceState);
  context.subscriptions.push(favoriteBranches);

  const operations = new RepositoryOperations(api, (repository) => {
    showPushDialog(api, context.extensionUri, repository);
  });
  const commitView = new CommitViewProvider(
    api,
    context.extensionUri,
    (repository) => operations.push(repository),
    context.workspaceState,
  );
  const annotate = new AnnotateController(api);
  const logView = new LogViewProvider(api, context.extensionUri);
  // Further logs in editor tabs (Vcs.Log.OpenAnotherTab), by their tab id.
  const logTabs = new Map<string, LogViewProvider>();
  const logFor = (arg?: { logTab?: string }): LogViewProvider => logTabs.get(arg?.logTab ?? '') ?? logView;
  let lastLogTab = 0;
  const branches = new BranchesController(api, (repository) => {
    showPushDialog(api, context.extensionUri, repository);
  });
  const stashView = new StashView(api);
  const worktreesView = new WorktreesView(api);
  const shelfView = new ShelfView(api, path.join(context.globalStorageUri.fsPath, 'shelf'));
  context.subscriptions.push(trackConflicts(api));
  const gitMenu = new GitMenu(
    () => annotate.activeEditorAnnotated,
    () => operations.inProgress(),
  );
  const command = (id: string, handler: (...args: never[]) => unknown): vscode.Disposable =>
    vscode.commands.registerCommand(id, handler);
  /** Show History for the root of a repository: the repository of the active file, the only one, or a picked one. */
  const showRepositoryHistory = async (): Promise<void> => {
    const repository = await pickRepository(api, Strings.showRepositoryHistoryTitle);
    if (repository) {
      await logView.showRepositoryHistory(repository);
    }
  };

  context.subscriptions.push(
    registerEmptyRevisions(),
    commitView,
    vscode.window.registerWebviewViewProvider(CommitViewProvider.viewId, commitView),
    command('git4code.fetch', () => fetchAllRemotes(api)),
    command('git4code.commit', () => commitView.showAndIncludeAll()),
    command('git4code.showHistoryForSelection', () => showHistoryForSelection(api, context.extensionUri)),
    annotate,
    command('git4code.annotate', () => annotate.annotate()),
    command('git4code.closeAnnotations', () => {
      annotate.close();
    }),
    // The annotation commands get the commit of a line from the hover; without it there is nothing to do.
    command('git4code.annotate.showDiff', (args?: AnnotationCommitArgs) => args && annotate.showDiff(args)),
    command(
      'git4code.annotate.copyRevision',
      (args?: AnnotationCommitArgs) => args && vscode.env.clipboard.writeText(args.hash),
    ),
    logView,
    // The log keeps its scroll position and loaded commits while the panel shows another view.
    vscode.window.registerWebviewViewProvider(LogViewProvider.viewId, logView, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    branches,
    gitMenu,
    command('git4code.gitMenu', () => gitMenu.show()),
    stashView,
    command('git4code.showStash', () => vscode.commands.executeCommand(`${StashView.viewId}.focus`)),
    command('git4code.stash.refresh', () => {
      stashView.refresh();
    }),
    command('git4code.stash.clear', () => stashView.clear()),
    command('git4code.stash.pop', (node?: Parameters<StashView['pop']>[0]) => stashView.pop(node)),
    command('git4code.stash.apply', (node?: Parameters<StashView['apply']>[0]) => stashView.apply(node)),
    command('git4code.stash.drop', (node?: Parameters<StashView['drop']>[0]) => stashView.drop(node)),
    command('git4code.stash.branch', (node?: Parameters<StashView['unstashAsBranch']>[0]) =>
      stashView.unstashAsBranch(node),
    ),
    command('git4code.stash.showDiff', (node?: Parameters<StashView['showDiff']>[0]) => stashView.showDiff(node)),
    command('git4code.commitFile', (uri?: unknown, selected?: unknown) =>
      commitView.commitFile(targetUris(uri, selected)),
    ),
    shelfView,
    command('git4code.shelve', () => shelfView.shelve()),
    command('git4code.showShelf', () => vscode.commands.executeCommand(`${ShelfView.viewId}.focus`)),
    command('git4code.shelf.refresh', () => {
      shelfView.refresh();
    }),
    command('git4code.shelf.unshelve', (node?: Parameters<ShelfView['unshelve']>[0]) => shelfView.unshelve(node)),
    command('git4code.shelf.delete', (node?: Parameters<ShelfView['delete']>[0]) => shelfView.delete(node)),
    command('git4code.shelf.showPatch', (node?: Parameters<ShelfView['showPatch']>[0]) => shelfView.showPatch(node)),
    command('git4code.shelf.showDiff', (node?: Parameters<ShelfView['showDiff']>[0]) => shelfView.showDiff(node)),
    command('git4code.createPatch', () => shelfView.createPatch()),
    command('git4code.applyPatch', () => shelfView.applyPatch()),
    command('git4code.applyPatchFromClipboard', () => shelfView.applyPatchFromClipboard()),
    command('git4code.push', () => operations.push()),
    command('git4code.updateProject', () => operations.updateProject()),
    command('git4code.pull', () => operations.pull()),
    command('git4code.merge', () => operations.merge()),
    command('git4code.rebase', () => operations.rebase()),
    command('git4code.mergeCommit', () => operations.operationInProgress('mergeCommit')),
    command('git4code.mergeAbort', () => operations.operationInProgress('mergeAbort')),
    command('git4code.rebaseAbort', () => operations.operationInProgress('rebaseAbort')),
    command('git4code.rebaseContinue', () => operations.operationInProgress('rebaseContinue')),
    command('git4code.rebaseSkip', () => operations.operationInProgress('rebaseSkip')),
    command('git4code.resetHead', () => operations.resetHead()),
    command('git4code.cherryPickAbort', () => operations.operationInProgress('cherryPickAbort')),
    command('git4code.cherryPickContinue', () => operations.operationInProgress('cherryPickContinue')),
    command('git4code.revertAbort', () => operations.operationInProgress('revertAbort')),
    command('git4code.resolveConflicts', () => resolveConflicts(api)),
    command('git4code.manageRemotes', () => manageRemotes(api)),
    command('git4code.log.cherryPick', (arg?: LogCommitContext) =>
      logFor(arg).actions.cherryPick(contextHashes(arg), arg?.root),
    ),
    command('git4code.log.revert', (arg?: LogCommitContext) =>
      logFor(arg).actions.revertCommit(contextHashes(arg), arg?.root),
    ),
    command('git4code.log.reset', (arg?: LogCommitContext) => logFor(arg).actions.resetToCommit(arg?.hash, arg?.root)),
    command('git4code.log.undoCommit', (arg?: LogCommitContext) =>
      logFor(arg).actions.undoCommit(arg?.hash, arg?.root),
    ),
    command('git4code.log.editMessage', (arg?: LogCommitContext) =>
      logFor(arg).actions.editCommitMessage(arg?.hash, arg?.root),
    ),
    command('git4code.log.fixup', async (arg?: LogCommitContext) => {
      const message = await logFor(arg).actions.autosquashMessage(arg?.hash, 'fixup', arg?.root);
      if (message) {
        await commitView.showWithMessage(message);
      }
    }),
    command('git4code.log.squashInto', async (arg?: LogCommitContext) => {
      const message = await logFor(arg).actions.autosquashMessage(arg?.hash, 'squash', arg?.root);
      if (message) {
        await commitView.showWithMessage(message);
      }
    }),
    command('git4code.log.drop', (arg?: LogCommitContext) =>
      logFor(arg).actions.dropCommit(contextHashes(arg), arg?.root),
    ),
    command('git4code.log.squash', (arg?: LogCommitContext) =>
      logFor(arg).actions.squashCommits(contextHashes(arg), arg?.root),
    ),
    command('git4code.log.interactiveRebase', (arg?: LogCommitContext) =>
      logFor(arg).actions.interactiveRebase(arg?.hash, arg?.root),
    ),
    command('git4code.log.pushUpTo', (arg?: LogCommitContext) => logFor(arg).actions.pushUpTo(arg?.hash, arg?.root)),
    command('git4code.log.browseRepository', (arg?: LogCommitContext) =>
      logFor(arg).actions.browseRepository(arg?.hash, arg?.root),
    ),
    command('git4code.showExternalLog', async () => {
      const [folder] =
        (await vscode.window.showOpenDialog({
          title: Strings.logExternalLogTitle,
          canSelectFiles: false,
          canSelectFolders: true,
          canSelectMany: false,
        })) ?? [];
      if (!folder) {
        return;
      }
      const repository = await api.openRepository(folder);
      if (repository) {
        await logView.showRepository(repository);
      } else {
        void vscode.window.showWarningMessage(Strings.logNotARepository);
      }
    }),
    command(
      'git4code.annotate.revision',
      (args?: AnnotationCommitArgs) => args && annotate.annotateRevision(args, false),
    ),
    command(
      'git4code.annotate.previousRevision',
      (args?: AnnotationCommitArgs) => args && annotate.annotateRevision(args, true),
    ),
    command('git4code.log.createPatch', (arg?: LogCommitContext) =>
      logFor(arg).actions.createPatch(arg?.hash, arg?.root),
    ),
    command('git4code.unshallow', () => operations.unshallow()),
    worktreesView,
    command('git4code.newWorktree', () => worktreesView.create()),
    command('git4code.showWorktrees', () => vscode.commands.executeCommand(`${WorktreesView.viewId}.focus`)),
    command('git4code.worktrees.refresh', () => {
      worktreesView.refresh();
    }),
    command('git4code.worktrees.open', (node?: Parameters<WorktreesView['open']>[0]) => worktreesView.open(node)),
    command('git4code.worktrees.remove', (node?: Parameters<WorktreesView['remove']>[0]) => worktreesView.remove(node)),
    command('git4code.stash', () => operations.stash()),
    command('git4code.unstash', () => operations.unstash()),
    command('git4code.add', (uri?: unknown, selected?: unknown) => addFiles(api, targetUris(uri, selected))),
    command('git4code.rollback', (uri?: unknown, selected?: unknown) =>
      commitView.rollbackPath(targetUris(uri, selected)),
    ),
    command('git4code.copyPathFromRepositoryRoot', (uri?: unknown, selected?: unknown) =>
      copyPathFromRepositoryRoot(api, targetUris(uri, selected)),
    ),
    command('git4code.newTag', () => branches.newTag()),
    command('git4code.branches', () => branches.showPopup()),
    command('git4code.newBranch', () => branches.newBranch()),
    command('git4code.log.branchActions', (arg?: { ref?: string; logTab?: string }) =>
      logFor(arg)
        .repositoryWithRef(arg?.ref)
        .then((repository) => branches.showActionsForRef(repository, arg?.ref)),
    ),
    command('git4code.showLog', () => logView.show()),
    command('git4code.openLogTab', () => {
      const id = `tab${++lastLogTab}`;
      const tab = new LogViewProvider(api, context.extensionUri, id);
      tab.useRepositories(logView.shownRepositories);
      const panel = vscode.window.createWebviewPanel('git4code.logTab', Strings.logTabTitle, vscode.ViewColumn.Active, {
        ...webviewOptions(context.extensionUri),
        retainContextWhenHidden: true,
      });
      tab.attachPanel(panel);
      logTabs.set(id, tab);
      panel.onDidDispose(() => {
        logTabs.delete(id);
        tab.dispose();
      });
    }),
    {
      dispose: () => {
        logTabs.forEach((tab) => {
          tab.dispose();
        });
      },
    },
    // These act on one file or folder: the clicked one (an empty object on the empty area of the Explorer is none).
    command('git4code.showHistory', (uri?: unknown) =>
      // On the empty area of the Explorer (an object that is no URI) the history of the repository is meant.
      uri !== undefined && !(uri instanceof vscode.Uri)
        ? showRepositoryHistory()
        : logView.showHistory(targetUris(uri)[0]),
    ),
    command('git4code.showRepositoryHistory', () => showRepositoryHistory()),
    command('git4code.showDiff', (uri?: unknown) => showDiffWithHead(api, targetUris(uri)[0])),
    command('git4code.compareWithRevision', (uri?: unknown) => compareWithRevision(api, targetUris(uri)[0])),
    command('git4code.compareWithBranch', (uri?: unknown) => compareWithBranch(api, targetUris(uri)[0])),
    command('git4code.showCurrentRevision', (uri?: unknown) =>
      showCurrentRevision(api, targetUris(uri)[0], (hash, root) => logView.selectCommit(hash, root)),
    ),
    command(
      'git4code.log.selectCommit',
      (args?: AnnotationCommitArgs) => args && logView.selectCommit(args.hash, args.root),
    ),
    command('git4code.log.copyRevision', (arg?: LogCommitContext) =>
      vscode.env.clipboard.writeText(contextHashes(arg).join('\n')),
    ),
    command('git4code.log.checkoutRevision', (arg?: LogCommitContext) =>
      logFor(arg).actions.checkoutRevision(arg?.hash, arg?.root),
    ),
    command('git4code.log.newBranch', (arg?: LogCommitContext) => logFor(arg).actions.newBranch(arg?.hash, arg?.root)),
    command('git4code.log.newTag', (arg?: LogCommitContext) => logFor(arg).actions.newTag(arg?.hash, arg?.root)),
    command('git4code.commitView.rollback', (arg?: ChangeContext) => commitView.rollback(arg?.changeIds ?? [])),
    command('git4code.commitView.ignore', (arg?: ChangeContext) => commitView.ignore(arg?.changeIds ?? [])),
    command('git4code.commitView.delete', (arg?: ChangeContext) => commitView.deleteUnversioned(arg?.changeIds ?? [])),
    command('git4code.commitView.shelve', (arg?: ChangeContext) => {
      // Unversioned files cannot be shelved.
      const changes = commitView.changes(arg?.changeIds ?? []).filter((item) => item.kind !== 'unversioned');
      if (changes.length === 0) {
        void vscode.window.showInformationMessage(ShelfStrings.nothingToShelve);
        return;
      }
      return shelfView.shelveFiles(changes);
    }),
    command('git4code.commitView.showDiff', (arg?: ChangeContext) => commitView.showDiff(arg?.changeIds ?? [])),
    command('git4code.commitView.jumpToSource', (arg?: ChangeContext) => commitView.jumpToSource(arg?.changeIds ?? [])),
  );
}

export function deactivate(): void {
  // Nothing to clean up; everything is registered in context.subscriptions.
}
