import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';

/**
 * Line that separates the message from the instructions below it, like the scissors line of `git commit --verbose`.
 * Only what follows this line is dropped, so lines of the message that start with '#' (`#123`, Markdown headings)
 * stay part of it.
 */
export const SCISSORS = '# ------------------------ >8 ------------------------';

/**
 * The message without the instructions below the scissors line and without surrounding blank lines. If the user
 * removed the scissors line, the instruction lines that were written below it are dropped one by one.
 */
export function stripComments(text: string, instructions: readonly string[] = []): string {
  const lines = text.split(/\r?\n/);
  const cut = lines.findIndex((line) => line.trimEnd() === SCISSORS);
  if (cut >= 0) {
    return lines.slice(0, cut).join('\n').trim();
  }
  const written = new Set(instructions.map((line) => `# ${line}`.trimEnd()));
  return lines
    .filter((line) => !written.has(line.trimEnd()))
    .join('\n')
    .trim();
}

/**
 * Lets the user edit a multi-line text (a commit message) in an editor tab, the way VS Code edits
 * COMMIT_EDITMSG for `git commit`: the edit is finished by saving and closing the tab.
 * Returns the new text, or undefined if it was left unchanged or empty.
 */
export async function editMessageInEditor(
  initial: string,
  instructions: readonly string[],
): Promise<string | undefined> {
  const edited = await editTextInEditor(initial, instructions);
  return edited === '' || edited === initial.trim() ? undefined : edited;
}

/** As `editMessageInEditor`, but returns the text as the user left it: unchanged, edited or empty. */
export async function editTextInEditor(initial: string, instructions: readonly string[]): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-message-'));
  // The file name gives the editor the language "Git Commit Message".
  const file = path.join(directory, 'COMMIT_EDITMSG');
  const uri = vscode.Uri.file(file);
  try {
    await fs.writeFile(
      file,
      `${initial.trimEnd()}\n\n${SCISSORS}\n${instructions.map((line) => `# ${line}`).join('\n')}\n`,
    );
    await vscode.window.showTextDocument(uri, { preview: false });

    await new Promise<void>((resolve) => {
      const isOpen = (): boolean =>
        vscode.window.tabGroups.all.some((group) =>
          group.tabs.some(
            (tab) => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri.toString(),
          ),
        );
      const listener = vscode.window.tabGroups.onDidChangeTabs((event) => {
        if (event.closed.length > 0 && !isOpen()) {
          listener.dispose();
          resolve();
        }
      });
    });

    return stripComments(await fs.readFile(file, 'utf8'), instructions);
  } finally {
    // On Windows the file can still be in use for a moment after its tab closed; a leftover temp file does no harm.
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
  }
}
