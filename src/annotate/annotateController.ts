import * as path from 'node:path';
import * as vscode from 'vscode';
import { emptyRevisionUri } from '../git/revisionUri';
import { shortHash } from '../shared/hash';
import { Strings } from '../strings';
import type { API } from '../typings/git';
import { errorText } from '../util/ui';
import { blameFile, isUncommitted, type Blame, type BlameCommit } from './blame';

/** Arguments of the commands offered in the annotation hover. */
export interface AnnotationCommitArgs {
  root: string;
  hash: string;
  filename: string;
  previousHash?: string;
  previousFilename?: string;
}

const CONTEXT_KEY = 'git4code.annotated';
const MAX_AUTHOR_LENGTH = 20;
const NBSP = ' ';

const dateFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: '2-digit', day: '2-digit' });
const dateTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const commandLink = (command: string, args: AnnotationCommitArgs): string =>
  `command:${command}?${encodeURIComponent(JSON.stringify([args]))}`;

/** The revision a document of the Git extension shows; undefined for the index and the working tree. */
function revisionOf(uri: vscode.Uri): string | undefined {
  try {
    const { ref } = JSON.parse(uri.query) as { ref?: unknown };
    return typeof ref === 'string' && ref !== '' && ref !== '~' ? ref : undefined;
  } catch {
    return undefined;
  }
}

const escapeMarkdown = (text: string): string => text.replace(/[\\`*_{}[\]()#+\-.!|<>~]/g, '\\$&');

/**
 * Annotate (Annotate with Git Blame): date and author of the last change in front of every line,
 * shaded by the age of the commit. The original draws this in a gutter column left of the line numbers;
 * VS Code has no such column, so it is a decoration in front of the line text.
 */
export class AnnotateController implements vscode.Disposable {
  private readonly decorationType = vscode.window.createTextEditorDecorationType({
    before: {
      color: new vscode.ThemeColor('editorCodeLens.foreground'),
      fontStyle: 'normal',
      fontWeight: 'normal',
      margin: '0 1.5ch 0 0',
    },
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedOpen,
  });
  /** Decorations per annotated document (key: document URI). */
  private readonly annotated = new Map<string, vscode.DecorationOptions[]>();
  private readonly disposables: vscode.Disposable[];

  constructor(private readonly api: API) {
    this.disposables = [
      this.decorationType,
      vscode.window.onDidChangeVisibleTextEditors((editors) => {
        for (const editor of editors) {
          this.apply(editor);
        }
      }),
      vscode.window.onDidChangeActiveTextEditor(() => {
        this.updateContext();
      }),
      // The annotation describes the saved file; after a save the changed lines have to be re-read.
      vscode.workspace.onDidSaveTextDocument((document) => {
        if (this.annotated.has(document.uri.toString())) {
          void this.annotateDocument(document);
        }
      }),
      // Changed options apply to the annotations that are shown.
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('git4code.annotate')) {
          for (const document of vscode.workspace.textDocuments) {
            if (this.annotated.has(document.uri.toString())) {
              void this.annotateDocument(document);
            }
          }
        }
      }),
      vscode.workspace.onDidCloseTextDocument((document) => {
        this.annotated.delete(document.uri.toString());
      }),
    ];
  }

  dispose(): void {
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
  }

  /** Whether the active editor shows annotations. */
  get activeEditorAnnotated(): boolean {
    const editor = vscode.window.activeTextEditor;
    return editor !== undefined && this.annotated.has(editor.document.uri.toString());
  }

  async annotate(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (editor && ['file', 'git'].includes(editor.document.uri.scheme)) {
      await this.annotateDocument(editor.document);
    }
  }

  /**
   * Annotate Revision / Annotate Previous Revision: opens the file as of the commit of an annotation,
   * or as of the commit before it, and annotates that.
   */
  async annotateRevision(args: AnnotationCommitArgs, previous: boolean): Promise<void> {
    const hash = previous ? args.previousHash : args.hash;
    if (!hash) {
      void vscode.window.showInformationMessage(Strings.noPreviousRevision);
      return;
    }
    const filename = previous ? (args.previousFilename ?? args.filename) : args.filename;
    const uri = this.api.toGitUri(vscode.Uri.file(path.join(args.root, filename)), hash);
    try {
      const document = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(document, { preview: true });
      await this.annotateDocument(document);
    } catch (error) {
      const detail = errorText(error);
      void vscode.window.showErrorMessage(`${Strings.annotateFailed}: ${detail}`);
    }
  }

  close(): void {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      return;
    }
    const key = editor.document.uri.toString();
    this.annotated.delete(key);
    for (const visible of vscode.window.visibleTextEditors) {
      if (visible.document.uri.toString() === key) {
        visible.setDecorations(this.decorationType, []);
      }
    }
    this.updateContext();
  }

  /** Show Diff from the annotation: the change of the annotated file in that commit. */
  async showDiff(args: AnnotationCommitArgs): Promise<void> {
    const file = vscode.Uri.file(path.join(args.root, args.filename));
    // Without a previous revision the commit added the file (or is the root commit): the left side is empty.
    const before = args.previousHash
      ? this.api.toGitUri(
          vscode.Uri.file(path.join(args.root, args.previousFilename ?? args.filename)),
          args.previousHash,
        )
      : emptyRevisionUri(file);
    const short = shortHash(args.hash);
    const title = `${path.basename(args.filename)} (${args.previousHash?.slice(0, 8) ?? ''} ↔ ${short})`;
    await vscode.commands.executeCommand('vscode.diff', before, this.api.toGitUri(file, args.hash), title);
  }

  private async annotateDocument(document: vscode.TextDocument): Promise<void> {
    // A document of the Git extension shows a file as of a revision; the revision is in its query.
    const revision = document.uri.scheme === 'git' ? revisionOf(document.uri) : undefined;
    const fileUri = document.uri.scheme === 'git' ? vscode.Uri.file(document.uri.fsPath) : document.uri;
    const repository = this.api.getRepository(fileUri);
    if (!repository) {
      void vscode.window.showWarningMessage(Strings.noRepository);
      return;
    }
    const root = repository.rootUri.fsPath;
    const relativePath = path.relative(root, fileUri.fsPath).split(path.sep).join('/');
    let blame: Blame;
    try {
      blame = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: Strings.annotating },
        () => {
          const config = vscode.workspace.getConfiguration('git4code.annotate', document.uri);
          return blameFile({
            gitPath: this.api.git.path,
            root,
            path: relativePath,
            contents: document.getText(),
            revision,
            options: {
              ignoreWhitespace: config.get<boolean>('ignoreWhitespaces'),
              detectMovementsWithinFile: config.get<boolean>('detectMovementsWithinFile'),
              detectMovementsAcrossFiles: config.get<boolean>('detectMovementsAcrossFiles'),
            },
          });
        },
      );
    } catch (error) {
      const detail = errorText(error);
      void vscode.window.showErrorMessage(`${Strings.annotateFailed}: ${detail}`);
      return;
    }
    this.annotated.set(document.uri.toString(), this.decorations(blame, root, document.lineCount));
    for (const editor of vscode.window.visibleTextEditors) {
      this.apply(editor);
    }
    this.updateContext();
  }

  private apply(editor: vscode.TextEditor): void {
    const decorations = this.annotated.get(editor.document.uri.toString());
    if (decorations) {
      editor.setDecorations(this.decorationType, decorations);
    }
  }

  private updateContext(): void {
    const editor = vscode.window.activeTextEditor;
    const value = editor !== undefined && this.annotated.has(editor.document.uri.toString());
    void vscode.commands.executeCommand('setContext', CONTEXT_KEY, value);
  }

  private decorations(blame: Blame, root: string, lineCount: number): vscode.DecorationOptions[] {
    const commits = [...blame.commits.values()].filter((commit) => !isUncommitted(commit.hash));
    const authorWidth = Math.min(MAX_AUTHOR_LENGTH, Math.max(0, ...commits.map((commit) => commit.author.length)));
    const width = dateFormat.format(0).length + 1 + authorWidth;

    // Newer commits get a stronger background, like the color scale of the original.
    const byAge = [...commits].sort((a, b) => a.authorTime - b.authorTime);
    const strength = new Map(
      byAge.map((commit, index) => [commit.hash, byAge.length > 1 ? index / (byAge.length - 1) : 1]),
    );

    const perCommit = new Map<string, Pick<vscode.DecorationOptions, 'hoverMessage' | 'renderOptions'>>();
    const optionsOf = (
      commit: BlameCommit | undefined,
    ): Pick<vscode.DecorationOptions, 'hoverMessage' | 'renderOptions'> => {
      if (!commit || isUncommitted(commit.hash)) {
        return { renderOptions: { before: { contentText: NBSP.repeat(width + 2) } } };
      }
      let options = perCommit.get(commit.hash);
      if (!options) {
        const author =
          commit.author.length > authorWidth ? `${commit.author.slice(0, authorWidth - 1)}…` : commit.author;
        const text = `${dateFormat.format(commit.authorTime * 1000)} ${author}`.padEnd(width).replaceAll(' ', NBSP);
        const percent = Math.round(6 + 24 * (strength.get(commit.hash) ?? 0));
        options = {
          hoverMessage: this.hover(commit, root),
          renderOptions: {
            before: {
              contentText: `${NBSP}${text}${NBSP}`,
              backgroundColor: `color-mix(in srgb, var(--vscode-charts-orange, #d18616) ${percent}%, transparent)`,
            },
          },
        };
        perCommit.set(commit.hash, options);
      }
      return options;
    };

    const result: vscode.DecorationOptions[] = [];
    for (let line = 0; line < lineCount; line++) {
      const hash = blame.lines[line];
      result.push({
        range: new vscode.Range(line, 0, line, 0),
        ...optionsOf(hash === undefined ? undefined : blame.commits.get(hash)),
      });
    }
    return result;
  }

  private hover(commit: BlameCommit, root: string): vscode.MarkdownString {
    const args: AnnotationCommitArgs = {
      root,
      hash: commit.hash,
      filename: commit.filename,
      previousHash: commit.previousHash,
      previousFilename: commit.previousFilename,
    };
    const hover = new vscode.MarkdownString(undefined, true);
    hover.isTrusted = {
      enabledCommands: [
        'git4code.annotate.showDiff',
        'git4code.annotate.copyRevision',
        'git4code.log.selectCommit',
        'git4code.annotate.revision',
        'git4code.annotate.previousRevision',
      ],
    };
    hover.appendMarkdown(
      [
        `${Strings.tooltipCommit} \`${commit.hash}\``,
        `${Strings.tooltipAuthor} ${escapeMarkdown(commit.author)} <${commit.authorMail}>`,
        `${Strings.tooltipDate} ${dateTimeFormat.format(commit.authorTime * 1000)}`,
        '',
        escapeMarkdown(commit.summary),
        '',
        `[${Strings.showDiff}](${commandLink('git4code.annotate.showDiff', args)}) | ` +
          `[${Strings.copyRevisionNumber}](${commandLink('git4code.annotate.copyRevision', args)}) | ` +
          `[${Strings.logSelectInLog}](${commandLink('git4code.log.selectCommit', args)})`,
        `[${Strings.annotateRevision}](${commandLink('git4code.annotate.revision', args)})` +
          (commit.previousHash
            ? ` | [${Strings.annotatePreviousRevision}](${commandLink('git4code.annotate.previousRevision', args)})`
            : ''),
      ].join('  \n'),
    );
    return hover;
  }
}
