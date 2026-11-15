/**
 * Data model and pure helpers of "Show History for Selection" (VcsSelectionHistoryDialog).
 * Shared by the extension host and the webview: no 'vscode', Node or DOM imports.
 */

/** The tracked lines as they are in one revision. */
export interface Block {
  /** 1-based line number of the first line in that revision. */
  start: number;
  lines: string[];
}

export interface SelectionRevision {
  /** Empty for the local (uncommitted) state. */
  hash: string;
  /** Text of the Version column. */
  version: string;
  author: string;
  /** Seconds since the epoch; undefined for the local state. */
  timestamp?: number;
  subject: string;
  message: string;
  /** Set if this revision changed the block; other revisions show the block of the next older one. */
  block?: Block;
}

export interface SelectionHistoryData {
  fileName: string;
  /** Newest first. */
  revisions: SelectionRevision[];
}

export type SelectionHistoryToWebview = { type: 'data'; data: SelectionHistoryData };
export type SelectionHistoryFromWebview = { type: 'ready' };

const FIELD = '\x1f';
const RECORD = '\0';

/** `git log --format` that produces records for parseRevisions / parseRangeLog. */
export const REVISION_FORMAT = '--format=%x00%H%x1f%h%x1f%an%x1f%at%x1f%B%x00';

function toRevision(record: string): SelectionRevision | undefined {
  const [hash, version, author, time, message] = record.split(FIELD);
  if (!hash || version === undefined || author === undefined || message === undefined) {
    return undefined;
  }
  const text = message.trimEnd();
  return {
    hash,
    version,
    author,
    timestamp: Number(time),
    subject: text.split('\n', 1)[0] ?? '',
    message: text,
  };
}

/** Parses `git log REVISION_FORMAT` without patches. */
export function parseRevisions(output: string): SelectionRevision[] {
  return output.split(RECORD).flatMap((record) => toRevision(record.replace(/^\n+/, '')) ?? []);
}

function parseBlock(patch: string): Block {
  const block: Block = { start: 1, lines: [] };
  let inHunk = false;
  for (const line of patch.split('\n')) {
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) {
      if (!inHunk) {
        block.start = Math.max(1, Number(header[1]));
      }
      inHunk = true;
    } else if (inHunk && (line.startsWith('+') || line.startsWith(' '))) {
      block.lines.push(line.slice(1).replace(/\r$/, ''));
    }
  }
  return block;
}

/**
 * Parses `git log -L<start>,<end>:<file> REVISION_FORMAT`: the commits that changed the line range,
 * each followed by a patch that covers the whole range as it is after that commit.
 */
export function parseRangeLog(output: string): SelectionRevision[] {
  const parts = output.split(RECORD);
  const result: SelectionRevision[] = [];
  for (let i = 1; i < parts.length; i += 2) {
    const revision = toRevision(parts[i] ?? '');
    if (revision) {
      result.push({ ...revision, block: parseBlock(parts[i + 1] ?? '') });
    }
  }
  return result;
}

export interface Hunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
}

/** Hunk headers of a unified diff (`git diff -U0`). */
export function parseHunks(diff: string): Hunk[] {
  const hunks: Hunk[] = [];
  for (const match of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    hunks.push({
      oldStart: Number(match[1]),
      oldCount: match[2] === undefined ? 1 : Number(match[2]),
      newStart: Number(match[3]),
      newCount: match[4] === undefined ? 1 : Number(match[4]),
    });
  }
  return hunks;
}

/**
 * Maps a 1-based line of the new side of a diff to the corresponding line of the old side.
 * Lines inside a changed hunk map to the matching position of the replaced lines.
 */
export function mapLineToOld(line: number, hunks: readonly Hunk[]): number {
  let delta = 0; // new minus old line numbers for unchanged lines before the current hunk
  for (const hunk of hunks) {
    // For a pure deletion, git reports the line before the gap as newStart.
    const newStart = hunk.newCount === 0 ? hunk.newStart + 1 : hunk.newStart;
    if (line < newStart) {
      break;
    }
    if (line < newStart + hunk.newCount) {
      if (hunk.oldCount === 0) {
        return Math.max(1, hunk.oldStart);
      }
      return Math.min(hunk.oldStart + (line - newStart), hunk.oldStart + hunk.oldCount - 1);
    }
    delta += hunk.newCount - hunk.oldCount;
  }
  return Math.max(1, line - delta);
}

export interface DiffRow {
  kind: 'equal' | 'changed' | 'removed' | 'added';
  /** Index into the left lines. */
  left?: number;
  /** Index into the right lines. */
  right?: number;
}

/** Above this many cell comparisons the changed middle part is shown as one replaced block. */
const MAX_LCS_CELLS = 2_000_000;

/** Line diff of two blocks as rows for a side-by-side view. A removed run followed by an added run is paired. */
export function diffRows(left: readonly string[], right: readonly string[]): DiffRow[] {
  let prefix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < left.length - prefix &&
    suffix < right.length - prefix &&
    left[left.length - 1 - suffix] === right[right.length - 1 - suffix]
  ) {
    suffix++;
  }
  const n = left.length - prefix - suffix;
  const m = right.length - prefix - suffix;

  // ops: 0 = equal, -1 = removed, 1 = added, for the middle part
  const ops: number[] = [];
  if (n * m > MAX_LCS_CELLS) {
    ops.push(...Array<number>(n).fill(-1), ...Array<number>(m).fill(1));
  } else {
    const width = m + 1;
    const table = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i * width + j] =
          left[prefix + i] === right[prefix + j]
            ? (table[(i + 1) * width + j + 1] ?? 0) + 1
            : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && left[prefix + i] === right[prefix + j]) {
        ops.push(0);
        i++;
        j++;
      } else if (j >= m || (i < n && (table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0))) {
        ops.push(-1);
        i++;
      } else {
        ops.push(1);
        j++;
      }
    }
  }

  const rows: DiffRow[] = [];
  let l = 0;
  let r = 0;
  for (; l < prefix; l++, r++) {
    rows.push({ kind: 'equal', left: l, right: r });
  }
  for (let k = 0; k < ops.length;) {
    if (ops[k] === 0) {
      rows.push({ kind: 'equal', left: l++, right: r++ });
      k++;
      continue;
    }
    let removed = 0;
    let added = 0;
    for (; k < ops.length && ops[k] !== 0; k++) {
      if (ops[k] === -1) {
        removed++;
      } else {
        added++;
      }
    }
    const paired = Math.min(removed, added);
    for (let p = 0; p < paired; p++) {
      rows.push({ kind: 'changed', left: l++, right: r++ });
    }
    for (let p = paired; p < removed; p++) {
      rows.push({ kind: 'removed', left: l++ });
    }
    for (let p = paired; p < added; p++) {
      rows.push({ kind: 'added', right: r++ });
    }
  }
  for (let s = 0; s < suffix; s++) {
    rows.push({ kind: 'equal', left: l++, right: r++ });
  }
  return rows;
}

const isWordChar = (char: string | undefined): boolean => char !== undefined && /[\p{L}\p{N}_]/u.test(char);

/**
 * The part of two changed lines that differs, as [start, end) offsets per line.
 * The common prefix and suffix are cut at word boundaries, so whole words are highlighted.
 */
export function inlineChange(left: string, right: string): { left: [number, number]; right: [number, number] } {
  const max = Math.min(left.length, right.length);
  let prefix = 0;
  while (prefix < max && left[prefix] === right[prefix]) {
    prefix++;
  }
  while (prefix > 0 && isWordChar(left[prefix - 1]) && (isWordChar(left[prefix]) || isWordChar(right[prefix]))) {
    prefix--;
  }
  let suffix = 0;
  while (suffix < max - prefix && left[left.length - 1 - suffix] === right[right.length - 1 - suffix]) {
    suffix++;
  }
  while (
    suffix > 0 &&
    isWordChar(left[left.length - suffix]) &&
    (isWordChar(left[left.length - suffix - 1]) || isWordChar(right[right.length - suffix - 1]))
  ) {
    suffix--;
  }
  return { left: [prefix, left.length - suffix], right: [prefix, right.length - suffix] };
}

/** The block as it is in the revision at `index`: its own, or that of the next older revision that changed it. */
export function blockAt(revisions: readonly SelectionRevision[], index: number): Block {
  for (let i = index; i < revisions.length; i++) {
    const block = revisions[i]?.block;
    if (block) {
      return block;
    }
  }
  return { start: 1, lines: [] };
}
