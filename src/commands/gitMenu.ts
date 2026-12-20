import * as vscode from 'vscode';
import { MenuStrings, OperationStrings, ShelfStrings, WorktreeStrings } from '../strings';
import { separator } from '../util/ui';
import type { MenuState } from './repositoryOperations';

interface MenuItem extends vscode.QuickPickItem {
  command?: string;
  submenu?: () => MenuItem[];
}

const item = (icon: string, label: string, command: string): MenuItem => ({ label: `$(${icon}) ${label}`, command });

/**
 * The Git menu: the main menu of Git (Git.MainMenu) as a quick pick, also opened from the status bar.
 * Extensions cannot add a top-level menu to the menu bar, so the menu opens as a list:
 * same entries, order and separators as the original, limited to what is implemented.
 */
export class GitMenu implements vscode.Disposable {
  private readonly statusBarItem = vscode.window.createStatusBarItem(
    'git4code.gitMenu',
    vscode.StatusBarAlignment.Left,
    1,
  );

  /** `isAnnotated` tells whether the active editor shows annotations (the entry is a toggle in the original). */
  constructor(
    private readonly isAnnotated: () => boolean,
    /** Operations in progress decide whether the Abort/Continue entries are shown. */
    private readonly inProgress: () => Promise<MenuState>,
  ) {
    this.statusBarItem.name = MenuStrings.statusBarName;
    this.statusBarItem.text = MenuStrings.git;
    this.statusBarItem.tooltip = MenuStrings.gitMenu;
    this.statusBarItem.command = 'git4code.gitMenu';
    this.statusBarItem.show();
  }

  dispose(): void {
    this.statusBarItem.dispose();
  }

  async show(): Promise<void> {
    await this.pick(MenuStrings.git, this.mainMenu(await this.inProgress()));
  }

  private async pick(title: string, items: MenuItem[]): Promise<void> {
    const picked = await vscode.window.showQuickPick(items, { title });
    if (picked?.submenu) {
      await this.pick(picked.label.replace(/^\$\([^)]*\) /, ''), picked.submenu());
    } else if (picked?.command) {
      await vscode.commands.executeCommand(picked.command);
    }
  }

  /** Git.MainMenu */
  private mainMenu(state: MenuState): MenuItem[] {
    return [
      item('git-commit', MenuStrings.commit, 'git4code.commit'),
      item('arrow-up', OperationStrings.push, 'git4code.push'),
      item('arrow-down', `${OperationStrings.updateProject}…`, 'git4code.updateProject'),
      item('blank', OperationStrings.pull, 'git4code.pull'),
      item('repo-fetch', MenuStrings.fetch, 'git4code.fetch'),
      ...(state.shallow ? [item('blank', OperationStrings.unshallow, 'git4code.unshallow')] : []),
      separator(),
      // During a merge "Merge…" gives way to the merge actions (GitMerge.update, Git.MainMenu.MergeActions).
      ...(state.merge
        ? [
            // Git.Merge.Commit is only offered once no conflict is left (GitMergeCommitAction.update).
            ...(state.conflicts ? [] : [item('git-merge', OperationStrings.mergeCommit, 'git4code.mergeCommit')]),
            item(state.conflicts ? 'git-merge' : 'blank', OperationStrings.mergeAbort, 'git4code.mergeAbort'),
          ]
        : [item('git-merge', OperationStrings.merge, 'git4code.merge')]),
      // During a rebase "Rebase…" gives way to the submenu Rebase (GitRebase.update, Git.MainMenu.RebaseActions).
      ...(state.rebase
        ? [
            {
              label: `$(blank) ${OperationStrings.rebaseGroup}`,
              description: '▸',
              submenu: () => [
                item('blank', OperationStrings.rebaseAbort, 'git4code.rebaseAbort'),
                item('blank', OperationStrings.rebaseContinue, 'git4code.rebaseContinue'),
                item('blank', OperationStrings.rebaseSkip, 'git4code.rebaseSkip'),
              ],
            },
          ]
        : [item('blank', OperationStrings.rebase, 'git4code.rebase')]),
      ...(state.conflicts ? [item('blank', OperationStrings.resolveConflicts, 'git4code.resolveConflicts')] : []),
      separator(),
      item('git-branch', MenuStrings.branches, 'git4code.branches'),
      item('plus', MenuStrings.newBranch, 'git4code.newBranch'),
      item('blank', MenuStrings.newTag, 'git4code.newTag'),
      item('blank', OperationStrings.resetHead, 'git4code.resetHead'),
      separator(),
      item('plus', WorktreeStrings.newWorktree, 'git4code.newWorktree'),
      item('list-tree', WorktreeStrings.worktrees, 'git4code.showWorktrees'),
      separator(),
      item('git-commit', MenuStrings.showGitLog, 'git4code.showLog'),
      {
        label: `$(blank) ${ShelfStrings.patch}`,
        description: '▸',
        submenu: () => [
          item('blank', ShelfStrings.createPatch, 'git4code.createPatch'),
          item('blank', ShelfStrings.applyPatch, 'git4code.applyPatch'),
          item('blank', ShelfStrings.applyPatchFromClipboard, 'git4code.applyPatchFromClipboard'),
        ],
      },
      {
        label: `$(blank) ${MenuStrings.uncommittedChanges}`,
        description: '▸',
        submenu: () => [
          item('blank', ShelfStrings.shelveChanges, 'git4code.shelve'),
          item('inbox', ShelfStrings.showShelf, 'git4code.showShelf'),
          item('blank', OperationStrings.stash, 'git4code.stash'),
          item('blank', OperationStrings.unstash, 'git4code.unstash'),
          item('archive', MenuStrings.showStash, 'git4code.showStash'),
          item('discard', MenuStrings.rollback, 'git4code.rollback'),
        ],
      },
      {
        label: `$(file) ${MenuStrings.currentFile}`,
        description: '▸',
        submenu: () => this.fileActions(),
      },
      separator(),
      item('blank', OperationStrings.manageRemotes, 'git4code.manageRemotes'),
      // Clone is the built-in command of VS Code. Create Git Repository is not part of Git.MainMenu in the original.
      item('blank', OperationStrings.clone, 'git.clone'),
      ...(state.revert || state.cherryPick ? [separator()] : []),
      ...(state.revert ? [item('blank', OperationStrings.revertAbort, 'git4code.revertAbort')] : []),
      ...(state.cherryPick
        ? [
            item('blank', OperationStrings.cherryPickContinue, 'git4code.cherryPickContinue'),
            item('blank', OperationStrings.cherryPickAbort, 'git4code.cherryPickAbort'),
          ]
        : []),
    ];
  }

  /** Git.MainMenu.FileActions (Git.FileActions) */
  private fileActions(): MenuItem[] {
    if (vscode.window.activeTextEditor?.document.uri.scheme !== 'file') {
      return [{ label: MenuStrings.noFile }];
    }
    return [
      item('git-commit', MenuStrings.commitFile, 'git4code.commitFile'),
      item('add', MenuStrings.add, 'git4code.add'),
      separator(),
      this.isAnnotated()
        ? item('check', MenuStrings.annotate, 'git4code.closeAnnotations')
        : item('blank', MenuStrings.annotate, 'git4code.annotate'),
      item('diff', MenuStrings.showDiff, 'git4code.showDiff'),
      item('blank', MenuStrings.compareWithRevision, 'git4code.compareWithRevision'),
      item('blank', MenuStrings.compareWithBranch, 'git4code.compareWithBranch'),
      item('history', MenuStrings.showHistory, 'git4code.showHistory'),
      item('blank', MenuStrings.showHistoryForSelection, 'git4code.showHistoryForSelection'),
      // Show Current Revision and Rollback belong to the context menu (Git.ContextMenu), not to Git.FileActions.
    ];
  }
}
