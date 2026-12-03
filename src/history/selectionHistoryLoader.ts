import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { execGit, GitExecError } from '../git/exec';
import { loadFileHistory } from './fileHistory';
import {
  blockAt,
  mapLineToOld,
  parseHunks,
  parseRangeLog,
  parseRevisions,
  REVISION_FORMAT,
  type Block,
  type SelectionRevision,
} from '../shared/selectionHistory';
import { Strings } from '../strings';

/** Upper bound of revisions per query. The history of one file is loaded in one piece up to this size. */
const MAX_REVISIONS = 500;

export interface SelectionHistoryRequest {
  gitPath: string;
  root: string;
  /** Path relative to the repository root, with forward slashes. */
  path: string;
  /** The selected lines as they are in the editor (1-based start line). */
  local: Block;
  /** The text of the editor if it has unsaved changes; else the file on disk is what the editor shows. */
  content?: string;
}

/** The -U0 diff of two texts, by way of temporary files (git diff --no-index). */
async function diffTexts(gitPath: string, before: string, after: string): Promise<string> {
  const directory = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'git4code-selection-'));
  try {
    const normalize = (text: string): string => text.replace(/\r\n/g, '\n');
    await fs.writeFile(nodePath.join(directory, 'before'), normalize(before));
    await fs.writeFile(nodePath.join(directory, 'after'), normalize(after));
    try {
      return await execGit(gitPath, ['diff', '--no-index', '--no-ext-diff', '-U0', '--', 'before', 'after'], {
        cwd: directory,
      });
    } catch (error) {
      // Exit code 1 only says that the texts differ.
      if (error instanceof GitExecError && error.exitCode === 1) {
        return error.stdout;
      }
      throw error;
    }
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

/**
 * Loads the revisions of a file and how the selected lines looked in each of them.
 * The original (VcsSelectionHistoryDialog) loads every revision's content and tracks the block itself;
 * here `git log -L` does the tracking.
 */
export async function loadSelectionHistory(request: SelectionHistoryRequest): Promise<SelectionRevision[]> {
  const { gitPath, root, path, local } = request;
  const git = (args: string[]): Promise<string> => execGit(gitPath, args, { cwd: root, maxBuffer: 64 * 1024 * 1024 });

  // The selection refers to the editor; `git log -L` needs the line numbers in HEAD.
  const headContent = await git(['show', `HEAD:${path}`]).catch(() => {
    throw new Error(Strings.fileNotUnderGit);
  });
  const headLines = headContent.split('\n').length - (headContent.endsWith('\n') ? 1 : 0);
  const diff =
    request.content === undefined
      ? await git(['diff', '--no-ext-diff', '-U0', 'HEAD', '--', path])
      : await diffTexts(gitPath, headContent, request.content);
  const hunks = parseHunks(diff);
  // Lines added at the end of the file have no counterpart in HEAD; the range must stay within it.
  const end = Math.min(headLines, mapLineToOld(local.start + Math.max(local.lines.length, 1) - 1, hunks));
  const start = Math.min(end, mapLineToOld(local.start, hunks));

  const output = [REVISION_FORMAT, '--encoding=UTF-8'];
  const [rangeLog, fileLog] = await Promise.all([
    // An empty file has no lines to follow.
    headLines === 0 ? '' : git(['log', `-L${start},${end}:${path}`, ...output, `--max-count=${MAX_REVISIONS}`]),
    // The revisions of the file across renames (GitFileHistory), as the original lists them.
    loadFileHistory({ gitPath, root }, { starts: ['HEAD'], path, output }, parseRevisions, 0, MAX_REVISIONS),
  ]);

  const changed = new Map(parseRangeLog(rangeLog).map((revision) => [revision.hash, revision]));
  const revisions = fileLog.entries.map(({ item: revision }) => {
    const withBlock = changed.get(revision.hash);
    changed.delete(revision.hash);
    return withBlock ?? revision;
  });
  if (changed.size > 0) {
    // Commits that touched the lines but are missing in the file log (e.g. across an unusual rename).
    revisions.push(...changed.values());
    revisions.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
  }

  const head = blockAt(revisions, 0);
  const sameAsHead =
    head.lines.length === local.lines.length && head.lines.every((line, index) => line === local.lines[index]);
  if (!sameAsHead) {
    revisions.unshift({
      hash: '',
      version: Strings.localChanges,
      author: '',
      subject: '',
      message: '',
      block: local,
    });
  }
  return revisions;
}
