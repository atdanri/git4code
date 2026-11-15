import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';

/** Lines of the file that are instructions, not part of the message; the same convention as git's own editor. */
const COMMENT = '#';

/** The message without the instruction lines and without surrounding blank lines. */
export function stripComments(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !line.startsWith(COMMENT))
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
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'git4code-message-'));
  // The file name gives the editor the language "Git Commit Message".
  const file = path.join(directory, 'COMMIT_EDITMSG');
  const uri = vscode.Uri.file(file);
  try {
    await fs.writeFile(
      file,
      `${initial.trimEnd()}\n\n${instructions.map((line) => `${COMMENT} ${line}`).join('\n')}\n`,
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

    const edited = stripComments(await fs.readFile(file, 'utf8'));
    return edited === '' || edited === initial.trim() ? undefined : edited;
  } finally {
    // On Windows the file can still be in use for a moment after its tab closed; a leftover temp file does no harm.
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
  }
}
