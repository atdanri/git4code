import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Block, SelectionHistoryData, SelectionHistoryToWebview } from '../shared/selectionHistory';
import { Strings } from '../strings';
import type { API } from '../typings/git';
import { errorText } from '../util/ui';
import { iconButton, webviewHtml, webviewOptions } from '../util/webviewHtml';
import { loadSelectionHistory } from './selectionHistoryLoader';

/** The lines of the selection; without a selection, the line of the cursor. */
function selectedBlock(editor: vscode.TextEditor): Block {
  const { start, end } = editor.selection;
  // A selection that ends at the start of a line does not include that line.
  const last = end.line > start.line && end.character === 0 ? end.line - 1 : end.line;
  const lines: string[] = [];
  for (let line = start.line; line <= last; line++) {
    lines.push(editor.document.lineAt(line).text);
  }
  return { start: start.line + 1, lines };
}

function body(): string {
  return `
  <div class="toolbar" role="toolbar">
    ${iconButton('previous', 'arrow-up', Strings.previousDifference)}
    ${iconButton('next', 'arrow-down', Strings.nextDifference)}
    <span class="spacer"></span>
    <span id="count" class="count"></span>
    ${iconButton('sideBySide', 'split-horizontal', Strings.sideBySideViewer)}
    ${iconButton('unified', 'screen-normal', Strings.unifiedViewer)}
  </div>
  <div class="titles">
    <span id="leftTitle" class="title"></span>
    <span id="rightTitle" class="title"></span>
  </div>
  <div id="diff" class="diff" tabindex="0"></div>
  <label class="changes-only"><input type="checkbox" id="changesOnly" checked> ${Strings.changesOnly}</label>
  <div class="table-wrapper" id="tableWrapper" tabindex="0">
    <table>
      <thead>
        <tr>
          <th>${Strings.columnVersion}</th>
          <th>${Strings.columnDate}</th>
          <th>${Strings.columnAuthor}</th>
          <th>${Strings.columnCommitMessage}</th>
        </tr>
      </thead>
      <tbody id="revisions"></tbody>
    </table>
  </div>
  <div class="message-label">${Strings.commitMessageLabel}</div>
  <div id="message" class="message"></div>`;
}

/**
 * Vcs.ShowHistoryForBlock (VcsSelectionHistoryDialog): how the selected lines changed over the revisions of the file.
 */
export async function showHistoryForSelection(api: API, extensionUri: vscode.Uri): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.uri.scheme !== 'file') {
    return;
  }
  const repository = api.getRepository(editor.document.uri);
  if (!repository) {
    void vscode.window.showWarningMessage(Strings.noRepository);
    return;
  }
  const root = repository.rootUri.fsPath;
  const relativePath = path.relative(root, editor.document.uri.fsPath).split(path.sep).join('/');

  let data: SelectionHistoryData;
  try {
    const revisions = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: Strings.loadingRevisions },
      () =>
        loadSelectionHistory({
          gitPath: api.git.path,
          root,
          path: relativePath,
          local: selectedBlock(editor),
          content: editor.document.isDirty ? editor.document.getText() : undefined,
        }),
    );
    data = { fileName: path.basename(relativePath), revisions };
  } catch (error) {
    const detail = errorText(error);
    void vscode.window.showErrorMessage(`${Strings.cannotLoadRevisions}: ${detail}`);
    return;
  }

  const panel = vscode.window.createWebviewPanel(
    'git4code.selectionHistory',
    Strings.historyForSelection,
    vscode.ViewColumn.Active,
    { ...webviewOptions(extensionUri), retainContextWhenHidden: true },
  );
  // The webview sends a single message: it is ready for its data.
  panel.webview.onDidReceiveMessage(() => {
    const reply: SelectionHistoryToWebview = { type: 'data', data };
    void panel.webview.postMessage(reply);
  });
  panel.webview.html = webviewHtml(panel.webview, extensionUri, 'selectionHistory', body());
}
