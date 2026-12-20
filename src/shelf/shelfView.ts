import * as path from 'node:path';
import * as vscode from 'vscode';
import type { GitSource } from '../git/exec';
import { gitSource, pickRepository } from '../git/gitApi';
import { revisionUri } from '../git/revisionUri';
import type { CommitFile } from '../shared/logProtocol';
import { fileCount, OperationStrings, ShelfStrings } from '../strings';
import type { API, Repository } from '../typings/git';
import { errorText } from '../util/ui';
import { formatCommitTime } from '../webview/log/format';
import {
  applyPatch,
  applyPatchText,
  deleteShelf,
  listShelves,
  localChanges,
  looksLikePatch,
  NothingToShelveError,
  shelveChanges,
  shelvedFileContent,
  unshelve,
  writePatch,
  type Shelf,
} from './shelfStore';

interface ShelfNode {
  kind: 'shelf';
  shelf: Shelf;
}

interface FileNode {
  kind: 'file';
  shelf: Shelf;
  file: CommitFile;
}

type Node = ShelfNode | FileNode;

/** Scheme of the documents that show a file with a shelf applied. */
const SHELF_SCHEME = 'git4code-shelf';

function shelfUri(shelf: Shelf, relativePath: string): vscode.Uri {
  // The path gives the editor the file name and language; the query identifies the content.
  return vscode.Uri.from({
    scheme: SHELF_SCHEME,
    path: `/${relativePath}`,
    query: JSON.stringify({ id: shelf.id, file: relativePath }),
  });
}

/**
 * The Shelf tab (Vcs.Show.Shelf, ShelvedChangesViewManager) with Shelve Changes and Unshelve,
 * and the Patch actions (Create Patch from Local Changes, Apply Patch).
 */
export class ShelfView implements vscode.TreeDataProvider<Node>, vscode.TextDocumentContentProvider, vscode.Disposable {
  static readonly viewId = 'git4code.shelfView';

  private readonly changed = new vscode.EventEmitter<undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly registration: vscode.Disposable;

  constructor(
    private readonly api: API,
    /** Directory of the shelves, outside of any repository. */
    private readonly directory: string,
  ) {
    this.registration = vscode.Disposable.from(
      vscode.window.registerTreeDataProvider(ShelfView.viewId, this),
      vscode.workspace.registerTextDocumentContentProvider(SHELF_SCHEME, this),
    );
  }

  dispose(): void {
    this.registration.dispose();
    this.changed.dispose();
  }

  refresh(): void {
    this.changed.fire(undefined);
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === 'shelf') {
      const item = new vscode.TreeItem(node.shelf.name, vscode.TreeItemCollapsibleState.Collapsed);
      const repository = this.api.repositories.length > 1 ? `  ${path.basename(node.shelf.root)}` : '';
      // As ShelvedListNode renders it: the file count, then the pretty date and time.
      const created = formatCommitTime(node.shelf.created / 1000);
      item.description = `${fileCount(node.shelf.files.length)}, ${created}${repository}`;
      item.iconPath = new vscode.ThemeIcon('inbox');
      item.contextValue = 'shelf';
      return item;
    }
    const item = new vscode.TreeItem(
      vscode.Uri.file(path.join(node.shelf.root, node.file.path)),
      vscode.TreeItemCollapsibleState.None,
    );
    item.description = [path.posix.dirname(node.file.path).replace(/^\.$/, ''), node.file.status]
      .filter(Boolean)
      .join('  ');
    item.contextValue = 'shelfFile';
    item.command = { command: 'git4code.shelf.showDiff', title: ShelfStrings.showDiff, arguments: [node] };
    return item;
  }

  async getChildren(node?: Node): Promise<Node[]> {
    if (node?.kind === 'shelf') {
      return node.shelf.files.map((file): Node => ({ kind: 'file', shelf: node.shelf, file }));
    }
    if (node) {
      return [];
    }
    // Only the shelves of the repositories that are open.
    const roots = new Set(this.api.repositories.map((repository) => repository.rootUri.fsPath));
    const shelves = await listShelves(this.directory);
    return shelves.filter((shelf) => roots.has(shelf.root)).map((shelf): Node => ({ kind: 'shelf', shelf }));
  }

  /** ChangesView.Shelve: moves the local changes of a repository to a new shelf. */
  async shelve(): Promise<void> {
    const repository = await pickRepository(this.api, ShelfStrings.shelveChanges);
    if (repository) {
      await this.shelveIn(repository);
    }
  }

  /** Shelves the given files (paths relative to their repository root), one shelf per repository. */
  async shelveFiles(files: readonly { repo: string; path: string }[]): Promise<void> {
    const byRoot = new Map<string, string[]>();
    for (const file of files) {
      byRoot.set(file.repo, [...(byRoot.get(file.repo) ?? []), file.path]);
    }
    for (const [root, paths] of byRoot) {
      const repository = this.api.repositories.find((candidate) => candidate.rootUri.fsPath === root);
      if (repository) {
        await this.shelveIn(repository, paths);
      }
    }
  }

  private async shelveIn(repository: Repository, only?: readonly string[]): Promise<void> {
    const name = await vscode.window.showInputBox({
      title: ShelfStrings.shelveTitle,
      prompt: ShelfStrings.shelveName,
      value: ShelfStrings.defaultName,
    });
    if (name === undefined) {
      return;
    }
    try {
      await shelveChanges(this.source(repository), this.directory, name.trim() || ShelfStrings.defaultName, only);
      await vscode.commands.executeCommand(`${ShelfView.viewId}.focus`);
    } catch (error) {
      if (error instanceof NothingToShelveError) {
        void vscode.window.showInformationMessage(ShelfStrings.nothingToShelve);
      } else {
        void vscode.window.showErrorMessage(`${ShelfStrings.shelveFailed}: ${errorText(error)}`);
      }
    } finally {
      await repository.status().catch(() => undefined);
      this.refresh();
    }
  }

  /** ShelvedChanges.Unshelve: applies the shelf to the working tree and removes it from the shelf. */
  async unshelve(node: Node | undefined): Promise<void> {
    const repository = node && this.repository(node.shelf);
    if (node?.kind !== 'shelf' || !repository) {
      return;
    }
    try {
      reportConflicts(
        await unshelve(this.source(repository), this.directory, node.shelf),
        ShelfStrings.unshelvedWithConflicts,
      );
    } catch (error) {
      void vscode.window.showErrorMessage(`${ShelfStrings.unshelveFailed}: ${errorText(error)}`);
    } finally {
      await repository.status().catch(() => undefined);
      this.refresh();
    }
  }

  async delete(node: Node | undefined): Promise<void> {
    if (node?.kind !== 'shelf') {
      return;
    }
    const answer = await vscode.window.showWarningMessage(
      ShelfStrings.deleteConfirmation(node.shelf.name),
      { modal: true },
      ShelfStrings.delete,
    );
    if (answer === ShelfStrings.delete) {
      await deleteShelf(this.directory, node.shelf);
      this.refresh();
    }
  }

  /** The change of one file in a shelf: its content at the base commit against the content with the shelf applied. */
  async showDiff(node: Node | undefined): Promise<void> {
    if (node?.kind !== 'file') {
      return;
    }
    const { shelf, file } = node;
    if (!shelf.base) {
      // A shelf of an older version does not know its base commit.
      await this.showPatch(node);
      return;
    }
    const uri = (relativePath: string): vscode.Uri => vscode.Uri.file(path.join(shelf.root, relativePath));
    await vscode.commands.executeCommand(
      'vscode.diff',
      await revisionUri(this.api, shelf.root, uri(file.originalPath ?? file.path), shelf.base),
      shelfUri(shelf, file.path),
      `${path.posix.basename(file.path)} (${shelf.name})`,
    );
  }

  /** TextDocumentContentProvider for the right side of that diff. */
  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const { id, file } = JSON.parse(uri.query) as { id: string; file: string };
    const shelf = (await listShelves(this.directory)).find((candidate) => candidate.id === id);
    if (!shelf) {
      return '';
    }
    const content = await shelvedFileContent({ gitPath: this.api.git.path, root: shelf.root }, shelf, file);
    return content ?? ShelfStrings.binaryContent;
  }

  /** Opens the patch of the shelf. */
  async showPatch(node: Node | undefined): Promise<void> {
    if (node) {
      await vscode.window.showTextDocument(vscode.Uri.file(node.shelf.patch), { preview: true });
    }
  }

  /** ChangesView.CreatePatch: writes the local changes of a repository to a patch file. */
  async createPatch(): Promise<void> {
    const repository = await pickRepository(this.api, ShelfStrings.createPatch);
    if (!repository) {
      return;
    }
    const source = this.source(repository);
    try {
      if ((await localChanges(source)).length === 0) {
        void vscode.window.showInformationMessage(ShelfStrings.nothingToShelve);
        return;
      }
      const target = await vscode.window.showSaveDialog({
        title: ShelfStrings.createPatchTitle,
        defaultUri: vscode.Uri.file(path.join(source.root, 'changes.patch')),
        filters: { [ShelfStrings.patchFiles]: ['patch', 'diff'] },
      });
      if (target) {
        await writePatch(source, target.fsPath, ['HEAD']);
        await vscode.window.showTextDocument(target);
      }
    } catch (error) {
      void vscode.window.showErrorMessage(`${ShelfStrings.createPatchTitle}: ${errorText(error)}`);
    }
  }

  /** ChangesView.ApplyPatch: applies a patch file to the working tree of a repository. */
  async applyPatch(): Promise<void> {
    const repository = await pickRepository(this.api, ShelfStrings.applyPatch);
    if (!repository) {
      return;
    }
    const [patch] =
      (await vscode.window.showOpenDialog({
        title: ShelfStrings.applyPatchTitle,
        defaultUri: repository.rootUri,
        canSelectMany: false,
        filters: { [ShelfStrings.patchFiles]: ['patch', 'diff'] },
      })) ?? [];
    if (!patch) {
      return;
    }
    try {
      reportConflicts(await applyPatch(this.source(repository), patch.fsPath), ShelfStrings.appliedWithConflicts);
    } catch (error) {
      void vscode.window.showErrorMessage(`${ShelfStrings.applyPatchTitle}: ${errorText(error)}`);
    } finally {
      await repository.status().catch(() => undefined);
    }
  }

  /** ChangesView.ApplyPatchFromClipboard: applies the patch in the clipboard to the working tree of a repository. */
  async applyPatchFromClipboard(): Promise<void> {
    const text = await vscode.env.clipboard.readText();
    if (!looksLikePatch(text)) {
      void vscode.window.showInformationMessage(ShelfStrings.clipboardNoPatch);
      return;
    }
    const repository = await pickRepository(this.api, ShelfStrings.applyPatchFromClipboard);
    if (!repository) {
      return;
    }
    try {
      reportConflicts(await applyPatchText(this.source(repository), text), ShelfStrings.appliedWithConflicts);
    } catch (error) {
      void vscode.window.showErrorMessage(`${ShelfStrings.applyPatchTitle}: ${errorText(error)}`);
    } finally {
      await repository.status().catch(() => undefined);
    }
  }

  private repository(shelf: Shelf): Repository | undefined {
    const repository = this.api.repositories.find((candidate) => candidate.rootUri.fsPath === shelf.root);
    if (!repository) {
      void vscode.window.showWarningMessage(ShelfStrings.repositoryNotOpen(shelf.root));
    }
    return repository;
  }

  private source(repository: Repository): GitSource {
    return gitSource(this.api, repository);
  }
}

/** After a three-way merge that left conflicts: says so and offers to resolve them. */
function reportConflicts(result: 'applied' | 'conflicts', message: string): void {
  if (result === 'conflicts') {
    void vscode.window.showWarningMessage(message, OperationStrings.resolveConflicts).then((answer) => {
      if (answer === OperationStrings.resolveConflicts) {
        void vscode.commands.executeCommand('git4code.resolveConflicts');
      }
    });
  }
}
